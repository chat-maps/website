// The tag keys a query can test, for a goblin-2 head (js/goblin/themes.js headOf):
// every key in the catalog's layers (tags, not, also), and the keys the app's own
// filters and plugins test, found in their source. A key left out costs only
// pruning (a probe keeps its key, not its value: a filter reading it reads the
// themes); one too many only a bigger head.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../../", import.meta.url).pathname;
const KEY = /^[a-z][a-z0-9_:]*$/;

export function queryKeys() {
  const keys = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (["tags", "not", "also", "addTags"].includes(k)) collect(x); else walk(x); }
  };
  const collect = (x) => {
    if (Array.isArray(x)) x.forEach(collect);
    else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) { if (KEY.test(k)) keys.add(k); collect(y); }
  };
  walk(JSON.parse(readFileSync(join(root, "data/catalog.json"), "utf8")));
  // The code's own: object keys and property reads in its rules and filters.
  const files = [];
  const add = (p) => (statSync(p).isDirectory() ? readdirSync(p).forEach((f) => add(join(p, f))) : p.endsWith(".js") && files.push(p));
  for (const p of ["js/map/plugins", "js/map/core/filters.js", "js/map/core/rules.js", "js/map/core/routing.js", "js/map/core/featureinfo.js", "js/map/core/gaps.js", "js/map/core/data.js"]) add(join(root, p));
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/["']([a-z][a-z0-9_:]*)["']\s*:/g)) keys.add(m[1]);
    for (const m of src.matchAll(/[{,]\s*([a-z][a-z0-9_]*)\s*:\s*(?:["'[]|null)/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\b(?:tags|t)\s*(?:\.\s*([a-z][a-z0-9_]*)|\[\s*["']([a-z][a-z0-9_:]*)["']\s*\])/g)) keys.add(m[1] || m[2]);
  }
  return keys;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const k = queryKeys();
  console.log(k.size, [...k].sort().join(" ").slice(0, 3000));
}
