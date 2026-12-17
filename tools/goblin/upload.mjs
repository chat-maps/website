// Uploads a goblin sidecar (tools/goblin/build.mjs) through the site's upload proxy
// (worker/index.js), to files.furfle.com/site/goblin/<name>/.
//   node tools/goblin/upload.mjs OUTDIR NAME   [UPLOADS: at once, default 32]
// The token: CLOUDFLARE_API_TOKEN, or added by a proxy, as for tools/media.mjs.
import { readdir } from "node:fs/promises";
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
const files = [...(await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => `${e.parentPath.slice(dir.length).replace(/^\/?/, "")}${e.parentPath === dir ? "" : "/"}${e.name}`).filter((f) => f !== "index.json"), "index.json"];
let done = 0;

async function put(file) {
  const type = file.endsWith(".json") ? "application/json" : file.endsWith(".gz") ? "application/gzip" : "application/octet-stream";
  for (let attempt = 1; ; attempt++) {
    const { stdout } = await run("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-X", "PUT", ...auth, "-H", `content-type: ${type}`, "--data-binary", `@${dir}/${file}`, `${UPLOAD}goblin/${name}/${file}`]).catch((e) => ({ stdout: String(e.code) }));
    if (stdout === "200") break;
    if (attempt === 4) throw new Error(`${file}: HTTP ${stdout}`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
  if (++done % 100 === 0) console.log(`${done}/${files.length}`);
}

const tiles = files.slice(0, -1);
let next = 0;
// (Each a curl of its own, ~1 s for a 4 MB part mostly in its connection and the proxy:
// 8 at once was ~30 MB/s, for the planet's packs.)
const UPLOADS = Math.max(1, Number(process.env.UPLOADS) || 32);
await Promise.all(Array.from({ length: UPLOADS }, async () => { while (next < tiles.length) await put(tiles[next++]); }));
await put("index.json");
console.log(`uploaded ${files.length} files to https://files.furfle.com/site/goblin/${name}/`);
