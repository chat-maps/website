// SPDX-License-Identifier: AGPL-3.0-only
// The map's reader with the latest edits (#640, js/shared/latest.js): the full build, and each
// layer over it, a small build of what's changed (in one file, goblin-rs onefile.rs). Each is
// asked the same, at once; what a layer replaces is left out of those it's over (its hide.bin).
import { openGoblin } from "./index.js";
import { unpack } from "./unpack.js";
import { readLatest, buildUrl } from "../shared/latest.js";

const TYPE = { node: 0, way: 1, relation: 2 };
const dec = new TextDecoder();

/** Where each file is in a layer's: name -> [from, how long], from its front. */
export function placesIn(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 12 || dec.decode(b.subarray(0, 8)) !== "furflay1") throw new Error("goblin: not a layer");
  const end = 12 + v.getUint32(8, true), places = new Map();
  for (let p = 12, at = end; p < end;) {
    const n = v.getUint16(p, true), len = Number(v.getBigUint64(p + 2 + n, true));
    places.set(dec.decode(b.subarray(p + 2, p + 2 + n)), [at, len]);
    at += len;
    p += 10 + n;
  }
  return places;
}

/** A layer's files, as a fetch of `${url}/<file>`: those at its front (`first` bytes, read now)
 *  from there, the others by their range of it. */
async function layerFetch(url, first, fetch) {
  const name = url.split("/").pop();
  const read = async (a, b) => {
    // (Each range at an address of its own: js/shared/rangefetch.js.)
    const r = await fetch(`${url}?r=${a}-${b}`, { headers: { Range: `bytes=${a}-${b - 1}` } });
    if (r.status !== 206) throw new Error(`goblin: ${name}: HTTP ${r.status}`);
    return r;
  };
  const front = new Uint8Array(await (await read(0, first)).arrayBuffer()), places = placesIn(front);
  return async (file, init) => {
    const place = places.get(file.slice(url.length + 1).split("?")[0]);
    if (!place) return new Response(null, { status: 404 });
    const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range ?? "");
    const a = place[0] + (m ? +m[1] : 0), b = place[0] + (m ? Math.min(+m[2] + 1, place[1]) : place[1]), status = m ? 206 : 200;
    if (b <= front.length) return new Response(front.slice(a, b), { status });
    return new Response(await (await read(a, b)).arrayBuffer(), { status });
  };
}

/** What a layer replaces, from its hide.bin (zstd: each one's type << 60 | id, in order, as its
 *  gap from the one before; varints): has(type, id). */
export async function hidden(bytes) {
  const raw = bytes.length ? await unpack(bytes) : bytes;
  const ids = [[], [], []];
  let t = 0, id = 0;
  for (let at = 0; at < raw.length;) {
    let n = 0, by = 1, from = at;
    while (raw[at] > 127) { n += (raw[at++] & 127) * by; by *= 128; }
    n += raw[at++] * by;
    if (n > Number.MAX_SAFE_INTEGER) {
      // (To another type: past what a number holds.)
      let g = 0n;
      for (let k = at - 1; k >= from; k--) g = (g << 7n) | BigInt(raw[k] & 127);
      const k = (BigInt(t) << 60n) + BigInt(id) + g;
      t = Number(k >> 60n);
      id = Number(k & ((1n << 60n) - 1n));
    } else id += n;
    ids[t].push(id);
  }
  const of = ids.map((l) => Float64Array.from(l));
  return (type, id) => {
    const l = of[TYPE[type]];
    let lo = 0, hi = l.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (l[m] < id) lo = m + 1; else hi = m; }
    return l[lo] === id;
  };
}

/** The full build that `url`'s latest.json names, with its layers over it, as openGoblin gives
 *  a build. opts: openGoblin's; at(name): where a build is. */
export async function openLatest(url, { fetch = (...a) => globalThis.fetch(...a), at = buildUrl, ...opts } = {}) {
  const said = await readLatest(url, fetch);
  const [full, ...layers] = await Promise.all([openGoblin(at(said.build), { ...opts, fetch }), ...said.layers.map(async (l) => {
    const base = `${url}/${l.name}.layer`, read = await layerFetch(base, l.first, fetch);
    const [goblin, hides] = await Promise.all([l.has ? openGoblin(base, { ...opts, fetch: read }) : null, read(`${base}/hide.bin`).then(async (r) => hidden(new Uint8Array(await r.arrayBuffer())))]);
    return { goblin, hides };
  })]);
  // (Each build, and what the layers over it replace.)
  const all = [{ goblin: full, hides: layers.map((l) => l.hides) }, ...layers.map((l, i) => ({ goblin: l.goblin, hides: layers.slice(i + 1).map((x) => x.hides) }))].filter((x) => x.goblin);
  const each = (fn) => Promise.all(all.map((x) => fn(x.goblin)));
  return {
    ...full,
    info: { ...full.info, latest: said.to },
    tileBytes: async (bbox) => (await each((g) => g.tileBytes(bbox))).reduce((n, b) => n + b, 0),
    prefetch: (bbox) => { for (const { goblin } of all) goblin.prefetch(bbox); },
    // (A feature from another of them: left as it is.)
    shapesFor: async (features, o) => ({ stats: { reads: (await each((g) => g.shapesFor(features, o))).flatMap((r) => r.stats.reads) } }),
    async query({ onProgress, ...q }) {
      const now = [];
      const got = await Promise.all(all.map(({ goblin }, i) => goblin.query({ ...q, ...(onProgress && { onProgress: (p) => { now[i] = p; onProgress({ ...now[0], ...p, ...sums(now.filter(Boolean)) }); } }) })));
      const stats = { ...got[0].stats, ...sums(got.map((g) => g.stats)) };
      if (q.plan) {
        const themes = {};
        for (const g of got) for (const [k, n] of Object.entries(g.themes)) themes[k] = (themes[k] || 0) + n;
        return { bytes: got.reduce((n, g) => n + g.bytes, 0), themes, stats };
      }
      const features = got.flatMap((g, i) => { const { hides } = all[i]; return hides.length ? g.features.filter(({ properties: p }) => !hides.some((has) => has(p["@type"], p["@id"]))) : g.features; });
      return { type: "FeatureCollection", features, stats };
    },
  };
}
/** What they each say, as one: the numbers added up, what was read together. */
function sums(of) {
  const out = {};
  for (const s of of) for (const [k, v] of Object.entries(s)) {
    if (k === "themes") out[k] = (out[k] || 0) | v;
    else if (typeof v === "number") out[k] = (out[k] || 0) + v;
    else if (k === "reads") out[k] = [...(out[k] || []), ...v];
  }
  return out;
}
