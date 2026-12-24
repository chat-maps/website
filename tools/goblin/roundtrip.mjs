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
import { decodeTile, stored, toCell, toCoarse, fromCell, COARSE, FORMATS } from "../../js/goblin/codec.js";
import { partsOf } from "../../js/goblin/parts.js";
import { decodeRecords } from "./recbin.mjs";
import { themeOf, THEMES } from "../../js/goblin/themes.js";
import { geometryArea } from "../../js/shared/measure.js";
import { readIndex } from "./indexfile.mjs";
import { unpackSync } from "./unpack.mjs";

const [src, packs, mode] = process.argv.slice(2);
if (!packs) throw new Error("usage: roundtrip.mjs SIDECAR PACKS [exact]");
const exact = mode === "exact";
const index = readIndex(packs), sidecar = JSON.parse(readFileSync(`${src}/index.json`, "utf8"));
if (!FORMATS.includes(index.format)) throw new Error(`format ${index.format}: this reads ${FORMATS.join(" and ")} only`);
// goblin-15 (#933): a line on the coarse grid is the sidecar's own on it, point for point.
// Which are is the build's to say (codec.rs coarse_of): here, any land's line may be, whole.
const onCoarse = (l) => l.map((p) => fromCell(...toCell(p).map((v) => COARSE * toCoarse(v))));
let coarseLines = 0;
const likePack = (got, want) => {
  if (!Array.isArray(want) || isDeepStrictEqual(got, want)) return want;
  if (Array.isArray(want[0]?.[0])) return want.map((x, i) => likePack(got?.[i], x));
  const snapped = Array.isArray(want[0]) ? onCoarse(want) : want;
  if (isDeepStrictEqual(got, snapped)) { coarseLines++; return snapped; }
  return want;
};
const parts = (index.parts ? partsOf(index.parts, "tiles") : [{ file: index.pack, start: 0 }]).map((p) => ({ ...p, fd: openSync(`${packs}/${p.file}`, "r") }));
const read = (start, n) => {
  const part = parts.findLast((p) => p.start <= start);
  const buf = Buffer.alloc(n);
  readSync(part.fd, buf, 0, n, start - part.start);
  return buf;
};
const unz = (b) => (b.length ? unpackSync(b) : Buffer.alloc(0));
// A relation's own box (its members', stops and all, wider than its shape's): a pack keeps it
// with a huge shape, else gives its shape's, as stored does.
const ownBox = new Map();
const asPacked = (r) => {
  if (r.t === "r" && r.b) ownBox.set(`r/${r.id}`, r.b);
  return stored(r);
};
const sourceOf = (tip) => {
  const ext = sidecar.tileExt || "json.gz";
  const data = readFileSync(`${src}/tiles/${tip}.${ext}`);
  const raw = ext.endsWith(".zst") ? zstdDecompressSync(data) : unpackSync(data);
  return (ext.startsWith("rec.") ? decodeRecords(raw) : JSON.parse(raw.toString())).filter((r) => !(r.t === "w" && !Object.keys(r.tags || {}).length)).map(asPacked); // (not ways kept for their shape alone: themed.rs shape_only)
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
  // (poi in pieces, another theme in blocks, #724: each gzipped on its own.)
  const sizes = (m, i) => (i === 0 && t.pieces ? t.pieces : i && t.blocks?.[i]?.length ? t.blocks[i].map((b) => b[0]) : [m]);
  const got = t.chunks.flatMap((m, i) => (!m ? [] : sizes(m, i).flatMap((p) => decodeTile(unz(take(p))))));
  const end = at, byKey = new Map(got.map((r) => [key(r), r]));
  for (const [type, id, kind, off, length] of head.big || []) {
    const r = byKey.get(`${type}/${id}`);
    if (!r) fail(`tile ${t.tip}: a huge shape of ${type}/${id}, not in its chunks`);
    // (A negative off, #930: another tile's copy, from this tile's start.)
    const [b] = decodeTile(unz(off < 0 ? read(t.offset + off, length) : bytes.subarray(end + off, end + off + length)));
    // (Its coarse outline, #905: the build's own, a shape of the same type; not the sidecar's.)
    if (kind === "c") {
      const full = (head.big || []).find(([ty, i, k]) => ty === type && i === id && k !== "c");
      if (!b.g || !full) fail(`tile ${t.tip}: ${type}/${id}: a coarse outline, ${b.g ? "but no shape" : "empty"}`);
      continue;
    }
    r[kind] = b.g;
    if (kind === "g" && b.sq !== undefined) r.sq = b.sq;
  }
  const want = sourceOf(t.tip);
  if (want.length !== got.length) fail(`tile ${t.tip}: ${got.length} records, the sidecar's ${want.length}`);
  for (const w of want) {
    const g = byKey.get(key(w));
    if (!g) fail(`tile ${t.tip}: ${key(w)} missing`);
    if (!("p" in w) && (head.big || []).some(([ty, id]) => `${ty}/${id}` === key(w))) delete g.p; // (a huge shape's point, in its chunk)
    // (A huge shape's area, the build's own tag (themed.rs size_tag, #856): its shape's, to
    // within the packs' rounding; then as the sidecar has it, without.)
    if (g.tags && "@size" in g.tags && !(w.tags && "@size" in w.tags)) {
      const shape = g.g || g.o, real = shape ? geometryArea(shape) : 0;
      if (!/Polygon$/.test(shape?.type || "") || Math.abs(+g.tags["@size"] - real) > (index.format === "goblin-15" ? 5e-3 : 1e-3) * real + 1) fail(`tile ${t.tip}: ${key(w)}: @size ${g.tags["@size"]}, its shape's ${Math.round(real)} m²`);
      const { "@size": _, ...rest } = g.tags;
      g.tags = rest;
    }
    // (A record's popularity, the build's own tag with QRANK (qrank.rs pop_tag, #869): a
    // rank, then as the sidecar has it, without.)
    if (g.tags && "@pop" in g.tags && !(w.tags && "@pop" in w.tags)) {
      if (!/^[1-9]\d{0,2}$/.test(g.tags["@pop"]) || !g.tags.wikidata) fail(`tile ${t.tip}: ${key(w)}: @pop ${g.tags["@pop"]}, wikidata ${g.tags.wikidata}`);
      const { "@pop": _, ...rest } = g.tags;
      g.tags = rest;
    }
    if (g.b && isDeepStrictEqual(g.b, ownBox.get(key(w)))) g.b = w.b;
    // (A huge shape's box, in its chunk, to 1e-5°.)
    if (g.b && w.b && g.b.length === w.b.length && g.b.every((v, i) => Math.abs(v - w.b[i]) <= 1.01e-5)) g.b = w.b;
    if (index.format === "goblin-15" && THEMES[themeOf(w)] === "land") {
      for (const k of ["g", "o"]) if (w[k]?.coordinates && g[k]?.coordinates) w[k] = { ...w[k], coordinates: likePack(g[k].coordinates, w[k].coordinates) };
      // (Its box: its shape's, as moved.)
      if (w.g) w.b = stored(w).b;
      // (A huge shape's box, in its chunk, is the sidecar's.)
      if (g.b && w.b && g.b.every((v, i) => Math.abs(v - w.b[i]) <= 3e-5)) g.b = w.b;
    }
    if (exact ? !isDeepStrictEqual(JSON.parse(JSON.stringify(g)), JSON.parse(JSON.stringify(w))) : !isDeepStrictEqual(g.tags, w.tags)) fail(`tile ${t.tip}: ${key(w)}\n  pack:    ${JSON.stringify(g).slice(0, 300)}\n  sidecar: ${JSON.stringify(w).slice(0, 300)}\n  keys differing: ${[...new Set([...Object.keys(g), ...Object.keys(w)])].filter((k) => JSON.stringify(g[k]) !== JSON.stringify(w[k])).map((k) => `${k}: ${JSON.stringify(g[k])} vs ${JSON.stringify(w[k])}`).join(", ")}`);
  }
  n++, (records += want.length);
}
console.log(`${n} tiles, ${records} records: as the sidecar's${exact ? ", exactly" : ""}${coarseLines ? `, but ${coarseLines} lines on the coarse grid` : ""}`);
