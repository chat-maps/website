// goblin-rs's copies of the browser's functions, held to the browser's own (#491): what
// the name index is built with is what the browser searches it with. On real names
// (test/fixtures/probe-corpus.json: a sample of Canada's OpenStreetMap tags) and odd ones.
// Needs goblin-rs built: GOBLIN_RS, its path (CI's goblin-rs.yml); skipped without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { norm } from "../js/core/filters.js";
import { houseNumbers, placeScore } from "../js/core/pins.js";
import { mallPhrase } from "../js/plugins/within/index.js";
import { nameKeys, keyStreet, cellOf, endsAfter, nameFeature } from "../js/goblin/names.js";

const rs = process.env.GOBLIN_RS;
const corpus = JSON.parse(readFileSync(new URL("fixtures/probe-corpus.json", import.meta.url)));
// (Odd ones: CJK, which the build segments with Intl.Segmenter; outside the BMP; combining
// marks; case that changes length; ligatures and full-width; spaces of other kinds.)
const odd = ["", " ", "東京タワー", "北京路", "서울역", "𠮷野家", "Café 🍕 Pizza", "e\u0301cole", "İstanbul Kebab", "Straße", "ΟΔΟΣ ΣΟΦΟΚΛΕΟΥΣ", "ﬁeld ﬂats", "Ｔｏｋｙｏ １２", "ᐃᓄᒃᑐᑦ", "مسجد", "a\u00a0b\u2003c", "O'Neil’s `Pub`", "St. Mary's", "  King   St  ", "--", "12-14", "12A", "1/2", "12 1/2", "N123", "123;125", "10317-10321", "5 - 7"];
const names = [...corpus.names, ...odd], streets = [...corpus.streets, ...odd], numbers = [...corpus.numbers, ...odd];

// Each call both ways: the browser's result, and goblin-rs's (as JSON, through `probe`).
function both(calls) {
  const out = execFileSync(rs, ["probe"], { input: calls.map(([f, ...a]) => JSON.stringify([f, ...a])).join("\n") + "\n", maxBuffer: 1 << 28 }).toString().trim().split("\n");
  assert.equal(out.length, calls.length);
  return out.map((l) => JSON.parse(l));
}
function same(name, calls, js) {
  const got = both(calls);
  const wrong = calls.map((c, i) => [c, js(...c.slice(1)), got[i]]).filter(([, a, b]) => JSON.stringify(a) !== JSON.stringify(b));
  assert.deepEqual(wrong.slice(0, 5).map(([c, a, b]) => ({ call: c, browser: a, rust: b })), [], `${name}: ${wrong.length} of ${calls.length} differ`);
}

test("probe: names as the browser keys and finds them", { skip: !rs && "GOBLIN_RS unset" }, () => {
  same("norm", names.map((v) => ["norm", v]), (v) => norm(v).trim()); // (goblin-rs's, trimmed)
  same("nameKeys", names.map((v) => ["nameKeys", v]), nameKeys);
  same("keyStreet", streets.map((v) => ["keyStreet", norm(v).trim()]), keyStreet);
  same("houseNumbers", numbers.map((v) => ["houseNumbers", v]), houseNumbers);
  same("mallPhrase", names.map((v) => ["mallPhrase", v]), mallPhrase);
  // (Sorted as JS sorts: by UTF-16 code units.)
  same("sort", [["sort", names]], (v) => [...v].sort());
});

test("probe: cells, scores and block ends as the browser works them out", { skip: !rs && "GOBLIN_RS unset" }, () => {
  let seed = 1;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const points = Array.from({ length: 2000 }, () => [Math.round((rnd() * 360 - 180) * 1e5) / 1e5, Math.round((rnd() * 170 - 85) * 1e5) / 1e5]);
  points.push([-180, -85], [179.99999, 85], [0, 0], [-80.5, 43.47]);
  same("cellOf", points.flatMap((p) => [8, 10, 12].map((z) => ["cellOf", p[0], p[1], z])), (x, y, z) => cellOf([x, y], z));
  const scores = corpus.kinds.flatMap((kind, i) => {
    const [x, y] = points[i];
    return [0, 1].map((flags) => ["placeScore", flags, kind, i % 3 ? 0 : 6 + (i % 20), Math.round(x * 1e5), Math.round(y * 1e5)]);
  });
  same("placeScore", scores, (flags, kind, area, x, y) => placeScore(nameFeature({ name: "x", flags: String(flags), kind, area: String(area), x: String(x), y: String(y) })));
  same("endsAfter", names.flatMap((v) => [["endsAfter", v, 2], ["endsAfter", v, 2000]]), endsAfter);
});

test("probe: Math's log, log10 and cos, to the bit (goblin-rs's jsmath)", { skip: !rs && "GOBLIN_RS unset" }, () => {
  let seed = 3;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const xs = Array.from({ length: 20000 }, () => 10 ** (rnd() * 30 - 5) * (1 + rnd()));
  xs.push(1, 10, 100, 2, 0.5, 1 + 2 ** -30, 1e-300, 1e300);
  same("log", xs.map((x) => ["log", x]), Math.log);
  same("log10", xs.map((x) => ["log10", x]), Math.log10);
  const angles = Array.from({ length: 20000 }, () => (rnd() * 2 - 1) * (3 * Math.PI) / 4); // (jsmath's cos: |x| < 3π/4)
  same("cos", angles.map((x) => ["cos", x]), Math.cos);
});
