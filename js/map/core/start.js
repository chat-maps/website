// Where a new map opens (issue #338): near the visitor, from the page's
// <meta name="near" content="<lon>,<lat>"> (worker/index.js puts Cloudflare's
// guess from their address there), else Kitchener-Waterloo.
export const HOME = [-80.49, 43.45];

/** The meta's [lon, lat], or HOME without one (or a bad one). */
export function startCenter(content) {
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(content || "");
  if (!m) return HOME;
  const lon = Number(m[1]), lat = Number(m[2]);
  return Math.abs(lon) <= 180 && Math.abs(lat) <= 85 ? [lon, lat] : HOME;
}
