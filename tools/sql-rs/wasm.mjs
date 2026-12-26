// SPDX-License-Identifier: AGPL-3.0-only
// Each query of these files on a cut, through the engine as WASM (js/sqlwasm/engine.js, as the
// SQL page's worker runs it) and as furfle-sql: the same rows, or the same error.
//   node tools/sql-rs/wasm.mjs CUT ENGINE.wasm corpus.sql …
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openEngine } from "../../js/sqlwasm/engine.js";

const [cut, wasm, ...files] = process.argv.slice(2);
const have = JSON.parse(readFileSync(`${cut}/region.json`, "utf8")).files;
const read = (wants) => wants.map(([file, at, n]) => {
  if (n === null) return readFileSync(`${cut}/${file}`);
  if (have[file] && !have[file].some(([s, l]) => s <= at && at + n <= s + l)) throw new Error(`${file}: bytes ${at} to ${at + n} aren't in the region's cut`);
  const b = Buffer.alloc(n), f = openSync(`${cut}/${file}`);
  try { if (readSync(f, b, 0, n, at) !== n) throw new Error(`${cut}/${file}: failed to fill whole buffer`); } finally { closeSync(f); }
  return b;
});
const engine = openEngine(new WebAssembly.Module(readFileSync(wasm)), read);
let n = 0, bad = 0, ours = 0;
for (const f of files) for (const part of readFileSync(f, "utf8").split(/\n\s*\n/)) {
  const q = part.replace(/^--.*\n?/gm, "").trim();
  if (!q) continue;
  n++;
  let got;
  const t = performance.now();
  try {
    const { columns, rows } = engine.query(q);
    ours += performance.now() - t;
    got = rows.map((r) => `${JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, r[i]])), (_, v) => (typeof v === "bigint" ? String(v) : v))}\n`).join("");
  } catch (e) { got = `error: ${e.message}`; }
  const p = spawnSync(fileURLToPath(new URL("target/release/furfle-sql", import.meta.url)), ["--cut", cut, "--format", "json", q], { encoding: "utf8", maxBuffer: 2 ** 30 });
  const want = p.status ? `error: ${p.stderr.trim()}` : p.stdout;
  const [a, b] = [got, want].map((s) => s.split("\n"));
  // (With no order asked for, any: what an engine has read before says what's least to read next.)
  if (!/order by/i.test(q)) { a.sort(); b.sort(); }
  if (a.join("\n") === b.join("\n")) continue;
  bad++;
  const i = a.findIndex((l, i) => l !== b[i]);
  console.log(`✗ ${q.replace(/\s+/g, " ").slice(0, 150)}\n    wasm   ${a[i]?.slice(0, 300)}\n    native ${b[i]?.slice(0, 300)}`);
}
console.log(`${n} queries, ${bad} different · ${(ours / 1000).toFixed(1)} s in WASM, ${(engine.memory / 1048576).toFixed(0)} MB`);
process.exitCode = bad ? 1 : 0;
