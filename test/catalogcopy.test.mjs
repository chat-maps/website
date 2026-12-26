// SPDX-License-Identifier: AGPL-3.0-only
// Which of the map's layers read the tiles of roads, buildings or small points, as the
// by-kind copy doesn't hold all of theirs (#993): only those listed here, by why. A new layer
// that does fails this: hold its values (goblin-rs kinds.rs COVER_BUT, COVER_ALWAYS), or,
// where they're too common, list it. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeFilter } from "../js/shared/filters.js";
import { coveredBy, COPY_KEYS } from "../js/goblin/kinds.js";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
// What the build leaves out, from its source: { key: [its common values] }.
const [, list] = /const COVER_BUT: .*? = \[\n([\s\S]*?)\n\];/.exec(read("tools/goblin-rs/src/kinds.rs"));
const BUT = Object.fromEntries([...list.matchAll(/\("([^"]+)", &(\[.*?\])\)/g)].map(([, k, vs]) => [k, JSON.parse(vs)]));
// (Every other key is held whole: on the planet, at most COVER_MAX of each theme, or in
// COVER_ALWAYS.)
const covers = COPY_KEYS.flatMap((k) => (BUT[k] ? BUT[k].map((v) => `${k}!${v}`) : [k]));
const held = (l) => coveredBy(makeFilter(["layer", l]), COPY_KEYS, covers, (k) => covers.includes(k));

// They want a value too common to hold.
const COMMON = `
building/apartments building/detached building/garage building/house building/house/detached
building/house/semi-detached building/house/terrace building/house/terraced building/residential
building/shed highway/footway highway/footway/conveying highway/footway/informal highway/path
highway/path/bicycle_foot highway/path/boardwalk highway/path/crossing/bicycle_foot
highway/path/informal highway/path/traffic_island_shared highway/primary highway/residential
highway/secondary highway/service highway/service/alley highway/service/drive-through
highway/service/driveway highway/service/emergency_access highway/service/parking_aisle
highway/tertiary highway/track highway/unclassified historic/building leisure/slipway_drivable
natural/tree natural/tree/broadleaved natural/tree/broadleaved/deciduous
natural/tree/broadleaved/evergreen natural/tree/needleleaved natural/tree/needleleaved/deciduous
natural/tree/needleleaved/evergreen x/buildings x/mtb-trails x/paths x/roads-all x/roads-major
x/trails`;
// By a tag the copy isn't filed by: a relation's type, mostly.
const OTHER_TAGS = `
bridge/support/pier embankment highway/path/crossing internet_access/wlan
leisure/marina_no_facilities network/type/node_network-DE-NL-BE-LU noexit/yes piste/take_off
type/associatedStreet type/boundary type/connectivity type/destination_sign type/enforcement
type/enforcement/maxspeed type/multipolygon type/restriction type/route type/route_master type/site
type/waterway x/bridges x/covered-bridges`;

test("the map's layers are read from the by-kind copy, but for those known not to be", () => {
  assert.equal(Object.keys(BUT).length, 6);
  // (@templates/…: parts of the catalog's source, not layers people ask for.)
  const layers = JSON.parse(read("data/catalog.json")).filter((c) => c.tags && !c.id.startsWith("@templates/"));
  assert.ok(layers.length > 1500);
  const tiles = layers.filter((l) => !held(l)).map((l) => l.id).sort();
  assert.deepEqual(tiles, `${COMMON} ${OTHER_TAGS}`.trim().split(/\s+/).sort());
});
