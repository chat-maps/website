// Routes that share a street, drawn side by side like a transit map instead
// of on top of each other; zoomed out, where side by side is a tangle, as
// one line per street, wider the more routes run on it. Pure functions, no DOM.
//
// Routes in OSM are lists of street segments, and routes on the same street
// share those segments exactly, so finding the overlaps is a lookup. Each
// route is cut into runs where the routes sharing the street don't change;
// each run gets a slot (… -1, 0, +1 …), which the map turns into a sideways
// shift in pixels (MapLibre's line-offset).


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
  const { segs, routesOn } = segmentsOf(features);

  // One order for all routes everywhere, so they keep their sides from block
  // to block (not the fewest crossings, but simple and steady): their numbers (segmentsOf).
  const slotCache = new Map(); // segment -> Map(route -> slot)
  const slotOf = (k, r) => {
    if (routesOn.get(k).size === 1) return 0; // (most: a route alone on its street)
    let slots = slotCache.get(k);
    if (!slots) {
      const rs = [...routesOn.get(k)].sort((a, b) => a - b);
      slotCache.set(k, (slots = new Map(rs.map((x, i) => [x, i - (rs.length - 1) / 2]))));
    }
    return slots.get(r);
  };

  const out = [];
  for (const f of features) {
    const line = segs.get(f);
    // (One properties object for its pieces of a slot: 80,000 pieces of France's train
    // routes each copied every tag.)
    const props = new Map();
    const piece = (f, run) => {
      let p = props.get(run.slot);
      if (!p) props.set(run.slot, (p = { ...f.properties, _slot: run.slot }));
      return { type: "Feature", properties: p, geometry: { type: "LineString", coordinates: run.coords } };
    };
    if (!line) {
      out.push(f);
      continue;
    }
    partsOf(f.geometry).forEach((part, p) => {
      const { keys, forward } = line.parts[p];
      let run = null;
      for (let i = 1; i < part.length; i++) {
        const s = slotOf(keys[i - 1], line.route);
        const slot = forward[i - 1] ? s : -s || 0;
        if (run && run.slot === slot) run.coords.push(part[i]);
        else {
          if (run) out.push(piece(f, run));
          run = { slot, coords: [part[i - 1], part[i]] };
        }
      }
      if (run) out.push(piece(f, run));
    });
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
  const { segs, routesOn } = segmentsOf(fc?.features || []); // (route numbers: byRef's order)
  const colourOf = new Map();
  for (const f of features) colourOf.set(segs.get(f).route, f.properties.colour ?? f.properties._colour ?? "");
  const done = new Set();
  const out = [];
  const flush = (run) => run && out.push({ type: "Feature", properties: { _n: run.n, ...(run.colour ? { _colour: run.colour } : {}) }, geometry: { type: "LineString", coordinates: run.coords } });
  for (const f of features) {
    const line = segs.get(f);
    partsOf(f.geometry).forEach((part, p) => {
      const { keys } = line.parts[p];
      let run = null;
      for (let i = 1; i < part.length; i++) {
        const k = keys[i - 1];
        if (done.has(k)) {
          flush(run);
          run = null;
          continue;
        }
        done.add(k);
        const rs = routesOn.get(k);
        const colour = rs.size === 1 ? colourOf.get(rs.values().next().value) : mostCommon([...rs].sort((a, b) => a - b).map((r) => colourOf.get(r)));
        if (run && run.n === rs.size && run.colour === colour) run.coords.push(part[i]);
        else {
          flush(run);
          run = { n: rs.size, colour, coords: [part[i - 1], part[i]] };
        }
      }
      flush(run);
    });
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

// The routes' segments, worked out once for a layer's features (sideBySide and corridors
// both): each line's route (a number, in byRef's order of their keys) and, per part, its
// segments' keys and directions; and which routes use each segment.
// A segment's key is its two ends' numbers in a fixed order: their "x,y" text's, which is
// also the direction "left" and "right" are measured in, so every route agrees on which
// side is which. (Numbers, not the text: France's train routes, a million segments, took
// seconds as strings. Up to 2^26 points a layer.)
const segmentsCache = new WeakMap();
function segmentsOf(features) {
  let had = segmentsCache.get(features);
  // (Unless a shape was swapped in since: js/map/core/coarse.js withShapes, in place.)
  if (had && features.every((f) => !had.segs.has(f) || had.segs.get(f).geometry === f.geometry)) return had;
  const lines = features.filter(isLine);
  const routes = [...new Set(lines.map((f) => routeKey(f.properties)))].sort(byRef);
  const routeNo = new Map(routes.map((r, i) => [r, i]));
  const ids = new Map(); // x -> Map(y -> point number)
  const texts = []; // point number -> its "x,y"
  const pointNo = (p) => {
    let ys = ids.get(p[0]);
    if (!ys) ids.set(p[0], (ys = new Map()));
    let id = ys.get(p[1]);
    if (id === undefined) {
      ys.set(p[1], (id = texts.length));
      texts.push(`${p[0]},${p[1]}`);
    }
    return id;
  };
  const segs = new Map(); // feature -> { route, parts: [{ keys, forward }] }
  const routesOn = new Map(); // segment key -> Set of route numbers
  for (const f of lines) {
    const route = routeNo.get(routeKey(f.properties));
    const parts = partsOf(f.geometry).map((part) => {
      const keys = new Float64Array(Math.max(0, part.length - 1));
      const forward = new Uint8Array(keys.length);
      let a = part.length ? pointNo(part[0]) : 0;
      for (let i = 1; i < part.length; i++) {
        const b = pointNo(part[i]);
        const fwd = texts[a] < texts[b];
        const k = fwd ? a * 2 ** 26 + b : b * 2 ** 26 + a;
        keys[i - 1] = k;
        forward[i - 1] = fwd ? 1 : 0;
        let rs = routesOn.get(k);
        if (!rs) routesOn.set(k, (rs = new Set()));
        rs.add(route);
        a = b;
      }
      return { keys, forward };
    });
    segs.set(f, { route, parts, geometry: f.geometry });
  }
  had = { segs, routesOn };
  segmentsCache.set(features, had);
  return had;
}

