// A names row's size_m2 (#857): its real area, not its box's, in eighths of a power of two
// (names-8): a long thin lake isn't its box, and a huge lake (its shape read apart) has the
// build's area ("@size"), not 0. A line's and a point's: 0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { openNames } from "../js/goblin/names.js";
import { geometryArea } from "../js/shared/measure.js";
import { goblin } from "./goblin.helper.mjs";

test("goblin names: a row's area its shape's, a huge one's too, in eighths (#857)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "namesarea-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const huge = Array.from({ length: 4001 }, (_, i) => [-80.5 + 0.2 * Math.cos((i % 4000) / 4000 * 2 * Math.PI), 43.5 + 0.1 * Math.sin((i % 4000) / 4000 * 2 * Math.PI)]);
    // (A thin one, corner to corner: its box 100 times its area, or so.)
    const thin = [[-81, 43], [-80.99, 43], [-80.8, 43.2], [-80.81, 43.2], [-81, 43]];
    const rs = [
      { t: "w", id: 1, tags: { natural: "water", name: "Huge Lake" }, p: [-80.5, 43.5], b: [-80.7, 43.4, -80.3, 43.6], g: { type: "Polygon", coordinates: [huge] } },
      { t: "w", id: 2, tags: { natural: "water", name: "Thin Lake" }, b: [-81, 43, -80.8, 43.2], g: { type: "Polygon", coordinates: [thin] } },
      { t: "w", id: 3, tags: { waterway: "river", name: "Long River" }, b: [-81, 43.3, -80.6, 43.3], g: { type: "LineString", coordinates: [[-81, 43.3], [-80.6, 43.3]] } },
      { t: "n", id: 4, tags: { amenity: "cafe", name: "Lake Cafe" }, p: [-80.45, 43.45] },
    ];
    writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: rs.length }] }));
    const out = join(dir, "out"), names = join(dir, "names");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["names", out, names], { stdio: "ignore" });
    const fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("file:")) return new Response(readFileSync(new URL(u)));
      const bytes = readFileSync(join(names, u.slice("names://x/".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
      return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
    };
    const ix = await openNames("names://x", { fetch });
    assert.equal(ix.index.format, "names-11");
    const row = async (q) => (await ix.search("names", q, { maxBlocks: 1e9 })).rows.find((r) => r.name.toLowerCase().startsWith(q));
    // (Rows as search gives them: log2 of m², in eighths.)
    const m2 = async (q) => { const r = await row(q); assert.ok(r, q); return +r.area ? 2 ** +r.area : 0; };
    const near = (got, want, what) => assert.ok(Math.abs(Math.log2(got / want)) <= 1 / 16 + 1e-9, `${what}: ${Math.round(got)} m², its shape's ${Math.round(want)}`);
    near(await m2("huge lake"), geometryArea(rs[0].g), "the huge lake");
    const box = [[-81, 43], [-80.8, 43], [-80.8, 43.2], [-81, 43.2], [-81, 43]];
    const thinM2 = await m2("thin lake");
    near(thinM2, geometryArea(rs[1].g), "the thin lake");
    assert.ok(thinM2 < geometryArea({ type: "Polygon", coordinates: [box] }) / 5, "not its box's");
    assert.equal(await m2("long river"), 0, "a line's: 0");
    assert.equal(await m2("lake cafe"), 0, "a point's: 0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
