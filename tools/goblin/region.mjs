// A region's cut of a build (#592): what the reader needs to answer any query in a box,
// copied to a folder of the build's own layout, read like the build itself.
//   node tools/goblin/region.mjs BUILD w,s,e,n OUT
// BUILD: a build's URL (https://files.furfle.com/site/goblin/planet-20261219) or its name.
//
// How: the reader (js/goblin/index.js cut) reads what any query in the box would: every
// theme of every tile the box meets, and the huge shapes of what may be in it. Each range
// it reads is written where it is in the build's file. The files are sparse: what isn't read is a
// hole, no disk. region.json says which ranges each file has.
// The cut's index.json is the build's, without the head columns and the by-kind and
// named-areas copies (a query reads the tiles, which say the same), and with `region`:
// the reader then cuts a query's box to it.
import { mkdir, open, writeFile, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { openGoblin } from "../../js/goblin/index.js";

const BUILDS = "https://files.furfle.com/site/goblin";
/** Cuts `bbox` out of the build at `base` into the folder `out`: { files, bytes, tiles }. */
export async function cutRegion(base, bbox, out, { fetch: fetchFn = globalThis.fetch, onProgress } = {}) {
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
  const prefix = `${base}/`;
  const recording = async (url, init) => {
    const res = await fetchFn(url, init);
    const range = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
    if (!res.ok || !range || !String(url).startsWith(prefix)) return res;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const start = Number(range[1]), length = Number(range[2]) - start + 1;
    if (res.status !== 206 || bytes.length !== length) throw new Error(`region: ${url}: ${bytes.length} bytes, not ${length}`);
    const file = String(url).slice(prefix.length).split("?")[0];
    await (await handle(file)).write(bytes, 0, length, start);
    if (!kept.has(file)) kept.set(file, []);
    kept.get(file).push([start, length]);
    return new Response(bytes, { status: 206, headers: res.headers });
  };
  // The tiles alone: no head columns, no copies (they'd be read too, and aren't kept).
  const g = await openGoblin(base, { fetch: recording, columns: Infinity, kinds: Infinity, areas: false });
  const { tiles } = await g.cut(bbox, onProgress);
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
  await writeFile(join(out, "region.json"), JSON.stringify({ of: base, bbox, source: index.source, bytes, files }, null, 1) + "\n");
  return { files: Object.keys(files).length, bytes, tiles };
}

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
 *  `${base}/file`, whole or by its Range header. A range a cut doesn't have is an error,
 *  not the zeros of its file's holes. */
export async function folderFetch(dir, base = "region") {
  let have = null;
  try { have = JSON.parse(await readFile(join(dir, "region.json"), "utf8")).files; } catch {}
  return async (url, init) => {
    const file = String(url).slice(base.length + 1).split("?")[0];
    const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
    if (!m) {
      try { return new Response(await readFile(join(dir, file))); } catch { return new Response("not found", { status: 404 }); }
    }
    const start = Number(m[1]), length = Number(m[2]) - start + 1;
    if (have && !(have[file] || []).some(([s, l]) => s <= start && start + length <= s + l)) return new Response(`not in the region: ${file} ${start}+${length}`, { status: 416 });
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
  const [build, box, out] = process.argv.slice(2);
  const bbox = box?.split(",").map(Number);
  if (!build || !out || bbox?.length !== 4 || bbox.some((n) => !Number.isFinite(n))) {
    console.error("usage: node tools/goblin/region.mjs BUILD w,s,e,n OUT");
    process.exit(2);
  }
  const base = /^https?:/.test(build) ? build.replace(/\/$/, "") : `${BUILDS}/${build}`;
  const t = Date.now();
  const r = await cutRegion(base, bbox, out, { onProgress: ({ phase, done, total }) => process.stderr.write(`\r${phase}: ${done}/${total}   `) });
  process.stderr.write("\n");
  console.log(`${out}: ${r.tiles} tiles, ${(r.bytes / 1e6).toFixed(1)} MB in ${r.files} files, ${((Date.now() - t) / 1e3).toFixed(0)} s`);
}
