// The messages the app didn't understand (issue #34), newest first: reads
// the D1 database the Worker writes (worker/index.js, POST /misses) with
// wrangler, and unzips each row.
//
//   node tools/misses.mjs [how many, default 50]
//
// Needs wrangler logged in to the account (or CLOUDFLARE_API_TOKEN set).

import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";

const n = Math.max(1, parseInt(process.argv[2], 10) || 50);
const sql = `SELECT at, host, kind, hex(data) AS data FROM misses ORDER BY at DESC LIMIT ${n}`;
const out = execFileSync("npx", ["wrangler", "d1", "execute", "chat-map-misses", "--remote", "--json", "--command", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
for (const row of JSON.parse(out)[0].results.reverse()) {
  const m = JSON.parse(gunzipSync(Buffer.from(row.data, "hex")));
  const when = new Date(row.at * 1000).toISOString().slice(0, 16).replace("T", " ");
  console.log(`${when}  ${row.kind}  "${m.text}"  (${row.host})`);
  if (m.offered?.length) console.log(`    offered: ${m.offered.join(", ")}`);
  if (m.places?.length || m.layers?.length) console.log(`    map: ${[...(m.places || []), ...(m.layers || [])].join(", ")}`);
}
