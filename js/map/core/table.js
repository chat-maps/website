// Tables of rows (a Google Sheet's tab, a CSV or JSON file's rows) as a
// layer: the header and what each column holds (numbers to colour by,
// categories, text and links for popups), and each row placed on the map by
// its coordinates or its address. Shared by the plugins that read tables
// (js/map/plugins/sheet, js/map/plugins/file); each keeps its facts under its own id
// ("_sheet.c4": column 4 of a sheet's row).
//
// A cell: { v: its value (a number or text), kind?: "money"|"percent"|"date",
// link?: the URL behind it }, or null.
//
// Addresses are found among the OpenStreetMap addresses in the map's area
// (addr:housenumber, addr:street; js/map/core/pins.js), so no outside service
// sees them.

import { listingAddress, addressMatches, numbersOf } from "./pins.js";
import { houseNumbers } from "../../shared/filters.js";
import { esc } from "./featureinfo.js";

// ---- its columns ----

export const text = (cell) => (cell ? String(cell.v).trim() : "");
const ADDRESS_HEADER = /\b(?:site|street|civic)?address\b|\b(addr|location)\b/i;
// "Latitude", "latitude_deg", "geo_point_2d.lat" (a JSON file's nested field).
const LAT = /(?:^|[._\s])(lat|latitude)(?:[_\s]?deg(?:rees)?)?\s*$/i, LNG = /(?:^|[._\s])(lng|lon|long|longitude)(?:[_\s]?deg(?:rees)?)?\s*$/i;
// A row's name, for its popup and its row in the panel (else its address).
const NAME = /^\s*(name|title|title[_\s]of[_\s]work|place|site[_\s]?name)\s*$/i;
const CATEGORY_MAX = 8; // a column of at most this many values, some repeated, is a category

/**
 * A tab's rows as a table: the header row (the first with two or more
 * cells), the rows after it with anything in them (from the first with an
 * address or coordinates to the last), and what each column is.
 * A row is placed by, in turn: its own geometry (`geometries`, a GeoJSON
 * file's: by row index), a column of GeoJSON geometries ("geom"), Latitude
 * and Longitude columns, a column of "lat, lon" text, its address.
 * @param {{ geometries?: object[], firstRow?: number, header?: number }} [o]  firstRow: the
 *   number of the row after the header (2, a sheet's; 1, a JSON file's first item);
 *   header: the header row's index, where it's known (a GeoJSON file's, which may have one column or none);
 *   trim: leave out rows above and below the list without an address (a sheet's tallies; a data file has none)
 * @returns {{ columns: {i, header, kind: "number"|"category"|"text", format?, classes?}[],
 *   records: {row: number, cells: (object|null)[], geometry?}[], address: number, lat: number, lng: number,
 *   geom: number, point: number, name: number, skipped: number }}
 *   (address, lat, lng, geom, point, name: column indexes, -1 for none; row: the sheet's row number;
 *   skipped: rows above or below the list, without an address, left out)
 */
export function readTable(rows, { geometries, firstRow, header, trim = true } = {}) {
  const h = header ?? rows.findIndex((r) => (r || []).filter((c) => text(c)).length >= 2);
  if (h < 0) return { columns: [], records: [], address: -1, lat: -1, lng: -1, geom: -1, point: -1, name: -1, skipped: 0 };
  const head = rows[h] || [];
  // Rows with anything in them; a formula's error ("#DIV/0!" in a row
  // copied down past the list) isn't anything.
  let records = [];
  const number = (r) => (firstRow ? r - h - 1 + firstRow : r + 1);
  for (let r = h + 1; r < rows.length; r++) {
    const geometry = geometries?.[r];
    if (geometry || (rows[r] || []).some((c) => text(c) && !isError(c))) records.push({ row: number(r), cells: rows[r] || [], ...(geometry ? { geometry } : {}) });
  }
  let columns = columnsOf(head, records);
  const find = (re) => columns.find((c) => re.test(c.header))?.i ?? -1;
  // Columns most of whose values are GeoJSON geometries, or "lat, lon".
  const most = (test) => columns.find((c) => { const v = records.map((x) => x.cells[c.i]).filter((cell) => text(cell)); return v.length && v.filter(test).length >= 0.8 * v.length; })?.i ?? -1;
  const lat = find(LAT), lng = find(LNG);
  const table = { address: -1, lat, lng, geom: most((cell) => cellGeometry(cell)), point: most((cell) => latLon(cell)), name: find(NAME) };
  if (table.point === lat || table.point === lng) table.point = -1;
  // An address column, unless every row is placed without one (a GeoJSON
  // file's "place", "6 km NW of The Geysers", is no address to look up).
  if (!records.length || !records.every((x) => geometryOf(table, x))) {
    // A column that says so, if half its values read as addresses (a
    // "location" of "NE corner" doesn't); else the one most of whose values do.
    const addresses = (i) => records.filter((x) => listingAddress(text(x.cells[i]))).length;
    const said = columns.find((c) => ADDRESS_HEADER.test(c.header) && addresses(c.i) >= records.filter((x) => text(x.cells[c.i])).length / 2);
    if (said) table.address = said.i;
    else {
      const best = columns.map((c) => [c.i, addresses(c.i)]).sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] >= records.length / 2) table.address = best[0];
    }
  }
  const { address } = table;
  // Rows above the first one with an address (or coordinates) and below the
  // last aren't the list: a legend or tallies under the header, totals or
  // notes after it. Rows between without one are still counted, as misses.
  const placeable = (x) => (address >= 0 && listingAddress(text(x.cells[address]))) || geometryOf(table, x);
  const first = records.findIndex(placeable), last = records.findLastIndex(placeable);
  const before = records.length;
  if (trim && first >= 0) {
    records = records.slice(first, last + 1);
    columns = columnsOf(head, records);
  }
  const where = [address, table.lat, table.lng, table.geom, table.point];
  return { columns: columns.filter((c) => !where.includes(c.i)), records, ...table, skipped: before - records.length };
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

/**
 * The fields for a table's columns, keyed "c<column>". `id`: the plugin's,
 * whose facts they are; `what`: the table, for people ("sheet").
 */
export function tableFields(table, id, what) {
  const out = {};
  for (const c of table?.columns || []) {
    const name = `c${c.i}`, why = `column ${c.header} of the ${what}`;
    if (c.kind === "number") out[name] = { type: "number", label: c.header, colorBy: c.header, popup: "end", why, format: FORMATS[c.format](c.header), ...(c.format === "percent" ? { unit: "%" } : {}) };
    else if (c.kind === "category") out[name] = { label: c.header, colorBy: c.header, popup: "end", why, classes: [...c.classes, BLANK], missing: BLANK.value, colors: [...c.classes.map((x) => x.color), BLANK.color] };
    else out[name] = { label: c.header, popup: "end", why, format: (v, p) => {
      const url = p[`_${id}.l${c.i}`];
      return url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(linkText(String(v), url))}</a>` : esc(v);
    } };
  }
  return out;
}

// ---- its rows on the map ----

const coord = (cell) => (typeof cell?.v === "number" ? cell.v : /^\s*-?\d+(?:\.\d+)?\s*$/.test(text(cell)) ? Number(text(cell)) : NaN);
const onEarth = (lng, lat) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
const point = (lng, lat) => (onEarth(lng, lat) ? { type: "Point", coordinates: [lng, lat] } : null);
const GEOMETRIES = new Set(["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"]);

/** A cell's GeoJSON geometry (an object, or text of one: a CSV file's "geom" column), or null. */
export function cellGeometry(cell) {
  let g = cell?.v;
  if (typeof g === "string") {
    if (!/^\s*\{/.test(g)) return null;
    try { g = JSON.parse(g); } catch { return null; }
  }
  return g && typeof g === "object" && GEOMETRIES.has(g.type) && Array.isArray(g.coordinates) ? g : null;
}

// A cell's "49.26, -123.18" (latitude first, as open data portals write it), as a point, or null.
function latLon(cell) {
  const m = /^\s*\(?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)?\s*$/.exec(text(cell));
  return m ? point(Number(m[2]), Number(m[1])) : null;
}

/**
 * Where a row is, as a GeoJSON geometry, without looking up its address:
 * its own geometry, its geometry column's, its Latitude and Longitude
 * columns' (numbers, or text that is one), its "lat, lon" column's; or null:
 * then it's placed by its address.
 */
export function geometryOf(table, { cells, geometry }) {
  if (geometry) return geometry;
  if (table.geom >= 0) { const g = cellGeometry(cells[table.geom]); if (g) return g; }
  if (table.lat >= 0 && table.lng >= 0) { const g = point(coord(cells[table.lng]), coord(cells[table.lat])); if (g) return g; }
  if (table.point >= 0) return latLon(cells[table.point]);
  return null;
}

/**
 * A table's rows as features: those placed (by lat/lng, or found by address
 * among `found`), and those not. `id`: the plugin's; `src`: the table's key, for credits.
 */
export function placeRows(table, found = [], { id, src = "" }) {
  const byNumber = new Map();
  for (const f of found) for (const n of houseNumbers(f.properties?.["addr:housenumber"])) byNumber.set(n, [...(byNumber.get(n) || []), f]);
  const features = [], missed = [];
  for (const record of table.records) {
    const { row, cells } = record;
    const address = table.address >= 0 ? text(cells[table.address]).replace(/\s+/g, " ") : "";
    let at = geometryOf(table, record);
    if (!at) {
      const a = listingAddress(address);
      if (!a) { missed.push({ row, address, why: address ? "not an address" : "no address" }); continue; }
      // Its number, else the same with or without a unit's letter ("B 1143" as 1143B).
      let m = [];
      for (const n of numbersOf(a)) if ((m = addressMatches(byNumber.get(n) || [], { ...a, number: n })).length) break;
      if (m.length !== 1) { missed.push({ row, address, why: m.length ? `${m.length} places match: ${m.map((x) => x.label).join("; ")}` : "not found in the map's area" }); continue; }
      at = point(m[0].lng, m[0].lat);
    }
    const properties = { "@type": id, "@id": `r${row}`, name: (table.name >= 0 && text(cells[table.name])) || address || `Row ${row}`, [`_${id}.row`]: row, ...(src ? { [`_${id}.src`]: src } : {}) };
    for (const c of table.columns) {
      const cell = cells[c.i];
      if (!text(cell)) continue;
      properties[`_${id}.c${c.i}`] = c.kind === "category" ? norm(text(cell)) : c.format === "percent" && typeof cell.v === "number" ? Math.round(cell.v * 1e8) / 1e6 : cell.v;
      if (cell.link) properties[`_${id}.l${c.i}`] = cell.link;
    }
    features.push({ type: "Feature", geometry: at, properties });
  }
  return { features, missed };
}

/** The house numbers to look up: those of rows without coordinates of their own. */
export function addressNumbers(table) {
  return [...new Set(table.records.filter((x) => !geometryOf(table, x)).flatMap((x) => { const a = listingAddress(text(x.cells[table.address])); return a ? numbersOf(a) : []; }))];
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * A layer's panel lines for its rows: how many are on the map, and those not
 * placed. `r`: { total, found, missed, skipped }, from the last time it was drawn.
 */
export function tableSummary(r, features, filtered = 0) {
  if (!r) return [];
  // Found in the area's box, but outside its outline: not drawn.
  const outside = Math.max(0, (r.found ?? features.length) - features.length - filtered);
  const lines = [{ text: `${features.length} of ${plural(r.total, "row")} on the map${filtered ? ` · ${filtered} filtered out` : ""}${outside ? ` · ${outside} just outside the area` : ""}`,
    why: "rows placed by their coordinates, or by their addresses, found among OpenStreetMap's addresses in the map's area" + (filtered ? `; ${filtered} left out by the layer's filters` : "") + (outside ? `; ${outside} found in its box but outside its outline aren't drawn` : "")
      + (r.skipped ? `; ${plural(r.skipped, "row")} above or below the list without an address (tallies, totals) not counted` : "") }];
  if (r.missed.length) {
    const names = r.missed.map((m) => m.address || `row ${m.row}`);
    lines.push({ text: `Not placed (${r.missed.length}): ${names.slice(0, 4).join(", ")}${names.length > 4 ? ", …" : ""}`, why: "rows whose addresses couldn't be found; open to list them all",
      items: r.missed.map((m) => ({ text: `row ${m.row}${m.address ? `, ${m.address}` : ""}: ${m.why}` })), help: "unmapped-rows" });
  }
  return lines;
}
