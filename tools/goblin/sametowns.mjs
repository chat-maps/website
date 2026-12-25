// SPDX-License-Identifier: AGPL-3.0-only
// Checks a name index's towns and street-first tables (goblin-rs names, tools/goblin-rs/src/
// names.rs), through js/goblin/names.js as the browser reads them: the towns' ids in order,
// all as wide; every address's and name's town one of them (or none); and each addrst row's
// numbers, with their places, those of the addrcell rows of its street in its cell. With
// TOWN="35 dekay street=Kitchener" (a key of the addrall table, and a town's name): that
// address's town.
//   node tools/goblin/sametowns.mjs NAMES_DIR
import { readFileSync } from "node:fs";
import { openNames, cellCorner, toE7 } from "../../js/goblin/names.js";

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
const { towns: tt, addrst, addrcell } = ix.index.tables;
if (!tt || !addrst || !addrcell) throw new Error(`${dir}: no towns, addrst or addrcell table`);
let bad = 0;
const fail = (msg) => { console.log(msg); bad++; };
const all = (table, area) => ix.search(table, "", { area, maxBlocks: 1e9 }).then((r) => r.rows);

const towns = await all("towns", "");
if (!towns.length) fail("no towns");
const width = towns[0]?.key.length;
towns.forEach((t, i) => { if (!/^[0-9a-z]+$/.test(t.key) || t.key.length !== width || (i && t.key <= towns[i - 1].key)) fail(`towns: ${t.key} in place ${i}`); });
const ids = new Set(towns.map((t) => t.key));
const known = (id) => id === "" || (id[0] !== "0" && ids.has(id.padStart(width, "0")));

for (const { id: area } of ix.index.areas) {
  const cells = await all("addrcell", area), streets = await all("addrst", area), names = await all("names", area);
  for (const [what, rows] of [["addrcell", cells], ["addrst", streets], ["names", names]]) {
    const odd = rows.filter((r) => r.town === undefined || !known(r.town));
    if (odd.length) fail(`${area} ${what}: ${odd.length} rows of no town known (${JSON.stringify(odd[0])})`);
  }
  // A street's numbers in a cell, as addrcell has them: "num,dx,dy", sorted (with ids, #777:
  // "num,dx,dy,id", an id each: addrst's number at a point has every addrcell row's there).
  const want = new Map();
  for (const r of cells) {
    const bar = r.key.indexOf("|"), sp = r.key.indexOf(" ", bar), cell = r.key.slice(0, bar);
    const k = `${cell}|${r.key.slice(sp + 1)}`;
    if (!want.has(k)) want.set(k, new Set());
    for (const id of r.osm ? r.osm.split(";") : [""]) want.get(k).add(`${r.key.slice(bar + 1, sp)},${r.x},${r.y}${id ? `,${id}` : ""}`);
  }
  let checked = 0;
  for (const r of streets) {
    // (Its numbers' places from its cell's corner, in the index's units: as read, E7s.)
    const [cx, cy] = cellCorner(r.key.slice(0, r.key.indexOf("|")), ix.cells), [ex, ey] = toE7(ix.cells);
    const got = [...new Set(r.numbers.split(" ").flatMap((e) => { const [n, dx, dy, ids] = e.split(","), x = ex(+dx + cx), y = ey(+dy + cy); return ids ? ids.split(";").map((id) => `${n},${x},${y},${id}`) : [`${n},${x},${y}`]; }))].sort().join(" "), w = [...(want.get(r.key) || [])].sort().join(" ");
    if (got !== w) fail(`${area} addrst ${r.key}: ${got.slice(0, 80)} — addrcell's: ${w.slice(0, 80)}`);
    want.delete(r.key);
    checked++;
  }
  if (want.size) fail(`${area}: ${want.size} streets of addrcell with no addrst row (${[...want.keys()][0]})`);
  console.log(`area ${area}: ${checked} streets' numbers as addrcell's; ${cells.length + streets.length + names.length} rows' towns known`);
}
if (process.env.TOWN) {
  const [key, name] = process.env.TOWN.split("=");
  const rows = (await ix.search("addrall", key, { area: "" })).rows.filter((r) => r.key === key);
  const got = rows.map((r) => towns.find((t) => r.town && t.key === r.town.padStart(width, "0"))?.name ?? "(none)");
  if (!rows.length || got.some((n) => n !== name)) fail(`${key}: town ${got.join(", ") || "(no such address)"}, not ${name}`);
  else console.log(`${key}: ${name}`);
}
console.log(`${towns.length} towns`);
if (bad) process.exit(1);
