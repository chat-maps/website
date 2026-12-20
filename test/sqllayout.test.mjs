// The SQL page's side and its requests' drawer (sql.html, js/sql/sql.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../sql.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../js/sql/sql.js", import.meta.url), "utf8");

test("the requests' drawer starts shut, and the page remembers it opened", () => {
  assert.match(html, /<button id="log-open"[^>]*aria-expanded="false"/);
  assert.match(html, /<div id="log-body"[^>]*hidden>/);
  assert.match(js, /localStorage\.getItem\(LOG_OPEN\) === "1"/);
  assert.match(js, /localStorage\.setItem\(LOG_OPEN, "1"\)/);
});

test("the downloads sit on the status line; the stats under Details", () => {
  assert.match(html, /<div class="status">[^\n]*id="downloads"/);
  assert.match(html, /<p id="stats" class="stats" hidden>/);
  assert.match(js, /\$\("stats"\)\.hidden = !open;/);
});
