// goblin-rs's copies of the browser's functions, held to the browser's own (#491): what
// the name index is built with is what the browser searches it with. On real names
// (test/fixtures/probe-corpus.json: a sample of Canada's OpenStreetMap tags) and odd ones.
// (goblin-rs built first: test/goblin.helper.mjs.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { norm } from "../js/shared/filters.js";
import { placeScore } from "../js/map/core/pins.js";
import { houseNumbers } from "../js/shared/filters.js";
import { mallPhrase } from "../js/map/plugins/within/index.js";
import { nameKeys, keyStreet, cellOf, nameFeature, toE7 } from "../js/goblin/names.js";
import { toCell } from "../js/goblin/codec.js";
import { goblin } from "./goblin.helper.mjs";

const corpus = JSON.parse(readFileSync(new URL("fixtures/probe-corpus.json", import.meta.url)));
// (Odd ones: CJK, which the build segments with Intl.Segmenter; outside the BMP; combining
// marks; case that changes length; ligatures and full-width; spaces of other kinds.)
const odd = ["", " ", "東京タワー", "北京路", "서울역", "𠮷野家", "Café 🍕 Pizza", "e\u0301cole", "İstanbul Kebab", "Straße", "ΟΔΟΣ ΣΟΦΟΚΛΕΟΥΣ", "ﬁeld ﬂats", "Ｔｏｋｙｏ １２", "ᐃᓄᒃᑐᑦ", "مسجد", "a\u00a0b\u2003c", "O'Neil’s `Pub`", "St. Mary's", "  King   St  ", "--", "12-14", "12A", "1/2", "12 1/2", "N123", "123;125", "10317-10321", "5 - 7"];
const names = [...corpus.names, ...odd], streets = [...corpus.streets, ...odd], numbers = [...corpus.numbers, ...odd];

// Each call both ways: the browser's result, and goblin-rs's (as JSON, through `probe`).
function both(calls) {
  const out = goblin(["probe"], { input: calls.map(([f, ...a]) => JSON.stringify([f, ...a])).join("\n") + "\n", maxBuffer: 1 << 28 }).toString().trim().split("\n");
  assert.equal(out.length, calls.length);
  return out.map((l) => JSON.parse(l));
}
function same(name, calls, js) {
  const got = both(calls);
  const wrong = calls.map((c, i) => [c, js(...c.slice(1)), got[i]]).filter(([, a, b]) => JSON.stringify(a) !== JSON.stringify(b));
  assert.deepEqual(wrong.slice(0, 5).map(([c, a, b]) => ({ call: c, browser: a, rust: b })), [], `${name}: ${wrong.length} of ${calls.length} differ`);
}

test("probe: names as the browser keys and finds them", () => {
  same("norm", names.map((v) => ["norm", v]), (v) => norm(v).trim()); // (goblin-rs's, trimmed)
  same("nameKeys", names.map((v) => ["nameKeys", v]), nameKeys);
  same("keyStreet", streets.map((v) => ["keyStreet", norm(v).trim()]), keyStreet);
  same("houseNumbers", numbers.map((v) => ["houseNumbers", v]), houseNumbers);
  same("mallPhrase", names.map((v) => ["mallPhrase", v]), mallPhrase);
  // (Sorted as JS sorts: by UTF-16 code units.)
  same("sort", [["sort", names]], (v) => [...v].sort());
});

test("probe: cells and scores as the browser works them out", () => {
  let seed = 1;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const points = Array.from({ length: 2000 }, () => [Math.round((rnd() * 360 - 180) * 1e5) / 1e5, Math.round((rnd() * 170 - 85) * 1e5) / 1e5]);
  points.push([-180, -85], [179.99999, 85], [0, 0], [-80.5, 43.47]);
  same("cellOf", points.flatMap((p) => [8, 10, 12].map((z) => ["cellOf", p[0], p[1], z])), (x, y, z) => cellOf([x, y], z));
  const scores = corpus.kinds.flatMap((kind, i) => {
    const [x, y] = points[i];
    // (Its point as names.rs has a row's, its cell, #805; the browser's, read back as E7s.)
    const [cx, cy] = toCell([x, y]);
    return [0, 1].map((flags) => ["placeScore", flags, kind, i % 3 ? 0 : 8 * (6 + (i % 20)) + (i % 8), cx, cy]);
  });
  const [ex, ey] = toE7(true);
  // (The browser: a row as search gives it, names-8's eighths as log2.)
  same("placeScore", scores, (flags, kind, area, x, y) => placeScore(nameFeature({ name: "x", flags: String(flags), kind, area: String(area / 8), x: String(ex(x)), y: String(ey(y)) })));
});

test("probe: Math's log, log10 and cos, to the bit (goblin-rs's jsmath)", () => {
  let seed = 3;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const xs = Array.from({ length: 20000 }, () => 10 ** (rnd() * 30 - 5) * (1 + rnd()));
  xs.push(1, 10, 100, 2, 0.5, 1 + 2 ** -30, 1e-300, 1e300);
  same("log", xs.map((x) => ["log", x]), Math.log);
  same("log10", xs.map((x) => ["log10", x]), Math.log10);
  const angles = Array.from({ length: 20000 }, () => (rnd() * 2 - 1) * (3 * Math.PI) / 4); // (jsmath's cos: |x| < 3π/4)
  same("cos", angles.map((x) => ["cos", x]), Math.cos);
});

test("probe: a shape's label point (#582), to the bit", async () => {
  const { labelPoint } = await import("../js/shared/measure.js");
  let seed = 5;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  // (Random stars, rings with holes, Ls, lines, and several at once.)
  const ring = (cx, cy, r, n) => { const pts = Array.from({ length: n }, (_, i) => { const a = (i / n) * 2 * Math.PI, d = r * (0.3 + rnd()); return [cx + d * Math.cos(a), cy + d * Math.sin(a)]; }); return [...pts, pts[0]]; };
  const shapes = [
    { type: "Polygon", coordinates: [[[-80.6, 43.4], [-80.4, 43.4], [-80.4, 43.44], [-80.56, 43.44], [-80.56, 43.6], [-80.6, 43.6], [-80.6, 43.4]]] },
    { type: "Point", coordinates: [-80.123456789, 43.987654321] },
  ];
  for (let i = 0; i < 300; i++) {
    const cx = rnd() * 360 - 180, cy = rnd() * 160 - 80, r = 10 ** (rnd() * 3 - 4);
    shapes.push({ type: "Polygon", coordinates: [ring(cx, cy, r, 3 + Math.floor(rnd() * 40)), ring(cx, cy, r / 4, 5)] });
    shapes.push({ type: "MultiPolygon", coordinates: [[ring(cx, cy, r, 8)], [ring(cx + 3 * r, cy, r, 12)]] });
    shapes.push({ type: "LineString", coordinates: ring(cx, cy, r, 2 + Math.floor(rnd() * 9)).slice(0, -1) });
    shapes.push({ type: "MultiLineString", coordinates: [ring(cx, cy, r, 4), ring(cx, cy, r, 3)] });
    shapes.push({ type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [cx, cy] }, { type: "LineString", coordinates: ring(cx, cy, r, 5) }] });
  }
  same("labelPoint", shapes.map((g) => ["labelPoint", g]), labelPoint);
});

test("probe: heads and their columns, with counts (#523), as the browser makes them", async () => {
  const { headOf, headAndTallies } = await import("../js/goblin/themes.js");
  const { columnsAndCounts } = await import("../js/goblin/columns.js");
  const { sampleRecords } = await import("./columns.helper.mjs");
  const tiles = [sampleRecords(400), sampleRecords(60, 3), sampleRecords(5, 11)];
  // (Rust's tallies through tallies.bin's encoding, #585.)
  same("headOf", tiles.map((rs) => ["headOf", rs.map((r) => [r.t, r.tags])]), (rs) => { const { head, tallies } = headAndTallies(rs.map(([t, tags]) => ({ t, tags }))); return [head, tallies]; });
  const heads = tiles.map((rs) => [headOf(rs)]);
  heads.push([{ probes: heads[0][0].probes.map((p) => p.slice(0, 4)) }]); // (an older head's)
  heads.push(...tiles.map((rs) => { const { head, tallies } = headAndTallies(rs); return [head, tallies]; }));
  assert.ok(heads.some(([, t]) => t?.some((x) => x))); // (some tallied)
  same("columnsOf", heads.map((h) => ["columnsOf", ...h]), (h, t) => [...columnsAndCounts(h, t)].map(([k, [e, c]]) => [k, e, c]));
});
