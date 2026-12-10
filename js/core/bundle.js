// Routes that share a street, drawn side by side like a transit map instead
// of on top of each other; zoomed out, where side by side is a tangle, as
// one line per street, wider the more routes run on it. Pure functions, no DOM.
//
// Routes in OSM are lists of street segments, and routes on the same street
// share those segments exactly, so finding the overlaps is a lookup. Each
// route is cut into runs where the routes sharing the street don't change;
// each run gets a slot (… -1, 0, +1 …), which the map turns into a sideways
// shift in pixels (MapLibre's line-offset).

const ptKey = (p) => `${p[0]},${p[1]}`;

// One route, whichever direction: both relations of route 7 count once, and
// lettered variants (GO 30, 30A, 30B…) share a place, as one service.
const routeKey = (props) => {
  const ref = typeof props.ref === "string" ? props.ref.trim().replace(/^(\d+)[A-Za-z]$/, "$1") : "";
  return `${props.network || props.operator || ""}|${ref || props.name || props["@id"]}`;
};

// Route numbers in the order people expect: 2, 7, 10, 201, 201A.
const byRef = (a, b) => a.localeCompare(b, undefined, { numeric: true });

function partsOf(g) {
  if (!g) return [];
  if (g.type === "LineString") return [g.coordinates];
  if (g.type === "MultiLineString") return g.coordinates;
  return [];
}

/**
 * @param {object} fc  a FeatureCollection of route relations (lines)
 * @returns {object} a FeatureCollection where each line is cut into pieces,
 *   each with a `_slot` property: how many line widths to shift it sideways
 *   (signed, for the direction the piece is drawn in). Other features and
 *   parts outside the area (`_outside`) are kept as they are, slot 0.
 */
export function sideBySide(fc) {
  const features = fc?.features || [];

  const routesOn = routesBySegment(features);

  // One order for all routes everywhere, so they keep their sides from block
  // to block (not the fewest crossings, but simple and steady).
  const order = new Map([...new Set(features.filter(isLine).map((f) => routeKey(f.properties)))].sort(byRef).map((r, i) => [r, i]));
  const slotCache = new Map(); // segment key -> Map(route -> slot)
  const slotOf = (k, r) => {
    if (!slotCache.has(k)) {
      const rs = [...routesOn.get(k)].sort((a, b) => order.get(a) - order.get(b));
      slotCache.set(k, new Map(rs.map((x, i) => [x, i - (rs.length - 1) / 2])));
    }
    return slotCache.get(k).get(r);
  };

  const out = [];
  for (const f of features) {
    if (!isLine(f)) {
      out.push(f);
      continue;
    }
    const r = routeKey(f.properties);
    for (const part of partsOf(f.geometry)) {
      let run = null;
      for (let i = 1; i < part.length; i++) {
        const [k, forward] = segKey(part[i - 1], part[i]);
        const s = slotOf(k, r);
        const slot = forward ? s : -s || 0;
        if (run && run.slot === slot) run.coords.push(part[i]);
        else {
          if (run) out.push(piece(f, run));
          run = { slot, coords: [part[i - 1], part[i]] };
        }
      }
      if (run) out.push(piece(f, run));
    }
  }
  return { type: "FeatureCollection", features: out };
}

/**
 * The streets the routes run on, each once: a FeatureCollection of lines
 * with `_n`, how many routes (counted as sideBySide does: both directions
 * and lettered variants as one) use it, and `_colour`, the colour most of
 * them have (none, the layer's, counts as one too; a tie goes to the first
 * route by number), cut where either changes.
 * Parts outside the area (`_outside`) are left out.
 */
export function corridors(fc) {
  const features = (fc?.features || []).filter(isLine);
  const routesOn = routesBySegment(features);
  const colourOf = new Map();
  for (const f of features) colourOf.set(routeKey(f.properties), f.properties.colour ?? f.properties._colour ?? "");
  const done = new Set();
  const out = [];
  const flush = (run) => run && out.push({ type: "Feature", properties: { _n: run.n, ...(run.colour ? { _colour: run.colour } : {}) }, geometry: { type: "LineString", coordinates: run.coords } });
  for (const f of features) {
    for (const part of partsOf(f.geometry)) {
      let run = null;
      for (let i = 1; i < part.length; i++) {
        const [k] = segKey(part[i - 1], part[i]);
        if (done.has(k)) {
          flush(run);
          run = null;
          continue;
        }
        done.add(k);
        const rs = routesOn.get(k);
        const colour = mostCommon([...rs].sort(byRef).map((r) => colourOf.get(r)));
        if (run && run.n === rs.size && run.colour === colour) run.coords.push(part[i]);
        else {
          flush(run);
          run = { n: rs.size, colour, coords: [part[i - 1], part[i]] };
        }
      }
      flush(run);
    }
  }
  return { type: "FeatureCollection", features: out };
}

// The value seen most often; on a tie, the first of them.
function mostCommon(xs) {
  const n = new Map();
  for (const x of xs) n.set(x, (n.get(x) || 0) + 1);
  let best = xs[0];
  for (const x of xs) if (n.get(x) > n.get(best)) best = x;
  return best;
}

const isLine = (f) => !f.properties?._outside && partsOf(f.geometry).length > 0;

// A segment's key is its two ends in a fixed order, which is also the
// direction "left" and "right" are measured in, so every route agrees on
// which side is which. [key, whether a→b is that order]
function segKey(a, b) {
  const ka = ptKey(a), kb = ptKey(b);
  return ka < kb ? [`${ka} ${kb}`, true] : [`${kb} ${ka}`, false];
}

// Which routes use each segment: segment key -> Set of route keys.
function routesBySegment(features) {
  const routesOn = new Map();
  for (const f of features) {
    if (!isLine(f)) continue;
    const r = routeKey(f.properties);
    for (const part of partsOf(f.geometry)) {
      for (let i = 1; i < part.length; i++) {
        const [k] = segKey(part[i - 1], part[i]);
        if (!routesOn.has(k)) routesOn.set(k, new Set());
        routesOn.get(k).add(r);
      }
    }
  }
  return routesOn;
}

const piece = (f, run) => ({
  type: "Feature",
  properties: { ...f.properties, _slot: run.slot },
  geometry: { type: "LineString", coordinates: run.coords },
});
