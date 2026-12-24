import test from "node:test";
import assert from "node:assert/strict";
import { snapLine, tileClass } from "../js/map/core/snap.js";

// Way 886043876, a sidewalk in Kitchener: as the sidecar has it (its two ends), and as
// OpenStreetMap does (the basemap's line).
const SIDECAR = [[-80.48862, 43.44166], [-80.48746, 43.44294]];
const OSM = [[-80.4886151, 43.4416476], [-80.4885839, 43.4416721], [-80.4874664, 43.4429124], [-80.4874616, 43.4429356]];
const k = Math.cos((43.442 * Math.PI) / 180) * 111320;
const metres = (p, line) => Math.min(...line.slice(1).map((b, i) => {
  const a = line[i], P = [p[0] * k, p[1] * 111320], A = [a[0] * k, a[1] * 111320], B = [b[0] * k, b[1] * 111320];
  const dx = B[0] - A[0], dy = B[1] - A[1], t = Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy);
}));

test("snapLine moves a simplified line onto the basemap's", () => {
  const before = Math.max(...SIDECAR.map((p) => metres(p, OSM)));
  const got = snapLine(SIDECAR, [OSM]);
  assert.ok(got.length > 10);
  const after = Math.max(...got.map((p) => metres(p, OSM)));
  assert.ok(after < 0.01, `${after} m off`);
  assert.ok(before > after);
});

test("snapLine: nothing alongside, all the way, is no snap", () => {
  // The basemap's line goes only half way.
  assert.equal(snapLine(SIDECAR, [OSM.slice(0, 2), [OSM[1], [(OSM[1][0] + OSM[2][0]) / 2, (OSM[1][1] + OSM[2][1]) / 2]]]), null);
  // One 40 m away.
  assert.equal(snapLine(SIDECAR, [OSM.map(([x, y]) => [x + 0.0005, y])]), null);
  assert.equal(snapLine(SIDECAR, []), null);
});

test("snapLine: of two alongside, the nearer", () => {
  const far = OSM.map(([x, y]) => [x + 0.00006, y]); // ~5 m east
  const got = snapLine(SIDECAR, [far, OSM]);
  assert.ok(Math.max(...got.map((p) => metres(p, OSM))) < 0.01);
});

test("snapLine: points off the tiles read stay put", () => {
  const got = snapLine(SIDECAR, [OSM], { inside: ([lon]) => lon < -80.488 });
  assert.deepEqual(got[got.length - 1].map((v) => +v.toFixed(5)), SIDECAR[1]);
});

test("tileClass", () => {
  assert.equal(tileClass({ highway: "footway" }), "path");
  assert.equal(tileClass({ highway: "residential" }), "minor");
  assert.equal(tileClass({ highway: "secondary_link" }), "secondary");
  assert.equal(tileClass({ waterway: "stream" }), undefined);
});
