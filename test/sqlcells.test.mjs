// The SQL page's result cells (js/sqlpage/cells.js): which link to openstreetmap.org.
import test from "node:test";
import assert from "node:assert/strict";
import { osmUrl, webLink } from "../js/sqlpage/cells.js";

test("a value shaped like an OSM id links to it, in any column; nothing else", () => {
  assert.equal(osmUrl("w45"), "https://www.openstreetmap.org/way/45");
  assert.equal(osmUrl("n12"), "https://www.openstreetmap.org/node/12");
  assert.equal(osmUrl("r3"), "https://www.openstreetmap.org/relation/3");
  for (const v of ["x45", "w", "w45a", " w45", "W45", 45, null]) assert.equal(osmUrl(v), null, String(v));
});

test("a value that's a web address links to it, shorter; nothing else does (#1345)", () => {
  assert.deepEqual(webLink("https://www.example.com/"), { href: "https://www.example.com/", text: "example.com" });
  assert.deepEqual(webLink("http://example.com/menu?x=1"), { href: "http://example.com/menu?x=1", text: "example.com/menu?x=1" });
  assert.equal(webLink(`https://example.com/${"a".repeat(80)}`).text.length, 60, "long ones cut");
  for (const v of ["javascript:alert(1)", "example.com", "see https://example.com", "https://exa mple.com", "ftp://example.com", "https://", 5, null]) assert.equal(webLink(v), null, String(v));
});
