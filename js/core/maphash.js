// The address's #m=… for one of your maps: its id, and the view, as
// "#m=<id>&at=<zoom>/<lat>/<lng>" (zoom, latitude, longitude, as
// openstreetmap.org's #map= has them), so a link copied, or a session log's
// page, opens where it was looked at.

/** The hash for map `id` at `view` ({ center: [lng, lat], zoom }), or without one. */
export function mapHash(id, view) {
  if (!id) return "";
  const at = view && Array.isArray(view.center) && Number.isFinite(view.zoom)
    ? `&at=${round(view.zoom, 2)}/${round(view.center[1], 5)}/${round(view.center[0], 5)}`
    : "";
  return `#m=${id}${at}`;
}

const round = (x, d) => String(Number(x.toFixed(d)));

/** A #m=… hash's map id and view: { id, view? }, or null for another hash. */
export function readMapHash(hash) {
  const m = /^#m=([^&]*)(?:&(.*))?$/.exec(String(hash || ""));
  if (!m) return null;
  const at = new URLSearchParams(m[2] || "").get("at")?.split("/").map(Number);
  const ok = at?.length === 3 && at.every(Number.isFinite) && at[0] >= 0 && at[0] <= 24 && Math.abs(at[1]) <= 90 && Math.abs(at[2]) <= 180;
  return { id: m[1], ...(ok ? { view: { center: [at[2], at[1]], zoom: at[0] } } : {}) };
}
