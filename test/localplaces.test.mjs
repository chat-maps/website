// tools/local-places.mjs: the place index for tests, downloaded once into
// out/places/. Test files run in parallel processes and used to download it
// into one shared .part file: all but one crashed renaming it, and one could
// read a file mixed from two downloads (a flaky interpret test).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { localPlacesFetch } from "../tools/local-places.mjs";

const helper = new URL("../tools/local-places.mjs", import.meta.url).href;

function anIndex() {
  const tmp = mkdtempSync(join(tmpdir(), "local-places-"));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  // Big enough that downloads at once overlap (a copy here, not the network).
  const bytes = randomBytes(20_000_000);
  const name = `places-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}.bin`;
  writeFileSync(join(tmp, name), bytes);
  const dir = pathToFileURL(join(tmp, "out") + "/");
  return { tmp, bytes, name, dir, pointer: { url: pathToFileURL(join(tmp, name)).href } };
}

const read = async (fetchFn, url) => Buffer.from(await (await fetchFn(url, {})).arrayBuffer());

test("a copy that doesn't match its hash is downloaded again", async () => {
  const { tmp, bytes, name, dir, pointer } = anIndex();
  const f = localPlacesFetch(null, { pointer, dir });
  await read(f, pointer.url); // downloaded
  const kept = join(tmp, "out", name);
  writeFileSync(kept, Buffer.concat([bytes.subarray(0, 1000), Buffer.alloc(bytes.length - 1000)])); // spoilt
  const again = localPlacesFetch(null, { pointer, dir });
  assert.ok((await read(again, pointer.url)).equals(bytes));
  assert.ok(readFileSync(kept).equals(bytes), "put right on disk");
});

test("processes downloading it at once each get it whole", async () => {
  const { bytes, dir, pointer } = anIndex();
  const one = () =>
    new Promise((resolve) => {
      const code = `const { localPlacesFetch } = await import(${JSON.stringify(helper)});
        const f = localPlacesFetch(null, { pointer: ${JSON.stringify(pointer)}, dir: new URL(${JSON.stringify(dir.href)}) });
        const b = Buffer.from(await (await f(${JSON.stringify(pointer.url)}, {})).arrayBuffer());
        process.stdout.write(require("node:crypto").createHash("sha256").update(b).digest("hex"));`;
      const c = spawn(process.execPath, ["--input-type=commonjs", "-e", `(async () => { ${code} })().catch((e) => { process.stdout.write("error: " + e.message); })`]);
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.on("close", () => resolve(out));
    });
  const want = createHash("sha256").update(bytes).digest("hex");
  assert.deepEqual(await Promise.all([one(), one(), one(), one(), one(), one()]), Array(6).fill(want));
  assert.deepEqual(readdirSync(new URL(dir)).filter((f) => f.endsWith(".part")), [], "no files left behind");
});

test("a download that doesn't match its hash fails, and leaves nothing behind", async () => {
  const { tmp, bytes, dir } = anIndex();
  writeFileSync(join(tmp, "places-000000000000.bin"), bytes);
  const pointer = { url: pathToFileURL(join(tmp, "places-000000000000.bin")).href };
  await assert.rejects(read(localPlacesFetch(null, { pointer, dir }), pointer.url), /doesn't match its hash/);
  assert.deepEqual(readdirSync(new URL(dir)), []);
});
