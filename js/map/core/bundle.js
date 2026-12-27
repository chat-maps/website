// Routes that share a street, drawn side by side like a transit map instead
// of on top of each other; zoomed out, where side by side is a tangle, as
// one line per street, wider the more routes run on it. Pure functions, no DOM.
//
// Routes in OSM are lists of street segments, and routes on the same street
// share those segments exactly, so finding the overlaps is a lookup. Each
// route is cut into runs where the routes sharing the street don't change;
// each run gets a slot (… -1, 0, +1 …), which the map turns into a sideways
// shift in pixels (MapLibre's line-offset).

import { PointNumbers } from "./joined.js";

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

const atOnce = (steps) => { for (;;) { const { done, value } = steps.next(); if (done) return value; } };

/**
 * @param {object} fc  a FeatureCollection of route relations (lines)
 * @returns {object} a FeatureCollection where each line is cut into pieces,
 *   each with a `_slot` property: how many line widths to shift it sideways
 *   (signed, for the direction the piece is drawn in). Other features and
 *   parts outside the area (`_outside`) are kept as they are, slot 0.
 */
export const sideBySide = (fc) => atOnce(sideBySideSteps(fc));
/** The same in steps (js/shared/pause.js inSlices). `fc` isn't to change meanwhile. */
export function* sideBySideSteps(fc) {
  const features = fc?.features || [];
  const { segs, setOf, sets } = yield* segmentsOf(features);

  // One order for all routes everywhere, so they keep their sides from block
  // to block (not the fewest crossings, but simple and steady): their numbers (segmentsOf).
  const slotOf = (k, r) => {
    const rs = sets[setOf[k]];
    return rs.length === 1 ? 0 : rs.indexOf(r) - (rs.length - 1) / 2; // (most: a route alone on its street)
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
    yield;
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

// Each line's parts' boxes, worked out once.
const partBoxes = new WeakMap();
const boxesOf = (g) => partBoxes.get(g) || partBoxes.set(g, partsOf(g).map((part) => part.reduce(([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)], [Infinity, Infinity, -Infinity, -Infinity]))).get(g);
/** A layer's lines, only their stretches near a box [w, s, e, n]: every segment that may reach
 *  into it. Side by side they're as all of them are there: a street's routes are the same. */
export function nearLines(fc, [w, s, e, n]) {
  const features = [];
  for (const f of fc.features) {
    const parts = partsOf(f.geometry);
    if (!parts.length) { features.push(f); continue; }
    const boxes = boxesOf(f.geometry), near = [];
    parts.forEach((part, p) => {
      const b = boxes[p];
      if (b[0] > e || b[2] < w || b[1] > n || b[3] < s) return;
      if (b[0] >= w && b[2] <= e && b[1] >= s && b[3] <= n) return void near.push(part);
      let run = null;
      for (let i = 1; i < part.length; i++) {
        const [ax, ay] = part[i - 1], [bx, by] = part[i];
        if ((ax > e && bx > e) || (ax < w && bx < w) || (ay > n && by > n) || (ay < s && by < s)) { run = null; continue; }
        if (run) run.push(part[i]);
        else near.push((run = [part[i - 1], part[i]]));
      }
    });
    if (near.length) features.push({ ...f, geometry: { type: "MultiLineString", coordinates: near } });
  }
  return { ...fc, features };
}

/** sideBySide's, a route's pieces of a slot (they share their properties) one feature: a
 *  20th as many to send the map. And corridors': the streets of a number of routes and a colour,
 *  those of a square of `cell` degrees together if it's given (`_cell`), to send some alone. */
export function gathered(fc, cell = 0) {
  const by = new Map(), out = [];
  for (const f of fc.features) {
    const { _slot, _n, _colour } = f.properties || {};
    if (f.geometry?.type !== "LineString" || (_slot === undefined && _n === undefined)) { out.push(f); continue; }
    const [x, y] = f.geometry.coordinates[0], _cell = cell && _slot === undefined ? `${Math.floor(x / cell)},${Math.floor(y / cell)}` : undefined;
    const of = _slot === undefined ? `${_n} ${_colour} ${_cell}` : f.properties, had = by.get(of);
    if (had) { had.push(f.geometry.coordinates); continue; }
    const coordinates = [f.geometry.coordinates];
    by.set(of, coordinates);
    out.push({ ...f, ...(_cell ? { properties: { ...f.properties, _cell } } : {}), geometry: { type: "MultiLineString", coordinates } });
  }
  return { ...fc, features: out };
}

const NONE = { type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: [] } };
/** gathered's (or forMap's of it), worked out again as some routes' shapes changed, each in the
 *  place it had in `was`, the same object if it's the same: { fc, gone: places now empty }.
 *  Those it hadn't are after them. */
export function steady(fc, was) {
  const keysOf = (features) => {
    const times = new Map();
    return features.map((f) => {
      if (f === NONE) return null;
      const { "@type": t, "@id": id, _outside, _slot, _n, _colour, _cell } = f.properties, k = `${t}/${id} ${!!_outside} ${_slot} ${f.geometry?.type} ${_n} ${_colour} ${_cell}`, n = times.get(k) || 0;
      times.set(k, n + 1);
      return `${k} ${n}`;
    });
  };
  const at = new Map(keysOf(was.features).map((k, i) => [k, i]));
  const features = was.features.map(() => NONE);
  keysOf(fc.features).forEach((k, n) => {
    const f = fc.features[n], i = at.get(k);
    if (i === undefined) features.push(f);
    else features[i] = samePoints(f.geometry, was.features[i].geometry) ? was.features[i] : f;
  });
  return { fc: { ...fc, features }, gone: was.features.flatMap((f, i) => (f !== NONE && features[i] === NONE ? [i] : [])) };
}
// (The very same points: a shape not swapped has the ones it had.)
const samePoints = (a, b) => a === b || (a?.type === "MultiLineString" && b?.type === a.type && a.coordinates.length === b.coordinates.length
  && a.coordinates.every((l, i) => { const m = b.coordinates[i]; return l.length === m.length && l.every((p, j) => p === m[j]); }));

/**
 * The streets the routes run on, each once: a FeatureCollection of lines
 * with `_n`, how many routes (counted as sideBySide does: both directions
 * and lettered variants as one) use it, and `_colour`, the colour most of
 * them have (none, the layer's, counts as one too; a tie goes to the first
 * route by number), cut where either changes.
 * Parts outside the area (`_outside`) are left out.
 */
export const corridors = (fc) => atOnce(corridorsSteps(fc));
export function* corridorsSteps(fc) {
  const features = (fc?.features || []).filter(isLine);
  const { segs, setOf, sets } = yield* segmentsOf(fc?.features || []); // (route numbers: byRef's order)
  const colourOf = new Map();
  for (const f of features) colourOf.set(segs.get(f).route, f.properties.colour ?? f.properties._colour ?? "");
  const done = new Uint8Array(setOf.length);
  const colours = sets.map((rs) => (rs.length === 1 ? colourOf.get(rs[0]) : mostCommon(rs.map((r) => colourOf.get(r)))));
  const out = [];
  const flush = (run) => run && out.push({ type: "Feature", properties: { _n: run.n, ...(run.colour ? { _colour: run.colour } : {}) }, geometry: { type: "LineString", coordinates: run.coords } });
  for (const f of features) {
    yield;
    const line = segs.get(f);
    partsOf(f.geometry).forEach((part, p) => {
      const { keys } = line.parts[p];
      let run = null;
      for (let i = 1; i < part.length; i++) {
        const k = keys[i - 1];
        if (done[k]) {
          flush(run);
          run = null;
          continue;
        }
        done[k] = 1;
        const n = sets[setOf[k]].length, colour = colours[setOf[k]];
        if (run && run.n === n && run.colour === colour) run.coords.push(part[i]);
        else {
          flush(run);
          run = { n, colour, coords: [part[i - 1], part[i]] };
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
// segments' numbers and directions; and which routes use each segment: which set of them
// (setOf), the few sets there are each a list in order (sets).
// A segment is its two ends in a fixed order, their "x,y" text's, which is also the direction
// "left" and "right" are measured in, so every route agrees on which side is which.
// (Numbers in arrays, not a Set a segment: England's train routes, 700,000 segments, are
// worked out again as their whole shapes come, the page waiting: #1220.)
const segmentsCache = new WeakMap();
function* segmentsOf(features) {
  let had = segmentsCache.get(features);
  // (Unless a shape was swapped in since: js/map/core/coarse.js withShapes, in place.)
  if (had && features.every((f) => !had.segs.has(f) || had.segs.get(f).geometry === f.geometry)) return had;
  const lines = features.filter(isLine);
  const keys = lines.map((f) => routeKey(f.properties));
  const routes = [...new Set(keys)].sort(byRef);
  const routeNo = new Map(routes.map((r, i) => [r, i]));
  let total = 0;
  for (const f of lines) for (const part of partsOf(f.geometry)) total += part.length;
  const points = new PointNumbers(total), texts = []; // (a point's text: only when a street's shared)
  const textOf = (n) => (texts[n] ??= `${points.xs[at[n]]},${points.ys[at[n]]}`);
  // The segments, by open addressing over their ends' numbers (a < b).
  const cap = 2 ** Math.ceil(Math.log2(total * 2 + 2)), mask = cap - 1, table = new Int32Array(cap).fill(-1);
  const as = new Int32Array(total), bs = new Int32Array(total), setOf = new Int32Array(total);
  let n = 0;
  const segmentNo = (a, b) => {
    if (a > b) [a, b] = [b, a];
    let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x27d4eb2f);
    for (let i = (h ^ (h >>> 13)) & mask; ; i = (i + 1) & mask) {
      const k = table[i];
      if (k < 0) { table[i] = n; as[n] = a; bs[n] = b; setOf[n] = -1; return n++; }
      if (as[k] === a && bs[k] === b) return k;
    }
  };
  // Sets of routes, each once; and which a set is with one more in it.
  const sets = [], setNo = new Map(), withRoute = new Map();
  const more = (s, r) => {
    const key = (s + 1) * routes.length + r;
    let to = withRoute.get(key);
    if (to === undefined) {
      const rs = s < 0 ? [r] : sets[s].includes(r) ? sets[s] : [...sets[s], r].sort((x, y) => x - y), text = rs.join();
      to = setNo.get(text);
      if (to === undefined) { setNo.set(text, (to = sets.length)); sets.push(rs); }
      withRoute.set(key, to);
    }
    return to;
  };
  const segs = new Map(); // feature -> { route, parts: [{ keys, forward }] }
  for (const [i, f] of lines.entries()) {
    yield;
    const route = routeNo.get(keys[i]);
    const parts = partsOf(f.geometry).map((part) => {
      const ks = new Int32Array(Math.max(0, part.length - 1)), forward = new Uint8Array(ks.length);
      let a = part.length ? points.of(part[0]) : 0;
      for (let i = 1; i < part.length; i++) {
        const b = points.of(part[i]), k = segmentNo(a, b);
        ks[i - 1] = k;
        forward[i - 1] = a <= b ? 1 : 0; // (by number, till every segment's routes are known)
        setOf[k] = more(setOf[k], route);
        a = b;
      }
      return { keys: ks, forward };
    });
    segs.set(f, { route, parts, geometry: f.geometry });
  }
  // The directions, by the ends' texts, of the streets that are shared (alone, a route's in the middle).
  const at = new Int32Array(points.size);
  for (let i = 0; i < points.cap; i++) if (points.ids[i] >= 0) at[points.ids[i]] = i;
  const flip = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    if (k % 5000 === 0) yield;
    if (sets[setOf[k]].length > 1 && textOf(as[k]) > textOf(bs[k])) flip[k] = 1;
  }
  for (const { parts } of segs.values()) for (const { keys, forward } of parts) for (let i = 0; i < keys.length; i++) forward[i] ^= flip[keys[i]];
  had = { segs, setOf: setOf.subarray(0, n), sets };
  segmentsCache.set(features, had);
  return had;
}
