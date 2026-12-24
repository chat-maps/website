// The SQL page's example pictures (js/sqlpage/examples.js thumbOf): each example that shows
// a map or a chart, run on the page and its map (or chart) saved, 240 × 140, as
// img/sql/ex/<its label's slug>.jpg. The help shows them by their examples; the strip
// (js/sqlpage/strip.js) by its cards'. Run again when the data or the styling changes.
//
//   node tools/sqlthumbs.mjs [label …]      (every such example, or those named)
//
// It serves the site itself, cross-origin isolated as Cloudflare serves the SQL page
// (tools/build.mjs _headers), and needs Playwright's Chromium and the network (the map's
// data and tiles).

import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { EXAMPLES, thumbOf } from "../js/sqlpage/examples.js";
import { READS } from "../js/sqlpage/help.js";

const repo = fileURLToPath(new URL("..", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".wasm": "application/wasm" };
const server = createServer(async (req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  if (p === "/sql") p = "/sql.html";
  try {
    const body = await readFile(join(repo, p));
    res.writeHead(200, { "content-type": TYPES[extname(p)] || "application/octet-stream", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "credentialless" });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((ok) => server.listen(0, ok));
const base = `http://localhost:${server.address().port}`;

const want = process.argv.slice(2);
const todo = [...EXAMPLES, READS].filter((e) => thumbOf(e) && (!want.length || want.includes(e.label)));
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await mkdir(join(repo, "img/sql/ex"), { recursive: true });
let failed = 0;
for (const e of todo) {
  const hash = new URLSearchParams([["sql", e.sql], ...Object.entries(e.params || {}), ...(e.budget ? [["budget", String(e.budget)]] : [])]).toString().replace(/\+/g, "%20");
  // (By a blank page: a new hash alone doesn't load the page again.)
  await page.goto("about:blank");
  await page.goto(`${base}/sql#${hash}`);
  // (The page runs the box's query once started; then the map's tiles, a moment.)
  const done = await page.waitForFunction(() => /^\d+ rows?\b|^Error|^Over budget/.test(document.getElementById("status").textContent), null, { timeout: 180000 }).then(() => true, () => false);
  const status = await page.textContent("#status");
  if (!done || !/^\d+ rows?\b/.test(status)) { console.log(`FAILED  ${e.label}: ${status}`); failed++; continue; }
  await page.waitForTimeout(3500);
  // A map: the middle of it, as wide as the picture's shape (12:7); a chart: all of it.
  // (A chart by itself: scrolled into view, out from under the page's log.)
  const chart = e.shows === "chart" ? await page.$("#out .chart") : null;
  let png;
  if (chart) png = await chart.screenshot();
  else {
    const box = await (await page.$("#map")).boundingBox(), h = Math.min(box.height, (box.width * 7) / 12);
    png = await page.screenshot({ clip: { x: box.x, y: box.y + (box.height - h) / 2, width: box.width, height: h } });
  }
  // Shrunk in the page (its canvas): a map's cropped to fill; a chart's whole, on white.
  const jpg = await page.evaluate(async ({ src, fit }) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: 480, height: 280 }), g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    const k = (fit ? Math.min : Math.max)(c.width / img.width, c.height / img.height);
    const w = img.width * k, hh = img.height * k;
    g.imageSmoothingQuality = "high";
    g.drawImage(img, (c.width - w) / 2, (c.height - hh) / 2, w, hh);
    // (Half again, smoothly: 240 × 140.)
    const d = Object.assign(document.createElement("canvas"), { width: 240, height: 140 }), dg = d.getContext("2d");
    dg.imageSmoothingQuality = "high";
    dg.drawImage(c, 0, 0, 240, 140);
    return d.toDataURL("image/jpeg", 0.8).split(",")[1];
  }, { src: `data:image/png;base64,${png.toString("base64")}`, fit: !!chart });
  const file = join(repo, thumbOf(e).slice(1));
  await writeFile(file, Buffer.from(jpg, "base64"));
  console.log(`${String(Math.round(Buffer.byteLength(jpg, "base64") / 1024)).padStart(3)} kB  ${thumbOf(e)}  (${status.split(" · ")[0]})`);
}
await browser.close();
server.close();
if (failed) process.exitCode = 1;
