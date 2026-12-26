// The SQL page's downloads (sql.js): a result as CSV, or as GeoJSON (each row a feature,
// its shape the result's GeoJSON column, shape before geom, else lon and lat).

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
  return { type: "FeatureCollection", features };
}
