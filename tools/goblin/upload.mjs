// Uploads a goblin sidecar (tools/goblin/build.mjs) through the site's upload proxy
// (worker/index.js), to files.furfle.com/site/goblin/<name>/.
//   node tools/goblin/upload.mjs OUTDIR NAME
// The token: CLOUDFLARE_API_TOKEN, or added by a proxy, as for tools/media.mjs.
import { readFile, readdir } from "node:fs/promises";

const [dir, name] = process.argv.slice(2);
const UPLOAD = process.env.MEDIA_UPLOAD || "https://www.furfle.com/upload/";
const auth = `Bearer ${process.env.CLOUDFLARE_API_TOKEN || "from-proxy"}`;
const files = [...(await readdir(`${dir}/tiles`)).map((f) => `tiles/${f}`), "index.json"]; // the index last
let done = 0;

async function put(file) {
  const body = await readFile(`${dir}/${file}`);
  const type = file.endsWith(".json") ? "application/json" : "application/gzip";
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${UPLOAD}goblin/${name}/${file}`, { method: "PUT", headers: { authorization: auth, "content-type": type }, body });
    if (res.ok) break;
    if (attempt === 4) throw new Error(`${file}: HTTP ${res.status} ${await res.text()}`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
  if (++done % 100 === 0) console.log(`${done}/${files.length}`);
}

const tiles = files.slice(0, -1);
let next = 0;
await Promise.all(Array.from({ length: 8 }, async () => { while (next < tiles.length) await put(tiles[next++]); }));
await put("index.json");
console.log(`uploaded ${files.length} files to https://files.furfle.com/site/goblin/${name}/`);
