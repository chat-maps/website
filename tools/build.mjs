// The site as Cloudflare serves it, in dist/ (not in git: .gitignore): every
// file of the repo that's part of the site (.assetsignore lists those that
// aren't), plus the map page's code bundled into one file whose name is a hash
// of its contents (js/core/main.<hash>.js), which map.html is rewritten to load.
// _headers lets browsers keep those hashed files for good: a new build has new
// names, and map.html itself is checked on every visit, so a page never mixes
// code from two builds. Everything else is checked on every visit, as before.
//
// Runs after deps.mjs, from `npm ci` / `npm install` (package.json
// "postinstall"), so the Cloudflare build has it; `npm run build` reruns it.
// The sources still run unbundled (`npm run serve`, the tests): no build
// needed while working.
//
//   node tools/build.mjs [out]      (default dist/)

import { build as esbuild } from "esbuild";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// The bundle sits in js/core/, beside the sources, so that the URLs the code
// makes from import.meta.url (data.js: new URL("./gobworker.js", import.meta.url))
// still find their files.
export const BUNDLE_DIR = "js/core";
const ENTRY = "js/main.js";
const PAGE = "map.html";

// .assetsignore's patterns, the few forms it uses: "dir/", "path", "# comment".
export function ignored(root) {
  const lines = readFileSync(join(root, ".assetsignore"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  return (path) => lines.some((p) => (p.endsWith("/") ? path === p.slice(0, -1) || path.startsWith(p) : path === p));
}

/** Builds the site into `out`; returns the bundle's served path and the files it wrote. */
export async function buildSite({ root = ROOT, out = join(root, "dist") } = {}) {
  rmSync(out, { recursive: true, force: true });
  const skip = ignored(root);
  const outRel = relative(root, out).split(sep).join("/");
  const copy = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (path === outRel || e.name === ".git" || skip(e.isDirectory() ? `${path}/` : path) || skip(path)) continue;
      if (e.isDirectory()) copy(path);
      else { mkdirSync(join(out, dir), { recursive: true }); cpSync(join(root, path), join(out, path)); }
    }
  };
  copy("");

  const result = await esbuild({
    absWorkingDir: root, // so the paths it reports, and the hashes, don't depend on where it's run from
    entryPoints: [ENTRY],
    bundle: true,
    splitting: true, // code loaded with import() stays out of the first download
    format: "esm",
    minify: true,
    sourcemap: "linked",
    entryNames: "[name].[hash]",
    chunkNames: "chunk.[hash]",
    outdir: join(out, BUNDLE_DIR),
    metafile: true,
    logLevel: "warning",
  });
  const written = Object.keys(result.metafile.outputs).map((f) => relative(out, join(root, f)).split(sep).join("/"));
  const main = written.find((f) => /\/main\.[A-Z0-9]+\.js$/.test(f));

  const page = join(out, PAGE);
  const html = readFileSync(page, "utf8");
  const tag = `<script type="module" src="${ENTRY}"></script>`;
  if (html.split(tag).length !== 2) throw new Error(`build: ${PAGE} should load ${ENTRY} exactly once, as ${tag}`);
  writeFileSync(page, html.replace(tag, `<script type="module" src="${main}"></script>`));

  writeFileSync(join(out, "_headers"), [
    "# Made by tools/build.mjs: these names change whenever their contents do.",
    ...["main", "chunk"].flatMap((n) => [`/${BUNDLE_DIR}/${n}.*`, "  Cache-Control: public, max-age=31536000, immutable"]),
    "",
  ].join("\n"));
  return { main, written };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ? join(process.cwd(), process.argv[2]) : undefined;
  const { main, written } = await buildSite({ out });
  console.log(`dist: ${main} (${written.length} bundle files)`);
}
