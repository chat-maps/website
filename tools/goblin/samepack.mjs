// Two goblin packs (themed.mjs or goblin-rs themed) hold the same things, however each
// was gzipped: each tile's head, way names, theme chunks and huge shapes, decoded.
// (goblin-rs gzips with libdeflate, so its bytes differ from themed.mjs's, and so may its
// choice of whole tag sets or key sets for a chunk: both decode the same.)
//   node tools/goblin/samepack.mjs DIR_A DIR_B
import { readFileSync, openSync, readSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { decodeTile } from "../../js/goblin/codec.js";
import { readIndex, writeIndex } from "./indexfile.mjs";

const [a, b] = process.argv.slice(2);
const open = (dir) => {
  const index = readIndex(dir);
  const parts = (index.parts || [{ file: index.pack, start: 0 }]).map((p) => ({ ...p, fd: openSync(`${dir}/${p.file}`, "r") }));
  const read = (start, n) => {
    let part = parts[0];
    for (const p of parts) if (p.start <= start) part = p;
    const buf = Buffer.alloc(n);
    readSync(part.fd, buf, 0, n, start - part.start);
    return buf;
  };
  // (goblin-N: codec N - 1, to goblin-9; goblin-10 is goblin-9's, with poi in pieces.)
  const codec = Math.min(8, Number(index.format.split("-")[1]) - 1);
  return { index, read, codec };
};
const A = open(a), B = open(b);
const fail = (what) => { console.error(`differ: ${what}`); process.exit(1); };
const strip = ({ tiles, parts, pack, ...rest }) => JSON.parse(JSON.stringify(rest)); // (not readIndex's mark of tiles.bin)
if (!isDeepStrictEqual(strip(A.index), strip(B.index))) fail("index.json, besides its tiles");
if (A.index.tiles.length !== B.index.tiles.length) fail("tile count");
const unz = (buf) => (buf.length ? gunzipSync(buf) : Buffer.alloc(0));
// A tile: { head (its big list without offsets), names, chunks: records, big: records }.
const tile = (P, t) => {
  const bytes = P.read(t.offset, t.bytes);
  let at = 0;
  const take = (n) => bytes.subarray(at, (at += n));
  const head = JSON.parse(unz(take(t.head)).toString());
  const names = unz(take(t.wayNames)).toString("latin1");
  // (poi in pieces, goblin-10: each decoded apart, as its records in turn.)
  const chunks = t.chunks.map((n, i) => (!n ? [] : i === 0 && t.pieces ? t.pieces.flatMap((m) => decodeTile(unz(take(m)), P.codec)) : decodeTile(unz(take(n)), P.codec)));
  const from = at;
  const big = (head.big || []).map((e) => decodeTile(unz(bytes.subarray(from + e[3], from + e[3] + e[4])), P.codec));
  head.big = (head.big || []).map(([t, id, kind, , , ...rest]) => [t, id, kind, ...rest]);
  const { offset, bytes: _b, head: _h, wayNames: _w, chunks: _c, pieces: _p, big: _g, ...meta } = t;
  return { meta, head, names, chunks, big };
};
let n = 0;
for (let i = 0; i < A.index.tiles.length; i++) {
  const ta = tile(A, A.index.tiles[i]), tb = tile(B, B.index.tiles[i]);
  for (const k of ["meta", "head", "names", "chunks", "big"]) if (!isDeepStrictEqual(ta[k], tb[k])) fail(`tile ${A.index.tiles[i].tip}: ${k}`);
  n++;
}
console.log(`${n} tiles: the same`);
