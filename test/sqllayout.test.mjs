// The SQL page's side and its requests' drawer (sql.html, js/sqlpage/sql.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../sql.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../js/sqlpage/sql.js", import.meta.url), "utf8");

test("the requests' drawer starts shut, and the page remembers it opened", () => {
  assert.match(html, /<button id="log-open"[^>]*aria-expanded="false"/);
  assert.match(html, /<div id="log-body"[^>]*hidden>/);
  assert.match(js, /localStorage\.getItem\(LOG_OPEN\) === "1"/);
  assert.match(js, /localStorage\.setItem\(LOG_OPEN, "1"\)/);
});

test("the downloads sit on the status line; Details, a line for each table read", () => {
  assert.match(html, /<div class="status">[^\n]*id="downloads"/);
  assert.doesNotMatch(html, /id="stats"/);
  assert.match(html, /<ul id="details" class="details" hidden>/);
  assert.match(js, /\$\("details"\)\.replaceChildren\(\.\.\.lines\.map\(\(l\) => el\("li", "", l\)\)\)/);
});

test("a row clicked on the map: in a drawer docked to it, not a popup over what was clicked; Escape closes it", () => {
  const css = readFileSync(new URL("../css/sql.css", import.meta.url), "utf8");
  assert.match(css, /\.drawer \{[^}]*position: absolute;[^}]*right: 0;[^}]*bottom: 0/, "beside the map");
  assert.match(css, /@media \(max-width: 800px\) \{[^@]*\n  \.drawer \{ top: auto; left: 0;/, "at its foot on a phone");
  assert.match(css, /#map:has\(\.drawer:not\(\[hidden\]\)\) [^{]*maplibregl-ctrl-top-right[^{]*\{ right: var\(--drawer-w/, "its buttons beside it");
  assert.match(css, /\.drawer-scroll \{[^}]*overflow: auto/, "its × doesn't scroll away");
  assert.doesNotMatch(js, /maplibregl\.Popup\(/);
  assert.match(js, /e\.key === "Escape" && [^\n]*unpick\(\)/);
  assert.match(js, /if \(i < 0 && picked >= 0\) i = picked;/, "its shape stays picked out");
});

test("on a phone, the map is above the table, and a tap on it doesn't scroll the page away", () => {
  const css = readFileSync(new URL("../css/sql.css", import.meta.url), "utf8");
  const phone = css.match(/@media \(max-width: 800px\) \{\n  html, body[^]*?\n\}/)[0];
  assert.match(phone, /#side \{ display: contents; \}/);
  const order = (id) => +phone.match(new RegExp(`#${id} \\{ order: (\\d)`))[1];
  assert.ok(order("map") < order("out") && order("out") < order("log"));
  assert.match(phone, /#out:has\(> \.err\) \{ order: 0;/, "an error, above the map");
  const rows = readFileSync(new URL("../js/sqlpage/rows.js", import.meta.url), "utf8");
  assert.doesNotMatch(rows, /scrollBy\(/);
  assert.match(rows, /if \(scroller\(\)\) tr\.scrollIntoView/);
});
