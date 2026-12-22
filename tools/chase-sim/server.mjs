// The chase server for tools/chase-sim/harness.cjs (SERVER=node), as a VPS would run it:
// its own process, the unmodified js/sql/reader.js in a Node worker thread (its zstd
// decoding in more) over the chase store on disk. POST /q with a JSON list of reader
// requests: it runs them in order and streams back each read they make as one frame,
// [u32 head length][head JSON {k, status, headers, len}][bytes], as it's made. RTT (ms,
// argv[2]): the request takes RTT/2 to arrive, each frame RTT/2 to get back.
import http from "node:http";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = path.resolve(HERE, "../..");
const RTT = +(process.argv[2] || 0), PORT = +(process.argv[3] || 9787), STREAM = process.env.STREAM !== "0";
const STORE = process.env.STORE || path.join(SITE, "out/chase-store");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const reader = new Worker(path.join(HERE, "shim.mjs"), { workerData: { url: pathToFileURL(path.join(SITE, "js/sql/reader.js")).href, store: STORE, site: SITE } });
const ctrl = new SharedArrayBuffer(16), data = new SharedArrayBuffer(4 << 20), c = new Int32Array(ctrl);
const { port1, port2 } = new MessageChannel();
let sink = null, storeMisses = 0, decomp = null;
const ready = new Promise((res, rej) => reader.on("message", (m) => {
  if (m.read) sink?.(m.read);
  else if (m.storeMiss) storeMisses++;
  else if (m.decomp) decomp = m.decomp;
  else if (m.ready) res();
  else if (m.error) rej(new Error(m.error));
}));
reader.on("error", (e) => { console.error("reader:", e); process.exit(1); });
reader.postMessage({ port: port1, ctrl, data, base: "https://files.furfle.com/site/goblin/planet-names-20261221b", goblin: "https://files.furfle.com/site/goblin/planet-20261221d" }, [port1]);
port2.start();
async function run(q) {
  for (let msg = q; ;) {
    Atomics.store(c, 0, 0); port2.postMessage(msg);
    await Atomics.waitAsync(c, 0, 0).value;
    if (!Atomics.load(c, 2)) return;
    msg = { next: true };
  }
}
const frameOf = ({ k, status, headers, body }) => {
  const head = Buffer.from(JSON.stringify({ k, status, headers, len: body.length })), n = Buffer.alloc(4);
  n.writeUInt32BE(head.length);
  return Buffer.concat([n, head, body]);
};

let queue = Promise.resolve();
const log = [];
http.createServer(async (req, res) => {
  const H = { "access-control-allow-origin": "*", "access-control-allow-private-network": "true", "access-control-allow-headers": "*", "cross-origin-resource-policy": "cross-origin" };
  if (req.method === "OPTIONS") return res.writeHead(204, H).end();
  if (req.url === "/log") return res.writeHead(200, H).end(JSON.stringify({ log, storeMisses, decomp }));
  let body = ""; for await (const ch of req) body += ch;
  const qs = JSON.parse(body), t = Date.now();
  await sleep(RTT / 2);
  res.writeHead(200, { ...H, "content-type": "application/octet-stream" });
  const writes = [], held = [];
  let bytes = 0, reads = 0, serverMs = 0;
  const send = (f) => { bytes += f.length; reads++; writes.push(sleep(RTT / 2).then(() => res.write(f))); };
  queue = queue.then(async () => {
    await ready;
    sink = (r) => (STREAM ? send : (f) => held.push(f))(frameOf(r));
    const ts = performance.now();
    for (const q of qs) await run(q);
    serverMs = Math.round(performance.now() - ts); sink = null;
  });
  await queue;
  for (const f of held) send(f);
  if (!reads) writes.push(sleep(RTT / 2));
  await Promise.all(writes);
  res.end();
  log.push({ n: qs.length, q: Object.keys(qs.at(-1)).join(","), ms: Date.now() - t, serverMs, reads, bytes });
}).listen(PORT, "127.0.0.1", () => console.log("ready"));
await ready.catch((e) => { console.error(e); process.exit(1); });
// (A clean exit, so --cpu-prof writes its profiles: the reader's thread's too.)
process.on("SIGTERM", async () => { await reader.terminate(); process.exit(0); });
