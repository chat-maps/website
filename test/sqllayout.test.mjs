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
