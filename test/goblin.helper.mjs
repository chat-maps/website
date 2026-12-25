// For tests: goblin-rs, the build (#491), run as execFileSync runs a program. Built first,
// once a test file (cargo's own lock keeps test files building it at once in step; a no-op
// when it's built), or GOBLIN_RS: a goblin-rs built already.
import { execFileSync } from "node:child_process";
import { deflateRawSync } from "node:zlib";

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
/** A goblin-14 build of these tiles ([{ tip, zoom, bbox, records }]) by goblin-rs themed
 *  (#785: the one format the reader opens), in a fresh folder: { dir, fetch, asked }, its
 *  fetch answering ranges of its files (each path asked for in asked). env: themed's. */
export async function themedFetch(tiles, env = {}) {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { gzipSync } = await import("node:zlib");
  const dir = mkdtempSync(join(tmpdir(), "themed-"));
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  for (const t of tiles) writeFileSync(join(dir, `src/tiles/${t.tip}.json.gz`), gzipSync(JSON.stringify(t.records)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: tiles.map(({ tip, zoom, bbox, records }) => ({ tip, zoom, bbox, features: records.length })) }));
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
