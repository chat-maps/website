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
  "js/main.js": 'import { go } from "./core/data.js";\ngo();\n',
  "js/core/data.js": 'export function go() { globalThis.worker = new URL("./gobworker.js", import.meta.url); globalThis.goblin = new URL("../goblin/worker.js", import.meta.url); return import("./later.js"); }\n',
  "js/core/later.js": "export const later = 1;\n",
  "js/core/gobworker.js": 'import { filter } from "./filters.js";\nself.onmessage = (e) => postMessage(filter(e.data));\n',
  "js/core/filters.js": "export const filter = (x) => x;\n",
  "js/goblin/worker.js": 'import { filter } from "../core/filters.js";\nself.onmessage = (e) => postMessage(filter(e.data));\n',
  "tools/build.mjs": "// not served\n",
  "package.json": "{}\n",
};

test("the map page loads one hashed bundle, which _headers keeps for good", async () => {
  const dir = site(FILES);
  const out = join(dir, "dist");
  const { main, worker, written } = await buildSite({ root: dir, out });
  assert.match(main, /^js\/core\/main\.[A-Z0-9]+\.js$/);
  const html = readFileSync(join(out, "map.html"), "utf8");
  assert.ok(html.includes(`<script type="module" src="${main}"></script>`));
  assert.ok(!html.includes("js/main.js"));
  // import() code is its own file, not in the first download.
  assert.ok(written.some((f) => /^js\/core\/chunk\.[A-Z0-9]+\.js$/.test(f)));
  // The worker is bundled on its own, under its own hashed name, and the page's bundle starts that one.
  assert.match(worker, /^js\/core\/gobworker\.[A-Z0-9]+\.js$/);
  const workerCode = readFileSync(join(out, worker), "utf8");
  assert.ok(!/import\s*[{"]/.test(workerCode), "the worker imports nothing");
  assert.ok(readFileSync(join(out, main), "utf8").includes(`new URL("./${worker.split("/").pop()}",import.meta.url)`));
  // So is the goblin sidecar's.
  const goblin = written.find((f) => /^js\/core\/goblinworker\.[A-Z0-9]+\.js$/.test(f));
  assert.ok(goblin);
  assert.ok(readFileSync(join(out, main), "utf8").includes(`new URL("./${goblin.split("/").pop()}",import.meta.url)`));
  // Every bundle file is cached for good, and nothing else is.
  const rules = readFileSync(join(out, "_headers"), "utf8").split("\n").filter((l) => l.startsWith("/"));
  const match = (path) => rules.some((r) => new RegExp(`^${r.replace(/[.]/g, "\\.").replace("*", ".*")}$`).test(`/${path}`));
  for (const f of written) assert.ok(match(f), f);
  for (const f of ["map.html", "js/main.js", "js/core/data.js", "js/core/gobworker.js"]) assert.ok(!match(f), f);
});

test("a change to the code gives its bundle a new name; the same code, the same name", async () => {
  // Two checkouts in different folders, as two deploys are.
  const built = (files) => { const dir = site(files); return buildSite({ root: dir, out: join(dir, "dist") }); };
  const a = await built(FILES);
  const b = await built(FILES);
  const c = await built({ ...FILES, "js/core/data.js": FILES["js/core/data.js"].replace("return import", "globalThis.v = 1; return import") });
  assert.equal(a.main, b.main);
  assert.notEqual(a.main, c.main);
  assert.equal(a.worker, c.worker);
  // A change to the worker alone renames it, and so the page's bundle that names it.
  const d = await built({ ...FILES, "js/core/filters.js": "export const filter = (x) => [x];\n" });
  assert.notEqual(a.worker, d.worker);
  assert.notEqual(a.main, d.main);
});

test("dist holds the site's files but those .assetsignore lists", async () => {
  const dir = site(FILES);
  const out = join(dir, "dist");
  await buildSite({ root: dir, out });
  for (const f of ["index.html", "map.html", "js/main.js", "js/core/data.js"]) assert.ok(existsSync(join(out, f)), f);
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
