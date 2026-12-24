import { test } from "node:test";
import assert from "node:assert/strict";
import MAIN from "../js/map/core/mainboxes.js";

// The app as on the site (goblin data), with a stand-in for its worker
// (js/goblin/worker.js) that notes what it's asked to read ahead.
globalThis.location = { search: "" };
const prefetched = [];
globalThis.Worker = class {
  postMessage(m) {
    if (m.op === "prefetch") return prefetched.push(m.bbox);
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    if (m.op === "open") return reply({ result: { info: {}, extent: [-180, -85, 180, 85] } });
    if (m.op === "tileCount") return reply({ result: 1e9 }); // too many: no outline from the tiles
    reply({ error: { name: "Error", message: `not here: ${m.op}` } });
  }
};
const offline = async () => { throw new Error("offline"); };

test("loading Tokyo's outline reads ahead its main land, not the ocean down to Ogasawara (#263)", async () => {
  const { fetchOutline } = await import("../js/map/core/data.js");
  await fetchOutline({ osm: "r1543125", bbox: [135.85369, 20.21458, 154.20554, 35.89842] }, { fetch: offline });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(prefetched, [MAIN.r1543125]);
});
