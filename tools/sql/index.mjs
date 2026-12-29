// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's queries from code (#726): the same engine (tools/sql-rs as WASM: js/sqlwasm), in worker threads, on
// the live planet or on a region's cut on disk (tools/furfle).
//
//   import { openSql } from "./tools/sql/index.mjs";
//   const sql = await openSql();                       // the live build
//   const sql = await openSql({ cut: "cuts/kw" });     // a cut: nothing read from the network
//   const { columns, rows } = await sql.query("select … where name = :name", { params: { name: "…" }, budget: 5 });
//   await sql.close();
import { Worker, MessageChannel } from "node:worker_threads";
import { dirname, join, resolve } from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { LIVE_GOBLIN, LIVE_NAMES } from "../../js/shared/live.js";
import { CACHE_FILE, isRecent } from "./cache.mjs";
import { paramsOf, strayParamsOf } from "../../js/sqlpage/params.js";

const SITE = "https://files.furfle.com/site"; // (the bucket: its builds in goblin/)
const LIVE = "https://www.furfle.com/js/shared/live.js";
const BUDGET = 5; // (MB, as the page's)
const CACHE = 1024; // (MB)

// The builds the site reads now ([goblin, names]), by its own js/shared/live.js, its names
// taken as text (#1049): this checkout's may be older. Its answer's kept in `file` (null: it
// isn't) and used for an hour; past that, only if the site can't say.
// { live, sure: not that old one }; live null: neither can say.
async function liveNow(url, file) {
  const last = file && await readFile(file, "utf8").then(JSON.parse).then((x) => (x.url === url && Array.isArray(x.live) && x.live.length === 2 && x.live.every((n) => /^[a-z0-9-]+$/.test(n)) ? x : null)).catch(() => null);
  if (isRecent(last?.at)) return { live: last.live, sure: true };
  const live = await liveSaid(url);
  if (!live) return { live: last?.live ?? null, sure: false };
  if (file) {
    // (Whole or not at all: another run may be reading it.)
    const part = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 }).then(() => writeFile(part, JSON.stringify({ url, at: Math.floor(Date.now() / 1000), live }))).then(() => rename(part, file)).catch(() => {});
  }
  return { live, sure: true };
}
async function liveSaid(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) }), text = res.ok ? await res.text() : "";
    const named = (k) => new RegExp(`^export const ${k} = "([a-z0-9-]+)";`, "m").exec(text)?.[1];
    const both = [named("LIVE_GOBLIN"), named("LIVE_NAMES")];
    return both.every(Boolean) ? both : null;
  } catch { return null; }
}

export { toCSV, toGeoJSON } from "../../js/sqlpage/export.js";

/** The engine, open: { source, box, build, query, close }. goblin and names: a build's name
 *  or URL (else the live ones, as the site says); cut: a cut's folder, in their place (one
 *  with no name index, --no-names: only names, addresses and crossings can't be asked for).
 *  source: the data's; box: a cut's [w, s, e, n], else null; build: the build read.
 *  cache: the most MB of the live data to keep on disk between runs (0: none), in
 *  cacheFile (tools/sql/cache.mjs). (site, live: where the builds and the live ones' names
 *  are; engine: another checkout's js/sqlwasm/. For tests.) */
export async function openSql({ cut = null, goblin = null, names = null, cache = CACHE, cacheFile = CACHE_FILE, site = SITE, live = LIVE, engine = new URL("../../js/sqlwasm/", import.meta.url) } = {}) {
  const { live: now, sure } = !cut && (!goblin || !names) ? await liveNow(live, cache > 0 ? join(dirname(cacheFile), "live.json") : null) : {};
  const follows = !cut && !goblin;
  goblin ||= now?.[0] || LIVE_GOBLIN;
  names ||= now?.[1] || LIVE_NAMES;
  const urlOf = (b) => (/^https?:/.test(b) ? b.replace(/\/+$/, "") : `${site}/goblin/${b}`);
  // (A build's format this checkout's too old for.)
  const plainer = (message) => (follows && /newer data than furfle-sql|unknown format/.test(message) ? `the live data (${goblin}, ${names}) is in a newer format than this checkout reads: update it (${message})` : message);
  const dir = cut && resolve(cut);
  const box = dir ? JSON.parse(await readFile(`${dir}/region.json`, "utf8").catch(() => { throw new Error(`not a region's cut (no region.json): ${cut}`); })).bbox : null;
  const ctrl = new SharedArrayBuffer(16), data = new SharedArrayBuffer(4 << 20);
  const { port1, port2 } = new MessageChannel();
  const start = (file) => new Worker(new URL("worker.mjs", import.meta.url), { workerData: { module: new URL(file, engine).href, cut: dir, cache: dir || !(cache > 0) ? null : { file: cacheFile, site, limit: cache * 1048576, live: sure ? [...now, goblin, names] : null } } });
  const reader = start("reads.js"), db = start("db.js");
  // (The engine compiled first, or failed: Node can crash if its worker's ended meanwhile.)
  const compiled = new Promise((yes) => { db.once("message", yes); db.once("exit", yes); });
  const close = async () => { await compiled; await Promise.all([reader.terminate(), db.terminate()]); };
  let fail;
  const failed = new Promise((_, no) => { fail = no; });
  failed.catch(() => {});
  for (const w of [reader, db]) { w.on("error", fail); w.on("exit", () => fail(new Error("closed"))); }
  let read = { bytes: 0, requests: 0, kept: 0 };
  reader.on("message", (m) => { if (m.request?.kept) read.kept += m.request.bytes; else if (m.request) { read.bytes += m.request.bytes; read.requests++; } });
  const ready = (w) => new Promise((yes, no) => { const on = (m) => { if (m.ready) { w.off("message", on); yes(m); } else if (m.error) no(new Error(m.error)); }; w.on("message", on); });
  const started = Promise.all([ready(reader), ready(db)]);
  reader.postMessage({ port: port1, ctrl, data, base: !dir ? urlOf(names) : existsSync(join(dir, "names/index.json")) ? "http://localhost/cut/names" : null, goblin: dir ? "http://localhost/cut" : urlOf(goblin), lazy: true }, [port1]);
  db.postMessage({ port: port2, ctrl, data, build: dir ? null : urlOf(goblin).split("/").pop() }, [port2]);
  let source;
  try {
    [{ source }] = await Promise.race([started, failed]);
    // (No name index to say: the map's data does.)
    if (dir) source ??= JSON.parse(await readFile(`${dir}/index.json`, "utf8")).source ?? null;
  } catch (e) { await close(); e.message = plainer(e.message); throw e; }

  let id = 0, last = Promise.resolve();
  // (An answer to what db.js is asked, one at a time.)
  const tell = async (what) => {
    read = { bytes: 0, requests: 0, kept: 0 };
    const mine = ++id;
    const answer = new Promise((yes) => { const on = (m) => { if (m.id === mine) { db.off("message", on); yes(m); } }; db.on("message", on); });
    db.postMessage({ id: mine, ...what });
    const m = await Promise.race([answer, failed]);
    if (m.error) throw Object.assign(new Error(plainer(m.error)), { overBudget: /^over budget/.test(m.error) });
    return { columns: m.columns, rows: m.rows, ms: m.ms, ...read, ...(m.notes?.length && { notes: m.notes }), ...(m.coarse && { coarse: m.coarse, metres: m.metres }) };
  };
  const run = async (sql, { params = {}, budget = dir ? Infinity : BUDGET, outlines = false } = {}) => {
    const stray = strayParamsOf(sql);
    if (stray.length) throw new Error(`parameters are written :name, not ${stray[0]}`);
    const names = paramsOf(sql), missing = names.filter((n) => params[n.slice(1)] === undefined);
    if (missing.length) throw new Error(`no value for ${missing.join(", ")}`);
    return tell({ sql, budget: budget * 1048576, outlines, ...(names.length && { bind: Object.fromEntries(names.map((n) => [n, params[n.slice(1)]])) }) });
  };
  return {
    source, box, build: dir ? null : goblin, close,
    /** A query's rows: { columns, rows (arrays), ms, bytes, requests, kept }. budget: MB
     *  it may read from the network (5; a cut's, no limit); kept: bytes read from the cache, free. One at a time: others wait their turn.
     *  (notes: what may surprise in it, a line each, if anything. outlines: huge shapes as their outlines, as the page asks; coarse says which.) */
    query(sql, opts) { const r = last.then(() => run(sql, opts)); last = r.catch(() => {}); return r; },
    // (The whole shapes of the last answer's outlines, by id.)
    wholes(ids) { const r = last.then(() => tell({ wholes: ids })); last = r.catch(() => {}); return r; },
  };
}
