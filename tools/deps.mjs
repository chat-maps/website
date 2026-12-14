// The third-party code the site runs in the browser, from node_modules into
// js/lib/ (not in git: .gitignore), one self-contained ES module each, so
// pages, workers and the Node tests import the same file by relative path
// (`../lib/polygon-clipping.js`): no build step for the site itself, no import
// map (workers don't see one), and no copies of other people's code in git.
// Versions are package.json's, pinned by package-lock.json.
//
// Runs after `npm ci` / `npm install` (package.json "postinstall"), so the
// tests, the local server and the Cloudflare build all have it.
//
//   node tools/deps.mjs

import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const root = new URL("../", import.meta.url).pathname;
const out = join(root, "js/lib");
const require = createRequire(join(root, "package.json"));
// (Not require.resolve(".../package.json"): a package's "exports" may not list it.)
const pkgDir = (name) => join(root, "node_modules", name);

// name: the package; file: what it becomes in js/lib/; bundle: its entry,
// bundled with its own dependencies as one ES module (CommonJS converted:
// its module.exports is the default export), or entry, a file of the package's
// to bundle instead; copy: a file used as it is.
const LIBS = [
  { name: "polygon-clipping", file: "polygon-clipping.js", bundle: "polygon-clipping" },
  // Place search and places' outlines (chat-maps/data-places, from GitHub).
  { name: "@cldellow/places", file: "data-places.js", bundle: "@cldellow/places" },
  // The basemap's style, made in the browser from a flavour (js/core/basemap.js).
  // (Its ES module build: require.resolve would find the CommonJS one, whose exports bundle as a default only.)
  { name: "@protomaps/basemaps", file: "protomaps-basemaps.js", bundle: "@protomaps/basemaps", entry: "dist/esm/index.js" },
  { name: "@photostructure/tz-lookup", file: "tz-lookup.js", bundle: "@photostructure/tz-lookup" },
  // A UMD build that sets globalThis.flatgeobuf (js/plugins/census/index.js).
  { name: "flatgeobuf", file: "flatgeobuf-geojson.min.js", copy: "dist/flatgeobuf-geojson.min.js" },
];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const made = [];
for (const lib of LIBS) {
  const dir = pkgDir(lib.name);
  const { version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const target = join(out, lib.file);
  if (lib.copy) copyFileSync(join(dir, lib.copy), target);
  else {
    await build({
      entryPoints: [lib.entry ? join(dir, lib.entry) : require.resolve(lib.bundle)],
      bundle: true,
      format: "esm",
      platform: "neutral",
      mainFields: ["module", "main"],
      minify: true,
      legalComments: "inline",
      banner: { js: `// ${lib.name} ${version} (${license}), from node_modules, bundled by tools/deps.mjs. Licence: ${lib.file}.LICENSE` },
      outfile: target,
      logLevel: "warning",
    });
  }
  // Its licence beside it.
  const licence = ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE"].map((f) => join(dir, f)).find((f) => { try { readFileSync(f); return true; } catch { return false; } });
  if (licence) copyFileSync(licence, `${target}.LICENSE`);
  made.push(`${lib.file} (${lib.name} ${version})`);
}
writeFileSync(join(out, "README.md"), "Made by tools/deps.mjs from node_modules after `npm ci`; not in git. Don't edit.\n");
console.log(`js/lib: ${made.join(", ")}`);
