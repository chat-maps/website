// For tests: goblin-rs, the build (#491), run as execFileSync runs a program. Built first,
// once a test file (cargo's own lock keeps test files building it at once in step; a no-op
// when it's built), or GOBLIN_RS: a goblin-rs built already.
import { execFileSync } from "node:child_process";
import { deflateRawSync } from "node:zlib";
import { xFromLon, yFromLat } from "../js/gob/mercator.js";

const root = new URL("..", import.meta.url).pathname;
let bin = process.env.GOBLIN_RS;
export function goblinRs() {
  if (!bin) {
    execFileSync("cargo", ["build", "--release", "--locked", "--quiet", "--manifest-path", `${root}tools/goblin-rs/Cargo.toml`], { stdio: ["ignore", "ignore", "inherit"] });
    bin = `${root}tools/goblin-rs/target/release/goblin-rs`;
  }
  return bin;
}
/** goblin-rs with these arguments ("themed", "kinds", "names", "columns", ...). (A name
 *  index without QRank, unless said: the tests have none.) */
export function goblin(args, opts = {}) {
  const env = { ...(opts.env || process.env) };
  if (args[0] === "names" && !env.QRANK) env.QRANK = "none";
  return execFileSync(goblinRs(), args, { ...opts, env });
}
/** A goblin-17 build of these tiles ([{ tip, zoom, bbox, records }]) by goblin-rs themed
 *  (#785: the one format the reader opens), in a fresh folder: { dir, fetch, asked }, its
 *  fetch answering ranges of its files (each path asked for in asked). env: themed's. */
export async function themedFetch(tiles, env = {}) {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { zstdCompressSync } = await import("node:zlib");
  const dir = mkdtempSync(join(tmpdir(), "themed-"));
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  for (const t of tiles) writeFileSync(join(dir, `src/tiles/${t.tip}.json.zst`), zstdCompressSync(JSON.stringify(t.records)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g", revision: 1 }, tiles: tiles.map(({ tip, zoom, bbox, records }) => ({ tip, zoom, bbox, features: records.length })) }));
  goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1", ...env }, stdio: "ignore" });
  const asked = [];
  const fetch = async (url, opts) => {
    const path = url.slice(url.indexOf("/")).split("?")[0];
    if (path !== "/index.json") asked.push(path);
    const all = readFileSync(join(dir, "out", path));
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
    return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
  };
  return { dir, fetch, asked };
}
/** A record without a shape as the codec gives it back: its point and box on the tile grid. */
export async function onCells(r) {
  const { toCell, fromCell } = await import("../js/goblin/codec.js");
  const on = (p) => fromCell(...toCell(p));
  return { ...r, ...(r.p && { p: on(r.p) }), ...(r.b && { b: [...on(r.b.slice(0, 2)), ...on(r.b.slice(2))] }) };
}
// A data-places cell file (its src/cells.js) of these place lines, all in the one cell of
// zoom 0, as data-places' build writes it.
export function cellFile(lines) {
  const uints = (...vs) => vs.flatMap((v) => { const b = []; for (; v >= 0x80; v = Math.floor(v / 0x80)) b.push((v % 0x80) | 0x80); b.push(v); return b; });
  const rows = lines.map((l) => l.split("\t"));
  const columns = [rows.length, ...rows.map((r) => r.length)];
  for (let i = 0; i < Math.max(...rows.map((r) => r.length)); i++) for (const r of rows) if (i < r.length) columns.push(r[i]);
  const blob = deflateRawSync(columns.join("\n"));
  const meta = Buffer.from(JSON.stringify({ format: "place-cells-1", maxZoom: 0, index: { format: "places-1", source: "osm", timestamp: "t" } }));
  const dir = deflateRawSync(Buffer.from(uints(1, 0, blob.length)));
  const head = Buffer.alloc(16);
  head.write("PCEL");
  head.writeUInt32LE(1, 4);
  head.writeUInt32LE(meta.length, 8);
  head.writeUInt32LE(dir.length, 12);
  return Buffer.concat([head, meta, dir, blob]);
}
/** A build (in dir: goblin-rs themed's, and kinds' if it ran) as one's published: its pack in
 *  parts, what reaches each square, its by-kind copy's directory and its tiles' list in pieces
 *  (pipeline.sh). The SQL engine reads only those. */
export async function published(dir) {
  const { readFileSync, writeFileSync, renameSync } = await import("node:fs");
  const index = JSON.parse(readFileSync(`${dir}/index.json`, "utf8"));
  if (!index.parts) {
    renameSync(`${dir}/tiles.pack`, `${dir}/tiles.0.pack`);
    writeFileSync(`${dir}/index.json`, JSON.stringify({ ...index, pack: undefined, parts: [0] }));
  }
  const run = (f) => execFileSync("node", [`${root}tools/goblin/${f}.mjs`, dir], { stdio: ["ignore", "ignore", "inherit"] });
  goblin(["reach", dir], { stdio: ["ignore", "ignore", "inherit"] });
  run("tilesbin");
  if (index.kinds) goblin(["kindspieces", dir], { stdio: ["ignore", "ignore", "inherit"] });
}
/** A folder's files over HTTP, by ranges: { url, asked (paths), sent (bytes), close }. */
export async function serving(dir) {
  const { readFileSync, existsSync } = await import("node:fs");
  const { createServer } = await import("node:http");
  const asked = [], serves = { asked, sent: 0 };
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname, file = `${dir}${path}`;
    asked.push(path);
    if (!existsSync(file)) return res.writeHead(404).end();
    const all = readFileSync(file), m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
    const part = m ? all.subarray(+m[1], +m[2] + 1) : all;
    serves.sent += part.length;
    res.writeHead(m ? 206 : 200, { "content-length": part.length, ...(m && { "content-range": `bytes ${m[1]}-${+m[1] + part.length - 1}/${all.length}` }) }).end(part);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return Object.assign(serves, { url: `http://127.0.0.1:${server.address().port}`, close() { server.closeAllConnections(); server.close(); } });
}
/** These records (one tile, or several: [{ tip, zoom, bbox, records }]) built, published and
 *  served, for the SQL engine to read as it does the live build: { url, dir, asked (paths),
 *  sent (bytes), close }. kinds: with the by-kind copy; tagix: with the
 *  complete tag index; names: with a name index,
 *  { bbox, crossings: [[lon, lat, street, …]] }; qrank: that file's text. */
export async function served(tiles, { kinds = true, tagix = false, names = false, qrank = null, env = {} } = {}) {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { zstdCompressSync } = await import("node:zlib");
  const dir = mkdtempSync(join(tmpdir(), "served-")), out = join(dir, "out");
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  for (const t of tiles) writeFileSync(join(dir, `src/tiles/${t.tip}.json.zst`), zstdCompressSync(JSON.stringify(t.records)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g", revision: 1 }, tiles: tiles.map(({ records, ...t }) => ({ ...t, features: records.length })) }));
  if (qrank) writeFileSync(join(dir, "qrank.csv"), qrank);
  const opts = { env: { ...process.env, JOBS: "1", QRANK: qrank ? join(dir, "qrank.csv") : "", ...env }, stdio: "ignore" };
  goblin(["themed", join(dir, "src"), out], opts);
  if (kinds) goblin(["kinds", join(dir, "src"), out], opts);
  if (tagix) goblin(["tagix", out], opts);
  await published(out);
  if (names) writeFileSync(join(dir, "crossings.tsv"), names.crossings.map(([x, y, ...streets]) => [xFromLon(x), yFromLat(y), ...streets].join("\t") + "\n").join(""));
  if (names) goblin(["names", out, join(out, "names")], { ...opts, env: { ...opts.env, QRANK: qrank ? join(dir, "qrank.csv") : "none", AREAS: "", CROSSINGS: join(dir, "crossings.tsv"), BBOX: names.bbox.join(",") } });
  else { mkdirSync(join(out, "names")); writeFileSync(join(out, "names/index.json"), "{}"); }
  const server = await serving(out), { close } = server;
  return Object.assign(server, { dir: out, close() { close(); rmSync(dir, { recursive: true, force: true }); } });
}
/** A fetch that reads a cut (or any build) from its folder, as the reader asks:
 *  `${base}/file`, whole or by its Range header. A range a cut doesn't have (of a file it
 *  has in part, as region.json says) is an error, not the zeros of its file's holes. */
export async function folderFetch(dir, base = "region") {
  const { readFile, open } = await import("node:fs/promises");
  const { join } = await import("node:path");
  let have = null;
  try { have = JSON.parse(await readFile(join(dir, "region.json"), "utf8")).files; } catch {}
  return async (url, init) => {
    const file = String(url).slice(base.length + 1).split("?")[0];
    const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range ?? "");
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
