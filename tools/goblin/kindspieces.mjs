// The by-kind copy's directory (kinds.json, tools/goblin-rs kinds) in pieces (#506): read
// whole, it's 1.5 MB on the planet, for a query of one city's cafés. Each of its top
// refs' summary and kind names is a piece, packed (zstd, #1190), side by side in kinds.pieces.bin; the
// rest is the root, with each top ref's first and last kind names (which keys a query
// reads, js/goblin/kinds.js kindKeysFor, says which pieces): kinds.root.bin, packed
// too (js/goblin/kindsroot.js, #584).
// And for readers that can (tools/sql-rs kinds.rs, #1512), the same split two ways, as a query
// with one tag doesn't need a summary, nor any but its own kinds' names: the kinds' names, in
// order, NAMES_EVERY a piece (newline-joined, packed) in kinds.names.bin, the root saying
// each piece's first name and length; and each top ref's summary alone, packed, in
// kinds.sums.bin, the root saying each's length (its `split`).
// kinds.json stays, for older readers. In place, its index.json's `kinds` given `root`.
// A copy without kind names (before version 3) is left as it is.
//   node tools/goblin/kindspieces.mjs GOBLIN_DIR
import { readFileSync, writeFileSync } from "node:fs";
import { readIndex, writeIndex } from "./indexfile.mjs";
import { packSync } from "./pack.mjs";
import { encodeRoot } from "../../js/goblin/kindsroot.js";

const NAMES_EVERY = 512;

/** A by-kind copy's kinds.json (in `dir`, version 3) in pieces: kinds.pieces.bin and
 *  kinds.root.bin written beside it. { root, pieces, bytes, rootBytes, whole }. */
export function writePieces(dir, indexFile = "kinds.json") {
  const whole = JSON.parse(readFileSync(`${dir}/${indexFile}`, "utf8"));
  const { refs, kinds } = whole;
  // (A top ref: [box, at, length, summary, level, big, base, dirBase, [first, last] of the names].)
  const bufs = refs.map((r) => {
    const [lo, hi] = r[8];
    return packSync(JSON.stringify([r[3], kinds.slice(lo, hi + 1)]));
  });
  const file = "kinds.pieces.bin";
  writeFileSync(`${dir}/${file}`, Buffer.concat(bufs));
  // (The split, #1512.)
  const nameBufs = [], heads = [];
  for (let i = 0; i < kinds.length; i += NAMES_EVERY) {
    heads.push(kinds[i]);
    nameBufs.push(packSync(kinds.slice(i, i + NAMES_EVERY).join("\n")));
  }
  const sumBufs = refs.map((r) => packSync(JSON.stringify(r[3])));
  writeFileSync(`${dir}/kinds.names.bin`, Buffer.concat(nameBufs));
  writeFileSync(`${dir}/kinds.sums.bin`, Buffer.concat(sumBufs));
  const split = { names: "kinds.names.bin", every: NAMES_EVERY, heads, nameLengths: nameBufs.map((b) => b.length), sums: "kinds.sums.bin", sumLengths: sumBufs.map((b) => b.length) };
  const rootJson = {
    version: whole.version,
    parts: whole.parts,
    ...(whole.keys && { keys: whole.keys }),
    ...(whole.covers && { covers: whole.covers }),
    file,
    split,
    count: kinds.length,
    refs: refs.map((r) => [...r.slice(0, 3), null, ...r.slice(4)]),
    ends: refs.map((r) => [kinds[r[8][0]], kinds[r[8][1]]]),
    lengths: bufs.map((b) => b.length),
  };
  const root = "kinds.root.bin";
  const rootBytes = packSync(encodeRoot(rootJson));
  writeFileSync(`${dir}/${root}`, rootBytes);
  return { root, pieces: refs.length, bytes: bufs.reduce((n, b) => n + b.length, 0), rootBytes: rootBytes.length, whole };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir] = process.argv.slice(2);
  if (!dir) throw new Error("usage: node tools/goblin/kindspieces.mjs GOBLIN_DIR");
  const index = readIndex(dir);
  const c = index.kinds;
  if (c?.version !== 3) {
    console.log(`kindspieces: ${dir}: no by-kind copy with kind names (version 3): left as it is`);
    process.exit(0);
  }
  const { root, pieces, bytes, rootBytes, whole } = writePieces(dir, c.index);
  writeIndex(dir, { ...index, kinds: { ...c, root } });
  const kb = (n) => `${(n / 1e3).toFixed(0)} kB`;
  console.log(`kindspieces: ${pieces} pieces, ${kb(bytes)} in all; ${root} ${kb(rootBytes)}; ${c.index} ${kb(packSync(JSON.stringify(whole)).length)} packed`);
}
