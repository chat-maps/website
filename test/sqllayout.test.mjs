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

test("the map's popup: its × in sight, whatever's scrolled, and Escape closes it (#1222)", () => {
  const css = readFileSync(new URL("../css/sql.css", import.meta.url), "utf8");
  assert.match(css, /\.maplibregl-popup-close-button \{[^}]*[ ;]color: #6b7280/, "not the page's buttons' white");
  assert.match(css, /\.pop-scroll \{[^}]*overflow: auto/);
  assert.doesNotMatch(css, /\.maplibregl-popup-content[^{]*\{[^}]*overflow/, "the × doesn't scroll away");
  assert.match(js, /setDOMContent\(scroll\)/);
  assert.match(js, /e\.key === "Escape" && [^\n]*popup\?\.remove\(\)/);
});

test("on a phone, the map is above the table, and a tap on it doesn't scroll the page away", () => {
  const css = readFileSync(new URL("../css/sql.css", import.meta.url), "utf8");
  const phone = css.match(/@media \(max-width: 800px\) \{\n  html, body[^]*?\n\}/)[0];
  assert.match(phone, /#side \{ display: contents; \}/);
  const order = (id) => +phone.match(new RegExp(`#${id} \\{ order: (\\d)`))[1];
  assert.ok(order("map") < order("out") && order("out") < order("log"));
  const rows = readFileSync(new URL("../js/sqlpage/rows.js", import.meta.url), "utf8");
  assert.doesNotMatch(rows, /scrollBy\(/);
  assert.match(rows, /if \(scroller\(\)\) tr\.scrollIntoView/);
});
