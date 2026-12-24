// Checks a name index's tiers table (goblin-rs names, tools/goblin-rs/src/names.rs) through
// js/goblin/names.js as the browser reads it, against its local table's rows (every place
// pins suggest, under its z10 cell): each group, worked out again here from those, keeps as
// many places and as likely (js/map/core/pins.js placeScore and the QRank in its flags) as the
// table's, at most 8 and 3 of a name; no group is missing or more; the table has no top table
// beside it; and names.js likeliest finds a sample of groups' rows, by their cells and starts.
// A z10 or z12 cell's group is there only if the local table has too many of its start in its z10
// cell for js/map/core/namesearch.js to read (LOCAL_BLOCKS): one left out mustn't be such a one.
//   node tools/goblin/sametiers.mjs NAMES_DIR
import { readFileSync } from "node:fs";
import { openNames, nameFeature, cellOf, likeliest, TIER_ZOOMS, tierLetters } from "../../js/goblin/names.js";
import { placeScore } from "../../js/map/core/pins.js";
import { LOCAL_BLOCKS } from "../../js/map/core/namesearch.js";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("usage: sametiers.mjs NAMES_DIR");
// (A fetch of the folder's files, by byte range, and of the zstd decoder from disk.)
const fetchFile = async (url, init) => {
  const u = String(url);
  if (u.startsWith("file:")) return new Response(readFileSync(new URL(u)));
  const bytes = readFileSync(`${dir}/${u.slice("names://x/".length).split("?")[0]}`);
  const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};
const ix = await openNames("names://x", { fetch: fetchFile });
const { tiers, top } = ix.index.tables;
if (!tiers) throw new Error(`${dir}: no tiers table`);
let bad = 0;
const fail = (msg) => { if (bad++ < 20) console.log(msg); };
if (top) fail("a top table beside the tiers table");
const all = (table, area) => ix.search(table, "", { area, maxBlocks: 1e9 }).then((r) => r.rows);

// (How well known a place must be at a zoom: names.rs tier_rank.)
const TIER_RANK = { 2: 45, 4: 40, 6: 35 };
const score = (r) => placeScore(nameFeature(r)) + (+r.flags >> 2) / 10;
const nameOf = (r) => r.also || r.name;
// A group's kept: the likeliest first, at most 3 of a name, 8 in all (their scores).
const pick = (rows) => {
  const seen = new Map(), kept = [];
  for (const r of [...rows].sort((a, b) => b.s - a.s || nameOf(a).length - nameOf(b).length)) {
    const n = seen.get(nameOf(r)) || 0;
    if (n === 3) continue;
    seen.set(nameOf(r), n + 1);
    kept.push(r.s);
    if (kept.length === 8) break;
  }
  return kept;
};

const want = new Map();
for (const { id: area } of ix.index.areas) {
  for (const r of await all("local", area)) {
    const key = r.key.slice(r.key.indexOf("|") + 1);
    if (key.includes("|") || [...key].length < 3) continue;
    const s = score(r), x = +r.x / 1e7, y = +r.y / 1e7;
    for (const z of TIER_ZOOMS) {
      if (+r.flags >> 2 < (TIER_RANK[z] || 0)) continue;
      const [cx, cy] = cellOf([x, y], z).split("/").map(Number);
      const g = `${z - 2}/${cx >> 2}/${cy >> 2}|${[...key].slice(0, tierLetters(z)).join("")}|${z}/${cx}/${cy}`;
      if (!want.has(g)) want.set(g, []);
      want.get(g).push({ ...r, s });
    }
  }
}
const got = new Map();
for (const r of await all("tiers", "")) {
  if (!got.has(r.key)) got.set(r.key, []);
  got.get(r.key).push({ ...r, s: score(r) });
}
const same = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
let rows = 0;
for (const [g, rs] of got) {
  rows += rs.length;
  const w = want.get(g);
  if (!w) { fail(`tiers ${g}: no such group`); continue; }
  const mine = rs.map((r) => r.s).sort((a, b) => b - a), theirs = pick(w);
  if (!same(mine, theirs)) fail(`tiers ${g}: ${rs.length} kept (${mine.map((v) => v.toFixed(2)).join(" ")}), not ${theirs.length} (${theirs.map((v) => v.toFixed(2)).join(" ")})`);
  const names = new Map();
  for (const r of rs) names.set(nameOf(r), (names.get(nameOf(r)) || 0) + 1);
  if (rs.length > 8 || [...names.values()].some((n) => n > 3)) fail(`tiers ${g}: ${rs.length} rows, ${Math.max(...names.values())} of a name`);
}
// (Every 97th group: what likeliest finds for its cell and start has its rows.)
let asked = 0;
for (const [g, rs] of [...got].filter((_, i) => i % 97 === 0)) {
  const [, start, cell] = g.split("|");
  const found = await likeliest(ix, [cell], start);
  const mine = new Set(found.filter((r) => r.key === g).map((r) => `${r.name}|${r.x}|${r.y}`));
  if (rs.some((r) => !mine.has(`${r.name}|${r.x}|${r.y}`))) fail(`likeliest ${cell} "${start}": not ${g}'s rows`);
  if (found.some((r) => r.key.slice(r.key.lastIndexOf("|") + 1) !== cell)) fail(`likeliest ${cell} "${start}": another cell's rows`);
  asked++;
}
const missing = [...want.keys()].filter((g) => !got.has(g));
// (Left out of a z10 or z12 cell: fine if like() never reads it, its local cell's start found whole.)
const local = new Map();
for (const g of missing) {
  const [parent, start, cell] = g.split("|");
  const z = +cell.split("/")[0];
  if (z !== 10 && z !== 12) { fail(`tiers ${g}: not in the tiers table`); continue; }
  local.set(`${z === 10 ? cell : parent}|${start}`, g);
}
let unread = 0;
for (const [k, g] of local) {
  for (const { id: area } of ix.index.areas) {
    if ((await ix.search("local", k, { area, maxBlocks: LOCAL_BLOCKS })).more) fail(`tiers ${g}: left out, but local ${k} has too many to read`);
  }
  unread++;
}
console.log(`tiers: ${got.size} groups, ${rows} rows, as worked out again; ${asked} found by likeliest; ${missing.length} z10 and z12 groups left out, their ${unread} local cells' starts read whole`);
if (bad) {
  console.log(`${bad} wrong`);
  process.exit(1);
}
