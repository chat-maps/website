// SPDX-License-Identifier: AGPL-3.0-only
// furfle-sql --latest (#640, src/latest.rs): a build with a layer over it answers as a build of all
// that would, on a few made-up tiles. (goblin-rs: test/goblin.helper.mjs's; FURFLE_SQL, or
// target/release's: cargo build --release.)
//   node tools/sql-rs/latest.mjs [js/sqlwasm/furfle_sql.wasm]      (and the SQL page's engine, as it reads them)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { zstdCompressSync } from "node:zlib";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { openEngine } from "../../js/sqlwasm/engine.js";
import { goblinRs, served } from "../../test/goblin.helper.mjs";

const BIN = process.env.FURFLE_SQL || new URL("target/release/furfle-sql", import.meta.url).pathname;
let seed = 11;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647), pick = (l) => l[Math.floor(rnd() * l.length)];
const boxes = [0, 1, 2, 3].map((k) => ({ tip: k + 1, zoom: 8, bbox: boxOf(8, 70 + (k % 2), 93 + (k >> 1)) }));
const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const qrank = [];
/** Its names, and how well known it is (a third of them). */
function called() {
  const one = () => rnd() < 0.5 ? `N${Math.floor(rnd() * 40)}` : `${pick(["Red", "Blue", "Café"])} ${pick(["Lion", "Park"])} ${Math.floor(rnd() * 9)}`;
  const tags = { name: one(), ...(rnd() < 0.2 && { alt_name: one() }) };
  return rnd() < 0.3 ? { ...tags, wikidata: `Q${qrank.push(Math.round(10 ** (1 + 6 * rnd())))}` } : tags;
}
/** A feature, as it's edited, in a tile. */
function make(t, id, [w, s, e, n]) {
  const x = w + (0.1 + 0.8 * rnd()) * (e - w), y = s + (0.1 + 0.8 * rnd()) * (n - s), names = called();
  if (t === "n") return { t, id, tags: { amenity: pick(["bench", "cafe", "pub"]), ...names }, p: [x, y] };
  return rnd() < 0.5 ? { t, id, tags: { natural: "water", ...names }, g: square(x, y, 0.001 + rnd() * 0.01) } : { t, id, tags: { highway: pick(["service", "track"]), surface: pick(["asphalt", "gravel"]), ...names }, g: { type: "LineString", coordinates: [[x, y], [x + 0.001 + rnd() * 0.01, y]] } };
}
const was = new Map(), now = new Map(); // ("n5": [tile, record])
boxes.forEach((b, k) => { for (let i = 1; i <= 1200; i++) { const r = make(i % 3 ? "n" : "w", k * 10000 + i, b.bbox); was.set(r.t + r.id, [k, r]); } });
// One value that only what goes has, and one only what comes.
was.get("n1")[1].tags = { amenity: "gone", name: "Gone" };
for (const [id, v] of was) if (id !== "n1") now.set(id, v);
const ids = [...was.keys()], hide = new Set(["n1"]), layer = new Set();
for (let i = 0; i < 300; i++) {
  const id = pick(ids), r = rnd();
  hide.add(id);
  if (r < 0.25) { now.delete(id); layer.delete(id); continue; }
  const k = r < 0.4 ? Math.floor(rnd() * 4) : was.get(id)[0]; // (Some to another tile.)
  now.set(id, [k, make(id[0], +id.slice(1), boxes[k].bbox)]);
  layer.add(id);
}
for (let i = 0; i < 100; i++) { const k = i % 4, r = make(i % 2 ? "n" : "w", 90000 + i, boxes[k].bbox); if (i === 1) r.tags.amenity = "new"; now.set(r.t + r.id, [k, r]); layer.add(r.t + r.id); }
const big = make("w", 95000, boxes[0].bbox);
now.set("w95000", [0, { ...big, tags: { natural: "water", name: "Big" }, g: square(boxes[0].bbox[0] + 0.3, boxes[0].bbox[1] + 0.3, 0.05) }]);
layer.add("w95000");

// The same in two: the first layer as things were partway, and a second over it, of the rest. Some are in both.
const mid = new Map(was), first = new Set(), firstHide = new Set(), later = new Set(), laterHide = new Set();
for (const id of new Set([...hide, ...layer])) {
  const r = rnd(), half = r < 0.35, twice = r > 0.65; // (Else: only in the second.)
  if (was.has(id) && (half || twice)) firstHide.add(id);
  if (half) { if (now.has(id)) { mid.set(id, now.get(id)); first.add(id); } else mid.delete(id); }
  if (twice) {
    if (rnd() < 0.3) mid.delete(id);
    else { const k = (now.get(id) ?? was.get(id))[0]; mid.set(id, [k, make(id[0], +id.slice(1), boxes[k].bbox)]); first.add(id); }
  }
  if (!half) { if (was.has(id) || first.has(id)) laterHide.add(id); if (now.has(id)) later.add(id); }
}
const both = [...laterHide].filter((id) => first.has(id));
assert.ok(both.length > 30 && [...laterHide].some((id) => firstHide.has(id)));

const tiles = (of, some = null) => boxes.map((b, k) => ({ ...b, records: [...of].filter(([id, [at]]) => at === k && (!some || some.has(id))).map(([, [, r]]) => r) }));
const all4 = boxes.map((b) => b.bbox), everywhere = [0, 1, 2, 3].map((i) => Math[i < 2 ? "min" : "max"](...all4.map((b) => b[i])));
const built = await Promise.all([tiles(was), tiles(now), tiles(now, layer), tiles(was, hide), tiles(mid, first), tiles(was, firstHide), tiles(now, later), tiles(was, new Set([...laterHide].filter((id) => !firstHide.has(id)))), tiles(mid, new Set(both))].map((t) => served(t, { tagix: true, names: { bbox: everywhere, crossings: [] }, qrank: `Entity,QRank\n${qrank.map((v, i) => `Q${i + 1},${v}`).join("\n")}\n` })));
const [old, full, over, gone, one, oneOld, two, twoOld, twoOne] = built.map((b) => b.dir);
for (const [at, dir] of [[over + "/old", gone], [one + "/old", oneOld], [two + "/old", twoOld], [two + "/old.1", twoOne]]) symlinkSync(dir, at);
// (hide.bin: each one's gap from the one before, as varints.)
for (const [dir, ids] of [[over, hide], [one, firstHide], [two, laterHide]]) {
  const gaps = []; let last = 0n;
  for (const k of [...ids].map((id) => (BigInt("nwr".indexOf(id[0])) << 60n) | BigInt(id.slice(1))).sort((a, b) => (a < b ? -1 : 1))) { let g = k - last; last = k; for (; g > 127n; g >>= 7n) gaps.push(Number(g & 127n) | 128); gaps.push(Number(g)); }
  writeFileSync(`${dir}/hide.bin`, zstdCompressSync(Buffer.from(gaps)));
}

// As goblin-rs latest leaves them: latest.json says what each has. The last has nothing.
const pub = mkdtempSync(`${tmpdir()}/latest-`);
const none = mkdtempSync(`${tmpdir()}/none-`);
writeFileSync(`${none}/hide.bin`, zstdCompressSync(Buffer.from([])));
const layers = [["day", one, true, [0]], ["new", two, true, [0, 1]], ["none", none, false, []]].map(([name, dir, has, old]) => ({ name, has, old, first: Number(execFileSync(goblinRs(), ["layer", "file", dir, `${pub}/${name}.layer`], { encoding: "utf8" })) }));
writeFileSync(`${pub}/latest.json`, JSON.stringify({ build: "planet-1", names: "planet-names-1", to: "2026-12-31T19:00:00Z", layers }));

// (Each of `over`: a layer's folder, or one with a latest.json.)
const ask = (sql, cut, ...over) => execFileSync(BIN, ["--cut", cut, ...(over.length ? ["--latest"] : []), "--format", "json", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FURFLE_LATEST: over.join(",") } });
const [w, s] = boxes[0].bbox, moved = [...hide].filter((id) => layer.has(id)).slice(0, 3), dead = [...hide].find((id) => !now.has(id));
// The SQL page's: latest/NAME.layer is read from where latest.json is, the rest of the full build.
// Two of it: one that reads the full build's and the layers' parts side by side, each run again once what it asked for is there; and one
// that reads them one after another. How much each reads, of the same queries: the first no more, or a part done over didn't begin as it did.
const engineOf = (apart) => {
  const e = { read: 0 }, begun = [];
  const bytes = (wants) => wants.map(([file, at, n]) => {
    const b = readFileSync(file.startsWith("latest/") ? `${pub}/${file.slice(7)}` : `${old}/${file}`), got = n === null ? b : b.subarray(at, at + n);
    e.read += got.length;
    return got;
  });
  // (Of what's begun, the last first: an order as unlike the one it's asked for in as can be.)
  bytes.any = (batches) => { begun.push(...batches); const [n, wants] = begun.pop(); return { n, got: bytes(wants) }; };
  bytes.apart = apart;
  const open = openEngine(new WebAssembly.Module(readFileSync(process.argv[2])), bytes, "planet-1", JSON.parse(readFileSync(`${pub}/latest.json`, "utf8")));
  e.query = (sql) => { const from = e.read, got = open.query(sql); return { ...got, read: e.read - from }; };
  return e;
};
const page = process.argv[2] && engineOf(false), apart = page && engineOf(true);
const asked = (sql) => { const { columns, rows, read } = page.query(sql); page.lately = read; return rows.map((r) => `${JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, r[i]])))}\n`).join(""); };
let stale = 0;
try {
  const all = [
    "select count(*) n from pois",
    "select count(*) n from pois where tags ->> 'amenity' = 'cafe'",
    "select count(*) n from pois where tags ->> 'surface' is not null",
    "select tags ->> 'amenity' a, count(*) n from pois where tags ->> 'amenity' is not null group by 1 order by 1",
    "select distinct tags ->> 'amenity' a from pois where tags ->> 'amenity' is not null order by 1",
    "select tags ->> 'highway' a, tags ->> 'surface' b, count(*) n from pois where tags ->> 'highway' is not null group by 1, 2 order by 1, 2",
    "select osm, name, tags, shape, lon, lat from pois where tags ->> 'highway' is not null order by osm",
    `select osm, name from pois where tags ->> 'amenity' in ('pub', 'cafe') and lon < ${w + 0.7} and lat < ${s + 0.6} order by osm`,
    "select osm, area(shape) a from pois where tags ->> 'natural' = 'water' order by 2 desc limit 60",
    "select osm, line_length(shape) a from pois where tags ->> 'highway' = 'track' order by 2 desc limit 40 offset 7",
    `select osm, name, tags from pois where osm in (${[...moved, dead, "w95000", "n2"].map((x) => `'${x}'`)}) order by osm`,
    ...[...moved, dead].map((x) => `select tags, shape from pois where osm = '${x}'`),
    "select osm from pois where name = 'N7' and tags ->> 'amenity' is not null order by osm",
    `select osm from pois where intersects(shape, '${JSON.stringify(square(w + 0.2, s + 0.2, 0.4))}') and tags ->> 'natural' = 'water' order by osm`,
    `select osm from pois where within(geom, '${JSON.stringify(square(w + 0.2, s + 0.2, 0.4))}') and tags ->> 'amenity' is not null order by osm`,
    `select osm, distance from nearest('amenity=pub', '${JSON.stringify({ type: "Point", coordinates: [w + 0.7, s + 0.5] })}', 12, 90000) order by distance`,
    "select a.osm x, b.osm y from pois a join pois b on dwithin(a.geom, b.geom, 900) where a.tags ->> 'amenity' = 'pub' and b.tags ->> 'highway' = 'track' order by 1, 2",
    "select count(*) n from (select osm from pois where tags ->> 'amenity' = 'bench' limit 900)",
    // (By name: the layer's own name index's, and the full build's without what's replaced.)
    "select osm, name, tags from pois where name match 'lion' order by osm",
    "select osm from pois where name match 'red lion' and tags ->> 'amenity' = 'pub' order by osm",
    `select osm from pois where name match 'cafe pa*' and lon < ${w + 0.7} order by osm`,
    "select count(*) n from pois where name match 'lion'",
    "select count(*) n from pois where name match 'blue park'",
    "select count(*) n from pois where name match 're*'",
    "select count(*) n from pois where names match 'park'",
    "select osm from pois where names match 'blue lion' order by osm",
    "select name, osm from pois where name = 'N7' order by osm",
    "select name, osm from pois where name like 'red%' order by osm",
    "select osm, tags from pois where name = 'Gone' or name = 'Big' order by osm",
    "select popularity p from pois where tags ->> 'amenity' = 'cafe' order by popularity desc limit 50",
    "select popularity p from pois where name = 'N7' order by popularity desc limit 12",
    "select count(*) n from (select osm from pois where name match 'lion' limit 700)",
    "select count(*) n from pois where popularity > 0",
    // (By the words' lists alone, where each layer's old/ has only those to take away by: of names, and of other names too.)
    ...["lion", "red lion", "blue park", "cafe lion 4", "re* lion", "n7", "gone"].flatMap((w) => [`select count(*) from pois where name match '${w}'`, `select count(*) from pois where names match '${w}'`]),
  ];
  for (const sql of all) {
    const want = ask(sql, full);
    assert.equal(ask(sql, old, over), want, sql);
    assert.equal(ask(sql, old, one, two), want, `two layers: ${sql}`);
    assert.equal(ask(sql, old, pub), want, `latest.json: ${sql}`);
    if (page) {
      assert.equal(asked(sql), want, `the page's: ${sql}`);
      const [a, b] = [page.lately, apart.query(sql).read];
      assert.ok(a <= b, `${a} bytes read side by side, ${b} one after another: ${sql}`);
    }
    stale += ask(sql, old) !== want;
  }
  // (Each says something of what's changed, but one of popularity, and some of a few features.)
  assert.ok(stale >= all.length - 6, `${stale} of ${all.length} differ without the layer`);
  // (How recent it is: as latest.json says; not said of a layer by itself.)
  const when = (over) => JSON.parse(ask("select osm_timestamp t, osm_revision r from meta", old, over));
  assert.deepEqual(when(pub), { t: "2026-12-31T19:00:00.000Z", r: null });
  assert.ok(!when(over).t);
  assert.throws(() => ask("select shared_node_count('w3', 'w6') n", old, over), /not with --latest yet/);
  console.log(`${all.length} answers with --latest are a full build's, of one layer and of two${page ? ", and in the SQL page's engine" : ""}; ${stale} aren't without it`);
} finally {
  built.forEach((x) => x.close());
  for (const d of [pub, none]) rmSync(d, { recursive: true });
}
