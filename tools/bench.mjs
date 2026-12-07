// Prompt bench: replays requests through the app's real prompts and catalog
// against a local copy of the model, and checks what the app would do.
//
//   1. Run an OpenAI-compatible server with Qwen3-1.7B, e.g. llama-cpp-python:
//        python -m llama_cpp.server --model Qwen3-1.7B-Q4_K_M.gguf --n_ctx 4096
//   2. node tools/bench.mjs [filter] [--runs N]
//
// BENCH_URL overrides the server (default http://localhost:8000/v1).
// The browser runs WebLLM's build of the same model, so results are close to
// what users see, not identical: confirm prompt changes in the browser too.

import { readFileSync } from "node:fs";
import { PROMPTS, parseModelJSON } from "../js/llm.js";
import { prepareCatalog } from "../js/catalog.js";
import { specFromParse, applyEdits, describeSpec } from "../js/spec.js";

const URL_BASE = process.env.BENCH_URL || "http://localhost:8000/v1";
const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

// ---- cases ----
// parse cases: { text, expect(spec, parsed) -> problems[] }
// edit cases:  { map: spec-like, text, expect(spec, changes, edits) -> problems[] }

const KW = ["Kitchener, Ontario, Canada", "Waterloo, Ontario, Canada"];
const layer = (id, label, tags, conceptName) => ({
  id, label, tags, conceptName, conceptId: null, types: "rel",
  style: { color: "#4a90e2", width: 2, dash: true, fill: false, labels: false, visible: true },
});

const hasPlace = (spec, name) => spec.places.some((p) => p.toLowerCase().includes(name.toLowerCase()));
const hasTags = (spec, tags) => spec.layers.some((l) => Object.entries(tags).every(([k, v]) => JSON.stringify(l.tags[k]) === JSON.stringify(v)));
const check = (cond, msg) => (cond ? [] : [msg]);

const CASES = [
  {
    name: "parse: electoral boundaries for two cities",
    text: "draw the electoral boudnaries for Kitchener and Waterloo",
    expect: (s) => [
      ...check(hasPlace(s, "Kitchener") && hasPlace(s, "Waterloo"), "places should be Kitchener and Waterloo"),
      ...check(hasTags(s, { boundary: "political" }), "should draw boundary=political"),
    ],
  },
  {
    name: "parse: no place named",
    text: "add federal riding boundaries",
    expect: (s) => [
      ...check(s.places.length === 0, `places should be empty, got ${JSON.stringify(s.places)}`),
      ...check(hasTags(s, { boundary: "political" }), "should draw boundary=political"),
    ],
  },
  {
    name: "parse: welcome example",
    text: "draw a basemap with the Kitchener-Waterloo civic boundaries and its transit routes",
    expect: (s) => [
      ...check(hasPlace(s, "Kitchener") && hasPlace(s, "Waterloo"), "places should be Kitchener and Waterloo"),
      ...check(hasTags(s, { boundary: "administrative", admin_level: "8" }), "should draw municipal boundaries"),
      ...check(s.layers.some((l) => l.tags.type === "route"), "should draw transit routes"),
    ],
  },
  {
    name: "edit: replace a layer",
    map: { title: "KW", places: KW, bbox: [0, 0, 1, 1], layers: [layer("L1", "Electoral Districts", { boundary: "administrative", admin_level: "6" }, "Regional / county boundaries")] },
    text: "replace the regional boundaries with electoral boundaries pls",
    expect: (s, ch) => [
      ...check(s.layers.length === 1 && s.layers[0].id === "L1", `should keep one layer L1, got ${s.layers.map((l) => l.id)}`),
      ...check(hasTags(s, { boundary: "political" }), "L1 should become boundary=political"),
      ...check(!ch.placesChanged, "area shouldn't change"),
    ],
  },
  {
    name: "edit: name the area when it wasn't found",
    map: { title: "Ridings", places: ["Federal Riding Boundaries, Canada"], bbox: null, layers: [layer("L1", "riding boundaries", { boundary: "political" }, "Electoral districts (ridings)")] },
    text: "show it for kitchener waterloo",
    expect: (s, ch) => [
      ...check(ch.placesChanged && hasPlace(s, "Kitchener") && hasPlace(s, "Waterloo"), `places should become Kitchener and Waterloo, got ${JSON.stringify(s.places)}`),
      ...check(s.layers.length === 1, "layers shouldn't change"),
    ],
  },
  {
    name: "edit: add a layer to an emptied map",
    map: { title: "KW", places: KW, bbox: [0, 0, 1, 1], layers: [] },
    text: "add federal riding boundaries",
    expect: (s, ch) => [
      ...check(hasTags(s, { boundary: "political" }), "should add boundary=political"),
      ...check(!ch.placesChanged, `area shouldn't change, got ${JSON.stringify(s.places)}`),
    ],
  },
  {
    name: "parse: names asked for",
    text: "federal ridings in Kitchener with their names",
    expect: (s) => [
      ...check(s.layers.some((l) => l.tags.boundary === "political" && l.style.labels), "the ridings layer should have labels on"),
    ],
  },
  {
    name: "edit: label a layer",
    map: { title: "KW", places: KW, bbox: [0, 0, 1, 1], layers: [layer("L1", "ridings", { boundary: "political" }, "Electoral districts (ridings)"), layer("L2", "parks", { leisure: "park" }, "Parks")] },
    text: "label the ridings",
    expect: (s, ch) => [
      ...check(s.layers.find((l) => l.id === "L1")?.style.labels === true, "L1 should have labels on"),
      ...check(!s.layers.find((l) => l.id === "L2")?.style.labels, "L2 should stay unlabelled"),
      ...check(s.layers.length === 2 && !ch.placesChanged && !ch.refetch.size, "nothing else should change"),
    ],
  },
  {
    name: "edit: restyle",
    map: { title: "KW", places: KW, bbox: [0, 0, 1, 1], layers: [layer("L1", "transit routes", { type: "route", route: "bus" }, "Transit routes"), layer("L2", "parks", { leisure: "park" }, "Parks")] },
    text: "make the transit routes thicker and red",
    expect: (s, ch) => {
      const l = s.layers.find((x) => x.id === "L1");
      return [
        ...check(l && l.style.width > 2, `L1 should be thicker, width ${l?.style.width}`),
        ...check(l && /^#(?:[c-f][0-9a-f]|[89ab][0-9a-f])[0-4][0-9a-f][0-4][0-9a-f]$/i.test(l.style.color), `L1 should be red, got ${l?.style.color}`),
        ...check(s.layers.length === 2 && !ch.placesChanged && !ch.refetch.size, "nothing else should change"),
      ];
    },
  },
];

// ---- model ----

async function complete({ system, schema }, user) {
  const t0 = performance.now();
  const res = await fetch(`${URL_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [
        { role: "system", content: system },
        // "/no_think" is Qwen3's switch for what WebLLM does with enable_thinking: false.
        { role: "user", content: `${user} /no_think` },
      ],
      temperature: 0.2,
      max_tokens: 700,
      response_format: { type: "json_object", schema },
    }),
  });
  if (!res.ok) throw new Error(`model server: HTTP ${res.status} ${await res.text()}`);
  const json = await res.json();
  const raw = json.choices[0].message.content;
  return { raw, ms: performance.now() - t0 };
}

async function runCase(c) {
  if (c.map) {
    const spec = structuredClone(c.map);
    const { raw, ms } = await complete(PROMPTS.edit, PROMPTS.edit.user(describeSpec(spec), c.text));
    const edits = parseModelJSON(raw);
    const ch = applyEdits(catalog, spec, edits);
    return { raw, ms, problems: c.expect(spec, ch, edits) };
  }
  const { raw, ms } = await complete(PROMPTS.parse, PROMPTS.parse.user(c.text));
  const parsed = parseModelJSON(raw);
  const spec = specFromParse(catalog, parsed);
  return { raw, ms, problems: c.expect(spec, parsed) };
}

const args = process.argv.slice(2);
const runsAt = args.indexOf("--runs");
const runs = runsAt >= 0 ? +args.splice(runsAt, 2)[1] : 1;
const filter = args[0]?.toLowerCase();
const verbose = process.env.VERBOSE;

let pass = 0;
let total = 0;
for (const c of CASES.filter((x) => !filter || x.name.toLowerCase().includes(filter))) {
  for (let r = 0; r < runs; r++) {
    total++;
    let out;
    try {
      out = await runCase(c);
    } catch (err) {
      out = { raw: "", ms: 0, problems: [`error: ${err.message}`] };
    }
    const ok = out.problems.length === 0;
    if (ok) pass++;
    console.log(`${ok ? "PASS" : "FAIL"} ${c.name} (${(out.ms / 1000).toFixed(1)}s)`);
    for (const p of out.problems) console.log(`     - ${p}`);
    if (!ok || verbose) console.log(`     model: ${out.raw.replace(/\s+/g, " ").slice(0, 600)}`);
  }
}
console.log(`\n${pass}/${total} passed`);
