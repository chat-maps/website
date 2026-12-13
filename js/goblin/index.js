// SPDX-License-Identifier: AGPL-3.0-only
// An experiment: read OSM features from a "goblin" sidecar (tools/goblin/build.mjs)
// instead of the GOB. A sidecar keeps every tagged feature's tags and IDs, but a
// feature the basemap's vector tiles draw keeps only a label point and a bbox: its
// shape is drawn from the tiles, picked out by ID ("@tile", for js/main.js), and below
// zoom 14, where the tiles leave out small things, from a coarse outline. Whatever
// the tiles lack keeps its geometry (rounded to ~1 m, simplified to ~5 m).
//
// openGoblin(base) answers like js/gob's archive: info, tilesFor(bbox), query({bbox, filter}).

import { decodeTile } from "./codec.js";

const TYPES = { n: "node", w: "way", r: "relation" };
const SUFFIX = { node: [1], way: [2, 0], relation: [3] }; // openmaptiles: osm id * 10 + suffix

const intersects = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

const gunzip = (res) => new Response(res.body.pipeThrough(new DecompressionStream("gzip")));
// "goblin-0": gzipped JSON; "goblin-1": gzipped binary (js/goblin/codec.js).
const FORMATS = {
  "goblin-0": { ext: "json.gz", read: async (res) => JSON.parse(await gunzip(res).text()) },
  "goblin-1": { ext: "bin.gz", read: async (res) => decodeTile(new Uint8Array(await gunzip(res).arrayBuffer())) },
};

// bust: a fresh query string on every tile read, so none comes from a cache (for measuring).
export async function openGoblin(base, { fetch: fetchFn = globalThis.fetch, cacheSize = 64, bust = false } = {}) {
  const res = await fetchFn(`${base}/index.json`);
  if (!res.ok) throw new Error(`goblin: ${base}/index.json: HTTP ${res.status}`);
  const index = await res.json();
  const format = FORMATS[index.format || "goblin-0"];
  if (!format) throw new Error(`goblin: ${base}: unknown format ${index.format}`);
  const byTip = new Map(index.tiles.map((t) => [t.tip, t]));
  const cache = new Map(); // tip -> promise of records
  const loadTile = (tip) => {
    let p = cache.get(tip);
    if (!p) {
      const q = bust ? `?b=${Math.random().toString(36).slice(2)}` : "";
      // One file of tiles, read by byte range, or (older sidecars) a file per tile.
      const t = index.pack && byTip.get(tip);
      const req = t ? fetchFn(`${base}/${index.pack}${q}`, { headers: { Range: `bytes=${t.offset}-${t.offset + t.bytes - 1}` } }) : fetchFn(`${base}/tiles/${tip}.${format.ext}${q}`);
      p = req.then((r) => {
        if (!r.ok) throw new Error(`goblin: tile ${tip}: HTTP ${r.status}`);
        if (t && r.status !== 206) throw new Error(`goblin: tile ${tip}: no range support (HTTP ${r.status})`);
        return format.read(r);
      });
      p.catch(() => cache.delete(tip));
      cache.set(tip, p);
      while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    }
    return p;
  };
  // What the sidecar holds: its data's extent, else (older ones) its tiles'.
  const extent = index.extent || index.tiles.reduce((a, t) => [Math.min(a[0], t.bbox[0]), Math.min(a[1], t.bbox[1]), Math.max(a[2], t.bbox[2]), Math.max(a[3], t.bbox[3])], [180, 90, -180, -90]);
  const tilesFor = (bbox) => index.tiles.filter((t) => intersects(t.bbox, bbox)).map((t) => ({ tip: t.tip, zoom: t.zoom, bytes: t.bytes }));

  return {
    info: { ...index.source, goblin: base, tileCount: index.tiles.length, size: index.tiles.reduce((n, t) => n + t.bytes, 0) },
    extent,
    tilesFor,
    async query({ bbox, filter, onProgress, signal } = {}) {
      const tiles = tilesFor(bbox);
      const stats = { tiles: tiles.length, extraTiles: 0, bytes: 0, downloaded: 0, incompleteRelations: 0, outsideRelations: 0, fromTiles: 0 };
      let done = 0;
      const progress = () => onProgress?.({ phase: "tiles", done, total: tiles.length, bytes: stats.bytes, downloaded: stats.downloaded });
      progress();
      const loaded = [];
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(6, tiles.length) }, async () => {
        while (next < tiles.length) {
          const t = tiles[next++];
          signal?.throwIfAborted();
          loaded.push(await loadTile(t.tip));
          stats.bytes += t.bytes;
          stats.downloaded += t.bytes;
          done++;
          progress();
        }
      }));
      const seen = new Set();
      const out = [];
      for (const records of loaded) {
        for (const r of records) {
          const type = TYPES[r.t];
          const key = r.t + r.id;
          if (seen.has(key)) continue;
          if (!filter(r.tags, type, r.id)) continue;
          if (!intersects(r.b || [r.p[0], r.p[1], r.p[0], r.p[1]], bbox)) continue;
          seen.add(key);
          const properties = { ...r.tags, "@type": type, "@id": r.id };
          if (r.b) properties["@bbox"] = r.b;
          if (r.tl) {
            // The tiles' IDs for this feature, and for a relation its members too.
            const ids = SUFFIX[type].map((s) => r.id * 10 + s);
            if (r.m) for (const [mt, mid] of r.m) for (const s of SUFFIX[TYPES[mt]]) ids.push(mid * 10 + s);
            properties["@tile"] = ids;
            if (r.tl === "blob") properties["@blob"] = true; // a building merged with its neighbours in the tiles
            stats.fromTiles++;
          }
          if (r.m) properties["@members"] = r.m.map(([mt, mid, role]) => `${TYPES[mt]}/${mid}${role ? ` ${role}` : ""}`);
          // A coarse outline, for below zoom 14, where the tiles leave small things out ("_ov": js/main.js).
          if (!r.g && r.o) properties._ov = true;
          out.push({ type: "Feature", id: `${type}/${r.id}`, properties, geometry: r.g || r.o || { type: "Point", coordinates: r.p } });
        }
      }
      return { type: "FeatureCollection", features: out, stats };
    },
  };
}
