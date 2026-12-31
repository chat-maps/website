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
// workers (js/sqlwasm/reads.<hash>.js, js/sqlwasm/db.<hash>.js), each one file. Its
// stylesheet and engine (js/sqlwasm/furfle_sql.<hash>.wasm) have hashed names too, and
// sql.html says early what its workers will load (#1002).
// It also makes the SQL page cross-origin isolated: see below.
//
// Cloudflare's build of main has the last deploys' hashed files too (keepOld), copied from the
// site: for a while after a deploy some visitors are given the page before it, whose files
// would be gone (#1399).
//
// Runs after deps.mjs, from `npm ci` / `npm install` (package.json
// "postinstall"), so the Cloudflare build has it; `npm run build` reruns it.
// The sources still run unbundled (`npm run serve`, the tests): no build
// needed while working.
//
//   node tools/build.mjs [out]      (default dist/)

import { build as esbuild } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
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
// URLs the code makes from import.meta.url still find their files.
const SQL_PAGE = "sql.html";
const SQL = [
  { entry: "js/sqlwasm/reads.js" },
  { entry: "js/sqlwasm/db.js" },
  { entry: "js/sqlpage/sql.js", starts: [["js/sqlpage/sql.js", 'new URL("../sqlwasm/reads.js", import.meta.url)', "js/sqlwasm/reads.js"], ["js/sqlpage/sql.js", 'new URL("../sqlwasm/db.js", import.meta.url)', "js/sqlwasm/db.js"]] },
  // (Play, a prototype: play.html, the same engine under a program.)
  { entry: "js/play/play.js", page: "play.html", starts: [["js/play/sql.js", 'new URL("../sqlwasm/reads.js", import.meta.url)', "js/sqlwasm/reads.js"], ["js/play/sql.js", 'new URL("../sqlwasm/db.js", import.meta.url)', "js/sqlwasm/db.js"]] },
];
// Files it loads as they are, each copied to a name with its hash: the page or bundles name that.
const SQL_CSS = "css/sql.css";
// The engine (tools/sql-rs), where engine.mjs or wasm.sh there has put it.
const ENGINE = "js/sqlwasm/furfle_sql.wasm";

// .assetsignore's patterns, the few forms it uses: "dir/", "path", "# comment".
export function ignored(root) {
  const lines = readFileSync(join(root, ".assetsignore"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  return (path) => lines.some((p) => (p.endsWith("/") ? path === p.slice(0, -1) || path.startsWith(p) : path === p));
}

/** The commit in `root`: its day (UTC) and hash, 20261226-69180b7; null outside git. The pages'
 *  scripts have it as data-version (js/pages/provenance.js), not the bundles: their names, and so
 *  browsers' copies, last while their code does. */
export function versionOf(root) {
  try {
    return execFileSync("git", ["show", "-s", "--abbrev=7", "--date=format-local:%Y%m%d", "--format=%cd-%h"], { cwd: root, env: { ...process.env, TZ: "UTC" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { return null; }
}
const scriptTag = (src, version) => `<script type="module"${version ? ` data-version="${version}"` : ""} src="${src}"></script>`;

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
  writeFileSync(page, html.replace(tag, scriptTag(main, versionOf(root))));

  // Each by its own path, so no source file matches by accident. (Cloudflare
  // takes at most 100 rules.)
  if (written.length > 90) throw new Error(`build: ${written.length} bundle files is too many for _headers`);
  writeFileSync(join(out, "_headers"), [
    "# Made by tools/build.mjs: these names change whenever their contents do.",
    ...written.flatMap((f) => [`/${f}`, "  Cache-Control: public, max-age=31536000, immutable"]),
    // The SQL page (sql.html), its scripts (js/sqlpage/) and its workers' (js/sqlwasm/):
    // cross-origin isolated, so its workers can share memory and one wait on another
    // (js/sqlwasm/db.js).
    ...["/sql", "/sql.html", "/js/sqlwasm/*", "/js/sqlpage/*", "/play", "/play.html", "/js/play/*"].flatMap((p) => [p, "  Cross-Origin-Opener-Policy: same-origin", "  Cross-Origin-Embedder-Policy: require-corp"]),
    "",
  ].join("\n"));
  return { main, worker, written };
}

// The SQL page's bundles (SQL), and sql.html made to load its; the files written.
async function buildSql(common, out, outputs) {
  const root = common.absWorkingDir, made = {}, files = [];
  const hashed = (path) => {
    const bytes = readFileSync(join(root, path)), dot = path.lastIndexOf(".");
    const to = `${path.slice(0, dot)}.${createHash("sha256").update(bytes).digest("hex").slice(0, 8).toUpperCase()}${path.slice(dot)}`;
    writeFileSync(join(out, to), bytes);
    files.push(to);
    return to;
  };
  const css = hashed(SQL_CSS), engine = existsSync(join(root, ENGINE)) ? hashed(ENGINE) : ENGINE, nameOf = (path) => path.split("/").pop();
  for (const b of SQL.filter((b) => !b.page || existsSync(join(root, b.page)))) {
    const dir = b.entry.slice(0, b.entry.lastIndexOf("/"));
    const starts = b.starts || [];
    const pointAtWorkers = {
      name: "sql-worker-names",
      setup(p) {
        p.onLoad({ filter: /\.js$/ }, async (args) => {
          const path = relative(root, args.path).split(sep).join("/");
          const mine = starts.filter(([f]) => f === path);
          let code = readFileSync(args.path, "utf8");
          const [wasm, hashedWasm] = [ENGINE, engine].map((f) => `${nameOf(f)}", import.meta.url)`);
          if (!mine.length && !code.includes(wasm)) return undefined;
          code = code.replaceAll(wasm, hashedWasm);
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
  for (const { page, entry } of SQL.filter((b) => b.page && made[b.entry])) {
    const tag = `<script type="module" src="/${entry}"></script>`, html = readFileSync(join(out, page), "utf8");
    if (html.split(tag).length !== 2) throw new Error(`build: ${page} should load ${entry} exactly once, as ${tag}`);
    writeFileSync(join(out, page), html.replace(tag, scriptTag(`/${made[entry]}`, versionOf(root))));
  }
  const page = join(out, SQL_PAGE);
  const html = readFileSync(page, "utf8");
  const tag = '<script type="module" src="/js/sqlpage/sql.js"></script>';
  if (html.split(tag).length !== 2) throw new Error(`build: ${SQL_PAGE} should load js/sqlpage/sql.js exactly once, as ${tag}`);
  const sheet = `<link rel="stylesheet" href="/${SQL_CSS}">`;
  if (html.split(sheet).length !== 2) throw new Error(`build: ${SQL_PAGE} should load ${SQL_CSS} exactly once, as ${sheet}`);
  // What its workers will load, asked for with the page, not once its code has run: their
  // code. (Not the engine's wasm: Safari downloads one still on its way again, 1.7 MB, to
  // save others about 60 ms.)
  const early = ["js/sqlwasm/reads.js", "js/sqlwasm/db.js"].map((f) => `<link rel="modulepreload" href="/${made[f]}">`);
  writeFileSync(page, html.replace(tag, scriptTag(`/${made["js/sqlpage/sql.js"]}`, versionOf(root)))
    .replace(sheet, [...early, `<link rel="stylesheet" href="/${css}">`].join("\n")));
  return files;
}

const SITE = "https://www.furfle.com";
/** Each of the last deploys' hashed files, this one's first: [[path, …], …]. */
const DEPLOYS = "deploys.json";
// (How many: a deploy's are 6 MB at most, and most share some.)
const KEPT = 10;
const HASHED = /^(?:js|css)(?:\/[a-z0-9_-]+)*\/[a-zA-Z0-9_-]+\.[A-Z0-9]{8}\.(?:js|css|wasm)$/;

/** Puts the files of the deploys before this one, as `from` (the site) has them, in `out` beside its
 *  own (`written`), and the list of them all for the next. One that can't be had is left out, and
 *  said: the deploy matters more. Returns the paths it copied. */
export async function keepOld({ out, written, from = SITE, fetchFn = fetch, wait = 1000, say = console.warn }) {
  // (null: there's none.)
  const get = async (path) => {
    for (let n = 1; ; n++) {
      try {
        const res = await fetchFn(`${from}/${path}`, { signal: AbortSignal.timeout(30000) });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
      } catch (e) {
        if (n === 3) throw e;
        await new Promise((ok) => setTimeout(ok, wait * n));
      }
    }
  };
  const mine = written.filter((f) => HASHED.test(f)).sort();
  let old = [];
  try {
    const list = JSON.parse(await get(DEPLOYS) ?? "[]");
    // (One with the same files as this: this.)
    old = list.map((files) => files.filter((f) => HASHED.test(f))).filter((files) => files.join() !== mine.join()).slice(0, KEPT - 1);
  } catch (e) { say(`build: the last deploys' files are left out: ${e.message}`); }
  const had = new Set(mine), todo = [...new Set(old.flat())].filter((f) => !had.has(f)), copied = [];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let f; (f = todo.pop());) {
      let bytes = null, why = "not there";
      try { bytes = await get(f); } catch (e) { why = e.message; }
      if (!bytes) { say(`build: ${f}, of an earlier deploy, is left out: ${why}`); continue; }
      mkdirSync(dirname(join(out, f)), { recursive: true });
      writeFileSync(join(out, f), bytes);
      had.add(f);
      copied.push(f);
    }
  }));
  const all = [mine, ...old.map((files) => files.filter((f) => had.has(f))).filter((files) => files.length)];
  writeFileSync(join(out, DEPLOYS), JSON.stringify(all));
  return copied;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ? join(process.cwd(), process.argv[2]) : undefined;
  const { main, written } = await buildSite({ out });
  console.log(`dist: ${main} (${written.length} bundle files)`);
  if (process.env.WORKERS_CI && process.env.WORKERS_CI_BRANCH === "main") {
    const copied = await keepOld({ out: out ?? join(ROOT, "dist"), written });
    console.log(`dist: ${copied.length} files of earlier deploys kept`);
  }
}
