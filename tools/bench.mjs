// Prompt bench: replays requests through the app's real prompts and catalog
// against a local copy of the model, and checks what the app would do.
//
//   1. Run an OpenAI-compatible server with Qwen3-1.7B, e.g. llama-cpp-python:
//        python -m llama_cpp.server --model Qwen3-1.7B-Q4_K_M.gguf --n_ctx 4096
//   2. node tools/bench.mjs [filter] [--runs N] [--temp T]
//
// BENCH_URL overrides the server (default http://localhost:8000/v1).
// The browser runs WebLLM's build of the same model, so results are close to
// what users see, not identical: confirm prompt changes in the browser too.

import { readFileSync } from "node:fs";
import { PROMPT, parseModelJSON } from "../js/llm.js";
import { prepareCatalog } from "../js/catalog.js";
import { emptySpec, applyActions, describeSpec } from "../js/spec.js";

const URL_BASE = process.env.BENCH_URL || "http://localhost:8000/v1";
const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

// ---- cases ----
// { name, map (a spec; omit for a new map), text, expect(spec, changes) -> problems[] }

const place = (name, context = "Ontario, Canada") => ({ osm: "r0", name, kind: "city", context, bbox: [0, 0, 1, 1] });
const KW = [place("Kitchener"), place("Waterloo")];
const layer = (id, label, tags, conceptName) => ({
  id, label, tags, conceptName, conceptId: null, types: "rel",
  style: { color: "#4a90e2", width: 2, dash: true, fill: false, labels: false, visible: true },
});
const RIDINGS = { title: "Ridings", places: KW, bbox: [0, 0, 1, 1], layers: [layer("L1", "riding boundaries", { boundary: "political" }, "Electoral districts (ridings)")] };
const IN_VIEW = { ...RIDINGS, places: [] };

const hasPlace = (spec, name) => spec.places.some((p) => (typeof p === "string" ? p : p.name).toLowerCase().includes(name.toLowerCase()));
const hasTags = (spec, tags) => spec.layers.some((l) => Object.entries(tags).every(([k, v]) => JSON.stringify(l.tags[k]) === JSON.stringify(v)));
const check = (cond, msg) => (cond ? [] : [msg]);
const unchanged = (s, ch, n) => check(s.layers.length === n && !ch.placesChanged && !ch.refetch.size, "nothing else should change");

const CASES = [
  {
    name: "new: electoral boundaries for two cities",
    text: "draw the electoral boudnaries for Kitchener and Waterloo",
    expect: (s) => [
      ...check(hasPlace(s, "Kitchener") && hasPlace(s, "Waterloo"), `places should be Kitchener and Waterloo, got ${JSON.stringify(s.places)}`),
      ...check(hasTags(s, { boundary: "political" }), "should draw boundary=political"),
    ],
  },
  {
    name: "new: no place named",
    text: "add federal riding boundaries",
    expect: (s) => [
      ...check(s.places.length === 0, `places should be empty, got ${JSON.stringify(s.places)}`),
      ...check(hasTags(s, { boundary: "political" }), "should draw boundary=political"),
    ],
  },
  {
    name: "new: welcome example",
    text: "draw a basemap with the Kitchener-Waterloo civic boundaries and its transit routes",
    expect: (s) => [
      ...check(hasPlace(s, "Kitchener") && hasPlace(s, "Waterloo"), `places should be Kitchener and Waterloo, got ${JSON.stringify(s.places)}`),
      ...check(hasTags(s, { boundary: "administrative", admin_level: "8" }), "should draw municipal boundaries"),
      ...check(s.layers.some((l) => l.tags.type === "route"), "should draw transit routes"),
    ],
  },
  {
    name: "new: names asked for",
    text: "federal ridings in Kitchener with their names",
    expect: (s) => [...check(s.layers.some((l) => l.tags.boundary === "political" && l.style.labels), "the ridings layer should have labels on")],
  },
  {
    name: "edit: plot grocery stores",
    map: RIDINGS,
    text: "plot the grocery stores",
    expect: (s, ch) => [
      ...check(s.layers.length === 2 && s.layers[0].id === "L1", "should keep L1 and add one layer"),
      ...check(s.layers.some((l) => /supermarket|greengrocer|convenience/.test(JSON.stringify(l.tags))), "should add a grocery layer"),
      ...check(!ch.placesChanged, "area shouldn't change"),
    ],
  },
  {
    name: "edit: add a layer",
    map: RIDINGS,
    text: "add the parks too",
    expect: (s, ch) => [
      ...check(s.layers.length === 2 && hasTags(s, { boundary: "political" }) && hasTags(s, { leisure: "park" }), "should keep ridings and add parks"),
      ...check(!ch.placesChanged, "area shouldn't change"),
    ],
  },
  {
    name: "edit: replace a layer",
    map: { ...RIDINGS, layers: [layer("L1", "Electoral Districts", { boundary: "administrative", admin_level: "6" }, "Regional / county boundaries")] },
    text: "replace the regional boundaries with electoral boundaries pls",
    expect: (s, ch) => [
      ...check(s.layers.length === 1 && s.layers[0].id === "L1", `should keep one layer L1, got ${s.layers.map((l) => l.id)}`),
      ...check(hasTags(s, { boundary: "political" }), "L1 should become boundary=political"),
      ...check(!ch.placesChanged, "area shouldn't change"),
    ],
  },
  {
    name: "edit: remove a layer",
    map: { ...RIDINGS, layers: [...RIDINGS.layers, layer("L2", "parks", { leisure: "park" }, "Parks")] },
    text: "get rid of the parks",
    expect: (s, ch) => [...check(s.layers.length === 1 && s.layers[0].id === "L1", `should leave only L1, got ${s.layers.map((l) => l.id)}`), ...check(!ch.placesChanged, "area shouldn't change")],
  },
  {
    name: "edit: set the area",
    map: IN_VIEW,
    text: "show it just for kitchener and waterloo",
    expect: (s, ch) => [
      ...check(ch.placesChanged && hasPlace(s, "Kitchener") && hasPlace(s, "Waterloo"), `places should become Kitchener and Waterloo, got ${JSON.stringify(s.places)}`),
      ...check(s.layers.length === 1 && !ch.refetch.size, "layers shouldn't change"),
    ],
  },
  {
    name: "edit: set the area, joined names",
    map: IN_VIEW,
    text: "show it for kitchener waterloo",
    expect: (s, ch) => [
      // "Kitchener Waterloo" as one place is fine: the app splits it when looking it up.
      ...check(ch.placesChanged && hasPlace(s, "Kitchener") && s.places.some((p) => /waterloo/i.test(typeof p === "string" ? p : p.name)), `places should cover Kitchener and Waterloo, got ${JSON.stringify(s.places)}`),
      ...check(s.layers.length === 1, "layers shouldn't change"),
    ],
  },
  {
    name: "edit: label a layer",
    map: { ...RIDINGS, layers: [...RIDINGS.layers, layer("L2", "parks", { leisure: "park" }, "Parks")] },
    text: "label the riding boundaries pls",
    expect: (s, ch) => [
      ...check(s.layers.find((l) => l.id === "L1")?.style.labels === true, "L1 should have labels on"),
      ...check(!s.layers.find((l) => l.id === "L2")?.style.labels, "L2 should stay unlabelled"),
      ...unchanged(s, ch, 2),
    ],
  },
  {
    name: "edit: restyle",
    map: { ...RIDINGS, layers: [layer("L1", "transit routes", { type: "route", route: "bus" }, "Transit routes"), layer("L2", "parks", { leisure: "park" }, "Parks")] },
    text: "make the transit routes thicker and red",
    expect: (s, ch) => {
      const l = s.layers.find((x) => x.id === "L1");
      return [
        ...check(l && l.style.width > 2, `L1 should be thicker, width ${l?.style.width}`),
        ...check(l && /^#(?:[c-f][0-9a-f]|[89ab][0-9a-f])[0-4][0-9a-f][0-4][0-9a-f]$/i.test(l.style.color), `L1 should be red, got ${l?.style.color}`),
        ...unchanged(s, ch, 2),
      ];
    },
  },
];

// ---- model ----

async function complete(user) {
  const t0 = performance.now();
  const res = await fetch(`${URL_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [
        { role: "system", content: PROMPT.system },
        // "/no_think" is Qwen3's switch for what WebLLM does with enable_thinking: false.
        { role: "user", content: `${user} /no_think` },
      ],
      temperature,
      max_tokens: 900,
      response_format: { type: "json_object", schema: PROMPT.schema },
    }),
  });
  if (!res.ok) throw new Error(`model server: HTTP ${res.status} ${await res.text()}`);
  const json = await res.json();
  return { raw: json.choices[0].message.content, ms: performance.now() - t0 };
}

async function runCase(c) {
  const spec = structuredClone(c.map || emptySpec());
  const { raw, ms } = await complete(PROMPT.user(describeSpec(spec), c.text));
  const ch = applyActions(catalog, spec, parseModelJSON(raw), c.text);
  return { raw, ms, problems: c.expect(spec, ch) };
}

const args = process.argv.slice(2);
const runsAt = args.indexOf("--runs");
const runs = runsAt >= 0 ? +args.splice(runsAt, 2)[1] : 1;
// The app uses 0.2; a higher temperature with --runs shows how fragile a case is.
const tempAt = args.indexOf("--temp");
const temperature = tempAt >= 0 ? +args.splice(tempAt, 2)[1] : 0.2;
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
