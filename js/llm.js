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

// Where a reply's time went, from WebLLM's usage report: "1534 prompt tokens
// (2100/s), 58 reply tokens (31/s)". Missing figures are left out.
export function describeUsage(u) {
  if (!u) return "";
  const rate = (r) => (Number.isFinite(r) ? ` (${Math.round(r)}/s)` : "");
  const parts = [];
  if (u.prompt_tokens != null) parts.push(`${u.prompt_tokens} prompt tokens${rate(u.extra?.prefill_tokens_per_s)}`);
  if (u.completion_tokens != null) parts.push(`${u.completion_tokens} reply tokens${rate(u.extra?.decode_tokens_per_s)}`);
  return parts.join(", ");
}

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
    max_tokens: 900,
    response_format: { type: "json_object", schema: JSON.stringify(schema) },
    extra_body: { enable_thinking: false },
  });
  const raw = reply.choices[0].message.content;
  replyObserver?.({ model: loadedId, input: user, raw, ms: performance.now() - t0, usage: describeUsage(reply.usage) });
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

// ---- Request -> actions ----
// The model's whole job: turn one message into the places it names and a
// short list of actions, like function calls, against the current map (empty
// for a new map). The app does the rest: matching phrases to OSM tags,
// looking up places, checking layer ids.

export const WIDTHS = ["thinner", "thicker", "thin", "normal", "bold"];

// One shape per op, each with only its own fields.
const op = (name, properties) => ({
  type: "object",
  properties: { op: { type: "string", enum: [name] }, ...properties },
  required: ["op", ...Object.keys(properties)],
});
const layer = { type: "string" };
const text = { type: "string" };
// OSM tags, never empty: "shop=supermarket", "type=route route=bus|tram".
// No quotes or backslashes, so the string can't end early and run on.
const osm = { type: "string", pattern: '^[a-z][a-z0-9_:]*=[^"\\\\ ][^"\\\\]{0,80}$' };

const ACTIONS_SCHEMA = {
  type: "object",
  properties: {
    area: { type: "array", items: { type: "string" }, maxItems: 6 },
    actions: {
      type: "array",
      maxItems: 10,
      items: {
        anyOf: [
          op("add", { what: text, osm, color: text, labels: { type: "boolean" } }),
          op("replace", { layer, what: text, osm }),
          op("remove", { layer }),
          op("color", { layer, color: text }),
          op("width", { layer, width: { type: "string", enum: WIDTHS } }),
          op("labels", { layer, on: { type: "boolean" } }),
        ],
      },
    },
  },
  required: ["area", "actions"],
};

const ACTIONS_SYSTEM = `You edit a map. Reply with the places the message names and a list of actions, like function calls.
"Places named" and "Things named" are what the app found in the message, to help you; use them only as the message asks.
area: the places this message wants the map to cover, written as in "Places named". To add a place to the current area, list the current places too. [] when the message doesn't change the area.
actions: what to do to the layers, [] if nothing:
- add: draw a new kind of thing. what: short English name of the thing ("grocery stores"), translated if needed. osm: its OpenStreetMap tags as key=value pairs, | for alternatives ("shop=supermarket"). Copy them from "Things named" when the thing is listed there; otherwise give your best guess. color: a colour that suits it, or "". labels: true if the user wants the names shown.
- replace: an existing layer shows something else instead. For "replace X with Y", "swap X for Y" or "change X to Y": layer is X's id, what and osm describe Y.
- remove: delete a layer.
- color: change a layer's colour to a colour name (red, dark green, light blue, brown, emerald-600…).
- width: make a layer thinner, thicker, thin, normal or bold.
- labels: show (true) or hide (false) the names of a layer's features.
layer is always an id from the current map ("L1"); with no layers, the only possible action is add. Only do what the message asks.
Example. Map: no layers. Places named: none. Things named: bus stops (highway=bus_stop). Message: "bus stops"
{"area":[],"actions":[{"op":"add","what":"bus stops","osm":"highway=bus_stop","color":"","labels":false}]}
Example. Map: no layers. Places named: none. Things named: none. Message: "where are the ice rinks"
{"area":[],"actions":[{"op":"add","what":"ice rinks","osm":"leisure=ice_rink","color":"","labels":false}]}
Example. Map: no layers. Places named: Guelph, Ontario, Canada. Things named: libraries (amenity=library); bike lanes (highway=cycleway). Message: "libraries and bike lanes in Guelph, bike lanes in green"
{"area":["Guelph, Ontario, Canada"],"actions":[{"op":"add","what":"libraries","osm":"amenity=library","color":"","labels":false},{"op":"add","what":"bike lanes","osm":"highway=cycleway","color":"green","labels":false}]}
Example. Map: area Guelph; L1 "libraries", L2 "roads". Places named: none. Things named: roads (highway=primary|secondary, shown by L2); hiking trails (highway=path); libraries (amenity=library, shown by L1). Message: "swap the roads for hiking trails, label the libraries and make them thicker"
{"area":[],"actions":[{"op":"replace","layer":"L2","what":"hiking trails","osm":"highway=path"},{"op":"labels","layer":"L1","on":true},{"op":"width","layer":"L1","width":"thicker"}]}
Example. Map: area Guelph; L1 "libraries". Places named: Hamilton, Ontario, Canada; Burlington, Ontario, Canada. Things named: none. Message: "show it for hamilton and burlington"
{"area":["Hamilton, Ontario, Canada","Burlington, Ontario, Canada"],"actions":[]}`;

// hints: what the app found in the message: places ("Waterloo, Ontario,
// Canada", see spotPlaces in js/places.js) and things ("parks (leisure=park,
// shown by L1)", see spotThings in js/catalog.js).
const actionsUser = (mapDescription, text, { places = [], things = [] } = {}) =>
  `Current map:\n${mapDescription}\n\nPlaces named: ${places.join("; ") || "none"}.\nThings named: ${things.join("; ") || "none"}.\nMessage: ${text}`;

/** @returns {Promise<{area: string[], actions: object[]}>} */
export function requestActions(mapDescription, text, hints) {
  return completeJSON(ACTIONS_SYSTEM, actionsUser(mapDescription, text, hints), ACTIONS_SCHEMA);
}

// The prompt as data, for tools/bench.mjs (which replays it against a local
// copy of the model).
export const PROMPT = { system: ACTIONS_SYSTEM, schema: ACTIONS_SCHEMA, user: actionsUser };
