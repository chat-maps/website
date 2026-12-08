// What a feature is, for its popup: a title (name, ref), what kind of thing
// it is, the few tags most worth reading first, then all its tags. Also
// which features lie under a click, for "what's here?" (right-click).

import { formatLength, formatArea } from "./measure.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const link = (href, text) => (/^https?:\/\//i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
const humanize = (v) => { const s = String(v).replace(/_/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

/**
 * The catalog concept that best names a feature: the one whose tags it has
 * most of (all of them, ignoring "*"). OSM presets first, then curated ones.
 */
export function kindOf(catalog, props) {
  let best = null;
  let bestScore = 0;
  for (const c of catalog?.concepts || []) {
    const entries = Object.entries(c.tags);
    if (!entries.length) continue;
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

/** The feature's title: "7 · King" for routes; else its name, brand or ref. */
export function titleOf(p) {
  const { name, ref } = p;
  if (ref && name) {
    if ((p.type !== "route" && !p.highway) || p["piste:type"]) return name; // (a ski run down a road: the run)
    const inName = new RegExp(`(^|[^\\p{L}\\p{N}])${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}\\p{N}]|$)`, "iu").test(name);
    return inName ? name : `${ref} · ${name}`;
  }
  return name || p["piste:name"] || p.brand || ref || p["addr:housename"] || (p["addr:housenumber"] && p["addr:street"] ? `${p["addr:housenumber"]} ${p["addr:street"]}` : null) || p.operator || null;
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
  ["every", (p) => /\d/.test(p["timetable: every"] || "") && esc(p["timetable: every"])],
  // GTFS counts past midnight as 24:00, 25:00…: show the clock time.
  ["weekdays", (p) => p["timetable: weekdays"] && esc(p["timetable: weekdays"].replace(/\b(2[4-9]|3\d):/g, (_, h) => `${String(h - 24).padStart(2, "0")}:`))],
  // Whose timetable it is (they ask for credit), linked to the feed's page.
  ["timetable", (p) => p["timetable: from"] && (p["timetable: source"] ? link(p["timetable: source"], p["timetable: from"]) : esc(p["timetable: from"]))],
  // Lifts (aerialway:*) and ski runs (piste:*).
  ["duration", (p) => { const d = p["aerialway:duration"]; return d && esc(/^\d+([.,]\d+)?$/.test(d) ? `${Number(d.replace(",", "."))} min` : d); }], // ("5,50": a decimal comma)
  ["capacity", (p) => { const c = p["aerialway:capacity"]; return c && esc(/^\d+$/.test(c) ? `${Number(c).toLocaleString("en")} people an hour` : c); }],
  ["seats", (p) => { const o = p["aerialway:occupancy"]; return o && esc(`${o} ${{ chair_lift: "per chair", gondola: "per cabin", cable_car: "per cabin", mixed_lift: "per chair or cabin" }[p.aerialway] || "each"}`); }],
  ["vertical", (p) => { const d = p["aerialway:difference"]; return d && esc(/^\d+(\.\d+)?$/.test(d) ? `${d} m` : d); }],
  ["comfort", (p) => { const c = [p["aerialway:bubble"] === "yes" && "bubble", p["aerialway:heating"] === "yes" && "heated seats", p["aerialway:detachable"] === "yes" && "detachable"].filter(Boolean); return c.length && esc(c.join(", ")); }],
  ["difficulty", (p) => p["piste:difficulty"] && esc(humanize(p["piste:difficulty"]))],
  ["grooming", (p) => { const g = p["piste:grooming"]; return g && esc({ classic: "groomed", mogul: "moguls", backcountry: "not groomed" }[g] || humanize(g)); }],
  ["network", (p) => p.network && esc(p.network)],
  ["operator", (p, t) => p.operator && p.operator !== t && esc(p.operator)],
  ["brand", (p, t) => p.brand && p.brand !== t && esc(p.brand)],
  ["address", (p) => {
    const street = [p["addr:housenumber"], p["addr:street"]].filter(Boolean).join(" ");
    const parts = [p["addr:unit"] ? `Unit ${p["addr:unit"]}` : null, street, p["addr:city"]].filter(Boolean);
    return street ? esc(parts.join(", ")) : null;
  }],
  ["hours", (p) => p.opening_hours && esc(p.opening_hours)],
  ["cuisine", (p) => p.cuisine && esc(p.cuisine.split(";").map(humanize).join(", "))],
  ["website", (p) => { const w = p.website || p["contact:website"]; return w && link(w, w.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")); }],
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
];

// Rows that aren't one OSM tag under its own name: where they come from,
// shown on hover; the popup sets their label in italics.
const DERIVED = {
  route: "from the from, via and to tags",
  every: "from GTFS timetables, not OpenStreetMap",
  weekdays: "first and last departures, from GTFS timetables, not OpenStreetMap",
  timetable: "the GTFS feed the times come from, linked to its page in the Mobility Database (provider, licence, source)",
  address: "from the addr:* tags",
  hours: "opening_hours",
  website: (p) => !p.website && "contact:website",
  phone: (p) => !p.phone && "contact:phone",
  routes: "route_ref",
  "speed limit": "maxspeed",
  cycleway: (p) => !p.cycleway && "cycleway:both, cycleway:right or cycleway:left",
  level: "isced:level",
  duration: "aerialway:duration",
  capacity: "aerialway:capacity",
  seats: "aerialway:occupancy",
  vertical: "aerialway:difference: how far it climbs",
  comfort: "aerialway:bubble, aerialway:heating, aerialway:detachable",
  difficulty: "piste:difficulty",
  grooming: "piste:grooming",
};

/**
 * A feature's popup parts.
 * @param {object} props  OSM tags, plus @type/@id and our own fields
 * @param {{catalog?: object}} [opts]
 * @returns {{title: string|null, kind: string|null, rows: [label: string, html: string, from?: string][], tags: [string, string][], osm: {type, id}|null}}
 */
export function summarize(props, { catalog } = {}) {
  const { "@type": type, "@id": id, ...rest } = props;
  const p = Object.fromEntries(Object.entries(rest).filter(([k]) => !k.startsWith("_") && !k.startsWith("@")));
  const title = titleOf(p);
  const kind = kindName(catalog, p);
  const rows = [];
  for (const [label, fn] of ROWS) {
    const v = fn(p, title);
    if (!v) continue;
    const from = typeof DERIVED[label] === "function" ? DERIVED[label](p) : DERIVED[label];
    rows.push(from ? [label, v, from] : [label, v]);
  }
  // Measured from the shape (js/measure.js). A line OSM has in pieces
  // (js/joined.js): the whole's length; the tags are this piece's.
  if (props._partOf) rows.push(["part of", esc(props._partOf), "the runs (or lines) with names this stretch joins up, in OpenStreetMap"]);
  const PIECES = "ways (and the route holding them) with this name that meet, highlighted together; the tags below are this piece's";
  if (props._pieces > 1 && props._wholeLength) rows.push(["length", `${formatLength(props._wholeLength)} · ${props._pieces} pieces in OpenStreetMap`, `measured from the shapes in OpenStreetMap, of the whole: its route, else its pieces together. Pieces: ${PIECES}`]);
  else {
    if (props._pieces > 1) rows.push(["pieces", `${props._pieces} in OpenStreetMap`, PIECES]);
    if (props._length) rows.push(["length", formatLength(props._length), "measured from its shape in OpenStreetMap"]);
  }
  if (props._area) rows.push(["area", formatArea(props._area), "measured from its shape in OpenStreetMap"]);
  if (props._base !== undefined) rows.push(["starts", props._base ? "at the base: a car park, bus stop or station by it" : "mid-mountain: reached on skis or by other lifts", "whether OpenStreetMap has a car park, bus stop or station within 200 m of its bottom station"]);
  const tags = Object.entries(p).filter(([k]) => !k.startsWith("timetable: ")).sort(([a], [b]) => a.localeCompare(b));
  return { title, kind, rows, tags, osm: type && id ? { type, id } : null };
}

/** The popup's HTML. `head`: an optional line above it (e.g. the layer). */
export function summaryHTML(s, { head = "", openTags = false } = {}) {
  const title = s.title || s.kind || "Unnamed feature";
  const kind = s.title && s.kind && s.kind !== s.title ? `<div class="fi-kind">${esc(s.kind)}</div>` : "";
  const rows = s.rows.map(([k, v, from]) => `<tr><th${from ? ` class="derived" title="${esc(from)}"` : ""}>${esc(k)}</th><td>${v}</td></tr>`).join("");
  const osm = s.osm ? link(`https://www.openstreetmap.org/${s.osm.type}/${s.osm.id}`, `${s.osm.type} ${s.osm.id}`) : "";
  const tags = s.tags.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("");
  return `${head ? `<div class="fi-layer">${head}</div>` : ""}<div class="fi-title">${esc(title)}</div>${kind}`
    + (rows ? `<table class="fi-rows">${rows}</table>` : "")
    + `<details class="fi-tags"${openTags ? " open" : ""}><summary>all tags (${s.tags.length}) ${osm}</summary><table>${tags}</table></details>`;
}

// ---- what's under a click ----

// Tags that say nothing about what a feature is.
const DULL = /^(source|note|fixme|FIXME|created_by|attribution|type|area|layer|check_date|survey:date)(:|$)/;
/** Features worth listing under a click: ones that say what they are. */
export const interesting = (tags) => Object.keys(tags).some((k) => !DULL.test(k));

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
function inRing(p, ring) {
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
export function hitTest(features, project, at, { tol = 6, pointTol = 10 } = {}) {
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
    } else if (g.type === "Polygon" || g.type === "MultiPolygon") {
      const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
      for (const rings of polys) {
        const px = rings.map((r) => r.map(P));
        const edge = Math.min(...px.map((r) => lineDist(at, r)));
        const inside = inRing(at, px[0]) && !px.slice(1).some((r) => inRing(at, r));
        if (inside || edge <= tol) {
          const a = ringArea(px[0]);
          if (!rank || a < rank[1]) rank = [2, a];
        }
      }
    }
    if (rank) hits.push({ f, rank });
  }
  return hits.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]).map((h) => h.f);
}
