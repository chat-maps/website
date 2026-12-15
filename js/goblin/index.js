// SPDX-License-Identifier: AGPL-3.0-only
// An experiment: read OSM features from a "goblin" sidecar (tools/goblin/build.mjs)
// instead of the GOB. A sidecar keeps every tagged feature's tags and IDs, but a
// feature the basemap's vector tiles draw keeps only a label point and a bbox: its
// shape is drawn from the tiles, picked out by ID ("@tile", for js/main.js), and below
// zoom 14, where the tiles leave out small things, from a coarse outline. Whatever
// the tiles lack keeps its geometry (rounded to ~1 m, simplified to ~5 m).
//
// openGoblin(base) answers like js/gob's archive: info, tilesFor(bbox), query({bbox, filter}).

import { decodeTile, codeArea } from "./codec.js";
import { THEMES, themesFor, themesNamed, readWayNames, themesWithWays } from "./themes.js";

const TYPES = { n: "node", w: "way", r: "relation" };
const TILES_AT_ONCE = 32;
// heads.pack is read in blocks of this many bytes (#285, #287).
const HEADS_BLOCK = 128 * 1024;
const concat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const ROUTES = 1 << THEMES.indexOf("routes");
// openmaptiles: osm id * 10 + suffix. (Not 0, ways merged: a tile's buildings, or its
// landuse, as one feature with one member's ID, which would draw them all.)
const SUFFIX = { node: [1], way: [2], relation: [3] };

const intersects = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

const gunzip = (res) => new Response(res.body.pipeThrough(new DecompressionStream("gzip")));
// "goblin-0": gzipped JSON; "goblin-1": gzipped binary (js/goblin/codec.js).
const FORMATS = {
  "goblin-0": { ext: "json.gz", read: async (res) => JSON.parse(await gunzip(res).text()) },
  "goblin-1": { ext: "bin.gz", read: async (res) => decodeTile(new Uint8Array(await gunzip(res).arrayBuffer())) },
  "goblin-2": { packed: true, codec: 1 }, // themed, packed: loadFor
  "goblin-3": { packed: true, codec: 2 }, // the same, with codec.js version 2
  "goblin-4": { packed: true, codec: 3 }, // and with version 3
  "goblin-5": { packed: true, codec: 4 }, // and with version 4
  "goblin-6": { packed: true, codec: 5 }, // and with version 5
  "goblin-7": { packed: true, codec: 6 }, // and with version 6: buildings found in the tiles by a point
  "goblin-8": { packed: true, codec: 7 }, // and with version 7: lakes drawn from the tiles from a zoom
  "goblin-9": { packed: true, codec: 8 }, // and with version 8: woods, wetlands and streams as dots until 14, and whole numbers kept as numbers
};

// bust: a fresh query string on every tile read, so none comes from a cache (for measuring).
// A feature's geometry: its kept shape, else its coarse outline (for below zoom 14, or
// its @wz, where the tiles leave small things out: "_ov", js/main.js), else its label
// point (a lake drawn from the tiles from its @wz: a dot only before, js/main.js).
function setShape(f, g, o, p) {
  if (!g && o) f.properties._ov = true;
  f.geometry = g || o || { type: "Point", coordinates: p };
}

export async function openGoblin(base, { fetch: fetchFn = globalThis.fetch, cacheSize = 512, bust = false } = {}) {
  const res = await fetchFn(`${base}/index.json`);
  if (!res.ok) throw new Error(`goblin: ${base}/index.json: HTTP ${res.status}`);
  const index = await res.json();
  const format = FORMATS[index.format || "goblin-0"];
  if (!format) throw new Error(`goblin: ${base}: unknown format ${index.format}`);
  const byTip = new Map(index.tiles.map((t) => [t.tip, t]));
  const cache = new Map(); // key -> promise
  const cached = (key, make) => {
    let p = cache.get(key);
    if (!p) {
      p = make();
      p.catch(() => cache.delete(key));
      cache.set(key, p);
      while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    }
    return p;
  };
  const bustQ = () => (bust ? `?b=${Math.random().toString(36).slice(2)}` : "");
  // A range of the pack: { bytes, fromCache }. Each range has its own address (?r=…,
  // which the bucket ignores), so the browser's resource timing for it says whether
  // its HTTP cache answered (files.furfle.com sends Timing-Allow-Origin).
  // A big pack comes in parts (index.parts: { file, start }, start its first byte's offset
  // in the whole), each small enough to upload; no tile spans two.
  // A part's file may be a whole address: another sidecar's packs (tools/goblin/heads.mjs).
  const parts = index.parts || (index.pack ? [{ file: index.pack, start: 0 }] : []);
  // (The same, for heads.pack's blocks: without its size, the last block asks past its end.)
  const rangeUpTo = (what, start, length, ps) => range(what, start, Number.isFinite(length) ? length : HEADS_BLOCK, ps);
  const range = async (what, start, length, ps = parts) => {
    let part = ps[0];
    for (const p of ps) if (p.start <= start) part = p;
    const at = start - part.start;
    const file = /^https?:/.test(part.file) ? part.file : `${base}/${part.file}`;
    const url = `${file}?r=${at}-${length}${bust ? `&b=${Math.random().toString(36).slice(2)}` : ""}`;
    const r = await fetchFn(url, { headers: { Range: `bytes=${at}-${at + length - 1}` } });
    if (!r.ok) throw new Error(`goblin: ${what}: HTTP ${r.status}`);
    if (r.status !== 206) throw new Error(`goblin: ${what}: no range support (HTTP ${r.status})`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const e = globalThis.performance?.getEntriesByName?.(url)?.at(-1);
    return { bytes, fromCache: !!e && e.transferSize === 0 && e.encodedBodySize > 0 };
  };
  const gunzipBytes = async (bytes) => new Uint8Array(await new Response(new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  // goblin-0/1: a tile's records, whole: { records, bytes }.
  const loadTile = (tip) => cached(tip, async () => {
    const t = byTip.get(tip);
    const r = parts.length ? new Response((await range(`tile ${tip}`, t.offset, t.bytes)).bytes) : await fetchFn(`${base}/tiles/${tip}.${format.ext}${bustQ()}`);
    if (!r.ok) throw new Error(`goblin: tile ${tip}: HTTP ${r.status}`);
    return { records: await format.read(r), bytes: t.bytes };
  });
  // goblin-2 to -6: a tile's head (js/goblin/themes.js), then the themes `need` (bits) asks for,
  // neighbouring ones in one read.
  // Each loads what it's asked for, and adds to `reads` a [piece, bytes, downloaded?,
  // requests] for it (js/core/data.js adds them up for the timer).
  // With its way names, in the same read: they're small (some KB), and a later query
  // that needs them (the gap filling after a layer's) then needn't wait for a read.
  const loadHead = (t, reads, batch = null) => {
    const key = `${t.tip}h`, nkey = `${t.tip}n`;
    if (batch?.has(t.tip)) return batch.get(t.tip).h; // (its reads counted by loadHeads)
    // Read ahead (prefetch): the first query to use it is the one its reads count for.
    const early = prefetched.get(key);
    if (early && cache.has(key)) { prefetched.delete(key); reads.push(...early); return cache.get(key); }
    const both = t.wayNames > 0 && !cache.has(key) && !cache.has(nkey);
    const read = [`${base}|${key}`, t.head, !cache.has(key)];
    reads.push(read);
    if (!both) return cached(key, async () => {
      const { bytes, fromCache } = await range(`tile ${t.tip} head`, t.offset, t.head);
      if (fromCache) read[2] = false;
      return { head: JSON.parse(new TextDecoder().decode(await gunzipBytes(bytes))) };
    });
    const nread = [`${base}|${nkey}`, t.wayNames, true, 0]; // (the same request)
    reads.push(nread);
    const whole = range(`tile ${t.tip} head and way names`, t.offset, t.head + t.wayNames);
    whole.then(({ fromCache }) => { if (fromCache) read[2] = nread[2] = false; }, () => {});
    cached(nkey, async () => readWayNames(await gunzipBytes((await whole).bytes.subarray(t.head))));
    return cached(key, async () => ({ head: JSON.parse(new TextDecoder().decode(await gunzipBytes((await whole).bytes.subarray(0, t.head)))) }));
  };
  // heads.pack (tools/goblin/heads.mjs): every tile's head and way names back to back,
  // in the index's order, which is spatial: a box's heads are in a few of its blocks
  // (#285), not a read per tile. Blocks are HEADS_BLOCK bytes from their part's start,
  // so a block is the same address in every query: caches keep it (#287).
  const headParts = format.packed && index.heads?.parts?.length ? index.heads.parts : null;
  const headAt = new Map();
  if (headParts) for (let at = 0, i = 0; i < index.tiles.length; i++) { const t = index.tiles[i]; headAt.set(t.tip, at); at += t.head + (t.wayNames || 0); }
  const partOf = (at) => { let k = 0; for (let i = 0; i < headParts.length; i++) if (headParts[i].start <= at) k = i; return k; };
  const partEnd = (k) => (k + 1 < headParts.length ? headParts[k + 1].start : index.heads.bytes ?? Infinity);
  // A block of a part: { bytes, fromCache, fresh } (fresh: this call read it).
  const block = (k, b) => {
    const key = `hb${k}:${b}`;
    const fresh = !cache.has(key);
    const start = headParts[k].start + b * HEADS_BLOCK;
    // (The part's last block is shorter: the read asks past its end, and gets what there is.)
    const length = Math.min(HEADS_BLOCK, partEnd(k) - start);
    return { fresh, read: cached(key, () => rangeUpTo(`heads block ${k}:${b}`, start, length, headParts)) };
  };
  // The heads (and way names) of `tiles` not read yet: tip -> { h, n } promises.
  // count(t, reads): where each tile's reads go (a query's, or prefetch's per tile).
  const loadHeads = (tiles, count) => {
    const out = new Map();
    const asked = new Set(); // blocks this call asked for: each counted once
    for (const { tip } of tiles) {
      const t = byTip.get(tip);
      if (cache.has(`${t.tip}h`)) continue;
      const from = headAt.get(t.tip), size = t.head + (t.wayNames || 0), k = partOf(from);
      const rel = from - headParts[k].start;
      const blocks = [];
      for (let b = Math.floor(rel / HEADS_BLOCK); b <= Math.floor((rel + size - 1) / HEADS_BLOCK); b++) blocks.push([b, block(k, b)]);
      const bytes = (async () => {
        const got = await Promise.all(blocks.map(([, x]) => x.read));
        const all = got.length === 1 ? got[0].bytes : concat(got.map((g) => g.bytes));
        const a = rel - blocks[0][0] * HEADS_BLOCK;
        return all.subarray(a, a + size);
      })();
      const h = cached(`${t.tip}h`, async () => ({ head: JSON.parse(new TextDecoder().decode(await gunzipBytes((await bytes).subarray(0, t.head)))) }));
      const n = t.wayNames > 0 ? cached(`${t.tip}n`, async () => readWayNames(await gunzipBytes((await bytes).subarray(t.head)))) : null;
      out.set(t.tip, { h, n });
      // Its bytes, and a request for each block it's the first to need.
      let requests = 0;
      for (const [b, x] of blocks) if (x.fresh && !asked.has(`${k}:${b}`)) { asked.add(`${k}:${b}`); requests++; }
      const reads = [[`${base}|${t.tip}h`, t.head, requests > 0, requests]];
      if (n) reads.push([`${base}|${t.tip}n`, t.wayNames, requests > 0, 0]);
      Promise.all(blocks.map(([, x]) => x.read)).then((got) => { if (got.every((g) => g.fromCache)) for (const r of reads) r[2] = false; }, () => {});
      count(t, reads);
    }
    return out;
  };
  // Heads read ahead of a query: key -> the reads they made, not yet counted.
  const prefetched = new Map();
  const prefetch = (bbox) => {
    if (!format.packed) return;
    if (headParts) {
      for (const { h } of loadHeads(tilesFor(bbox), (t, reads) => prefetched.set(`${t.tip}h`, reads)).values()) h.catch(() => {});
      return;
    }
    for (const { tip } of tilesFor(bbox)) {
      const t = byTip.get(tip), key = `${tip}h`;
      if (cache.has(key) || prefetched.has(key)) continue;
      const reads = [];
      loadHead(t, reads).catch(() => prefetched.delete(key));
      prefetched.set(key, reads);
    }
  };
  // A tile's way names (js/goblin/themes.js wayNamesOf), stored after its head.
  const loadWayNames = (t, reads, batch = null) => {
    const key = `${t.tip}n`;
    if (batch?.get(t.tip)?.n) return batch.get(t.tip).n;
    const read = [`${base}|${key}`, t.wayNames, !cache.has(key)];
    if (!reads.some((r) => r[0] === read[0])) reads.push(read); // (not if read with the head)
    return cached(key, async () => {
      const { bytes, fromCache } = await range(`tile ${t.tip} way names`, t.offset + t.head, t.wayNames);
      if (fromCache) read[2] = false;
      return readWayNames(await gunzipBytes(bytes));
    });
  };
  const loadThemes = async (t, need, reads) => {
    const starts = [];
    let at = t.offset + t.head + (t.wayNames || 0);
    for (const n of t.chunks) { starts.push(at); at += n; }
    const want = t.chunks.map((n, i) => n > 0 && (need >> i) & 1);
    const parts = want.map((w, i) => (w ? cache.get(`${t.tip}:${i}`) : Promise.resolve([])));
    want.forEach((w, i) => w && parts[i] && reads.push([`${base}|${t.tip}:${i}`, t.chunks[i], false]));
    let bytes = 0;
    for (let a = 0; a < want.length; a++) {
      if (parts[a]) continue;
      let b = a; // the run of themes not yet read, from a
      while (b + 1 < want.length && !parts[b + 1]) b++;
      const length = starts[b] + t.chunks[b] - starts[a];
      const read = range(`tile ${t.tip} themes ${a}-${b}`, starts[a], length);
      const run = [];
      read.then(({ fromCache }) => { if (fromCache) for (const r of run) r[2] = false; }, () => {});
      for (let i = a; i <= b; i++) {
        const from = starts[i] - starts[a];
        parts[i] = cached(`${t.tip}:${i}`, async () => decodeTile(await gunzipBytes((await read).bytes.subarray(from, from + t.chunks[i])), format.codec));
        run.push([`${base}|${t.tip}:${i}`, t.chunks[i], true, i === a ? 1 : 0]); // (one request for the run)
      }
      reads.push(...run);
      bytes += length;
      a = b;
    }
    return { records: (await Promise.all(parts)).flat(), bytes };
  };
  // A tile's huge shapes, read apart (tools/goblin/themed.mjs): "w123" -> [{ kind, start, length }].
  const bigsOf = (t, head) => {
    if (!head.bigs) {
      head.bigs = new Map();
      const end = t.offset + t.head + (t.wayNames || 0) + t.chunks.reduce((n, c) => n + c, 0);
      for (const [type, id, kind, at, length, tags, bbox] of head.big || []) {
        const key = type + id;
        if (!head.bigs.has(key)) head.bigs.set(key, []);
        head.bigs.get(key).push({ kind, start: end + at, length, type, id, tags, bbox });
      }
    }
    return head.bigs;
  };
  const loadBig = (b, reads) => {
    const read = [`${base}|b${b.start}`, b.length, !cache.has(`b${b.start}`)];
    if (!reads.some((r) => r[0] === read[0])) reads.push(read); // (not twice: read early, see loadFor)
    return cached(`b${b.start}`, async () => {
      const { bytes, fromCache } = await range(`shape at ${b.start}`, b.start, b.length);
      if (fromCache) read[2] = false;
      return decodeTile(await gunzipBytes(bytes), format.codec)[0].g;
    });
  };
  // reads: [piece, bytes, downloaded?, requests], for js/core/data.js to add up.
  // The huge shapes of the features in the head that will match: read now, with the
  // themes, not once those are read and decoded. (Heads of older sidecars have no tags.)
  const bigsEarly = (bigs, filter, bbox, reads) => {
    for (const parts of bigs.values()) {
      const { type, id, tags, bbox: b } = parts[0];
      if (!tags || (b && bbox && !intersects(b, bbox))) continue;
      let wanted = false;
      try { wanted = filter(tags, TYPES[type], id); } catch {}
      if (wanted) for (const part of parts) loadBig(part, reads).catch(() => {});
    }
  };
  const loadFor = async (tip, filter, everything, names, exact, ways, reads, bbox, skip = 0, noHuge = false, batch = null) => {
    if (!format.packed) {
      reads.push([`${base}|${tip}`, byTip.get(tip).bytes, !cache.has(tip)]);
      return loadTile(tip);
    }
    const t = byTip.get(tip);
    const useWays = ways && !everything && t.wayNames > 0;
    const h = await loadHead(t, reads, batch);
    let need = everything ? ~0 : themesFor(h.head, filter) & (names ? themesNamed(h.head, names, exact) : ~0);
    if (useWays && need) need &= themesWithWays(await loadWayNames(t, reads, batch), names);
    need &= ~skip;
    const big = bigsOf(t, h.head);
    if (need && !noHuge) bigsEarly(big, filter, bbox, reads);
    const r = await loadThemes(t, need, reads);
    return { records: r.records, need, big };
  };
  // What the sidecar holds: its data's extent, else (older ones) its tiles'.
  const extent = index.extent || index.tiles.reduce((a, t) => [Math.min(a[0], t.bbox[0]), Math.min(a[1], t.bbox[1]), Math.max(a[2], t.bbox[2]), Math.max(a[3], t.bbox[3])], [180, 90, -180, -90]);
  const tilesFor = (bbox) => index.tiles.filter((t) => intersects(t.bbox, bbox)).map((t) => ({ tip: t.tip, zoom: t.zoom, bytes: t.bytes }));
  // What reading every theme of a box's tiles takes: their heads, way names and
  // themes, not their huge shapes (read only for the features a query keeps).
  // The world's z0 tile alone has 35 MB of them, in every place's box.
  const tileBytes = (bbox) => index.tiles.filter((t) => intersects(t.bbox, bbox))
    .reduce((n, t) => n + (t.chunks ? t.head + (t.wayNames || 0) + t.chunks.reduce((m, c) => m + c, 0) : t.bytes), 0);

  return {
    info: { ...index.source, goblin: base, tileCount: index.tiles.length, size: index.tiles.reduce((n, t) => n + t.bytes, 0) },
    extent,
    tilesFor,
    tileBytes,
    // Reads the heads of the tiles `bbox` needs, for a query that's about to come
    // (while the place's outline is read, say).
    prefetch,
    // everything: read every theme (a filter by ID, which a tile's head can't answer);
    // names, exact: the names the filter looks for, whole or not; ways: only ways'
    // (js/goblin/themes.js hintsOf). quick: what's quick to read, for a first answer
    // (What's here, #269): not the routes of the tiles above the deepest ones (long
    // routes, megabytes of them in a city), nor the features with huge shapes.
    // boxes: smaller boxes in `bbox` to keep to (js/core/near.js): only their tiles
    // are read, each once, and only what's in one of them kept.
    async query({ bbox, boxes = null, filter, everything = false, names = null, exact = false, ways = false, quick = false, onProgress, signal } = {}) {
      const within = boxes ? (b) => boxes.some((x) => intersects(b, x)) : (b) => intersects(b, bbox);
      const tiles = boxes ? index.tiles.filter((t) => within(t.bbox)).map((t) => ({ tip: t.tip, zoom: t.zoom, bytes: t.bytes })) : tilesFor(bbox);
      const deepest = Math.max(...tiles.map((t) => t.zoom));
      const skipOf = (t) => (quick && t.zoom < deepest ? ROUTES : 0);
      const stats = { themes: 0, tiles: tiles.length, extraTiles: 0, bytes: 0, downloaded: 0, requests: 0, reads: [], incompleteRelations: 0, outsideRelations: 0, fromTiles: 0 };
      // bytes, downloaded, requests: from reads (the part read here since the last count).
      let counted = 0;
      const tally = () => {
        for (; counted < stats.reads.length; counted++) {
          const [, n, net, req = 1] = stats.reads[counted];
          stats.bytes += n;
          if (net) { stats.downloaded += n; stats.requests += req; }
        }
      };
      let done = 0;
      const progress = () => onProgress?.({ phase: "tiles", done, total: tiles.length, bytes: stats.bytes, downloaded: stats.downloaded });
      progress();
      // In the tiles' order, not the order their reads finish: the same query, the
      // same answer (a layer's first 500 loose ends, js/core/data.js, #277).
      // Their heads, in a few reads where the sidecar has heads.pack.
      const batch = headParts ? loadHeads(tiles, (t, reads) => stats.reads.push(...reads)) : null;
      const loaded = new Array(tiles.length);
      let next = 0;
      // Tiles read at once: a tile's reads are small, and the file's host (HTTP/2)
      // takes many at a time, so a box's tiles needn't wait in rounds.
      await Promise.all(Array.from({ length: Math.min(TILES_AT_ONCE, tiles.length) }, async () => {
        while (next < tiles.length) {
          const at = next++;
          const t = tiles[at];
          signal?.throwIfAborted();
          const { records, need = ~0, big = null } = await loadFor(t.tip, filter, everything, names, exact, ways, stats.reads, bbox, skipOf(t), quick, batch);
          stats.themes |= need;
          loaded[at] = { records, big };
          tally();
          done++;
          progress();
        }
      }));
      const seen = new Set();
      const out = [];
      const shapes = []; // [feature, the record, its huge shapes] to read
      for (const { records, big } of loaded) {
        for (const r of records) {
          const type = TYPES[r.t];
          const key = r.t + r.id;
          if (seen.has(key)) continue;
          if (!filter(r.tags, type, r.id)) continue;
          const box = r.b || (r.p && [r.p[0], r.p[1], r.p[0], r.p[1]]); // (none: an empty shape)
          if (!box || !within(box)) continue;
          seen.add(key);
          const properties = { ...r.tags, "@type": type, "@id": r.id };
          if (r.b) properties["@bbox"] = r.b;
          // A plain building: its outline is the tiles' polygon under its point (js/core/outlines.js).
          if (r.pt !== undefined) properties["@pt"] = r.pt;
          // A lake: the zoom the tiles have it from (js/main.js draws it from them from then
          // on), and its area, if it has no outline to measure.
          if (r.wz !== undefined) properties["@wz"] = r.wz;
          if (r.ca !== undefined) properties["@area"] = codeArea(r.ca);
          if (r.cl !== undefined) properties["@length"] = codeArea(r.cl); // (a stream's, in metres)
          if (r.tl) {
            // The tiles' IDs for this feature, and for a relation its members too.
            const ids = SUFFIX[type].map((s) => r.id * 10 + s);
            if (r.m) for (const [mt, mid] of r.m) for (const s of SUFFIX[TYPES[mt]]) ids.push(mid * 10 + s);
            properties["@tile"] = ids;
            stats.fromTiles++;
          }
          const f = { type: "Feature", id: `${type}/${r.id}`, properties, geometry: null };
          const huge = big?.get(key);
          if (huge && quick) { seen.delete(key); continue; } // (for the full answer)
          if (huge) shapes.push([f, r, huge]);
          else setShape(f, r.g, r.o, r.p);
          out.push(f);
        }
      }
      // Huge shapes, for the features that matched.
      let k = 0;
      await Promise.all(Array.from({ length: Math.min(6, shapes.length) }, async () => {
        while (k < shapes.length) {
          const [f, r, huge] = shapes[k++];
          signal?.throwIfAborted();
          const got = { g: r.g, o: r.o };
          for (const b of huge) got[b.kind] = await loadBig(b, stats.reads);
          tally();
          setShape(f, got.g, got.o, r.p);
        }
      }));
      return { type: "FeatureCollection", features: out, stats };
    },
  };
}
