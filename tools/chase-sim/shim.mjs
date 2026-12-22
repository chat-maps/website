// Runs a browser worker script (reader.js, namesdecoder.js) in a Node worker thread: its
// onmessage/postMessage over parentPort, Worker as more of these, fetch answering
// file: URLs from disk and files.furfle.com from the chase store (each read sent to the
// server's main thread as it's made). For tools/chase-sim/server.mjs.
import { parentPort, workerData, Worker as NodeWorker } from "node:worker_threads";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const { url, store, site } = workerData;
const SITE_URL = "https://www.furfle.com/";
const toFile = (u) => (String(u).startsWith(SITE_URL) ? path.join(site, new URL(u).pathname) : String(u).startsWith("file:") ? fileURLToPath(u) : null);
const strip = (u) => String(u).replace(/[?&]r=\d+-\d*$/, "");
const realFetch = globalThis.fetch;

async function stored(u, range) {
  const k = createHash("sha1").update(strip(u) + "|" + (range || "")).digest("hex"), meta = path.join(store, k + ".json");
  if (existsSync(meta)) return { ...JSON.parse(readFileSync(meta)), body: readFileSync(path.join(store, k + ".bin")) };
  const r = await realFetch(u, { headers: range ? { Range: range } : {} });
  const body = Buffer.from(await r.arrayBuffer()), headers = {};
  for (const h of ["content-type", "content-range", "last-modified", "etag"]) if (r.headers.get(h)) headers[h] = r.headers.get(h);
  mkdirSync(store, { recursive: true });
  writeFileSync(meta, JSON.stringify({ status: r.status, headers })); writeFileSync(path.join(store, k + ".bin"), body);
  parentPort.postMessage({ storeMiss: 1 });
  return { status: r.status, headers, body };
}

globalThis.fetch = async (u, init) => {
  const f = toFile(u);
  if (f) return new Response(readFileSync(f), { status: 200, headers: { "content-type": f.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" } });
  if (String(u).startsWith("https://files.furfle.com/")) {
    const range = init?.headers?.Range ?? init?.headers?.range ?? "";
    const d = await stored(u, range);
    parentPort.postMessage({ read: { k: strip(u) + "|" + range, status: d.status, headers: d.headers, body: d.body } });
    return new Response(d.body, { status: d.status, headers: { ...d.headers, "content-length": String(d.body.length) } });
  }
  return realFetch(u, init);
};

// Web Worker, as more of these.
const SELF = fileURLToPath(import.meta.url);
globalThis.Worker = class {
  constructor(u) {
    this.w = new NodeWorker(SELF, { workerData: { url: String(u).startsWith(SITE_URL) ? new URL("file://" + toFile(u)).href : String(u), store, site } });
    this.w.on("message", (m) => { if (m.read || m.storeMiss || m.decomp || m.zstd) parentPort.postMessage(m); else this.onmessage?.({ data: m }); });
    this.w.on("error", (e) => this.onerror?.(e));
    this.w.unref();
  }
  postMessage(m, t) { this.w.postMessage(m, t); }
  terminate() { this.w.terminate(); }
  addEventListener(type, fn) { if (type === "message") this.w.on("message", (m) => fn({ data: m })); if (type === "error") this.w.on("error", fn); }
};
// DECOMP_STATS=1: gzip done synchronously, timed, so a profile shows it (Node's own
// DecompressionStream runs in the thread pool, out of the profile's sight).
if (process.env.DECOMP_STATS) {
  const zlib = await import("node:zlib");
  const stats = { ms: 0, in: 0, out: 0, n: 0 };
  globalThis.DecompressionStream = class {
    constructor(fmt) {
      const parts = [];
      const ts = new TransformStream({
        transform(ch) { parts.push(Buffer.from(ch)); },
        flush(ctl) {
          const input = Buffer.concat(parts), t = performance.now();
          const out = fmt === "gzip" ? zlib.gunzipSync(input) : fmt === "deflate-raw" ? zlib.inflateRawSync(input) : zlib.inflateSync(input);
          stats.ms += performance.now() - t; stats.in += input.length; stats.out += out.length; stats.n++;
          parentPort.postMessage({ decomp: { ...stats } });
          ctl.enqueue(new Uint8Array(out));
        },
      });
      this.readable = ts.readable; this.writable = ts.writable;
    }
  };
}
globalThis.self = globalThis;
globalThis.location = new URL(url.replace(/^file:\/\/.*\/(js\/.*)$/, SITE_URL + "$1"));
globalThis.onmessage = null;
globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
parentPort.on("message", (m) => globalThis.onmessage?.({ data: m }));
// LEAN=1: the server's reader.js without what only the client needs: pois' rows
// (poiRows, chunkOf: shapes as JSON, junctions, arms), never sent from the server.
let entry = url;
if (process.env.LEAN && url.endsWith("/js/sql/reader.js")) {
  const dir = path.dirname(fileURLToPath(url));
  let src = readFileSync(fileURLToPath(url), "utf8");
  const n = (src.match(/chunks: \[chunkOf\(poiRows\([^\]]*\), fields\)\]/g) || []).length;
  if (n !== 5) throw new Error(`LEAN: expected 5 pois answers to strip, found ${n}`);
  src = src.replace(/chunks: \[chunkOf\(poiRows\([^\]]*\), fields\)\]/g, "chunks: []")
    .replace(/from "(\.\.?\/[^"]+)"/g, (_, rel) => `from "${pathToFileURL(path.resolve(dir, rel)).href}"`);
  const out = path.join(site, "out/chase-lean");
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "reader.js"), src);
  entry = pathToFileURL(path.join(out, "reader.js")).href;
}
await import(entry);
