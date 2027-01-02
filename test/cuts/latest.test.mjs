// SPDX-License-Identifier: AGPL-3.0-only
// order by edited desc with a limit, and edited's dates in a where (#1264): the right rows, of
// the by-kind copy's blocks that may have them, by each one's newest and oldest edit.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { openSql } from "../../tools/sql/index.mjs";
import { built, cutter } from "./cut.helper.mjs";

const AT = Date.parse("2026-12-26T01:00:00Z"), DAY = 86400e3;
// 36 tiles, each edited about one time (as a town's are): most long ago, a few this month.
const tiles = [], all = [];
for (let k = 0; k < 36; k++) {
  const [x, y] = [564 + (k % 6), 748 + Math.floor(k / 6)], [w, s, e, n] = boxOf(11, x, y), records = [];
  const ago = k % 9 === 4 ? k / 9 : 40 + 97 * ((k * 7) % 36);
  for (let i = 0; i < 400; i++) {
    const id = 1000 * (k + 1) + i, h = (id * 7919) % 100003, p = [w + (e - w) * (0.02 + 0.045 * (i % 20)), s + (n - s) * (0.02 + 0.045 * Math.floor(i / 20))];
    const tags = i % 4 === 3 ? { highway: "residential", name: `Street ${id}` } : { amenity: ["cafe", "bench", "cafe"][i % 4], name: `Place ${id}` };
    // (Long enough that far blocks aren't read as one.)
    if (tags.amenity === "cafe") tags.cuisine = i % 3 ? "coffee_shop" : "cake";
    tags.note = randomBytes(150).toString("hex");
    records.push(tags.highway ? { t: "w", id, tags, g: { type: "LineString", coordinates: [p, [p[0] + 0.001, p[1] + 0.001]] } } : { t: "n", id, tags, p });
    // (One in 11 not known.)
    const time = h % 11 ? new Date(AT - ago * DAY - h * 1500).toISOString().slice(0, 19) + "Z" : null;
    all.push({ osm: `${tags.highway ? "w" : "n"}${id}`, kind: tags.amenity ?? "road", cuisine: tags.cuisine, p, version: time && 1 + (h % 9), time, edited: time && (AT - Date.parse(time) > 30 * DAY ? time.slice(0, 10) : time) });
  }
  // (One of each layer a tag may be in, as the planet has: else the copy can't say it has all of any.)
  if (!k) {
    records.push({ t: "n", id: 1, tags: { power: "pole" }, p: [w + 0.01, s + 0.01] }, { t: "n", id: 2, tags: { "addr:housenumber": "1", "addr:street": "Street 1" }, p: [w + 0.01, s + 0.01] });
    records.push({ t: "w", id: 3, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [[[w + 0.01, s + 0.01], [w + 0.011, s + 0.01], [w + 0.011, s + 0.011], [w + 0.01, s + 0.01]]] } });
  }
  tiles.push({ tip: k + 1, zoom: 11, bbox: boxOf(11, x, y), records });
}
const known = all.filter((r) => r.edited);
let dir, served, web, cut;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "latest-"));
  const out = await built(dir, tiles, { kinds: { BLOCK_KB: "16" }, edits: { at: new Date(AT).toISOString(), of: known.map((r) => [r.osm, r.version, r.time]) } });
  served = await cutter(out);
  await served.cut([-81, 42.5, -79, 44], join(dir, "cut"), "--no-names", "--kind-index");
});
const live = () => openSql({ goblin: `${served.site}/goblin/planet-1`, names: `${served.site}/goblin/planet-names-1`, cache: 0 });
// (Each test's own: nothing held from the one before.)
beforeEach(async () => { [web, cut] = [await live(), await openSql({ cut: join(dir, "cut") })]; });
afterEach(async () => { await web?.close(); await cut?.close(); });
after(() => {
  served?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const CAFE = "tags ->> 'amenity' = 'cafe'", BOX = [-80.79, 43.1, -80.1, 43.6];
const inBox = ({ p }) => p[0] >= BOX[0] && p[0] <= BOX[2] && p[1] >= BOX[1] && p[1] <= BOX[3], HERE = `lon between ${BOX[0]} and ${BOX[2]} and lat between ${BOX[1]} and ${BOX[3]}`;
/** Both say what's right: the web's read counted. */
async function both(sql, right, params = {}) {
  const [w, c] = await Promise.all([web.query(sql, { params, budget: 100 }), cut.query(sql, { params })]);
  assert.deepEqual(w.rows, right, `live: ${sql}`);
  assert.deepEqual(c.rows, right, `cut: ${sql}`);
  return w;
}
const latest = (is, n, from = 0) => all.filter(is).map((r) => r.edited).sort((a, b) => (a === b ? 0 : (b ?? "") < (a ?? "") ? -1 : 1)).slice(from, from + n).map((e) => [e]);

test("the latest edited, the most recent first", async () => {
  for (const [where, is] of [[CAFE, (r) => r.kind === "cafe"], [`${CAFE} and ${HERE}`, (r) => r.kind === "cafe" && inBox(r)], ["tags ->> 'amenity' in ('cafe', 'bench')", (r) => r.kind !== "road"], ["has_tag(tags, 'highway')", (r) => r.kind === "road"], ["tags ->> 'cuisine' = 'cake'", (r) => r.cuisine === "cake"]]) {
    for (const n of [1, 10, 300, 100000]) await both(`select edited from pois where ${where} order by edited desc limit ${n}`, latest(is, n));
    await both(`select edited from pois where ${where} order by edited desc limit 20 offset 1500`, latest(is, 20, 1500));
    // (The first, SQLite's to sort: those not known first.)
    await both(`select edited from pois where ${where} order by edited limit 5`, latest(is, 1e6).reverse().slice(0, 5));
  }
  // With another condition, the row's own columns, and its version.
  const best = known.filter((r) => r.kind === "cafe" && r.version === 7).sort((a, b) => (a.edited < b.edited ? 1 : -1))[0];
  await both(`select osm, edited, version from pois where ${CAFE} and version = 7 order by edited desc limit 1`, [[best.osm, best.edited, 7]]);
});

test("edited's dates in a where", async () => {
  const cafes = known.filter((r) => r.kind === "cafe"), some = [cafes[0], cafes[2500], cafes[5000]].map((r) => r.edited);
  for (const d of ["2026-12-20", "2026-12", "2026-11-26", "2026-11-26T03", "2018", "2030", "", ...some, some[1].slice(0, 10)]) {
    for (const [op, is] of [[">=", (e) => e >= d], [">", (e) => e > d], ["<=", (e) => e <= d], ["<", (e) => e < d], ["=", (e) => e === d]]) {
      await both(`select count(*) from pois where ${CAFE} and edited ${op} :d`, [[cafes.filter((r) => is(r.edited)).length]], { d });
    }
    const upTo = latest((r) => r.kind === "cafe" && r.edited && r.edited < d, 30);
    await both(`select edited from pois where ${CAFE} and edited < '${d}' order by edited desc limit 30`, upTo);
    await both(`select edited from pois where edited >= '${d}' and ${CAFE} order by edited desc limit 5000`, latest((r) => r.kind === "cafe" && r.edited && r.edited >= d, 5000));
  }
  const n = (is) => [[all.filter((r) => r.kind === "cafe" && is(r)).length]], month = (r) => r.edited >= "2026-12-01" && r.edited < "2026-12-25";
  await both(`select count(*) from pois where ${CAFE} and edited between '2026-12-01' and '2026-12-24T23:59:59Z'`, n(month));
  await both(`select count(*) from pois where ${CAFE} and ${HERE} and edited >= date('2026-12-25', '-24 days') and edited < '2026-12-25'`, n((r) => inBox(r) && month(r)));
  await both(`select count(*) from pois where ${CAFE} and (edited >= '2026-12' or edited < '2020')`, n((r) => r.edited && (r.edited >= "2026-12" || r.edited < "2020")));
  await both(`select count(*) from pois where ${CAFE} and edited is null`, n((r) => !r.edited));
  await both(`select count(*) from pois where ${CAFE} and edited >= null`, [[0]]);
  // (With no order: any of them, and no more than there are.)
  assert.equal((await web.query(`select edited from pois where ${CAFE} and edited >= '2026-12' limit 7`)).rows.filter(([e]) => e >= "2026-12").length, 7);
  await both(`select count(*) from (select 1 from pois where ${CAFE} and edited >= '2026-12-25T20' limit 100000)`, n((r) => r.edited >= "2026-12-25T20"));
  // The same query again with others' dates, a join's: each row's own.
  const days = ["2017-01-01", "2020-05-05", "2026-12-24"];
  await both(`with d(d) as (values ${days.map((d) => `('${d}')`)}) select d, (select count(*) from pois where ${CAFE} and edited >= d) from d`, days.map((d) => [d, cafes.filter((r) => r.edited >= d).length]));
});

test("read: only the blocks that may have them", async () => {
  // (Each by an engine of its own, with nothing read before.)
  const read = async (sql) => {
    const one = await live(), from = served.asked.length;
    try { await one.query(sql, { budget: 100 }); } finally { await one.close(); }
    return served.asked.slice(from).filter(([f]) => /\/kinds\.\d+\.pack$/.test(f)).reduce((n, [, r]) => { const [a, b] = r.slice(6).split("-"); return n + (b - a + 1); }, 0);
  };
  const whole = await read(`select count(edited) from pois where ${CAFE}`);
  // (cuisine: not a kind's key, so by the tag index.)
  for (const q of [`${CAFE} order by edited desc limit 10`, `${CAFE} and ${HERE} order by edited desc limit 10`, "tags ->> 'cuisine' = 'cake' order by edited desc limit 10", "tags ->> 'cuisine' = 'cake' and edited >= '2026-12-20'", `${CAFE} and edited >= '2026-12-20'`, `${CAFE} and edited < '2018'`, `${CAFE} and edited < '2020' order by edited desc limit 10`, `${CAFE} and edited >= '2026-12-25' order by edited desc limit 1000`]) {
    const n = await read(`select edited from pois where ${q}`);
    assert.ok(n > 0 && n < whole / 2, `${q}: ${n} bytes of ${whole}`);
  }
});
