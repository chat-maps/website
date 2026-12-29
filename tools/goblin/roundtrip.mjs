// A themed pack (goblin-rs themed) read back as the browser reads it, against the sidecar
// it was built from: each tile's records, decoded by js/goblin/codec.js decodeTile (each
// theme's chunk, each poi piece, each huge shape as js/goblin/index.js loadBig puts it
// back), the same as the sidecar's records stored (codec.js stored), #491. With exact, every
// record the same (on the tile grid, as the sidecar's); without, the same records by type,
// id and tags (a build's own sidecar, whose shapes themed fits square).
//   node tools/goblin/roundtrip.mjs SIDECAR PACKS [exact]
import { readFileSync, openSync, readSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { decodeTile, stored, FORMAT } from "../../js/goblin/codec.js";
import { partsOf, partIndex } from "../../js/goblin/parts.js";
import { headOf } from "../../js/goblin/heads.js";
import { decodeRecords } from "./recbin.mjs";
import { geometryArea, geometryLength } from "../../js/shared/measure.js";
import { readIndex } from "./indexfile.mjs";
import { unpackSync, dictsIn } from "./pack.mjs";

const [src, packs, mode] = process.argv.slice(2);
if (!packs) throw new Error("usage: roundtrip.mjs SIDECAR PACKS [exact]");
const exact = mode === "exact";
const index = readIndex(packs), sidecar = JSON.parse(readFileSync(`${src}/index.json`, "utf8"));
if (index.format !== FORMAT) throw new Error(`format ${index.format}: this reads ${FORMAT} only`);
const parts = (index.parts ? partsOf(index.parts, "tiles") : [{ file: index.pack, start: 0 }]).map((p) => ({ ...p, fd: openSync(`${packs}/${p.file}`, "r") }));
const read = (start, n) => {
  // (A tile too big for a part is cut into several, cellparts.)
  const buf = Buffer.alloc(n);
  for (let at = 0; at < n;) {
    const i = partIndex(parts, start + at), stop = Math.min(n, (parts[i + 1]?.start ?? Infinity) - start);
    const got = readSync(parts[i].fd, buf, at, stop - at, start + at - parts[i].start);
    if (!got) throw new Error(`${parts[i].file}: ends early`);
    at += got;
  }
  return buf;
};
// (As JSON, the same. Its keys sorted, most records' text is the same, a quick check; else as
// parsed, which any order of keys meets.)
const sorted = (o) => { const out = {}; for (const k of Object.keys(o).sort()) out[k] = o[k]; return out; };
const sameJson = (g, w) => { const a = JSON.stringify(sorted(g)), b = JSON.stringify(sorted(w)); return a === b || isDeepStrictEqual(JSON.parse(a), JSON.parse(b)); };
const dicts = dictsIn(packs);
const unz = (b) => (b.length ? unpackSync(b, dicts) : Buffer.alloc(0));
// A relation's own box (its members', stops and all, wider than its shape's): a pack keeps it
// with a huge shape, else gives its shape's, as stored does.
const ownBox = new Map();
const asPacked = (r) => {
  if (r.t === "r" && r.b) ownBox.set(`r/${r.id}`, r.b);
  return stored(r);
};
const outline = (at, length) => {
  const i = partIndex(index.outlines.map((start) => ({ start })), at), from = at - index.outlines[i];
  return readFileSync(`${packs}/outlines.${i}.pack`).subarray(from, from + length);
};
const sourceOf = (tip) => {
  const ext = sidecar.tileExt || "json.zst";
  const data = readFileSync(`${src}/tiles/${tip}.${ext}`);
  const raw = zstdDecompressSync(data);
  return (ext.startsWith("rec.") ? decodeRecords(raw) : JSON.parse(raw.toString())).filter((r) => !(r.t === "w" && !Object.keys(r.tags || {}).length)).map(asPacked); // (not ways kept for their shape alone: themed.rs shape_only)
};
const key = (r) => `${r.t}/${r.id}`;
const fail = (what) => { console.error(`differ: ${what}`); process.exit(1); };
let n = 0, records = 0;
for (const t of index.tiles) {
  const bytes = read(t.offset, t.bytes);
  let at = 0;
  const take = (m) => bytes.subarray(at, (at += m));
  const head = headOf(unz(take(t.head)).toString() || "{}");
  take(t.wayNames);
  // (poi in pieces, another theme in blocks, #724: each packed on its own.)
  const sizes = (m, i) => (i === 0 && t.pieces ? t.pieces : i && t.blocks?.[i]?.length ? t.blocks[i].map((b) => b[0]) : [m]);
  const got = t.chunks.flatMap((m, i) => (!m ? [] : sizes(m, i).flatMap((p) => decodeTile(unz(take(p))))));
  const end = at, byKey = new Map(got.map((r) => [key(r), r]));
  const huge = new Set((head.big || []).map(([ty, id]) => `${ty}/${id}`)), plain = new Set();
  for (const [type, id, kind, off, length] of head.big || []) {
    const r = byKey.get(`${type}/${id}`);
    if (!r) fail(`tile ${t.tip}: a huge shape of ${type}/${id}, not in its chunks`);
    // (A negative off, #930: another tile's copy, from this tile's start.)
    // (An outline, #989: in the outlines' files.)
    const [b] = decodeTile(unz(kind === "c" && index.outlines ? outline(off, length) : off < 0 ? read(t.offset + off, length) : bytes.subarray(end + off, end + off + length)));
    // (Its coarse outline, #905: the build's own, a shape of the same type; not the sidecar's.)
    if (kind === "c") {
      const full = (head.big || []).find(([ty, i, k]) => ty === type && i === id && k !== "c");
      if (!b.g || !full) fail(`tile ${t.tip}: ${type}/${id}: a coarse outline, ${b.g ? "but no shape" : "empty"}`);
      continue;
    }
    r[kind] = b.g;
    if (kind === "g" && b.sq !== undefined) r.sq = b.sq;
    // (One in runs, goblin-rs runs.rs, has its nearly square rings as any others.)
    else if (kind === "g") plain.add(`${type}/${id}`);
  }
  ownBox.clear(); // (this tile's relations only: memory, the planet's are many)
  const want = sourceOf(t.tip);
  if (want.length !== got.length) fail(`tile ${t.tip}: ${got.length} records, the sidecar's ${want.length}`);
  for (const w of want) {
    const g = byKey.get(key(w));
    if (!g) fail(`tile ${t.tip}: ${key(w)} missing`);
    if (plain.has(key(w))) delete w.sq;
    if (!("p" in w) && huge.has(key(w))) delete g.p; // (a huge shape's point, in its chunk)
    // (A huge shape's area, the build's own tag (themed.rs size_tag, #856): its shape's, to
    // within the packs' rounding; then as the sidecar has it, without.)
    if (g.tags && "@size" in g.tags && !(w.tags && "@size" in w.tags)) {
      const shape = g.g || g.o, real = shape ? geometryArea(shape) : 0;
      if (!/Polygon$/.test(shape?.type || "") || Math.abs(+g.tags["@size"] - real) > 1e-3 * real + 1) fail(`tile ${t.tip}: ${key(w)}: @size ${g.tags["@size"]}, its shape's ${Math.round(real)} m²`);
      const { "@size": _, ...rest } = g.tags;
      g.tags = rest;
    }
    // (A huge line's length, the build's own tag (themed.rs size_tag, #948): its shape's, to
    // within the packs' rounding; then as the sidecar has it, without.)
    if (g.tags && "@length" in g.tags && !(w.tags && "@length" in w.tags)) {
      const shape = g.g || g.o, real = shape ? geometryLength(shape) : 0;
      if (!/LineString$/.test(shape?.type || "") || Math.abs(+g.tags["@length"] - real) > 1e-3 * real + 1) fail(`tile ${t.tip}: ${key(w)}: @length ${g.tags["@length"]}, its shape's ${Math.round(real)} m`);
      const { "@length": _, ...rest } = g.tags;
      g.tags = rest;
    }
    // (A record's popularity, the build's own tag with QRANK (qrank.rs pop_tag, #869): a
    // rank, then as the sidecar has it, without.)
    if (g.tags && "@pop" in g.tags && !(w.tags && "@pop" in w.tags)) {
      if (!/^[1-9]\d{0,2}$/.test(g.tags["@pop"]) || !g.tags.wikidata) fail(`tile ${t.tip}: ${key(w)}: @pop ${g.tags["@pop"]}, wikidata ${g.tags.wikidata}`);
      const { "@pop": _, ...rest } = g.tags;
      g.tags = rest;
    }
    // (An address's town and region, the build's own tags (themed.rs address_towns): on an
    // address only, then as the sidecar has it, without.)
    if (g.tags && ("@town" in g.tags || "@region" in g.tags) && !(w.tags && ("@town" in w.tags || "@region" in w.tags))) {
      if (!g.tags["addr:housenumber"] || !(g.tags["addr:street"] || g.tags["addr:place"])) fail(`tile ${t.tip}: ${key(w)}: @town ${g.tags["@town"]} on no address`);
      const { "@town": _t, "@region": _r, ...rest } = g.tags;
      g.tags = rest;
    }
    if (g.b && isDeepStrictEqual(g.b, ownBox.get(key(w)))) g.b = w.b;
    // (A huge shape's box, in its chunk, to 1e-5°.)
    if (g.b && w.b && g.b.length === w.b.length && g.b.every((v, i) => Math.abs(v - w.b[i]) <= 1.01e-5)) g.b = w.b;
    if (exact ? !sameJson(g, w) : !isDeepStrictEqual(g.tags, w.tags)) fail(`tile ${t.tip}: ${key(w)}\n  pack:    ${JSON.stringify(g).slice(0, 300)}\n  sidecar: ${JSON.stringify(w).slice(0, 300)}\n  keys differing: ${[...new Set([...Object.keys(g), ...Object.keys(w)])].filter((k) => JSON.stringify(g[k]) !== JSON.stringify(w[k])).map((k) => `${k}: ${JSON.stringify(g[k])} vs ${JSON.stringify(w[k])}`).join(", ")}`);
  }
  n++, (records += want.length);
}
console.log(`${n} tiles, ${records} records: as the sidecar's${exact ? ", exactly" : ""}`);
