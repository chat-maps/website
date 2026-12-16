// A name index for a themed goblin sidecar (tools/goblin/themed.mjs's packs), for pins
// (js/goblin/names.js reads it, #334): what's called something, or numbered something,
// and where, without reading any tile.
//   node tools/goblin/names.mjs SIDECAR_DIR OUTDIR
// Three tables, each a file (or parts of one) of sorted keys in gzipped blocks of about 8 KB (raw), and
// pages listing the blocks (OUTDIR/index.json lists the pages):
//   names  each name from each of its words on ("egg fountain", "fountain"): a prefix
//          of any word of a name finds it. Japanese and Chinese, written without spaces,
//          split into words by Intl.Segmenter (only here: a query is a prefix).
//   top    the best 8 places (js/core/pins.js placeScore) per map cell (z8, z10, z12) and first
//          3 letters of a word: suggestions while the first word is short.
//   local  the names of places pins suggest, by z10 cell first: all of a town's.
//   addr   each house number with its street ("35 dekay street").
// A row: its key, then tab-separated fields (js/goblin/names.js FIELDS); in a block,
// a key is written as the characters it shares with the one before, then the rest.
// JOBS=n: tiles decoded by n worker threads (default: one per core).
// PART_MAX=bytes: a table's file is split in parts of at most this (default 4e6); a block or
// page is never split. Small, as Cloudflare's cache, missing a range, reads its file from the
// start up to it: 8 kB 85 MB in took ~2.8 s cold, near the start ~0.4 s.
// BBOX=west,south,east,north: only the tiles that touch this box (one province of a planet).
import { readFileSync, openSync, readSync, writeFileSync, mkdirSync, closeSync, writeSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import { cpus } from "node:os";
import { decodeTile } from "../../js/goblin/codec.js";
import { makeFilter, norm } from "../../js/core/filters.js";
import { placeScore, houseNumbers } from "../../js/core/pins.js";
import { nearStreets } from "../../js/core/streets.js";
import { inArea } from "../../js/core/area.js";
import { mallPhrase } from "../../js/plugins/within/index.js";
import { KIND_KEYS, NAME_FIELDS, ADDR_FIELDS, BLOCK, PAGE, TOP_ZOOMS, LOCAL_ZOOM, nameKeys, cellOf, plainStreet, nameFeature } from "../../js/goblin/names.js";

const CODEC = { "goblin-2": 1, "goblin-3": 2, "goblin-4": 3, "goblin-5": 4, "goblin-6": 5, "goblin-7": 6, "goblin-8": 7, "goblin-9": 8 };
const NAMES = ["name", "alt_name", "loc_name", "short_name", "official_name", "old_name", "brand"];
const [src, out] = isMainThread ? process.argv.slice(2) : workerData.args;
if (!src || !out) throw new Error("usage: node tools/goblin/names.mjs SIDECAR_DIR OUTDIR");
const index = JSON.parse(readFileSync(`${src}/index.json`, "utf8"));
const codec = CODEC[index.format];
if (!codec) throw new Error(`${src}: format ${index.format} isn't a themed pack`);
const parts = index.parts || (index.pack ? [{ file: index.pack, start: 0 }] : null);
if (!parts) throw new Error(`${src}: no packed tiles`);

// A record's point: its own, else the middle of its shape's box; and that box's size in m².
function placeOf(r) {
  const g = r.g || r.o;
  if (!g) return r.p ? [r.p, 0] : [null, 0];
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  walk(g.coordinates);
  const m2 = /Polygon/.test(g.type) ? (e - w) * 111320 * Math.cos((((s + n) / 2) * Math.PI) / 180) * (n - s) * 110540 : 0;
  return [r.p || [(w + e) / 2, (s + n) / 2], m2];
}
const TYPE = { n: "node", w: "way", r: "relation" };
const suggestable = makeFilter(["named"]);
const clean = (v) => String(v).replace(/[\t\n\r]+/g, " ").trim();

// Streets, as the basemap's (js/core/streets.js STREETS): not paths, busways or railways.
const STREET_HW = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$|^(residential|unclassified|living_street|service)$/;
const GRID = 0.002; // degrees: a cell of the streets' grid, more than NEAR_M (150 m) across

/** Where a place with no address is, as pin suggestions say it ("in Fairview Park mall",
 *  "near King Street & Weber Street"), from its tile's malls and streets: worked out here,
 *  so that suggesting it reads nothing more (#334). A place near its tile's edge may miss
 *  a street of the next. */
function whereFinder(recs) {
  const malls = [], grid = new Map();
  const cell = (x, y) => `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
  for (const r of recs) {
    const tags = r.tags || {}, g = r.g;
    if (!g || !tags.name) continue;
    if (tags.shop === "mall" && /Polygon/.test(g.type)) malls.push([mallPhrase(clean(tags.name)), g]);
    if (!STREET_HW.test(tags.highway || "") || !/LineString/.test(g.type)) continue;
    const f = { type: "Feature", properties: { name: clean(tags.name) }, geometry: g };
    const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
    const cells = new Set();
    for (const line of lines) for (let i = 0; i < line.length; i++) {
      const [a, b] = [line[i], line[Math.min(i + 1, line.length - 1)]];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (GRID / 2)));
      for (let k = 0; k <= n; k++) cells.add(cell(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n));
    }
    for (const c of cells) (grid.get(c) || grid.set(c, []).get(c)).push(f);
  }
  return ([x, y]) => {
    const mall = malls.find(([, g]) => inArea([x, y], [g]));
    if (mall) return `in ${mall[0]}`;
    const near = new Set();
    const cx = Math.floor(x / GRID), cy = Math.floor(y / GRID);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const f of grid.get(`${cx + i},${cy + j}`) || []) near.add(f);
    return near.size ? nearStreets([x, y], [...near]) : "";
  };
}

// A tile's rows: [names rows, address rows], each [key, fields…] joined by tabs.
function rowsOf(t, fds) {
  const read = (off, n) => { let i = parts.length - 1; while (parts[i].start > off) i--; const b = Buffer.alloc(n); readSync(fds[i], b, 0, n, off - parts[i].start); return b; };
  const names = [], addrs = [];
  let at = t.offset + t.head + (t.wayNames || 0);
  const recs = [];
  for (const n of t.chunks) {
    const start = at;
    at += n;
    if (n) for (const r of decodeTile(gunzipSync(read(start, n)), codec)) recs.push(r);
  }
  const whereOf = whereFinder(recs);
  {
    for (const r of recs) {
      const tags = r.tags || {};
      if (tags.type === "route" || tags.type === "route_master") continue; // nobody's pin
      const [p, m2] = placeOf(r);
      if (!p) continue;
      const x = Math.round(p[0] * 1e5), y = Math.round(p[1] * 1e5);
      const values = [...new Set(NAMES.flatMap((k) => (typeof tags[k] === "string" ? tags[k].split(";").map(clean).filter(Boolean) : [])))];
      if (values.length) {
        const primary = clean(tags.name || tags.brand || values[0]);
        const kk = KIND_KEYS.find((k) => tags[k] !== undefined);
        const kind = kk ? `${kk}=${clean(tags[kk])}` : "";
        const known = tags.wikidata || tags.wikipedia || tags["brand:wikidata"] ? 1 : 0;
        let ok = false;
        try { ok = !!suggestable(tags, TYPE[r.t]); } catch {}
        const area = m2 > 1 ? Math.round(Math.log2(m2)) : 0;
        const addr = tags["addr:housenumber"] && tags["addr:street"] ? `${clean(tags["addr:housenumber"]).replace(/ /g, "")} ${clean(tags["addr:street"])}` : "";
        const where = ok && !addr ? clean(whereOf(p)) : "";
        for (const v of values) {
          const fields = { name: primary, also: v === primary ? "" : v, kind, flags: known | (ok ? 2 : 0), area, addr, where, x, y };
          for (const key of nameKeys(v)) names.push([key, ...NAME_FIELDS.map((f) => fields[f])].join("\t"));
        }
      }
      const street = tags["addr:street"] || tags["addr:place"];
      if (tags["addr:housenumber"] && street) {
        const fields = { number: clean(tags["addr:housenumber"]), street: clean(street), city: clean(tags["addr:city"] || ""), x, y };
        for (const num of houseNumbers(tags["addr:housenumber"])) addrs.push([`${num} ${plainStreet(street)}`, ...ADDR_FIELDS.map((f) => fields[f])].join("\t"));
      }
    }
  }
  return [names, addrs];
}

if (!isMainThread) {
  const fds = parts.map((p) => openSync(`${src}/${p.file}`, "r"));
  parentPort.on("message", (k) => parentPort.postMessage(rowsOf(index.tiles[k], fds)));
} else {
  const JOBS = Number(process.env.JOBS) || cpus().length;
  const box = process.env.BBOX ? process.env.BBOX.split(",").map(Number) : null;
  if (box && (box.length !== 4 || box.some((v) => !Number.isFinite(v)))) throw new Error(`BBOX=${process.env.BBOX}: want west,south,east,north`);
  const picked = index.tiles.map((t, k) => k).filter((k) => {
    const b = index.tiles[k].bbox;
    return !box || (b[0] <= box[2] && b[2] >= box[0] && b[1] <= box[3] && b[3] >= box[1]);
  });
  if (!picked.length) throw new Error(`${src}: no tiles in BBOX=${process.env.BBOX}`);
  const names = [], addrs = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(JOBS, picked.length) }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { args: [src, out] } });
    const go = () => (next < picked.length ? w.postMessage(picked[next++]) : w.terminate().then(resolve));
    w.on("message", ([n, a]) => { for (const r of n) names.push(r); for (const r of a) addrs.push(r); go(); });
    w.on("error", reject);
    w.on("exit", (code) => code !== 0 && code !== 1 && reject(new Error(`worker exited ${code}`)));
    go();
  })));
  // The same name and kind within ~300 m, from tiles side by side (a street in two): once.
  const dedupe = (rows) => {
    const seen = new Set();
    return rows.filter((r) => {
      const f = r.split("\t"), x = +f[f.length - 2], y = +f[f.length - 1];
      const k = `${f.slice(0, -2).join("\t")}\t${Math.round(x / 300)},${Math.round(y / 300)}`;
      return !seen.has(k) && seen.add(k);
    });
  };
  // (Rows as strings sort by their keys: a key has no tab, and a tab sorts before what's in keys.)
  const nameRows = dedupe(names).sort();
  // top: per map cell (at zooms TOP_ZOOMS: for a province, a city, a town) and first 3
  // letters of a word, the 8 likeliest places (those a pin suggests), at most 3 of a name.
  const groups = new Map();
  for (const r of nameRows) {
    const f = r.split("\t"), row = Object.fromEntries(NAME_FIELDS.map((k, i) => [k, f[i + 1]]));
    if (!(+row.flags & 2)) continue;
    const pre = [...f[0]].slice(0, 3).join(""); // (each key starts at a word: every word's first three letters)
    if ([...pre].length < 3 || pre.includes(" ")) continue;
    const score = placeScore(nameFeature(row));
    for (const z of TOP_ZOOMS) {
      const g = `${z}/${cellOf([+row.x / 1e5, +row.y / 1e5], z)}|${pre}`;
      let list = groups.get(g);
      if (!list) groups.set(g, (list = []));
      list.push([score, row.also || row.name, `${g}\t${f.slice(1).join("\t")}`]);
    }
  }
  // local: the places pins suggest, each name from each word on as in names, by map cell
  // first: every one of an area's, for a town's or a city's suggestions.
  const localRows = [];
  for (const r of nameRows) {
    const f = r.split("\t");
    if (!(+f[4] & 2)) continue;
    localRows.push(`${LOCAL_ZOOM}/${cellOf([+f[f.length - 2] / 1e5, +f[f.length - 1] / 1e5], LOCAL_ZOOM)}|${r}`);
  }
  localRows.sort();
  const topRows = [];
  for (const list of groups.values()) {
    const seen = new Map();
    let n = 0;
    for (const [, name, r] of list.sort((a, b) => b[0] - a[0] || a[1].length - b[1].length || (a[1] < b[1] ? -1 : 1))) {
      if ((seen.get(name) || 0) === 3) continue;
      seen.set(name, (seen.get(name) || 0) + 1);
      topRows.push(r);
      if (++n === 8) break;
    }
  }
  topRows.sort();
  const addrRows = dedupe(addrs).sort();
  mkdirSync(out, { recursive: true });
  const PART_MAX = +(process.env.PART_MAX || 4e6);
  // A table: blocks of rows, then pages of [first key, offset, length] per block; the
  // index lists the pages the same way.
  const write = (name, rows) => {
    // Offsets run on across the parts: a part holds from its start to the next one's.
    const parts = [{ file: `${name}.bin`, start: 0 }];
    let fd = openSync(`${out}/${name}.bin`, "w"), at = 0;
    const put = (buf) => {
      if (at > parts.at(-1).start && at + buf.length - parts.at(-1).start > PART_MAX) {
        closeSync(fd);
        parts.push({ file: `${name}.${parts.length}.bin`, start: at });
        fd = openSync(`${out}/${parts.at(-1).file}`, "w");
      }
      writeSync(fd, buf); const o = at; at += buf.length; return [o, buf.length];
    };
    const blocks = [];
    let lines = [], raw = 0, prev = "", first = null;
    const close = () => {
      if (!lines.length) return;
      blocks.push([first, ...put(gzipSync(lines.join("\n"), { level: 9 }))]);
      lines = []; raw = 0; prev = ""; first = null;
    };
    for (const r of rows) {
      const tab = r.indexOf("\t"), key = r.slice(0, tab);
      if (first === null) first = key;
      let n = 0;
      while (n < prev.length && n < key.length && prev[n] === key[n]) n++;
      const line = `${n}\t${r.slice(n)}`;
      lines.push(line); raw += line.length + 1; prev = key;
      if (raw >= BLOCK) close();
    }
    close();
    const pages = [];
    for (let i = 0; i < blocks.length; i += PAGE) pages.push([blocks[i][0], ...put(gzipSync(JSON.stringify(blocks.slice(i, i + PAGE)), { level: 9 }))]);
    closeSync(fd);
    console.log(`${name}: ${rows.length} rows, ${blocks.length} blocks, ${(at / 1e6).toFixed(1)} MB`);
    return { parts, rows: rows.length, pages };
  };
  const tables = { names: write("names", nameRows), local: write("local", localRows), top: write("top", topRows), addr: write("addr", addrRows) };
  writeFileSync(`${out}/index.json`, JSON.stringify({ format: "names-2", source: index.source || null, sidecar: index.format, tables }));
}
