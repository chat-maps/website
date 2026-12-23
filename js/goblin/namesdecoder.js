// SPDX-License-Identifier: AGPL-3.0-only
// A worker that decodes the name index's blocks (js/goblin/names.js searchColumns, with
// js/goblin/namesdecode.js's pool): a job's block, unzstd'd with its dictionary, as
// rows, then columns, sent back (their buffers moved, not copied).
import { zstdDecoder } from "./zstd.js";
import { blockRows, toColumns } from "./names.js";

const ZSTD_WASM = new URL("zstddec.wasm", import.meta.url);
const zstd = fetch(ZSTD_WASM).then((r) => {
  if (!r.ok) throw new Error(`names: ${ZSTD_WASM}: HTTP ${r.status}`);
  return r.arrayBuffer();
}).then(zstdDecoder);
// Dictionaries (by key) and the index's kinds, as the pool sent them, once each.
const dicts = new Map();
let kinds = [];

onmessage = async ({ data: j }) => {
  try {
    const z = await zstd;
    if (j.kinds) kinds = j.kinds;
    if (j.dict?.bytes) dicts.set(j.dict.key, z.dictionary(j.dict.bytes));
    const text = new TextDecoder().decode(z.decode(j.bytes, j.dict ? dicts.get(j.dict.key) : 0));
    let rows = blockRows(text, j.fields, j.table, j.pre, j.want, kinds, !!j.cells);
    if (j.edge) rows = rows.filter((r) => r.key.startsWith(j.whole));
    const cols = toColumns(rows, j.want);
    const moved = Object.values(cols).flatMap((c) => (c instanceof Int32Array ? [c.buffer] : [c.bytes.buffer, c.starts.buffer]));
    postMessage({ id: j.id, n: rows.length, cols }, moved);
  } catch (e) {
    postMessage({ id: j.id, error: String(e?.message || e) });
  }
};
