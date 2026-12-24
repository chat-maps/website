// SPDX-License-Identifier: AGPL-3.0-only
// pois without a tag in a big box, with a limit (js/sql/reader.js pois): its tiles a few at
// a time, till they have the rows, not refused for what the whole box would need; without
// a limit, refused at once as before (#766). The rest only if asked (more).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { forTests } = await import("../js/sql/reader.js");

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
// Four tiles, a quarter of the box each, many points in each.
const quarters = [[-81, 43, -80.5, 43.5], [-80.5, 43, -80, 43.5], [-81, 43.5, -80.5, 44], [-80.5, 43.5, -80, 44]];
const tiles = quarters.map((b, k) => Array.from({ length: 3000 }, (_, i) => ({ t: "n", id: k * 10000 + i + 1, tags: { amenity: "bench", note: `N${Math.floor(rnd() * 1e9)}` }, p: [b[0] + rnd() * 0.5, b[1] + rnd() * 0.5] })));
// And a shallow tile over all of them, a whole sea's few (its ferries and cables): read last.
const shallow = Array.from({ length: 50 }, (_, i) => ({ t: "n", id: 90000 + i + 1, tags: { route: "ferry" }, p: [-81 + rnd(), 43 + rnd()] }));

test("no tag, a big box, a limit: a few tiles read, the rows at once; without a limit, refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "anylimit-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    tiles.forEach((rs, k) => writeFileSync(join(dir, `src/tiles/${k + 1}.json.gz`), gzipSync(JSON.stringify(rs))));
    writeFileSync(join(dir, "src/tiles/5.json.gz"), gzipSync(JSON.stringify(shallow)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [...quarters.map((bbox, k) => ({ tip: k + 1, zoom: 9, bbox, features: 3000 })), { tip: 5, zoom: 2, bbox: [-90, 0, 0, 66.5], features: 50 }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    // (Through the reader's own fetch, as the page's: its budget counted.)
    globalThis.fetch = fetch;
    globalThis.postMessage = () => {};
    // (Opened by the plain fetch: the reader's counts only a query's reads.)
    const open = async () => { let f = fetch; const g = await openGoblin("base", { fetch: (u, o) => f(u, o) }); f = forTests.mapFetch; return g; };
    const bbox = [-81, 43, -80, 44];
    const q = { rules: [{}], anyKind: true, costly: true, bbox, fields: ["osm"] };
    const osm = (c) => (c.n ? new TextDecoder().decode(c.cols.osm.bytes).split("\u0001") : []);
    const g = await openGoblin("base", { fetch });
    const whole = (await g.query({ bbox, filter: () => true, points: true, shapes: false, plan: true })).bytes;
    // (A budget for a little over half the box's tiles.)
    const budget = Math.floor(whole * 0.6);
    forTests.use(await open(), budget);
    await assert.rejects(forTests.pois(q), /over budget: every feature in this box needs at least/);
    forTests.use(await open(), budget);
    const first = await forTests.pois({ ...q, limit: 10 });
    assert.ok(first.chunks[0].n >= 10, `rows: ${first.chunks[0].n}`);
    assert.ok(osm(first.chunks[0]).every((o) => +o.slice(1) < 90000), "a deep tile's first, not the shallow one's");
    assert.equal(first.done, false);
    // (One tile's worth, a quarter of the box's.)
    assert.ok(forTests.spent() < whole / 3, `read ${forTests.spent()} of ${whole}`);
    // (Asked for more: the next tiles, not the rest at once; here two more, over the budget.)
    await assert.rejects(forTests.more({ scan: first.scan }), /over budget/);
    // (With room: the rest a few tiles at a time, none twice, every feature once in all.)
    forTests.use(await open(), Infinity);
    let b = await forTests.pois({ ...q, limit: 10 });
    const ids = osm(b.chunks[0]);
    let asks = 0;
    while (!b.done) { b = await forTests.more({ scan: b.scan }); ids.push(...osm(b.chunks[0])); asks++; }
    assert.ok(asks >= 2, `asked ${asks} times`);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids.length, 4 * 3000 + 50);
    // (In a place's outline, rank its cover: a tile that meets it first, whichever it is; the
    // others still read if asked for, every feature once.)
    for (let k = 0; k < 4; k++) {
      const [w, s] = quarters[k];
      let r = await forTests.pois({ ...q, limit: 10, rank: [[w + 0.1, s + 0.1, w + 0.2, s + 0.2]] });
      const got = osm(r.chunks[0]);
      assert.ok(got.length && got.every((o) => Math.floor((+o.slice(1) - 1) / 10000) === k), `quarter ${k}'s tile first`);
      while (!r.done) { r = await forTests.more({ scan: r.scan }); got.push(...osm(r.chunks[0])); }
      assert.equal(new Set(got).size, 4 * 3000 + 50);
      assert.equal(got.length, 4 * 3000 + 50);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
