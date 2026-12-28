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
  assert.deepEqual(webLink("https://www.example.com/"), { href: "https://www.example.com/", text: "example.com", title: "https://www.example.com/" });
  assert.equal(webLink("http://example.com/menu?x=1").text, "example.com/menu?x=1");
  assert.equal(webLink(`https://example.com/${"a".repeat(80)}`).text.length, 60, "long ones cut");
  // [text](url): that text.
  assert.deepEqual(webLink("[map](https://www.openstreetmap.org/#map=17/43.46/-80.52)"), { href: "https://www.openstreetmap.org/#map=17/43.46/-80.52", text: "map", title: "https://www.openstreetmap.org/#map=17/43.46/-80.52" });
  for (const v of ["[map](javascript:alert(1))", "[map](example.com)", "see [map](https://example.com)", "[](https://example.com)"]) assert.equal(webLink(v), null, v);
  for (const v of ["javascript:alert(1)", "example.com", "see https://example.com", "https://exa mple.com", "ftp://example.com", "https://", 5, null]) assert.equal(webLink(v), null, String(v));
});
