import { test } from "node:test";
import assert from "node:assert/strict";
import { TAILWIND, DEFAULT_COLORS, resolveColor, colorName } from "../js/map/core/colors.js";

test("the Tailwind table: 22 hues of 11 shades", () => {
  assert.equal(Object.keys(TAILWIND).length, 22);
  for (const shades of Object.values(TAILWIND)) assert.equal(Object.values(shades).filter((c) => /^#[0-9a-f]{6}$/.test(c)).length, 11);
  assert.equal(TAILWIND.emerald[600], "#059669");
});

test("defaults: eight hues at 600", () => {
  assert.deepEqual(DEFAULT_COLORS.map(colorName), ["red", "blue", "green", "orange", "purple", "cyan", "pink", "yellow"]);
});

test("colour names from requests", () => {
  const cases = {
    red: "#dc2626", "Dark Green": "#166534", "light blue": "#60a5fa", "very dark blue": "#1e3a8a",
    "emerald-600": "#059669", "sky 300": "#7dd3fc", brown: "#92400e", grey: "#6b7280", gray: "#6b7280",
    black: "#171717", white: "#ffffff", navy: "#1e3a8a", "#F00": "#ff0000", "#abcdef": "#abcdef",
  };
  for (const [name, hex] of Object.entries(cases)) assert.equal(resolveColor(name), hex, name);
  for (const bad of ["burgundy", "dark", "very red", "green-123", "", null, "dark emerald-600"]) assert.equal(resolveColor(bad), null, String(bad));
});

test("names for colours, for describing the map", () => {
  assert.equal(colorName("#166534"), "dark green");
  assert.equal(colorName("#92400e"), "brown");
  // Tailwind's browns are oranges: lighter ones are our own.
  for (const name of ["light brown", "pale brown", "dark brown", "tan"]) assert.equal(colorName(resolveColor(name)), name);
  assert.notEqual(resolveColor("light brown"), resolveColor("amber"));
  assert.equal(colorName("#ffffff"), "white");
  assert.equal(colorName("#d1495b"), "rose-500"); // nearest, for colours picked by hand
});
