import { test } from "node:test";
import assert from "node:assert/strict";

// A stand-in for js/core/gobworker.js: the first query finds the archive replaced
// by a newer nightly build; after an open with fresh: true, queries work.
const seen = [];
globalThis.Worker = class {
  constructor() { this.build = 1; }
  postMessage(m) {
    seen.push(m.op === "open" ? `open${m.fresh ? " fresh" : ""}` : m.op);
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    if (m.op === "open") { if (m.fresh) this.build = 2; return reply({ result: { guid: `build${this.build}` } }); }
    if (m.op === "tileCount") return reply({ result: 4 });
    if (m.op === "query") {
      if (this.build === 1) return reply({ error: { name: "GobChangedError", message: "replaced", changed: true } });
      return reply({ result: { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }] } });
    }
  }
};

test("a newer nightly build going live mid-session: queries other than layers (an outline here) reopen the archive and try again", async () => {
  const { fetchOutline } = await import("../js/core/data.js");
  const g = await fetchOutline({ osm: "r104981", bbox: [6.77, 46.2, 6.87, 46.29] });
  assert.equal(g?.type, "Polygon");
  assert.deepEqual(seen, ["open", "tileCount", "query", "open fresh", "query"]);
});
