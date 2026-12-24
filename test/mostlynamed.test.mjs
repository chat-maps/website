// Tests for things that may be a name ("ski areas", "burger king"): found
// only where that's most of a name (js/map/core/data.js mostlyNamed). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mostlyNamed } from "../js/map/core/data.js";

test("a thing that may be a name: only where it's most of the name", () => {
  // Whistler: a sign at a ski hill, found for "ski areas in whistler" over the ski areas.
  assert.ok(!mostlyNamed("ski areas", { tourism: "information", name: "Search Ski Areas, Lifts, and Runs Stuie's Slope" }));
  assert.ok(mostlyNamed("burger king", { amenity: "fast_food", name: "Burger King" }));
  assert.ok(mostlyNamed("home depot", { shop: "doityourself", name: "The Home Depot" }));
  assert.ok(mostlyNamed("home depot", { shop: "doityourself", name: "Home Depot Kitchener", brand: "The Home Depot" }));
  assert.ok(mostlyNamed("victoria park", { leisure: "park", name: "Victoria Park" }));
  assert.ok(mostlyNamed("bike lanes", { "name:en": "Bike Lanes", name: "Pistes cyclables" }));
  assert.ok(!mostlyNamed("bike lanes", { name: "No Bike Lanes On This Bridge Sorry" }));
  assert.ok(!mostlyNamed("ski areas", { landuse: "winter_sports", name: "Whistler Blackcomb", description: "ski areas" }));
});
