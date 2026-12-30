// A local server that serves the site the way Cloudflare does: /map is
// map.html, /blog/x is blog/x.html, /about is about.html.
//
//   node tools/serve.mjs [port] [dir] [--goblins DIR] [--isolated]     (default 8000, the repo; dist for the build)
// Port 0: any that's free; the line it prints says which.
// --isolated: every response cross-origin isolated (COOP and COEP), as Cloudflare serves the
// SQL page and its workers (tools/build.mjs): its workers' own requests too.
//
// --goblins DIR: the builds in DIR (a region's cut, tools/furfle, or a whole
// build) at /goblins/<name>/, by range as files.furfle.com serves them: open one with
// /map?goblinurl=/goblins/<name>. A range a cut hasn't (of a file it has in part: its
// region.json's ranges) is refused, not its file's holes; a file it has whole, as any.

import { createServer } from "node:http";
import { readFile, stat, open } from "node:fs/promises";
import { join, extname, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const flag = args.indexOf("--goblins");
const goblins = flag >= 0 ? resolve(args[flag + 1] || ".") + sep : null;
if (flag >= 0) args.splice(flag, 2);
const isolated = args.includes("--isolated");
if (isolated) args.splice(args.indexOf("--isolated"), 1);
const root = args[1] ? join(repo, args[1], "/") : repo; // dist: the build
const port = args[0] === "0" ? 0 : Number(args[0]) || 8000;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".xml": "application/xml", ".webmanifest": "application/manifest+json" };
const isFile = (p) => stat(p).then((s) => s.isFile(), () => false);

// A cut's ranges, by its folder (region.json files: file -> [[start, length]]), or null.
const cuts = new Map();
const rangesOf = (dir) => cuts.get(dir) || cuts.set(dir, readFile(join(dir, "region.json"), "utf8").then((t) => JSON.parse(t).files, () => null)).get(dir);

// A file, whole or the range asked for (one: as the reader asks).
async function send(req, res, f, type, have = null) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
  if (!m) {
    res.writeHead(200, { "content-type": type, "accept-ranges": "bytes" });
    return res.end(await readFile(f));
  }
  const size = (await stat(f)).size;
  const start = Number(m[1]), end = Math.min(m[2] ? Number(m[2]) : size - 1, size - 1);
  if (start > end || (have && !have.some(([s, l]) => s <= start && end < s + l))) {
    res.writeHead(416, { "content-range": `bytes */${size}`, "content-type": "text/plain" });
    return res.end(have ? "not in the region's cut" : "bad range");
  }
  const h = await open(f);
  try {
    const bytes = Buffer.alloc(end - start + 1);
    await h.read(bytes, 0, bytes.length, start);
    res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": bytes.length });
    res.end(bytes);
  } finally { await h.close(); }
}

createServer(async (req, res) => {
  if (isolated) { res.setHeader("cross-origin-opener-policy", "same-origin"); res.setHeader("cross-origin-embedder-policy", "credentialless"); }
  try {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
    if (goblins && path.startsWith("/goblins/")) {
      const f = join(goblins, path.slice("/goblins/".length));
      const [name, ...rest] = path.slice("/goblins/".length).split("/");
      if (f.startsWith(goblins) && name && rest.length && (await isFile(f))) {
        const have = await rangesOf(join(goblins, name));
        return await send(req, res, f, TYPES[extname(f)] || "application/octet-stream", have?.[rest.join("/")] ?? null);
      }
      return res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    }
    const file = join(root, path);
    const tries = path.endsWith("/") ? [join(file, "index.html")] : [file, `${file}.html`];
    for (const f of tries) {
      if (f.startsWith(root) && (await isFile(f))) return await send(req, res, f, TYPES[extname(f)] || "application/octet-stream");
    }
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
  } catch (err) {
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(err?.message || err));
  }
}).listen(port, function () { console.log(`http://localhost:${this.address().port}/  (the map is at /map)${goblins ? `; builds in ${goblins} at /goblins/<name>/` : ""}`); });
