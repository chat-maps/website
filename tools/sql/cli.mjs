#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's queries from a terminal (#726): tools/sql/index.mjs, its answer printed.
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { openSql, toCSV, toGeoJSON } from "./index.mjs";
import { valueOf } from "../../js/sql/params.js";

const USAGE = `usage: node tools/sql/cli.mjs [options] "select …"     (or - : the query from stdin)
  --cut DIR             a region's cut on disk, not the live planet
  --format csv|json|geojson   (csv; json: an object a line)
  --param name=value    a value for :name (again for each)
  --budget MB           the most to read from the network (5; with --cut, no limit)
  --cache MB            the most to keep on disk between runs (1024; 0: nothing kept)`;
const FORMATS = {
  csv: ({ columns, rows }) => toCSV(columns, rows),
  json: ({ columns, rows }) => rows.map((r) => `${JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, r[i]])), (_, v) => (typeof v === "bigint" ? String(v) : v))}\n`).join(""),
  geojson: ({ columns, rows }) => {
    const fc = toGeoJSON(columns, rows);
    if (!fc) throw new Error("no shapes: geojson needs a geom or shape column, or lon and lat");
    return `${JSON.stringify(fc)}\n`;
  },
};
const note = (s) => process.stderr.write(`${s}\n`);

async function main() {
  const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { cut: { type: "string" }, format: { type: "string", default: "csv" }, param: { type: "string", multiple: true, default: [] }, budget: { type: "string" }, cache: { type: "string" }, help: { type: "boolean", short: "h" } } });
  if (o.help) return void console.log(USAGE);
  if (positionals.length !== 1) throw new Error(USAGE);
  if (!Object.hasOwn(FORMATS, o.format)) throw new Error(`--format: csv, json or geojson, not ${o.format}`);
  if (o.budget !== undefined && !(+o.budget > 0)) throw new Error("--budget: a number of MB");
  if (o.cache !== undefined && !(o.cache.trim() && +o.cache >= 0)) throw new Error("--cache: a number of MB");
  const params = Object.fromEntries(o.param.map((p) => { const i = p.indexOf("="); if (i < 1) throw new Error(`--param: name=value, not ${p}`); return [p.slice(0, i).replace(/^:/, ""), valueOf(p.slice(i + 1))]; }));
  const text = positionals[0] === "-" ? readFileSync(0, "utf8") : positionals[0];
  const sql = await openSql({ cut: o.cut, ...(o.cache && { cache: +o.cache }) });
  try {
    const r = await sql.query(text, { params, ...(o.budget && { budget: +o.budget }) });
    const out = FORMATS[o.format](r);
    await new Promise((done, no) => process.stdout.write(out, (e) => (e ? no(e) : done())));
    note(`${r.rows.length} row${r.rows.length === 1 ? "" : "s"} · ${(r.ms / 1000).toFixed(1)} s · ${(r.bytes / 1e6).toFixed(1)} MB read${r.kept ? `, ${(r.kept / 1e6).toFixed(1)} MB from the cache` : ""}`);
  } finally { await sql.close(); }
}
main().catch((e) => { note(e.message); process.exitCode = 1; });
