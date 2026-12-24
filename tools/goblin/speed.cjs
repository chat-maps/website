// Speed of a message's map, prod (the planet GOB) against the branch preview reading a
// goblin sidecar, in a real browser: seconds until the layer's count shows, and bytes
// of map data downloaded (files.furfle.com, the GOB's host), first visit and again.
//   node tools/goblin/speed.cjs [PREVIEW_URL] > speed.json
const { chromium } = require("playwright");

const PROD = "https://www.furfle.com/map?";
const PREVIEW = (process.argv[2] || "https://claude-gol-spike-chat-map.frfl.workers.dev/map") + "?data=goblin&" + (process.env.GOBLIN ? `goblin=${process.env.GOBLIN}&` : "") + (process.env.GOBLINBUST ? "goblinbust=1&" : "");
const MESSAGES = [
  "parks in kitchener",
  "playgrounds in waterloo, ontario",
  "bus routes in kitchener",
  "cafes in kitchener",
  "trails in region of waterloo",
  "buildings in waterloo, ontario",
];
const DATA = /files\.furfle\.com\/site\/goblin|openplanetdata\.com\/.*\.gob/;

async function visit(ctx, url) {
  const page = await ctx.newPage();
  // Requests from the page and its workers (the GOB is read in one: js/map/core/gobworker.js).
  let bytes = 0, requests = 0;
  const tally = async (r) => { if (!DATA.test(r.url())) return; const z = await r.sizes().catch(() => null); requests++; bytes += z ? z.responseBodySize + z.responseHeadersSize : 0; };
  page.on("requestfinished", tally);
  page.on("worker", (w) => w.on?.("requestfinished", tally));
  const t0 = Date.now();
  await page.goto(url);
  let count = null;
  try {
    await page.waitForFunction(() => [...document.querySelectorAll(".count")].some((c) => /^\d[\d,]*$/.test(c.textContent.trim())), null, { timeout: 180000, polling: 100 });
    count = await page.evaluate(() => [...document.querySelectorAll(".count")].map((c) => c.textContent.trim()).join(","));
  } catch { count = "timeout"; }
  const s = (Date.now() - t0) / 1000;
  await page.close();
  return { s, mb: +(bytes / 1e6).toFixed(2), requests, count };
}

(async () => {
  const browser = await chromium.launch();
  const out = [];
  for (const text of MESSAGES) {
    const q = `q=${encodeURIComponent(text)}`;
    const row = { text };
    for (const [name, base] of [["gob", PROD], ["goblin", PREVIEW]]) {
      const ctx = await browser.newContext();
      row[name] = { first: await visit(ctx, base + q), again: await visit(ctx, base + q) };
      await ctx.close();
    }
    out.push(row);
    const f = (r) => `${r.s.toFixed(1)}s ${r.mb}MB/${r.requests}`;
    console.error(`${text.padEnd(34)} gob ${f(row.gob.first)} again ${f(row.gob.again)} | goblin ${f(row.goblin.first)} again ${f(row.goblin.again)} | ${row.gob.first.count} vs ${row.goblin.first.count}`);
  }
  console.log(JSON.stringify(out));
  await browser.close();
})();
