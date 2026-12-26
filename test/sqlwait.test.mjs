// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's engine (js/sqlwasm/db.js) waits for the bytes it asked for: woken early, by the
// answer before's notify come late, it doesn't take that answer's bytes for these.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Worker, MessageChannel } from "node:worker_threads";

test("an answer is waited for, whatever else wakes the engine", async () => {
  const ctrl = new Int32Array(new SharedArrayBuffer(16)), data = new Uint8Array(new SharedArrayBuffer(1 << 20)), { port1, port2 } = new MessageChannel();
  const db = new Worker(new URL("../tools/sql/worker.mjs", import.meta.url), { workerData: { module: new URL("../js/sqlwasm/db.js", import.meta.url).href, cut: null, cache: null }, execArgv: [] });
  try {
    const heard = () => new Promise((yes, no) => { db.once("message", yes); db.once("error", no); });
    const answer = (bytes, failed) => { data.set(bytes); [[1, bytes.length], [2, 0], [3, failed ? 1 : 0], [0, 1]].forEach(([i, v]) => Atomics.store(ctrl, i, v)); Atomics.notify(ctrl, 0); };
    let asked = 0;
    port1.on("message", (q) => {
      if (q.begin) return answer(new Uint8Array(0));
      asked++;
      // (Woken with nothing to read, then the answer.)
      const late = setInterval(() => Atomics.notify(ctrl, 0), 5);
      setTimeout(() => { clearInterval(late); answer(new TextEncoder().encode("this one's answer"), true); }, 100);
    });
    const ready = heard();
    db.postMessage({ port: port2, ctrl: ctrl.buffer, data: data.buffer }, [port2]);
    assert.deepEqual(await ready, { ready: true });
    const said = heard();
    db.postMessage({ id: 1, sql: "select osm from pois where osm = 'w1'" });
    assert.match((await said).error, /this one's answer/);
    assert.equal(asked, 1);
  } finally { await db.terminate(); port1.close(); }
});
