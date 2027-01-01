// The message for a page whose planet build has been deleted (js/pages/gone.js, #1465).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { goneWatch, buildsOf } from "../js/pages/gone.js";
import { LIVE_GOBLIN, LIVE_NAMES } from "../js/shared/live.js";

const said = (a, b) => `export const LIVE_GOBLIN = "${a}";\nexport const LIVE_NAMES = "${b}";\n`;
const mine = ["planet-1a", "planet-names-1a"];
function watch(text, more = {}) {
  const w = { shown: 0, asked: 0, at: 0 };
  w.gone = goneWatch({ mine, show: () => w.shown++, fetch: async () => { w.asked++; if (text instanceof Error) throw text; return { ok: true, text: async () => text }; }, now: () => w.at, ...more });
  return w;
}

test("live.js's own text is read as the page's builds", () => {
  assert.deepEqual(buildsOf(readFileSync(new URL("../js/shared/live.js", import.meta.url), "utf8")), [LIVE_GOBLIN, LIVE_NAMES]);
});

test("a file not there, and another build live: said once", async () => {
  const w = watch(said("planet-2a", "planet-names-2a"));
  await Promise.all([w.gone("goblin: ways.7.bin: HTTP 404"), w.gone("goblin: ways.8.bin: HTTP 404")]);
  w.at = 120_000;
  await w.gone("names: names.1.bin: HTTP 404");
  assert.deepEqual([w.shown, w.asked], [1, 1]);
});

test("nothing said: another error, the same build live, a build given by the address, or no telling", async () => {
  const newer = said("planet-2a", "planet-names-2a");
  for (const [w, message, asked] of [
    [watch(newer), "goblin: ways.7.bin: HTTP 503", 0],
    [watch(newer), undefined, 0],
    [watch(newer, { pinned: true }), "HTTP 404", 0],
    [watch(said(...mine)), "HTTP 404", 1],
    [watch("<!doctype html>"), "HTTP 404", 1],
    [watch(new Error("offline")), "HTTP 404", 1],
  ]) {
    await w.gone(message);
    assert.deepEqual([w.shown, w.asked], [0, asked], message);
  }
});

test("asked again a minute later, not at every failed read", async () => {
  const w = watch(said(...mine));
  for (const at of [0, 1000, 59_000, 61_000]) { w.at = at; await w.gone("HTTP 404"); }
  assert.equal(w.asked, 2);
});

test("a layer of the latest edits not there: said, whatever build's live, and however it was given", async () => {
  for (const message of ["latest/day-20261231b-1.layer: HTTP 404", "goblin: new-20261231b-1.layer: HTTP 404"]) {
    const w = watch(said(...mine), { pinned: true });
    await w.gone(message);
    await w.gone(message);
    assert.deepEqual([w.shown, w.asked], [1, 0]);
  }
});
