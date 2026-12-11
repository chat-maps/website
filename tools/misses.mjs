// The messages the app didn't understand (issue #34), oldest first: reads
// the D1 database the Worker writes (worker/index.js, POST /misses) through
// Cloudflare's D1 query API, and unzips each row.
//
//   node tools/misses.mjs                   the last 50
//   node tools/misses.mjs --after 41        only those after #41 (new since last time)
//   node tools/misses.mjs --since 2026-12-01 [--until 2026-12-08]
//   node tools/misses.mjs --limit 200
//
// Each is numbered (its rowid, which only grows); the last line says what to
// pass as --after next time. Both --after and --since use an index, so only
// the rows asked for are read.
//
// Needs a Cloudflare API token that can read D1 (Account · D1 · Read) in
// CLOUDFLARE_API_TOKEN.

import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { ACCOUNT } from "../worker/index.js";

const DATABASE = "6ca53570-55f7-406f-8886-4ac6715bfadc"; // chat-map-misses (wrangler.jsonc)
const { values: o } = parseArgs({ options: { after: { type: "string" }, since: { type: "string" }, until: { type: "string" }, limit: { type: "string" } } });
const secs = (d, name) => { const t = Date.parse(d); if (Number.isNaN(t)) throw new Error(`--${name}: not a date: ${d}`); return Math.floor(t / 1000); };
const where = [], params = [];
if (o.after !== undefined) { where.push("rowid > ?"); params.push(parseInt(o.after, 10) || 0); }
if (o.since) { where.push("at >= ?"); params.push(secs(o.since, "since")); }
if (o.until) { where.push("at < ?"); params.push(secs(o.until, "until")); }
const limit = Math.max(1, parseInt(o.limit, 10) || 50);
// With --after: the first so many after it; otherwise the newest so many.
const newest = o.after === undefined;
// Ordered by what's filtered on, so the index is used (rows are numbered in time order: the same order).
const by = o.after === undefined && (o.since || o.until) ? "at" : "rowid";
const sql = `SELECT rowid AS id, at, host, kind, hex(data) AS data FROM misses${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${by} ${newest ? "DESC" : "ASC"} LIMIT ${limit}`;

const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${DATABASE}/query`, {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN || ""}`, "content-type": "application/json" },
  body: JSON.stringify({ sql, params }),
});
const out = await res.json();
if (!out.success) throw new Error(`D1: ${JSON.stringify(out.errors)}`);
const rows = out.result[0].results;
if (newest) rows.reverse();
for (const row of rows) {
  const m = JSON.parse(gunzipSync(Buffer.from(row.data, "hex")));
  const when = new Date(row.at * 1000).toISOString().slice(0, 16).replace("T", " ");
  console.log(`#${row.id}  ${when}  ${row.kind}  "${m.text}"  (${row.host})`);
  if (m.offered?.length) console.log(`    offered: ${m.offered.join(", ")}`);
  if (m.places?.length || m.layers?.length) console.log(`    map: ${[...(m.places || []), ...(m.layers || [])].join(", ")}`);
}
const last = rows.at(-1)?.id ?? o.after ?? 0;
console.log(rows.length ? `${rows.length} shown; next time: --after ${last}` : `none${o.after !== undefined ? ` after #${o.after}` : ""}`);
