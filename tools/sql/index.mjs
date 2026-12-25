// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's queries from code (#726): the same engine (js/sql), in worker threads, on
// the live planet or on a region's cut on disk (tools/goblin/region.mjs).
//
//   import { openSql } from "./tools/sql/index.mjs";
//   const sql = await openSql();                       // the live build
//   const sql = await openSql({ cut: "cuts/kw" });     // a cut: nothing read from the network
//   const { columns, rows } = await sql.query("select … where name = :name", { params: { name: "…" }, budget: 5 });
//   await sql.close();
import { Worker, MessageChannel } from "node:worker_threads";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { LIVE_GOBLIN, LIVE_NAMES } from "../../js/shared/live.js";
import { paramsOf, strayParamsOf } from "../../js/sql/params.js";

const BUILDS = "https://files.furfle.com/site/goblin";
const BUDGET = 5; // (MB, as the page's)
const urlOf = (b) => (/^https?:/.test(b) ? b.replace(/\/+$/, "") : `${BUILDS}/${b}`);

export { toCSV, toGeoJSON } from "../../js/sql/export.js";

/** The engine, open: { source, box, query, close }. goblin and names: a build's name or URL
 *  (else the live ones); cut: a cut's folder, in their place. source: the data's; box: a
 *  cut's [w, s, e, n], else null. */
export async function openSql({ cut = null, goblin = LIVE_GOBLIN, names = LIVE_NAMES } = {}) {
  const dir = cut && resolve(cut);
  const box = dir ? JSON.parse(await readFile(`${dir}/region.json`, "utf8").catch(() => { throw new Error(`not a region's cut (no region.json): ${cut}`); })).bbox : null;
  const ctrl = new SharedArrayBuffer(16), data = new SharedArrayBuffer(4 << 20);
  const { port1, port2 } = new MessageChannel();
  const start = (file) => new Worker(new URL("worker.mjs", import.meta.url), { workerData: { module: new URL(`../../js/sql/${file}`, import.meta.url).href, cut: dir } });
  const reader = start("reader.js"), db = start("db.js");
  const close = () => Promise.all([reader.terminate(), db.terminate()]).then(() => {});
  let fail;
  const failed = new Promise((_, no) => { fail = no; });
  failed.catch(() => {});
  for (const w of [reader, db]) { w.on("error", fail); w.on("exit", () => fail(new Error("closed"))); }
  let read = { bytes: 0, requests: 0 };
  reader.on("message", (m) => { if (m.request) { read.bytes += m.request.bytes; read.requests++; } });
  const ready = (w) => new Promise((yes, no) => { const on = (m) => { if (m.ready) { w.off("message", on); yes(m); } else if (m.error) no(new Error(m.error)); }; w.on("message", on); });
  const started = Promise.all([ready(reader), ready(db)]);
  reader.postMessage({ port: port1, ctrl, data, base: dir ? "http://localhost/cut/names" : urlOf(names), goblin: dir ? "http://localhost/cut" : urlOf(goblin) }, [port1]);
  db.postMessage({ port: port2, ctrl, data }, [port2]);
  let source;
  try { [{ source }] = await Promise.race([started, failed]); } catch (e) { await close(); throw e; }

  let id = 0, last = Promise.resolve();
  const run = async (sql, { params = {}, budget = dir ? Infinity : BUDGET } = {}) => {
    const stray = strayParamsOf(sql);
    if (stray.length) throw new Error(`parameters are written :name, not ${stray[0]}`);
    const names = paramsOf(sql), missing = names.filter((n) => params[n.slice(1)] === undefined);
    if (missing.length) throw new Error(`no value for ${missing.join(", ")}`);
    read = { bytes: 0, requests: 0 };
    const mine = ++id;
    const answer = new Promise((yes) => { const on = (m) => { if (m.id === mine) { db.off("message", on); yes(m); } }; db.on("message", on); });
    db.postMessage({ id: mine, sql, budget: budget * 1048576, ...(names.length && { bind: Object.fromEntries(names.map((n) => [n, params[n.slice(1)]])) }) });
    const m = await Promise.race([answer, failed]);
    if (m.error) throw Object.assign(new Error(m.error), { overBudget: /^over budget/.test(m.error) });
    return { columns: m.columns, rows: m.rows, ms: m.ms, ...read };
  };
  return {
    source, box, close,
    /** A query's rows: { columns, rows (arrays), ms, bytes, requests }. budget: MB it may
     *  read (5; a cut's, no limit). One at a time: others wait their turn. */
    query(sql, opts) { const r = last.then(() => run(sql, opts)); last = r.catch(() => {}); return r; },
  };
}
