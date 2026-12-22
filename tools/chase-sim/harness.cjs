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
// they made, each read sent as the server makes it (STREAM=0: all at the end). LAZY=0:
// send every request, needed or not. V=1: each chase request, and the
// pages' console. SERVER=node: the server is tools/chase-sim/server.mjs, its own process
// (as a VPS), not a browser page; LEAN=1, its reader without what only the client needs
// (tools/chase-sim/shim.mjs). Run one at a time: the timings are wall-clock.
const { chromium } = require("playwright");
const http = require("http");
const CHASE_PORT = +(process.env.CHASE_PORT || 9787), STREAM = process.env.STREAM !== "0", NODE_SERVER = process.env.SERVER === "node";
const { spawn } = require("child_process");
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
function frameOf(k, d) {
  const head = Buffer.from(JSON.stringify({ k, status: d.status, headers: d.headers, len: d.body.length }));
  const n = Buffer.alloc(4); n.writeUInt32BE(head.length);
  return Buffer.concat([n, head, d.body]);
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
const chaseWaiters = new Map(); // key -> [resolve]
const arrived = (k) => { for (const w of chaseWaiters.get(k) || []) w(true); chaseWaiters.delete(k); };
// Each frame: [u32 head length][head JSON {k, status, headers, len}][len bytes], installed
// as it arrives; a read waiting on it goes on at once, not when the response ends.
async function chase(q) {
  const qs = [...unsent, q]; unsent = [];
  const r = await fetch(CHASE_URL, { method: "POST", body: JSON.stringify(qs) });
  const rd = r.body.getReader();
  let buf = new Uint8Array(0);
  for (;;) {
    const { done, value } = await rd.read();
    if (value) { const b = new Uint8Array(buf.length + value.length); b.set(buf); b.set(value, buf.length); buf = b; }
    for (;;) {
      if (buf.length < 4) break;
      const n = new DataView(buf.buffer, buf.byteOffset).getUint32(0);
      if (buf.length < 4 + n) break;
      const e = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + n)));
      if (buf.length < 4 + n + e.len) break;
      chaseMap.set(e.k, { ...e, body: buf.slice(4 + n, 4 + n + e.len) }); arrived(e.k);
      buf = buf.slice(4 + n + e.len);
    }
    if (done) break;
  }
}
function startChase(q) {
  const c = chasing = chase(q).catch((err) => console.log("chase failed", err)).finally(() => {
    if (chasing !== c) return;
    for (const ws of chaseWaiters.values()) for (const w of ws) w(false);
    chaseWaiters.clear(); chasing = null;
  });
}
const waitFor = (k) => new Promise((res) => { if (!chaseWaiters.has(k)) chaseWaiters.set(k, []); chaseWaiters.get(k).push(res); });
async function chaseHit(url, init) {
  if (!String(url).startsWith("https://files.furfle.com/")) return null;
  const k = chaseKey(url, init);
  let e = chaseMap.get(k);
  if (!e && curQ && LAZY) { const q = curQ; curQ = null; startChase(q); }
  if (!e && chasing) { await waitFor(k); e = chaseMap.get(k); }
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
    .replace(c, c + "\n    if (q.chaseStats) return answer({ chaseStats });\n    if (!q.timing) { if (curQ) unsent.push(curQ); curQ = q; if (!LAZY) { curQ = null; startChase(q); } }");
}

async function siteRoute(route, { patched }) {
  const u = new URL(route.request().url());
  let p = u.pathname === "/sql" ? "/sql.html" : u.pathname;
  if (p === "/chase-server.html") return route.fulfill({ status: 200, headers: { "content-type": "text/html", ...ISO }, body: SERVER_HTML });
  const f = path.join(SITE, p);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) return route.fulfill({ status: 404, body: "" });
  let body = fs.readFileSync(f);
  if (patched && p === "/js/sql/reader.js") body = "const LAZY = " + (process.env.LAZY !== "0") + ", CHASE_URL = \"http://127.0.0.1:" + CHASE_PORT + "/q\";\n" + patchReader(body.toString());
  return route.fulfill({ status: 200, headers: { "content-type": TYPES[path.extname(f)] || "application/octet-stream", ...ISO, "cache-control": "no-store" }, body });
}

async function main() {
  const [mode, rtt, arg, label] = [process.argv[2], +process.argv[3], process.argv[4], process.argv[5] || ""];
  const url = arg.startsWith("@") ? fs.readFileSync(arg.slice(1), "utf8").trim() : arg;
  const browser = await chromium.launch({ args: ["--disable-features=PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecks"] });
  const t0 = Date.now(), log = [];
  // server
  let server = null, sink = null, queue = Promise.resolve();
  let nodeServer = null;
  if (mode === "chase" && NODE_SERVER) {
    nodeServer = spawn(process.execPath, [...(process.env.SERVER_NODE_ARGS || "").split(" ").filter(Boolean), path.join(__dirname, "server.mjs"), String(rtt), String(CHASE_PORT)], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, STORE } });
    await new Promise((r) => nodeServer.stdout.on("data", (d) => String(d).includes("ready") && r()));
  } else if (mode === "chase") {
    const sctx = await browser.newContext();
    await sctx.route("https://www.furfle.com/**", (r) => siteRoute(r, { patched: false }));
    await sctx.route("https://files.furfle.com/**", async (route) => {
      const req = route.request(), range = req.headers()["range"];
      const d = await getData(req.url(), range);
      if (sink) sink(frameOf(strip(req.url()) + "|" + (range || ""), d));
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
  // The chase server: a real HTTP endpoint, so its answer can stream. The request takes
  // RTT/2 to get there; each read goes out as the server's reader makes it (STREAM=0: all
  // of them once the requests are done) and takes RTT/2 to arrive.
  const srv = http.createServer(async (req, res) => {
    const H = { ...CORS, "access-control-allow-private-network": "true", "access-control-allow-headers": "*" };
    if (req.method === "OPTIONS") return res.writeHead(204, H).end();
    let body = ""; for await (const c of req) body += c;
    const qs = JSON.parse(body), q = qs.at(-1), s = Date.now() - t0;
    await sleep(rtt / 2);
    res.writeHead(200, { ...H, "content-type": "application/octet-stream" });
    const writes = [], held = [];
    let bytes = 0, reads = 0, serverMs = 0;
    const send = (f) => { bytes += f.length; reads++; writes.push(sleep(rtt / 2).then(() => res.write(f))); };
    queue = queue.then(async () => {
      sink = STREAM ? send : (f) => held.push(f);
      const ts = Date.now();
      for (const x of qs) await server.evaluate((q) => window.run(q), x);
      serverMs = Date.now() - ts; sink = null;
    });
    await queue;
    for (const f of held) send(f);
    if (!reads) writes.push(sleep(rtt / 2));
    await Promise.all(writes);
    res.end();
    chaseLog.push({ n: qs.length, q: Object.keys(q).join(","), start: s, end: Date.now() - t0, serverMs, reads, bytes });
  });
  if (mode === "chase" && !NODE_SERVER) await new Promise((r) => srv.listen(CHASE_PORT, "127.0.0.1", r));
  const page = await ctx.newPage();
  page.on("console", (m) => process.env.V && console.log("client:", m.text()));
  await page.goto(url);
  const status = await page.waitForFunction(() => { const t = document.body.innerText.match(/\d+ rows? · [\d.]+ s · [\d.]+ [kM]B read/); return t && t[0]; }, null, { timeout: 180000, polling: 200 }).then((h) => h.jsonValue()).catch(() => "TIMEOUT");
  await sleep(300);
  const result = { label, mode: mode === "chase" ? (STREAM ? "stream" : "chase") : mode, rtt, status, netMisses, dataReqs: log.length, chaseReqs: chaseLog.filter((c) => !c.q.startsWith("begin")).length, chaseLog: process.env.V ? chaseLog : undefined };
  if (nodeServer) {
    const { log: l, storeMisses, decomp } = await (await fetch(`http://127.0.0.1:${CHASE_PORT}/log`)).json();
    chaseLog.push(...l.map((x) => ({ ...x, bytes: x.bytes })));
    result.chaseReqs = l.length; result.netMisses += storeMisses; result.server = "node"; if (decomp) result.decomp = decomp;
    if (process.env.V) result.chaseLog = chaseLog;
    nodeServer.kill();
  }
  if (mode === "chase") {
    result.serverMsTotal = chaseLog.reduce((s, c) => s + c.serverMs, 0);
    result.bundleKB = chaseLog.reduce((s, c) => s + c.bytes, 0) >> 10;
  }
  result.dataKB = log.reduce((s, e) => s + e.bytes, 0) >> 10;
  console.log(JSON.stringify(result));
  if (process.env.V) for (const e of log) console.log("  data", e.start, e.end, e.url, e.bytes);
  await browser.close();
  srv.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
