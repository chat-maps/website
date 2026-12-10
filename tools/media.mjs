// Pictures for the site's pages (blog posts, the home page's gallery) live in
// the chat-maps R2 bucket, not in the repo:
//
//   node tools/media.mjs <folder> <file>...     e.g.  node tools/media.mjs blog shot.webp
//
// uploads each file to site/<folder>/<name>.<hash>.<ext> and prints its
// address (https://chat-maps-r2.cldellow.com/site/…) to use in a page. The
// hash is of the file's bytes, so a changed picture gets a new address (no
// stale caches) and uploading the same one again does nothing.
//
// It uploads through the site's upload proxy (worker/index.js), which passes
// the request on to Cloudflare's R2 API, with a token that can edit R2
// (Account · Workers R2 Storage · Edit): in CLOUDFLARE_API_TOKEN, or added to
// requests to maps.cldellow.com by a proxy (as in a Claude Code cloud
// environment). MEDIA_UPLOAD names another address to upload through.

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, extname } from "node:path";
import { execFileSync } from "node:child_process";

export const PUBLIC = "https://chat-maps-r2.cldellow.com";
const UPLOAD = process.env.MEDIA_UPLOAD || "https://maps.cldellow.com/upload/";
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
    console.error("usage: node tools/media.mjs <folder> <file>...");
    process.exit(2);
  }
  for (const file of files) {
    const key = keyFor(folder, file, readFileSync(file));
    const url = `${PUBLIC}/${key}`;
    const there = curl(["-o", "/dev/null", "-I", "-w", "%{http_code}", url]) === "200";
    if (!there) upload(file, key);
    console.log(`${url}${there ? "  (already there)" : ""}`);
  }
}
