// SPDX-License-Identifier: AGPL-3.0-only
// Each query of corpus.sql through the JS engine and this one: the same rows, or (both) an error.
//   node tools/sql-rs/compare.mjs CUT|live [corpus.sql] [--time]
// A query under a comment "-- differs: why" should differ: only one that doesn't is wrong.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openSql } from "../sql/index.mjs";

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const args = process.argv.slice(2), time = args.includes("--time");
const [cut, file = here("corpus.sql")] = args.filter((a) => a !== "--time");
const queries = readFileSync(file, "utf8").split(/\n\s*\n/).map((q) => ({ q: q.replace(/^--.*\n?/gm, "").trim(), differs: /^-- differs: (.*)/m.exec(q)?.[1] })).filter((x) => x.q);
const live = cut === "live", BUDGET = 60; // (MB a query: more than a cut's few places need)
const js = await openSql(live ? {} : { cut });
const line = ({ columns, rows }) => rows.map((r) => JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, r[i]])), (_, v) => (typeof v === "bigint" ? String(v) : v)));
let bad = 0;
for (const { q, differs } of queries) {
  let want, wrong;
  const t = performance.now();
  try { want = line(await js.query(q, live ? { budget: BUDGET } : {})); } catch (e) { wrong = e.message; }
  const t1 = performance.now();
  const p = spawnSync(here("target/release/furfle-sql"), [...(live ? ["--budget", String(BUDGET)] : ["--cut", cut]), "--format", "json", q], { encoding: "utf8", maxBuffer: 2 ** 30 });
  const t2 = performance.now();
  let said;
  if (wrong !== undefined || p.status) {
    const err = p.stderr.trim();
    said = wrong !== undefined && p.status ? `both errors:\n      js   ${wrong.slice(0, 160)}\n      rust ${err.slice(0, 160)}` : `DIFFERENT: ${wrong !== undefined ? `only the JS fails: ${wrong}` : `only the Rust fails: ${err}`}`;
  } else {
    let got = p.stdout.split("\n").filter(Boolean);
    if (!/order by/i.test(q)) { want.sort(); got.sort(); }
    const less = (a, b) => { const n = new Map(); for (const l of b) n.set(l, (n.get(l) || 0) + 1); return a.filter((l) => { const k = n.get(l) || 0; n.set(l, k - 1); return k <= 0; }); };
    const [gone, extra] = [less(want, got), less(got, want)], show = (ls) => ls.slice(0, 3).map((l) => l.slice(0, 300)).join("\n           ");
    said = want.length === got.length && want.every((l, i) => l === got[i]) ? `same, ${want.length} rows` : `DIFFERENT: ${want.length} rows, ${got.length} here\n      js   (${gone.length}) ${show(gone)}\n      rust (${extra.length}) ${show(extra)}`;
  }
  const wrongly = said.startsWith("DIFFERENT") !== !!differs;
  if (wrongly) bad++;
  if (differs) said = wrongly ? `should differ (${differs}), and doesn't: ${said}` : `differs, as it should: ${differs}`;
  console.log(`${wrongly ? "✗" : "✓"} ${q.replace(/\s+/g, " ").slice(0, 110)}\n    ${said}${time ? ` · js ${(t1 - t).toFixed(0)} ms, rust ${(t2 - t1).toFixed(0)} ms` : ""}`);
}
await js.close();
console.log(`${queries.length} queries, ${bad} wrong`);
process.exitCode = bad ? 1 : 0;
