// SPDX-License-Identifier: AGPL-3.0-only
// Each query of corpus.sql through this checkout's engine (its furfle-sql) and another's, main's
// say (its js/sqlwasm/, built or fetched by its tools/sql-rs/engine.mjs): the same rows, or
// (both) an error.
//   node tools/sql-rs/compare.mjs OTHER CUT|live [corpus.sql] [--time] [--its-cut=CUT]
// (--its-cut: the same cut for OTHER's engine, with a name index OTHER's builder made: one that
// changes the index's format makes one it can't read.)
// A change that means to answer a query differently says so in a comment over it, "-- differs:
// why": then it may, till OTHER's own file has the comment too (that one, its why the same).
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openSql } from "../sql/index.mjs";

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const args = process.argv.slice(2), time = args.includes("--time");
const [other, cut, file = here("corpus.sql")] = args.filter((a) => !a.startsWith("--"));
const itsCut = args.find((a) => a.startsWith("--its-cut="))?.slice(10) || cut;
const queriesOf = (file) => readFileSync(file, "utf8").split(/\n\s*\n/).map((q) => ({ q: q.replace(/^--.*\n?/gm, "").trim(), differs: /^-- differs: (.*)/m.exec(q)?.[1] })).filter((x) => x.q);
const theirs = `${other}/tools/sql-rs/${basename(file)}`, known = new Set((existsSync(theirs) ? queriesOf(theirs) : []).filter((x) => x.differs).map((x) => `${x.differs}\n${x.q}`));
const queries = queriesOf(file).map((x) => ({ ...x, differs: known.has(`${x.differs}\n${x.q}`) ? null : x.differs }));
const live = cut === "live", BUDGET = 60; // (MB a query: more than a cut's few places need)
const was = await openSql({ ...(!live && { cut: itsCut }), cache: 0, engine: pathToFileURL(`${resolve(other)}/js/sqlwasm/`) });
const line = ({ columns, rows }) => rows.map((r) => JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, r[i]])), (_, v) => (typeof v === "bigint" ? String(v) : v)));
let bad = 0;
for (const { q, differs } of queries) {
  let want, wrong;
  const t = performance.now();
  try { want = line(await was.query(q, live ? { budget: BUDGET } : {})); } catch (e) { wrong = e.message; }
  const t1 = performance.now();
  const p = spawnSync(here("target/release/furfle-sql"), [...(live ? ["--budget", String(BUDGET)] : ["--cut", cut]), "--format", "json", q], { encoding: "utf8", maxBuffer: 2 ** 30 });
  const t2 = performance.now();
  let said;
  if (wrong !== undefined || p.status) {
    const err = p.stderr.trim();
    said = wrong !== undefined && p.status ? `both errors:\n      then ${wrong.slice(0, 160)}\n      now  ${err.slice(0, 160)}` : `DIFFERENT: ${wrong !== undefined ? `only the other fails: ${wrong}` : `only this one fails: ${err}`}`;
  } else {
    let got = p.stdout.split("\n").filter(Boolean);
    if (!/order by/i.test(q)) { want.sort(); got.sort(); }
    const less = (a, b) => { const n = new Map(); for (const l of b) n.set(l, (n.get(l) || 0) + 1); return a.filter((l) => { const k = n.get(l) || 0; n.set(l, k - 1); return k <= 0; }); };
    const [gone, extra] = [less(want, got), less(got, want)], show = (ls) => ls.slice(0, 3).map((l) => l.slice(0, 300)).join("\n           ");
    said = want.length === got.length && want.every((l, i) => l === got[i]) ? `same, ${want.length} rows` : `DIFFERENT: ${want.length} rows, ${got.length} here\n      then (${gone.length}) ${show(gone)}\n      now  (${extra.length}) ${show(extra)}`;
  }
  const wrongly = said.startsWith("DIFFERENT") && !differs;
  if (wrongly) bad++;
  if (differs) said += `\n    (${differs})`;
  console.log(`${wrongly ? "✗" : "✓"} ${q.replace(/\s+/g, " ").slice(0, 110)}\n    ${said}${time ? ` · then ${(t1 - t).toFixed(0)} ms, now ${(t2 - t1).toFixed(0)} ms` : ""}`);
}
await was.close();
console.log(`${queries.length} queries, ${bad} wrong`);
process.exitCode = bad ? 1 : 0;
