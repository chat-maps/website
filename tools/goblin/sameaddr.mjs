// SPDX-License-Identifier: AGPL-3.0-only
// Checks a name index's address tables against each other, through js/goblin/names.js as
// the browser reads them: for each house number and street start given, addrcell, under
// each cell (in every area), has the addresses of addrall's rows in it, and no others.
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
if (!addrall || !addrcell) throw new Error(`${dir}: no addrall and addrcell tables`);
const areas = (ix.index.areas || [{ id: "" }]).map((a) => a.id);
const row = (r) => [r.number, r.street, r.city, r.x, r.y].join("|");
const same = (a, b) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
const cell = (r) => `${LOCAL_ZOOM}/${cellOf([+r.x / 1e7, +r.y / 1e7], LOCAL_ZOOM)}`;
let bad = 0;
for (const p of prefixes) {
  const all = (await ix.search("addrall", p, { area: "", maxBlocks: 1e9 })).rows;
  if (!all.length) { console.log(`${JSON.stringify(p)}: no addresses to check by`); bad++; continue; }
  const cells = new Map();
  for (const r of all) cells.set(cell(r), [...(cells.get(cell(r)) || []), r]);
  let n = 0, wrong = 0;
  for (const [c, rows] of cells) {
    const got = (await Promise.all(areas.map((id) => ix.search("addrcell", `${c}|${p}`, { area: id, maxBlocks: 1e9 })))).flatMap((r) => r.rows);
    n += got.length;
    if (!same(got.map(row), rows.map(row)) || got.some((r) => cell(r) !== c)) wrong++;
  }
  console.log(`${JSON.stringify(p)}: ${n} from addrcell, by cell, ${all.length} from addrall${wrong ? `: ${wrong} cells NOT THE SAME` : ""}`);
  if (wrong || n !== all.length) bad++;
}
if (bad) process.exit(1);
