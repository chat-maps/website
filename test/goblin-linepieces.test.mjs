// A huge line in pieces (#961, goblin-rs themed LINE_PIECE): read whole, its shape as ever;
// zoomed in on a box (shapesFor's box), only its pieces there, and its coarse outline
// elsewhere, still "@coarse"; asked again there, nothing more; asked for all, its shape.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { goblin } from "./goblin.helper.mjs";
const { openGoblin, piecesWithCoarse } = await import("../js/goblin/index.js");
const { filterFor } = await import("../js/shared/filters.js");

// (A bus route of 60 lines of 100 points, west to east across the tile: by place, pieces of 0.05° at most.)
const lines = Array.from({ length: 60 }, (_, j) => Array.from({ length: 100 }, (_, i) => { const x = -81.9 + (j * 99 + i) * 0.0005; return [x, 43.5 + 0.02 * Math.sin(x * 20)]; }));
const pts = lines.flat(), box = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const records = [{ t: "r", id: 7, tags: { type: "route", route: "bus", name: "Long Bus" }, p: pts[3000], b: box, g: { type: "MultiLineString", coordinates: lines } }];
const close = (a, b) => a.length === b.length && a.every((l, i) => l.length === b[i].length && l.every((p, k) => Math.abs(p[0] - b[i][k][0]) < 1e-5 && Math.abs(p[1] - b[i][k][1]) < 1e-5));

test("goblin: a huge line in pieces, read whole, then a box's pieces and its coarse outline elsewhere", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pieces-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: 1 }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const filter = filterFor(["layer", { tags: { type: "route", route: "bus" }, types: "rel" }]);
    const q = { bbox: [-82, 43, -79, 44], filter };
    // (Whole: its lines, as they were.)
    const whole = (await (await openGoblin("base", { fetch })).query(q)).features[0];
    assert.equal(whole.geometry.type, "MultiLineString");
    assert.ok(close(whole.geometry.coordinates, lines), "its shape, every piece's lines");
    const shapeBytes = (reads) => reads.filter(([l, , fresh]) => fresh && /\|[bp]\d+$/.test(l)).reduce((n, r) => n + r[1], 0); // (downloaded)
    const g = await openGoblin("base", { fetch });
    const [f] = (await g.query({ ...q, coarseShapes: true })).features;
    assert.equal(f.properties["@coarse"], g.info.coarse, "its coarse outline");
    // (A box at its west end: the pieces there, its coarse outline east of them.)
    const west = [-81.95, 43.4, -81.8, 43.6];
    const one = await g.shapesFor([f], { box: west });
    assert.ok(one.partial.has(f));
    assert.equal(f.properties["@coarse"], g.info.coarse, "still coarse");
    const read = shapeBytes(one.stats.reads), full = shapeBytes((await (await openGoblin("base", { fetch })).query(q)).stats.reads);
    assert.ok(read > 0 && read < full / 3, `a piece or two read (${read} bytes of ${full})`);
    const ls = f.geometry.coordinates;
    const meets = (l) => l.some(([x, y]) => x >= west[0] && x <= west[2] && y >= west[1] && y <= west[3]);
    assert.ok(lines.filter(meets).every((l) => ls.some((m) => close([m], [l]))), "each of its lines in the box, whole");
    assert.ok(Math.max(...ls.flat().map((p) => p[0])) > -79.1, "its coarse outline to its east end");
    assert.ok(ls.length < 30, `the rest coarse (${ls.length} lines)`);
    // (The same box again: nothing more.)
    const again = await g.shapesFor([f], { box: west });
    assert.equal(again.partial.size, 0);
    assert.equal(shapeBytes(again.stats.reads), 0);
    // (All of it: its shape, no longer coarse.)
    await g.shapesFor([f], { box: [-82, 43, -79, 44] });
    assert.equal(f.properties["@coarse"], undefined);
    assert.ok(close(f.geometry.coordinates, lines));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("piecesWithCoarse: the coarse outline outside the pieces' boxes, a point more each side", () => {
  const coarse = { type: "LineString", coordinates: [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]] };
  const g = piecesWithCoarse([[[1, 0], [1.5, 0.1], [2, 0]]], [[0.9, -1, 2.1, 1]], coarse);
  assert.deepEqual(g.coordinates, [[[1, 0], [1.5, 0.1], [2, 0]], [[0, 0], [1, 0]], [[2, 0], [3, 0], [4, 0]]]);
});
