// An experiment (#788): how much server-side pointer chasing would save the SQL page.
// The client is the real /sql page (this repo's sources, served as www.furfle.com) in
// headless Chromium. Its data reads come from a local store of files.furfle.com's bytes
// (out/chase-store, filled from the network on first use), each delayed RTT ms.
//
//   node tools/chase-sim/harness.cjs base  RTT URL [label]   plain range reads, as today
//   node tools/chase-sim/harness.cjs chase RTT URL [label]   with a chase server
//
// URL is a /sql link (https://www.furfle.com/sql#sql=…), or @file holding one. In chase
// mode a second page plays the server: the same reader.js over the local store, no delay.
// The client's reader (patched as served) runs each request itself; at its first read
// that misses, it sends the request (and those before it that read nothing, so the
// server's reader keeps in step) to the server, which runs them and sends back every read
// they made. LAZY=0: send every request, needed or not. V=1: each chase request, and the
// pages' console. Run one at a time: the timings are wall-clock.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const SITE = path.resolve(__dirname, "../.."), STORE = process.env.STORE || path.resolve(SITE, "out/chase-store");
fs.mkdirSync(STORE, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (u) => u.replace(/[?&]r=\d+-\d*$/, "");
const keyOf = (url, range) => crypto.createHash("sha1").update(strip(url) + "|" + (range || "")).digest("hex");
let netMisses = 0;
async function getData(url, range) {
  const k = keyOf(url, range), meta = path.join(STORE, k + ".json");
  if (fs.existsSync(meta)) return { ...JSON.parse(fs.readFileSync(meta)), body: fs.readFileSync(path.join(STORE, k + ".bin")) };
  netMisses++;
  const r = await fetch(url, { headers: range ? { Range: range } : {} });
  const body = Buffer.from(await r.arrayBuffer());
  const headers = {};
  for (const h of ["content-type", "content-range", "last-modified", "etag", "content-encoding"]) if (r.headers.get(h)) headers[h] = r.headers.get(h);
  delete headers["content-encoding"];
  const m = { status: r.status, headers };
  fs.writeFileSync(meta, JSON.stringify(m)); fs.writeFileSync(path.join(STORE, k + ".bin"), body);
  return { ...m, body };
}
const CORS = { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range, content-length, last-modified, etag", "cross-origin-resource-policy": "cross-origin", "timing-allow-origin": "*" };
const ISO = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };

const SERVER_HTML = `<!doctype html><script type=module>
const ctrl = new SharedArrayBuffer(16), data = new SharedArrayBuffer(4 << 20), c = new Int32Array(ctrl);
const { port1, port2 } = new MessageChannel();
const reader = new Worker("/js/sql/reader.js", { type: "module" });
reader.onmessage = ({ data: m }) => { if (m.ready) window.ready = true; if (m.error) window.err = m.error; };
reader.postMessage({ port: port1, ctrl, data, base: "https://files.furfle.com/site/goblin/planet-names-20261221b", goblin: "https://files.furfle.com/site/goblin/planet-20261221d" }, [port1]);
window.run = async (q) => { let msg = q; for (;;) { Atomics.store(c, 0, 0); port2.postMessage(msg); await Atomics.waitAsync(c, 0, 0).value; if (!Atomics.load(c, 2)) return; msg = { next: true }; } };
</script>`;

// Patch for the client's reader: ask the chase server first, answer reads from the bundle.
const PATCH_TOP = `
let chaseMap = new Map(); const chaseStats = { hits: 0, misses: 0 };
const chaseKey = (url, init) => String(url).replace(/[?&]r=\\d+-\\d*$/, "") + "|" + (init?.headers?.Range || init?.headers?.range || "");
let curQ = null, unsent = [], chasing = null;
async function chase(q) {
  const qs = [...unsent, q]; unsent = [];
  const r = await fetch("https://chase.invalid/q", { method: "POST", body: JSON.stringify(qs) });
  const buf = new Uint8Array(await r.arrayBuffer()), n = new DataView(buf.buffer).getUint32(0);
  const head = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + n)));
  let o = 4 + n; for (const e of head) { chaseMap.set(e.k, { ...e, body: buf.slice(o, o + e.len) }); o += e.len; }
}
async function chaseHit(url, init) {
  if (!/^https:\\/\\/files\\.furfle\\.com/.test(String(url))) return null;
  let e = chaseMap.get(chaseKey(url, init));
  if (!e && curQ && LAZY) { const q = curQ; curQ = null; await (chasing = chase(q)); e = chaseMap.get(chaseKey(url, init)); }
  else if (!e && chasing) { await chasing; e = chaseMap.get(chaseKey(url, init)); }
  if (!e) { chaseStats.misses++; return null; }
  chaseStats.hits++;
  return new Response(e.body, { status: e.status, headers: { ...e.headers, "content-length": String(e.len) } });
}
`;
function patchReader(src) {
  const a = "let rid = 0;";
  const b = "try { res = await fetchFn(url, init); }";
  const c = "  port.onmessage = async ({ data: q }) => {\n    if (q.next) return chunk();";
  for (const s of [a, b, c]) if (!src.includes(s)) throw new Error("patch anchor missing: " + s.slice(0, 40));
  return src.replace(a, PATCH_TOP + a)
    .replace(b, "try { res = (await chaseHit(url, init)) || await fetchFn(url, init); }")
    .replace(c, c + "\n    if (q.chaseStats) return answer({ chaseStats });\n    if (!q.timing) { if (LAZY) { if (curQ) unsent.push(curQ); curQ = q; } else await chase(q).catch((e) => console.log('chase failed', e)); }");
}

async function siteRoute(route, { patched }) {
  const u = new URL(route.request().url());
  let p = u.pathname === "/sql" ? "/sql.html" : u.pathname;
  if (p === "/chase-server.html") return route.fulfill({ status: 200, headers: { "content-type": "text/html", ...ISO }, body: SERVER_HTML });
  const f = path.join(SITE, p);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) return route.fulfill({ status: 404, body: "" });
  let body = fs.readFileSync(f);
  if (patched && p === "/js/sql/reader.js") body = "const LAZY = " + (process.env.LAZY !== "0") + ";\n" + patchReader(body.toString());
  return route.fulfill({ status: 200, headers: { "content-type": TYPES[path.extname(f)] || "application/octet-stream", ...ISO, "cache-control": "no-store" }, body });
}

async function main() {
  const [mode, rtt, arg, label] = [process.argv[2], +process.argv[3], process.argv[4], process.argv[5] || ""];
  const url = arg.startsWith("@") ? fs.readFileSync(arg.slice(1), "utf8").trim() : arg;
  const browser = await chromium.launch();
  const t0 = Date.now(), log = [];
  // server
  let server = null, serverReads = null, queue = Promise.resolve();
  if (mode === "chase") {
    const sctx = await browser.newContext();
    await sctx.route("https://www.furfle.com/**", (r) => siteRoute(r, { patched: false }));
    await sctx.route("https://files.furfle.com/**", async (route) => {
      const req = route.request(), range = req.headers()["range"];
      const d = await getData(req.url(), range);
      if (serverReads) serverReads.push({ k: strip(req.url()) + "|" + (range || ""), status: d.status, headers: d.headers, body: d.body });
      return route.fulfill({ status: d.status, headers: { ...d.headers, ...CORS }, body: d.body });
    });
    server = await sctx.newPage();
    server.on("console", (m) => process.env.V && console.log("server:", m.text()));
    await server.goto("https://www.furfle.com/chase-server.html");
    await server.waitForFunction(() => window.ready || window.err, null, { timeout: 60000 });
  }
  const ctx = await browser.newContext();
  await ctx.route("https://www.furfle.com/**", (r) => siteRoute(r, { patched: mode === "chase" }));
  await ctx.route("https://files.furfle.com/**", async (route) => {
    const req = route.request(), range = req.headers()["range"], s = Date.now() - t0;
    const d = await getData(req.url(), range);
    await sleep(rtt);
    log.push({ kind: "data", url: strip(req.url()).split("/").pop(), start: s, end: Date.now() - t0, bytes: d.body.length });
    return route.fulfill({ status: d.status, headers: { ...d.headers, ...CORS }, body: d.body });
  });
  const chaseLog = [];
  await ctx.route("https://chase.invalid/q", async (route) => {
    const qs = JSON.parse(route.request().postData()), q = qs.at(-1), s = Date.now() - t0;
    let out;
    queue = queue.then(async () => {
      serverReads = [];
      const ts = Date.now();
      for (const x of qs) await server.evaluate((q) => window.run(q), x);
      const reads = serverReads; serverReads = null;
      const head = Buffer.from(JSON.stringify(reads.map(({ k, status, headers, body }) => ({ k, status, headers, len: body.length }))));
      const n = Buffer.alloc(4); n.writeUInt32BE(head.length);
      out = { buf: Buffer.concat([n, head, ...reads.map((r) => r.body)]), serverMs: Date.now() - ts, reads: reads.length };
    });
    await queue;
    await sleep(rtt);
    chaseLog.push({ n: qs.length, q: Object.keys(q).join(","), start: s, end: Date.now() - t0, serverMs: out.serverMs, reads: out.reads, bytes: out.buf.length });
    return route.fulfill({ status: 200, headers: CORS, body: out.buf });
  });
  const page = await ctx.newPage();
  page.on("console", (m) => process.env.V && console.log("client:", m.text()));
  await page.goto(url);
  const status = await page.waitForFunction(() => { const t = document.body.innerText.match(/\d+ rows? · [\d.]+ s · [\d.]+ [kM]B read/); return t && t[0]; }, null, { timeout: 180000, polling: 200 }).then((h) => h.jsonValue()).catch(() => "TIMEOUT " + document?.title);
  await sleep(300);
  const qStart = log.length ? Math.min(...log.filter((e) => e.start > 0).map((e) => e.start)) : 0;
  const result = { label, mode, rtt, status, netMisses, dataReqs: log.length, chaseReqs: chaseLog.filter((c) => !c.q.startsWith("begin")).length, chaseLog: process.env.V ? chaseLog : undefined };
  if (mode === "chase") {
    // ask the client's reader for its hit/miss counts: via page? simpler: count client data reqs during query
    result.serverMsTotal = chaseLog.reduce((s, c) => s + c.serverMs, 0);
    result.bundleKB = chaseLog.reduce((s, c) => s + c.bytes, 0) >> 10;
  }
  result.dataKB = log.reduce((s, e) => s + e.bytes, 0) >> 10;
  console.log(JSON.stringify(result));
  if (process.env.V) for (const e of log) console.log("  data", e.start, e.end, e.url, e.bytes);
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
