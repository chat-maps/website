// A local server that serves the site the way Cloudflare does: /map is
// map.html, /blog/x is blog/x.html, /about is about.html.
//
//   node tools/serve.mjs [port] [dir]     (default 8000, the repo; dist for the build)

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(fileURLToPath(new URL("..", import.meta.url)));
const root = process.argv[3] ? join(repo, process.argv[3], "/") : repo; // dist: the build
const port = Number(process.argv[2]) || 8000;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".xml": "application/xml", ".webmanifest": "application/manifest+json" };
const isFile = (p) => stat(p).then((s) => s.isFile(), () => false);

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  const file = join(root, path);
  const tries = path.endsWith("/") ? [join(file, "index.html")] : [file, `${file}.html`];
  for (const f of tries) {
    if (f.startsWith(root) && (await isFile(f))) {
      res.writeHead(200, { "content-type": TYPES[extname(f)] || "application/octet-stream" });
      return res.end(await readFile(f));
    }
  }
  res.writeHead(404, { "content-type": "text/plain" }).end("not found");
}).listen(port, () => console.log(`http://localhost:${port}/  (the map is at /map)`));
