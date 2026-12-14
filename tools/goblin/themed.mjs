// A goblin sidecar (tools/goblin/build.mjs's JSON tiles) as "goblin-5": one file of
// tiles read by byte range, each tile a head (js/goblin/themes.js), its way names
// (wayNamesOf), its records theme by theme, then its huge shapes one by one, each part gzipped on its own
// (js/goblin/codec.js, version 4; goblin-4 to -2 were the same with versions 3 to 1).
// Coordinates go on a ~2 m grid first (tools/goblin/grid.mjs; GRID=1: left at ~1 m).
//   node tools/goblin/themed.mjs SIDECAR_DIR OUTDIR
import { readFile, writeFile, mkdir, open } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { encodeTile, decodeTile, stored } from "../../js/goblin/codec.js";
import { THEMES, themeOf, headOf, wayNamesOf } from "../../js/goblin/themes.js";
import { queryKeys } from "./keys.mjs";
import { onGrid } from "./grid.mjs";

const [src, out] = process.argv.slice(2);
const index = JSON.parse(await readFile(`${src}/index.json`, "utf8"));
await mkdir(out, { recursive: true });
const fh = await open(`${out}/tiles.pack`, "w");
const gz = (b) => gzipSync(b, { level: 9 });
// The keys a query can test: only theirs keep values in a head. (KEYS=all: every key.)
const keys = process.env.KEYS === "all" ? null : queryKeys();
// A shape bigger than this (as JSON) is read apart: about 1,500 points.
const BIG = 20000;
const grid = { coarse: 0, fine: 0 };
let offset = 0, heads = 0, bigBytes = 0, wayNameBytes = 0;
const perTheme = THEMES.map(() => 0);
for (const t of index.tiles) {
  const raw = JSON.parse(gunzipSync(await readFile(`${src}/tiles/${t.tip}.json.gz`)));
  const all = process.env.GRID === "1" ? raw : onGrid(raw, grid);
  // Huge shapes (a country, a long route) apart, after the themes: read only for a
  // feature that matched. The head says where each is, and the feature's tags and
  // box, so a query knows from the head alone which it will want: [type, id, "g"|"o",
  // offset from the end of the themes, bytes, tags, bbox].
  const bigs = [], big = [];
  let at = 0;
  const records = all.map((r) => {
    let out = r;
    for (const kind of ["g", "o"]) {
      if (!r[kind] || JSON.stringify(r[kind]).length <= BIG) continue;
      const b = gz(encodeTile([{ t: r.t, id: r.id, tags: {}, p: r.p, g: r[kind] }], 4));
      bigs.push(b);
      big.push([r.t, r.id, kind, at, b.length, r.tags, r.b]);
      at += b.length;
      out = { ...out };
      delete out[kind];
    }
    return out;
  });
  const head = gz(JSON.stringify({ ...headOf(records, { keys }), big }));
  const parts = THEMES.map(() => []);
  for (const r of records) parts[themeOf(r)].push(r);
  // Each theme's records with whole tag sets, or with key sets and values: the smaller.
  const chunks = parts.map((rs) => {
    if (!rs.length) return Buffer.alloc(0);
    const a = gz(encodeTile(rs, 4)), b = gz(encodeTile(rs, 4, { keysets: true }));
    return b.length < a.length ? b : a;
  });
  parts.forEach((rs, i) => { if (rs.length && !isDeepStrictEqual(decodeTile(gunzipSync(chunks[i]), 4), rs.map(stored))) throw new Error(`tile ${t.tip} theme ${THEMES[i]}: round trip differs`); });
  const names = gz(wayNamesOf(parts));
  for (const b of [head, names, ...chunks, ...bigs]) await fh.write(b);
  Object.assign(t, { offset, head: head.length, wayNames: names.length, chunks: chunks.map((c) => c.length), big: at });
  t.bytes = head.length + names.length + chunks.reduce((n, c) => n + c.length, 0) + at;
  wayNameBytes += names.length;
  bigBytes += at;
  offset += t.bytes;
  heads += head.length;
  chunks.forEach((c, i) => (perTheme[i] += c.length));
}
await fh.close();
Object.assign(index, { format: "goblin-5", pack: "tiles.pack", themes: THEMES });
await writeFile(`${out}/index.json`, JSON.stringify(index));
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
if (grid.coarse + grid.fine) console.log(`grid: ${grid.coarse} lines at ~2 m, ${grid.fine} kept at ~1 m`);
console.log(`${index.tiles.length} tiles, ${mb(offset)}: heads ${mb(heads)}, way names ${mb(wayNameBytes)}, huge shapes ${mb(bigBytes)}; ${THEMES.map((n, i) => `${n} ${mb(perTheme[i])}`).join(", ")}`);
