import test from "node:test";
import assert from "node:assert/strict";
import { keyFor } from "../tools/media.mjs";

test("pictures go to site/<folder>/<name>.<hash of the bytes>.<ext>", () => {
  const a = keyFor("blog", "/tmp/My Shot (2).WEBP", Buffer.from("one"));
  assert.match(a, /^site\/blog\/my-shot-2\.[0-9a-f]{10}\.webp$/);
  assert.equal(keyFor("blog", "x/My Shot (2).webp", Buffer.from("one")), a);
  assert.notEqual(keyFor("blog", "my-shot-2.webp", Buffer.from("two")), a);
  assert.throws(() => keyFor("Blog!", "a.webp", Buffer.from("")), /folder/);
  assert.throws(() => keyFor("blog", "notes.txt", Buffer.from("")), /not a picture/);
});
