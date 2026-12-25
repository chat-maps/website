// The site as Cloudflare serves it, in dist/ (not in git: .gitignore): every
// file of the repo that's part of the site (.assetsignore lists those that
// aren't), plus the map page's code bundled into one file whose name is a hash
// of its contents (js/map/main.<hash>.js), which map.html is rewritten to load,
// and the workers that read map data the same way (js/map/gobworker.<hash>.js,
// js/map/goblinworker.<hash>.js for the goblin sidecar).
// _headers lets browsers keep those hashed files for good: a new build has new
// names, and map.html itself is checked on every visit, so a page never mixes
// code from two builds. Everything else is checked on every visit, as before.
// The SQL page (sql.html) the same way (#793): its code (js/sqlpage/sql.<hash>.js), its two
// workers (js/sql/reader.<hash>.js, js/sql/db.<hash>.js), the name index's decoders
// (js/goblin/namesdecoder.<hash>.js, beside the zstd wasm it loads) and the map data's tile
// scanners (js/goblin/tilescanner.<hash>.js, #999), each one file.
// It also makes the SQL page cross-origin isolated: see below.
//
// Runs after deps.mjs, from `npm ci` / `npm install` (package.json
// "postinstall"), so the Cloudflare build has it; `npm run build` reruns it.
// The sources still run unbundled (`npm run serve`, the tests): no build
// needed while working.
//
//   node tools/build.mjs [out]      (default dist/)

import { build as esbuild } from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// The bundles sit in js/map/, one folder below js/ as the sources there are, so that a URL
// the code makes from import.meta.url still finds its file (../goblin/zstddec.wasm).
export const BUNDLE_DIR = "js/map";
const ENTRY = "js/main.js";
// The workers that read map data, each bundled on its own; data.js starts each
// with its `url`, which the build points at the bundle.
const WORKERS = [
  { entry: "js/map/core/gobworker.js", url: 'new URL("./gobworker.js", import.meta.url)' },
  { entry: "js/goblin/worker.js", url: 'new URL("../../goblin/worker.js", import.meta.url)' },
];
const PAGE = "map.html";
// The SQL page's bundles, in the order built: each worker before the code that starts it
// (`starts`: the file and the URL it starts it by, as written, which the build points at the
// worker's bundle, from where that bundle sits). Each sits in its entry's folder: the
// URLs the code makes from import.meta.url (the zstd wasm, ../goblin/zstddec.wasm from
// js/sql/) still find their files.
const SQL_PAGE = "sql.html";
const SQL = [
  { entry: "js/goblin/namesdecoder.js" },
  { entry: "js/goblin/tilescanner.js" },
  { entry: "js/sql/reader.js", starts: [["js/goblin/namesdecode.js", 'new URL("namesdecoder.js", import.meta.url)', "js/goblin/namesdecoder.js"], ["js/goblin/tilescan.js", 'new URL("tilescanner.js", import.meta.url)', "js/goblin/tilescanner.js"]] },
  { entry: "js/sql/db.js" },
  { entry: "js/sqlpage/sql.js", starts: [["js/sqlpage/sql.js", 'new URL("../sql/reader.js", import.meta.url)', "js/sql/reader.js"], ["js/sqlpage/sql.js", 'new URL("../sql/db.js", import.meta.url)', "js/sql/db.js"]] },
];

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
      b.onLoad({ filter: /[\\/]js[\\/]map[\\/]core[\\/]data\.js$/ }, async (args) => {
        let code = readFileSync(args.path, "utf8");
        WORKERS.forEach((w, i) => {
          if (code.split(w.url).length !== 2) throw new Error(`build: js/map/core/data.js should start its worker exactly once, as ${w.url}`);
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
  const sqlFiles = existsSync(join(root, SQL_PAGE)) ? await buildSql(common, out, outputs) : [];
  const written = [...mainFiles, ...workerFiles, ...sqlFiles];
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
    // The SQL page (sql.html), its scripts (js/sqlpage/) and its workers' (js/sql/, and the name index's
    // decoders): cross-origin isolated, so its workers can share memory and one wait on
    // another (js/sql/db.js).
    ...["/sql", "/sql.html", "/js/sql/*", "/js/sqlpage/*", "/js/goblin/namesdecoder.js", "/js/goblin/tilescanner.js", ...sqlFiles.filter((f) => f.startsWith("js/goblin/namesdecoder.") || f.startsWith("js/goblin/tilescanner.")).map((f) => `/${f}`)].flatMap((p) => [p, "  Cross-Origin-Opener-Policy: same-origin", "  Cross-Origin-Embedder-Policy: require-corp"]),
    "",
  ].join("\n"));
  return { main, worker, written };
}

// The SQL page's bundles (SQL), and sql.html made to load its; the files written.
async function buildSql(common, out, outputs) {
  const root = common.absWorkingDir, made = {}, files = [];
  for (const b of SQL) {
    const dir = b.entry.slice(0, b.entry.lastIndexOf("/"));
    const starts = b.starts || [];
    const pointAtWorkers = {
      name: "sql-worker-names",
      setup(p) {
        p.onLoad({ filter: /\.js$/ }, async (args) => {
          const path = relative(root, args.path).split(sep).join("/");
          const mine = starts.filter(([f]) => f === path);
          if (!mine.length) return undefined;
          let code = readFileSync(args.path, "utf8");
          for (const [, url, worker] of mine) {
            if (code.split(url).length !== 2) throw new Error(`build: ${path} should start its worker exactly once, as ${url}`);
            // (From the bundle's folder, where import.meta.url then is.)
            const to = relative(dir, made[worker]).split(sep).join("/");
            code = code.replace(url, `new URL("${to.startsWith(".") ? to : `./${to}`}", import.meta.url)`);
          }
          return { contents: code, loader: "js" };
        });
      },
    };
    const got = outputs(await esbuild({ ...common, outdir: join(out, dir), entryPoints: [b.entry], entryNames: "[name].[hash]", external: ["https://*"], plugins: [pointAtWorkers] }));
    made[b.entry] = got.find((f) => f.endsWith(".js"));
    files.push(...got);
  }
  const page = join(out, SQL_PAGE);
  const html = readFileSync(page, "utf8");
  const tag = '<script type="module" src="/js/sqlpage/sql.js"></script>';
  if (html.split(tag).length !== 2) throw new Error(`build: ${SQL_PAGE} should load js/sqlpage/sql.js exactly once, as ${tag}`);
  writeFileSync(page, html.replace(tag, `<script type="module" src="/${made["js/sqlpage/sql.js"]}"></script>`));
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ? join(process.cwd(), process.argv[2]) : undefined;
  const { main, written } = await buildSite({ out });
  console.log(`dist: ${main} (${written.length} bundle files)`);
}
