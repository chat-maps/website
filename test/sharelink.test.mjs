import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shareLink, specFromHash, isShareHash } from "../js/core/sharelink.js";
import { fromDoc, toDoc } from "../js/core/mapdoc.js";

const victoria = fromDoc(JSON.parse(readFileSync(new URL("./fixtures/maps/v1-victoria.json", import.meta.url))));
const hashOf = (link) => link.slice(link.indexOf("#"));

test("a share link opens the same map", async () => {
  const link = await shareLink(victoria, "https://maps.cldellow.com/");
  assert.match(link, /^https:\/\/maps\.cldellow\.com\/#map=1\.[A-Za-z0-9_-]+$/);
  assert.ok(isShareHash(hashOf(link)));
  assert.deepEqual(toDoc(await specFromHash(hashOf(link))), toDoc(victoria));
});

test("a share link is short enough to paste in a chat", async () => {
  const link = await shareLink(victoria, "https://maps.cldellow.com/");
  assert.ok(link.length < 800, `${link.length} characters`);
});

test("a cut-off link says so", async () => {
  const hash = hashOf(await shareLink(victoria, "x"));
  await assert.rejects(specFromHash(hash.slice(0, hash.length / 2)), /damaged or cut off/);
});

test("a link from a newer app is refused, not misread", async () => {
  await assert.rejects(specFromHash("#map=2.abc"), /newer version/);
  assert.ok(!isShareHash("#something-else"));
});
