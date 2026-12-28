// A way that keeps its own shape keeps no point: the name index's names and addresses then
// place it at its shape's label point (#582: inside an area, on a line, as the build does),
// not its box's middle, outside an L-shaped park.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { openNames, addressesOf } from "../js/goblin/names.js";
import { goblin } from "./goblin.helper.mjs";

test("goblin names: an L-shaped park's place is in it, not its box's middle (#582)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "labelpoint-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    // An L: its box's middle (-80.5, 43.5) is in the notch, outside it.
    const L = [[-80.6, 43.4], [-80.4, 43.4], [-80.4, 43.44], [-80.56, 43.44], [-80.56, 43.6], [-80.6, 43.6], [-80.6, 43.4]];
    const rs = [
      { t: "w", id: 1, tags: { leisure: "park", name: "Ell Park", "addr:housenumber": "5", "addr:street": "Notch Road" }, b: [-80.6, 43.4, -80.4, 43.6], g: { type: "Polygon", coordinates: [L] } },
    ];
    writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: rs.length }] }));
    const out = join(dir, "out"), names = join(dir, "names");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" } });
    goblin(["names", out, names], { stdio: "ignore" });
    const fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("file:")) return new Response(readFileSync(new URL(u)));
      const bytes = readFileSync(join(names, u.slice("names://x/".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
      return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
    };
    const ix = await openNames("names://x", { fetch });
    const inL = ([x, y]) => (x >= -80.6 && x <= -80.4 && y >= 43.4 && y <= 43.44) || (x >= -80.6 && x <= -80.56 && y >= 43.4 && y <= 43.6);
    const [park] = (await ix.search("names", "ell park", { maxBlocks: 1e9 })).rows;
    const at = (r) => [+r.x / 1e7, +r.y / 1e7];
    assert.ok(park, "the park found");
    assert.ok(inL(at(park)), `the park at ${at(park)}`);
    const [addr] = (await ix.search("addresses", "")).rows.flatMap((r) => addressesOf(r, ix.cells)).filter((r) => r.number === "5" && r.street.startsWith("Notch"));
    assert.ok(addr, "its address found");
    assert.ok(inL(at(addr)), `its address at ${at(addr)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
