// tools/serve.mjs: a build in --goblins by range, as files.furfle.com serves it, and a
// region's cut (tools/goblin/region.mjs) only by the ranges it has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

test("serve: a build's files by range, and a cut's only where it has them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "serve-"));
  mkdirSync(join(dir, "kw"));
  writeFileSync(join(dir, "kw/tiles.0.pack"), Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)));
  writeFileSync(join(dir, "kw/index.json"), "{}");
  writeFileSync(join(dir, "kw/region.json"), JSON.stringify({ files: { "tiles.0.pack": [[100, 200]] } }));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [new URL("../tools/serve.mjs", import.meta.url).pathname, String(port), "--goblins", dir], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await once(server.stdout, "data");
    const at = (path, range) => fetch(`http://localhost:${port}${path}`, range ? { headers: { Range: range } } : {});
    const r = await at("/goblins/kw/tiles.0.pack", "bytes=150-159");
    assert.equal(r.status, 206);
    assert.equal(r.headers.get("content-range"), "bytes 150-159/1000");
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], Array.from({ length: 10 }, (_, i) => 150 + i));
    assert.equal((await at("/goblins/kw/tiles.0.pack", "bytes=250-310")).status, 416);
    assert.equal((await at("/goblins/kw/tiles.0.pack", "bytes=0-9")).status, 416);
    assert.equal((await at("/goblins/kw/index.json")).status, 200);
    assert.equal((await at("/goblins/kw/%2e%2e%2f%2e%2e%2f%2e%2e%2fetc%2fpasswd")).status, 404);
    // The site's own files by range too.
    assert.equal((await at("/package.json", "bytes=0-0")).status, 206);
  } finally {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
