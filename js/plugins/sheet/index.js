// Google Sheets: a spreadsheet's rows as a layer, placed by their addresses.
// Paste a sheet's link in the chat; the sheet (shared so anyone with the link
// can view) is fetched as an Excel file each time the map is drawn, so the map
// follows the sheet. Its columns become fields: numbers to colour by (price,
// beds), columns of a few repeated values as categories, the rest (notes,
// links) in each row's popup.
//
// Addresses are found among the OpenStreetMap addresses in the map's area
// (addr:housenumber, addr:street; js/core/pins.js), so no outside service
// sees them. Rows found nowhere in the area, or in more than one place, are
// listed in the layer's panel.
//
// A layer's source: { plugin: "sheet", id: the sheet's id, gid?: its tab }.

import { readXlsx } from "../../core/xlsx.js";
import { listingAddress, addressMatches, houseNumbers, numbersOf } from "../../core/pins.js";
import { esc } from "../../core/featureinfo.js";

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

// ---- its columns ----

const text = (cell) => (cell ? String(cell.v).trim() : "");
const ADDRESS_HEADER = /\b(address|addr|location|street address)\b/i;
const LAT = /^\s*(lat|latitude)\s*$/i, LNG = /^\s*(lng|lon|long|longitude)\s*$/i;
const CATEGORY_MAX = 8; // a column of at most this many values, some repeated, is a category

/**
 * A tab's rows as a table: the header row (the first with two or more
 * cells), the rows after it with anything in them (from the first with an
 * address or coordinates to the last), and what each column is.
 * @returns {{ columns: {i, header, kind: "number"|"category"|"text", format?, classes?}[],
 *   records: {row: number, cells: (object|null)[]}[], address: number, lat: number, lng: number, skipped: number }}
 *   (address, lat, lng: column indexes, -1 for none; row: the sheet's row number;
 *   skipped: rows above or below the list, without an address, left out)
 */
export function readTable(rows) {
  const h = rows.findIndex((r) => (r || []).filter((c) => text(c)).length >= 2);
  if (h < 0) return { columns: [], records: [], address: -1, lat: -1, lng: -1, skipped: 0 };
  const head = rows[h];
  // Rows with anything in them; a formula's error ("#DIV/0!" in a row
  // copied down past the list) isn't anything.
  let records = [];
  for (let r = h + 1; r < rows.length; r++) if ((rows[r] || []).some((c) => text(c) && !isError(c))) records.push({ row: r + 1, cells: rows[r] });
  let columns = columnsOf(head, records);
  const find = (re) => columns.find((c) => re.test(c.header))?.i ?? -1;
  let address = find(ADDRESS_HEADER);
  // No column says so: the one most of whose values read as addresses.
  if (address < 0) {
    const best = columns.map((c) => [c.i, records.filter((x) => listingAddress(text(x.cells[c.i]))).length]).sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= records.length / 2) address = best[0];
  }
  const table = { address, lat: find(LAT), lng: find(LNG) };
  // Rows above the first one with an address (or coordinates) and below the
  // last aren't the list: a legend or tallies under the header, totals or
  // notes after it. Rows between without one are still counted, as misses.
  const placeable = (x) => (address >= 0 && listingAddress(text(x.cells[address]))) || coordsOf(table, x.cells);
  const first = records.findIndex(placeable), last = records.findLastIndex(placeable);
  const before = records.length;
  if (first >= 0) {
    records = records.slice(first, last + 1);
    columns = columnsOf(head, records);
  }
  return { columns: columns.filter((c) => c.i !== address), records, ...table, skipped: before - records.length };
}

const isError = (cell) => /^#(?:DIV\/0!|N\/A|VALUE!|REF!|NAME\?|NUM!|NULL!|ERROR!|SPILL!|CALC!)$/.test(text(cell));

// Each column with a header and values: what it holds.
function columnsOf(head, records) {
  const width = Math.max(head.length, ...records.map((x) => x.cells.length));
  const columns = [];
  for (let i = 0; i < width; i++) {
    const header = text(head[i]);
    const cells = records.map((x) => x.cells[i]).filter((c) => text(c) && !isError(c));
    if (!header || !cells.length) continue;
    columns.push({ i, header, ...kindOf(cells) });
  }
  return columns;
}

const norm = (s) => s.toLowerCase().replace(/\s+/g, " ");
const COLORS = ["#2563eb", "#dc2626", "#16a34a", "#d97706", "#9333ea", "#0891b2", "#db2777", "#65a30d"];
const BLANK = { value: "none", label: "blank", color: "#c8c8c8" };

// What a column holds, from its cells: mostly numbers (as money, a
// percentage or plain), a few values each repeated, or text.
function kindOf(cells) {
  const nums = cells.filter((c) => typeof c.v === "number" && c.kind !== "date");
  if (nums.length >= 2 && nums.length >= 0.8 * cells.length) {
    const count = (k) => nums.filter((c) => c.kind === k).length;
    const format = count("money") > nums.length / 2 ? "money" : count("percent") > nums.length / 2 ? "percent" : "number";
    return { kind: "number", format };
  }
  if (cells.some((c) => c.kind === "date") || cells.some((c) => c.link)) return { kind: "text" };
  const n = new Map(), shown = new Map();
  for (const c of cells) {
    const k = norm(text(c));
    n.set(k, (n.get(k) || 0) + 1);
    if (!shown.has(k)) shown.set(k, text(c));
  }
  if (n.size >= 2 && n.size <= CATEGORY_MAX && cells.length >= n.size + 2 && [...n.keys()].every((k) => k.length <= 40)) {
    const classes = [...n.entries()].sort((a, b) => b[1] - a[1]).map(([k], j) => ({ value: k, label: shown.get(k), color: COLORS[j % COLORS.length] }));
    return { kind: "category", classes };
  }
  return { kind: "text" };
}

const NUM = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const DIGITS = new Intl.NumberFormat("en", { maximumSignificantDigits: 3 });
// (Rounded before the unit is picked: $999,990 is "$1M", not "$1,000k".)
const money = (v) => { const r = Math.abs(v) >= 1e4 ? Number(v.toPrecision(3)) : v; return Math.abs(r) >= 1e6 ? `$${DIGITS.format(r / 1e6)}M` : Math.abs(r) >= 1e4 ? `$${DIGITS.format(r / 1e3)}k` : `$${NUM.format(r)}`; };
const plainNumber = (header) => (v) => (/\byear\b/i.test(header) && Number.isInteger(v) ? String(v) : NUM.format(v));
// (A percentage is kept as 0–100, as the census plugin's are: "over 5%" is over 5.)
const FORMATS = { money: () => money, percent: () => (v) => `${NUM.format(Math.round(v * 10) / 10)}%`, number: plainNumber };

// A link's text: the cell's, or the site where the cell just says "link" or is the address.
const linkText = (shown, url) => {
  if (shown && shown !== url && !/^(link|url|here|view|open)$/i.test(shown)) return shown;
  try { return `${new URL(url).hostname.replace(/^www\./, "")} ↗`; } catch { return shown || url; }
};

/** The fields for a table's columns, keyed "c<column>". */
export function sheetFields(table) {
  const out = {};
  for (const c of table?.columns || []) {
    if (table.lat === c.i || table.lng === c.i) continue;
    const name = `c${c.i}`, why = `column ${c.header} of the sheet`;
    if (c.kind === "number") out[name] = { type: "number", label: c.header, colorBy: c.header, popup: "end", why, format: FORMATS[c.format](c.header), ...(c.format === "percent" ? { unit: "%" } : {}) };
    else if (c.kind === "category") out[name] = { label: c.header, colorBy: c.header, popup: "end", why, classes: [...c.classes, BLANK], missing: BLANK.value, colors: [...c.classes.map((x) => x.color), BLANK.color] };
    else out[name] = { label: c.header, popup: "end", why, format: (v, p) => {
      const url = p[`_sheet.l${c.i}`];
      return url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(linkText(String(v), url))}</a>` : esc(v);
    } };
  }
  return out;
}

// ---- its rows on the map ----

// What became of each sheet's rows, the last time its layer was drawn: key -> { total, missed: [{ row, address, why }] }.
const placed = new Map();

// A row's [lng, lat] from its Latitude and Longitude columns (numbers, or
// text that is one), or null: then it's placed by its address.
const coord = (cell) => (typeof cell?.v === "number" ? cell.v : /^\s*-?\d+(?:\.\d+)?\s*$/.test(text(cell)) ? Number(text(cell)) : NaN);
function coordsOf(table, cells) {
  if (table.lat < 0 || table.lng < 0) return null;
  const lat = coord(cells[table.lat]), lng = coord(cells[table.lng]);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lng, lat] : null;
}

/** A table's rows as features: those placed (by lat/lng, or found by address among `found`), and those not. */
export function placeRows(table, found = [], src = "") {
  const byNumber = new Map();
  for (const f of found) for (const n of houseNumbers(f.properties?.["addr:housenumber"])) byNumber.set(n, [...(byNumber.get(n) || []), f]);
  const features = [], missed = [];
  for (const { row, cells } of table.records) {
    const address = table.address >= 0 ? text(cells[table.address]).replace(/\s+/g, " ") : "";
    let at = null;
    const ll = coordsOf(table, cells);
    if (ll) at = ll;
    else {
      const a = listingAddress(address);
      if (!a) { missed.push({ row, address, why: address ? "not an address" : "no address" }); continue; }
      // Its number, else the same with or without a unit's letter ("B 1143" as 1143B).
      let m = [];
      for (const n of numbersOf(a)) if ((m = addressMatches(byNumber.get(n) || [], { ...a, number: n })).length) break;
      if (m.length !== 1) { missed.push({ row, address, why: m.length ? `${m.length} places match: ${m.map((x) => x.label).join("; ")}` : "not found in the map's area" }); continue; }
      at = [m[0].lng, m[0].lat];
    }
    const properties = { "@type": "sheet", "@id": `r${row}`, name: address || `Row ${row}`, "_sheet.row": row, ...(src ? { "_sheet.src": src } : {}) };
    for (const c of table.columns) {
      const cell = cells[c.i];
      if (!text(cell)) continue;
      properties[`_sheet.c${c.i}`] = c.kind === "category" ? norm(text(cell)) : c.format === "percent" && typeof cell.v === "number" ? Math.round(cell.v * 1e8) / 1e6 : cell.v;
      if (cell.link) properties[`_sheet.l${c.i}`] = cell.link;
    }
    features.push({ type: "Feature", geometry: { type: "Point", coordinates: at }, properties });
  }
  return { features, missed };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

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
    // Addresses to look up: those of rows without coordinates of their own.
    const numbers = [...new Set(table.records.filter((x) => !coordsOf(table, x.cells)).flatMap((x) => { const a = listingAddress(text(x.cells[table.address])); return a ? numbersOf(a) : []; }))];
    const found = numbers.length && addresses ? await addresses(bbox, numbers) : [];
    const { features, missed } = placeRows(table, found, keyOf(layer.source));
    placed.set(keyOf(layer.source), { total: table.records.length, found: features.length, missed, skipped: table.skipped });
    return features;
  },
  async enrich() {},
  fields: (ctx) => (ctx?.layer?.source ? sheetFields(read.get(keyOf(ctx.layer.source))?.table) : {}),
  nameOf: (p) => p.name || null,
  summary(features, { layer, filtered = 0 }) {
    const r = placed.get(keyOf(layer.source));
    if (!r) return [];
    // Found in the area's box, but outside its outline: not drawn.
    const outside = Math.max(0, (r.found ?? features.length) - features.length - filtered);
    const lines = [{ text: `${features.length} of ${plural(r.total, "row")} on the map${filtered ? ` · ${filtered} filtered out` : ""}${outside ? ` · ${outside} just outside the area` : ""}`,
      why: "rows placed by their addresses, found among OpenStreetMap's addresses in the map's area" + (filtered ? `; ${filtered} left out by the layer's filters` : "") + (outside ? `; ${outside} found in its box but outside its outline aren't drawn` : "")
        + (r.skipped ? `; ${plural(r.skipped, "row")} above or below the list without an address (tallies, totals) not counted` : "") }];
    if (r.missed.length) {
      const names = r.missed.map((m) => m.address || `row ${m.row}`);
      lines.push({ text: `Not placed (${r.missed.length}): ${names.slice(0, 4).join(", ")}${names.length > 4 ? ", …" : ""}`, why: "rows whose addresses couldn't be found; open to list them all",
        items: r.missed.map((m) => ({ text: `row ${m.row}${m.address ? `, ${m.address}` : ""}: ${m.why}` })), help: "unmapped-rows" });
    }
    return lines;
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
