// One edit's cost in a build (#432): goblin-rs edit and churn, what tools/goblin/churn.sh runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { boxOf } from "../js/goblin/tilesbin.js";
import { decodeRecords, encodeRecords } from "../tools/goblin/recbin.mjs";
import { goblin } from "./goblin.helper.mjs";

const tile = (dir, tip) => decodeRecords(zstdDecompressSync(readFileSync(join(dir, `tiles/${tip}.rec.zst`))));

test("churn: an edit's build against the one it was edited from", () => {
  const dir = mkdtempSync(join(tmpdir(), "churn-"));
  try {
    // Two tiles of cafés and streets.
    const src = join(dir, "src");
    mkdirSync(join(src, "tiles"), { recursive: true });
    const tiles = [[16, 22], [17, 22]].map(([col, row], i) => {
      const bbox = boxOf(6, col, row), rs = [];
      const at = (j) => [bbox[0] + 0.1 + j * 0.01, bbox[1] + 0.1];
      for (let j = 0; j < 50; j++) rs.push({ t: "n", id: i * 1000 + j + 1, tags: { amenity: "cafe", name: `Place ${i} ${j}` }, p: at(j) });
      for (let j = 0; j < 5; j++) {
        const line = [0, 1, 2, 3, 4, 5].map((k) => [at(j)[0] + k * 0.001, at(j)[1] + 0.05 + (k % 2) * 0.001]);
        rs.push({ t: "w", id: i * 1000 + j + 1, tags: { highway: "residential", name: `Street ${i} ${j}` }, b: [line[0][0], line[0][1], line[5][0], line[1][1]], p: line[2], g: { type: "LineString", coordinates: line } });
      }
      writeFileSync(join(src, `tiles/${i + 1}.rec.zst`), zstdCompressSync(encodeRecords(rs)));
      return { tip: i + 1, zoom: 6, bbox, features: rs.length };
    });
    writeFileSync(join(src, "index.json"), JSON.stringify({ tileExt: "rec.zst", source: { guid: "g" }, tiles }));

    const build = (name, edit) => {
      const w = join(dir, name), side = edit ? join(w, "sidecar") : src;
      mkdirSync(w, { recursive: true });
      if (edit) goblin(["edit", src, side, edit], { stdio: "ignore" });
      goblin(["themed", side, join(w, "themed")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
      goblin(["kinds", side, join(w, "themed")], { stdio: "ignore" });
      goblin(["names", join(w, "themed"), join(w, "names")], { stdio: "ignore" });
      goblin(["hashes", join(w, "themed"), join(w, "names"), join(w, "baseline/hashes")], { stdio: "ignore" });
      return w;
    };
    const base = build("base"), same = build("same", "same"), renamed = build("renamed", "rename-place:n1007"), moved = build("moved", "move-street");
    // The edit is of that thing alone, and the other tile is the base's own file.
    const names = (d) => tile(d, 2).map((r) => r.tags.name);
    const was = names(src), now = names(join(renamed, "sidecar"));
    assert.deepEqual(now.filter((n, i) => n !== was[i]), ["Place 1 6 Quokka"]);
    assert.equal(statSync(join(renamed, "sidecar/tiles/1.rec.zst")).ino, statSync(join(src, "tiles/1.rec.zst")).ino);
    assert.equal(was.includes("Place 1 6 Quokka"), false, "the base's own tile isn't written to");
    // One point of one street moved.
    const lines = (d) => [1, 2].flatMap((t) => tile(d, t)).filter((r) => r.t === "w").flatMap((r) => r.g.coordinates.map(String));
    const [a, b] = [lines(src), lines(join(moved, "sidecar"))];
    assert.equal(b.filter((p, i) => p !== a[i]).length, 1);
    assert.throws(() => goblin(["edit", src, join(dir, "no"), "rename-place:n99999"], { stdio: "ignore" }));

    const out = goblin(["churn", base, same, renamed, moved]).toString();
    const row = (n) => out.split("\n").find((l) => l.startsWith(`${n} `)).split(/\s+/);
    assert.match(out, /^same: the same, every file$/m);
    const [, files, , fresh, changed, pieces] = row("same");
    assert.deepEqual([files.split("/")[0], +fresh, changed, pieces], ["0", 0, "0", "0"]);
    for (const n of ["renamed", "moved"]) {
      const [, , mb, fresh, tiles] = row(n);
      assert.equal(tiles, "1", `${n}: one tile`);
      assert.ok(+fresh > 0 && +fresh <= +mb + 0.05, `${n}: ${fresh} MB new of ${mb}`);
    }
    // A tile gone: the other's file as it was, and one fewer listed.
    goblin(["edit", src, join(dir, "fewer"), "drop-tile"], { stdio: "ignore" });
    assert.equal(JSON.parse(readFileSync(join(dir, "fewer/index.json"), "utf8")).tiles.length, 1);
    // A town added beside a café.
    goblin(["edit", src, join(dir, "town"), "add-town"], { stdio: "ignore" });
    assert.deepEqual([1, 2].flatMap((t) => tile(join(dir, "town"), t)).filter((r) => r.tags.place).map((r) => r.tags), [{ place: "hamlet", name: "Quokkaville" }]);
    assert.match(out, /tiles' pieces: .*poi 1/);
    assert.match(out, /tiles' pieces: .*roads 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
