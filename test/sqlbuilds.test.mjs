// SPDX-License-Identifier: AGPL-3.0-only
// The SQL engine's lookups on a build in small blocks, pages and parts, as the planet's are at
// its size: a feature by its id (relations.bin, ways.bin and nodes.bin, #685, #798), and those
// with a tag, anywhere (tags.bin, #730).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { openSql } from "../tools/sql/index.mjs";
import { boxOf } from "../js/goblin/tilesbin.js";
import { served } from "./goblin.helper.mjs";

// Four zoom-6 tiles: cafés (some with outdoor seating, some bakeries too), toilets, things of
// no kind of the copy's with a ref each (a key of many values), streets and routes; in the
// third a lake of 4000 points, its shape kept apart.
const tiles = [0, 1, 2, 3].map((k) => {
  const [w, s, e, n] = boxOf(6, 17 + (k % 2), 23 + (k >> 1)), records = [];
  const at = (i) => [w + ((i % 20) + 0.5) * (e - w) / 20, s + (Math.floor(i / 20) + 0.5) * (n - s) / 20];
  for (let i = 0; i < 300; i++) {
    const tags = i % 3 === 0 ? { amenity: "cafe", ...(i % 2 && { outdoor_seating: "yes" }), ...(i % 5 === 0 && { shop: "bakery" }) }
      : i % 3 === 1 ? { amenity: "toilets", ...(i % 50 === 1 && { "toilets:menstrual_products": "yes" }) } : { survey_point: "yes", ref: `SP-${k}-${i}` };
    records.push({ t: "n", id: k * 1000 + i + 1, tags, p: at(i) });
  }
  const line = (i) => { const [x, y] = at(i); return { type: "LineString", coordinates: [[x, y], [x + 0.01, y + 0.01]] }; };
  for (let i = 0; i < 100; i++) records.push({ t: "w", id: k * 1000 + i + 1, tags: { highway: "residential", name: `Street ${k} ${i}` }, g: line(i) });
  for (let i = 0; i < 60; i++) records.push({ t: "r", id: k * 1000 + i + 1, tags: { type: "route", route: "bus", ref: `${k} ${i}` }, g: line(i), b: [...line(i).coordinates[0], ...line(i).coordinates[1]], m: [["w", i + 1, ""]] });
  if (k === 2) {
    const [cx, cy] = [(w + e) / 2, (s + n) / 2], ring = Array.from({ length: 4001 }, (_, i) => [cx + 0.5 * Math.cos((i % 4000) / 2000 * Math.PI), cy + 0.5 * Math.sin((i % 4000) / 2000 * Math.PI)]);
    records.push({ t: "w", id: 9001, tags: { natural: "water", name: "Lake" }, p: [cx, cy], b: [cx - 0.5, cy - 0.5, cx + 0.5, cy + 0.5], g: { type: "Polygon", coordinates: [ring] } });
  }
  return { tip: k + 1, zoom: 6, bbox: [w, s, e, n], records };
});
const records = tiles.flatMap((t) => t.records), osm = (r) => r.t + r.id;
let build, sql;
before(async () => {
  build = await served(tiles, { env: { BLOCK: "2000", BLOCK_KB: "2", CELL_MAX: "2000", IDS_BLOCK: "4", IDS_PAGE: "3", TAGS_PAGE: "2", PART_MAX: "300" } });
  sql = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 });
});
after(async () => { await sql?.close(); build?.close(); });
const found = async (where) => (await sql.query(`select osm from pois where ${where}`, { budget: 100 })).rows.flat().sort();

test("the build is in parts, its ids in pages (the few relations, in one)", async () => {
  const index = await (await fetch(`${build.url}/index.json`)).json();
  for (const [what, parts] of [["nodes", index.nodes.parts], ["ways", index.ways.parts], ["tags", index.kinds.tags.parts]]) assert.ok(parts.length > 3, `${what}: ${parts.length} parts`);
  assert.ok(index.nodes.pages > 10 && index.nodes.count === 1200, JSON.stringify(index.nodes));
});

test("every node, way and relation by its id; an id of none, none", async () => {
  const ids = records.map(osm).sort();
  assert.deepEqual(await found(`osm in (${ids.map((id) => `'${id}'`).join(",")})`), ids);
  for (const id of ["n1", "n3300", "w1", "w9001", "r3060", "r1"]) assert.deepEqual(await found(`osm = '${id}'`), [id]);
  assert.deepEqual(await found("osm in ('n301', 'n999999999999', 'w101', 'r61', 'r10000000000000')"), []);
});

test("the features with a tag, anywhere", async () => {
  for (const [k, v] of [["outdoor_seating", "yes"], ["toilets:menstrual_products", "yes"], ["shop", "bakery"], ["survey_point", "yes"], ["ref", "SP-0-2"], ["ref", "SP-3-299"], ["amenity", "cafe"], ["amenity", "toilets"], ["ref", "SP-0-1"], ["nope", "yes"]]) {
    assert.deepEqual(await found(`has_tag(tags, '${k}=${v}')`), records.filter((r) => r.tags[k] === v).map(osm).sort(), `${k}=${v}`);
  }
});

test("a tag's huge shape, whole, no tile read before it", async () => {
  const lake = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 });
  try {
    const { rows } = await lake.query("select osm, json_array_length(shape, '$.coordinates[0]') from pois where tags ->> 'natural' = 'water'", { budget: 100 });
    assert.deepEqual(rows, [["w9001", 4001]]);
  } finally { await lake.close(); }
});

// What it reads (each on an engine just opened, with nothing kept): in requests and bytes.
const reads = async (q) => {
  const fresh = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 });
  try { return await fresh.query(q, { budget: 100 }); } finally { await fresh.close(); }
};

// (By its id, by its tag from the by-kind copy, and in a box from its tile.)
test("simplify: a huge shape from its coarse outline, if that's near enough, its shape not read (#1156)", async () => {
  const lake = records.find((r) => r.id === 9001), [w, s, e, n] = lake.b, ring = lake.g.coordinates[0];
  const wheres = ["osm = 'w9001'", "tags ->> 'natural' = 'water'", `name = 'Lake' and lon between ${w} and ${e} and lat between ${s} and ${n}`];
  const M = 111195, k = Math.cos((s + n) / 2 * Math.PI / 180);
  // How far the lake's corners are from a ring's sides, at most, in metres.
  const off = (on) => Math.max(...ring.filter((_, i) => i % 10 === 0).map(([x, y]) => Math.min(...on.slice(1).map(([bx, by], i) => {
    const [ax, ay] = on[i], [px, py, qx, qy] = [(ax - x) * k * M, (ay - y) * M, (bx - x) * k * M, (by - y) * M], [dx, dy] = [qx - px, qy - py];
    const t = Math.max(0, Math.min(1, -(px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px + t * dx, py + t * dy);
  }))));
  for (const where of wheres) {
    const whole = await reads(`select shape from pois where ${where}`), files = [];
    assert.equal(JSON.parse(whole.rows[0][0]).coordinates[0].length, 4001, where);
    let was = 4001;
    for (const m of [20, 298, 299, 600, 5000]) {
      build.asked.length = 0;
      const q = await reads(`select simplify(shape, ${m}) as s, simplify(p.shape, ${m}) from pois p where ${where}`);
      files.push(build.asked.some((f) => /outlines/.test(f)));
      const got = JSON.parse(q.rows[0][0]).coordinates[0];
      assert.equal(q.rows[0][0], q.rows[0][1]);
      assert.deepEqual(q.columns, ["s", `simplify(p.shape, ${m})`]);
      assert.ok(got.length >= 4 && got.length < 1000 && off(got) <= m + 1, `${where}, ${m}: ${got.length} points, ${off(got)} m off`);
      assert.deepEqual(got[0], got.at(-1));
      if (m >= 299) assert.ok(q.bytes < whole.bytes, `${where}, ${m}: ${q.bytes} bytes, the shape's ${whole.bytes}`);
      was = got.length;
    }
    assert.ok(was < 40, `${was} points`);
    assert.deepEqual(files, [false, false, true, true, true], where);
    // (0, or less: whole. Null: null.)
    assert.deepEqual((await reads(`select simplify(shape, 0) = shape, simplify(shape, -1) = shape, simplify(shape, null) from pois where ${where}`)).rows, [[1, 1, null]]);
  }
});

// (What the page asks for: the outline in the shape's place, said to be one.)
test("outlines: a huge shape only handed back is its outline, whose it is said; else whole (#1156)", async () => {
  const lake = records.find((r) => r.id === 9001), [w, s, e, n] = lake.b, box = `lon between ${w} and ${e} and lat between ${s} and ${n}`;
  const outline = (await reads("select simplify(shape, 299) from pois where osm = 'w9001'")).rows[0][0];
  const shape = (await reads("select shape from pois where osm = 'w9001'")).rows[0][0];
  const asked = async (q) => {
    const fresh = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 });
    try {
      build.asked.length = 0;
      const got = await fresh.query(q, { budget: 100, outlines: true }), files = [...build.asked];
      // (Then whole, by whose they are: as the shape is, in a read of its own; none of one that wasn't.)
      if (got.coarse) {
        build.asked.length = 0;
        const whole = await fresh.wholes(["w9001", "w1"]);
        assert.deepEqual(whole.rows, [["w9001", shape]], q);
        assert.equal(whole.requests, 1, q);
      }
      return { ...got, files };
    } finally { await fresh.close(); }
  };
  for (const q of ["select osm, shape from pois where osm = 'w9001'", "select osm, shape from pois where tags ->> 'natural' = 'water'", `select p.osm, p.shape as s from pois p where p.name = 'Lake' and ${box}`]) {
    const got = await asked(q);
    assert.deepEqual([got.rows, got.coarse, got.metres], [[["w9001", outline]], [{ row: 0, col: 1, osm: "w9001" }], 299], q);
    assert.ok(got.files.some((f) => /outlines/.test(f)), q);
  }
  // (Among others, sorted: its own row and column, and theirs as they are.)
  const all = `select * from pois where ${box} order by area(shape) desc, osm`;
  const [some, whole] = [await asked(all), await reads(all)], k = whole.columns.indexOf("shape");
  assert.ok(whole.rows.length > 1);
  assert.deepEqual(some.coarse.map((c) => [c.osm, c.col, some.rows[c.row][1]]), [["w9001", k, "w9001"]]);
  some.rows.forEach((r, i) => assert.deepEqual(i === some.coarse[0].row ? r.with(k, whole.rows[i][k]) : r, whole.rows[i]));
  // (Sorted by its area, or its area beside it: neither needs its shape, #1208.)
  const biggest = await asked("select shape, osm from pois where tags ->> 'natural' = 'water' order by area(shape) desc limit 1");
  assert.deepEqual([biggest.rows, biggest.coarse], [[[outline, "w9001"]], [{ row: 0, col: 0, osm: "w9001" }]]);
  const beside = await asked("select shape, area(shape) from pois where osm = 'w9001'"), sure = (await reads("select area(shape || '') from pois where osm = 'w9001'")).rows[0][0];
  assert.deepEqual([beside.rows[0][0], beside.coarse?.length], [outline, 1]);
  assert.ok(sure > 1e6 && Math.abs(beside.rows[0][1] - sure) < 1 + sure * 1e-6, `${beside.rows[0][1]}, not ${sure}`);
  // (Two of them a row.)
  assert.deepEqual((await asked("select a.shape, 1, b.shape from pois a join pois b on b.osm = a.osm where a.osm = 'w9001'")).coarse, [{ row: 0, col: 0, osm: "w9001" }, { row: 0, col: 2, osm: "w9001" }]);
  for (const q of ["select area(shape), length(shape) from pois where osm = 'w9001'", "select collect(shape) from pois where osm = 'w9001'", "select shape from (select * from pois) where osm = 'w9001'", "select distinct shape from pois where osm = 'w9001'", "select shape s from pois where osm = 'w9001' order by length(s)"]) {
    const got = await asked(q);
    assert.equal(got.coarse, undefined, q);
    assert.deepEqual(got.rows, (await reads(q)).rows, q);
  }
  assert.equal((await reads("select shape from pois where osm = 'w9001'")).coarse, undefined, "not asked for: none");
});

test("a rare tag reads less than a common one, and neither a request a block (#757)", async () => {
  const of = (tag) => reads(`select count(*) from pois where has_tag(tags, '${tag}')`);
  const few = await of("toilets:menstrual_products=yes"), many = await of("amenity=toilets");
  assert.ok(few.bytes < many.bytes / 2, `${few.bytes} of ${many.bytes} bytes`);
  // (400 of them, in blocks of 2 kB and parts of 300 bytes.)
  assert.ok(many.requests < 400, `${many.requests} requests`);
});

// (Answers are held back till no more is asked for: all let go together are a round. The reader
// asks for 32 at once, js/sqlwasm/reads.js, and the rest as those are answered: so with 32 held,
// half are let go for the next to come.)
test("an in's values are read together: no more rounds of requests than one value's (#1336)", async () => {
  let held = [], quiet, times = 0;
  const slow = createServer(async (req, res) => {
    clearTimeout(quiet);
    quiet = setTimeout(() => { times++; held.splice(0).forEach((go) => go()); }, 50);
    const turn = new Promise((go) => held.push(go));
    if (held.length === 32) held.splice(0, 16).forEach((go) => go());
    const got = await fetch(build.url + req.url, { headers: req.headers.range ? { range: req.headers.range } : {} });
    const body = Buffer.from(await got.arrayBuffer()), range = got.headers.get("content-range");
    await turn;
    res.writeHead(got.status, { "content-length": body.length, ...(range && { "content-range": range }) }).end(body);
  }).listen(0);
  await once(slow, "listening");
  const url = `http://127.0.0.1:${slow.address().port}`;
  const rounds = async (q) => {
    const s = await openSql({ goblin: url, names: `${url}/names`, cache: 0 });
    try {
      times = 0;
      const { rows } = await s.query(q, { budget: 100 });
      return { n: times, ids: rows.flat().sort() };
    } finally { await s.close(); }
  };
  const [w, so, e, n] = tiles[0].bbox, box = `lon between ${w} and ${e} and lat between ${so} and ${n}`;
  const near = (tag) => `with a as (select geom from pois where osm in ('n1', 'n150', 'n299')) select b.osm from a join pois b on dwithin(a.geom, b.geom, 30000) where b.${tag}`;
  try {
    for (const q of [(tag) => `select osm from pois where ${tag}`, (tag) => `select osm from pois where ${tag} and ${box}`, (tag) => `select osm from pois where ${tag} order by popularity desc limit 1000`, near]) {
      const one = await rounds(q("tags ->> 'amenity' = 'cafe'")), other = await rounds(q("tags ->> 'amenity' = 'toilets'"));
      const both = await rounds(q("tags ->> 'amenity' in ('cafe', 'toilets')"));
      assert.deepEqual(both.ids, [...one.ids, ...other.ids].sort());
      assert.ok(one.ids.length && other.ids.length && both.n <= Math.max(one.n, other.n), `${both.n} rounds, ${one.n} and ${other.n} for each: ${q("…")}`);
    }
  } finally { slow.closeAllConnections(); slow.close(); }
});

test("one relation, way or node by its id reads its own block, not its tile", async () => {
  const all = await reads("select count(*), max(length(shape)) from pois where tags ->> 'route' = 'bus'");
  for (const id of ["r3060", "w3", "n3300"]) {
    const one = await reads(`select osm, shape from pois where osm = '${id}'`);
    assert.equal(one.rows[0][0], id);
    assert.ok(one.bytes < all.bytes / 2, `${id}: ${one.bytes} of ${all.bytes} bytes`);
  }
});

test("a huge shape reaching into the box, its point outside: not a row, nor read (#779)", async () => {
  const [cx, cy] = records.find((r) => r.t === "w" && r.id === 9001).p;
  const box = (x0, x1, shape = "length(shape)") => `select osm, ${shape} from pois where tags ->> 'natural' = 'water' and lon between ${cx + x0} and ${cx + x1} and lat between ${cy - 0.2} and ${cy + 0.2}`;
  const shore = await reads(box(0.3, 0.7)), middle = await reads(box(-0.2, 0.2));
  assert.deepEqual(shore.rows, []);
  assert.equal(middle.rows[0][0], "w9001");
  // (The middle's box, without its shape: what the shore's reads, and with it, kilobytes more.)
  const bare = await reads(box(-0.2, 0.2, "1"));
  assert.ok(Math.abs(shore.bytes - bare.bytes) < 200 && middle.bytes - bare.bytes > 3000, `${shore.bytes}, ${bare.bytes} and ${middle.bytes} bytes`);
});

test("an or of likes with no start is one read, not one each", async () => {
  const plan = async (where) => (await sql.query(`explain query plan select name from pois where tags->>'highway' = 'residential' and (${where})`)).rows.map((r) => r.at(-1));
  assert.equal((await plan("name like '%t 1 1%' or name like '%t 2 2%'")).filter((d) => d.startsWith("SCAN")).length, 1);
  const wanted = records.filter((r) => r.tags.highway && /t 1 1|t 2 2/.test(r.tags.name)).map(osm).sort();
  assert.ok(wanted.length > 2);
  assert.deepEqual(await found("tags->>'highway' = 'residential' and (name like '%t 1 1%' or name like '%t 2 2%')"), wanted);
});

test("a tag's rows asked for no shape, then for theirs: the same rows, each where it is", async () => {
  const some = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 });
  const q = async (s) => (await some.query(s, { budget: 100 })).rows;
  for (const [k, v] of [["highway", "residential"], ["natural", "water"], ["amenity", "cafe"], ["type", "route"]]) {
    const where = `from pois where tags->>'${k}' = '${v}'`, of = records.filter((r) => r.tags[k] === v);
    assert.deepEqual((await q(`select osm, name ${where} order by osm`)), of.map((r) => [osm(r), r.tags.name ?? null]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    assert.deepEqual(await q(`select count(*) ${where}`), [[of.length]]);
    const full = await q(`select osm, lon, lat, shape is null, area(shape) ${where}`);
    assert.equal(full.length, of.length);
    assert.ok(full.every((r) => r[1] < -60 && r[2] > 0 && (v !== "water" || r[4] > 0)), `${k}: where they are`);
    // (And of two at once, one asked for where it is and one not.)
    assert.deepEqual(await q(`select count(*), count(b.lon) from pois a join pois b on b.osm = a.osm where a.tags->>'${k}' = '${v}' and b.tags->>'${k}' = '${v}' and b.lon < -60`), [[of.length, of.length]]);
  }
  await some.close();
});
