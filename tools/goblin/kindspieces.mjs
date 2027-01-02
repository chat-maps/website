// The by-kind copy's directory (kinds.json, tools/goblin-rs kinds) in pieces (#506): read
// whole, it's 1.5 MB on the planet, for a query of one city's cafés. The kinds' names apart,
// and the summaries by key (kindssplit.mjs, #1512), read as a query needs them; the rest is
// the root, with where each top ref's names are among them, and each piece of names' first
// (which keys a query reads, js/goblin/kinds.js kindKeysFor, says which pieces; #1549: before,
// each top ref's first and last names, `ends`):
// kinds.root.bin, packed (js/goblin/kindsroot.js, #584), saying where each piece is (`split`).
// (Before #1549, each top ref's summary and kind names were a piece too, in kinds.pieces.bin:
// its summaries are all in kinds.sums.bin now, version 2, and nothing reads it.)
// kinds.json stays, for older readers. In place, its index.json's `kinds` given `root`.
// A copy without kind names (before version 3) is left as it is.
//   node tools/goblin/kindspieces.mjs GOBLIN_DIR
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { readIndex, writeIndex } from "./indexfile.mjs";
import { packSync } from "./pack.mjs";
import { encodeRoot } from "../../js/goblin/kindsroot.js";
import { splitOf } from "./kindssplit.mjs";

/** A by-kind copy's kinds.json (in `dir`, version 3) in pieces: kinds.names.bin,
 *  kinds.sums.bin and kinds.root.bin written beside it. { root, pieces, bytes, rootBytes, whole }. */
export function writePieces(dir, indexFile = "kinds.json") {
  const whole = JSON.parse(readFileSync(`${dir}/${indexFile}`, "utf8"));
  const { refs, kinds } = whole;
  // (A top ref: [box, at, length, summary, level, big, base, dirBase, [first, last] of the names].)
  const { names, sums, split } = splitOf(kinds, refs.map((r) => r[3]));
  writeFileSync(`${dir}/${split.names}`, names);
  writeFileSync(`${dir}/${split.sums}`, sums);
  // (An older build's, gone: nothing reads it.)
  rmSync(`${dir}/kinds.pieces.bin`, { force: true });
  const rootJson = {
    version: whole.version,
    parts: whole.parts,
    ...(whole.keys && { keys: whole.keys }),
    ...(whole.covers && { covers: whole.covers }),
    split,
    count: kinds.length,
    refs: refs.map((r) => [...r.slice(0, 3), null, ...r.slice(4)]),
    lengths: [],
  };
  const root = "kinds.root.bin";
  const rootBytes = packSync(encodeRoot(rootJson));
  writeFileSync(`${dir}/${root}`, rootBytes);
  return { root, pieces: split.nameLengths.length + split.bucketLengths.length + 1, bytes: names.length + sums.length, rootBytes: rootBytes.length, whole };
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
