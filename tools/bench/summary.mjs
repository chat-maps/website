// The benchmark's results (tools/bench/ours.mjs, tools/bench/duckdb_run.py: JSON lines) as
// Markdown tables, one per mode and run: each query's bytes, requests and time, by format.
// Repeats (several files of one mode) give the median time, with the range.
//   node tools/bench/summary.mjs RESULTS_DIR
import { readdirSync, readFileSync } from "node:fs";
import { QUERIES } from "./queries.mjs";

const dir = process.argv[2];
if (!dir) { console.error("usage: node tools/bench/summary.mjs RESULTS_DIR"); process.exit(1); }
const runs = readdirSync(dir).filter((f) => f.endsWith(".jsonl"))
  .flatMap((f) => readFileSync(`${dir}/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));

const FORMATS = ["ours", "layercake", "overture"];
const size = (b) => (b < 1048576 ? `${(b / 1024).toFixed(0)} kB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(1)} GB`);
const secs = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

function cell(rs) {
  if (!rs.length) return "—";
  const ok = rs.filter((r) => !r.error);
  if (!ok.length) return `error: ${rs[0].error.slice(0, 60)}`;
  const ms = ok.map((r) => r.ms), b = median(ok.map((r) => r.bytes));
  const time = ok.length > 1 ? `${secs(median(ms))} (${secs(Math.min(...ms))}–${secs(Math.max(...ms))})` : secs(ms[0]);
  const reqs = ok[0].requests != null ? ` · ${median(ok.map((r) => r.requests))} req` : "";
  return `${size(b)}${reqs} · ${time}${ok.length < rs.length ? ` · ${rs.length - ok.length} failed` : ""}`;
}

for (const mode of ["remote", "local"]) {
  for (const run of ["first", "again"]) {
    const these = runs.filter((r) => r.mode === mode && (r.run || "first") === run);
    if (!these.length) continue;
    const n = Math.max(...FORMATS.map((f) => new Set(these.filter((r) => r.format === f).map((r) => r.query)).size && these.filter((r) => r.format === f && r.query === these[0].query).length));
    console.log(`\n### ${mode}, ${run === "first" ? "cold" : "again (warm)"}${n > 1 ? `: median of ${n}` : ""}\n`);
    console.log(`| Query | ${FORMATS.join(" | ")} |\n|---|${FORMATS.map(() => "---").join("|")}|`);
    for (const q of QUERIES) {
      const row = FORMATS.map((f) => cell(these.filter((r) => r.query === q.id && r.format === f)));
      if (row.every((c) => c === "—")) continue;
      console.log(`| ${q.title} | ${row.join(" | ")} |`);
    }
  }
}
