// SPDX-License-Identifier: AGPL-3.0-only
// A big layer received and kept to its area a bit at a time (#972): the worker's features
// sent in parts (js/shared/pause.js), the area's filter in slices, both the same as whole.
import { test } from "node:test";
import assert from "node:assert/strict";
import { postInParts, joinParts, inSlices } from "../js/shared/pause.js";
import { clipToArea, clipSteps } from "../js/shared/area.js";

const line = (i) => ({ type: "Feature", properties: { "@id": i }, geometry: { type: "LineString", coordinates: [[(i % 100) / 50 - 1, 0.1], [(i % 100) / 50 - 0.5, 0.2]] } });
const fc = (n) => ({ type: "FeatureCollection", features: Array.from({ length: n }, (_, i) => line(i)), stats: { tiles: 3 } });

// As the page takes them (js/map/core/data.js goblinWorker).
const receive = (sent) => { let parts; for (const m of sent) { if (m.part) (parts ||= []).push(m.part); else return joinParts(parts, m.result); } };

test("a worker's features in parts, whole again in order; few, or none, in one message", () => {
  for (const [n, messages] of [[0, 1], [4000, 1], [4001, 3], [9000, 4]]) {
    const sent = [], all = fc(n);
    postInParts((m) => sent.push(structuredClone(m)), 7, all);
    assert.equal(sent.length, messages, `${n} features`);
    assert.ok(sent.every((m) => m.id === 7 && (m.part || m.result.features).length <= 4000));
    assert.deepEqual(receive(sent), all);
  }
  const sent = [];
  postInParts((m, b) => sent.push([m, b]), 1, { brief: { n: 2 } }, ["buffer"]); // (no features: as it is)
  assert.deepEqual(sent, [[{ id: 1, result: { brief: { n: 2 } } }, ["buffer"]]]);
});

test("clipSteps in slices keeps what clipToArea does, pausing on the way", async () => {
  const area = [{ type: "Polygon", coordinates: [[[-0.5, -1], [0.5, -1], [0.5, 1], [-0.5, 1], [-0.5, -1]]] }];
  const all = fc(5000), whole = clipToArea(all, area);
  assert.ok(whole.features.some((f) => f.properties._outside) && whole.features.length !== all.features.length);
  assert.deepEqual(await inSlices(clipSteps(all, area)), whole);
  let pauses = 0;
  for (const steps = clipSteps(all, area); !steps.next().done;) pauses++;
  assert.equal(pauses, 50);
});
