// Runs the SQL page's benchmark (sql.html#bench, js/sqlpage/sql.js bench()) in headless
// Chromium and prints its table, as Markdown: to compare a branch's preview with
// production, say.
//   node tools/sqlbench.mjs https://www.furfle.com
//   node tools/sqlbench.mjs https://claude-<branch>-chat-map.frfl.workers.dev
// Needs Playwright and its Chromium (not one of the site's dependencies).
const base = (process.argv[2] || "https://www.furfle.com").replace(/\/$/, "");
import { createRequire } from "node:module";
let chromium;
try { ({ chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"))); } catch { console.error("sqlbench: needs Playwright: npm install --no-save playwright && npx playwright install chromium"); process.exit(1); }
const browser = await chromium.launch();
const page = await browser.newPage();
page.on("pageerror", (e) => console.error("page:", e.message));
await page.goto(`${base}/sql#bench`);
await page.waitForFunction(() => window.benchDone, null, { timeout: 15 * 60 * 1000, polling: 1000 });
console.log(`${base}, ${await page.textContent("#status")}\n`);
console.log(await page.evaluate(() => window.benchDone));
await browser.close();
