import test from "node:test";
import { EXAMPLES } from "../js/sqlpage/examples.js";
import { READS, tryUrl } from "../js/sqlpage/help.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite, ignored, keepOld } from "../tools/build.mjs";

const root = new URL("..", import.meta.url).pathname;

// A small site in a temporary folder, shaped like the real one.
function site(files) {
  const dir = mkdtempSync(join(tmpdir(), "site-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const FILES = {
  ".assetsignore": "# comment\ntools/\npackage.json\n.assetsignore\n",
  "map.html": '<body>\n  <script type="module" src="js/main.js"></script>\n</body>\n',
  "index.html": "<p>home</p>\n",
  "js/main.js": 'import { go } from "./map/core/data.js";\ngo();\n',
  "js/map/core/data.js": 'export function go() { globalThis.worker = new URL("./gobworker.js", import.meta.url); globalThis.goblin = new URL("../../goblin/worker.js", import.meta.url); return import("./later.js"); }\n',
  "js/map/core/later.js": "export const later = 1;\n",
  "js/map/core/gobworker.js": 'import { filter } from "../../shared/filters.js";\nself.onmessage = (e) => postMessage(filter(e.data));\n',
  "js/shared/filters.js": "export const filter = (x) => x;\n",
  "js/goblin/worker.js": 'import { filter } from "../shared/filters.js";\nself.onmessage = (e) => postMessage(filter(e.data));\n',
  "tools/build.mjs": "// not served\n",
  "package.json": "{}\n",
};

test("the map page loads one hashed bundle, which _headers keeps for good", async () => {
  const dir = site(FILES);
  const out = join(dir, "dist");
  const { main, worker, written } = await buildSite({ root: dir, out });
  assert.match(main, /^js\/map\/main\.[A-Z0-9]+\.js$/);
  const html = readFileSync(join(out, "map.html"), "utf8");
  assert.ok(html.includes(`<script type="module" src="${main}"></script>`));
  assert.ok(!html.includes("js/main.js"));
  // import() code is its own file, not in the first download.
  assert.ok(written.some((f) => /^js\/map\/chunk\.[A-Z0-9]+\.js$/.test(f)));
  // The worker is bundled on its own, under its own hashed name, and the page's bundle starts that one.
  assert.match(worker, /^js\/map\/gobworker\.[A-Z0-9]+\.js$/);
  const workerCode = readFileSync(join(out, worker), "utf8");
  assert.ok(!/import\s*[{"]/.test(workerCode), "the worker imports nothing");
  assert.ok(readFileSync(join(out, main), "utf8").includes(`new URL("./${worker.split("/").pop()}",import.meta.url)`));
  // So is the goblin sidecar's.
  const goblin = written.find((f) => /^js\/map\/goblinworker\.[A-Z0-9]+\.js$/.test(f));
  assert.ok(goblin);
  assert.ok(readFileSync(join(out, main), "utf8").includes(`new URL("./${goblin.split("/").pop()}",import.meta.url)`));
  // Every bundle file is cached for good, and nothing else is.
  const rules = readFileSync(join(out, "_headers"), "utf8").split("\n").filter((l) => l.startsWith("/"));
  const match = (path) => rules.some((r) => new RegExp(`^${r.replace(/[.]/g, "\\.").replace("*", ".*")}$`).test(`/${path}`));
  for (const f of written) assert.ok(match(f), f);
  for (const f of ["map.html", "js/main.js", "js/map/core/data.js", "js/map/core/gobworker.js"]) assert.ok(!match(f), f);
});

test("a change to the code gives its bundle a new name; the same code, the same name", async () => {
  // Two checkouts in different folders, as two deploys are.
  const built = (files) => { const dir = site(files); return buildSite({ root: dir, out: join(dir, "dist") }); };
  const a = await built(FILES);
  const b = await built(FILES);
  const c = await built({ ...FILES, "js/map/core/data.js": FILES["js/map/core/data.js"].replace("return import", "globalThis.v = 1; return import") });
  assert.equal(a.main, b.main);
  assert.notEqual(a.main, c.main);
  assert.equal(a.worker, c.worker);
  // A change to the worker alone renames it, and so the page's bundle that names it.
  const d = await built({ ...FILES, "js/shared/filters.js": "export const filter = (x) => [x];\n" });
  assert.notEqual(a.worker, d.worker);
  assert.notEqual(a.main, d.main);
});

test("dist holds the site's files but those .assetsignore lists", async () => {
  const dir = site(FILES);
  const out = join(dir, "dist");
  await buildSite({ root: dir, out });
  for (const f of ["index.html", "map.html", "js/main.js", "js/map/core/data.js"]) assert.ok(existsSync(join(out, f)), f);
  for (const f of ["tools", "package.json", ".assetsignore", "dist"]) assert.ok(!existsSync(join(out, f)), f);
});

test("the real site builds, and leaves out what .assetsignore lists", async () => {
  const out = mkdtempSync(join(tmpdir(), "dist-"));
  const { main } = await buildSite({ root, out });
  assert.ok(existsSync(join(out, main)));
  assert.ok(readFileSync(join(out, "map.html"), "utf8").includes(`src="${main}"`));
  const skip = ignored(root);
  for (const f of ["tools/", "test/", "node_modules/", "worker/", "package.json", "wrangler.jsonc", "CLAUDE.md"]) {
    assert.ok(skip(f), f);
    assert.ok(!existsSync(join(out, f)), f);
  }
  for (const f of ["index.html", "about.html", "help.html", "blog.html", "css/app.css", "js/lib/tz-lookup.js"]) assert.ok(existsSync(join(out, f)), f);
  // The SQL help's text is in its HTML, for what runs no JavaScript.
  const help = readFileSync(join(out, "sql/help.html"), "utf8");
  for (const s of ['<section id="start"', 'id="budget"', 'href="/blog/furfle-cli"', 'href="#pois"', "within(geom"]) assert.ok(help.includes(s), s);
  assert.ok(!help.includes("<noscript>"));
  // (Its examples' links whole: each its query, as the page's own code has it.)
  const tries = [...help.matchAll(/href="([^"]*)" class="help-try"|class="help-try" href="([^"]*)"/g)].map((m) => (m[1] ?? m[2]).replaceAll("&amp;", "&"));
  const all = new Set([READS, ...EXAMPLES].map(tryUrl));
  assert.ok(tries.length > 20);
  for (const u of tries) assert.ok(all.has(u), u);
});

test("the SQL page loads its hashed bundle, which starts its workers' bundles (#793)", async () => {
  const dir = site({
    ...FILES,
    "sql.html": '<head>\n<link rel="stylesheet" href="/css/sql.css">\n</head>\n<body>\n<script type="module" src="/js/sqlpage/sql.js"></script>\n</body>\n',
    "js/sqlpage/sql.js": 'import { x } from "./params.js";\nnew Worker(new URL("../sqlwasm/reads.js", import.meta.url)); new Worker(new URL("../sqlwasm/db.js", import.meta.url)); x();\n',
    "css/sql.css": "body { margin: 0 }\n",
    "js/sqlpage/params.js": "export const x = () => 1;\n",
    "js/sqlwasm/reads.js": "postMessage(1);\n",
    "js/sqlwasm/db.js": 'postMessage(String(new URL("furfle_sql.wasm", import.meta.url)));\n',
    "js/sqlwasm/furfle_sql.wasm": "engine",
  });
  const out = join(dir, "dist");
  const { written } = await buildSite({ root: dir, out });
  const file = (re) => { const f = written.find((w) => re.test(w)); assert.ok(f, String(re)); return f; };
  const sql = file(/^js\/sqlpage\/sql\.[A-Z0-9]+\.js$/);
  assert.ok(readFileSync(join(out, "sql.html"), "utf8").includes(`<script type="module" src="/${sql}"></script>`));
  const code = (f) => readFileSync(join(out, f), "utf8");
  const reads = file(/^js\/sqlwasm\/reads\.[A-Z0-9]+\.js$/), rust = file(/^js\/sqlwasm\/db\.[A-Z0-9]+\.js$/), engine = file(/^js\/sqlwasm\/furfle_sql\.[A-Z0-9]{8}\.wasm$/);
  for (const f of [reads, rust]) assert.ok(code(sql).includes(`new URL("../sqlwasm/${f.split("/").pop()}",import.meta.url)`), f);
  assert.ok(code(rust).includes(`new URL("${engine.split("/").pop()}",import.meta.url)`));
  const css = file(/^css\/sql\.[A-Z0-9]{8}\.css$/);
  assert.equal(code(css), "body { margin: 0 }\n");
  // (Its stylesheet by its hashed name; what its workers load asked for with the page, #1002.)
  const html = code("sql.html");
  assert.ok(html.includes(`<link rel="stylesheet" href="/${css}">`) && !html.includes("/css/sql.css"));
  assert.deepEqual([...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]), [`/${reads}`, `/${rust}`]);
  assert.ok(!html.includes('rel="preload"'));
  // Kept for good, and the page and its workers cross-origin isolated.
  const headers = code("_headers");
  for (const f of [sql, css, reads, rust, engine]) assert.ok(headers.includes(`/${f}\n  Cache-Control: public, max-age=31536000, immutable`), f);
  for (const p of ["sql", "sql.html", "js/sqlwasm/*", "js/sqlpage/*"]) assert.ok(headers.includes(`/${p}\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp`));
});

test("a deploy keeps the files of those before it, so a page of theirs still loads (#1399)", async () => {
  const named = (v) => ["js/map/main", "js/map/gobworker"].map((f, i) => `${f}.${i ? "SAME0000" : String(v).padStart(8, "V")}.js`);
  const has = (out, f) => existsSync(join(out, f));
  // Each deployed over the last: `live` is the folder that's served.
  let live = null, down = new Set(), said = [];
  const fetchFn = async (url) => {
    const path = new URL(url).pathname.slice(1);
    if (down.has(path)) throw new Error("down");
    return live && has(live, path) ? new Response(readFileSync(join(live, path))) : new Response("", { status: 404 });
  };
  const deploy = async (v) => {
    const written = [...named(v), `${named(v)[0]}.map`], out = site(Object.fromEntries(written.map((f) => [f, `${v}`])));
    await keepOld({ out, written, from: "https://site", fetchFn, wait: 0, say: (s) => said.push(s) });
    return (live = out);
  };
  for (let v = 1; v <= 12; v++) await deploy(v);
  // The last ten's; no older, nor their source maps; this one's own not written over.
  for (let v = 3; v <= 12; v++) assert.ok(has(live, named(v)[0]), `${v}`);
  assert.ok(!has(live, named(2)[0]) && !has(live, `${named(11)[0]}.map`) && has(live, `${named(12)[0]}.map`));
  assert.equal(readFileSync(join(live, named(11)[0]), "utf8"), "11");
  assert.equal(readFileSync(join(live, named(12)[1]), "utf8"), "12");
  // Deployed again with the same files: none's pushed out.
  await deploy(12);
  assert.ok(has(live, named(3)[0]));
  assert.deepEqual(said, []);
  // One that can't be had is left out, and said; without the list, all are. It's built all the same.
  down = new Set([named(5)[0]]);
  await deploy(13);
  assert.ok(!has(live, named(5)[0]) && has(live, named(6)[0]) && has(live, named(13)[0]));
  assert.match(said.join(), /VVVVVVV5\.js, of an earlier deploy, is left out: down$/);
  down = new Set(["deploys.json"]);
  await deploy(14);
  assert.ok(has(live, named(14)[0]) && !has(live, named(13)[0]));
  assert.match(said.at(-1), /the last deploys' files are left out: down/);
  // A list with a path that isn't a hashed file's: not asked for.
  live = site({ "deploys.json": JSON.stringify([["../../x.ABCDEFGH.js", "js/../../x.ABCDEFGH.js", "map.html"]]) });
  down = new Set();
  said = [];
  await deploy(15);
  assert.deepEqual(said, []);
});
