// A region's cut of a build (#592): what the map needs to answer anything in a box,
// copied to a folder of the files' own layout, read as they are.
//   node tools/goblin/region.mjs BUILD w,s,e,n OUT
// BUILD: a build's URL (https://files.furfle.com/site/goblin/planet-20261219) or its name.
// Then: node tools/serve.mjs 8000 --goblins DIR (OUT's folder), and /map?cut=/goblins/<name>.
//
// How: the reader (js/goblin/index.js cut) reads what any query in the box would: every
// theme of every tile the box meets, and the huge shapes of what may be in it. Each range
// it reads is written where it is in the build's file. The files are sparse: what isn't
// read is a hole, no disk. region.json says which ranges each file has.
// The cut's index.json is the build's, without the head columns and the by-kind and
// named-areas copies (a query reads the tiles, which say the same), and with `region`:
// the reader then cuts a query's box to it.
// With them (js/core/cut.js): a place index of the places whose box meets the box (places/:
// data-places' regionIndex builds it from the published cell file, read by range), and of
// the boundary file (boundaries/) the outlines the box meets (its own
// spatial index says, read as the browser reads it) and the id index's pages for them.
// And a name index of its own (names/: goblin-rs names on the cut, with BBOX; js/core/cut.js
// reads it for pins): the planet's is 24 GB, sorted by name. Without the build's street
// crossings (no "king and university"). Its ranks the build's, from its name index's
// qrank.bin (#596: cutQrank), where it has one; else QRANK's file, or none.
import { mkdir, open, writeFile, readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openGoblin } from "../../js/goblin/index.js";
import { boundaryOf, BOUNDARIES } from "../../js/lib/data-places.js";
import { regionIndex } from "@cldellow/places/region";
import { PLACES } from "../../js/core/places.js";
import { cellOf } from "../../js/goblin/names.js";

const BUILDS = "https://files.furfle.com/site/goblin";

const rangeOf = (init) => {
  const h = init?.headers;
  const v = h instanceof Headers ? h.get("range") : h?.Range ?? h?.range;
  return /^bytes=(\d+)-(\d+)$/.exec(v || "");
};

/** Cuts `bbox` out of the build at `base` into the folder `out`, with the place index and
 *  boundaries (null for none): { files, bytes, tiles, outlines }. */
export async function cutRegion(base, bbox, out, { fetch: fetchFn = globalThis.fetch, places = PLACES, boundaries = BOUNDARIES, onProgress } = {}) {
  const r = await fetchFn(`${base}/index.json`);
  if (!r.ok) throw new Error(`region: ${base}/index.json: HTTP ${r.status}`);
  const index = await r.json();
  if (index.region) throw new Error(`region: ${base} is a region's cut already`);
  await mkdir(out, { recursive: true });
  const kept = new Map(); // file -> [[start, length]]
  const handles = new Map();
  const handle = async (file) => {
    if (!handles.has(file)) handles.set(file, (async () => { const p = join(out, file); await mkdir(dirname(p), { recursive: true }); await writeFile(p, "", { flag: "a" }); return open(p, "r+"); })());
    return handles.get(file);
  };
  const keep = async (file, start, bytes) => {
    await (await handle(file)).write(bytes, 0, bytes.length, start);
    if (!kept.has(file)) kept.set(file, []);
    kept.get(file).push([start, bytes.length]);
  };
  // Where each file read goes in the cut: the build's at its top, the boundaries' in theirs.
  const mounts = [[`${base}/`, ""], ...(boundaries ? [[boundaries, "boundaries/"]] : [])];
  const recording = async (url, init) => {
    const res = await fetchFn(url, init);
    const range = rangeOf(init);
    const mount = mounts.find(([m]) => String(url).startsWith(m));
    if (!res.ok || !range || !mount) return res;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const start = Number(range[1]), length = Number(range[2]) - start + 1;
    if (res.status !== 206 || bytes.length !== length) throw new Error(`region: ${url}: ${bytes.length} bytes, not ${length}`);
    await keep(mount[1] + String(url).slice(mount[0].length).split("?")[0], start, bytes);
    return new Response(bytes, { status: 206, headers: res.headers });
  };
  // The tiles alone: no head columns, no copies (they'd be read too, and aren't kept).
  const g = await openGoblin(base, { fetch: recording, columns: Infinity, kinds: Infinity, areas: false });
  const { tiles } = await g.cut(bbox, onProgress);
  // The tiles' list, whole, where it's a file of its own (2 MB for the planet): the reader
  // reads its pieces, but goblin-rs names it.
  if (index.tiles && !Array.isArray(index.tiles) && index.tiles.file) {
    const res = await fetchFn(`${base}/${index.tiles.file}`);
    if (!res.ok) throw new Error(`region: ${base}/${index.tiles.file}: HTTP ${res.status}`);
    await keep(index.tiles.file, 0, new Uint8Array(await res.arrayBuffer()));
  }
  // And the pack's parts' starts, where they're a file of their own (#584: tiles.parts.json):
  // the reader has its tiles' from their pieces, goblin-rs names reads them all.
  if (index.parts?.file) {
    const res = await fetchFn(`${base}/${index.parts.file}`);
    if (!res.ok) throw new Error(`region: ${base}/${index.parts.file}: HTTP ${res.status}`);
    await keep(index.parts.file, 0, new Uint8Array(await res.arrayBuffer()));
  }
  if (places) {
    // (Not the whole index, 37 MB: the region's places alone, a few kB for a city.)
    const { bytes, name, pointer } = await regionIndex(bbox, { index: places, fetch: fetchFn });
    await keep(`places/${name}`, 0, bytes);
    // (Its file named from where the pointer is: js/core/places.js.)
    await writeFile(join(out, "places/latest.json"), JSON.stringify(pointer, null, 1) + "\n");
    onProgress?.({ phase: "places", done: 1, total: 1 });
  }
  let outlines = 0;
  if (boundaries) {
    const res = await fetchFn(`${boundaries}boundaries.json`);
    if (!res.ok) throw new Error(`region: ${boundaries}boundaries.json: HTTP ${res.status}`);
    const pointer = await res.json();
    await mkdir(join(out, "boundaries"), { recursive: true });
    await writeFile(join(out, "boundaries/boundaries.json"), JSON.stringify(pointer));
    // The outlines the box meets, by the file's spatial index (flatgeobuf's reader, as the
    // census plugin's: it reads with the global fetch).
    await import("../../js/lib/flatgeobuf-geojson.min.js");
    const ids = [];
    const real = globalThis.fetch;
    globalThis.fetch = recording;
    try {
      const rect = { minX: bbox[0], minY: bbox[1], maxX: bbox[2], maxY: bbox[3] };
      for await (const f of globalThis.flatgeobuf.deserialize(`${boundaries}${pointer.fgb}`, { rect })) ids.push(f.properties.osm);
    } finally { globalThis.fetch = real; }
    // Each as the app looks it up: its line of the id index, then its bytes.
    let k = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (k < ids.length) {
        const id = ids[k++];
        await boundaryOf(id, { fetch: recording, base: boundaries });
        onProgress?.({ phase: "outlines", done: ++outlines, total: ids.length });
      }
    }));
  }
  for (const h of handles.values()) await (await h).close();
  const files = {};
  let bytes = 0;
  for (const [file, list] of [...kept].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    files[file] = merge(list);
    bytes += files[file].reduce((n, [, l]) => n + l, 0);
  }
  const { columns, kinds, areas, ...rest } = index;
  const made = { ...rest, region: { bbox, of: base, made: new Date().toISOString() } };
  await writeFile(join(out, "index.json"), JSON.stringify(made));
  await writeFile(join(out, "region.json"), JSON.stringify({ of: base, bbox, source: index.source, ...(places && { places }), ...(boundaries && { boundaries }), bytes, files }, null, 1) + "\n");
  return { files: Object.keys(files).length, bytes, tiles, outlines };
}

const GOBLIN_RS = fileURLToPath(new URL("../goblin-rs/target/release/goblin-rs", import.meta.url));

/** A cut's own name index, in OUT/names: goblin-rs names on its tiles in `bbox` (built
 *  first if it isn't: cargo). qrank: QRank's file (goblin-rs names QRANK), or "none". */
export function cutNames(out, bbox, { qrank = "none", bin = process.env.GOBLIN_RS || GOBLIN_RS, stdio = "ignore" } = {}) {
  if (bin === GOBLIN_RS && !existsSync(bin)) execFileSync("cargo", ["build", "--release", "--locked", "--quiet", "--manifest-path", fileURLToPath(new URL("../goblin-rs/Cargo.toml", import.meta.url))], { stdio: ["ignore", "ignore", "inherit"] });
  execFileSync(bin, ["names", out, join(out, "names")], { stdio, env: { ...process.env, BBOX: bbox.join(","), QRANK: qrank, AREAS: "", CROSSINGS: "" } });
}

/** The ranks a build's name index (at `namesBase`) gave the wikidata in `bbox`, from its
 *  qrank.bin (goblin-rs names write_qrank_cells, #596): only the blocks of the box's cells
 *  are read. Written to `file` as a QRANK file for goblin-rs names ("Entity,QRank", each
 *  rank as the least QRank it is, which goblin-rs reads back as that rank): how many Qs, or
 *  null where the index has none (built without QRank, or before #596). */
export async function cutQrank(namesBase, bbox, file, { fetch: fetchFn = globalThis.fetch } = {}) {
  const r = await fetchFn(`${namesBase}/index.json`);
  if (!r.ok) throw new Error(`region: ${namesBase}/index.json: HTTP ${r.status}`);
  const q = (await r.json()).qrank;
  if (!q) return null;
  const z = q.zoom, xy = (p) => cellOf(p, z).split("/").map(Number);
  const [x0, y1] = xy([bbox[0], bbox[1]]), [x1, y0] = xy([bbox[2], bbox[3]]);
  const key = (x, y) => x * 2 ** z + y;
  const ranks = new Map();
  for (const [first, last, offset, bytes] of q.blocks) {
    let meets = false;
    for (let x = Math.max(x0, Math.floor(first / 2 ** z)); x <= Math.min(x1, Math.floor(last / 2 ** z)) && !meets; x++) meets = key(x, y0) <= last && key(x, y1) >= first;
    if (!meets) continue;
    const res = await fetchFn(`${namesBase}/${q.file}`, { headers: { Range: `bytes=${offset}-${offset + bytes - 1}` } });
    if (!res.ok) throw new Error(`region: ${namesBase}/${q.file}: HTTP ${res.status}`);
    const b = gunzipSync(new Uint8Array(await res.arrayBuffer()));
    let at = 0;
    const get = () => { let n = 0, m = 1, c; do { c = b[at++]; n += (c & 127) * m; m *= 128; } while (c & 128); return n; };
    let cell = 0, id = 0;
    while (at < b.length) {
      const dc = get();
      if (dc) id = 0;
      cell += dc; id += get();
      const rank = b[at++];
      const x = Math.floor(cell / 2 ** z), y = cell % 2 ** z;
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) ranks.set(id, rank);
    }
  }
  await writeFile(file, "Entity,QRank\n" + [...ranks].map(([id, rank]) => `Q${id},${10 ** (rank / 10)}\n`).join(""));
  return ranks.size;
}

/** A build's name index's name (pipeline.sh NAMES_NAME): planet-20261219's is
 *  planet-names-20261219. */
export const namesOf = (base) => base.replace(/\/([a-z]+)-([^/]+)$/, "/$1-names-$2");

/** Ranges, [start, length], sorted, with those that overlap or touch made one. */
export function merge(list) {
  const out = [];
  for (const [s, l] of [...list].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && s <= last[0] + last[1]) last[1] = Math.max(last[1], s + l - last[0]);
    else out.push([s, l]);
  }
  return out;
}

/** A fetch that reads a cut (or any build) from its folder, as the reader asks:
 *  `${base}/file`, whole or by its Range header. A range a cut doesn't have (of a file it
 *  has in part, as region.json says) is an error, not the zeros of its file's holes. */
export async function folderFetch(dir, base = "region") {
  let have = null;
  try { have = JSON.parse(await readFile(join(dir, "region.json"), "utf8")).files; } catch {}
  return async (url, init) => {
    const file = String(url).slice(base.length + 1).split("?")[0];
    const m = rangeOf(init);
    if (!m) {
      try { return new Response(await readFile(join(dir, file))); } catch { return new Response("not found", { status: 404 }); }
    }
    const start = Number(m[1]), length = Number(m[2]) - start + 1;
    if (have?.[file] && !have[file].some(([s, l]) => s <= start && start + length <= s + l)) return new Response(`not in the region: ${file} ${start}+${length}`, { status: 416 });
    const h = await open(join(dir, file)).catch(() => null);
    if (!h) return new Response("not found", { status: 404 });
    try {
      const bytes = new Uint8Array(length);
      await h.read(bytes, 0, length, start);
      return new Response(bytes, { status: 206 });
    } finally { await h.close(); }
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const noNames = args.includes("--no-names");
  const [build, box, out] = args.filter((a) => a !== "--no-names");
  const bbox = box?.split(",").map(Number);
  if (!build || !out || bbox?.length !== 4 || bbox.some((n) => !Number.isFinite(n))) {
    console.error("usage: node tools/goblin/region.mjs BUILD w,s,e,n OUT [--no-names]   (QRANK=file: QRank's, for the name index, if not the build's; NAMES=url: the build's name index, if not BUILD's -names-)");
    process.exit(2);
  }
  const base = /^https?:/.test(build) ? build.replace(/\/$/, "") : `${BUILDS}/${build}`;
  const t = Date.now();
  const r = await cutRegion(base, bbox, out, { onProgress: ({ phase, done, total }) => process.stderr.write(`\r${phase}: ${done}/${total}   `) });
  process.stderr.write("\n");
  let qrank = process.env.QRANK || "none";
  if (!noNames && !process.env.QRANK) {
    // (The build's own ranks, from its name index: #596.)
    const names = process.env.NAMES || namesOf(base), file = join(out, "qrank.csv");
    const n = await cutQrank(names, bbox, file);
    if (n != null) qrank = file;
    console.log(n == null ? `${names}: no qrank.bin, so no QRank (QRANK=file for one)` : `QRank: ${n} wikidata ranks from ${names}`);
  }
  if (!noNames) cutNames(out, bbox, { qrank });
  console.log(`${out}: ${r.tiles} tiles, ${r.outlines} outlines, ${(r.bytes / 1e6).toFixed(1)} MB in ${r.files} files${noNames ? "" : ", and a name index"}, ${((Date.now() - t) / 1e3).toFixed(0)} s`);
}
