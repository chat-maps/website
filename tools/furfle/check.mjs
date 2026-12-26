// SPDX-License-Identifier: AGPL-3.0-only
// furfle, end to end: a box and a place in several parts (Fiji, either side of 180°) cut from the
// live build, and the same questions asked of each cut and of the live planet: the same answers.
// Then one stopped part way and run again: the same cut.
//   node tools/furfle/check.mjs FURFLE [FOLDER]     (about 100 MB read)
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const furfle = resolve(process.argv[2]);
const dir = process.argv[3] ? resolve(process.argv[3]) : mkdtempSync(join(tmpdir(), "furfle-"));
const run = (...a) => promisify(execFile)(furfle, a, { maxBuffer: 1 << 28 }).then((r) => r.stdout);
const json = (d, f) => JSON.parse(readFileSync(join(dir, d, f)));

const inside = (w, s, e, n) => `lon between ${w} and ${e} and lat between ${s} and ${n}`;
const PLACES = [
  { name: "box", where: "-80.62,43.35,-80.37,43.53", ask: [
    [inside(-80.55, 43.42, -80.45, 43.5), ["amenity=cafe", "leisure=park", "highway=crossing", "building", "route=bus", "natural=water"]],
  ], names: ["Waterloo Park", "King Street North"] },
  { name: "fiji", where: "Fiji", ask: [
    [inside(178.3, -18.3, 178.6, -17.9), ["amenity=school", "highway=residential", "natural=water"]],
    // (Not from -180 itself: what lies on that line rounds to either side of it.)
    [inside(-179.99, -17.5, -179.5, -16.5), ["place=island", "natural=coastline"]],
  ], names: ["Suva"] },
];

await Promise.all(PLACES.map(async ({ name, where, ask, names }) => {
  await run("cut", where, join(dir, name));
  const both = async (q) => Promise.all([run("sql", "--format", "json", "--budget", "40", q), run("sql", "--format", "json", "--cut", join(dir, name), q)]);
  for (const [box, tags] of ask) for (const tag of tags) {
    const [live, cut] = await both(`select osm, lon, lat, area(shape), tags from pois where ${box} and has_tag(tags, '${tag}') order by osm`);
    assert.ok(live.length, `${name}: ${tag}: none, so nothing's checked`);
    assert.equal(cut, live, `${name}: ${tag}`);
    console.log(`${name}: ${tag}: ${live.split("\n").length - 1}, the same`);
  }
  for (const n of names) {
    const found = await run("sql", "--format", "json", "--cut", join(dir, name), `select name from names where name = '${n}'`);
    assert.ok(found.length, `${name}: no name ${n}`);
  }
  // (Its places and their outlines: its own Waterloo, not Belgium's.)
  if (name === "box") assert.ok(Number((await run("sql", "--cut", join(dir, name), "select count(*) from pois where has_tag(tags, 'amenity=cafe') and within(geom, 'Waterloo')")).split(/\s+/)[1]) > 0);
}));

// It says which Waterloo, by the region and country its outline is stored with.
const { stderr } = await promisify(execFile)(furfle, ["cut", "Q639408", join(dir, "waterloo"), "--no-names"]);
assert.match(stderr, /^Waterloo, Ontario, Canada \(r2062154\)/);
console.log("Waterloo, Ontario, Canada: said so");

// Stopped once it's kept something, and run again.
const child = spawn(furfle, ["cut", "Fiji", join(dir, "again")], { stdio: "ignore" });
const ended = new Promise((r) => child.on("exit", (code, signal) => r(signal)));
const journal = join(dir, "again/.cut-progress");
while (!(existsSync(journal) && readFileSync(journal, "utf8").split("\n").length > 40)) await new Promise((r) => setTimeout(r, 20));
child.kill("SIGKILL");
assert.equal(await ended, "SIGKILL");
await run("cut", "Fiji", join(dir, "again"));
assert.deepEqual(json("again", "region.json"), json("fiji", "region.json"));
console.log("stopped and run again: the same cut");
if (!process.argv[3]) rmSync(dir, { recursive: true });
