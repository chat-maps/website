// The messages the app didn't understand (issue #34), oldest first: reads
// the D1 database the Worker writes (worker/index.js, POST /misses) through
// Cloudflare's D1 query API, and unzips each row.
//
//   node tools/misses.mjs                   the last 50
//   node tools/misses.mjs --after 41@1765476720   only new ones since last time
//   node tools/misses.mjs --since 2026-12-01 [--until 2026-12-08]
//   node tools/misses.mjs --limit 200
//
// Each is numbered (its rowid); the last line says what to pass as --after
// next time: the last one's number and time. New ones are those later than
// that time (and, in the same second, numbered after it), so they're found
// even if the numbering restarted (an empty table starts again at 1, after
// 14 days without a miss). Both --after and --since use the index on time,
// so only the rows asked for are read.
//
// Needs a Cloudflare API token that can read D1 (Account · D1 · Read) in
// CLOUDFLARE_API_TOKEN.

import { parseArgs } from "node:util";

import { ACCOUNT } from "../worker/index.js";
import { unpackSync } from "./goblin/unpack.mjs";

const DATABASE = "bd23c00b-edba-4660-9ca7-f49790c4f896"; // chat-map-misses (wrangler.jsonc)
const { values: o } = parseArgs({ options: { after: { type: "string" }, since: { type: "string" }, until: { type: "string" }, limit: { type: "string" } } });
const secs = (d, name) => { const t = Date.parse(d); if (Number.isNaN(t)) throw new Error(`--${name}: not a date: ${d}`); return Math.floor(t / 1000); };
const where = [], params = [];
if (o.after !== undefined) {
  const m = /^(\d+)@(\d+)$/.exec(o.after);
  if (!m) throw new Error(`--after: give it as the last line said, <number>@<time>: ${o.after}`);
  where.push("at >= ? AND NOT (at = ? AND rowid <= ?)");
  params.push(+m[2], +m[2], +m[1]);
}
if (o.since) { where.push("at >= ?"); params.push(secs(o.since, "since")); }
if (o.until) { where.push("at < ?"); params.push(secs(o.until, "until")); }
const limit = Math.max(1, parseInt(o.limit, 10) || 50);
// With --after: the first so many after it; otherwise the newest so many.
const newest = o.after === undefined;
// By time (then number, within a second) when filtering on time, so the index is used.
const by = where.length ? `at ${newest ? "DESC" : "ASC"}, rowid` : "rowid";
const sql = `SELECT rowid AS id, at, host, kind, source_id, hex(data) AS data FROM misses${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${by} ${newest ? "DESC" : "ASC"} LIMIT ${limit}`;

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
  const m = JSON.parse(unpackSync(Buffer.from(row.data, "hex")));
  const when = new Date(row.at * 1000).toISOString().slice(0, 16).replace("T", " ");
  console.log(`#${row.id}  ${when}  ${row.kind}  "${m.text}"  (${row.host}${row.source_id ? `, from ${row.source_id}` : ""})`);
  if (m.offered?.length) console.log(`    offered: ${m.offered.join(", ")}`);
  if (m.places?.length || m.layers?.length) console.log(`    map: ${[...(m.places || []), ...(m.layers || [])].join(", ")}`);
}
const last = rows.at(-1);
console.log(last ? `${rows.length} shown; next time: --after ${last.id}@${last.at}` : `none${o.after !== undefined ? ` after ${o.after}; next time: the same` : ""}`);
