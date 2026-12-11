// The messages the app didn't understand (issue #34), oldest first: reads
// the D1 database the Worker writes (worker/index.js, POST /misses) through
// Cloudflare's D1 query API, and unzips each row.
//
//   node tools/misses.mjs [how many, default 50]
//
// Needs a Cloudflare API token that can read D1 (Account · D1 · Read) in
// CLOUDFLARE_API_TOKEN.

import { gunzipSync } from "node:zlib";
import { ACCOUNT } from "../worker/index.js";

const DATABASE = "6ca53570-55f7-406f-8886-4ac6715bfadc"; // chat-map-misses (wrangler.jsonc)
const n = Math.max(1, parseInt(process.argv[2], 10) || 50);
const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${DATABASE}/query`, {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN || ""}`, "content-type": "application/json" },
  body: JSON.stringify({ sql: "SELECT at, host, kind, hex(data) AS data FROM misses ORDER BY at DESC LIMIT ?", params: [n] }),
});
const out = await res.json();
if (!out.success) throw new Error(`D1: ${JSON.stringify(out.errors)}`);
for (const row of out.result[0].results.reverse()) {
  const m = JSON.parse(gunzipSync(Buffer.from(row.data, "hex")));
  const when = new Date(row.at * 1000).toISOString().slice(0, 16).replace("T", " ");
  console.log(`${when}  ${row.kind}  "${m.text}"  (${row.host})`);
  if (m.offered?.length) console.log(`    offered: ${m.offered.join(", ")}`);
  if (m.places?.length || m.layers?.length) console.log(`    map: ${[...(m.places || []), ...(m.layers || [])].join(", ")}`);
}
