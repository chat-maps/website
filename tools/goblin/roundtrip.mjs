// A themed pack (goblin-rs themed) read back as the browser reads it, against the sidecar
// it was built from: each tile's records, decoded by js/goblin/codec.js decodeTile (each
// theme's chunk, each poi piece, each huge shape as js/goblin/index.js loadBig puts it
// back), the same as the sidecar's records stored (codec.js stored), #491. With packs
// left at ~1 m (the default; #646) every record the same; with GRID=2's, the same records, by type,
// id and tags (their shapes snapped).
//   node tools/goblin/roundtrip.mjs SIDECAR PACKS [exact]
import { readFileSync, openSync, readSync } from "node:fs";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { decodeTile, stored, PACK_CODEC } from "../../js/goblin/codec.js";
import { partsOf } from "../../js/goblin/parts.js";
import { decodeRecords } from "./recbin.mjs";
import { readIndex } from "./indexfile.mjs";

const [src, packs, mode] = process.argv.slice(2);
if (!packs) throw new Error("usage: roundtrip.mjs SIDECAR PACKS [exact]");
const exact = mode === "exact";
const index = readIndex(packs), sidecar = JSON.parse(readFileSync(`${src}/index.json`, "utf8"));
const codec = PACK_CODEC[index.format];
if (!codec) throw new Error(`format ${index.format} isn't a themed pack`);
const parts = (index.parts ? partsOf(index.parts, "tiles") : [{ file: index.pack, start: 0 }]).map((p) => ({ ...p, fd: openSync(`${packs}/${p.file}`, "r") }));
const read = (start, n) => {
  const part = parts.findLast((p) => p.start <= start);
  const buf = Buffer.alloc(n);
  readSync(part.fd, buf, 0, n, start - part.start);
  return buf;
};
const unz = (b) => (b.length ? gunzipSync(b) : Buffer.alloc(0));
// A record as a pack keeps it: stored; a relation without its shape, its members' (#646),
// but with its point and box.
const asPacked = (r) => (r.t !== "r" ? stored(r) : (({ g, o, sq, ...x }) => ({ ...x, b: x.b ?? stored(r).b }))(r));
const sourceOf = (tip) => {
  const ext = sidecar.tileExt || "json.gz";
  const data = readFileSync(`${src}/tiles/${tip}.${ext}`);
  const raw = ext.endsWith(".zst") ? zstdDecompressSync(data) : gunzipSync(data);
  return (ext.startsWith("rec.") ? decodeRecords(raw) : JSON.parse(raw.toString())).map(asPacked);
};
const key = (r) => `${r.t}/${r.id}`;
const fail = (what) => { console.error(`differ: ${what}`); process.exit(1); };
let n = 0, records = 0;
for (const t of index.tiles) {
  const bytes = read(t.offset, t.bytes);
  let at = 0;
  const take = (m) => bytes.subarray(at, (at += m));
  const head = JSON.parse(unz(take(t.head)).toString() || "{}");
  take(t.wayNames);
  const all = t.chunks.flatMap((m, i) => (!m ? [] : i === 0 && t.pieces ? t.pieces.flatMap((p) => decodeTile(unz(take(p)), codec)) : decodeTile(unz(take(m)), codec)));
  // (A way kept for its shape alone, a relation's member, is in each of its relations'
  // themes, #646: once, the same in each.)
  const byKey = new Map();
  for (const r of all) {
    const k = key(r), was = byKey.get(k);
    if (was && !(r.t === "w" && !Object.keys(r.tags).length && isDeepStrictEqual(was, r))) fail(`tile ${t.tip}: ${k} twice`);
    byKey.set(k, r);
  }
  const got = [...byKey.values()], end = at;
  for (const [type, id, kind, off, length] of head.big || []) {
    const r = byKey.get(`${type}/${id}`);
    if (!r) fail(`tile ${t.tip}: a huge shape of ${type}/${id}, not in its chunks`);
    const [b] = decodeTile(unz(bytes.subarray(end + off, end + off + length)), codec);
    r[kind] = b.g;
    if (kind === "g" && b.sq !== undefined) r.sq = b.sq;
  }
  const want = sourceOf(t.tip);
  if (want.length !== got.length) fail(`tile ${t.tip}: ${got.length} records, the sidecar's ${want.length}`);
  for (const w of want) {
    const g = byKey.get(key(w));
    if (!g) fail(`tile ${t.tip}: ${key(w)} missing`);
    if (!("p" in w) && (head.big || []).some(([ty, id]) => `${ty}/${id}` === key(w))) delete g.p; // (a huge shape's point, in its chunk)
    // (A huge shape's box, in its chunk, to 1e-5°.)
    if (g.b && w.b && g.b.length === w.b.length && g.b.every((v, i) => Math.abs(v - w.b[i]) <= 1.01e-5)) g.b = w.b;
    if (exact ? !isDeepStrictEqual(JSON.parse(JSON.stringify(g)), JSON.parse(JSON.stringify(w))) : !isDeepStrictEqual(g.tags, w.tags)) fail(`tile ${t.tip}: ${key(w)}\n  pack:    ${JSON.stringify(g).slice(0, 300)}\n  sidecar: ${JSON.stringify(w).slice(0, 300)}\n  keys differing: ${[...new Set([...Object.keys(g), ...Object.keys(w)])].filter((k) => JSON.stringify(g[k]) !== JSON.stringify(w[k])).map((k) => `${k}: ${JSON.stringify(g[k])} vs ${JSON.stringify(w[k])}`).join(", ")}`);
  }
  n++, (records += want.length);
}
console.log(`${n} tiles, ${records} records: as the sidecar's${exact ? ", exactly" : ""}`);
