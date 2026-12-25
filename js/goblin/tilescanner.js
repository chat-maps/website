// SPDX-License-Identifier: AGPL-3.0-only
// A worker of js/goblin/tilescan.js's pool: a tile's bytes and a filter (its spec), and back
// the records it keeps, as numbers (codec.js scanTile), their arrays handed over, not copied.
import { scanTile } from "./codec.js";
import { filterFor } from "../shared/filters.js";

const TYPES = { n: "node", w: "way", r: "relation" };
const keeps = new Map(); // spec as JSON -> keep
function keepOf(spec) {
  const key = JSON.stringify(spec);
  let k = keeps.get(key);
  if (!k) {
    const filter = filterFor(spec);
    // (As js/goblin/index.js keepOf's: the filter asked of a record's type's name.)
    k = Object.assign((tags, t, id) => filter(tags, TYPES[t], id), { keys: filter.keys || null });
    keeps.set(key, k);
    if (keeps.size > 32) keeps.delete(keeps.keys().next().value);
  }
  return k;
}

onmessage = ({ data: { id, bytes, spec } }) => {
  try {
    const scan = scanTile(bytes, keepOf(spec));
    const { head } = scan;
    postMessage({ id, scan }, [scan.recs.buffer, scan.nums.buffer, head.at.buffer, head.kv.buffer, head.setAt.buffer, head.numbers.buffer]);
  } catch (e) {
    postMessage({ id, error: String(e?.message || e) });
  }
};
