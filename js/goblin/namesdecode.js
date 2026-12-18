// SPDX-License-Identifier: AGPL-3.0-only
// Decoding the name index's blocks on other cores: a pool of workers
// (js/goblin/namesdecoder.js), as js/goblin/names.js openNames' `decode`. Each job to the
// worker with the fewest waiting; a dictionary, and the index's kinds, sent to a worker
// the first time it needs them. (The thread that reads the index then only reads: its
// downloads aren't held up by decoding, and the decoding is spread over the cores.)

/** A pool of `size` workers: decode(job) -> Promise<{ n, cols }>. */
export function decodePool(size = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 2) - 1))) {
  const workers = Array.from({ length: size }, () => ({ w: new Worker(new URL("namesdecoder.js", import.meta.url), { type: "module" }), busy: 0, dicts: new Set(), kinds: null }));
  const waiting = new Map();
  let lastId = 0;
  for (const x of workers) {
    x.w.onmessage = ({ data: m }) => {
      const p = waiting.get(m.id);
      waiting.delete(m.id);
      x.busy--;
      if (m.error) p.fail(new Error(m.error)); else p.done({ n: m.n, cols: m.cols });
    };
    x.w.onerror = (e) => { for (const [id, p] of waiting) if (p.x === x) { waiting.delete(id); p.fail(new Error(`names: a decoding worker: ${e.message || "failed"}`)); } };
  }
  return function decode({ dict, kinds, ...job }) {
    const x = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
    x.busy++;
    const id = ++lastId;
    const msg = { ...job, id };
    if (dict) msg.dict = x.dicts.has(dict.key) ? { key: dict.key } : (x.dicts.add(dict.key), dict);
    if (kinds?.length && x.kinds !== kinds) { msg.kinds = kinds; x.kinds = kinds; }
    return new Promise((done, fail) => { waiting.set(id, { done, fail, x }); x.w.postMessage(msg); });
  };
}
