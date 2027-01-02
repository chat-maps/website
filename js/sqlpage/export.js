// The SQL page's downloads (sql.js): a result as CSV, or as GeoJSON (each row a feature,
// its shape the result's GeoJSON column, shape before geom, else lon and lat); and the copy to
// paste into a spreadsheet.

import { osmUrl, webLink } from "./cells.js";
import { OSM_CREDIT } from "../shared/osmcredit.js";

/** Rows as CSV (RFC 4180: a field with a comma, quote or line break in quotes). */
export function toCSV(columns, rows) {
  const f = (v) => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [columns, ...rows].map((r) => r.map(f).join(",")).join("\r\n") + "\r\n";
}

const isGeo = (v) => typeof v === "string" && v.startsWith('{"type":"');
const json = (v) => { try { return JSON.parse(v); } catch { return null; } };

/** Which column is the rows' shape: shape, else the first GeoJSON column; -1: none. */
export function shapeColumn(columns, rows) {
  const cols = columns.map((c, k) => k).filter((k) => rows.some((r) => isGeo(r[k])));
  return cols.find((k) => columns[k] === "shape") ?? cols[0] ?? -1;
}

/** Rows as a GeoJSON FeatureCollection, or null if they've no shape and no lon and lat.
 *  The other columns are each feature's properties (a JSON object, such as tags, as one);
 *  GeoJSON columns besides its shape are left out. */
export function toGeoJSON(columns, rows) {
  const s = shapeColumn(columns, rows), x = columns.indexOf("lon"), y = columns.indexOf("lat");
  if (s < 0 && (x < 0 || y < 0)) return null;
  const features = rows.map((r) => {
    const geometry = s >= 0 ? (isGeo(r[s]) ? json(r[s]) : null) : r[x] != null && r[y] != null ? { type: "Point", coordinates: [r[x], r[y]] } : null;
    const properties = {};
    columns.forEach((c, k) => {
      const v = r[k];
      if (k === s || isGeo(v)) return;
      properties[c] = typeof v === "string" && v.startsWith("{") ? json(v) ?? v : v;
    });
    return { type: "Feature", geometry, properties };
  });
  return { type: "FeatureCollection", credits: [OSM_CREDIT], features };
}

// The most characters a Google Sheets cell holds. (Excel's: 32,767.)
const CELL_MOST = 50000;
// Text a spreadsheet would take for something else: 01234, +1-519…, 3-4, =A1, 2026-12-28, TRUE.
const misread = (v) => !/^\p{L}[^\d]*$/u.test(v) || /^(true|false)$/i.test(v);
const html = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Rows to paste into a spreadsheet (#1341): { html, text, out }. html: a table, its links as
 * the page's (cells.js) but with a web address whole; text that would be misread marked as
 * text, in Google Sheets' own way and Excel's. text: the same tab-separated, for what takes no
 * table. out: how many values were left out, said in their cells: those too long for a cell,
 * and those `isOutline(row, column)` says aren't the whole shape.
 */
export function toSheets(columns, rows, isOutline = () => false) {
  let out = 0;
  const td = (v) => {
    if (v == null) return "<td></td>";
    if (typeof v !== "string") return `<td>${v}</td>`;
    const osm = osmUrl(v), web = osm ? null : webLink(v), href = osm ?? web?.href;
    const named = web && v[0] === "[", says = named ? web.text : v;
    // (An id's or an address's link is text already.)
    const text = (!href || named) && misread(says) ? ` style="mso-number-format:'\\@'" data-sheets-value="${html(JSON.stringify({ 1: 2, 2: says }))}" data-sheets-numberformat="${html('{"1":2,"2":"@"}')}"` : "";
    const shown = html(says).replace(/\r\n?|\n/g, '<br style="mso-data-placement:same-cell">');
    return href ? `<td${text} data-sheets-hyperlink="${html(href)}"><a href="${html(href)}">${shown}</a></td>` : `<td${text}>${shown}</td>`;
  };
  const tsv = (v) => { const s = v == null ? "" : String(v); return /["\t\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const trs = [`<tr>${columns.map((c) => `<th>${html(c)}</th>`).join("")}</tr>`], lines = [columns.map(tsv).join("\t")];
  rows.forEach((r, i) => {
    const kept = columns.map((_, k) => {
      const v = r[k];
      if (typeof v !== "string" || (v.length <= CELL_MOST && !isOutline(i, k))) return v;
      out++;
      return isOutline(i, k) ? "(left out: a huge shape)" : `(left out: ${v.length.toLocaleString("en")} characters)`;
    });
    trs.push(`<tr>${kept.map(td).join("")}</tr>`);
    lines.push(kept.map(tsv).join("\t"));
  });
  // (Google's own tag: Sheets reads its data-sheets- attributes.)
  return { html: `<meta charset="utf-8"><google-sheets-html-origin><table>${trs.join("")}</table></google-sheets-html-origin>`, text: lines.join("\n"), out };
}
