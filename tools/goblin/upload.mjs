// Uploads a goblin sidecar (tools/goblin/build.mjs) through the site's upload proxy
// (worker/index.js), to files.furfle.com/site/goblin/<name>/.
//   node tools/goblin/upload.mjs OUTDIR NAME   [UPLOAD_RATE: files a second, default 3]
// Cloudflare's API takes 1,200 requests in 5 minutes from one user, then none for 5
// minutes (HTTP 429): so at most UPLOAD_RATE a second, and a 429 waited out. The files
// done are listed in OUTDIR/.uploaded-NAME: run it again and it carries on from there.
// The token: CLOUDFLARE_API_TOKEN, or added by a proxy, as for tools/media.mjs.
import { readdir } from "node:fs/promises";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const [dir, name] = process.argv.slice(2);
const UPLOAD = process.env.MEDIA_UPLOAD || "https://www.furfle.com/upload/";
// curl, not fetch: it goes through the environment's proxy, which may add the token.
const auth = process.env.CLOUDFLARE_API_TOKEN ? ["-H", `Authorization: Bearer ${process.env.CLOUDFLARE_API_TOKEN}`] : ["-H", "Authorization: Bearer from-proxy"];
// Never over one already there: files.furfle.com's cache keeps what it served
// (per origin), so a name stands for one build. Upload a new build as a new name.
// (Asked at an address of its own: the cache keeps a 404 too, for a year, and
// the index at its own address would stay "not found" after the upload.)
const probe = await run("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", `https://files.furfle.com/site/goblin/${name}/index.json?probe=${Date.now()}`]);
if (probe.stdout === "200" && !process.env.OVERWRITE) throw new Error(`goblin/${name} is already uploaded: use a new name`);
// Every file (tiles/*, or the packed tiles.pack or tiles.N.pack parts), the index last.
const files = [...(await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => `${e.parentPath.slice(dir.length).replace(/^\/?/, "")}${e.parentPath === dir ? "" : "/"}${e.name}`).filter((f) => f !== "index.json" && !f.split("/").some((p) => p.startsWith("."))), "index.json"];
const LOG = `${dir}/.uploaded-${name}`;
const uploaded = new Set(existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean) : []);
if (uploaded.size) console.log(`${uploaded.size} uploaded before (${LOG}): carrying on`);
let done = uploaded.size;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RATE = Number(process.env.UPLOAD_RATE) || 3;
let slot = 0, hold = 0; // (when the next request may start; until when a 429 holds them all)
async function paced() {
  const now = Date.now(), at = Math.max(now, slot);
  slot = at + 1000 / RATE;
  if (at > now) await sleep(at - now);
  while (Date.now() < hold) await sleep(hold - Date.now());
}

async function put(file) {
  const type = file.endsWith(".json") ? "application/json" : file.endsWith(".gz") ? "application/gzip" : "application/octet-stream";
  if (uploaded.has(file)) return;
  for (let attempt = 1, limited = 0; ; attempt++) {
    await paced();
    const { stdout } = await run("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-X", "PUT", ...auth, "-H", `content-type: ${type}`, "--data-binary", `@${dir}/${file}`, `${UPLOAD}goblin/${name}/${file}`]).catch((e) => ({ stdout: String(e.code) }));
    if (stdout === "200") break;
    if (stdout === "429" && ++limited <= 10) {
      console.log(`${file}: HTTP 429 (Cloudflare's API limit), waiting a minute`);
      hold = Math.max(hold, Date.now() + 60000);
      attempt--;
      continue;
    }
    if (attempt === 4) throw new Error(`${file}: HTTP ${stdout}`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
  appendFileSync(LOG, file + "\n");
  if (++done % 100 === 0) console.log(`${done}/${files.length}`);
}

const tiles = files.slice(0, -1);
let next = 0;
await Promise.all(Array.from({ length: 8 }, async () => { while (next < tiles.length) await put(tiles[next++]); }));
await put("index.json");
console.log(`uploaded ${files.length} files to https://files.furfle.com/site/goblin/${name}/`);
