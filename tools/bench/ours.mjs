// Runs the benchmark's queries in our SQL page (tools/bench/queries.mjs `ours`), in headless
// Chromium, and records what the page says of each: rows, time, requests, bytes (#807).
// One JSON line each, to stdout, as tools/bench/duckdb_run.py's.
//   node tools/bench/ours.mjs remote|local [QUERY_ID…]
// remote: production's planet build (files.furfle.com), each query in a page of its own.
// local: the Ontario build in GOBLINS (its packs as ontario/, its name index as
//   ontario-names/: pipeline.sh's WORK/themed and WORK/names), served as files.furfle.com
//   serves one (tools/serve.mjs --goblins --isolated); each query twice in one page, "first"
//   then "again" (from what the page has read).
// Both are served by the local server (the page; and the build, local), cross-origin isolated
// as Cloudflare serves the SQL page.
//   GOBLINS  local's builds   PORT  the local server's (default 8124)   BUDGET  read budget, MB (default 500)
//   SQL="…"  that query alone, with its first rows, to try one out
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { QUERIES } from "./queries.mjs";

const [mode = "local", ...only] = process.argv.slice(2);
if (!["remote", "local"].includes(mode) || (mode === "local" && !process.env.GOBLINS)) {
  console.error("usage: [GOBLINS=DIR] node tools/bench/ours.mjs remote|local [QUERY_ID…]  (local needs GOBLINS)");
  process.exit(1);
}
const PORT = +(process.env.PORT || 8124), BUDGET = +(process.env.BUDGET || 500);
const repo = fileURLToPath(new URL("../..", import.meta.url));
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));

const server = spawn("node", ["tools/serve.mjs", String(PORT), ".", ...(mode === "local" ? ["--goblins", process.env.GOBLINS] : []), "--isolated"], { cwd: repo, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const base = `http://localhost:${PORT}`;
const builds = mode === "local" ? "?goblinurl=/goblins/ontario&namesurl=/goblins/ontario-names" : "";
const browser = await chromium.launch();

// A run's own numbers, once it's done (js/sql/sql.js run(): window.lastRun).
async function settle(page) {
  await page.waitForFunction(() => window.lastRun, null, { timeout: 10 * 60 * 1000, polling: 50 });
  const r = await page.evaluate(() => window.lastRun);
  return r.error ? { error: r.error.slice(0, 300), ms: Math.round(r.ms), bytes: r.bytes, requests: r.requests } : { rows: r.rows, ms: Math.round(r.ms), bytes: r.bytes, requests: r.requests };
}
try {
  const list = process.env.SQL ? [{ id: "sql", ours: process.env.SQL }] : QUERIES;
  for (const q of list) {
    if (!q.ours || (only.length && !only.includes(q.id))) continue;
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const hash = new URLSearchParams({ sql: q.ours, budget: String(BUDGET) });
    // (A link's query runs once the page is ready.)
    await page.goto(`${base}/sql${builds}#${hash}`);
    const first = await settle(page);
    console.log(JSON.stringify({ query: q.id, format: "ours", mode, run: "first", ...first }));
    if (mode === "local") {
      await page.evaluate(() => { window.lastRun = null; });
      await page.click("#run");
      const again = await settle(page);
      console.log(JSON.stringify({ query: q.id, format: "ours", mode, run: "again", ...again }));
    }
    if (process.env.SQL) console.log(await page.evaluate(() => [...document.querySelectorAll("#out table tr")].slice(0, 12).map((tr) => tr.innerText.replace(/\t/g, " | ").slice(0, 200)).join("\n")));
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill();
}
