// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's workers (js/sql/reader.js, db.js, js/goblin/namesdecoder.js) as they are, in
// Node's worker threads (#726): what they use of a browser's that Node hasn't, given them
// here, then the worker's own module. workerData: { module (its URL), cut (a folder, or null),
// cache (cachedFetch's options, tools/sql/cache.mjs, or null) }.
import { parentPort, workerData, Worker as Thread } from "node:worker_threads";
import { registerHooks } from "node:module";
import { open, readFile } from "node:fs/promises";
import { join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { cachedFetch } from "./cache.mjs";

const { module, cut, cache } = workerData;

// (SQLite's own build, from node_modules: the one the page reads from jsdelivr.)
const SQLITE = import.meta.resolve("@sqlite.org/sqlite-wasm");
registerHooks({ resolve: (name, context, next) => (/^https:.*\/@sqlite\.org\/sqlite-wasm@/.test(name) ? { url: SQLITE, shortCircuit: true } : next(name, context)) });

// A cut (tools/goblin/region.mjs) as js/shared/cut.js finds one, on a local server: but no
// server, its requests answered from its folder.
const HOST = "http://localhost/";
globalThis.self = globalThis;
// (SQLite's own notes of a query's error: the query's error says it.)
globalThis.sqlite3ApiConfig = { warn() {}, error() {} };
globalThis.location = new URL(cut ? `${HOST}?cut=/cut` : HOST);
const have = cut ? JSON.parse(await readFile(join(cut, "region.json"), "utf8")).files : null;
const web = cache ? cachedFetch(globalThis.fetch, cache) : globalThis.fetch;
globalThis.fetch = Object.assign(async (url, init) => {
  const u = new URL(url, HOST);
  if (u.protocol === "file:") return new Response(await readFile(fileURLToPath(u)), { headers: { "content-type": u.pathname.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" } });
  if (u.origin !== location.origin) {
    // (Nothing from the network for a cut: its answers are its own, or an error.)
    if (cut) throw new Error(`not in the cut: ${u.href}`);
    return web(url, init);
  }
  return fromCut(decodeURIComponent(u.pathname.replace(/^\/cut\//, "")), new Headers(init?.headers).get("range"));
}, { kept: web.kept });
// As tools/serve.mjs --goblins: a range the cut hasn't is refused, not its file's holes.
async function fromCut(name, range) {
  const file = normalize(join(cut, name));
  if (!file.startsWith(normalize(cut + sep))) return new Response("not found", { status: 404 });
  const f = await open(file).catch(() => null);
  if (!f) return new Response("not found", { status: 404 });
  try {
    const { size } = await f.stat(), m = /^bytes=(\d+)-(\d*)$/.exec(range || "");
    const start = m ? +m[1] : 0, end = m && m[2] ? Math.min(+m[2], size - 1) : size - 1, ranges = have[name];
    if (start > end && size || ranges && !ranges.some(([s, l]) => s <= start && end < s + l)) return new Response("not in the region's cut", { status: 416 });
    const bytes = new Uint8Array(end - start + 1);
    for (let at = 0; at < bytes.length;) {
      const { bytesRead } = await f.read(bytes, at, bytes.length - at, start + at);
      if (!bytesRead) throw new Error(`${name}: cut short`);
      at += bytesRead;
    }
    return new Response(bytes, { status: m ? 206 : 200, headers: { "content-length": String(bytes.length), ...(m && { "content-range": `bytes ${start}-${end}/${size}` }) } });
  } finally { await f.close(); }
}

globalThis.postMessage = (m, transfer) => parentPort.postMessage(m, transfer);
globalThis.onmessage = null;
globalThis.Worker = class {
  constructor(url) {
    this.thread = new Thread(new URL(import.meta.url), { workerData: { module: String(url), cut, cache } });
    this.thread.on("message", (data) => this.onmessage?.({ data }));
    this.thread.on("error", (e) => this.onerror?.(e));
  }
  postMessage(m, transfer) { this.thread.postMessage(m, transfer); }
};
await import(module);
parentPort.on("message", (data) => globalThis.onmessage({ data }));
