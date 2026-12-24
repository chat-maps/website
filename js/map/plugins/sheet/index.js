// Google Sheets: a spreadsheet's rows as a layer, placed by their addresses.
// Paste a sheet's link in the chat; the sheet (shared so anyone with the link
// can view) is fetched as an Excel file each time the map is drawn, so the map
// follows the sheet. Its columns become fields: numbers to colour by (price,
// beds), columns of a few repeated values as categories, the rest (notes,
// links) in each row's popup.
//
// Addresses are found among the OpenStreetMap addresses in the map's area
// (addr:housenumber, addr:street; js/map/core/pins.js), so no outside service
// sees them. Rows found nowhere in the area, or in more than one place, are
// listed in the layer's panel.
//
// A layer's source: { plugin: "sheet", id: the sheet's id, gid?: its tab }.

import { readXlsx } from "../../core/xlsx.js";
import { readTable, tableFields, placeRows as placeTableRows, addressNumbers, tableSummary, plural } from "../../core/table.js";

// ---- the sheet ----

const SHEET_URL = /https?:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,})[^\s]*/i;

/** The sheet a message links to, as a layer's source, or null. */
export function sheetSource(text) {
  const m = SHEET_URL.exec(String(text));
  if (!m) return null;
  const gid = /[#?&]gid=(\d+)/.exec(m[0])?.[1];
  return { plugin: "sheet", id: m[1], ...(gid ? { gid } : {}) };
}
const sheetUrl = ({ id, gid }) => `https://docs.google.com/spreadsheets/d/${id}/edit${gid ? `#gid=${gid}` : ""}`;
const exportUrl = ({ id, gid }) => `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx${gid ? `&gid=${gid}` : ""}`;
const keyOf = ({ id, gid = "" }) => `${id}:${gid}`;

/** The title from a download's Content-Disposition ("Victoria houses - Listings"), or null. */
export function titleFrom(disposition) {
  const d = String(disposition || "");
  const star = /filename\*=UTF-8''([^;]+)/i.exec(d)?.[1];
  let name = null;
  if (star) try { name = decodeURIComponent(star); } catch { name = null; }
  name ||= /filename="([^"]+)"/i.exec(d)?.[1] || null;
  return name ? name.replace(/\.xlsx$/i, "").trim() || null : null;
}

// Sheets read: key -> { at, table, title } (the last read stays for fields, labels and panels).
const read = new Map();
const loading = new Map();
const FRESH_MS = 30_000; // a sheet read this recently isn't read again (the chat's read, then the layer's)

/**
 * The sheet's first tab (or its `gid` tab) as a table: { title, table }.
 * @param {object} source
 * @param {{ signal?: AbortSignal, fetch?: typeof fetch }} [o]
 */
export async function loadSheet(source, { signal, fetch = globalThis.fetch } = {}) {
  const key = keyOf(source);
  const had = read.get(key);
  if (had && Date.now() - had.at < FRESH_MS) return had;
  if (!loading.has(key)) {
    loading.set(key, (async () => {
      let res;
      try {
        res = await fetch(exportUrl(source), { signal, credentials: "omit" });
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        throw new Error("couldn't open the sheet: is it shared so anyone with the link can view it?");
      }
      if (!res.ok) throw new Error(res.status === 404 ? "there's no sheet at that link" : `couldn't open the sheet (Google said ${res.status}): is it shared so anyone with the link can view it?`);
      let wb;
      try {
        wb = await readXlsx(await res.arrayBuffer());
      } catch {
        throw new Error("couldn't open the sheet: is it shared so anyone with the link can view it?");
      }
      const tab = wb.sheets[0];
      if (!tab) throw new Error("the sheet has no tabs");
      const got = { at: Date.now(), title: titleFrom(res.headers.get("content-disposition")) || tab.name || "Google Sheet", table: readTable(tab.rows) };
      read.set(key, got);
      return got;
    })().finally(() => loading.delete(key)));
  }
  return loading.get(key);
}

// ---- its rows (js/map/core/table.js) ----

export { readTable };
/** The fields for a sheet's columns, keyed "c<column>". */
export const sheetFields = (table) => tableFields(table, "sheet", "sheet");
/** A sheet's rows as features: those placed, and those not. */
export const placeRows = (table, found = [], src = "") => placeTableRows(table, found, { id: "sheet", src });

// What became of each sheet's rows, the last time its layer was drawn: key -> { total, found, missed: [{ row, address, why }], skipped }.
const placed = new Map();


export default {
  id: "sheet",
  name: "Google Sheets",
  appliesTo: () => false, // only to its own layers
  sourceIn: sheetSource,
  describe: (source) => `from a Google Sheet${source.gid ? ` (tab ${source.gid})` : ""}`,
  async labelFor(source, o) {
    return (await loadSheet(source, o)).title;
  },
  async features({ bbox, layer, signal, addresses }) {
    const { table } = await loadSheet(layer.source, { signal });
    const numbers = addressNumbers(table);
    const found = numbers.length && addresses ? await addresses(bbox, numbers) : [];
    const { features, missed } = placeRows(table, found, keyOf(layer.source));
    placed.set(keyOf(layer.source), { total: table.records.length, found: features.length, missed, skipped: table.skipped });
    return features;
  },
  async enrich() {},
  fields: (ctx) => (ctx?.layer?.source ? sheetFields(read.get(keyOf(ctx.layer.source))?.table) : {}),
  nameOf: (p) => p.name || null,
  summary(features, { layer, filtered = 0 }) {
    return tableSummary(placed.get(keyOf(layer.source)), features, filtered);
  },
  emptyNote(layer) {
    const r = placed.get(keyOf(layer.source));
    return r?.total ? `none of the sheet's ${plural(r.total, "row")} were found in the map's area.` : "the sheet has no rows to place.";
  },
  credit(features) {
    const keys = [...new Set(features.map((x) => x.properties?.["_sheet.src"]).filter(Boolean))];
    return keys.map((k) => { const [id, gid] = k.split(":"); return { group: "Data", name: `${read.get(k)?.title || "Google Sheet"} (Google Sheets)`, url: sheetUrl({ id, gid }) }; });
  },
  sheetUrl,
};
