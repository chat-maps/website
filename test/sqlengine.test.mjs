import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { keyOf, sources } from "../tools/sql-rs/engine.mjs";
import { openEngine } from "../js/sqlwasm/engine.js";

test("the SQL engine's key: of all it's built from, and nothing else", () => {
  const root = fileURLToPath(new URL("..", import.meta.url)), files = sources();
  for (const f of ["tools/sql-rs/Cargo.lock", "tools/sql-rs/.cargo/config.toml", "tools/sql-rs/src/web.rs", "tools/sql-rs/src/abbr.txt", "tools/goblin-rs/src/codec.rs", "js/goblin/kinds.js"]) assert.ok(files.includes(f), f);
  assert.ok(!files.includes("js/shared/live.js") && !files.some((f) => f.endsWith(".sql")));
  const dir = mkdtempSync(join(tmpdir(), "engine-"));
  try {
    for (const f of files) cpSync(join(root, f), join(dir, f), { recursive: true });
    assert.equal(keyOf(dir), keyOf());
    appendFileSync(join(dir, "tools/goblin-rs/src/codec.rs"), "\n");
    assert.notEqual(keyOf(dir), keyOf());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the engine, crashed: says why, and the next query runs", () => {
  // (An answer to a read longer than any there is room for: the engine panics making it.)
  const engine = openEngine(new WebAssembly.Module(readFileSync(new URL("../js/sqlwasm/furfle_sql.wasm", import.meta.url))), () => [{ length: 2 ** 32 - 65536 }]);
  for (let i = 0; i < 2; i++) {
    assert.throws(() => engine.query("select count(*) from pois where within(geom, 'Kitchener')"), /^Error: the engine failed: a bug \(.*capacity overflow/s);
    assert.deepEqual(engine.query("select 2").rows, [[2]]);
  }
});
