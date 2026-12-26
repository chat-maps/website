// Every relation of a sidecar, looked up by its id in the packs built from it (#685:
// relations.bin), as the SQL page's engine reads them: each found, itself, and an id no
// relation has, none. And its ways and nodes the same (#798: ways.bin, nodes.bin), every 200th
// of each (SAMPLE, else; 1: every one).
//   node tools/goblin/relations.mjs SIDECAR PACKS
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { decodeRecords } from "./recbin.mjs";
import { unpackSync } from "./unpack.mjs";
import { openSql } from "../sql/index.mjs";
import { published, serving } from "../../test/goblin.helper.mjs";

const [src, packs] = process.argv.slice(2);
if (!packs) throw new Error("usage: relations.mjs SIDECAR PACKS");
const sidecar = JSON.parse(readFileSync(`${src}/index.json`, "utf8"));
const ext = sidecar.tileExt || "json.gz";
const ids = { r: new Set(), w: new Set(), n: new Set() };
for (const t of sidecar.tiles) {
  const data = readFileSync(`${src}/tiles/${t.tip}.${ext}`);
  const raw = ext.endsWith(".zst") ? zstdDecompressSync(data) : unpackSync(data);
  for (const r of ext.startsWith("rec.") ? decodeRecords(raw) : JSON.parse(raw.toString())) ids[r.t].add(r.id);
}
// (A copy of the packs, as published: the engine reads only those.)
const dir = mkdtempSync(join(tmpdir(), "relations-"));
let server;
try {
  cpSync(packs, dir, { recursive: true });
  await published(dir);
  mkdirSync(join(dir, "names"), { recursive: true });
  writeFileSync(join(dir, "names/index.json"), "{}");
  server = await serving(dir);
  const every = +(process.env.SAMPLE || 200);
  await Promise.all([["r", "relations"], ["w", "ways"], ["n", "nodes"]].map(async ([t, name]) => {
    const sql = await openSql({ goblin: server.url, names: `${server.url}/names`, cache: 0 });
    const all = [...ids[t]].sort((a, b) => a - b), asked = t === "r" ? all : all.filter((_, i) => i % every === 0);
    const none = [all.at(-1) + 1, 1e12 - 1];
    let bytes = 0;
    for (let i = 0; i < asked.length || !i; i += 500) {
      const want = asked.slice(i, i + 500);
      const got = await sql.query(`select osm from pois where osm in (${[...want, ...none].map((id) => `'${t}${id}'`).join(",")})`, { budget: 1000 });
      const have = got.rows.flat().sort().join(), said = want.map((id) => `${t}${id}`).sort().join();
      if (have !== said) throw new Error(`${name}: asked for ${said.slice(0, 200)}…, got ${have.slice(0, 200)}…`);
      bytes += got.bytes;
    }
    console.log(`${asked.length} of ${all.length} ${name}, each found by its id; ${(bytes / 1e6).toFixed(1)} MB read`);
    await sql.close();
  }));
} finally {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
}
