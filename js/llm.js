// In-browser LLM via WebLLM (WebGPU). The model never touches geometry: it only fills
// small JSON schemas, enforced with grammar-constrained decoding.

const WEBLLM_URL = "https://esm.run/@mlc-ai/web-llm@0.2.89";

// Smallest first. `vram` is the GPU memory needed, in GB.
export const MODELS = [
  { id: "Qwen3-0.6B", label: "Qwen3 0.6B (~0.4 GB, weak)", vram: 1.4 },
  { id: "Qwen3-1.7B", label: "Qwen3 1.7B (~1 GB)", vram: 2.0 },
  { id: "Qwen3-4B", label: "Qwen3 4B (~2.3 GB, best)", vram: 3.4 },
  { id: "Qwen3-8B", label: "Qwen3 8B (~4.6 GB, desktop GPU)", vram: 6.0 },
];

// Used when no model is downloaded yet: small enough for most GPUs, good
// enough for the JSON this app asks for.
export const DEFAULT_MODEL = "Qwen3-1.7B";

let webllm = null;
let engine = null;
let loadedId = null;

const isLinux = () => /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);

const LINUX_FLAGS_HINT =
  " On Linux, Chrome needs Vulkan turned on: set chrome://flags/#enable-vulkan to Enabled and restart Chrome." +
  " On a laptop with two GPUs, Chrome may also need to be started on the discrete one (for NVIDIA:" +
  " __NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia).";
const LINUX_DRIVER_HINT =
  " On Linux this usually means Chrome found no Vulkan driver for your GPU: install it (Mesa's Vulkan drivers for AMD/Intel," +
  " or NVIDIA's driver), check that `vulkaninfo` lists your GPU, then restart Chrome.";

// Software renderers that emulate a GPU on the CPU. A model on one of these
// pins every core and takes minutes per answer, so we refuse them.
const SOFTWARE_GPU = /swiftshader|llvmpipe|lavapipe|softpipe|software|microsoft basic render/i;

function adapterInfo(adapter) {
  const info = adapter.info || {};
  const text = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" ");
  const fallback = info.isFallbackAdapter ?? adapter.isFallbackAdapter ?? false;
  return { text, software: fallback || SOFTWARE_GPU.test(text) };
}

export async function webgpuStatus() {
  if (!("gpu" in navigator)) return { ok: false, reason: "This browser has no WebGPU (navigator.gpu missing)." };
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }).catch(() => null);
  if (!adapter) {
    return {
      ok: false,
      reason: "WebGPU is present but no GPU adapter is available." + (isLinux() ? LINUX_FLAGS_HINT : ""),
    };
  }
  const { text, software } = adapterInfo(adapter);
  if (software) {
    return {
      ok: false,
      reason:
        `WebGPU is only offering a software GPU${text ? ` (${text})` : ""}, which runs on the CPU and is far too slow for the model.` +
        (isLinux() ? LINUX_DRIVER_HINT : " Updating your GPU driver may help."),
    };
  }
  return { ok: true, f16: adapter.features.has("shader-f16"), gpu: text };
}

export async function loadModel(baseId, onProgress) {
  const gpu = await webgpuStatus();
  if (!gpu.ok) throw new Error(gpu.reason);
  const fullId = modelVariant(baseId, gpu.f16);
  if (engine && loadedId === fullId) return engine;
  webllm = webllm || (await import(WEBLLM_URL));
  if (engine) await engine.unload();
  engine = await webllm.CreateMLCEngine(fullId, {
    initProgressCallback: (p) => onProgress?.(p.text, p.progress),
  });
  loadedId = fullId;
  return engine;
}

// The prebuilt WebLLM model to use for a base model on this GPU.
export const modelVariant = (baseId, f16) => `${baseId}-${f16 ? "q4f16_1" : "q4f32_1"}-MLC`;

// WebLLM keeps model weights in this Cache Storage bucket by default, with a
// manifest listing the weight shards. WebLLM 0.2.89 names the manifest
// tensor-cache.json; older versions used ndarray-cache.json.
const MODEL_CACHE = "webllm/model";
const MANIFESTS = ["tensor-cache.json", "ndarray-cache.json"];

/**
 * Base model IDs (from MODELS) whose weights for this GPU are fully in the
 * browser cache: the manifest plus every shard it lists (the same test as
 * WebLLM's own hasModelInCache). A partial
 * download doesn't count. Reads the cache directly, without loading WebLLM.
 */
export async function cachedModels(f16, cacheStorage = globalThis.caches) {
  const found = new Set();
  if (!cacheStorage) return found;
  let cache;
  try {
    if (!(await cacheStorage.has(MODEL_CACHE))) return found;
    cache = await cacheStorage.open(MODEL_CACHE);
  } catch {
    return found; // e.g. storage blocked
  }
  const urls = (await cache.keys()).map((r) => r.url);
  for (const m of MODELS) {
    const id = modelVariant(m.id, f16);
    const index = urls.find((u) => u.includes(`/${id}/`) && MANIFESTS.some((name) => u.endsWith("/" + name)));
    if (!index) continue;
    try {
      const { records = [] } = await (await cache.match(index)).json();
      const base = index.slice(0, index.lastIndexOf("/") + 1);
      const have = new Set(urls);
      if (records.length && records.every((r) => have.has(new URL(r.dataPath, base).href))) found.add(m.id);
    } catch {
      // unreadable index: treat as not cached
    }
  }
  return found;
}

/** The largest model (by memory needed) among `ids`, or null. */
export function largestModel(ids) {
  return MODELS.filter((m) => ids.has(m.id)).sort((a, b) => b.vram - a.vram)[0]?.id ?? null;
}

export const isLoaded = () => !!engine;
export const loadedModel = () => loadedId;

// Optional observer for every raw model reply (before parsing), so callers
// can log what the model actually said: fn({ model, input, raw, ms }).
let replyObserver = null;
export function onModelReply(fn) {
  replyObserver = fn;
}

async function completeJSON(system, user, schema) {
  if (!engine) throw new Error("Model not loaded");
  const t0 = performance.now();
  const reply = await engine.chat.completions.create({
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0.2,
    max_tokens: 700,
    response_format: { type: "json_object", schema: JSON.stringify(schema) },
    extra_body: { enable_thinking: false },
  });
  const raw = reply.choices[0].message.content;
  replyObserver?.({ model: loadedId, input: user, raw, ms: performance.now() - t0 });
  return parseModelJSON(raw);
}

// Qwen3 can emit a (usually empty) <think>…</think> block before its answer
// even with thinking disabled and a JSON schema set, so strip it and take
// the outermost JSON object.
export function parseModelJSON(text) {
  const body = String(text).replace(/^\s*<think>[\s\S]*?<\/think>/, "").trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1));
      } catch {
        // fall through
      }
    }
    throw new Error("Model returned invalid JSON: " + String(text).slice(0, 200));
  }
}

// ---- 1. New map request -> structured intent ----

const FEATURE = {
  type: "object",
  properties: {
    phrase: { type: "string" },
    osm: { type: "string" },
    color: { type: "string" },
    emphasis: { type: "string", enum: ["low", "normal", "high"] },
    labels: { type: "boolean" },
  },
  required: ["phrase", "osm", "color", "emphasis", "labels"],
};

const PARSE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    places: { type: "array", items: { type: "string" }, maxItems: 6 },
    features: { type: "array", items: FEATURE, minItems: 1, maxItems: 8 },
  },
  required: ["title", "places", "features"],
};

const PARSE_SYSTEM = `You convert a request for a custom map into JSON.
- title: a short map title.
- places: the specific places the map covers, each as "Name, Province or State, Country". Only real places the user names; if the request names none, use []. Split combined names into separate municipalities (e.g. "Minneapolis-Saint Paul" -> "Minneapolis, Minnesota, USA" and "Saint Paul, Minnesota, USA").
- features: each distinct kind of thing to draw.
  - phrase: a short English name for it (translate it if the request isn't in English).
  - osm: your best guess at OpenStreetMap tags, as key=value pairs separated by spaces; use | for alternatives (e.g. "type=route route=bus|tram").
  - color: a hex colour suited to the feature; distinct features get distinct colours.
  - emphasis: low, normal or high.
  - labels: true only if the user asks for the names of these features to be shown.
Example request: "parks and rivers in Guelph, rivers in bold blue"
Example answer: {"title":"Guelph parks and rivers","places":["Guelph, Ontario, Canada"],"features":[{"phrase":"parks","osm":"leisure=park","color":"#3c896d","emphasis":"normal","labels":false},{"phrase":"rivers","osm":"waterway=river","color":"#1f5fbf","emphasis":"high","labels":false}]}`;

export function parseRequest(text) {
  return completeJSON(PARSE_SYSTEM, PROMPTS.parse.user(text), PARSE_SCHEMA);
}

// ---- 2. Follow-up message -> edits to the current spec ----

const EDIT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    places: { type: "array", items: { type: "string" }, maxItems: 6 },
    add: { type: "array", items: FEATURE, maxItems: 6 },
    replace: {
      type: "array",
      maxItems: 6,
      items: {
        type: "object",
        properties: { layer: { type: "string" }, phrase: { type: "string" }, osm: { type: "string" } },
        required: ["layer", "phrase", "osm"],
      },
    },
    remove: { type: "array", items: { type: "string" }, maxItems: 10 },
    restyle: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        properties: {
          layer: { type: "string" },
          color: { type: "string" },
          width: { type: "number" },
          dash: { type: "string", enum: ["unchanged", "solid", "dashed"] },
          visible: { type: "string", enum: ["unchanged", "show", "hide"] },
          labels: { type: "string", enum: ["unchanged", "show", "hide"] },
        },
        required: ["layer", "color", "width", "dash", "visible", "labels"],
      },
    },
  },
  required: ["title", "places", "add", "replace", "remove", "restyle"],
};

const EDIT_SYSTEM = `You edit an existing custom map. You are given the current map and an instruction. Reply with JSON describing only the changes:
- title: new title, or "" to keep it.
- places: new list of places ("Name, Province or State, Country") when the user names an area (e.g. "for X", "in X", "around X"), otherwise [].
- add: new kinds of things to draw (short English phrase, osm tag guess as key=value pairs, hex color, emphasis, labels).
- replace: layers that should show something else instead, keeping their style: layer id, short English phrase for the new thing, osm tag guess. Use this when the user says replace, swap, instead or change X to Y.
- remove: ids of layers to delete (e.g. "L2"). Never list a layer here that is in replace.
- restyle: changes to existing layers by id. Use color "" and width 0 to leave them unchanged. Width is in pixels (1 thin, 2 normal, 4 bold). labels: show or hide the names of a layer's features ("label the parks", "show the riding names").
Leave arrays empty when nothing of that kind changes.
Example 1. Map: places ["Guelph, Ontario, Canada"]; layers L1 "parks" = Parks, L2 "roads" = All roads.
Instruction: "swap the roads for cycle paths and make the parks green"
Answer: {"title":"","places":[],"add":[],"replace":[{"layer":"L2","phrase":"cycle paths","osm":"highway=cycleway"}],"remove":[],"restyle":[{"layer":"L1","color":"#2e8b57","width":0,"dash":"unchanged","visible":"unchanged","labels":"unchanged"}]}
Example 2. Map: places ["Guelph, Ontario, Canada"]; layers L1 "parks" = Parks.
Instruction: "show it for hamilton and burlington instead"
Answer: {"title":"","places":["Hamilton, Ontario, Canada","Burlington, Ontario, Canada"],"add":[],"replace":[],"remove":[],"restyle":[]}`;

export function editRequest(specDescription, text) {
  return completeJSON(EDIT_SYSTEM, PROMPTS.edit.user(specDescription, text), EDIT_SCHEMA);
}

// The prompts as data, for tools/bench.mjs (which replays them against a
// local copy of the model).
export const PROMPTS = {
  parse: { system: PARSE_SYSTEM, schema: PARSE_SCHEMA, user: (text) => text },
  edit: {
    system: EDIT_SYSTEM,
    schema: EDIT_SCHEMA,
    user: (specDescription, text) => `Current map:\n${specDescription}\n\nInstruction: ${text}`,
  },
};
