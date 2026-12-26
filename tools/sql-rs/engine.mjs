// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's engine (js/sqlwasm/furfle_sql.wasm, not in git), as built from this
// checkout's sources by .github/workflows/sql-wasm-release.yml and named by their hash.
//   node tools/sql-rs/engine.mjs        puts it in js/sqlwasm/, if there's one (npm ci runs it)
//   node tools/sql-rs/engine.mjs key    prints the hash; stamp: says what's there is of it
// None published: the SQL page won't work, but the rest of the site does, so npm ci only warns.
// Not Cloudflare's build of a commit, nor CI's (engine.mjs wait): it waits, as it may start
// before the workflow is done, then fails, and the site stays as it was.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const RELEASE = "https://github.com/chat-maps/website/releases/download/sql-engine";
const WASM = join(ROOT, "js/sqlwasm/furfle_sql.wasm"), STAMP = `${WASM}.key`;
const WAIT_MS = 10 * 60 * 1000, EVERY_MS = 10000;

/** What the engine is made of: its folder's own, and what src/ takes from elsewhere. (Not
 *  js/shared/live.js: only the command line has that.) */
export function sources(root = ROOT) {
  const dir = "tools/sql-rs", read = (f) => readFileSync(join(root, f), "utf8");
  const src = readdirSync(join(root, dir, "src"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(root.length).replaceAll("\\", "/").replace(/^\//, ""));
  const out = new Set([...["Cargo.toml", "Cargo.lock", ".cargo/config.toml", "wasm.sh"].map((f) => `${dir}/${f}`), ...src]);
  for (const f of src.filter((f) => f.endsWith(".rs"))) for (const m of read(f).matchAll(/(?:#\[path = |include_(?:str|bytes)!\()"((?:\.\.\/)+[^"]+)"/g)) out.add(join(f, "..", m[1]).replaceAll("\\", "/"));
  out.delete("js/shared/live.js");
  return [...out].sort();
}
export function keyOf(root = ROOT) {
  const h = createHash("sha256");
  for (const f of sources(root)) { const b = readFileSync(join(root, f)); h.update(`${f}\0${b.length}\0`).update(b); }
  return h.digest("hex").slice(0, 16);
}

async function put(wait) {
  const key = keyOf(), url = `${RELEASE}/furfle_sql-${key}.wasm`;
  if (existsSync(WASM) && existsSync(STAMP) && readFileSync(STAMP, "utf8") === key) return console.log(`SQL engine: ${key}, already here`);
  const until = Date.now() + (wait ? WAIT_MS : 0);
  for (;;) {
    let why;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (res.ok) {
        const bytes = Buffer.from(await res.arrayBuffer());
        await WebAssembly.compile(bytes); // (whole, and an engine)
        writeFileSync(WASM, bytes);
        writeFileSync(STAMP, key);
        return console.log(`SQL engine: ${key}, prebuilt`);
      }
      why = `HTTP ${res.status}`;
    } catch (e) { why = e.cause?.message || e.message; }
    if (Date.now() >= until) {
      if (wait) process.exitCode = 1;
      return console.warn(`SQL engine: no prebuilt one for ${key} (${why}): the SQL page won't work here, unless tools/sql-rs/wasm.sh makes it`);
    }
    console.log(`SQL engine: waiting for ${key} (${why})`);
    await new Promise((r) => setTimeout(r, EVERY_MS));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "key") console.log(keyOf());
  else if (process.argv[2] === "stamp") writeFileSync(STAMP, keyOf());
  else await put(!!process.env.WORKERS_CI || process.argv[2] === "wait");
}
