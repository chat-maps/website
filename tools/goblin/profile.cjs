// Where a message's time goes: every request (page and workers) with its start and
// end, from navigation, and when the layer's count shows. Second visit by default
// (the first warms caches), so what's left is the fixed cost.
//   node tools/goblin/profile.cjs URL [first]
const { chromium } = require("playwright");

const [url, which] = process.argv.slice(2);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const run = async (log) => {
    const page = await ctx.newPage();
    const rows = [];
    let t0 = 0;
    const t = () => Date.now() - t0;
    const track = (src) => (r) => { r._start = t(); };
    const done = (src) => async (r) => {
      const z = await r.sizes().catch(() => null);
      const tm = r.timing();
      rows.push({ src, start: r._start ?? -1, end: t(), ttfb: tm.responseStart > 0 ? Math.round(tm.responseStart - tm.requestStart) : null, kb: z ? Math.round((z.responseBodySize + z.responseHeadersSize) / 1e3) : null, status: (await r.response().catch(() => null))?.status(), url: r.url() });
    };
    page.on("request", track("page"));
    page.on("requestfinished", done("page"));
    page.on("requestfailed", (r) => rows.push({ src: "page", start: r._start, end: t(), url: r.url(), failed: r.failure()?.errorText }));
    page.on("worker", (w) => { w.on?.("request", track("worker")); w.on?.("requestfinished", done("worker")); });
    page.on("console", (m) => log && rows.push({ src: "console", start: t(), end: t(), url: m.text().slice(0, 160) }));
    t0 = Date.now();
    await page.goto(url);
    const marks = { domcontentloaded: null };
    marks.domcontentloaded = t();
    await page.waitForFunction(() => [...document.querySelectorAll(".count")].some((c) => /^\d[\d,]*$/.test(c.textContent.trim())), null, { timeout: 180000, polling: 50 });
    marks.count = t();
    const perf = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) }; });
    await page.close();
    return { rows, marks, perf };
  };
  if (which !== "first") await run(false);
  const { rows, marks, perf } = await run(true);
  rows.sort((a, b) => a.start - b.start);
  for (const r of rows) console.log(`${String(r.start).padStart(6)} → ${String(r.end).padStart(6)}  ${(r.ttfb ?? "").toString().padStart(5)}  ${String(r.kb ?? "").padStart(6)}kB ${r.status ?? r.failed ?? ""} ${r.src.padEnd(7)} ${r.url.slice(0, 140)}`);
  console.log("marks", marks, "nav", perf);
  await browser.close();
})();
