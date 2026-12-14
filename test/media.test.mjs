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

test("sizeOf reads width and height from a picture's first bytes", async () => {
  const { sizeOf } = await import("../tools/media.mjs");
  const png = Buffer.alloc(24); Buffer.from("\x89PNG\r\n\x1a\n", "latin1").copy(png); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
  assert.deepEqual(sizeOf(png), [640, 480]);
  const gif = Buffer.from("GIF89a\x20\x03\x58\x02", "latin1");
  assert.deepEqual(sizeOf(gif), [800, 600]);
  const vp8x = Buffer.alloc(30); vp8x.write("RIFF", 0, "latin1"); vp8x.write("WEBPVP8X", 8, "latin1"); vp8x.writeUIntLE(1799, 24, 3); vp8x.writeUIntLE(1979, 27, 3);
  assert.deepEqual(sizeOf(vp8x), [1800, 1980]);
  assert.deepEqual(sizeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1016">')), [900, 1016]);
  assert.deepEqual(sizeOf(Buffer.from('<svg viewBox="0 0 120 40">')), [120, 40]);
  assert.equal(sizeOf(Buffer.from("hello")), null);
});
