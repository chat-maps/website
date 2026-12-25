import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite, ignored } from "../tools/build.mjs";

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
});

test("the SQL page loads its hashed bundle, which starts its workers' bundles (#793)", async () => {
  const dir = site({
    ...FILES,
    "sql.html": '<head>\n<link rel="stylesheet" href="/css/sql.css">\n</head>\n<body>\n<script type="module" src="/js/sqlpage/sql.js"></script>\n</body>\n',
    "js/sqlpage/sql.js": 'import { x } from "../sql/tables.js";\nnew Worker(new URL("../sql/reader.js", import.meta.url), { type: "module" }); new Worker(new URL("../sql/db.js", import.meta.url), { type: "module" }); new Worker(new URL("../sqlwasm/reads.js", import.meta.url)); new Worker(new URL("../sqlwasm/db.js", import.meta.url)); x();\n',
    "css/sql.css": "body { margin: 0 }\n",
    "js/goblin/zstddec.wasm": "wasm",
    "js/sql/tables.js": "export const x = () => 1;\n",
    "js/sql/reader.js": 'import { pool } from "../goblin/namesdecode.js";\npool();\n',
    "js/sql/db.js": 'import sqlite from "https://cdn.example/dist/index.mjs";\nimport { x } from "./tables.js";\nsqlite(x);\n',
    "js/sqlwasm/reads.js": "postMessage(1);\n",
    "js/sqlwasm/db.js": 'postMessage(String(new URL("furfle_sql.wasm", import.meta.url)));\n',
    "js/sqlwasm/furfle_sql.wasm": "engine",
    "js/goblin/namesdecode.js": 'export const pool = () => new Worker(new URL("namesdecoder.js", import.meta.url), { type: "module" });\n',
    "js/goblin/namesdecoder.js": 'const wasm = new URL("zstddec.wasm", import.meta.url);\nself.onmessage = () => postMessage(String(wasm));\n',
  });
  const out = join(dir, "dist");
  const { written } = await buildSite({ root: dir, out });
  const file = (re) => { const f = written.find((w) => re.test(w)); assert.ok(f, String(re)); return f; };
  const sql = file(/^js\/sqlpage\/sql\.[A-Z0-9]+\.js$/), reader = file(/^js\/sql\/reader\.[A-Z0-9]+\.js$/), db = file(/^js\/sql\/db\.[A-Z0-9]+\.js$/), dec = file(/^js\/goblin\/namesdecoder\.[A-Z0-9]+\.js$/);
  assert.ok(readFileSync(join(out, "sql.html"), "utf8").includes(`<script type="module" src="/${sql}"></script>`));
  const code = (f) => readFileSync(join(out, f), "utf8");
  assert.ok(code(sql).includes(`new URL("../sql/${reader.split("/").pop()}",import.meta.url)`));
  assert.ok(code(sql).includes(`new URL("../sql/${db.split("/").pop()}",import.meta.url)`));
  assert.ok(code(reader).includes(`new URL("../goblin/${dec.split("/").pop()}",import.meta.url)`));
  // The Rust engine's (?engine=rust), and its wasm.
  const reads = file(/^js\/sqlwasm\/reads\.[A-Z0-9]+\.js$/), rust = file(/^js\/sqlwasm\/db\.[A-Z0-9]+\.js$/), engine = file(/^js\/sqlwasm\/furfle_sql\.[A-Z0-9]{8}\.wasm$/);
  for (const f of [reads, rust]) assert.ok(code(sql).includes(`new URL("../sqlwasm/${f.split("/").pop()}",import.meta.url)`), f);
  assert.ok(code(rust).includes(`new URL("${engine.split("/").pop()}",import.meta.url)`));
  // (The decoder beside its wasm; SQLite from its CDN, not bundled.)
  const css = file(/^css\/sql\.[A-Z0-9]{8}\.css$/), zstd = file(/^js\/goblin\/zstddec\.[A-Z0-9]{8}\.wasm$/);
  assert.ok(code(dec).includes(`new URL("${zstd.split("/").pop()}",import.meta.url)`));
  assert.equal(code(css), "body { margin: 0 }\n");
  assert.equal(code(zstd), "wasm");
  // (Its stylesheet by its hashed name; what its workers load asked for with the page, #1002.)
  const html = code("sql.html");
  assert.ok(html.includes(`<link rel="stylesheet" href="/${css}">`) && !html.includes("/css/sql.css"));
  for (const f of [reader, db, dec]) assert.ok(html.includes(`<link rel="modulepreload" href="/${f}">`), f);
  for (const u of [`/${zstd}`, "https://cdn.example/dist/sqlite3.wasm"]) assert.ok(html.includes(`<link rel="preload" as="fetch" crossorigin href="${u}">`), u);
  assert.ok(code(db).includes("https://cdn.example/dist/index.mjs"));
  // Kept for good, and the decoder's bundle cross-origin isolated as the rest of js/sql/.
  const headers = code("_headers");
  for (const f of [sql, reader, db, dec, css, zstd]) assert.ok(headers.includes(`/${f}\n  Cache-Control: public, max-age=31536000, immutable`), f);
  assert.ok(headers.includes(`/${dec}\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp`));
});
