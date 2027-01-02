// SPDX-License-Identifier: AGPL-3.0-only
// For tests of region cuts: furfle (tools/furfle), run on small builds made here, served over
// HTTP as files.furfle.com serves the live one. Built first, or FURFLE: one built already.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { zstdCompressSync } from "node:zlib";
import { serialize } from "flatgeobuf/lib/mjs/geojson.js";
import { openNames } from "../../js/goblin/names.js";
import { boundaryFiles } from "../boundaryfiles.mjs";
import { goblin, cellFile, folderFetch, published } from "../goblin.helper.mjs";

let bin = process.env.FURFLE;
export function furfle() {
  if (!bin) {
    // (From its folder: its .cargo/config.toml. Without the release's slow last step.)
    const cwd = new URL("../../tools/furfle", import.meta.url).pathname;
    execFileSync("cargo", ["build", "--release", "--locked", "--quiet", "--target-dir", "target/fast"], { cwd, env: { ...process.env, CARGO_PROFILE_RELEASE_LTO: "off", CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "16" }, stdio: ["ignore", "ignore", "inherit"] });
    bin = `${cwd}/target/fast/release/furfle`;
  }
  return bin;
}

/** A build of these tiles ([{ tip, zoom, bbox, records }], each box a tile's own: tilesbin.js's
 *  boxOf) in dir/out, as one's published. kinds: with the by-kind copy (its settings, if any);
 *  columns: with head columns; block: how many bytes a tile's blocks are; edits: its records' last
 *  edits, { at: the data's time, of: [["n1", version, time], …] }; part: the most bytes of a file of its tiles' pack. */
export async function built(dir, tiles, { kinds = null, columns = false, block = null, edits = null, part = null } = {}) {
  const out = join(dir, "out"), src = join(dir, "src");
  mkdirSync(join(src, "tiles"), { recursive: true });
  for (const t of tiles) writeFileSync(join(src, `tiles/${t.tip}.json.zst`), zstdCompressSync(JSON.stringify(t.records)));
  // (The table of them, as an overlay's made of OSM's diffs.)
  const table = join(dir, "edits.bin");
  if (edits) {
    const type = { n: "node", w: "way", r: "relation" };
    writeFileSync(join(dir, "edits.osc"), `<osmChange><modify>${edits.of.map(([osm, version, time]) => `<${type[osm[0]]} id="${osm.slice(1)}" version="${version}" timestamp="${time}"/>`).join("")}</modify></osmChange>`);
    goblin(["edits", "overlay", table, join(dir, "edits.osc")], { stdio: "ignore" });
  }
  const env = { ...process.env, ...(edits && { EDITS: table }) };
  writeFileSync(join(src, "index.json"), JSON.stringify({ source: { guid: "g", ...(edits && { timestamp: edits.at }) }, tiles: tiles.map(({ records, ...t }) => ({ ...t, features: records.length })) }));
  goblin(["themed", src, out], { env: { ...env, JOBS: "1", ...(block && { BLOCK: String(block) }), ...(part && { PART_MAX: String(part) }) }, stdio: "ignore" });
  if (kinds) goblin(["kinds", src, out], { env: { ...env, ...kinds }, stdio: "ignore" });
  if (columns) goblin(["columns", out, out], { stdio: "ignore" });
  await published(out);
  return out;
}

// A boundary file of one outline, as data-places builds one: its tree is a box.
function outlineFiles({ osm, name, geometry }) {
  const flat = Buffer.from(serialize({ type: "FeatureCollection", features: [{ type: "Feature", properties: { osm, name }, geometry }] }));
  const header = 12 + flat.readUInt32LE(8), node = Buffer.alloc(40), pts = geometry.coordinates.flat(geometry.type === "Polygon" ? 1 : 2);
  [0, 1].forEach((i) => { node.writeDoubleLE(Math.min(...pts.map((p) => p[i])), 8 * i); node.writeDoubleLE(Math.max(...pts.map((p) => p[i])), 16 + 8 * i); });
  const fgb = Buffer.concat([flat.subarray(0, header), node, flat.subarray(header)]);
  const idx = Buffer.from([osm, header + 44, fgb.length - header - 44].join("\t") + "\n");
  const said = { version: "1", fgb: "boundaries-1.fgb", idx: "boundaries-1.idx", headerBytes: header, featuresStart: header + 40, count: 1, idxBytes: idx.length, pages: [[osm, 0]], pieces: [header + 44] };
  return { "boundaries.json": Buffer.from(JSON.stringify(said)), "boundaries-1.fgb": fgb, "boundaries-1.idx": idx, "boundaries-1.0.bin": fgb.subarray(header + 44) };
}

/** The build in `out`, served, and furfle to cut it: { cut(where, folder, …options), asked, close }.
 *  cut: { said, notes }, what it printed, once it's done; an error with its stderr if it fails.
 *  asked: [path, range, user agent] of each request. names: its name index's folder (else one with nothing
 *  in it); places: the place index's lines; outline: { osm, name, geometry }, the one place with
 *  an outline; answer(path, range, res): answers a request itself if it returns true; program: the furfle to run. */
export async function cutter(out, { names = null, places = [], outline = null, answer = () => false, program = furfle() } = {}) {
  const asked = [], bounds = outline ? outlineFiles(outline) : boundaryFiles().files;
  const made = {
    "/places/latest.json": Buffer.from(JSON.stringify({ url: "https://h/places/places-1.bin", cells: "cells-1.bin", source: "osm", timestamp: "t" })),
    // (A real one is far more than its first 64 kB, which are read at once.)
    "/places/cells-1.bin": Buffer.concat([cellFile(places), Buffer.alloc(65536)]),
    ...Object.fromEntries(Object.entries(bounds).map(([f, b]) => [`/boundaries/${f}`, Buffer.from(b)])),
    ...(!names && { "/goblin/planet-names-1/index.json": Buffer.from("{}") }),
  };
  const server = createServer((req, res) => {
    const path = req.url.split("?")[0], range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
    asked.push([path, req.headers.range, req.headers["user-agent"]]);
    if (answer(path, range, res)) return;
    const [, build, file] = /^\/goblin\/(planet-1|planet-names-1)(\/.*)$/.exec(path) || [];
    const on = build && join(build === "planet-1" ? out : names || "", file), all = made[path] ?? (on && existsSync(on) ? readFileSync(on) : null);
    if (!all) return res.writeHead(404).end();
    res.writeHead(range ? 206 : 200).end(range ? all.subarray(+range[1], +range[2] + 1) : all);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const site = `http://127.0.0.1:${server.address().port}`;
  return {
    asked, site,
    async cut(where, folder, ...options) {
      const { stdout, stderr } = await promisify(execFile)(program, ["cut", String(where), folder, ...options], { env: { ...process.env, FURFLE_BUILD: "planet-1", FURFLE_SITE: site, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } });
      return { said: stdout, notes: stderr };
    },
    close() { server.closeAllConnections(); server.close(); },
  };
}

/** What a cut's asked, in SQL (furfle sql --cut): its rows. */
export async function ask(folder, sql) {
  const { stdout } = await promisify(execFile)(furfle(), ["sql", "--cut", folder, "--format", "json", sql], { maxBuffer: 1 << 28 });
  return stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

/** A name index in a folder, open. */
export async function namesIn(folder) {
  const f = await folderFetch(folder, "names://x");
  return openNames("names://x", { fetch: async (u, init) => (String(u).startsWith("file:") ? new Response(readFileSync(new URL(u))) : f(u, init)) });
}
