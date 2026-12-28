// SPDX-License-Identifier: AGPL-3.0-only
// Checks a name index's towns and addresses tables (goblin-rs names, tools/goblin-rs/src/
// names.rs), through js/goblin/names.js as the browser reads them: the towns' ids in order,
// all as wide; every address's and name's town one of them (or none); and each address in
// its row's map cell, once, with as many kinds as its row has numbers (or one). With
// TOWN="35 dekay street=Kitchener" (a number and its street's key, and a town's name): that
// address's town.
//   node tools/goblin/sametowns.mjs NAMES_DIR
import { readFileSync } from "node:fs";
import { openNames, addressesOf, cellOf, LOCAL_ZOOM } from "../../js/goblin/names.js";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("usage: sametowns.mjs NAMES_DIR");
// (A fetch of the folder's files, by byte range, and of the zstd decoder from disk.)
const fetchFile = async (url, init) => {
  const u = String(url);
  if (u.startsWith("file:")) return new Response(readFileSync(new URL(u)));
  const bytes = readFileSync(`${dir}/${u.slice("names://x/".length).split("?")[0]}`);
  const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};
const ix = await openNames("names://x", { fetch: fetchFile });
const { towns: tt, addresses } = ix.index.tables;
if (!tt || !addresses) throw new Error(`${dir}: no towns or addresses table`);
let bad = 0;
const fail = (msg) => { console.log(msg); bad++; };
const all = (table, area) => ix.search(table, "", { area, maxBlocks: 1e9 }).then((r) => r.rows);

const towns = await all("towns", "");
if (!towns.length) fail("no towns");
const width = towns[0]?.key.length;
towns.forEach((t, i) => { if (!/^[0-9a-z]+$/.test(t.key) || t.key.length !== width || (i && t.key <= towns[i - 1].key)) fail(`towns: ${t.key} in place ${i}`); });
const ids = new Set(towns.map((t) => t.key));
const known = (id) => id === "" || (id[0] !== "0" && ids.has(id.padStart(width, "0")));

const [asked, name] = (process.env.TOWN || "").split("=");
const got = [];
for (const { id: area } of ix.index.areas) {
  const streets = await all("addresses", area), names = await all("names", area);
  for (const [what, rows] of [["addresses", streets], ["names", names]]) {
    const odd = rows.filter((r) => r.town === undefined || !known(r.town));
    if (odd.length) fail(`${area} ${what}: ${odd.length} rows of no town known (${JSON.stringify(odd[0])})`);
  }
  const seen = new Set();
  let n = 0;
  for (const r of streets) {
    const [cell, street] = r.key.split("|"), each = addressesOf(r, ix.cells), kinds = r.kinds.split("\x01").length;
    n += each.length;
    if (kinds !== 1 && kinds !== each.length) fail(`${area} ${r.key}: ${kinds} kinds of ${each.length} numbers`);
    for (const a of each) {
      const id = [a.osm, a.number, a.street, a.city, a.x, a.y].join("|");
      if (!a.osm || seen.has(id)) fail(`${area} ${r.key}: ${id}, ${a.osm ? "twice" : "no id"}`);
      seen.add(id);
      // (Or on its edge, as rounded.)
      if (![-2, 2].some((d) => [-2, 2].some((e) => `${LOCAL_ZOOM}/${cellOf([(+a.x + d) / 1e7, (+a.y + e) / 1e7], LOCAL_ZOOM)}` === cell))) fail(`${area} ${r.key}: ${id} not in its cell`);
      if (`${a.number} ${street}` === asked) got.push(towns.find((t) => r.town && t.key === r.town.padStart(width, "0"))?.name ?? "(none)");
    }
  }
  if (!n) fail(`${area}: no addresses`);
  console.log(`area ${area}: ${n} addresses on ${streets.length} streets, in their cells; ${streets.length + names.length} rows' towns known`);
}
if (asked) {
  if (!got.length || got.some((n) => n !== name)) fail(`${asked}: town ${got.join(", ") || "(no such address)"}, not ${name}`);
  else console.log(`${asked}: ${name}`);
}
console.log(`${towns.length} towns`);
if (bad) process.exit(1);
