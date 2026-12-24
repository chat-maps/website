// SPDX-License-Identifier: AGPL-3.0-only
// Long work on the page, broken up so the page can draw and answer in between (#959).

/** A turn for the page's own work. (By a message, not setTimeout: a background tab's timers run once a second.) */
export const pause = () => new Promise((r) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); r(); };
  port2.postMessage(0);
});

// A query's features, sent from a worker in parts (#972): received all at once, Ontario's
// 46,000 parks held the page up for a third of a second.
const PART = 4000;
/** Posts a worker's result, a FeatureCollection's features in parts first: { id, part }…, then { id, result }. */
export function postInParts(post, id, result, buffers = []) {
  const all = result?.features;
  if (!(all?.length > PART)) return post({ id, result }, buffers);
  for (let i = 0; i < all.length; i += PART) post({ id, part: all.slice(i, i + PART) }, []);
  post({ id, result: { ...result, features: [] } }, buffers);
}
/** What came, whole again: `parts`, those sent before `result`. */
export const joinParts = (parts, result) => (parts ? { ...result, features: parts.flat() } : result);

const SLICE = 40; // (ms)
/** Runs steps (a generator) to its end, SLICE ms at a time, a pause between: its value. */
export async function inSlices(steps, signal) {
  for (;;) {
    const until = performance.now() + SLICE;
    do { const { done, value } = steps.next(); if (done) return value; } while (performance.now() < until);
    await pause();
    signal?.throwIfAborted();
  }
}
