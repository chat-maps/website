// SPDX-License-Identifier: AGPL-3.0-only
// A region's cut's last edits and versions (#1263), pois' edited and version: each of its
// features' as the build has it, those in tiles and blocks trimmed at its edge too.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { ask, built, cutter } from "./cut.helper.mjs";

const json = (...f) => JSON.parse(readFileSync(join(...f), "utf8"));
const AT = Date.parse("2026-12-26T01:00:00Z"), DAY = 86400e3;
const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
// 16 tiles (more than a cut's read at once), features all over each.
const tiles = [], edits = new Map();
for (let k = 0; k < 16; k++) {
  const [x, y] = [564 + (k % 4), 748 + (k >> 2)], [w, s, e, n] = boxOf(11, x, y), records = [];
  for (let i = 0; i < 400; i++) {
    const id = 1000 * (k + 1) + i, lon = w + (e - w) * (0.02 + 0.045 * (i % 20)), lat = s + (n - s) * (0.02 + 0.045 * Math.floor(i / 20));
    const wiggle = Array.from({ length: 30 }, (_, j) => [lon + j * 2e-4, lat + (j % 2) * 1e-4]);
    records.push({ t: "n", id, tags: { amenity: ["cafe", "bench", "library"][i % 3], name: `Place ${id}` }, p: [lon, lat] },
      { t: "w", id, tags: { leisure: "park", name: `Park ${id}` }, g: square(lon, lat, 0.004) },
      { t: "w", id: 100000 + id, tags: { highway: "residential", name: `Street ${id}` }, g: { type: "LineString", coordinates: wiggle } },
      { t: "w", id: 200000 + id, tags: { building: "yes" }, g: square(lon + 0.001, lat, 0.0003) });
  }
  for (const r of records) {
    // (One in 13 not known; one in 5 edited this month, so to the second.)
    const h = (r.id * 7919 + (r.t === "n" ? 1 : 0)) % 100003;
    if (h % 13) edits.set(`${r.t}${r.id}`, [1 + (h % 40), new Date(AT - (h % 5 ? 40 + (h % 3000) : h % 29) * DAY - (h % 80000) * 1000).toISOString().slice(0, 19) + "Z"]);
  }
  tiles.push({ tip: k + 1, zoom: 11, bbox: boxOf(11, x, y), records });
}
const REGION = [-80.79, 43.12, -80.33, 43.46];
/** Rows of (osm, edited, version), each as it was made. */
function right(rows, least) {
  assert.ok(rows.length >= least, `${rows.length} rows`);
  for (const { osm, edited, version } of rows) {
    const [v, t] = edits.get(osm) ?? [null, null];
    assert.deepEqual([osm, version, edited], [osm, v, t && AT - Date.parse(t) > 30 * DAY ? t.slice(0, 10) : t]);
  }
  assert.ok(rows.some((r) => r.edited === null) && rows.some((r) => r.edited?.length === 20) && rows.some((r) => r.edited?.length === 10), "all three kinds");
}
async function rightCut(cut) {
  const rows = await ask(cut, "select osm, edited, version from pois");
  right(rows, 5000);
  for (const [where, least] of [["has_tag(tags, 'amenity=cafe')", 300], ["has_tag(tags, 'highway=residential')", 1000], ["has_tag(tags, 'leisure=park') and area(shape) > 0", 1000], ["has_tag(tags, 'building')", 1000]]) right(await ask(cut, `select osm, edited, version from pois where ${where}`), least);
  // (By their ids: some at the edge.)
  const some = rows.filter((_, i) => i % 97 === 0).map((r) => `'${r.osm}'`);
  right(await ask(cut, `select osm, edited, version from pois where osm in (${some})`), some.length);
  right(await ask(cut, "select n.osm, n.edited, n.version from pois p, nearest('amenity=cafe', p.geom, 3, 5000) n where has_tag(p.tags, 'amenity=library')"), 300);
  return rows;
}

let dir, out;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "cutedits-"));
  out = await built(dir, tiles, { kinds: { BLOCK_KB: "4", META_PART: "4000" }, block: 3000, edits: { at: new Date(AT).toISOString(), of: [...edits].map(([osm, e]) => [osm, ...e]) } });
  assert.ok(json(out, "index.json").meta && json(out, "index.json").kinds.meta, "the build has them");
});
after(() => dir && rmSync(dir, { recursive: true, force: true }));

test("a cut's edited and version are the build's, by its tiles, its copy and its ids; read from its tiles' alone", async () => {
  const c = await cutter(out), cut = join(dir, "cut");
  try {
    await c.cut(REGION, cut, "--no-names", "--kind-index");
    assert.ok(!c.asked.some(([f]) => /kmeta/.test(f)), "the copy's not asked for");
    const rows = await rightCut(cut);
    assert.ok(rows.length < 16 * 1600 * 0.75, "trimmed");
    assert.deepEqual(readdirSync(cut).filter((f) => /tmp|\.in/.test(f)), []);
    const had = json(cut, "region.json").files;
    for (const f of ["meta.bin", "meta.tiles.bin", "kmeta.bin", "kmeta.list.bin", "kmeta.top.bin"]) assert.ok(had[f] && existsSync(join(cut, f)), f);
    // Again, over it: the same.
    const was = readFileSync(join(cut, "meta.bin"));
    await c.cut(REGION, cut, "--no-names", "--kind-index");
    assert.deepEqual(readFileSync(join(cut, "meta.bin")), was);
    // And less of it: what was trimmed, trimmed again.
    const less = [-80.7, 43.2, -80.4, 43.4];
    await c.cut(less, cut, "--no-names", "--kind-index");
    const fewer = await rightCut(cut).catch((e) => { if (!/^\d+ rows$/.test(e.message)) throw e; return ask(cut, "select osm, edited, version from pois"); });
    right(fewer, 1000);
    assert.ok(fewer.length < rows.length);
  } finally { c.close(); }
});

test("a cut stopped part way and run again has them too", async () => {
  let n = 0, most = Infinity;
  const c = await cutter(out, { answer: (path, range, res) => !!range && path.startsWith("/goblin/planet-1/") && ++n > most && !!res.writeHead(404).end() });
  try {
    const once = join(dir, "once");
    await c.cut(REGION, once, "--no-names", "--kind-index");
    const all = n;
    for (const share of [0.3, 0.7, 0.95]) {
      const at = join(dir, `part${share}`);
      [n, most] = [0, Math.floor(all * share)];
      await assert.rejects(c.cut(REGION, at, "--no-names", "--kind-index"));
      [n, most] = [0, Infinity];
      await c.cut(REGION, at, "--no-names", "--kind-index");
      for (const f of Object.keys(json(once, "region.json").files)) assert.deepEqual(readFileSync(join(at, f)), readFileSync(join(once, f)), `${share}: ${f}`);
    }
    await rightCut(join(dir, "part0.7"));
  } finally { c.close(); }
});

test("null in a cut from before, whose index.json has the build's; and of a build without them", async () => {
  const c = await cutter(out), old = join(dir, "old");
  try {
    await c.cut(REGION, old, "--no-names", "--kind-index");
    const index = json(old, "index.json"), of = json(out, "index.json");
    delete index.region.edits;
    writeFileSync(join(old, "index.json"), JSON.stringify({ ...index, meta: of.meta }));
    for (const f of readdirSync(old).filter((f) => /^k?meta\./.test(f))) rmSync(join(old, f));
    const none = async (cut) => {
      const rows = await ask(cut, "select osm, edited, version from pois where has_tag(tags, 'amenity=cafe')");
      assert.ok(rows.length > 300 && rows.every((r) => r.edited === null && r.version === null));
    };
    await none(old);
    const { meta, ...bare } = of;
    delete bare.kinds.meta;
    writeFileSync(join(out, "index.json"), JSON.stringify(bare));
    await c.cut(REGION, join(dir, "bare"), "--no-names", "--kind-index");
    await none(join(dir, "bare"));
    assert.ok(!json(dir, "bare", "index.json").region.edits);
    writeFileSync(join(out, "index.json"), JSON.stringify(of));
  } finally { c.close(); }
});
