// SPDX-License-Identifier: AGPL-3.0-only
// Checks a name index's addrall table (goblin-rs names with ADDR_ALL=1) against its addr
// table, through js/goblin/names.js as the browser reads them: for each house number and
// street start given, the same addresses from addrall as from every area's addr rows.
//   node tools/goblin/sameaddrall.mjs NAMES_DIR "35 k" "100 u" …
import { readFileSync } from "node:fs";
import { openNames } from "../../js/goblin/names.js";

const [dir, ...prefixes] = process.argv.slice(2);
if (!dir || !prefixes.length) throw new Error("usage: sameaddrall.mjs NAMES_DIR PREFIX…");
// (A fetch of the folder's files, by byte range, and of the zstd decoder from disk.)
const fetchFile = async (url, init) => {
  const u = String(url);
  if (u.startsWith("file:")) return new Response(readFileSync(new URL(u)));
  const bytes = readFileSync(`${dir}/${u.slice("names://x/".length).split("?")[0]}`);
  const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};
const ix = await openNames("names://x", { fetch: fetchFile });
if (!ix.index.tables.addrall) throw new Error(`${dir}: no addrall table`);
const row = (r) => [r.key, r.number, r.street, r.city, r.x, r.y].join("|");
let bad = 0;
for (const p of prefixes) {
  const all = (await ix.search("addrall", p, { area: "", maxBlocks: 1e9 })).rows.map(row);
  const each = (await Promise.all(ix.index.areas.map(async (a) => (await ix.search("addr", p, { area: a.id, maxBlocks: 1e9 })).rows))).flat().map(row);
  const same = all.length === each.length && [...all].sort().join("\n") === [...each].sort().join("\n");
  const sorted = all.every((k, i) => i === 0 || all[i - 1].split("|")[0] <= k.split("|")[0]);
  console.log(`${JSON.stringify(p)}: ${all.length} from addrall, ${each.length} from the areas' addr${same && sorted ? "" : ": NOT THE SAME"}`);
  if (!same || !sorted || !all.length) bad++;
}
if (bad) process.exit(1);
