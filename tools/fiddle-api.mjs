// Rebuilds fiddle-api.md's API and examples (#423) from js/fiddle/osm.d.ts and
// js/fiddle/examples.js; its words above "## The API" are kept as they are.
//   node tools/fiddle-api.mjs          (writes it)
//   import { fiddleApi } …             (what it would write: test/fiddle.test.mjs)
import { readFileSync, writeFileSync } from "node:fs";
import { EXAMPLES } from "../js/fiddle/examples.js";

const ROOT = new URL("../", import.meta.url);
// The examples it shows: between them, every global (show, input, chart) and the ops.
export const GUIDE_EXAMPLES = ["How far to an emergency department? (Toronto)", "Coffee territories (Toronto)", "The commonest street names, by state or province"];

export function fiddleApi() {
  const doc = readFileSync(new URL("fiddle-api.md", ROOT), "utf8");
  const head = doc.slice(0, doc.indexOf("## The API"));
  const dts = readFileSync(new URL("js/fiddle/osm.d.ts", ROOT), "utf8").trimEnd();
  const examples = GUIDE_EXAMPLES.map((name) => {
    const e = EXAMPLES.find((x) => x.name === name);
    if (!e) throw new Error(`fiddle-api: no example "${name}"`);
    return `### ${e.name}\n\n\`\`\`js\n${e.code}\n\`\`\`\n`;
  });
  return `${head}## The API\n\n\`\`\`ts\n${dts}\n\`\`\`\n\n## Examples\n\n${examples.join("\n")}`;
}

if (import.meta.url === `file://${process.argv[1]}`) writeFileSync(new URL("fiddle-api.md", ROOT), fiddleApi());
