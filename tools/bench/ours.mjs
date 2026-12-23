// Runs the benchmark's queries in our SQL page (tools/bench/queries.mjs `ours`), in headless
// Chromium, against a local build served as files.furfle.com serves one (tools/serve.mjs
// --goblins, cross-origin isolated as Cloudflare serves the SQL page), and prints what the page says of each: rows, time, bytes read.
//   node tools/bench/ours.mjs GOBLINS_DIR [QUERY_ID…]
// GOBLINS_DIR holds the build's packs as ontario/ and its name index as ontario-names/
// (pipeline.sh's WORK/themed and WORK/names). Each query in a page of its own: nothing read
// before it (cold, as far as this page goes; the files are on local disk).
//   PORT  the local server's (default 8124)   BUDGET  a query's read budget, MB (default 500)
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { QUERIES } from "./queries.mjs";

const [dir, ...only] = process.argv.slice(2);
if (!dir) { console.error("usage: node tools/bench/ours.mjs GOBLINS_DIR [QUERY_ID…]"); process.exit(1); }
const PORT = +(process.env.PORT || 8124), BUDGET = +(process.env.BUDGET || 500);
const repo = fileURLToPath(new URL("../..", import.meta.url));
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));

const server = spawn("node", ["tools/serve.mjs", String(PORT), ".", "--goblins", dir, "--isolated"], { cwd: repo, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const base = `http://localhost:${PORT}`;
const browser = await chromium.launch();
try {
  // (SQL="…": that query alone, to try one out.)
  const list = process.env.SQL ? [{ id: "sql", ours: process.env.SQL }] : QUERIES;
  for (const q of list) {
    if (!q.ours || (only.length && !only.includes(q.id))) continue;
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const hash = new URLSearchParams({ sql: q.ours, budget: String(BUDGET) });
    await page.goto(`${base}/sql?goblinurl=/goblins/ontario&namesurl=/goblins/ontario-names#${hash}`);
    // (A link's query runs once the page is ready; done: its status says rows, or an error.)
    await page.waitForFunction(() => /^(\d+ rows?|Error|Over budget|Stopped) · /.test(document.getElementById("status")?.textContent || ""), null, { timeout: 10 * 60 * 1000, polling: 250 });
    const status = (await page.textContent("#status")).trim();
    const error = await page.evaluate(() => document.querySelector("#out .error, #out p")?.textContent?.slice(0, 300) || "");
    console.log(`${q.id} ours: ${status}${/^(Error|Over)/.test(status) ? `\n  ${error}` : ""}`);
    if (process.env.SQL) console.log(await page.evaluate(() => [...document.querySelectorAll("#out table tr")].slice(0, 12).map((tr) => tr.innerText.replace(/\t/g, " | ").slice(0, 200)).join("\n")));
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill();
}
