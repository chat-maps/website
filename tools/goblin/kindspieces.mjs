// The by-kind copy's directory (kinds.json, tools/goblin-rs kinds) in pieces (#506): read
// whole, it's 1.5 MB on the planet, for a query of one city's cafés. Each of its top
// refs' summary and kind names is a piece, gzipped, side by side in kinds.pieces.bin; the
// rest is the root, with each top ref's first and last kind names (which keys a query
// reads, js/goblin/kinds.js kindKeysFor, says which pieces): kinds.root.bin, gzipped
// (js/goblin/kindsroot.js, #584), or where that can't say it, kinds.root.json.
// kinds.json stays, for older readers. In place, its index.json's `kinds` given `root`.
// A copy without kind names (before version 3, or the named-areas copy) is left as it is.
//   node tools/goblin/kindspieces.mjs GOBLIN_DIR
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { readIndex, writeIndex } from "./indexfile.mjs";
import { binaryRoot, encodeRoot } from "../../js/goblin/kindsroot.js";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("usage: node tools/goblin/kindspieces.mjs GOBLIN_DIR");
const index = readIndex(dir);
const c = index.kinds;
if (c?.version !== 3) {
  console.log(`kindspieces: ${dir}: no by-kind copy with kind names (version 3): left as it is`);
  process.exit(0);
}
const whole = JSON.parse(readFileSync(`${dir}/${c.index}`, "utf8"));
const { refs, kinds } = whole;
// (A top ref: [box, at, length, summary, level, big, base, dirBase, [first, last] of the names].)
const bufs = refs.map((r) => {
  const [lo, hi] = r[8];
  return gzipSync(JSON.stringify([r[3], kinds.slice(lo, hi + 1)]), { level: 9 });
});
const file = "kinds.pieces.bin";
writeFileSync(`${dir}/${file}`, Buffer.concat(bufs));
const rootJson = {
  version: whole.version,
  parts: whole.parts,
  ...(whole.keys && { keys: whole.keys }),
  ...(whole.covers && { covers: whole.covers }),
  file,
  count: kinds.length,
  refs: refs.map((r) => [...r.slice(0, 3), null, ...r.slice(4)]),
  ends: refs.map((r) => [kinds[r[8][0]], kinds[r[8][1]]]),
  lengths: bufs.map((b) => b.length),
};
const root = binaryRoot(rootJson) ? "kinds.root.bin" : "kinds.root.json";
const rootBytes = root.endsWith(".bin") ? gzipSync(encodeRoot(rootJson), { level: 9 }) : JSON.stringify(rootJson);
writeFileSync(`${dir}/${root}`, rootBytes);
writeIndex(dir, { ...index, kinds: { ...c, root } });
const kb = (n) => `${(n / 1e3).toFixed(0)} kB`;
console.log(`kindspieces: ${refs.length} pieces, ${kb(bufs.reduce((n, b) => n + b.length, 0))} in all; ${root} ${kb(rootBytes.length)}${root.endsWith(".bin") ? "" : ` (${kb(gzipSync(rootBytes).length)} gzipped)`}; ${c.index} ${kb(gzipSync(JSON.stringify(whole)).length)} gzipped`);
