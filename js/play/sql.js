// SPDX-License-Identifier: AGPL-3.0-only
// The SQL engine (js/sqlwasm/), for a page to ask: rows as objects. (sql.js, the SQL page's own,
// starts it the same way. Its page has to be cross-origin isolated: tools/build.mjs.)
import { FROM } from "../pages/provenance.js";
import { LIVE_GOBLIN, LIVE_NAMES } from "../shared/live.js";

const FILES = "https://files.furfle.com/site/goblin/";

/** { query(sql, values, budget) }, its rows and bytes read: values are :v0, :v1, … Ready: a promise. */
export function openSql() {
  const ctrl = new SharedArrayBuffer(16), data = new SharedArrayBuffer(4 << 20);
  const { port1, port2 } = new MessageChannel();
  const reader = new Worker(new URL("../sqlwasm/reads.js", import.meta.url), { type: "module", name: FROM });
  const db = new Worker(new URL("../sqlwasm/db.js", import.meta.url), { type: "module" });
  let bytes = 0, asked = 0, before = Promise.resolve(), answer = null;
  const ready = new Promise((ok, no) => {
    let n = 0;
    for (const w of [reader, db]) {
      w.addEventListener("message", ({ data: m }) => { if (m.ready && ++n === 2) ok(); });
      w.addEventListener("error", (e) => no(new Error(`the SQL engine didn't start: ${e.message || "an error"}`)));
    }
  });
  reader.addEventListener("message", ({ data: m }) => { if (m.request) bytes += m.request.bytes; });
  db.addEventListener("message", ({ data: m }) => { if (m.id === asked) answer?.(m); });
  reader.postMessage({ port: port1, ctrl, data, base: FILES + LIVE_NAMES, goblin: FILES + LIVE_GOBLIN }, [port1]);
  db.postMessage({ port: port2, ctrl, data, build: LIVE_GOBLIN }, [port2]);
  // (One at a time. wanted: whether it still is, once its turn comes.)
  const query = (sql, values, budget, wanted = () => true) => (before = before.catch(() => {}).then(async () => {
    await ready;
    if (!wanted()) throw new Error("stopped");
    const from = bytes;
    const m = await new Promise((ok) => { answer = ok; db.postMessage({ id: ++asked, sql, budget: budget(), bind: Object.fromEntries(values.map((v, i) => [`v${i}`, v])) }); });
    if (m.error) throw new Error(m.error);
    return { rows: rowsOf(m), bytes: bytes - from };
  }));
  return { ready, query, read: () => bytes };
}

/** An answer's rows, each an object by its columns: a shape or tags (JSON) as what it says. */
export const rowsOf = ({ columns, rows }) => rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, valueOf(r[i])])));
function valueOf(v) {
  if (typeof v !== "string" || v[0] !== "{") return v;
  try { return JSON.parse(v); } catch { return v; }
}
