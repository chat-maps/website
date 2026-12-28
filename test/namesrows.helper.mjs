// For tests: a name index's names rows as written, each with its key whole, and without its
// last field, where its blocks are in the packs (names-11, #1331): that moves with the packs'
// bytes, and so with any change before it in its pack, which the rows themselves needn't.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { blockText } from "../js/goblin/blockcols.js";
import { namesTables, entriesOf } from "../js/goblin/names.js";
import { unpackSync } from "../tools/goblin/pack.mjs";

/** The names table's rows of the index in `dir`, keys whole, blocks' places left out. */
export function namesRows(dir) {
  const t = namesTables(JSON.parse(readFileSync(join(dir, "index.json"), "utf8"))).tables.names;
  const at = ([, offset, length]) => {
    const part = t.parts.findLast((p) => p.start <= offset);
    return readFileSync(join(dir, part.file)).subarray(offset - part.start, offset - part.start + length);
  };
  let list = t.pages;
  for (let l = 0; l < t.levels; l++) list = list.flatMap((e) => entriesOf(JSON.parse(unpackSync(at(e)))));
  return list.flatMap((b) => {
    const part = t.parts.findLast((p) => p.start <= b[1]);
    const dictionary = part.dict ? unpackSync(at([null, ...part.dict])) : undefined;
    let prev = "";
    return blockText(zstdDecompressSync(at(b), dictionary ? { dictionary } : {})).split("\n").map((r) => {
      const [n, k, ...f] = r.split("\t");
      prev = prev.slice(0, +n) + k;
      return [prev, ...f.slice(0, -1)].join("\t");
    });
  });
}
