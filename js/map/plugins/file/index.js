// Data files at a URL: a CSV, JSON or GeoJSON file's rows as a layer. Paste
// the file's address in the chat; it's fetched each time the map is drawn, so
// the map follows the file. As for a Google Sheet (js/map/plugins/sheet), its
// columns become fields and its rows are placed by their coordinates or
// their addresses (js/map/core/table.js).
//
// What a file is, from its contents:
//   GeoJSON   a FeatureCollection (or a Feature): each feature's properties
//             are its row, placed where its geometry is
//   JSON      an array of objects (or an object holding one): each object a
//             row, nested fields flattened ("geo_point_2d.lat")
//   CSV       anything else: rows of fields (js/map/core/csv.js)
//
// The file's site must allow other sites to read it (cross-origin requests);
// many open data portals and GitHub do.
//
// A layer's source: { plugin: "file", url }.

import { parseCsv } from "../../core/csv.js";
import { readTable, tableFields, placeRows, addressNumbers, tableSummary, cellGeometry, plural } from "../../core/table.js";

const ID = "file";
/** The biggest file read (its text), so a huge one doesn't hang the page. */
export const MAX_BYTES = 25 * 1024 * 1024;

// ---- the file ----

// Links to things that aren't data files: other plugins' (a Google Sheet's), and maps.
const NOT_FILES = /^https?:\/\/(?:docs\.google\.com\/spreadsheets\/|(?:www\.)?(?:google\.[a-z.]+\/maps|openstreetmap\.org)\b)/i;

/** The data file a message links to, as a layer's source, or null. */
export function fileSource(text) {
  const url = /https?:\/\/[^\s<>"']+/i.exec(String(text))?.[0]?.replace(/[).,;!?]+$/, "");
  // (Not a map's own share link, either.)
  if (!url || NOT_FILES.test(url) || /#(?:m|map)=/.test(url)) return null;
  try { new URL(url); } catch { return null; }
  return { plugin: ID, url };
}

const FORMAT_WORDS = /^(csv|json|geojson|export|exports|download|data|api|v\d+(?:\.\d+)*|explore|catalog|datasets|records|query)$/i;
/** A title for a file from its URL: its name ("all_week.geojson": "all week"), or its dataset's ("…/datasets/public-art/exports/json": "public art"). */
export function titleFromUrl(url) {
  let parts;
  try { parts = new URL(url).pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p)); } catch { return "Data file"; }
  const name = parts.reverse().map((p) => p.replace(/\.(csv|tsv|txt|json|geojson)$/i, "")).find((p) => p && !FORMAT_WORDS.test(p));
  return name ? name.replace(/[-_]+/g, " ").trim() : "Data file";
}

const cellOf = (v) => {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? { v } : null;
  if (typeof v === "boolean") return { v: v ? "yes" : "no" };
  const s = String(v);
  // Numbers, but not codes that only look like them ("007", a postal code's "01234").
  if (/^\s*-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?\s*$/.test(s)) return { v: Number(s) };
  if (/^https?:\/\/\S+$/.test(s.trim())) return { v: s.trim(), link: s.trim() };
  return { v: s };
};

// An object's fields as flat columns: nested objects "a.b"; a GeoJSON
// geometry kept whole (as text, as a CSV has it), a feature's geometry for it;
// lists of values joined.
function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix + k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      if (cellGeometry({ v })) out[key] = JSON.stringify(v);
      // A GeoJSON feature (an Opendatasoft file's "geom"): its geometry.
      else if (v.type === "Feature" && cellGeometry({ v: v.geometry })) out[key] = JSON.stringify(v.geometry);
      else flatten(v, `${key}.`, out);
    } else if (Array.isArray(v)) out[key] = v.every((x) => x == null || typeof x !== "object") ? v.filter((x) => x != null).join(", ") : JSON.stringify(v);
    else out[key] = v;
  }
  return out;
}

// Objects as rows: a header of every key (in the order first seen), then each object's cells.
function objectRows(objects) {
  const flat = objects.map((o) => flatten(o));
  const keys = [...new Set(flat.flatMap((o) => Object.keys(o)))];
  return [keys.map((k) => ({ v: k })), ...flat.map((o) => keys.map((k) => cellOf(o[k])))];
}

/**
 * A file's text as a table: { table, title?, kind: "csv"|"json"|"geojson" }.
 * (title: one the file gives itself, a GeoJSON feed's metadata.title.)
 */
export function readFile(body) {
  const s = String(body).replace(/^﻿/, "");
  if (/^\s*[[{]/.test(s)) {
    let data;
    try { data = JSON.parse(s); } catch { throw new Error("that file looks like JSON, but couldn't be read as JSON"); }
    if (data?.type === "Feature") data = { type: "FeatureCollection", features: [data] };
    if (data?.type === "FeatureCollection" && Array.isArray(data.features)) {
      const features = data.features.filter((f) => f && typeof f === "object");
      const rows = objectRows(features.map((f) => f.properties || {}));
      // A feature with no properties still has a row; its geometry places it (by row index: the header is row 0).
      const geometries = [null, ...features.map((f) => cellGeometry({ v: f.geometry }))];
      return { kind: "geojson", title: typeof data.metadata?.title === "string" ? data.metadata.title : typeof data.name === "string" ? data.name : null, table: readTable(rows, { geometries, firstRow: 1, header: 0, trim: false }) };
    }
    const list = Array.isArray(data) ? data : Object.values(data || {}).find((v) => Array.isArray(v) && v.some((x) => x && typeof x === "object" && !Array.isArray(x)));
    if (!list) throw new Error("that JSON file has no list of rows to map");
    return { kind: "json", title: null, table: readTable(objectRows(list.filter((x) => x && typeof x === "object" && !Array.isArray(x))), { firstRow: 1, trim: false }) };
  }
  return { kind: "csv", title: null, table: readTable(parseCsv(s).map((r) => r.map(cellOf)), { trim: false }) };
}

// Files read: url -> { at, table, title, kind } (the last read stays for fields, labels and panels).
const read = new Map();
const loading = new Map();
const FRESH_MS = 30_000; // a file read this recently isn't read again (the chat's read, then the layer's)

/**
 * The file at the source's URL, read: { title, table, kind }.
 * @param {{ signal?: AbortSignal, fetch?: typeof fetch }} [o]
 */
export async function loadFile(source, { signal, fetch = globalThis.fetch } = {}) {
  const key = source.url;
  const had = read.get(key);
  if (had && Date.now() - had.at < FRESH_MS) return had;
  if (!loading.has(key)) {
    loading.set(key, (async () => {
      let res;
      try {
        res = await fetch(source.url, { signal, credentials: "omit" });
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        throw new Error("couldn't open that file: its site may not let other sites read it");
      }
      if (!res.ok) throw new Error(res.status === 404 ? "there's no file at that link" : `couldn't open that file (the site said ${res.status})`);
      if (Number(res.headers.get("content-length")) > MAX_BYTES) throw new Error(`that file is too big to map (over ${MAX_BYTES / 1024 / 1024} MB)`);
      const body = await res.text();
      if (body.length > MAX_BYTES) throw new Error(`that file is too big to map (over ${MAX_BYTES / 1024 / 1024} MB)`);
      if (/^\s*<(?:!doctype|html)/i.test(body)) throw new Error("that link is a web page, not a CSV, JSON or GeoJSON file");
      const got = readFile(body);
      if (!got.table.records.length) throw new Error("that file has no rows to map");
      const entry = { at: Date.now(), ...got, title: got.title || titleFromUrl(source.url) };
      read.set(key, entry);
      return entry;
    })().finally(() => loading.delete(key)));
  }
  return loading.get(key);
}

// ---- its rows on the map ----

// What became of each file's rows, the last time its layer was drawn: url -> { total, found, missed, skipped }.
const placed = new Map();

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

export default {
  id: ID,
  name: "Data files (CSV, JSON, GeoJSON)",
  appliesTo: () => false, // only to its own layers
  sourceIn: fileSource,
  describe: (source) => `from a file at ${hostOf(source.url)}`,
  async labelFor(source, o) {
    return (await loadFile(source, o)).title;
  },
  async features({ bbox, layer, signal, addresses }) {
    const { table } = await loadFile(layer.source, { signal });
    const numbers = addressNumbers(table);
    const found = numbers.length && addresses ? await addresses(bbox, numbers) : [];
    const { features, missed } = placeRows(table, found, { id: ID, src: layer.source.url });
    placed.set(layer.source.url, { total: table.records.length, found: features.length, missed, skipped: table.skipped });
    return features;
  },
  async enrich() {},
  fields: (ctx) => (ctx?.layer?.source ? tableFields(read.get(ctx.layer.source.url)?.table, ID, "file") : {}),
  nameOf: (p) => p.name || null,
  summary(features, { layer, filtered = 0 }) {
    return tableSummary(placed.get(layer.source.url), features, filtered);
  },
  emptyNote(layer) {
    const r = placed.get(layer.source.url);
    return r?.total ? `none of the file's ${plural(r.total, "row")} are in the map's area.` : "the file has no rows to place.";
  },
  credit(features) {
    const urls = [...new Set(features.map((x) => x.properties?.[`_${ID}.src`]).filter(Boolean))];
    return urls.map((url) => ({ group: "Data", name: `${read.get(url)?.title || "Data file"} (${hostOf(url)})`, url }));
  },
};
