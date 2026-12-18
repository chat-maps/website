// The site as Cloudflare serves it, in dist/ (not in git: .gitignore): every
// file of the repo that's part of the site (.assetsignore lists those that
// aren't), plus the map page's code bundled into one file whose name is a hash
// of its contents (js/core/main.<hash>.js), which map.html is rewritten to load,
// and the workers that read map data the same way (js/core/gobworker.<hash>.js,
// js/core/goblinworker.<hash>.js for the goblin sidecar).
// _headers lets browsers keep those hashed files for good: a new build has new
// names, and map.html itself is checked on every visit, so a page never mixes
// code from two builds. Everything else is checked on every visit, as before.
// It also makes the SQL page (sql.html) cross-origin isolated: see below.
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

// The bundles sit in js/core/, beside the sources, so that a URL the code
// makes from import.meta.url still finds its file.
export const BUNDLE_DIR = "js/core";
const ENTRY = "js/main.js";
// The workers that read map data, each bundled on its own; data.js starts each
// with its `url`, which the build points at the bundle.
const WORKERS = [
  { entry: "js/core/gobworker.js", url: 'new URL("./gobworker.js", import.meta.url)' },
  { entry: "js/goblin/worker.js", url: 'new URL("../goblin/worker.js", import.meta.url)' },
];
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

  const common = {
    absWorkingDir: root, // so the paths it reports, and the hashes, don't depend on where it's run from
    bundle: true,
    format: "esm",
    minify: true,
    sourcemap: "linked",
    outdir: join(out, BUNDLE_DIR),
    metafile: true,
    logLevel: "warning",
  };
  const outputs = (result) => Object.keys(result.metafile.outputs).map((f) => relative(out, join(root, f)).split(sep).join("/"));

  // The workers first, so the page's bundle can be given their names: the
  // names are then part of the page bundle's contents, and so of its hash.
  const workerFiles = [];
  const names = [];
  for (const w of WORKERS) {
    const files = outputs(await esbuild({ ...common, entryPoints: [w.entry], entryNames: `${w.entry === WORKERS[0].entry ? "[name]" : "goblin[name]"}.[hash]` }));
    workerFiles.push(...files);
    names.push(files.find((f) => f.endsWith(".js")).slice(BUNDLE_DIR.length + 1));
  }
  const worker = `${BUNDLE_DIR}/${names[0]}`;
  const pointAtWorker = {
    name: "worker-name",
    setup(b) {
      b.onLoad({ filter: /[\\/]js[\\/]core[\\/]data\.js$/ }, async (args) => {
        let code = readFileSync(args.path, "utf8");
        WORKERS.forEach((w, i) => {
          if (code.split(w.url).length !== 2) throw new Error(`build: js/core/data.js should start its worker exactly once, as ${w.url}`);
          code = code.replace(w.url, `new URL("./${names[i]}", import.meta.url)`);
        });
        return { contents: code, loader: "js" };
      });
    },
  };
  const mainFiles = outputs(await esbuild({
    ...common,
    entryPoints: [ENTRY],
    splitting: true, // code loaded with import() stays out of the first download
    entryNames: "[name].[hash]",
    chunkNames: "chunk.[hash]",
    plugins: [pointAtWorker],
  }));
  const written = [...mainFiles, ...workerFiles];
  const main = mainFiles.find((f) => /\/main\.[A-Z0-9]+\.js$/.test(f));

  const page = join(out, PAGE);
  const html = readFileSync(page, "utf8");
  const tag = `<script type="module" src="${ENTRY}"></script>`;
  if (html.split(tag).length !== 2) throw new Error(`build: ${PAGE} should load ${ENTRY} exactly once, as ${tag}`);
  writeFileSync(page, html.replace(tag, `<script type="module" src="${main}"></script>`));

  // Each by its own path, so no source file matches by accident. (Cloudflare
  // takes at most 100 rules.)
  if (written.length > 90) throw new Error(`build: ${written.length} bundle files is too many for _headers`);
  writeFileSync(join(out, "_headers"), [
    "# Made by tools/build.mjs: these names change whenever their contents do.",
    ...written.flatMap((f) => [`/${f}`, "  Cache-Control: public, max-age=31536000, immutable"]),
    // The SQL page (sql.html) and its workers' scripts (js/sql/, and the name index's
    // decoders): cross-origin isolated, so its workers can share memory and one wait on
    // another (js/sql/db.js).
    ...["/sql", "/sql.html", "/js/sql/*", "/js/goblin/namesdecoder.js"].flatMap((p) => [p, "  Cross-Origin-Opener-Policy: same-origin", "  Cross-Origin-Embedder-Policy: require-corp"]),
    "",
  ].join("\n"));
  return { main, worker, written };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ? join(process.cwd(), process.argv[2]) : undefined;
  const { main, written } = await buildSite({ out });
  console.log(`dist: ${main} (${written.length} bundle files)`);
}
