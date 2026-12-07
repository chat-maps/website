// Tests for the model-output parsing in js/llm.js. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseModelJSON } from "../js/llm.js";

test("parseModelJSON accepts plain JSON", () => {
  assert.deepEqual(parseModelJSON('{"a":1}'), { a: 1 });
});

test("parseModelJSON strips a leading think block", () => {
  const text = '<think>\n\n</think>\n\n{"title":"Kitchener","places":["Kitchener, Ontario, Canada"]}';
  assert.deepEqual(parseModelJSON(text), { title: "Kitchener", places: ["Kitchener, Ontario, Canada"] });
  assert.deepEqual(parseModelJSON('<think>plan: use {braces}</think>{"b":2}'), { b: 2 });
});

test("parseModelJSON takes the JSON object out of surrounding text", () => {
  assert.deepEqual(parseModelJSON('Here you go:\n```json\n{"c":[1,2]}\n```'), { c: [1, 2] });
});

test("parseModelJSON rejects text without JSON", () => {
  assert.throws(() => parseModelJSON("<think></think> sorry"), /invalid JSON/);
});

// ---- cached-model detection ----
import { cachedModels, largestModel } from "../js/llm.js";

const HF = (id) => `https://huggingface.co/mlc-ai/${id}/resolve/main/`;

function fakeCaches(files) {
  const cache = {
    keys: async () => Object.keys(files).map((url) => ({ url })),
    match: async (url) => (url in files ? new Response(JSON.stringify(files[url])) : undefined),
  };
  return { has: async (name) => name === "webllm/model", open: async () => cache };
}

function model(id, shards, { missing = [], manifest = "tensor-cache.json" } = {}) {
  const files = { [HF(id) + manifest]: { records: shards.map((s) => ({ dataPath: s })) } };
  for (const s of shards) if (!missing.includes(s)) files[HF(id) + s] = "bytes";
  return files;
}

test("cachedModels finds complete downloads for this GPU's variant only", async () => {
  const caches = fakeCaches({
    ...model("Qwen3-1.7B-q4f16_1-MLC", ["params_shard_0.bin", "params_shard_1.bin"]),
    ...model("Qwen3-0.6B-q4f16_1-MLC", ["params_shard_0.bin"], { manifest: "ndarray-cache.json" }), // older WebLLM
    ...model("Qwen3-4B-q4f16_1-MLC", ["params_shard_0.bin", "params_shard_1.bin"], { missing: ["params_shard_1.bin"] }),
    ...model("Qwen3-8B-q4f32_1-MLC", ["params_shard_0.bin"]),
  });
  const f16 = await cachedModels(true, caches);
  assert.deepEqual([...f16].sort(), ["Qwen3-0.6B", "Qwen3-1.7B"]); // 4B is partial, 8B is the f32 variant
  assert.equal(largestModel(f16), "Qwen3-1.7B");
  assert.deepEqual([...(await cachedModels(false, caches))], ["Qwen3-8B"]);
});

test("cachedModels copes with no cache", async () => {
  assert.equal((await cachedModels(true, undefined)).size, 0);
  assert.equal((await cachedModels(true, { has: async () => false })).size, 0);
  assert.equal(largestModel(new Set()), null);
});

test("models are listed smallest first and the default is one of them", async () => {
  const { MODELS, DEFAULT_MODEL } = await import("../js/llm.js");
  assert.deepEqual(MODELS.map((m) => m.vram), [...MODELS.map((m) => m.vram)].sort((a, b) => a - b));
  assert.ok(MODELS.some((m) => m.id === DEFAULT_MODEL));
});

test("describeUsage says where a reply's time went", async () => {
  const { describeUsage } = await import("../js/llm.js");
  assert.equal(describeUsage({ prompt_tokens: 1534, completion_tokens: 58, extra: { prefill_tokens_per_s: 2100.4, decode_tokens_per_s: 31.2 } }), "1534 prompt tokens (2100/s), 58 reply tokens (31/s)");
  assert.equal(describeUsage({ prompt_tokens: 10, completion_tokens: 2 }), "10 prompt tokens, 2 reply tokens");
  assert.equal(describeUsage(undefined), "");
});
