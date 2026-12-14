// Pictures for the site's pages (blog posts, the home page's gallery) live in
// the chat-maps R2 bucket, not in the repo:
//
//   node tools/media.mjs <folder> <file>...     e.g.  node tools/media.mjs blog shot.webp
//
// uploads each file to site/<folder>/<name>.<hash>.<ext> and prints its
// address (https://files.furfle.com/site/…) to use in a page. The
// hash is of the file's bytes, so a changed picture gets a new address (no
// stale caches) and uploading the same one again does nothing.
//
// It uploads through the site's upload proxy (worker/index.js), which passes
// the request on to Cloudflare's R2 API, with a token that can edit R2
// (Account · Workers R2 Storage · Edit): in CLOUDFLARE_API_TOKEN, or added to
// requests to www.furfle.com by a proxy (as in a Claude Code cloud
// environment). MEDIA_UPLOAD names another address to upload through.
//
// It also notes each picture's width and height in blog/picture-sizes.json,
// so pages can say how big a picture is before it loads (no reflow). For a
// picture uploaded some other way:
//
//   node tools/media.mjs --size <address>...

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, extname, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

export const PUBLIC = "https://files.furfle.com";
const UPLOAD = process.env.MEDIA_UPLOAD || "https://www.furfle.com/upload/";
const TYPES = { ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml" };

/** Where a file goes in the bucket: site/<folder>/<name>.<hash>.<ext>. */
export function keyFor(folder, file, bytes) {
  if (!/^[a-z0-9][a-z0-9/-]*$/.test(folder)) throw new Error(`folder "${folder}": use lower-case letters, digits, hyphens and /`);
  const ext = extname(file).toLowerCase();
  if (!TYPES[ext]) throw new Error(`${file}: not a picture this knows (${Object.keys(TYPES).join(", ")})`);
  const name = basename(file, extname(file)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "picture";
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
  return `site/${folder}/${name}.${hash}${ext}`;
}

const curl = (args) => execFileSync("curl", ["-sS", ...args], { encoding: "utf8", maxBuffer: 1 << 20 });

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Cloudflare's API asks for a pause now and then ("please wait and consider
// throttling", code 971): wait and try again, longer each time.
export function upload(file, key, type = TYPES[extname(file).toLowerCase()]) {
  const auth = process.env.CLOUDFLARE_API_TOKEN ? ["-H", `Authorization: Bearer ${process.env.CLOUDFLARE_API_TOKEN}`] : [];
  for (let attempt = 0; ; attempt++) {
    const out = curl(["-X", "PUT", ...auth, "-H", `Content-Type: ${type}`, "--data-binary", `@${file}`,
      UPLOAD + key.replace(/^site\//, "")]);
    let res;
    try {
      res = JSON.parse(out);
    } catch {
      throw new Error(`${file}: upload failed: ${UPLOAD} answered ${out.slice(0, 200)}`);
    }
    if (res.success) return;
    if (attempt < 6 && res.errors?.some((e) => e.code === 971 || e.code === 10058)) {
      const wait = 15000 * 2 ** attempt;
      console.error(`${file}: Cloudflare asks to slow down; trying again in ${wait / 1000}s`);
      sleep(wait);
      continue;
    }
    throw new Error(`${file}: upload failed: ${JSON.stringify(res.errors)}`);
  }
}

/** A picture's [width, height] in pixels, from its first bytes; null if it can't tell. */
export function sizeOf(b) {
  const s = (i, n) => b.toString("latin1", i, i + n);
  if (s(0, 8) === "\x89PNG\r\n\x1a\n") return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (s(0, 4) === "GIF8") return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (s(0, 4) === "RIFF" && s(8, 4) === "WEBP") {
    const kind = s(12, 4);
    if (kind === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (kind === "VP8L") { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1]; }
    if (kind === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
    return null;
  }
  const svg = s(0, 4096).match(/<svg\b[^>]*>/)?.[0];
  if (svg) {
    const attr = (n) => svg.match(new RegExp(`\\s${n}="([\\d.]+)(px)?"`))?.[1];
    if (attr("width") && attr("height")) return [Math.round(+attr("width")), Math.round(+attr("height"))];
    const vb = svg.match(/viewBox="[\d.-]+[ ,]+[\d.-]+[ ,]+([\d.]+)[ ,]+([\d.]+)"/);
    if (vb) return [Math.round(+vb[1]), Math.round(+vb[2])];
  }
  return null;
}

export const SIZES = join(dirname(fileURLToPath(import.meta.url)), "..", "blog", "picture-sizes.json");

/** Notes [width, height] for each address in `found` ({ url: [w, h] }) in blog/picture-sizes.json. */
export function recordSizes(found, file = SIZES) {
  const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  Object.assign(all, found);
  const sorted = Object.fromEntries(Object.keys(all).sort().map((k) => [k, all[k]]));
  writeFileSync(file, "{\n" + Object.entries(sorted).map(([k, v]) => `  ${JSON.stringify(k)}: [${v[0]}, ${v[1]}]`).join(",\n") + "\n}\n");
}

/** Deletes `key` (site/...) from the bucket. */
export function remove(key) {
  const auth = process.env.CLOUDFLARE_API_TOKEN ? ["-H", `Authorization: Bearer ${process.env.CLOUDFLARE_API_TOKEN}`] : [];
  const out = curl(["-X", "DELETE", ...auth, UPLOAD + key.replace(/^site\//, "")]);
  let res;
  try {
    res = JSON.parse(out);
  } catch {
    throw new Error(`${key}: delete failed: ${UPLOAD} answered ${out.slice(0, 200)}`);
  }
  if (!res.success) throw new Error(`${key}: delete failed: ${JSON.stringify(res.errors)}`);
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  const [folder, ...files] = process.argv.slice(2);
  if (!folder || !files.length) {
    console.error("usage: node tools/media.mjs <folder> <file>...\n       node tools/media.mjs --size <address>...");
    process.exit(2);
  }
  const found = {};
  const measure = (url, bytes) => {
    const size = sizeOf(bytes);
    if (!size) throw new Error(`${url}: can't tell how big this picture is`);
    found[url] = size;
    return size;
  };
  if (folder === "--size") {
    for (const url of files) {
      const bytes = execFileSync("curl", ["-sSf", url], { maxBuffer: 64 << 20 });
      console.log(`${url}  ${measure(url, bytes).join("×")}`);
    }
  } else {
    for (const file of files) {
      const bytes = readFileSync(file);
      const key = keyFor(folder, file, bytes);
      const url = `${PUBLIC}/${key}`;
      const there = curl(["-o", "/dev/null", "-I", "-w", "%{http_code}", url]) === "200";
      if (!there) upload(file, key);
      console.log(`${url}  ${measure(url, bytes).join("×")}${there ? "  (already there)" : ""}`);
    }
  }
  recordSizes(found);
}
