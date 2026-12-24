// SPDX-License-Identifier: AGPL-3.0-only
// A tile's head (goblin-rs themed), parsed. Its huge shapes' coarse outlines are in files of
// the build's own (outlines.N.pack, #989), sorted by kind then place, so where each is wasn't
// known as the head was written: they're in its "outlines", in the order of big's "c"
// entries, six base64 digits each, filled in after. Here, put in those entries (their at).
// Pure functions, no DOM.

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUE = new Map([...DIGITS].map((c, i) => [c, i]));

/** A head's JSON -> the head, each outline's entry with its place in the outlines' files. */
export function headOf(json) {
  const head = JSON.parse(json), { outlines } = head;
  if (outlines === undefined) return head;
  delete head.outlines;
  let i = 0;
  for (const b of head.big) {
    if (b[2] !== "c") continue;
    b[3] = 0;
    for (const end = i + 6; i < end; i++) b[3] = b[3] * 64 + VALUE.get(outlines[i]);
  }
  return head;
}
