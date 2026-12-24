// SPDX-License-Identifier: AGPL-3.0-only
// Long work on the page, broken up so the page can draw and answer in between (#959).

/** A turn for the page's own work. (By a message, not setTimeout: a background tab's timers run once a second.) */
export const pause = () => new Promise((r) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); r(); };
  port2.postMessage(0);
});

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
