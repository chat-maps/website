// Prompt bench: sends the cases in tools/bench-cases.mjs through the app's
// own path from message to map (js/interpret.js) against a local copy of the
// model, and checks the resulting map.
//
//   1. Run an OpenAI-compatible server with Qwen3-1.7B, e.g. llama-cpp-python:
//        python -m llama_cpp.server --model Qwen3-1.7B-Q4_K_M.gguf --n_ctx 4096
//   2. node tools/bench.mjs [filter] [--runs N] [--temp T] [--out results.json]
//
// filter matches a case's category or message. BENCH_URL overrides the
// server (default http://localhost:8000/v1). The browser runs WebLLM's build
// of the same model, so results are close to what users see, not identical.

import { readFileSync, writeFileSync } from "node:fs";
import { PROMPT, parseModelJSON } from "../js/llm.js";
import { prepareCatalog, parseTagGuess } from "../js/catalog.js";
import { emptySpec, featureToLayer, syncCounter } from "../js/spec.js";
import { findPlaces } from "../js/places.js";
import { interpret } from "../js/interpret.js";
import { STARTS, CASES, HOLDOUT } from "./bench-cases.mjs";

const URL_BASE = process.env.BENCH_URL || "http://localhost:8000/v1";
const root = new URL("../", import.meta.url);
const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("data/catalog.json", root), "utf8")));
// The place index, read from disk.
const fetchFile = async (path) => {
  try {
    return new Response(readFileSync(new URL(path, root)));
  } catch {
    return new Response("", { status: 404 });
  }
};

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : dflt;
};
const runs = +opt("--runs", 1);
// The app uses 0.2; a higher temperature with --runs shows how fragile a case is.
const temperature = +opt("--temp", 0.2);
const holdout = args.includes("--holdout") && args.splice(args.indexOf("--holdout"), 1);
// --parser first: js/parse.js reads what it can, the model the rest; --parser only: no model.
const parser = opt("--parser");
const out = opt("--out");
const filter = args[0]?.toLowerCase();

// ---- model ----

let lastRaw = "";
async function ask(mapDescription, text, hints) {
  const res = await fetch(`${URL_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [
        { role: "system", content: PROMPT.system },
        // "/no_think" is Qwen3's switch for what WebLLM does with enable_thinking: false.
        { role: "user", content: `${PROMPT.user(mapDescription, text, hints)} /no_think` },
      ],
      temperature,
      max_tokens: 900,
      response_format: { type: "json_object", schema: PROMPT.schema },
    }),
  });
  if (!res.ok) throw new Error(`model server: HTTP ${res.status} ${await res.text()}`);
  lastRaw = (await res.json()).choices[0].message.content.replace(/^\s*<think>\s*<\/think>\s*/, "");
  return parseModelJSON(lastRaw);
}

// ---- starting maps ----

const PLACES = {};
for (const name of ["Kitchener", "Waterloo"]) {
  const { found } = await findPlaces([`${name}, Ontario, Canada`], { fetch: fetchFile });
  PLACES[name] = found[0];
}
const NEAR = [(PLACES.Kitchener.bbox[0] + PLACES.Kitchener.bbox[2]) / 2, (PLACES.Kitchener.bbox[1] + PLACES.Kitchener.bbox[3]) / 2];

function startMap(key) {
  const s = STARTS[key];
  const spec = emptySpec();
  spec.places = s.places.map((n) => PLACES[n]);
  spec.bbox = [0, 0, 1, 1];
  s.layers.forEach(([label, osm], i) => {
    const l = featureToLayer(catalog, { phrase: label, osm }, i);
    l.id = `L${i + 1}`;
    l.tags = parseTagGuess(osm);
    delete l.match;
    spec.layers.push(l);
  });
  syncCounter(spec);
  return spec;
}

// ---- checks ----

const alternatives = (pattern) => pattern.split(" / ").map(parseTagGuess);
// A layer's value may be a string, "a|b", or a list of values.
const values = (v) => (Array.isArray(v) ? v : String(v ?? "").split("|"));
const hasTags = (layer, tags) => Object.entries(tags).every(([k, v]) => values(layer.tags[k]).includes(v));
const matches = (layer, pattern) => alternatives(pattern).some((t) => hasTags(layer, t));

function hue(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d < 0.08) return l < 0.25 ? "black" : l > 0.85 ? "white" : "grey";
  if (l < 0.12) return "black";
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h < 15 || h >= 335) return "red";
  if (h < 40) return "orange";
  if (h < 70) return "yellow";
  if (h < 170) return "green";
  if (h < 255) return "blue";
  return "purple";
}
const colorOk = (want, got) => (want.startsWith("#") ? want.toLowerCase() === got.toLowerCase() : hue(got) === want);

function styleProblems(id, want, l, before) {
  const p = [];
  if (want.color && !colorOk(want.color, l.style.color)) p.push(`${id} should be ${want.color}, is ${l.style.color} (${hue(l.style.color)})`);
  if (want.width === "+" && !(l.style.width > before.width)) p.push(`${id} should be thicker than ${before.width}, is ${l.style.width}`);
  if (want.width === "-" && !(l.style.width < before.width)) p.push(`${id} should be thinner than ${before.width}, is ${l.style.width}`);
  if (typeof want.width === "number" && l.style.width !== want.width) p.push(`${id} width should be ${want.width}, is ${l.style.width}`);
  for (const k of ["labels", "visible"]) if (k in want && !!l.style[k] !== want[k]) p.push(`${id} ${k} should be ${want[k] ? "on" : "off"}`);
  return p;
}

function check(start, spec, expect) {
  const p = [];
  const ids = new Set(start.layers.map((l) => l.id));
  // Layers that were there before.
  for (const b of start.layers) {
    const l = spec.layers.find((x) => x.id === b.id);
    if (expect.remove?.includes(b.id)) {
      if (l) p.push(`${b.id} should be removed`);
      continue;
    }
    if (!l) {
      p.push(`${b.id} (${b.label}) was removed`);
      continue;
    }
    const pattern = expect.replace?.[b.id];
    if (pattern && !matches(l, pattern)) p.push(`${b.id} should show ${pattern}, shows ${JSON.stringify(l.tags)}`);
    if (!pattern && JSON.stringify(l.tags) !== JSON.stringify(b.tags)) p.push(`${b.id} changed to ${JSON.stringify(l.tags)}`);
    const want = expect.style?.[b.id] || {};
    p.push(...styleProblems(b.id, want, l, b.style));
    for (const k of ["color", "width", "labels", "visible"]) {
      if (!(k in want) && l.style[k] !== b.style[k]) p.push(`${b.id} ${k} changed: ${b.style[k]} → ${l.style[k]}`);
    }
  }
  // New layers: each expected one matched by a layer (a layer may cover two,
  // e.g. one "rivers and creeks" layer), with labels off unless asked for;
  // nothing extra.
  const added = spec.layers.filter((l) => !ids.has(l.id));
  const free = [...added];
  for (const want of expect.add || []) {
    const w = typeof want === "string" ? { tags: want, labels: false } : { labels: false, ...want };
    let l = free.find((x) => matches(x, w.tags));
    if (l) free.splice(free.indexOf(l), 1);
    else l = added.find((x) => matches(x, w.tags));
    if (!l) {
      p.push(`missing a layer with ${w.tags}`);
      continue;
    }
    if (!!l.style.labels !== w.labels) p.push(`the ${w.tags} layer should have labels ${w.labels ? "on" : "off"}`);
    if (expect.newStyle) p.push(...styleProblems(l.id, expect.newStyle, l, { width: 2 }));
  }
  for (const l of free) p.push(`unexpected layer ${l.id} "${l.label}" ${JSON.stringify(l.tags)}`);
  // The area.
  const names = spec.places.map((x) => (typeof x === "string" ? `"${x}" (not found)` : x.name));
  const want = expect.area ?? start.places.map((x) => x.name);
  if (JSON.stringify([...names].sort()) !== JSON.stringify([...want].sort())) {
    p.push(`area should be ${want.join(" + ") || "the map view"}, is ${names.join(" + ") || "the map view"}`);
  }
  return p;
}

// ---- run ----

async function runCase(c) {
  const spec = startMap(c.start);
  const start = structuredClone(spec);
  const replies = [];
  const by = [];
  let ms = 0;
  for (const text of [c.say].flat()) {
    const t0 = performance.now();
    try {
      const res = await interpret({ catalog, spec, text, ask, near: NEAR, fetch: fetchFile, parser });
      by.push(res.by);
      replies.push(res.by === "model" ? lastRaw : `${res.by}: ${JSON.stringify(res.reply)}`);
    } catch (err) {
      replies.push(`error: ${err.message}`);
    }
    ms += performance.now() - t0;
  }
  return { problems: check(start, spec, c.expect), replies, by, ms };
}

const selected = (holdout ? HOLDOUT : CASES).filter((c) => !filter || c.cat === filter || [c.say].flat().join(" ").toLowerCase().includes(filter));
const results = [];
const t0 = performance.now();
for (const c of selected) {
  for (let r = 0; r < runs; r++) {
    const res = await runCase(c);
    const ok = res.problems.length === 0;
    results.push({ cat: c.cat, say: c.say, ok, problems: res.problems, replies: res.replies, by: res.by, ms: Math.round(res.ms) });
    console.log(`${ok ? "PASS" : "FAIL"} [${c.cat}] ${JSON.stringify(c.say)} (${(res.ms / 1000).toFixed(1)}s)`);
    if (!ok) {
      for (const p of res.problems) console.log(`     - ${p}`);
      for (const raw of res.replies) console.log(`     model: ${raw.replace(/\s+/g, " ").slice(0, 400)}`);
    }
  }
}

const cats = [...new Set(results.map((r) => r.cat))];
console.log("\nby category:");
for (const cat of cats) {
  const rs = results.filter((r) => r.cat === cat);
  console.log(`  ${cat.padEnd(10)} ${rs.filter((r) => r.ok).length}/${rs.length}`);
}
const pass = results.filter((r) => r.ok).length;
if (parser) {
  // Cases the parser read every message of, and how those did.
  const read = results.filter((r) => r.by.every((b) => b === "parser"));
  console.log(`parser read ${read.length}/${results.length} cases, ${read.filter((r) => r.ok).length} of them pass`);
}
console.log(`\n${pass}/${results.length} passed in ${((performance.now() - t0) / 60000).toFixed(1)} min (temperature ${temperature})`);
if (out) writeFileSync(out, JSON.stringify({ temperature, pass, total: results.length, results }, null, 1));
