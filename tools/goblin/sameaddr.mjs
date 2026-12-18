// SPDX-License-Identifier: AGPL-3.0-only
// Checks a name index's extra address tables (goblin-rs names with ADDR_ALL=1, ADDR_CELLS=1)
// against its addr table, through js/goblin/names.js as the browser reads them. For each
// house number and street start given, addrall (if there) has the same addresses as every
// area's addr rows; addrcell (if there), under each cell, those of the addr rows in it.
//   node tools/goblin/sameaddr.mjs NAMES_DIR "35 k" "100 u" …
import { readFileSync } from "node:fs";
import { openNames, cellOf, LOCAL_ZOOM } from "../../js/goblin/names.js";

const [dir, ...prefixes] = process.argv.slice(2);
if (!dir || !prefixes.length) throw new Error("usage: sameaddr.mjs NAMES_DIR PREFIX…");
// (A fetch of the folder's files, by byte range, and of the zstd decoder from disk.)
const fetchFile = async (url, init) => {
  const u = String(url);
  if (u.startsWith("file:")) return new Response(readFileSync(new URL(u)));
  const bytes = readFileSync(`${dir}/${u.slice("names://x/".length).split("?")[0]}`);
  const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};
const ix = await openNames("names://x", { fetch: fetchFile });
const { addrall, addrcell } = ix.index.tables;
if (!addrall && !addrcell) throw new Error(`${dir}: no addrall or addrcell table`);
const row = (r) => [r.number, r.street, r.city, r.x, r.y].join("|");
const same = (a, b) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
const cell = (r) => `${LOCAL_ZOOM}/${cellOf([+r.x / 1e5, +r.y / 1e5], LOCAL_ZOOM)}`;
let bad = 0;
for (const p of prefixes) {
  const byArea = await Promise.all(ix.index.areas.map(async (a) => ({ id: a.id, rows: (await ix.search("addr", p, { area: a.id, maxBlocks: 1e9 })).rows })));
  const each = byArea.flatMap((a) => a.rows);
  if (!each.length) { console.log(`${JSON.stringify(p)}: no addresses to check by`); bad++; continue; }
  if (addrall) {
    const all = (await ix.search("addrall", p, { area: "", maxBlocks: 1e9 })).rows;
    const ok = same(all.map(row), each.map(row));
    console.log(`${JSON.stringify(p)}: ${all.length} from addrall, ${each.length} from the areas' addr${ok ? "" : ": NOT THE SAME"}`);
    if (!ok) bad++;
  }
  if (addrcell) {
    let n = 0, wrong = 0;
    for (const a of byArea) {
      const cells = new Map();
      for (const r of a.rows) cells.set(cell(r), [...(cells.get(cell(r)) || []), r]);
      for (const [c, rows] of cells) {
        const got = (await ix.search("addrcell", `${c}|${p}`, { area: a.id, maxBlocks: 1e9 })).rows;
        n += got.length;
        if (!same(got.map(row), rows.map(row)) || got.some((r) => cell(r) !== c)) wrong++;
      }
    }
    console.log(`${JSON.stringify(p)}: ${n} from addrcell, by cell, ${each.length} from the areas' addr${wrong ? `: ${wrong} cells NOT THE SAME` : ""}`);
    if (wrong || n !== each.length) bad++;
  }
}
if (bad) process.exit(1);
