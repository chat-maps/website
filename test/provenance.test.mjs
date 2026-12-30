// SPDX-License-Identifier: AGPL-3.0-only
// What the site's data requests say of themselves (js/shared/provenance.js, tools/build.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { saying } from "../js/shared/provenance.js";
import { versionOf } from "../tools/build.mjs";

test("provenance: a read of files.furfle.com's says the page and version, any other nothing", () => {
  const got = [], f = saying((url, init) => got.push([url, init]), "/map?site=20261226-69180b7");
  f("https://files.furfle.com/site/x.bin", { headers: { Range: "bytes=0-9" } });
  f("https://example.com/x.csv", { credentials: "omit" });
  f("/data/x.json");
  assert.deepEqual(got, [
    ["https://files.furfle.com/site/x.bin", { headers: { Range: "bytes=0-9" }, referrer: "/map?site=20261226-69180b7", referrerPolicy: "no-referrer-when-downgrade" }],
    ["https://example.com/x.csv", { credentials: "omit" }],
    ["/data/x.json", undefined],
  ]);
});

test("provenance: a version is its commit's day and hash; none outside git", () => {
  assert.match(versionOf(new URL("..", import.meta.url).pathname), /^20\d{6}-[0-9a-f]{7}$/);
  assert.equal(versionOf("/"), null);
});
