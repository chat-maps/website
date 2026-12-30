// Every relation of a sidecar, looked up by its id in the packs built from it (#685:
// relations.bin), as the SQL page's engine reads them: each found, itself, and an id no
// relation has, none. And its ways and nodes the same (#798: ways.bin, nodes.bin), every 200th
// of each (SAMPLE, else; 1: every one). And a join to relations' members (#1316: members.bin),
// of every 20th relation: found, those the sidecar has.
//   node tools/goblin/relations.mjs SIDECAR PACKS
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { decodeRecords } from "./recbin.mjs";
import { openSql } from "../sql/index.mjs";
import { published, serving } from "../../test/goblin.helper.mjs";

const [src, packs] = process.argv.slice(2);
if (!packs) throw new Error("usage: relations.mjs SIDECAR PACKS");
const sidecar = JSON.parse(readFileSync(`${src}/index.json`, "utf8"));
const ext = sidecar.tileExt || "json.zst";
const ids = { r: new Set(), w: new Set(), n: new Set() };
for (const t of sidecar.tiles) {
  const data = readFileSync(`${src}/tiles/${t.tip}.${ext}`);
  const raw = zstdDecompressSync(data);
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
  const sql = await openSql({ goblin: server.url, names: `${server.url}/names`, cache: 0 });
  const asked = [...ids.r].sort((a, b) => a - b).filter((_, i) => i % Math.ceil(every / 10) === 0);
  const from = server.asked.length;
  let [members, found] = [0, 0];
  for (let i = 0; i < asked.length; i += 100) {
    const of = asked.slice(i, i + 100).map((id) => `'r${id}'`).join(",");
    const got = await sql.query(`with r as materialized (select members from pois where osm in (${of})) select m.value ->> 'osm', w.osm from r, json_each(r.members) m left join pois w on w.osm = m.value ->> 'osm'`, { budget: 1000 });
    for (const [want, had] of got.rows) if (had !== (ids[want[0]].has(+want.slice(1)) ? want : null)) throw new Error(`members: ${want}: got ${had}`);
    members += got.rows.length;
    found += got.rows.filter((r) => r[1]).length;
  }
  await sql.close();
  // (A relation with one member alone is looked up as any id is.)
  const files = (stem) => server.asked.slice(from).filter((f) => f.includes(`/${stem}.`)).length;
  console.log(`${asked.length} relations' ${members} members, ${found} of them there, each found; reads of members.bin: ${files("members")}, ways.bin: ${files("ways")}, nodes.bin: ${files("nodes")}`);
  if (!files("members")) throw new Error("members.bin: not read");
} finally {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
}
