// What a feature is, for its popup: a title (name, ref), what kind of thing
// it is, the few tags most worth reading first, then all its tags. Also
// which features lie under a click, for "what's here?" (right-click).

import { formatLength, formatArea } from "../../shared/measure.js";
import { tagLinks } from "../../shared/taglinks.js";

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const link = (href, text) => (/^https?:\/\//i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
// A tag's value, its links clickable.
const valueHTML = (k, v) => tagLinks(k, v).map(({ text, href }) => (href ? link(href, text) : esc(text))).join("");
export const humanize = (v) => { const s = String(v).replace(/_/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

/**
 * The catalog concept that best names a feature: the one whose tags it has
 * most of (all of them, ignoring "*"). OSM presets first, then curated ones.
 */
export function kindOf(catalog, props) {
  let best = null;
  let bestScore = 0;
  const { concepts, byKey } = conceptIndex(catalog);
  // Only concepts whose first tag it has can match: in the catalog's order.
  const at = new Set();
  for (const k in props) for (const i of byKey.get(k) || []) at.add(i);
  for (const i of [...at].sort((a, b) => a - b)) {
    const [c, entries] = concepts[i];
    let n = 0;
    for (const [k, v] of entries) {
      const have = props[k];
      if (have === undefined) { n = -1; break; }
      if (v === "*") continue;
      if (Array.isArray(v) ? !v.includes(have) : String(v) !== String(have)) { n = -1; break; }
      n++;
    }
    if (n <= 0) continue;
    const score = n * 2 + (c.id.startsWith("x/") ? 0 : 1);
    if (score > bestScore) { best = c; bestScore = score; }
  }
  return best?.name || null;
}

// Per catalog: its concepts with their tags, and by their first tag's key which
// they are (kindOf runs for each of a layer's tens of thousands of things: issue #174).
const conceptIndexes = new WeakMap();
const NO_CATALOG = { concepts: [], byKey: new Map() };
function conceptIndex(catalog) {
  if (!catalog?.concepts) return NO_CATALOG;
  let index = conceptIndexes.get(catalog);
  if (index) return index;
  const concepts = [], byKey = new Map();
  for (const c of catalog.concepts) {
    const entries = Object.entries(c.tags);
    if (!entries.length) continue;
    const k = entries[0][0];
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(concepts.length);
    concepts.push([c, entries]);
  }
  index = { concepts, byKey };
  conceptIndexes.set(catalog, index);
  return index;
}

// Keys that say what kind of thing a feature is, for a name when the catalog has none.
const KIND_KEYS = ["amenity", "shop", "tourism", "leisure", "highway", "railway", "public_transport", "waterway", "natural", "landuse", "boundary", "place", "building", "man_made", "historic", "office", "craft", "power", "aeroway", "barrier"];

function kindName(catalog, p) {
  if (p.type === "route" && p.route) return `${humanize(p.route)} route`;
  if (p.boundary === "administrative" && p.admin_level) {
    // The curated name for the level, made singular: "Ward boundary".
    const c = catalog?.byId?.get(`x/admin/${p.admin_level}`);
    return c ? c.name.replace(/ies$/, "y").replace(/s$/, "") : `Boundary (admin level ${p.admin_level})`;
  }
  const named = kindOf(catalog, p);
  if (named) return named;
  const k = KIND_KEYS.find((k) => p[k] !== undefined);
  if (!k) return null;
  return p[k] === "yes" ? humanize(k) : humanize(p[k]);
}

// Is the ref a word of the name ("7" in "7 King", not in "17 King"), case aside? By search,
// not a RegExp made for each: a layer's summary asks it of every route, and those took a
// third of a second for France's 1,500 train routes.
const WORD_CHAR = /[\p{L}\p{N}]/u;
function refInName(ref, name) {
  const r = ref.toLowerCase(), n = name.toLowerCase();
  if (!r) return false;
  for (let at = n.indexOf(r); at >= 0; at = n.indexOf(r, at + 1)) {
    const before = String.fromCodePoint(n.codePointAt(at - 1) ?? 32), after = n.slice(at + r.length).codePointAt(0);
    if ((at === 0 || !WORD_CHAR.test(before)) && (after === undefined || !WORD_CHAR.test(String.fromCodePoint(after)))) return true;
  }
  return false;
}

/**
 * The feature's title: "7 · King" for routes; else its name, brand or ref.
 * A name a plugin gave it (_name: a ski run's, even down a road) comes first.
 */
// An airport's code, as people know it (#1314): IATA's (YYZ), else ICAO's (CYYZ), which small
// airfields often have alone.
const codeOf = (p) => (p.aeroway === "aerodrome" && [p.iata, p.icao].find((c) => typeof c === "string" && c.trim())?.trim()) || null;

export function titleOf(p) {
  if (typeof p._name === "string") return p._name;
  const { name, ref } = p;
  const code = codeOf(p);
  if (code && name) return refInName(code, name) ? name : `${code} · ${name}`;
  if (ref && name) {
    if (p.type !== "route" && !p.highway) return name;
    return refInName(ref, name) ? name : `${ref} · ${name}`;
  }
  return name || p.brand || ref || p["addr:housename"] || (p["addr:housenumber"] && p["addr:street"] ? `${p["addr:housenumber"]} ${p["addr:street"]}` : null) || p.operator || null;
}

const yesNo = (v) => (v === "yes" ? "yes" : v === "no" ? "no" : v);
const wikiLink = (v) => {
  const m = /^([a-z-]+):(.+)$/.exec(v);
  return m ? link(`https://${m[1]}.wikipedia.org/wiki/${encodeURIComponent(m[2].replace(/ /g, "_"))}`, m[2]) : esc(v);
};

// The summary rows, in order: a label and the value's HTML, or nothing.
// Only tags the feature has show; what the layer is defined by doesn't.
const ROWS = [
  ["route", (p) => (p.from || p.to ? esc([p.from, ...(p.via ? p.via.split(";") : []), p.to].filter(Boolean).map((s) => s.trim()).join(" → ")) : null)],
  ["network", (p) => p.network && esc(p.network)],
  ["operator", (p, t) => p.operator && p.operator !== t && esc(p.operator)],
  ["brand", (p, t) => p.brand && p.brand !== t && esc(p.brand)],
  ["address", (p) => {
    // (Or the whole of it: OSM's addr:full, or a name index's, in its country's order, #713.)
    const street = [p["addr:housenumber"], p["addr:street"]].filter(Boolean).join(" ") || p["addr:full"];
    const parts = [p["addr:unit"] ? `Unit ${p["addr:unit"]}` : null, street, p["addr:city"]].filter(Boolean);
    return street ? esc(parts.join(", ")) : null;
  }],
  // (A chain's shop's own name, "King & Weber"; an artwork's artist; a defibrillator's spot.)
  ["branch", (p, t) => p.branch && !String(t || "").includes(p.branch) && esc(p.branch)],
  ["artist", (p) => p.artist_name && esc(p.artist_name)],
  ["where", (p) => p["defibrillator:location"] && esc(p["defibrillator:location"])],
  ["inscription", (p) => p.inscription && esc(p.inscription)],
  ["hours", (p) => p.opening_hours && esc(p.opening_hours)],
  ["cuisine", (p) => p.cuisine && esc(p.cuisine.split(";").map(humanize).join(", "))],
  ["website", (p) => { const w = p.website || p["contact:website"]; return w && link(tagLinks("website", w)[0].href || w, w.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")); }],
  ["phone", (p) => { const t = p.phone || p["contact:phone"]; return t && `<a href="tel:${esc(t.replace(/[^\d+]/g, ""))}">${esc(t)}</a>`; }],
  ["ref", (p, t) => p.ref && !String(t || "").includes(p.ref) && esc(p.ref)],
  ["routes", (p) => p.route_ref && esc(p.route_ref.replace(/;/g, ", "))],
  ["surface", (p) => p.surface && esc(humanize(p.surface))],
  ["lanes", (p) => p.lanes && esc(p.lanes)],
  ["speed limit", (p) => p.maxspeed && esc(p.maxspeed)],
  ["cycleway", (p) => { const c = p.cycleway || p["cycleway:both"] || p["cycleway:right"] || p["cycleway:left"]; return c && c !== "no" && esc(humanize(c)); }],
  ["lit", (p) => p.lit && esc(yesNo(p.lit))],
  ["shelter", (p) => p.shelter && esc(yesNo(p.shelter))],
  ["bench", (p) => p.bench && esc(yesNo(p.bench))],
  ["grades", (p) => p.grades && esc(p.grades)],
  ["level", (p) => p["isced:level"] && esc(p["isced:level"])],
  ["population", (p) => p.population && esc(Number(p.population).toLocaleString("en"))],
  ["access", (p) => p.access && p.access !== "yes" && esc(p.access)],
  ["wheelchair", (p) => p.wheelchair && esc(p.wheelchair)],
  ["wikipedia", (p) => p.wikipedia && wikiLink(p.wikipedia)],
  ["wikidata", (p) => p.wikidata && valueHTML("wikidata", p.wikidata)],
];

// Rows that aren't one OSM tag under its own name: where they come from,
// shown on hover; the popup sets their label in italics.
const DERIVED = {
  route: "from the from, via and to tags",
  address: "from the addr:* tags",
  hours: "opening_hours",
  artist: "artist_name",
  where: "defibrillator:location",
  website: (p) => !p.website && "contact:website",
  phone: (p) => !p.phone && "contact:phone",
  routes: "route_ref",
  "speed limit": "maxspeed",
  cycleway: (p) => !p.cycleway && "cycleway:both, cycleway:right or cycleway:left",
  level: "isced:level",
};

/**
 * A feature's popup parts.
 * @param {object} props  OSM tags, plus @type/@id and our own fields
 * @param {{catalog?: object, fields?: object[], colorBy?: string}} [opts]  fields: the facts plugins add (js/map/plugins/), as resolved for its layer; colorBy: the field its layer is coloured by, shown first
 * @returns {{title: string|null, kind: string|null, rows: [label: string, html: string, from?: string][], tags: [string, string][], osm: {type, id}|null}}
 */
export function summarize(props, { catalog, fields = [], colorBy = "" } = {}) {
  const { "@type": type, "@id": id, ...rest } = props;
  const isOsm = type === "node" || type === "way" || type === "relation";
  const p = Object.fromEntries(Object.entries(rest).filter(([k]) => !k.startsWith("_") && !k.startsWith("@")));
  const title = titleOf(props._name ? { ...p, _name: props._name } : p);
  const kind = kindName(catalog, p);
  const rows = [];
  // (A plugin's row and one of these of the same name, "population": the plugin's.)
  const own = new Set(), fixed = new WeakSet();
  // Plugins' facts (js/map/plugins/): a row each where shown, after the route
  // row ("top") or at the end.
  const pluginRows = (where) => {
    for (const f of [...fields].sort((a, b) => (b.key === colorBy) - (a.key === colorBy))) {
      // The field the layer is coloured by shows, first, wherever its popup says.
      const coloured = colorBy && f.key === colorBy;
      if (coloured ? where !== "top" : f.popup !== where) continue;
      const v = f.value ? f.value(props) : props[f.prop];
      // A number field: its number, or "no data" (js/map/plugins/index.js).
      const n = f.shown ? f.shown(v, props) : null;
      if (n !== null) { own.add(f.label); rows.push(f.why ? [f.label, esc(n), f.why] : [f.label, esc(n)]); continue; }
      if (v === undefined || v === null || v === "") continue;
      const html = f.format ? f.format(v, props) : (() => { const c = f.classes?.find((c) => c.value === v); return c ? esc(c.text || c.label) : esc(v); })();
      if (html) { own.add(f.label); rows.push(f.why ? [f.label, html, f.why] : [f.label, html]); }
    }
  };
  for (const [label, fn] of ROWS) {
    const v = fn(p, title);
    if (v) {
      const from = typeof DERIVED[label] === "function" ? DERIVED[label](p) : DERIVED[label];
      const row = from ? [label, v, from] : [label, v];
      fixed.add(row);
      rows.push(row);
    }
    if (label === "route") pluginRows("top");
  }
  // Measured from the shape (js/shared/measure.js). A line OSM has in pieces
  // (js/map/core/joined.js): the whole's length; the tags are this piece's.
  if (props._partOf) rows.push(["part of", esc(props._partOf), "the runs (or lines) with names this stretch joins up, in OpenStreetMap"]);
  const PIECES = "ways (and the route holding them) with this name that meet, highlighted together; the tags below are this piece's";
  if (props._pieces > 1 && props._wholeLength) rows.push(["length", `${formatLength(props._wholeLength)} · ${props._pieces} pieces in OpenStreetMap`, `measured from the shapes in OpenStreetMap, of the whole: its route, else its pieces together. Pieces: ${PIECES}`]);
  else {
    if (props._pieces > 1) rows.push(["pieces", `${props._pieces} in OpenStreetMap`, PIECES]);
    if (props._length) rows.push(["length", formatLength(props._length), "measured from its shape in OpenStreetMap"]);
  }
  if (props._area) rows.push(["area", formatArea(props._area), `measured from its shape${isOsm ? " in OpenStreetMap" : ""}`]);
  pluginRows("end");
  const tags = Object.entries(p).sort(([a], [b]) => a.localeCompare(b));
  return { title, kind, rows: rows.filter((r) => !(fixed.has(r) && own.has(r[0]))), tags, osm: isOsm && id ? { type, id } : null };
}

/**
 * A feature's title: its name, else what it is, said to be unnamed ("Unnamed lake", not
 * "Lake", which reads as its name). ("ATM" stays as it is: "Unnamed ATM".)
 */
export function headingOf(s) {
  if (s.title) return s.title;
  if (!s.kind) return "Unnamed feature";
  return `Unnamed ${/^\p{Lu}\p{Ll}/u.test(s.kind) ? s.kind[0].toLowerCase() + s.kind.slice(1) : s.kind}`;
}

/** The popup's HTML. `head`: an optional line above it (e.g. the layer). */
export function summaryHTML(s, { head = "", openTags = false } = {}) {
  const title = headingOf(s);
  const kind = s.title && s.kind && s.kind !== s.title ? `<div class="fi-kind">${esc(s.kind)}</div>` : "";
  const rows = s.rows.map(([k, v, from]) => `<tr><th${from ? ` class="derived" title="${esc(from)}"` : ""}>${esc(k)}</th><td>${v}</td></tr>`).join("");
  const osm = s.osm ? link(`https://www.openstreetmap.org/${s.osm.type}/${s.osm.id}`, `${s.osm.type} ${s.osm.id}`) : "";
  const tags = s.tags.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${valueHTML(k, v)}</td></tr>`).join("");
  return `${head ? `<div class="fi-layer">${head}</div>` : ""}<div class="fi-title">${esc(title)}</div>${kind}`
    + (rows ? `<table class="fi-rows">${rows}</table>` : "")
    + `<details class="fi-tags"${openTags ? " open" : ""}><summary>all tags (${s.tags.length}) ${osm}</summary><table>${tags}</table></details>`;
}

// ---- what's under a click ----


function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function lineDist(p, line) {
  let d = Infinity;
  for (let i = 1; i < line.length; i++) d = Math.min(d, segDist(p, line[i - 1], line[i]));
  return line.length === 1 ? Math.hypot(p[0] - line[0][0], p[1] - line[0][1]) : d;
}
export function inRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); };

/**
 * The features under a point, nearest and smallest first: points within
 * `tol` px, then lines, then the areas that contain it, smallest first.
 * @param {GeoJSON.Feature[]} features
 * @param {(lngLat: [number, number]) => [number, number]} project  to screen px
 * @param {[number, number]} at  the point, in screen px
 */
/**
 * What's under `at` (px), nearest first: points within `pointTol`, then lines within
 * `tol`, then areas it's in (smallest first), then lines and areas' edges only within
 * `farTol` (a shape that may be that far off what's drawn), nearest first.
 */
export function hitTest(features, project, at, { tol = 6, pointTol = 10, farTol = tol } = {}) {
  const hits = [];
  for (const f of features) {
    const g = f.geometry;
    if (!g) continue;
    const P = (c) => project(c);
    let rank = null;
    if (g.type === "Point" || g.type === "MultiPoint") {
      const pts = g.type === "Point" ? [g.coordinates] : g.coordinates;
      const d = Math.min(...pts.map((c) => { const q = P(c); return Math.hypot(q[0] - at[0], q[1] - at[1]); }));
      if (d <= pointTol) rank = [0, d];
    } else if (g.type === "LineString" || g.type === "MultiLineString") {
      const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
      const d = Math.min(...lines.map((l) => lineDist(at, l.map(P))));
      if (d <= tol) rank = [1, d];
      else if (d <= farTol) rank = [3, d];
    } else if (g.type === "Polygon" || g.type === "MultiPolygon") {
      const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
      for (const rings of polys) {
        const px = rings.map((r) => r.map(P));
        const edge = Math.min(...px.map((r) => lineDist(at, r)));
        const inside = inRing(at, px[0]) && !px.slice(1).some((r) => inRing(at, r));
        if (inside || edge <= tol) {
          const a = ringArea(px[0]);
          if (!rank || rank[0] !== 2 || a < rank[1]) rank = [2, a];
        } else if (edge <= farTol && (!rank || (rank[0] === 3 && edge < rank[1]))) rank = [3, edge];
      }
    }
    if (rank) hits.push({ f, rank });
  }
  return hits.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]).map((h) => h.f);
}
