// SPDX-License-Identifier: AGPL-3.0-only
// Scanning a query's tiles on other cores (#999): a pool of workers (js/goblin/tilescanner.js),
// as openGoblin's `scan`. Each tile's bytes to the worker with the fewest waiting, with its
// filter as data (filters.js filterFor's spec); back, the records it keeps as numbers
// (codec.js scanTile), which cost nothing to send, and goblin makes them records (recordsOf).
// Records sent back as objects cost what making them does: Waterloo's highways, 192,000
// kept, 0.28 s decoded here, 0.45-0.64 s sent back. As numbers, decoded on three workers:
// 0.1 s, nearly none of it here.

/** A pool of `size` workers: scan(bytes, spec) -> Promise<scanTile's>. Null where there
 *  are no workers (Node): goblin scans its tiles itself. */
export function scanPool(size = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 2) - 1))) {
  if (typeof globalThis.Worker !== "function") return null;
  const workers = Array.from({ length: size }, () => ({ w: new Worker(new URL("tilescanner.js", import.meta.url), { type: "module" }), busy: 0 }));
  const waiting = new Map();
  let lastId = 0;
  for (const x of workers) {
    x.w.onmessage = ({ data: m }) => {
      const p = waiting.get(m.id);
      waiting.delete(m.id);
      x.busy--;
      if (m.error) p.fail(new Error(m.error)); else p.done(m.scan);
    };
    x.w.onerror = (e) => { for (const [id, p] of waiting) if (p.x === x) { waiting.delete(id); p.fail(new Error(`goblin: a scanning worker: ${e.message || "failed"}`)); } };
  }
  return function scan(bytes, spec) {
    const x = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
    x.busy++;
    const id = ++lastId;
    // (A copy, the worker's own: goblin keeps the bytes, its records' shapes are read from.)
    const copy = bytes.slice();
    return new Promise((done, fail) => { waiting.set(id, { done, fail, x }); x.w.postMessage({ id, bytes: copy, spec }, [copy.buffer]); });
  };
}
