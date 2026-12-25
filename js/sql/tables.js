// The SQL page's tables (sql.html): names, addresses and crossings, eponymous virtual
// tables for SQLite's own WASM build (@sqlite.org/sqlite-wasm) over the planet name index
// (js/goblin/names.js). The conditions a query puts on their columns say what to read:
//
//   names      name or alias = 'x' / like 'x%': the names keyed so (lower case, no accents).
//              A row a name a thing has: name, its main one, alias, the row's (the main
//              row's: its name). name reads only main rows; alias, all of them (a row
//              for each name that matches). alias_key: the key its alias is
//              from ('old_name'); osm: its thing's id, as pois has it ('w45'), to join
//              to pois or group a thing's names (#564; null from a build before them)
//   addresses  number = 'n', and street = 'x' / like 'x%' if said: "n x…", the planet's
//              (addrall) or, in a box of at most CELL_MAX cells, theirs (addrcell, by
//              z10 cell); in a box, number or street or neither: every address in it
//   crossings  a and b, each = or like 'x%': the pair, either way round (a row a crossing
//              of King and Queen is twice: a King, b Queen; a Queen, b King)
//   pois       a tag (tags ->> 'key' = 'value', or in, or is not null), in a box: the map's data, every
//              feature with the tag (tags: all of them, as JSON; shape: its GeoJSON;
//              members: a relation's, as JSON, #588; parents: the relations it's in, as
//              JSON ["r123", …]; junctions: a road's, rail's or transit way's ends,
//              the points it shares with another and its tagged nodes (a stop sign, a
//              gate: from a build since #768), [{osm: "n123", index}, …], index its
//              shape's point, #646; both from a build since #646)
//   junctions  kind as pois', in a box: a row for each arm of a way of the tag at each of
//              its junctions (junctions.js armsOf): node, its point (lon, lat, geom), the
//              way (way, kind, name, tags), is_end, forward, bearing. Every way
//              whose box meets the box is read, so a junction has all its ways' rows
//              (installTables, below)
//
// and, for any of them, lon and lat ranges (between, <, >=, …) and within(geom, place):
// only the areas that box, or the place's outline's, touches (every area without), and
// within(), only the rows in the outline. A place is a name, as the map's search finds it
// first ('Kitchener': Ontario's), or an OSM id ('r2062153': a boundary's or a place's, or
// any relation that's an area, its own shape, #799), or a circle, around(geom,
// metres), or a GeoJSON polygon (a pois row's shape). Anything else is SQLite's to check, after the read. (geom: a row's point, as
// GeoJSON.)
// osm_id(place) (#705): the id within() would use for a place, by the map's search alone
// (no outline read): pois' osm = osm_id('Kitchener'), its tags, members and parents.
// pois also takes intersects(shape, place) (#719): the rows whose shape meets the place,
// not only those whose point is in it (a bus route through Seattle from Kent); its box's
// tiles and the ring of tiles round them read (js/goblin/index.js query's ring). A place
// as within() takes it (intersects(shape, 'Seattle, WA'), or outline()'s, or a row's
// shape, a line's too). A row with no shape (the basemap's: a plain building, a wood) by
// its point, as within(). (Only with shape first: SQLite hands a table a function's
// condition by its first argument, so intersects(outline(…), shape) is SQLite's, after
// the read, and needs a box of its own.)
// A query without what its table needs is an error that says what to add.
// `like` here matches as the index does (lower case, no accents: 'café%' finds "Cafe
// Pyrus"), so the tables check it themselves; `=` SQLite checks, exactly.
// A table reads a batch at a time, the next only when SQLite asks for more rows: so a
// query that stops early (limit, exists) reads only as far as it needs.
// SQLite asks for rows synchronously; `ask` must answer at once (db.js: it waits on the
// reader worker). Each read is logged to `scans`.
import { norm } from "../shared/filters.js";
import { plainStreet, cellOf, LOCAL_ZOOM, NAME_TAGS, osmOf } from "../goblin/names.js";
import * as geo from "./geometry.js";
import { SHAPE_TYPES, neat, fromBin, intsOf, shapeType, lineLengthOf, meetsOf, hullPointsOf, binCollection } from "./shapebin.js";
import { KEYS as KIND_KEYS } from "../goblin/kinds.js";

const key = (s) => norm(s).trim();
// A row's point, x and y, in whole 1e-7 degrees (#805): as shape_bin's (shapebin.js), so a
// row's point is on its shape, the map's data's grid (~0.6 m), to the same 7 decimals.
export const E7 = 1e7;

// An outline, made quick to test points against: its edges (every ring's, holes and all)
// in horizontal bands, each edge in the bands it spans, so a point is tested against its
// band's few edges, not all of them (Ontario's: 9,813). As many bands as about an edge in
// each, up to BANDS: a golf course's ~50 edges, a few dozen bands, not 512 arrays to make
// (within(n.geom, w.shape) over Ohio's 774, prepared 9,300 times: 1.7 s, mostly that).
const BANDS = 512;
function prepare(g) {
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  const edges = [];
  for (const rings of polys) for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if (ring[i][1] !== ring[j][1]) edges.push(ring[i][0], ring[i][1], ring[j][0], ring[j][1]);
  let s = Infinity, n = -Infinity;
  for (let k = 1; k < edges.length; k += 2) { s = Math.min(s, edges[k]); n = Math.max(n, edges[k]); }
  const nb = Math.max(1, Math.min(BANDS, edges.length >> 2));
  const h = (n - s) / nb || 1;
  const bands = Array.from({ length: nb }, () => []);
  for (let e = 0; e < edges.length; e += 4) {
    const lo = Math.min(edges[e + 1], edges[e + 3]), hi = Math.max(edges[e + 1], edges[e + 3]);
    for (let b = Math.max(0, Math.floor((lo - s) / h)); b <= Math.min(nb - 1, Math.floor((hi - s) / h)); b++) bands[b].push(e);
  }
  return { edges: Float64Array.from(edges), bands: bands.map((b) => Int32Array.from(b)), s, h };
}
// Whether [x, y] is in a prepared outline (even-odd, as GeoJSON's rings and holes).
function inside([x, y], { edges, bands, s, h }) {
  const b = Math.floor((y - s) / h);
  if (b < 0 || b >= bands.length) return false;
  let odd = false;
  for (const e of bands[b]) {
    const xi = edges[e], yi = edges[e + 1], xj = edges[e + 2], yj = edges[e + 3];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
  }
  return odd;
}
function boxOf(g) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c) => (typeof c[0] === "number" ? ((b[0] = Math.min(b[0], c[0])), (b[1] = Math.min(b[1], c[1])), (b[2] = Math.max(b[2], c[0])), (b[3] = Math.max(b[3], c[1]))) : c.forEach(walk));
  walk(g.coordinates);
  return b;
}
// A point's GeoJSON as [lon, lat]. (The tables' own, '{"type":"Point","coordinates":[x,y]}',
// read without JSON.parse: distance(s.geom, h.geom) a million times, 9.7 s -> ….)
const POINT = '{"type":"Point","coordinates":[';
const pointOf = (geom) => {
  if (typeof geom === "string" && geom.startsWith(POINT) && geom.endsWith("]}")) {
    const c = geom.indexOf(",", POINT.length), x = +geom.slice(POINT.length, c), y = +geom.slice(c + 1, -2);
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
  }
  try { const g = JSON.parse(geom); return g?.type === "Point" ? g.coordinates : null; } catch { return null; }
};
const BOX = ["lon", "lat"];
// Metres between two points ([lon, lat]: haversine, on a sphere of the earth's mean radius).
const R = 6371008.8, rad = Math.PI / 180;
function metresBetween([x1, y1], [x2, y2]) {
  const a = Math.sin(((y2 - y1) * rad) / 2) ** 2 + Math.cos(y1 * rad) * Math.cos(y2 * rad) * Math.sin(((x2 - x1) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
// A place given as GeoJSON, as within() takes it: around()'s circle, or a shape (a
// row's: pois' shape), its outline; its box and its test. Else null. (Shapes: kept,
// prepared, for within() asked again row by row, a join's inner rows' shapes over and
// over: the last SHAPES_KEPT characters' worth of them.)
const shapes = new Map();
const SHAPES_KEPT = 8e6; // (characters: Ohio's 774 golf courses, 1.8M)
let shapesKept = 0;
function keepShape(place, o) {
  shapes.set(place, o);
  shapesKept += place.length;
  for (const k of shapes.keys()) { if (shapesKept <= SHAPES_KEPT || shapes.size <= 1) break; shapesKept -= k.length; shapes.delete(k); }
  return o;
}
export function circleOf(place) {
  if (typeof place !== "string" || place[0] !== "{") return null;
  if (shapes.has(place)) return shapes.get(place);
  let c;
  try { c = JSON.parse(place); } catch { return null; }
  if (c?.type === "Polygon" || c?.type === "MultiPolygon") {
    const quick = prepare(c), o = { label: "a shape", box: boxOf(c), has: (pt) => inside(pt, quick), geometry: c };
    return keepShape(place, o);
  }
  // (A collection, collect()'s: its parts' boxes; a point in one of its areas. lines: it
  // has more than areas, so its areas' cover isn't all it meets.)
  if (c?.type === "GeometryCollection") {
    const parts = (c.geometries || []).filter((x) => x?.coordinates);
    if (!parts.length) return { label: "a shape", box: [Infinity, Infinity, -Infinity, -Infinity], has: () => false, empty: true };
    const bs = parts.map(boxOf), polys = parts.filter((x) => x.type === "Polygon" || x.type === "MultiPolygon").map(prepare);
    const o = { label: "a shape", box: [Math.min(...bs.map((x) => x[0])), Math.min(...bs.map((x) => x[1])), Math.max(...bs.map((x) => x[2])), Math.max(...bs.map((x) => x[3]))], has: (pt) => polys.some((q) => inside(pt, q)), geometry: c, ...(polys.length < parts.length ? { lines: true } : {}) };
    return keepShape(place, o);
  }
  // (A point or a line has no inside: nothing is within it, a boundary's way, say.)
  if (["Point", "MultiPoint", "LineString", "MultiLineString"].includes(c?.type)) return { label: "a shape", box: boxOf(c), has: () => false, empty: true };
  if (c?.type !== "Around") return null;
  const [x, y] = c.coordinates, m = c.metres, dy = m / (R * rad), dx = dy / Math.max(0.01, Math.cos(y * rad));
  return { label: `${m} m of a point`, box: [x - dx, y - dy, x + dx, y + dy], has: (pt) => metresBetween(pt, [x, y]) <= m };
}
// A place's outline (circleOf's, or a name's) as GeoJSON, for outline() (#624): its shape;
// a circle's, a polygon of 64 sides; a point's or a line's, null.
export function outlineShape(o, place) {
  if (o.geometry) return JSON.stringify(neat(o.geometry));
  if (o.empty) return null;
  const c = JSON.parse(place), [x, y] = c.coordinates, dy = c.metres / (R * rad), dx = dy / Math.max(0.01, Math.cos(y * rad));
  const ring = Array.from({ length: 65 }, (_, i) => { const t = ((i % 64) / 64) * 2 * Math.PI; return [x + dx * Math.cos(t), y + dy * Math.sin(t)].map((v) => Math.round(v * 1e6) / 1e6); });
  return JSON.stringify({ type: "Polygon", coordinates: [ring] });
}
// What intersects() tests a shape against, given a place (#719): a place's outline
// (circleOf's, or a name's), or a point's or a line's own shape; kept on it.
function placeShape(o, place) {
  if (!o.shape) o.shape = o.geometry || geo.parse(o.empty ? place : outlineShape(o, place));
  return o.shape;
}
// Whether a shape (GeoJSON) meets a place (outlineOf's): its box first, then any of its
// points in the outline (the quick test within() has), then edges that cross, or the
// place inside it (geometry.js intersects).
export function meetsPlace(g, o, place) {
  if (!g.coordinates) { const x = placeShape(o, place); return !!x && geo.intersects(g, x); } // (a GeometryCollection, collect()'s)
  const b = boxOf(g);
  if (b[0] > o.box[2] || b[2] < o.box[0] || b[1] > o.box[3] || b[3] < o.box[1]) return false;
  let hit = false;
  const walk = (c) => { if (hit) return; if (typeof c[0] === "number") { if (o.has(c)) hit = true; } else c.forEach(walk); };
  walk(g.coordinates);
  if (hit) return true;
  const x = placeShape(o, place);
  // (Prepared once a place: its edges in a grid, so a shape near it but outside, which no
  // point says, is tested against the few edges near it, not all: Waterloo's ~3,000.)
  if (x && !o.prepared) o.prepared = geo.prepared(x);
  return !!x && geo.intersectsPrepared(g, o.prepared);
}

// The z10 cells ("10/x/y", ~25 km in Ontario) a box covers, every one.
function cellsIn([w, s, e, n]) {
  const [x0, y0] = cellOf([w, n], LOCAL_ZOOM).split("/").map(Number), [x1, y1] = cellOf([e, s], LOCAL_ZOOM).split("/").map(Number);
  const out = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${LOCAL_ZOOM}/${x}/${y}`);
  return out;
}
// A box of more cells reads a number's addresses by area (addr) instead; one with no
// number, by cell all the same, if at most CELL_ALL (Ontario's box is ~3,500).
const CELL_MAX = 64, CELL_ALL = 4096;

export const TABLES = {
  names: {
    cols: { name: "TEXT", alias: "TEXT", alias_key: "TEXT", osm: "TEXT", kind: "TEXT", addr: "TEXT", town: "TEXT", region: "TEXT", country: "TEXT", popularity: "INTEGER", size_m2: "REAL", lon: "REAL", lat: "REAL", geom: "TEXT" },
    pushed: ["name", "alias"],
    // (Not its kind: a query would read it just for this, a quarter of a big one's time, #567. Two
    // places of a name at one point are one, but only to an or.)
    id: ["name", "x", "y"],
    needs: "a name: name = 'Tim Hortons', or name like 'tim hort%' (or the same on alias)",
    // alias's keys (every row) or else name's (its main rows: the index's also empty);
    // rows whose names start so (each like: SQLite leaves them to us). (A plan: the table
    // and key to read, the fields its test needs, and its test of a batch's row i, if any.)
    // A row once: a '%word%' like reads a name under each of its words that match
    // ('%library%': Library Hotel Library Bar, twice). (alias: a row for each of a thing's
    // names that match, Tim Hortons Express and its brand Tim Hortons both; alias_key says
    // which. #564.) A row is its thing (its id; a build before ids: its name, kind and
    // point) and its alias.
    plan(c) {
      const col = c.alias ? "alias" : c.name ? "name" : null;
      if (!col) return null;
      const { prefix } = startOf(c[col], key, true);
      const likes = ["name", "alias"].filter((k) => c[k]).map((k) => [k, startOf(c[k], key, true)]).filter(([, s]) => s.check);
      const seen = likes.some(([, s]) => s.words) ? new Set() : null;
      const test = (b, i) => {
        if (col === "name" && b.cols.also[i] !== "") return false;
        if (!likes.every(([k, s]) => starts(key(k === "alias" ? aliasOf(b, i) : b.cols.name[i]), s))) return false;
        if (!seen) return true;
        const id = `${b.cols.osm?.[i] || `${b.cols.name[i]}\t${b.cols.kind[i]}\t${b.cols.x[i]}\t${b.cols.y[i]}`}\t${b.cols.also[i]}`;
        return !seen.has(id) && !!seen.add(id);
      };
      return { table: "names", prefix, need: ["name", "also", ...(seen ? ["kind", "x", "y", "osm"] : [])], test };
    },
  },
  addresses: {
    // (A row a thing with an address, #906. osm: the thing, OSM's id, "w2034991"; kind: what
    // it is, "building=house", as a name's, else an entrance's. An index built before #777
    // has no osm, before #906 no kind, reader.js says; its rows, alike within ~300 m, one row,
    // the first of their ids its osm.)
    cols: { number: "TEXT", street: "TEXT", city: "TEXT", osm: "TEXT", kind: "TEXT", town: "TEXT", region: "TEXT", country: "TEXT", lon: "REAL", lat: "REAL", geom: "TEXT" },
    pushed: ["number", "street"],
    id: ["number", "street", "x", "y"],
    needs: "a house number (number = '35'), or a box: within(geom, 'Kitchener') or lon and lat ranges",
    plan(c, bbox, ask, used = []) {
      const eq = c.number?.find((x) => x.op === "eq");
      // (Its key as the names build writes it, houseNumbers': lower case, no spaces; not a
      // name's norm, which makes 54-56 "54 56", #1019.)
      const n = eq ? String(eq.v).toLowerCase().replace(/\s+/g, "") || null : null;
      const st = c.street ? startOf(c.street, plainStreet) : null;
      const test = st?.check ? (b, i) => plainStreet(b.cols.street[i]).startsWith(st.prefix) : null;
      const need = st?.check ? ["street"] : [];
      const rest = n == null ? "" : `${n} ${st ? st.prefix : ""}`;
      const cells = bbox ? cellsIn(bbox) : null;
      // (A street and no number: the street table's rows, a street's in a cell, not every
      // address in the cells, #574. It has no city nor kind: with either, addrcell's.)
      if (cells && n == null && st?.prefix && !used.includes("city") && !used.includes("kind") && cells.length <= CELL_ALL) return { table: "addrst", prefix: st.prefix, cells, need, test };
      if (cells && (cells.length <= CELL_MAX || (n == null && cells.length <= CELL_ALL))) return { table: "addrcell", prefix: n == null ? "" : rest, cells, need, test };
      if (n == null) return cells ? { error: `addresses: that box is ${cells.length} cells; without a house number, at most ${CELL_ALL}` }
        // (A street alone: the planet's every one of that name, so a box, said so.)
        : st?.prefix ? { error: "addresses: a street needs a box too (or a house number): street = 'Northlake Drive' and within(geom, 'Waterloo, Ontario')" } : null;
      // (A bigger box's: the planet's, then the box's, as with none; a house number alone
      // in it would be every one of the planet's: a street's first letters, or a smaller box.
      // Before, each area's addr table: no more, its rows addrall's and addrcell's.)
      if (bbox && !st?.prefix) return { error: `addresses: that box is ${cells.length} cells; a house number alone needs at most ${CELL_MAX}, or a street too: number = '10' and street like 'Downing%'` };
      return { table: "addrall", prefix: rest, need, test };
    },
  },
  crossings: {
    cols: { a: "TEXT", b: "TEXT", town: "TEXT", region: "TEXT", country: "TEXT", lon: "REAL", lat: "REAL", geom: "TEXT" },
    pushed: ["a", "b"],
    id: ["a", "b", "x", "y"],
    needs: "a street: a like 'king%' (and b like 'weber%', if you know it)",
    // An index built both ways round (#575: index.json's cross both, the reader says): a
    // pair under each of its names, so one street is enough; with both, read under the one
    // with less to read (the reader says which). (Its rows: j = 2i, a crossing as read, and
    // 2i + 1, the other way round: as read under a's, the other way round under b's.)
    // Before: a pair one row, under the first word of one of its names (js/map/core/namesearch.js
    // crossings): so both are needed to know which, and the row comes both ways round.
    plan(c, bbox, ask) {
      if (!c.a && !c.b) return null;
      const A = c.a && startOf(c.a, key), B = c.b && startOf(c.b, key);
      const { both, pick } = ask({ crossUnder: [A, B].filter(Boolean).map((s) => s.prefix), bbox });
      if (both) {
        const fits = (a, b) => (!A || key(a).startsWith(A.prefix)) && (!B || key(b).startsWith(B.prefix));
        const underB = !A || pick === 1;
        const test = underB ? (b, j) => !!(j & 1) && fits(b.cols.b[j >> 1], b.cols.a[j >> 1]) : (b, j) => !(j & 1) && fits(b.cols.a[j >> 1], b.cols.b[j >> 1]);
        return { table: "cross", prefix: underB ? B.prefix : A.prefix, need: ["a", "b"], width: 2, test };
      }
      if (!A || !B) return { error: "crossings: this name index (built before #575) needs both streets: a like 'king%' and b like 'weber%'" };
      const [p1, q1] = [A.prefix.split(" ")[0], B.prefix.split(" ")[0]];
      const under = [...q1].length < 2 ? p1 : p1.startsWith(q1) ? q1 : q1.startsWith(p1) ? p1 : p1 < q1 ? p1 : q1;
      // (Its rows: j = 2i, a crossing as read, and 2i + 1, the other way round.)
      const fits = (a, b) => key(a).startsWith(A.prefix) && key(b).startsWith(B.prefix);
      return { table: "cross", prefix: under, need: ["a", "b"], width: 2, test: (b, j) => (j & 1 ? fits(b.cols.b[j >> 1], b.cols.a[j >> 1]) : fits(b.cols.a[j >> 1], b.cols.b[j >> 1])) };
    },
  },
  // The map's data: a tag's features in a box (tags ->> 'amenity' = 'cafe', or every
  // amenity: tags ->> 'amenity' is not null), read whole (one batch). (c.kind, below: the
  // tag it reads, 'amenity=cafe' or like 'amenity=%', #868: the column's gone.)
  pois: {
    cols: { name: "TEXT", osm: "TEXT", tags: "TEXT", popularity: "INTEGER", size_m2: "REAL", lon: "REAL", lat: "REAL", geom: "TEXT", shape: "TEXT", members: "TEXT", parents: "TEXT", junctions: "TEXT" },
    // (shape, as whole numbers: for the shape functions, shapebin.js. Not in select *.)
    // (_tag, #868: no column of OSM's; = or in a tag, 'key=value' (not like), as SQLite
    // hands a table each of an in's values, for the SQL page's rewrites, tageq.js. Its value:
    // the tag the row was read by, as SQLite may test it again (each side of an or of places,
    // #1028: NULL had dropped every row); read by none, an error, not a wrong answer.)
    hidden: { shape_bin: "BLOB HIDDEN", _tag: "TEXT HIDDEN" },
    // (osm: = only, a relation, way or node by its id, anywhere: plan.)
    pushed: ["_tag", "osm"],
    // (= on name: tested after the read, not read by, #650.)
    tested: ["name"],
    // (A feature a row: osm alone, so SQLite's split of an or (MULTI-INDEX OR) has each once,
    // as it tells rows apart by rowid. Not its kind, the tag a read found it by.)
    id: ["osm"],
    needs: "a tag and a box: tags ->> 'amenity' = 'cafe' (or has_tag(tags, 'amenity=cafe'), or has_tag(tags, 'amenity') for any value) and within(geom, 'Kitchener') or lon and lat ranges; or, without a tag, any box, if every feature in it fits the read budget: within(geom, :viewport); or an id, anywhere: osm = 'r9940' (a relation's), 'w45' (a way's) or 'n12' (a node's); or a tag alone, anywhere. (intersects(shape, 'Seattle, WA') boxes it as within() does)",
    plan(c, bbox) {
      // (_tag's tags, as the kind the build files each under. Without a box, or of a key that's
      // no kind's (brand, #1028), or a part of a list (vending~cheese), its =, as has_tag's:
      // the tag index's, as the test alone is read, #1021.)
      const asHas = (v) => { const [k, x] = tagOf(v); return !KIND_KEYS.includes(k) || x.startsWith("~"); };
      if (c._tag?.every((x) => x.op === "eq" && (!bbox || (x.v != null && asHas(x.v))))) { const { _tag, ...rest } = c; c = { ...rest, tags: [...(rest.tags || []), ..._tag.map(({ v }) => ({ op: "has_tag", v }))] }; }
      else if (c._tag) { const { _tag, ...rest } = c; c = { ...rest, kind: _tag }; }
      // (_tag in (…), its values at once, #880: each value's rules, one read of them all, a
      // feature that has any. Only biggest first takes them so, xBestIndex.)
      const list = c.kind?.find((x) => x.op === "in");
      if (list) {
        const each = list.v.filter((v) => v != null).map((v) => this.plan({ ...c, kind: [{ op: "eq", v }] }, bbox));
        if (!each.length) return { table: "pois", none: true, rules: [{}], need: [], test: null };
        const bad = each.find((p) => !p || p.error);
        if (bad !== undefined) return bad;
        const kept = each.filter((p) => !p.none);
        return { table: "pois", none: !kept.length, rules: kept.flatMap((p) => p.rules), need: [], test: null };
      }
      // A relation by its id, anywhere (#685): no box needed. (With a box: the box's, as
      // any other; a kind or has_tag: as they'd say, of it.)
      const rel = !bbox && c.osm?.find((x) => x.op === "eq" && /^r\d+$/.test(String(x.v)));
      if (rel) {
        const p = this.plan(c, [0, 0, 0, 0]);
        return p && !p.error ? { ...p, relation: +String(rel.v).slice(1) } : p;
      }
      // A way or node the same (#798: ways.bin, nodes.bin), where the build has them.
      const one = !bbox && c.osm?.find((x) => x.op === "eq" && /^[wn]\d+$/.test(String(x.v)));
      if (one) {
        const p = this.plan(c, [0, 0, 0, 0]);
        return p && !p.error ? { ...p, byId: { type: String(one.v)[0] === "w" ? "way" : "node", id: +String(one.v).slice(1) } } : p;
      }
      // A tag of a kind's key, in a box too big to read every kind in (#755): as that kind,
      // the same records (a record has a kind for each kind key it has), but only the box's
      // blocks, and the tiles' themes too. (Its first has_tag() of a kind key with a value,
      // else the first's key: like 'key=%'.)
      if (!c.kind && c.tags?.length && bbox && !smallBox(bbox)) {
        const ofKind = c.tags.map(({ v }) => tagOf(v)).filter(([k]) => KIND_KEYS.includes(k));
        const [k, v] = ofKind.find(([, x]) => exactValue(x)) || ofKind[0] || [];
        if (k) return this.plan({ ...c, kind: [!exactValue(v) ? { op: "like", v: `${k}=%` } : { op: "eq", v: `${k}=${v}` }] }, bbox);
      }
      // A tag without a kind, anywhere or in a box too big to read every kind in (#730): the
      // tag index's blocks, of the first has_tag() with a value (else the first's key).
      if (!c.kind && c.tags?.length && !(bbox && smallBox(bbox))) {
        const rule = {};
        let none = false;
        for (const { v: h } of c.tags) if (addTag(rule, ...tagOf(h))) none = true;
        // (One value's blocks first, else a part's, else the key's.)
        const [k, v] = Object.entries(rule).find(([, x]) => exactValue(x)) || Object.entries(rule).find(([, x]) => x !== "*") || Object.entries(rule)[0];
        return { table: "pois", none, rules: [rule], any: true, tagged: [k, v], need: [], test: null };
      }
      if (!bbox) return null;
      // Without a tag: every kind, in the box (what's here), a row for each kind a
      // feature has (js/goblin/kinds.js kindsOf, as the kinds copy has them; none, kind
      // null). has_tag() still in its rule. A box over 1 km across: its read estimated
      // first, and refused if over the budget (#766: costly, reader.js pois).
      if (!c.kind) {
        const rule = {};
        for (const { v: h } of c.tags || []) addTag(rule, ...tagOf(h));
        return { table: "pois", none: false, rules: [rule], any: true, need: [], test: null, ...(smallBox(bbox) ? {} : { costly: true }) };
      }
      const eq = c.kind.find((x) => x.op === "eq");
      const v = String(eq ? eq.v : c.kind.find((x) => x.op === "like").v);
      // (In like, _ is read as itself, not any one character: public_transport=%, check_date=2026-12%.
      // SQLite's like runs on the rows after, so a _ meant as a wildcard only finds fewer.)
      const m = eq ? /^([^=]+)=(.+)$/.exec(v) : /^([^=%]+)=([^%]*)%$/.exec(v);
      if (!m) return { error: eq ? `pois: tag '${v}': want 'key=value'` : `pois: tag '${v}': want a key, then = and the start of a value, then % ('amenity=%', 'amenity=ca%')` };
      const [, k, val] = m, low = val.toLowerCase();
      // has_tag(tags, 'admin_level=6') (or 'name': there, any value): in the rule, so the map's
      // data makes only what has it (a boundary's outline is the dear part).
      const rule = { [k]: eq ? val : "*" };
      let none = false;
      for (const { v: h } of c.tags || []) if (addTag(rule, ...tagOf(h))) none = true;
      // (Another key's has_tag(): the tag index's blocks with it, the reader's if they're
      // the cheaper (#789: network=TCL of France's bus routes, 3 MB, not all of them, 71
      // MB). The by-kind copy has every record of a kind, so they're all there.)
      const others = Object.entries(rule).filter(([hk]) => hk !== k);
      const alt = others.find(([, hv]) => hv !== "*") || others[0];
      // (Like: the value's start, any case, as SQLite's like.)
      return { table: "pois", none, rules: [rule], need: eq || !low ? [] : ["kind"], test: eq || !low ? null : (b, i) => b.cols.kind[i].slice(k.length + 1).toLowerCase().startsWith(low), ...(alt ? { alt: [...alt, k, eq ? val : "*"] } : {}) };
    },
  },
};

// A box at most ANY_M metres across each way: small enough to read every kind in.
const ANY_M = 1000;
function smallBox([w, s, e, n]) {
  const k = 111195;
  return (n - s) * k <= ANY_M && (e - w) * k * Math.cos((((s + n) / 2) * Math.PI) / 180) <= ANY_M;
}
// has_tag's tag, 'key=value', 'key~part' (#874: a part of its ;-list, vending~cheese for
// vending=milk;cheese) or 'key' (any value): [key, value, "~part" or "*"]. (Whichever of = and
// ~ comes first.)
function tagOf(t) {
  const s = String(t ?? ""), m = /[=~]/.exec(s);
  return !m ? [s, "*"] : [s.slice(0, m.index), m[0] === "~" ? s.slice(m.index) : s.slice(m.index + 1)];
}
// A value that's one value (not any, nor a part).
const exactValue = (v) => v !== "*" && !String(v).startsWith("~");
// A list's parts, as js/shared/rules.js's ~ has them (and the tag index's, tagindex.rs parts).
const partsOf = (v) => String(v).split(";").map((s) => s.trim());
// A has_tag()'s tag into a rule (one value a key): whether the two can't both hold (none).
// (Two parts of one key, vending~milk and vending~cheese: one rule can't say both.)
function addTag(rule, hk, hv) {
  const was = rule[hk];
  if (was === undefined || was === "*") { rule[hk] = hv; return false; }
  if (hv === "*" || hv === was) return false;
  if (exactValue(was) && exactValue(hv)) return true;
  if (exactValue(was)) return !partsOf(was).includes(hv.slice(1));
  if (exactValue(hv)) { rule[hk] = hv; return !partsOf(hv).includes(was.slice(1)); }
  throw new Error(`has_tag(tags, '${hk}${hv}') and has_tag(tags, '${hk}${was}'): two parts of one key, not yet (one, and the other as tags ->> '${hk}' like '%${hv.slice(1)}%')`);
}
// has_tag(tags, 'key=value') row by row (where pois doesn't take it): tags as JSON.
function hasTag(tags, t) {
  if (tags == null || t == null) return null;
  let o;
  try { o = JSON.parse(tags); } catch { return 0; }
  const [k, v] = tagOf(t);
  return +(o?.[k] !== undefined && (v === "*" || (exactValue(v) ? String(o[k]) === v : partsOf(o[k]).includes(v.slice(1)))));
}
// osm_summary(tags) (#868): what a feature is, in a word, 'key=value': its first tag of a
// kind key (js/goblin/kinds.js KEYS, OSM's what-it-is keys first), else a route master's
// route_master (a bus line), as names' and addresses' kind (#906). NULL if none (or no tags).
// (route_master not among KEYS: the build's kinds copy doesn't have it.)
const SUMMARY_KEYS = [...KIND_KEYS, "route_master"];
export function osmSummary(tags) {
  if (tags == null) return null;
  let o;
  try { o = JSON.parse(tags); } catch { return null; }
  if (!o || typeof o !== "object") return null;
  for (const k of SUMMARY_KEYS) if (o[k] != null) return `${k}=${o[k]}`;
  return null;
}
// tag_is(tags, 'key=value'): tags ->> 'key' = 'value', as SQLite has it (tageq.js, which
// writes it): NULL where tags or the key's value is; a value not a string, not equal.
// tag_is(tags, 'key'), no =: tags ->> 'key' is not null, 1 or 0 (#867).
function tagIs(tags, t) {
  if (t == null) return null;
  const [k, v] = tagOf(t);
  // (Its key nowhere in the text, and no escapes that could spell it: not there, with no
  // JSON read. Most rows, for most keys.)
  if (typeof tags === "string" && !tags.includes(JSON.stringify(String(k)).slice(1, -1)) && !tags.includes("\\")) return String(t).includes("=") ? null : 0;
  const o = tags == null ? null : JSON.parse(tags);
  const x = o && typeof o === "object" && !Array.isArray(o) && Object.hasOwn(o, k) ? o[k] : null;
  if (!String(t).includes("=")) return +(x != null);
  if (tags == null) return null;
  return x == null ? null : typeof x === "string" ? +(x === v) : typeof x === "object" ? +(JSON.stringify(x) === v) : 0;
}

// The start of the key a column's conditions say: from = (SQLite checks it) or from
// like 'x%' (a like we check). One that names no start ('%x', 'x_y'): an error.
// (words: names', whose index keys each name under each of its words too: like
// '%public library%', a name with a word that starts so. Not SQLite's like, which would
// match within a word too: "Xpublic Library".)
function startOf(conds, keyOf, words = false) {
  const eq = conds.find((x) => x.op === "eq");
  if (eq) return { prefix: keyOf(eq.v), check: false };
  const like = String(conds.find((x) => x.op === "like").v);
  const w = words ? /^%([^%_]+)%$/.exec(like) : null;
  if (w && keyOf(w[1])) return { prefix: keyOf(w[1]), check: true, words: true };
  const m = /^([^%_]*)%?$/.exec(like);
  if (!m) throw new Error(`like '${like}': only the start of a name, then %, can be looked up ('king%')${words ? ", or a word in it, between %s ('%public library%')" : ""}`);
  return { prefix: keyOf(m[1]), check: true };
}
// Whether a name's key matches a startOf: from its start, or (words) from a word's.
const starts = (k, s) => k.startsWith(s.prefix) || (s.words && k.includes(` ${s.prefix}`));
// A names row's alias: the index's also, or on its main row (also empty), its name.
const aliasOf = (b, i) => b.cols.also[i] || b.cols.name[i];
// The index's field a column is read from (lon, lat and geom: from x and y). town, region
// and country: the reader's, from the row's town id (reader.js townsOf; #561). popularity:
// flags' QRank (flags >> 2; its lower bits, Wikidata's and pins', not ours to show; pois'
// flags: the reader's, from the name index's qrank.bin, reader.js poiRows);
// size_m2: area's (log2 of its m², in the steps the index says, areaSteps; 0 a point).
const FIELD = { lon: "x", lat: "y", geom: "x", popularity: "flags", size_m2: "area", region: "town", country: "town", alias_key: "tag" };
const TOWN_PART = { town: 0, region: 1, country: 2 };
// pois' columns a row with its shape for later (reader.js LATER) has only once it's read:
// the reader's field for each.
const LATER_COLS = { shape: "shape", shape_bin: "shape_bin", size_m2: "area", junctions: "junctions" };
// (The most rows one ask for them is for.)
const LATER_RUN = 4096;
// A text column's value i as a whole number, from its bytes (no string made): null if none.
const intAt = (t, i) => {
  if (!t) return null;
  let v = 0, any = false;
  for (let k = t.starts[i], end = t.starts[i + 1] - 1; k < end; k++) { const d = t.bytes[k] - 48; if (d < 0 || d > 9) return null; v = v * 10 + d; any = true; }
  return any ? v : null;
};
// A row's alias_key or osm, from the batch's text: names' alias_key, its place in
// NAME_TAGS; names' osm, its id in base 36 (js/goblin/names.js osmOf); pois' osm, as OSM
// has it ("r2062153"), as it is. (Empty: null.)
export { tagIs };
// Addresses' osm: its id ("w1a2b"; an index built before #906, the first of its ids, "w1a2b;n3c4").
export const textOf = (table, k, v) => (!v ? null : k === "alias_key" ? NAME_TAGS[+v] : table === "addresses" ? osmOf(v.split(";")[0]) : table === "names" ? osmOf(v) : v);
const fieldsOf = (col) => (col === "_tag" ? [] : col === "lon" ? ["x"] : col === "lat" ? ["y"] : col === "geom" ? ["x", "y"] : col === "alias" ? ["also", "name"] : [FIELD[col] || col]);

// A row's rowid: a hash of what it is (its table's id fields; crossings', which way round
// too), not where it is in its batch: SQLite takes an or's terms one read at a time, and
// drops a row whose rowid it has seen (two rows 0 of two reads: one, wrongly). (cyrb53.)
function rowIdOf(s) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const ch = s.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// junctions' columns, and the one that decides what's read with the box (installTables).
export const JUNCTIONS = {
  cols: { node: "TEXT", lon: "REAL", lat: "REAL", geom: "TEXT", way: "TEXT", name: "TEXT", tags: "TEXT", is_end: "INTEGER", forward: "INTEGER", bearing: "REAL" },
  // (_tag: as pois', #868.)
  hidden: { _tag: "TEXT HIDDEN" },
  pushed: ["_tag"],
};

// Crossings' columns, the other way round.
const SWAP = { a: "b", b: "a" };

export function installTables(sqlite3, db, ask, scans) {
  const { capi, vtab, wasm } = sqlite3;
  // SQLite's own functions, unwrapped (no conversion of their arguments): for xColumn,
  // called a row at a time.
  const X = wasm.exports;
  // Places' outlines, read once a page: by what within() was given.
  const outlines = new Map();
  // (Or a circle, around()'s: no read, not kept.)
  const outlineOf = (place) => {
    const c = circleOf(place);
    if (c) return c;
    const k = String(place).trim().toLowerCase();
    if (!outlines.has(k)) { const { outline } = ask({ place: String(place) }); const quick = prepare(outline.geometry); outlines.set(k, { ...outline, box: boxOf(outline.geometry), has: (pt) => inside(pt, quick) }); }
    return outlines.get(k);
  };
  // within(geom, place) where the tables don't take it (in a select, or with a place
  // from a row not read yet): the same test, row by row.
  const within = (geom, place) => { const pt = pointOf(geom); if (!pt || place == null) return 0; const o = outlineOf(place); return +o.has(pt); };
  db.createFunction("within", (ctx, geom, place) => within(geom, place), { arity: 2, deterministic: true });
  // outline(place): the outline within() tests a place by, as GeoJSON, to draw it (#624):
  // a name's, a shape's own (a point or a line: null, nothing is within it), around()'s
  // circle as a polygon of 64 sides.
  const outlineJson = (place) => {
    if (place == null) return null;
    let o;
    try { o = outlineOf(place); } catch (e) { throw new Error(String(e?.message || e).replace(/^within:/, "outline:")); }
    return outlineShape(o, place);
  };
  db.createFunction("outline", (ctx, place) => outlineJson(place), { arity: 1, deterministic: true });
  // osm_id(place) (#705): the OSM id within() would use for a place ('Kitchener':
  // 'r2062153'), by the search alone, not its outline (unless within() read it already).
  // An id is its own; a shape, a circle or a name that finds nothing: null. Once a page.
  const ids = new Map();
  const osmId = (place) => {
    if (place == null || circleOf(place)) return null;
    const k = String(place).trim().toLowerCase();
    if (/^[nwr]\d+$/.test(k)) return k;
    if (!ids.has(k)) ids.set(k, outlines.get(k)?.osm ?? ask({ placeId: String(place) }).osm ?? null);
    return ids.get(k);
  };
  db.createFunction("osm_id", (ctx, place) => osmId(place), { arity: 1, deterministic: true });
  // around(geom, metres): a circle, for within() (within(a.geom, around(n.geom, 200)): a
  // table reads only its box). distance(a, b): metres between two points (or shapes, at their
  // nearest: #721); dwithin(a, b, m): whether they're at most m apart (SQLite checks it, row by row: around() reads less).
  db.createFunction("around", (ctx, geom, m) => { const pt = pointOf(geom); return pt && m != null ? JSON.stringify({ type: "Around", coordinates: pt, metres: +m }) : null; }, { arity: 2, deterministic: true });
  // distance(a, b) and dwithin(a, b, m) read their points from SQLite's memory, not as
  // strings made from it (a million calls: 4.4 s -> …): the tables' own GeoJSON by hand.
  const PT = new TextEncoder().encode(POINT);
  const num = (h, i, end) => {
    let neg = false, v = 0, scale = 0;
    if (h[i] === 45) { neg = true; i++; }
    const from = i;
    for (; i < end; i++) {
      const c = h[i];
      if (c >= 48 && c <= 57) { v = v * 10 + (c - 48); if (scale) scale *= 10; }
      else if (c === 46 && !scale) scale = 1;
      else return null;
    }
    if (i === from) return null;
    return (neg ? -v : v) / (scale || 1);
  };
  const pointAt = (pVal) => {
    const t = X.sqlite3_value_type(pVal);
    if (t !== capi.SQLITE_TEXT) return t === capi.SQLITE_NULL ? null : pointOf(capi.sqlite3_value_to_js(pVal));
    const p = X.sqlite3_value_text(pVal), n = X.sqlite3_value_bytes(pVal), h = wasm.heap8u();
    let ok = n > PT.length + 4 && h[p + n - 1] === 125 && h[p + n - 2] === 93;
    for (let k = 0; ok && k < PT.length; k++) ok = h[p + k] === PT[k];
    if (ok) {
      let c = p + PT.length;
      while (c < p + n && h[c] !== 44) c++;
      const x = num(h, p + PT.length, c), y = num(h, c + 1, p + n - 2);
      if (x != null && y != null) return [x, y];
    }
    return pointOf(wasm.cstrToJs(p));
  };
  const PTR = wasm.ptr?.size ?? wasm.ptrSizeof ?? 4;
  const argAt = (argv, k) => wasm.peekPtr(argv + k * PTR);
  // An in's values at once (xBestIndex's sqlite3_vtab_in, its op "in"): its list, else null.
  // _tag's value, for xColumn: the tag its cursor's rows were read by.
  const tagResult = (pCtx, tag) => {
    if (tag == null) capi.sqlite3_result_error(pCtx, "this query can't be read by its tag: write it another way (a union all, say)", -1);
    else capi.sqlite3_result_js(pCtx, tag);
  };
  // (Of an in's values taken at once, the first: any of them passes the in.)
  const tagRead = (cons, vals) => { const v = vals[cons.findIndex(([col]) => col === "_tag")]; return Array.isArray(v) ? v.find((x) => x != null) : v; };
  const inValues = (cons, argv) => {
    const at = cons.findIndex(([, op]) => op === "in");
    if (at < 0) return null;
    const list = [], pp = wasm.pstack.pointer;
    try {
      const out = wasm.pstack.allocPtr(), pv = argAt(argv, at);
      for (let rc = capi.sqlite3_vtab_in_first(pv, out); rc === 0 && wasm.peekPtr(out); rc = capi.sqlite3_vtab_in_next(pv, out)) list.push(capi.sqlite3_value_to_js(wasm.peekPtr(out)));
    } finally { wasm.pstack.restore(pp); }
    return list;
  };
  const raw = (name, arity, fn) => {
    const ptr = wasm.installFunction("v(pip)", (pCtx, argc, argv) => {
      try { const v = fn(argv); if (v == null) X.sqlite3_result_null(pCtx); else X.sqlite3_result_double(pCtx, v); }
      catch (e) { capi.sqlite3_result_error(pCtx, String(e?.message || e), -1); }
    });
    const rc = capi.sqlite3_create_function_v2(db.pointer, name, arity, capi.SQLITE_UTF8 | capi.SQLITE_DETERMINISTIC, 0, ptr, 0, 0, 0);
    if (rc) throw new Error(`${name}: sqlite3_create_function_v2: ${rc}`);
  };
  // (Either a line or an area, #721: to its nearest edge, geometry.js's.)
  const shapeAt = (v) => geo.parse(capi.sqlite3_value_to_js(v));
  raw("distance", 2, (argv) => {
    const p = pointAt(argAt(argv, 0)), q = pointAt(argAt(argv, 1));
    if (p && q) return metresBetween(p, q);
    const a = shapeAt(argAt(argv, 0)), b = shapeAt(argAt(argv, 1));
    return a && b ? geo.distance(a, b) : null;
  });
  // Geometry (js/sql/geometry.js): line_length(shape) m (not length: SQLite's, #591), area(shape) m², centroid(shape) a
  // point, intersects(a, b), hull(shape) its convex hull (#825), and the aggregate
  // collect(shape), a group's shapes as one.
  // (Each also takes pois' shape_bin, shapebin.js: a query's are asked of that where they can
  // be, shapesql.js, #814. shape_type: json_extract(shape, '$.type')'s, from it.)
  const binAt = (v, use) => {
    if (X.sqlite3_value_type(v) !== capi.SQLITE_BLOB) return null;
    const p = X.sqlite3_value_blob(v), n = X.sqlite3_value_bytes(v);
    // (Not on a multiple of 4, out of a temporary table, say: a copy.)
    if (p % 4) { const a = intsOf(wasm.heap8u().slice(p, p + n)); return use(a, 0, a.length); }
    return use(wasm.heap32(), p / 4, (p + n) >> 2);
  };
  raw("line_length", 1, (argv) => {
    const v = argAt(argv, 0), m = binAt(v, lineLengthOf);
    if (m != null) return m;
    const x = shapeAt(v);
    return x ? geo.length(x) : null;
  });
  const typeText = SHAPE_TYPES.map((s) => s && [wasm.allocCString(s), s.length]);
  const typePtr = wasm.installFunction("v(pip)", (pCtx, argc, argv) => {
    const t = typeText[binAt(argAt(argv, 0), shapeType) || 0];
    if (t) X.sqlite3_result_text(pCtx, t[0], t[1], 0); else X.sqlite3_result_null(pCtx);
  });
  const trc = capi.sqlite3_create_function_v2(db.pointer, "shape_type", 1, capi.SQLITE_UTF8 | capi.SQLITE_DETERMINISTIC, 0, typePtr, 0, 0, 0);
  if (trc) throw new Error(`shape_type: sqlite3_create_function_v2: ${trc}`);
  db.createFunction("road_length", (ctx, g) => { const x = geo.parse(g); return x ? geo.roadLength(x) : null; }, { arity: 1, deterministic: true });
  db.createFunction("area", (ctx, g) => { const x = geo.parse(g); return x ? geo.area(x) : null; }, { arity: 1, deterministic: true });
  db.createFunction("centroid", (ctx, g) => { const c = geo.centroid(geo.parse(g)); return c ? JSON.stringify(c) : null; }, { arity: 1, deterministic: true });
  // (A shape_bin, a row's or collect's, #833: its points read from it, no GeoJSON made.)
  // (Its points strictly inside the octagon of its extremes first dropped: they can't be on the
  // hull, and a city's buildings' are nearly all of them. Akl–Toussaint.)
  // (Its points in buffers kept from call to call: a hull a row, a building's, allocates none.)
  let xs = new Float64Array(1024), ys = new Float64Array(1024);
  const hullBin = (b) => {
    const h = intsOf(b);
    let n = 0;
    hullPointsOf(h, 0, h.length, (x, y) => {
      if (n === xs.length) { const a = new Float64Array(n * 2), c = new Float64Array(n * 2); a.set(xs); c.set(ys); xs = a; ys = c; }
      xs[n] = x; ys[n++] = y;
    });
    return geo.hullOf(geo.outerOnly(xs, ys, n));
  };
  db.createFunction("hull", (ctx, g) => { const h = g instanceof Uint8Array ? hullBin(g) : geo.hull(geo.parse(g)); return h ? JSON.stringify(h) : null; }, { arity: 1, deterministic: true });
  // (intersects: b a shape, or a place as within() takes it, #719: a name, around()'s
  // circle. As pois reads it, row by row where pois doesn't take it.)
  const isShape = (g) => !!g && g.type !== "Around" && !!(g.coordinates || g.geometries);
  const intersects = (a, b) => {
    const p = geo.parse(a);
    if (!isShape(p) || b == null) return null;
    const q = geo.parse(b);
    if (isShape(q)) return +geo.intersects(p, q);
    let o;
    try { o = outlineOf(b); } catch (e) { throw new Error(String(e?.message || e).replace(/^within:/, "intersects:")); }
    return +meetsPlace(p, o, b);
  };
  db.createFunction("intersects", (ctx, a, b) => intersects(a, b), { arity: 2, deterministic: true });
  const groups = new Map(); // (collect's, by its aggregate context)
  db.createFunction({
    name: "collect", arity: 1,
    xStep: (ctx, g) => { const k = capi.sqlite3_js_aggregate_context(ctx, 4); if (!groups.has(k)) groups.set(k, []); if (g != null) groups.get(k).push(g); },
    // (Of shape_bin, as shapesql.js asks it inside a shape function, #833: one shape_bin, the
    // rows' shapes as its collection, copied as they are. The shape functions read a collection's
    // parts as they read collect's GeoJSON: the same answers.)
    xFinal: (ctx) => {
      const k = capi.sqlite3_js_aggregate_context(ctx, 0); const gs = groups.get(k) || []; groups.delete(k);
      if (gs.length && gs.every((g) => g instanceof Uint8Array)) return binCollection(gs);
      const c = geo.collect(gs); return c ? JSON.stringify(c) : null;
    },
  });
  raw("dwithin", 3, (argv) => {
    const p = pointAt(argAt(argv, 0)), q = pointAt(argAt(argv, 1)), mv = argAt(argv, 2);
    if (X.sqlite3_value_type(mv) === capi.SQLITE_NULL) return null;
    if (p && q) return +(metresBetween(p, q) <= X.sqlite3_value_double(mv));
    const a = shapeAt(argAt(argv, 0)), b = shapeAt(argAt(argv, 1));
    const w = a && b ? geo.dwithin(a, b, X.sqlite3_value_double(mv)) : null;
    return w == null ? null : +w;
  });
  const withinPtr = wasm.installFunction("v(pip)", (pCtx, argc, argv) => { const [g, p] = capi.sqlite3_values_to_js(argc, argv); capi.sqlite3_result_js(pCtx, within(g, p)); });
  const intersectsPtr = wasm.installFunction("v(pip)", (pCtx, argc, argv) => {
    try { const [a, b] = capi.sqlite3_values_to_js(argc, argv); capi.sqlite3_result_js(pCtx, intersects(a, b)); }
    catch (e) { capi.sqlite3_result_error(pCtx, String(e?.message || e), -1); }
  });
  const WITHIN = capi.SQLITE_INDEX_CONSTRAINT_FUNCTION || 150, HAS_TAG = WITHIN + 1, INTERSECTS = WITHIN + 2;
  db.createFunction("has_tag", (ctx, tags, t) => hasTag(tags, t), { arity: 2, deterministic: true });
  db.createFunction("osm_summary", (ctx, tags) => osmSummary(tags), { arity: 1, deterministic: true });
  const hasTagPtr = wasm.installFunction("v(pip)", (pCtx, argc, argv) => { const [g, t] = capi.sqlite3_values_to_js(argc, argv); capi.sqlite3_result_js(pCtx, hasTag(g, t)); });
  db.createFunction("tag_is", (ctx, tags, t) => tagIs(tags, t), { arity: 2, deterministic: true });
  const tagIsPtr = wasm.installFunction("v(pip)", (pCtx, argc, argv) => { const [g, t] = capi.sqlite3_values_to_js(argc, argv); capi.sqlite3_result_js(pCtx, tagIs(g, t)); });
  const LIMIT = capi.SQLITE_INDEX_CONSTRAINT_LIMIT ?? 73, OFFSET = capi.SQLITE_INDEX_CONSTRAINT_OFFSET ?? 74;
  const NE = capi.SQLITE_INDEX_CONSTRAINT_NE ?? 68, NOTNULL = capi.SQLITE_INDEX_CONSTRAINT_ISNOTNULL ?? 70;
  const OPS = { [capi.SQLITE_INDEX_CONSTRAINT_EQ]: "eq", [capi.SQLITE_INDEX_CONSTRAINT_LIKE]: "like", [capi.SQLITE_INDEX_CONSTRAINT_GE]: "ge", [capi.SQLITE_INDEX_CONSTRAINT_GT]: "ge", [capi.SQLITE_INDEX_CONSTRAINT_LE]: "le", [capi.SQLITE_INDEX_CONSTRAINT_LT]: "le" };
  // The plans xBestIndex made, by idxNum: { cons: [[column, op], …] in xFilter's argument
  // order, used: the columns the query reads }.
  const plans = [];
  // (Each plan's fields to read, by its needs: filter.)
  const fieldsKept = new WeakMap();
  // Towns' [name, region, country] by id (the reader's): for the town columns, kept a page.
  // A row's values the reader left for later (#860), read: its batch's, by row, kept on it
  // (a batch kept, a memo's or a held read's, keeps them): { b: the batch they came in, k:
  // its row }. Asked for with the next kept rows like it, run of them 2, then twice as many
  // each time, to LATER_RUN: few asks for a whole batch, few shapes made past the rows a
  // limit wants. (next(): the rows after it, in the order SQLite will have them.)
  function laterOf(c, b, i, next) {
    const got = (b.laterGot ||= new Map());
    if (got.has(i)) return got.get(i);
    if (c.laterFor !== b) Object.assign(c, { laterFor: b, laterRun: 2 });
    const rows = [i], have = new Set(rows);
    for (const r of next()) {
      if (rows.length >= c.laterRun) break;
      if (b.cols.later[r] && !got.has(r) && !have.has(r)) { rows.push(r); have.add(r); }
    }
    c.laterRun = Math.min(LATER_RUN, c.laterRun * 2);
    const fields = [..."shape" in b.text ? ["shape"] : [], ...b.bin ? ["shape_bin"] : [], ...["area", "junctions"].filter((f) => f in b.text)];
    const res = ask({ later: b.later, rows, fields });
    rows.forEach((r, k) => got.set(r, { b: res, k }));
    return got.get(i);
  }
  // Its value, as SQLite's (k: pois' column).
  function laterResult(pCtx, k, { b, k: j }) {
    if (k === "shape_bin") {
      const from = b.bin?.starts[j] ?? 0, to = b.bin?.starts[j + 1] ?? 0;
      if (to > from) capi.sqlite3_result_js(pCtx, new Uint8Array(b.bin.ints.slice(from, to).buffer)); else X.sqlite3_result_null(pCtx);
      return;
    }
    const v = b.cols[LATER_COLS[k]]?.[j];
    if (v == null || v === "") X.sqlite3_result_null(pCtx);
    else if (k === "size_m2") X.sqlite3_result_double(pCtx, +v);
    else capi.sqlite3_result_js(pCtx, v);
  }
  const townNames = new Map();
  // Each of their strings, once, in SQLite's memory, as [where, bytes]: for xColumn to hand
  // over by where it is (sqlite3_result_js makes and frees a copy of each, a row at a time:
  // select * from addresses in the Region of Waterloo's 67,000 rows, 450 ms of its 1.2 s).
  // A few hundred strings, kept a page, as townNames is: so SQLITE_STATIC, not copied.
  const townText = new Map();
  const townTextOf = (s) => {
    let t = townText.get(s);
    if (!t) {
      const b = enc.encode(s), at = wasm.alloc(b.length || 1);
      wasm.heap8u().set(b, at);
      townText.set(s, (t = [at, b.length]));
    }
    return t;
  };
  // (geom's scratch buffer, for xColumn: 64 bytes, a point's GeoJSON fits.)
  const enc = new TextEncoder();
  let scratchAt = 0, scratchView = null;
  const scratch = () => {
    if (!scratchAt) scratchAt = wasm.alloc(64);
    if (!scratchView || scratchView.buffer !== wasm.heap8u().buffer) scratchView = wasm.heap8u().subarray(scratchAt, scratchAt + 64);
    return scratchView;
  };
  // A point's GeoJSON, its x and y (1e-7 degrees, integers: E7) written as digits into b, as
  // `{"type":"Point","coordinates":[${x / E7},${y / E7}]}` would be, but with no string
  // made a row (67,000 rows' geom: 40 ms of it): its length.
  const POINT_HEAD = enc.encode('{"type":"Point","coordinates":[');
  const degreesInto = (b, at, v) => {
    if (v < 0) { b[at++] = 45; v = -v; }
    const whole = Math.floor(v / E7);
    let part = v - whole * E7;
    if (whole >= 100) b[at++] = 48 + Math.floor(whole / 100);
    if (whole >= 10) b[at++] = 48 + (Math.floor(whole / 10) % 10);
    b[at++] = 48 + (whole % 10);
    // (Its decimals, seven at most, without the zeros at the end: as JS writes it.)
    if (part) { b[at++] = 46; for (let d = E7 / 10; part; d /= 10) { const q = Math.floor(part / d); b[at++] = 48 + q; part -= q * d; } }
    return at;
  };
  const pointInto = (b, x, y) => {
    b.set(POINT_HEAD, 0);
    let at = degreesInto(b, POINT_HEAD.length, x);
    b[at++] = 44;
    at = degreesInto(b, at, y);
    b[at++] = 93;
    b[at++] = 125;
    return at;
  };
  // A join's inner pois reads, held: the same tag (and fields) read again and again, a box
  // each row of the outer (bus stops within 800 m of each of 14,000 addresses: 1.6 ms
  // each, 23 s). At the second, the tag over the outer's area (its scans' boxes, wider by
  // half this box) at once, if the reader finds that cheap; then each from memory: the
  // rows whose point is in its box (what's read is tested by its point after, so it's
  // the same rows). Held for later queries too, the last HELD.
  const HELD = 4, HOLD_ROWS = 200000;
  const held = new Map(); // key -> { region, b, text, grid, cell }
  let seen = { scans: null, boxes: [], counts: new Map() }; // (this query's)
  const meets = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  const holds = (outer, b) => b[0] >= outer[0] && b[2] <= outer[2] && b[1] >= outer[1] && b[3] <= outer[3];
  // A batch's text columns (and its shape_bin, first, on a multiple of 4: its starts in
  // int32s), copied into SQLite's memory as one: { mem, text: { field: { at, starts } } }.
  function placed(b) {
    const bin = b.bin?.ints.length ? b.bin : null;
    const size = Object.values(b.text).reduce((n, t) => n + t.bytes.length, bin ? bin.ints.byteLength : 0);
    if (!size) return { mem: 0, text: {} };
    const mem = wasm.alloc(size), text = {}, heap = wasm.heap8u();
    let at = mem;
    if (bin) { wasm.heap32().set(bin.ints, at / 4); text.shape_bin = { at, starts: bin.starts }; at += bin.ints.byteLength; }
    for (const [f, t] of Object.entries(b.text)) { heap.set(t.bytes, at); text[f] = { at, starts: t.starts }; at += t.bytes.length; }
    return { mem, text };
  }
  function hold(key, region, b) {
    const h = { region, b, ...placed(b), grid: [] };
    // (A grid of cells 1/64 of the region's larger side, GRID a side, from its corner: a
    // cell's rows at grid[i * GRID + j]. Numbers, not "i,j" strings: 14,000 lookups of 49
    // cells each, a string and a Map lookup a cell, were a quarter of a query's time.)
    h.cell = Math.max(region[2] - region[0], region[3] - region[1]) / 64 || 1;
    for (let i = 0; i < b.n; i++) {
      const k = cellAt(h, b.cols.x[i] / E7, 0) * GRID + cellAt(h, b.cols.y[i] / E7, 1);
      (h.grid[k] ||= []).push(i);
    }
    held.delete(key);
    held.set(key, h);
    for (const [k, old] of held) { if (held.size <= HELD) break; if (old.mem) wasm.dealloc(old.mem); held.delete(k); }
    return h;
  }
  // A coordinate's cell along an axis (0: lon, 1: lat), from the region's corner. (A
  // point on the region's far edge, or a box past it: the last cell, or the first.)
  const GRID = 65;
  const cellAt = (h, v, axis) => Math.min(GRID - 1, Math.max(0, Math.floor((v - h.region[axis]) / h.cell)));
  // The held rows whose point is in box.
  function heldIn(h, box) {
    const out = [], { x, y } = h.b.cols;
    const i1 = cellAt(h, box[2], 0), j0 = cellAt(h, box[1], 1), j1 = cellAt(h, box[3], 1);
    for (let i = cellAt(h, box[0], 0); i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const rows = h.grid[i * GRID + j];
      if (rows) for (const r of rows) { const px = x[r] / E7, py = y[r] / E7; if (px >= box[0] && px <= box[2] && py >= box[1] && py <= box[3]) out.push(r); }
    }
    return out.sort((a, b) => a - b);
  }
  // The held rows for this read (its key, its box), if any: at the second read of a key in
  // a query, the tag over the other reads' area, wider by half the box (pad), at once, if
  // the reader finds that cheap.
  function holdFor(hkey, bbox, rules, fields, pad = bbox, any = false) {
    let h = held.get(hkey);
    if (h && !holds(h.region, bbox)) h = null;
    if (h) return h;
    const n = (seen.counts.get(hkey) || 0) + 1;
    seen.counts.set(hkey, n);
    if (n !== 2) return null;
    const others = seen.boxes.filter((x) => x.key !== hkey).map((x) => x.box);
    if (!others.length) return null;
    const hw = (pad[2] - pad[0]) / 2, hh = (pad[3] - pad[1]) / 2;
    const region = [Math.min(...others.map((b) => b[0])) - hw, Math.min(...others.map((b) => b[1])) - hh, Math.max(...others.map((b) => b[2])) + hw, Math.max(...others.map((b) => b[3])) + hh];
    if (!holds(region, bbox)) return null;
    const all = ask({ rules, ...(any ? { anyKind: true } : {}), bbox: region, fields: [...new Set([...fields, "x", "y"])], ahead: true, later: true });
    return !all.declined && all.n <= HOLD_ROWS ? hold(hkey, region, all) : null;
  }
  // A join's inner read made again and again with the same conditions, only its = ones
  // changing (#650: a route's members, `w.osm = m.osm`, each against Kitchener's streets;
  // `not exists (… and w.name = k.name)`): those are tested after the read, so the read is
  // the same each time. It's kept (at its first time, or with no = values or a limit, its
  // second), its rows that pass all but the = tests, with those rows by the = columns'
  // values: each time after, a lookup. Kept
  // till the next query, MEMOS of them and MEMO_ROWS rows at most. A read in more than one
  // batch isn't kept; one with a limit (exists: SQLite's limit 1) is read whole to be, if
  // that's within the budget.
  const MEMOS = 8, MEMO_ROWS = 500000;
  let memo = { scans: null, counts: new Map(), kept: new Map(), whole: new Set(), rows: 0 };
  function memoFor() {
    if (memo.scans === (scans[0] ?? null) && scans.length) return memo;
    for (const m of memo.kept.values()) if (m.mem) wasm.dealloc(m.mem);
    return (memo = { scans: scans[0] ?? null, counts: new Map(), kept: new Map(), whole: new Set(), rows: 0 });
  }
  // A kept read's rows whose = columns are these values: by the first's index (made at the
  // first lookup on that column), the rest tested.
  function memoRows(m, eqs, valueOf) {
    if (!eqs.length) return m.list;
    const [col, v] = eqs[0];
    let by = m.by.get(col);
    if (!by) {
      by = new Map();
      for (const j of m.list) { const x = valueOf(m.b, j, col); if (x == null || x === "") continue; (by.get(x) || by.set(x, []).get(x)).push(j); }
      m.by.set(col, by);
    }
    const hits = by.get(v) || [];
    return eqs.length === 1 ? hits : hits.filter((j) => eqs.every(([c, x]) => valueOf(m.b, j, c) === x));
  }
  for (const [name, t] of Object.entries(TABLES)) {
    const types = { ...t.cols, ...t.hidden }, cols = Object.keys(types), cols_ = cols;
    function filter(pCursor, idxNum, argc, argv, inList = null) {
      const vals = capi.sqlite3_values_to_js(argc, argv);
      if (inList) vals[plans[idxNum].cons.findIndex(([, op]) => op === "in")] = inList;
      let c = {};
      const { cons, ours, used, biggest = false, by = null } = plans[idxNum];
      vtab.xCursor.get(pCursor).tag = tagRead(cons, vals);
      // (A tested column's is not null and <> (#855): the table's to test, row by row, not
      // the plan's. A value there, '' (NULL here) or not, and not the one <>'d.)
      const nots = [];
      cons.forEach(([col, op], i) => (op === "notnull" || op === "ne" ? nots.push([col, op, vals[i] == null ? null : String(vals[i])]) : (c[col] ||= []).push({ op, v: vals[i] })));
      // (= or like NULL matches nothing: a join's row with no value for it, a names row with
      // no kind, say. No rows, before any plan: not a read, nor a value turned away. <> NULL too.)
      if (cons.some(([, op], i) => (op === "eq" || op === "like" || op === "ne") && vals[i] == null)) {
        const cur = vtab.xCursor.get(pCursor);
        freeText(cur);
        Object.assign(cur, { batch: null, list: [], i: 0, width: 1, cols: used, done: true });
        return;
      }
      const bound = (col, op, d) => c[col]?.filter((x) => x.op === op && x.v != null).map((x) => +x.v).reduce((a, b) => (op === "ge" ? Math.max(a, b) : Math.min(a, b)), d) ?? d;
      let bbox = c.lon || c.lat ? [bound("lon", "ge", -180), bound("lat", "ge", -90), bound("lon", "le", 180), bound("lat", "le", 90)] : null;
      const places = (c.geom || []).map((x) => outlineOf(x.v));
      // (intersects(shape, place), #719: [its outline, the place as given]. A NULL place:
      // nothing meets it.)
      const crossesNull = (c.shape || []).some((x) => x.op === "intersects" && x.v == null);
      let crossing;
      try { crossing = (c.shape || []).filter((x) => x.op === "intersects" && x.v != null).map((x) => [outlineOf(x.v), x.v]); }
      catch (e) { throw new Error(String(e?.message || e).replace(/^within:/, "intersects:")); }
      for (const { box } of [...places, ...crossing.map(([o]) => o)]) bbox = bbox ? [Math.max(bbox[0], box[0]), Math.max(bbox[1], box[1]), Math.min(bbox[2], box[2]), Math.min(bbox[3], box[3])] : box;
      // (biggest by a tag of a kind's key, tags ->> 'natural' = 'water' (tag_is): as that
      // kind, the same records, its copy's in size order, #868.)
      if (biggest === "tag") { const { tags, ...rest } = c; c = { ...rest, kind: [{ op: "eq", v: tags[0].v }] }; }
      // (biggest anywhere: the world's box, the copy's sizes say which blocks first. SQLite
      // takes the rows in that order, so they must come in it.)
      if (biggest && !bbox) bbox = [-180, -90, 180, 90];
      const plan = t.plan(c, bbox, ask, used);
      if (!plan) throw new Error(`${name} needs ${t.needs}`);
      // pois, within a place's outline or a shape: only the parts of its box the outline
      // meets (Ontario's box is much of Michigan and New York, too). (A row's point in the
      // outline is in a cell that meets it: nothing is missed.)
      const shaped = plan.rules && [...places, ...crossing.map(([o]) => o)].find((p) => p.geometry && !p.lines);
      // (Only if that skips a good part of the box: more boxes, more to match.)
      if (shaped) shaped.cover ||= geo.cover(shaped.geometry, shaped.box, shaped.has);
      const boxes = shaped && shaped.cover.cells <= 0.7 * shaped.cover.of ? shaped.cover.boxes.filter((b) => b[0] <= bbox[2] && b[2] >= bbox[0] && b[1] <= bbox[3] && b[3] >= bbox[1]) : null;
      if (plan.error) throw new Error(plan.error);
      // The fields to read: what the query uses, and what the tests need.
      // The = conditions the table checks: a value as SQLite has it in a TEXT column
      // (a number as text; NULL and '', which is NULL here, match nothing).
      const eqs = ours.map((k) => [cons[k][0], vals[k] == null ? null : vals[k] instanceof Uint8Array ? new TextDecoder().decode(vals[k]) : String(vals[k])]);
      // (The same for every read of this plan with the same needs: worked out once, with its
      // JSON, not again for each of a join's 14,000 inner reads.)
      const fkey = `${plan.need.join(",")}|${places.length || crossing.length ? 1 : 0}|${crossing.length ? 1 : 0}`;
      const fcache = fieldsKept.get(plans[idxNum]) || fieldsKept.set(plans[idxNum], new Map()).get(plans[idxNum]);
      let fk = fcache.get(fkey);
      if (!fk) {
        const f = [...new Set([...used.flatMap(fieldsOf), ...plan.need, ...t.id, ...eqs.map(([col]) => col), ...nots.map(([col]) => col), ...(places.length || crossing.length ? ["x", "y"] : []), ...(crossing.length ? ["shape_bin"] : [])])];
        fcache.set(fkey, (fk = { fields: f, json: JSON.stringify(f) }));
      }
      const fields = fk.fields;
      const width = plan.width || 1;
      // (A row's column: with width 2, j = 2i + way, a and b swapped the other way round.)
      const valueOf = (b, j, col) => (width === 2 ? b.cols[j & 1 ? SWAP[col] || col : col][j >> 1] : b.cols[col][j]);
      const notsPass = (b, j) => nots.every(([col, op, v]) => { const x = valueOf(b, j, col); return x != null && x !== "" && (op !== "ne" || x !== v); });
      const plain = !nots.length ? plan.test : (b, j) => (!plan.test || plan.test(b, j)) && notsPass(b, j);
      const test = !eqs.length ? plain : (b, j) => (!plain || plain(b, j)) && eqs.every(([col, v]) => valueOf(b, j, col) === v);
      const keep = (b, i) => { const x = b.cols.x[i] / E7, y = b.cols.y[i] / E7; return places.every((p) => x >= p.box[0] && x <= p.box[2] && y >= p.box[1] && y <= p.box[3] && p.has([x, y])) && (!crossing.length || crossingKept(b, i, x, y)); };
      // (intersects(): its shape; none, its point.)
      const crossingKept = (b, i, x, y) => {
        const from = b.bin ? b.bin.starts[i] : 0, to = b.bin ? b.bin.starts[i + 1] : 0;
        let g; // (as an object only if its points alone don't say)
        return crossing.every(([o, v]) => (to > from ? meetsOf(b.bin.ints, from, to, o) ?? meetsPlace((g ||= fromBin(b.bin.ints, from, to)), o, v) : x >= o.box[0] && x <= o.box[2] && y >= o.box[1] && y <= o.box[3] && o.has([x, y])));
      };
      const cur = vtab.xCursor.get(pCursor);
      freeText(cur);
      Object.assign(cur, { batch: null, list: [], i: 0, width, cols: used });
      // (A new query: what this one has read, afresh.)
      if (!scans.length || seen.scans !== scans[0]) seen = { scans: scans[0] ?? null, boxes: [], counts: new Map() };
      const hkey = plan.rules ? `[${JSON.stringify(plan.rules)},${fk.json}]` : null;
      cur.done = (!!bbox && (bbox[0] > bbox[2] || bbox[1] > bbox[3])) || eqs.some(([, v]) => v == null || v === "") || places.some((p) => p.empty) || crossesNull || !!plan.none;
      const ring = crossing.length > 0;
      if (cur.done) return;
      // (A cursor read again, for each row of a join, say: its log once, how many times.)
      const lkey = plan.prefix ?? (plan.tagged ? plan.tagged.join("=").replace(/=\*$/, "") : plan.any ? "every kind" : Object.entries(plan.rules[0])[0].join("="));
      const lplaces = places.map((p) => p.label), lcrossing = crossing.length ? crossing.map(([o]) => o.label) : undefined;
      if (cur.log && cur.log.key === lkey && scans.includes(cur.log) && cur.log.places.join() === lplaces.join() && String(cur.log.crossing) === String(lcrossing)) cur.log.times++;
      else {
        const log = { table: name, key: lkey, areas: 0, read: 0, places: lplaces, ...(lcrossing ? { crossing: lcrossing } : {}), times: 1 };
        cur.log = log;
        scans.push(log);
      }
      if (!seen.scans) seen.scans = scans[0];
      // The same read as before but for its = values, kept (memoFor, above)? The = values
      // that don't decide the read (a tested column's; pois' osm in a box) are looked up;
      // its key, the rest of its conditions, and the fields. (A kind's =, say, decides it.)
      const free = ours.map((k) => (t.tested || []).includes(cons[k][0]) || (name === "pois" && cons[k][0] === "osm" && !!bbox));
      const freeAt = new Set(ours.filter((k, n) => free[n]));
      const freeEqs = eqs.filter((e, n) => free[n]), fixedEqs = eqs.filter((e, n) => !free[n]);
      // (A kept read's rows: those that pass all but the free = tests.)
      const base = !fixedEqs.length ? plain : (b, j) => (!plain || plain(b, j)) && fixedEqs.every(([col, v]) => valueOf(b, j, col) === v);
      // (With a limit, only with free = tests: exists (… and w.name = k.name) has SQLite's
      // limit 1, but each time is the same read, the whole of it kept and looked up.)
      const limited = !!(c.limit || c.offset);
      const mm = limited && !freeEqs.length ? null : memoFor();
      const mkey = mm && JSON.stringify([name, cons.map(([col, op], i) => (freeAt.has(i) ? [col, op] : [col, op, vals[i] instanceof Uint8Array ? [...vals[i]] : vals[i]])), fields], (k, v) => (typeof v === "bigint" ? String(v) : v));
      const kept = mm && mm.kept.get(mkey);
      if (kept && (!kept.held || held.get(kept.held) === kept.h)) {
        if (!cur.log.areas) Object.assign(cur.log, kept.stat);
        cur.log.held = true;
        Object.assign(cur, { batch: kept.b, text: kept.text, mem: 0, done: true, scan: null });
        cur.list = memoRows(kept, freeEqs, valueOf);
        return;
      }
      // (Kept at its first time if it's looked up by = values: a join's, likely to be made
      // again, so it's read once; else at its second, not every read of every query.)
      const nth = mm ? (mm.counts.get(mkey) || 0) + 1 + (freeEqs.length && !limited ? 1 : 0) : 0;
      if (mm) mm.counts.set(mkey, nth);
      // (A limited read made whole to be kept: not if that's over budget, then as it was.)
      let whole = limited && nth >= 2 && !mm.whole.has(mkey);
      // (Kept from here on: a read's rows that pass all but the = tests, if there's room.)
      const keepAs = (b, text, mem, list, extra) => {
        if (nth < 2 || mm.kept.size >= MEMOS || mm.rows + list.length > MEMO_ROWS) return null;
        const m = { b, text, mem, list, by: new Map(), stat: { areas: cur.log.areas, read: cur.log.read, unit: cur.log.unit, via: cur.log.via }, ...extra };
        mm.kept.set(mkey, m);
        mm.rows += list.length;
        return m;
      };
      // A join's inner read, held (above)?
      // (Not intersects(): held rows are found by their point. Nor biggest: in their order.)
      const h = hkey && bbox && !plan.tagged && !ring && !biggest ? holdFor(hkey, bbox, plan.rules, fields, bbox, plan.any) : null;
      if (bbox && !h) seen.boxes.push({ key: hkey ?? lkey, box: bbox });
      if (h) {
        Object.assign(cur.log, { areas: 1, read: 1, unit: "box", held: true });
        Object.assign(cur, { batch: h.b, text: h.text, mem: 0, done: true, scan: null });
        const candidates = heldIn(h, bbox);
        // (With a limit and nothing to keep, as many as it asks: exists (… within(s.geom,
        // around(h.geom, 800))) wants one, and most have one near, the first tested.)
        if (!mm) {
          const want = c.limit?.[0]?.v != null ? +c.limit[0].v + (+c.offset?.[0]?.v || 0) : Infinity;
          const list = [];
          for (const i of candidates) { if (list.length >= want) break; if ((!places.length || keep(h.b, i)) && (!test || test(h.b, i))) list.push(i); }
          cur.list = list;
          return;
        }
        const inBox = candidates.filter((i) => !places.length || keep(h.b, i));
        // (Kept, its memory still the held read's: good while that's held.)
        const m = keepAs(h.b, h.text, 0, base ? inBox.filter((i) => base(h.b, i)) : inBox, { held: hkey, h });
        cur.list = m ? memoRows(m, freeEqs, valueOf) : inBox.filter((i) => !test || test(h.b, i));
        return;
      }
      // The next batch, and which of its rows (j: row i, or with width 2, j = 2i + way) pass.
      cur.next = (scan) => {
        const limit = c.limit?.[0]?.v != null && !(whole && scan == null) ? +c.limit[0].v + (+c.offset?.[0]?.v || 0) : null;
        const q = scan == null ? (plan.rules ? { rules: plan.rules, ...(plan.any ? { anyKind: true } : {}), ...(plan.costly ? { costly: true } : {}), ...(ring ? { ring: true } : {}), ...(plan.relation != null ? { relation: plan.relation } : {}), ...(plan.byId ? { byId: plan.byId } : {}), ...(plan.tagged ? { tagged: plan.tagged } : {}), ...(plan.alt ? { alt: plan.alt } : {}), ...(biggest ? { biggest: by || true } : {}), bbox, boxes, fields, later: true, ...(limit > 0 ? { limit, rank: shaped ? (shaped.fine ||= geo.cover(shaped.geometry, shaped.box, shaped.has, 64)).boxes : null } : {}) } : { table: plan.table, prefix: plan.prefix, bbox, cells: plan.cells, fields }) : { scan };
        let b;
        try { b = ask(q); }
        catch (e) {
          if (!(whole && scan == null && /over budget/.test(e?.message))) throw e;
          mm.whole.add(mkey);
          whole = false;
          return cur.next(null);
        }
        Object.assign(cur.log, { areas: b.areas, read: b.read, unit: b.unit, via: plan.table });
        cur.scan = b.scan;
        cur.done = b.done;
        cur.batch = b;
        toWasm(cur, b);
        // (The read whole, in one batch, and a second time this query: kept, its rows that
        // pass all but the = tests; its memory the memo's now, not the cursor's.)
        if (scan == null && b.done && nth >= 2 && (!limited || whole)) {
          const all = [];
          for (let i = 0; i < b.n; i++) {
            if ((places.length || ring) && !keep(b, i)) continue;
            for (let w = 0; w < width; w++) { const j = i * width + w; if (!base || base(b, j)) all.push(j); }
          }
          const m = keepAs(b, cur.text, cur.mem, all);
          if (m) { cur.mem = 0; return memoRows(m, freeEqs, valueOf); }
          return freeEqs.length ? all.filter((j) => test(b, j)) : all;
        }
        const list = [];
        for (let i = 0; i < b.n; i++) {
          if ((places.length || ring) && !keep(b, i)) continue;
          for (let w = 0; w < width; w++) { const j = i * width + w; if (!test || test(b, j)) list.push(j); }
        }
        return list;
      };
      cur.list = cur.next(null);
      fill(cur);
    }
    // A batch's text columns, into SQLite's memory at once (one copy a batch), for
    // xColumn to hand over a value by where it is, not encode it a row at a time.
    function toWasm(cur, b) {
      freeText(cur);
      Object.assign(cur, placed(b));
    }
    function freeText(cur) {
      if (cur.mem) wasm.dealloc(cur.mem);
      cur.mem = 0;
      cur.text = {};
    }
    // Reads on till there's a row, or nothing more to read.
    function fill(cur) {
      for (;;) {
        while (cur.i >= cur.list.length && !cur.done) { cur.list = cur.next(cur.scan); cur.i = 0; }
        // (_tag in, #868: a feature an earlier of its values had, not again.)
        // (addresses: an address a row, #1019: its id's, not again in the read either.)
        const d = cur.dedup;
        if (!d || cur.i >= cur.list.length) return;
        // (The row let through already, asked again: still it.)
        if (d.at === cur.list && d.i === cur.i) return;
        const j = cur.list[cur.i], k = d.keyOf(cur.batch, cur.width === 2 ? j >> 1 : j);
        if (k == null || !(d.seen.has(k) || (d.within && d.now.has(k)))) { if (k != null) d.now.add(k); Object.assign(d, { at: cur.list, i: cur.i }); return; }
        cur.i++;
      }
    }
    // _tag in (…) (tageq.js, a test of several tags, #868): SQLite filters once a value, in
    // order, the rest the same. A feature with two of them (a brewery's craft=brewery and
    // microbrewery=yes): once, as the test is. (The same query's values again, from the
    // first: a join's next row, afresh.)
    // addresses the same (#1019): an address with a list or a range of numbers is a row a
    // number in the index (each found by it), one in a read, or in number in (…)'s.
    function dedupFor(cur, idxNum, cons, vals) {
      const within = name === "addresses";
      const at = cons.findIndex(([col, op]) => col === (within ? "number" : "_tag") && op === "eq");
      if (at < 0 && !within) { cur.dedup = null; return; }
      const sig = JSON.stringify([idxNum, vals.filter((_, i) => i !== at)]), v = at < 0 ? "" : String(vals[at]);
      const d = cur.dedup;
      if (at >= 0 && d && d.sig === sig && v > d.last) { for (const x of d.now) d.seen.add(x); Object.assign(d, { last: v, now: new Set() }); }
      else cur.dedup = { sig, last: v, seen: new Set(), now: new Set(), within, keyOf: within ? (b, i) => t.id.map((f) => b.cols[f]?.[i] ?? "").join("\t") : (b, i) => b.cols.osm?.[i] };
    }
    // (Its errors as the query's: in the table's zErrMsg, which SQLite reports.)
    function failed(pCursor, e) {
      const vt = vtab.xVtab.get(vtab.xCursor.get(pCursor).$pVtab);
      if (vt.$zErrMsg) capi.sqlite3_free(vt.$zErrMsg);
      vt.$zErrMsg = sqlite3.wasm.allocCString(String(e?.message || e));
      return capi.SQLITE_ERROR;
    }
    const mod = vtab.setupModule({
      catchExceptions: true,
      methods: {
        xCreate: 0, // eponymous only: in a query by its name, no CREATE VIRTUAL TABLE
        xConnect(pDb, pAux, argc, argv, ppVtab) {
          const rc = capi.sqlite3_declare_vtab(pDb, `CREATE TABLE x(${cols.map((c) => `${c} ${types[c]}`).join(",")})`);
          if (!rc) vtab.xVtab.create(ppVtab);
          return rc;
        },
        xDisconnect(pVtab) { vtab.xVtab.dispose(pVtab); },
        xOpen(pVtab, ppCursor) { Object.assign(vtab.xCursor.create(ppCursor), { list: [], i: 0, done: true }); },
        xClose(pCursor) { freeText(vtab.xCursor.get(pCursor)); vtab.xCursor.dispose(pCursor); },
        xBestIndex(pVtab, pIdx) {
          const ii = vtab.xIndexInfo(pIdx);
          const plan = [], ours = [];
          let tagIn = false, inAt = -1, inPlan = -1;
          // (A tested column's =: no limit taken with it, so a query by a name reads as it did.)
          const isTested = (c, i) => c.$usable && c.$op === capi.SQLITE_INDEX_CONSTRAINT_EQ && (t.tested || []).includes(cols[c.$iColumn]) && capi.sqlite3_vtab_collation(pIdx, i) === "BINARY";
          let anyTested = false;
          for (let i = 0; i < ii.$nConstraint; i++) if (isTested(ii.nthConstraint(i), i)) anyTested = true;
          for (let i = 0; i < ii.$nConstraint; i++) {
            const c = ii.nthConstraint(i);
            // (SQLite's limit and offset, where it says them (one table, its conditions
            // all ours): pois reads first what's likeliest to be enough, reader.js.)
            const lim = c.$op === LIMIT ? "limit" : c.$op === OFFSET ? "offset" : null;
            if (lim) {
              if (!c.$usable || name !== "pois" || anyTested) continue;
              plan.push([lim, lim]);
              ii.nthConstraintUsage(i).$argvIndex = plan.length;
              continue;
            }
            // (A tested column's is not null, and <> (as SQLite compares, BINARY): ours, so
            // a limit with them is too, #855: pois' "and name is not null limit 5" had read
            // every lake in Canada.)
            if (c.$usable && (t.tested || []).includes(cols[c.$iColumn]) && (c.$op === NOTNULL || (c.$op === NE && capi.sqlite3_vtab_collation(pIdx, i) === "BINARY"))) {
              plan.push([cols[c.$iColumn], c.$op === NOTNULL ? "notnull" : "ne"]);
              Object.assign(ii.nthConstraintUsage(i), { $argvIndex: plan.length, $omit: 1 });
              continue;
            }
            const col = cols[c.$iColumn], op = c.$op === WITHIN ? "within" : c.$op === HAS_TAG ? "has_tag" : c.$op === INTERSECTS ? "intersects" : OPS[c.$op];
            if (!c.$usable || !op) continue;
            const box = (BOX.includes(col) && (op === "ge" || op === "le")) || (col === "geom" && op === "within") || ((col === "shape" || col === "shape_bin") && op === "intersects");
            // (Not addresses' number like: its plan reads by a number's =, not a like, so
            // SQLite's to check, any pattern ('%-%', #1036). A box still decides the read.)
            const pushed = (t.pushed.includes(col) && (op === "eq" || (op === "like" && !(name === "pois" && (col === "osm" || col === "_tag")) && !(name === "addresses" && col === "number")))) || (col === "tags" && op === "has_tag");
            // (= on a column that doesn't decide the read, but that the table can test after
            // it as SQLite would: ours too, so a join's kept read is looked up by it, #650.)
            const tested = !pushed && !box && isTested(c, i);
            if (!box && !pushed && !tested) continue;
            // (_tag in (…), #868: SQLite's, a value at a time, so not in size order, biggest.)
            if (col === "_tag" && capi.sqlite3_vtab_in(pIdx, i, -1)) { tagIn = true; inAt = i; inPlan = plan.length; }
            if (tested) {
              plan.push([col, op]);
              Object.assign(ii.nthConstraintUsage(i), { $argvIndex: plan.length, $omit: 1 });
              ours.push(plan.length - 1);
              continue;
            }
            plan.push([op === "intersects" ? "shape" : col, op]);
            const u = ii.nthConstraintUsage(i);
            u.$argvIndex = plan.length;
            // (Our like, as the index matches, and our =, exactly as SQLite's: so SQLite
            // needn't read the column back a row at a time to check it.)
            const eqOurs = pushed && op === "eq" && col !== "alias" && capi.sqlite3_vtab_collation(pIdx, i) === "BINARY";
            u.$omit = op === "like" || op === "within" || op === "has_tag" || op === "intersects" || eqOurs ? 1 : 0;
            // (_tag's =: the read's tag, exactly, nothing to test after it.)
            if (eqOurs && col !== "_tag") ours.push(plan.length - 1);
          }
          const has = new Set(plan.filter(([c]) => t.pushed.includes(c)).map(([c]) => c));
          // A plan with what the table needs, cheap; without, dear (xFilter then says
          // what's missing), so SQLite takes any other first.
          const enough = name === "pois" ? plan.some(([c, o]) => BOX.includes(c) || c === "geom" || c === "shape" || (c === "osm" && o === "eq") || (c === "tags" && o === "has_tag") || (c === "_tag" && o === "eq")) : name === "crossings" ? has.has("a") || has.has("b") : name === "addresses" ? plan.some(([c, o]) => (c === "number" && o === "eq") || BOX.includes(c) || c === "geom") : has.size > 0;
          // (pois with a box but no tag: every kind, if the box is small: dearer than with
          // one, so a join reads a tag's when it can.)
          const anyKind = name === "pois" && !has.has("_tag") && !plan.some(([c, o]) => c === "tags" && o === "has_tag");
          // (A tag alone, with no box nor osm: anywhere, the whole tag index's, dear: a join's
          // inner, around its outer row, rather, #868. kind had needed a box.)
          const anywhere = name === "pois" && !plan.some(([c, o]) => BOX.includes(c) || c === "geom" || c === "shape" || (c === "osm" && o === "eq"));
          ii.$estimatedCost = !enough ? 1e12 : anywhere ? 1e9 : anyKind ? 1e6 / (1 + plan.length) : 100 / (1 + plan.length);
          // pois: how many rows, roughly (SQLite's guess is 25), so a join looks a row up by
          // its osm or name inside the loop over another's (a route's members, #650), not
          // the loop over a box's thousands of rows outside it: one an osm, ten a name, else
          // a box's (or a tag's) many.
          if (name === "pois") ii.$estimatedRows = BigInt(plan.some(([c, o]) => c === "osm" && o === "eq") ? 1 : plan.some(([c, o]) => c === "name" && o === "eq") ? 10 : 10000);
          // pois' order by size_m2 desc, with a kind: in that order already, the biggest read
          // first (#856: reader.js pois' biggest), not every row read and sorted. A limit or
          // not: SQLite says one only if every condition is ours, so with length(name) > 0,
          // say, it's still there, and SQLite stops asking at it. (Its first rows: the
          // limit's, if said, else 64; then twice as many each time.)
          // (Not with a tag's index or intersects(), whose reads are their own.)
          // (Or, no _tag, one has_tag() or tag_is of a kind's key with a value, #868: as
          // that kind, filter's.) Or order by popularity desc, the most popular first, as
          // the copy's refs say (#869).
          let biggest = false, byTag = false, by = null;
          if (!has.has("_tag") && plan.filter(([, o]) => o === "has_tag").length === 1) {
            const at = plan.findIndex(([, o]) => o === "has_tag");
            for (let i = 0; i < ii.$nConstraint; i++) {
              if (ii.nthConstraintUsage(i).$argvIndex !== at + 1) continue;
              const pv = wasm.pstack.pointer;
              try {
                const out = wasm.pstack.allocPtr();
                const v = capi.sqlite3_vtab_rhs_value(pIdx, i, out) === 0 ? capi.sqlite3_value_to_js(wasm.peekPtr(out)) : null;
                const [k, val] = typeof v === "string" ? tagOf(v) : [];
                byTag = KIND_KEYS.includes(k) && exactValue(val);
              } finally { wasm.pstack.restore(pv); }
            }
          }
          if (name === "pois" && ii.$nOrderBy === 1 && (has.has("_tag") || byTag) && !plan.some(([c, o]) => (o === "has_tag" && !byTag) || o === "intersects" || c === "osm")) {
            const o = ii.nthOrderBy(0);
            // (An in's: its values at once, not one at a time, each in its own size order,
            // #880: one read of them all, biggest first. By popularity, the same, #869.)
            const col = cols[o.$iColumn];
            if ((col === "size_m2" || col === "popularity") && o.$desc && (!tagIn || capi.sqlite3_vtab_in(pIdx, inAt, 1))) {
              ii.$orderByConsumed = 1;
              biggest = byTag ? "tag" : true;
              if (col === "popularity") by = "pop";
              if (tagIn) plan[inPlan] = ["_tag", "in"];
            }
          }
          // (colUsed: a bit a column, the last for any past 63; ours are fewer.)
          const usedBits = BigInt(ii.$colUsed);
          ii.$idxNum = plans.push({ cons: plan, ours, used: cols.filter((_, k) => (usedBits >> BigInt(k)) & 1n), ...(biggest ? { biggest, ...(by ? { by } : {}) } : {}) }) - 1;
          ii.dispose();
          return 0;
        },
        xFilter(pCursor, idxNum, idxStr, argc, argv) {
          try {
            const cur = vtab.xCursor.get(pCursor);
            if (name === "pois" || name === "addresses") dedupFor(cur, idxNum, plans[idxNum].cons, capi.sqlite3_values_to_js(argc, argv));
            filter(pCursor, idxNum, argc, argv, inValues(plans[idxNum].cons, argv));
            if (cur.dedup) fill(cur);
            return 0;
          } catch (e) { return failed(pCursor, e); }
        },
        xNext(pCursor) {
          try { const c = vtab.xCursor.get(pCursor); c.i++; fill(c); return 0; } catch (e) { return failed(pCursor, e); }
        },
        xEof(pCursor) { const c = vtab.xCursor.get(pCursor); return +(c.i >= c.list.length && c.done); },
        xColumn(pCursor, pCtx, iCol) {
          const c = vtab.xCursor.get(pCursor), j = c.list[c.i], i = c.width === 2 ? j >> 1 : j, cols = c.batch.cols;
          const k = c.width === 2 && j & 1 ? SWAP[cols_[iCol]] || cols_[iCol] : cols_[iCol];
          if (k === "lon" || k === "lat") {
            const a = cols[k === "lon" ? "x" : "y"];
            if (a) X.sqlite3_result_double(pCtx, a[i] / E7); else X.sqlite3_result_null(pCtx);
            return;
          }
          // (Not a text field's: that would make its strings, rowsOf's, not needed here.)
          if (!(k in c.text) && cols[k] instanceof Int32Array) { X.sqlite3_result_int(pCtx, cols[k][i]); return; }
          // A shape the reader left for later (#860: a huge one, or a relation's from its
          // members), and the area made from it: read for this row and the next few kept
          // rows like it, 2 at first, then twice as many each time (laterOf).
          if (cols.later?.[i] && LATER_COLS[k]) {
            laterResult(pCtx, k, laterOf(c, c.batch, i, function* () { for (let at = c.i + 1; at < c.list.length; at++) yield c.width === 2 ? c.list[at] >> 1 : c.list[at]; }));
            return;
          }
          // A town: its name (or region, or country, #561), for the row's town id, the
          // reader's: asked for the kept rows' ids from this one on, 64 rows' at first, then
          // twice as many each time (a limit's few rows ask for few), and kept a page.
          if (k in TOWN_PART) {
            const ids = cols.town;
            if (!ids) { X.sqlite3_result_null(pCtx); return; }
            if (c.townsFor !== c.batch) Object.assign(c, { townsFor: c.batch, townsTo: 0, townsRun: 64 });
            if (c.i >= c.townsTo) {
              const to = Math.min(c.list.length, c.i + c.townsRun);
              const want = [...new Set(c.list.slice(c.i, to).map((j) => ids[c.width === 2 ? j >> 1 : j]))].filter((id) => id && !townNames.has(id));
              // (Over budget, say: the query's error, its message.)
              try { if (want.length) for (const [id, n] of Object.entries(ask({ towns: want }).towns)) townNames.set(id, n); }
              catch (e) { capi.sqlite3_result_error(pCtx, String(e?.message || e), -1); return capi.SQLITE_ERROR; }
              Object.assign(c, { townsTo: to, townsRun: c.townsRun * 2 });
            }
            const n = townNames.get(ids[i])?.[TOWN_PART[k]];
            if (n) { const [at, len] = townTextOf(n); X.sqlite3_result_text(pCtx, at, len, 0); } else X.sqlite3_result_null(pCtx);
            return;
          }
          // (alias_key and osm: textOf's. Not pois' osm, stored as it's shown: a text value as
          // any other, below, no string made a row.)
          if (k === "alias_key" || (k === "osm" && name !== "pois")) {
            const t = c.batch.text?.[FIELD[k] || k], v = t && t.starts[i + 1] - 1 > t.starts[i] ? String.fromCharCode(...t.bytes.subarray(t.starts[i], t.starts[i + 1] - 1)) : "";
            const out = textOf(name, k, v);
            if (out) capi.sqlite3_result_js(pCtx, out); else X.sqlite3_result_null(pCtx);
            return;
          }
          if (k === "popularity" || k === "size_m2") {
            const v = intAt(c.batch.text?.[FIELD[k]], i);
            if (v == null) X.sqlite3_result_null(pCtx);
            else if (k === "popularity") X.sqlite3_result_int(pCtx, v >> 2);
            // (names': log2 of its m², in the steps its index says (names-8: eighths, #857;
            // before, of its box's, whole); pois': m², the reader's, reader.js sizeOf.)
            else X.sqlite3_result_double(pCtx, name === "pois" ? v : v ? Math.round(2 ** (v / (c.batch.areaSteps || 1))) : 0);
            return;
          }
          // (A point's GeoJSON, written into a scratch buffer SQLite copies from: not a
          // string made and handed over a row at a time, 2.5 µs each.)
          if (k === "geom") {
            if (!cols.x) { X.sqlite3_result_null(pCtx); return; }
            const b = scratch();
            X.sqlite3_result_text(pCtx, scratchAt, pointInto(b, cols.x[i], cols.y[i]), -1);
            return;
          }
          if (k === "_tag") { tagResult(pCtx, c.tag); return; }
          if (k === "shape_bin") {
            const s = c.text[k], from = s ? s.starts[i] : 0, n = s ? s.starts[i + 1] - from : 0;
            if (n) X.sqlite3_result_blob(pCtx, s.at + 4 * from, 4 * n, -1); else X.sqlite3_result_null(pCtx);
            return;
          }
          // A text value, from where toWasm put it ('': NULL). (SQLite copies it: TRANSIENT.)
          // (alias: the index's also, or where that's empty, the name.)
          let t = c.text[k === "alias" ? "also" : FIELD[k] || k];
          if (k === "alias" && !(t && t.starts[i + 1] - 1 - t.starts[i] > 0)) t = c.text.name;
          const at = t ? t.starts[i] : 0, n = t ? t.starts[i + 1] - 1 - at : 0;
          if (n > 0) X.sqlite3_result_text(pCtx, t.at + at, n, -1); else X.sqlite3_result_null(pCtx);
        },
        xRowid(pCursor, ppRowid) {
          const c = vtab.xCursor.get(pCursor), j = c.list[c.i], i = c.width === 2 ? j >> 1 : j;
          vtab.xRowid(ppRowid, rowIdOf(t.id.map((f) => c.batch.cols[f]?.[i] ?? "").join("\t") + (c.width === 2 ? `\t${j & 1}` : "")));
        },
        // within(geom, …) on this table's geom, and pois' has_tag(tags, …) (and tag_is,
        // tags ->> 'k' = 'v', tageq.js: as has_tag, where it's a condition) and
        // intersects(shape, …): ours, so xBestIndex sees them. (intersects() of another
        // column: ours too, as SQLite's would be, row by row.)
        xFindFunction(pVtab, nArg, zName, ppFunc, ppArg) {
          const f = nArg === 2 ? wasm.cstrToJs(zName).toLowerCase() : "";
          if (f !== "within" && !((f === "has_tag" || f === "tag_is" || f === "intersects") && name === "pois")) return 0;
          wasm.poke(ppFunc, f === "within" ? withinPtr : f === "tag_is" ? tagIsPtr : f === "intersects" ? intersectsPtr : hasTagPtr, "*");
          wasm.poke(ppArg, 0, "*");
          return f === "within" ? WITHIN : f === "intersects" ? INTERSECTS : HAS_TAG;
        },
      },
    });
    const rc = capi.sqlite3_create_module(db.pointer, name, mod, 0);
    if (rc) throw new Error(`${name}: sqlite3_create_module: ${rc}`);
  }

  // nearest(kind, point [, k [, metres]]): a table-valued function, the k features of a
  // tag nearest a point (pois' columns, and distance), nearest first, none further than
  // metres (2 km). Looks within 250 m, then twice as far and twice again, till it has k
  // within the circle (then no other is nearer): most points stop at the first or second.
  // A join's, for each row of the outer: held as pois' are (above), once, over all of it.
  const NCOLS = { ...TABLES.pois.cols, distance: "REAL" }, ncols = Object.keys(NCOLS);
  const ARGS = ["what", "near", "k", "metres"], nall = [...ncols, ...ARGS];
  const nplans = [];
  // (Cells of NCELL degrees, ~1 km, for a search's first circles; a wider one's, of NCELL
  // doubled till the circle's box is at most NSPAN of them across (#858: a 100 km circle had
  // been tens of thousands of 1 km cells, a request each, 13 s; now a few).)
  const NCELL = 0.01, NSPAN = 8;
  const ncells = new Map(), NKEPT = 12; // (key -> byCells' reader, oldest first)
  const boxAround = ([x, y], m) => { const dy = m / (R * rad), dx = dy / Math.max(0.01, Math.cos(y * rad)); return [x - dx, y - dy, x + dx, y + dy]; };
  function nearest(cur, idxNum, argc, argv) {
    const vals = capi.sqlite3_values_to_js(argc, argv), { cons, used } = nplans[idxNum];
    const a = {};
    cons.forEach((col, i) => (a[col] = vals[i]));
    Object.assign(cur, { rows: [], i: 0, args: a });
    if (a.what == null || a.near == null) throw new Error("nearest needs a tag and a point: nearest('highway=bus_stop', h.geom)");
    const what = String(a.what), pt = pointOf(a.near);
    const k = a.k == null ? 1 : Math.floor(+a.k), max = a.metres == null ? 2000 : +a.metres;
    if (!(k >= 0) || !(max >= 0)) throw new Error("nearest: k and metres, numbers, at least 0");
    const plan = TABLES.pois.plan({ kind: [{ op: what.includes("%") ? "like" : "eq", v: what }] }, [0, 0, 0, 0]);
    if (plan.error) throw new Error(plan.error.replace(/^pois: /, "nearest: "));
    if (!pt || !k || plan.none) return;
    const fields = [...new Set([...used.filter((c) => c !== "distance").flatMap(fieldsOf), ...plan.need, "x", "y"])];
    const hkey = JSON.stringify([plan.rules, fields]);
    if (!scans.length || seen.scans !== scans[0]) seen = { scans: scans[0] ?? null, boxes: [], counts: new Map() };
    const log = { table: "nearest", key: Object.entries(plan.rules[0])[0].join("="), areas: 1, read: 1, unit: "circle", places: [`${max} m of a point`], times: 1 };
    if (cur.log && scans.includes(cur.log) && cur.log.key === log.key && cur.log.places.join() === log.places.join()) cur.log.times++;
    else { cur.log = log; scans.push(log); }
    if (!seen.scans) seen.scans = scans[0];
    const far = boxAround(pt, max), h = holdFor(hkey, far, plan.rules, fields, far);
    if (!h) seen.boxes.push({ key: hkey, box: far });
    const get = (bbox) => {
      const b = ask({ rules: plan.rules, bbox, fields });
      const out = [];
      for (let i = 0; i < b.n; i++) if (!plan.test || plan.test(b, i)) out.push({ b, i, p: [b.cols.x[i] / E7, b.cols.y[i] / E7] });
      return out;
    };
    // (Each size's cells kept apart: level L, NCELL * 2^L degrees. Kept for later queries
    // too, the last NKEPT, as a join's held reads are: a grid's rerun, a few thousand
    // points each nearest a few kinds, had asked the reader for every cell again.)
    const cellsAt = (L) => {
      const key = `${hkey}|${L}`;
      let c = ncells.get(key);
      if (c) ncells.delete(key); else c = geo.byCells(get, NCELL * 2 ** L, new Map(), HOLD_ROWS);
      ncells.set(key, c);
      for (const k of ncells.keys()) { if (ncells.size <= NKEPT) break; ncells.delete(k); }
      return c;
    };
    const read = (r) => {
      const box = boxAround(pt, r);
      if (h) { cur.log.held = true; return heldIn(h, box).filter((i) => !plan.test || plan.test(h.b, i)).map((i) => ({ b: h.b, i, p: [h.b.cols.x[i] / E7, h.b.cols.y[i] / E7] })); }
      // (Else by cells, each read once in a query and kept: a grid of points, each nearest a
      // few kinds, asked the reader tens of thousands of times. As small as NSPAN allows.)
      const wide = Math.max(box[2] - box[0], box[3] - box[1]);
      return cellsAt(Math.max(0, Math.ceil(Math.log2(wide / (NCELL * NSPAN)))))(box);
    };
    cur.rows = geo.nearest(pt, k, max, read, metresBetween).rows;
  }
  function nfailed(pCursor, e) {
    const vt = vtab.xVtab.get(vtab.xCursor.get(pCursor).$pVtab);
    if (vt.$zErrMsg) capi.sqlite3_free(vt.$zErrMsg);
    vt.$zErrMsg = sqlite3.wasm.allocCString(String(e?.message || e));
    return capi.SQLITE_ERROR;
  }
  const nmod = vtab.setupModule({
    catchExceptions: true,
    methods: {
      xCreate: 0,
      xConnect(pDb, pAux, argc, argv, ppVtab) {
        const rc = capi.sqlite3_declare_vtab(pDb, `CREATE TABLE x(${ncols.map((c) => `${c} ${NCOLS[c]}`).join(",")},${ARGS.map((c) => `${c} HIDDEN`).join(",")})`);
        if (!rc) vtab.xVtab.create(ppVtab);
        return rc;
      },
      xDisconnect(pVtab) { vtab.xVtab.dispose(pVtab); },
      xOpen(pVtab, ppCursor) { Object.assign(vtab.xCursor.create(ppCursor), { rows: [], i: 0 }); },
      xClose(pCursor) { vtab.xCursor.dispose(pCursor); },
      xBestIndex(pVtab, pIdx) {
        const ii = vtab.xIndexInfo(pIdx);
        const cons = [];
        let usable = true;
        for (let i = 0; i < ii.$nConstraint; i++) {
          const c = ii.nthConstraint(i), col = nall[c.$iColumn];
          if (!ARGS.includes(col) || c.$op !== capi.SQLITE_INDEX_CONSTRAINT_EQ) continue;
          // (An argument from a table not read yet: this plan can't be, SQLite tries another order.)
          if (!c.$usable) { usable = false; continue; }
          cons.push(col);
          const u = ii.nthConstraintUsage(i);
          u.$argvIndex = cons.length;
          u.$omit = 1;
        }
        // (Nearest first: order by distance, already.)
        if (ii.$nOrderBy === 1) { const o = ii.nthOrderBy(0); if (nall[o.$iColumn] === "distance" && !o.$desc) ii.$orderByConsumed = 1; }
        ii.$estimatedCost = usable && cons.includes("what") && cons.includes("near") ? 10 : 1e12;
        if (!usable) ii.$estimatedRows = 1e9;
        const usedBits = BigInt(ii.$colUsed);
        ii.$idxNum = nplans.push({ cons, used: ncols.filter((_, k) => (usedBits >> BigInt(k)) & 1n) }) - 1;
        ii.dispose();
        return 0;
      },
      xFilter(pCursor, idxNum, idxStr, argc, argv) {
        try { nearest(vtab.xCursor.get(pCursor), idxNum, argc, argv); return 0; } catch (e) { return nfailed(pCursor, e); }
      },
      xNext(pCursor) { vtab.xCursor.get(pCursor).i++; return 0; },
      xEof(pCursor) { const c = vtab.xCursor.get(pCursor); return +(c.i >= c.rows.length); },
      xColumn(pCursor, pCtx, iCol) {
        const c = vtab.xCursor.get(pCursor), { b, i, d } = c.rows[c.i], k = nall[iCol];
        if (k === "distance") { X.sqlite3_result_double(pCtx, d); return; }
        // (Its shape, size_m2 and junctions for later, as pois': #860.)
        if (b.cols.later?.[i] && LATER_COLS[k]) {
          laterResult(pCtx, k, laterOf(c, b, i, function* () { for (let at = c.i + 1; at < c.rows.length; at++) if (c.rows[at].b === b) yield c.rows[at].i; }));
          return;
        }
        // (popularity: pois' flags, as names': QRank's, flags >> 2, #596.)
        if (k === "size_m2") { const v = b.cols.area?.[i]; if (v == null || v === "") X.sqlite3_result_null(pCtx); else X.sqlite3_result_double(pCtx, +v); return; }
        if (k === "popularity") { const f = b.cols.flags?.[i]; if (f == null || f === "") X.sqlite3_result_null(pCtx); else X.sqlite3_result_int(pCtx, +f >> 2); return; }
        if (ARGS.includes(k)) { capi.sqlite3_result_js(pCtx, c.args[k] ?? null); return; }
        if (k === "lon" || k === "lat") { X.sqlite3_result_double(pCtx, b.cols[k === "lon" ? "x" : "y"][i] / E7); return; }
        if (k === "geom") {
          const n = enc.encodeInto(`{"type":"Point","coordinates":[${b.cols.x[i] / E7},${b.cols.y[i] / E7}]}`, scratch()).written;
          X.sqlite3_result_text(pCtx, scratchAt, n, -1);
          return;
        }
        const v = b.cols[k]?.[i];
        capi.sqlite3_result_js(pCtx, v == null || v === "" ? null : v);
      },
      xRowid(pCursor, ppRowid) { vtab.xRowid(ppRowid, vtab.xCursor.get(pCursor).i); },
    },
  });
  const nrc = capi.sqlite3_create_module(db.pointer, "nearest", nmod, 0);
  if (nrc) throw new Error(`nearest: sqlite3_create_module: ${nrc}`);

  // junctions: a row for each arm of a way at each of its junctions (armsOf), from the ways
  // of a tag pois reads (as pois' tag: =, in or is not null): every one whose box meets the box or
  // the place's, so a junction's other ways are read too, wherever their point is. The
  // box (lon and lat ranges) and within(geom, place): the junction's point.
  const JCOLS = { ...JUNCTIONS.cols, ...JUNCTIONS.hidden }, jcols = Object.keys(JCOLS);
  const jplans = [], jheld = new Map(), jsig = new Map(), jpinned = new Map(), ROW = 9, EMPTY = new Float64Array(0);
  // (An in's rows, each value's, kept from the cache's freeing while its cursor has them.)
  const unpin = (cur) => { for (const r of cur.pinned || []) { const n = jpinned.get(r) - 1; if (n) jpinned.set(r, n); else jpinned.delete(r); } cur.pinned = []; };
  function junctions(cur, idxNum, vals, ids = false) {
    const { cons, used } = jplans[idxNum];
    const c = {};
    // (An in's: one of its values, junctionsIn's, as an =.)
    cons.forEach(([col, op], i) => (c[col] ||= []).push({ op: op === "in" ? "eq" : op, v: vals[i] }));
    Object.assign(cur, { rows: EMPTY, i: 0, sel: null });
    // (The same read again but for node =, a join's for each of its outer's rows: what's
    // held, at once, not planned afresh: 7,000 times for level crossings in Kitchener.)
    const sig = JSON.stringify([idxNum, vals.map((v, i) => (cons[i][0] === "node" ? null : v))]);
    const again = jsig.get(sig), had = again && jheld.get(again);
    if (had && cur.log && scans.includes(cur.log)) {
      cur.log.times++;
      cur.rows = had;
      pick(cur, c.node);
      return;
    }
    const bound = (col, op, d) => c[col]?.filter((x) => x.op === op && x.v != null).map((x) => +x.v).reduce((a, b) => (op === "ge" ? Math.max(a, b) : Math.min(a, b)), d) ?? d;
    let bbox = c.lon || c.lat ? [bound("lon", "ge", -180), bound("lat", "ge", -90), bound("lon", "le", 180), bound("lat", "le", 90)] : null;
    const places = (c.geom || []).map((x) => outlineOf(x.v));
    for (const { box } of places) bbox = bbox ? [Math.max(bbox[0], box[0]), Math.max(bbox[1], box[1]), Math.min(bbox[2], box[2]), Math.min(bbox[3], box[3])] : box;
    // (= or like NULL: nothing.)
    if ((c._tag || []).some((x) => x.v == null) || (c.tags || []).some((x) => x.v == null)) return;
    // (Without a tag, as pois: a small box's every way.)
    const plan = bbox ? TABLES.pois.plan({ ...(c._tag ? { kind: c._tag } : {}), ...(c.tags ? { tags: c.tags } : {}) }, bbox) : null;
    if (!plan) throw new Error("junctions needs a box: within(geom, 'Kitchener') or lon and lat ranges, best with a tag: tags ->> 'highway' = 'residential' (or has_tag(tags, 'highway') for any value). Without a tag, every way in the box, if that fits the read budget");
    if (plan.error) throw new Error(plan.error.replace(/^pois:/, "junctions:"));
    if (plan.none || bbox[0] > bbox[2] || bbox[1] > bbox[3] || places.some((p) => p.empty)) return;
    const shaped = places.find((p) => p.geometry);
    if (shaped) shaped.cover ||= geo.cover(shaped.geometry, shaped.box, shaped.has);
    const boxes = shaped && shaped.cover.cells <= 0.7 * shaped.cover.of ? shaped.cover.boxes.filter((b) => meets(b, bbox)) : null;
    const want = { way: "osm", name: "name", tags: "tags" };
    const fields = [...new Set(["arms", ...(ids ? ["osm"] : []), ...plan.need, ...used.filter((k) => want[k]).map((k) => want[k])])];
    const log = { table: "junctions", key: plan.any ? "every kind" : Object.entries(plan.rules[0])[0].join("="), areas: 0, read: 0, places: places.map((p) => p.label), times: 1 };
    if (cur.log && scans.includes(cur.log) && cur.log.key === log.key && cur.log.places.join() === log.places.join()) cur.log.times++;
    else { cur.log = log; scans.push(log); }
    // (Read before, the same: its rows again. A join's inner junctions, re-read for each of
    // its outer's rows, unless materialized: 2 minutes for level crossings in Kitchener.)
    const jkey = JSON.stringify([plan.rules, bbox, boxes, places.map((p) => p.label), fields]);
    jsig.set(sig, jkey);
    for (const k2 of jsig.keys()) { if (jsig.size <= 64) break; jsig.delete(k2); }
    const was = jheld.get(jkey);
    if (was) {
      jheld.delete(jkey); jheld.set(jkey, was);
      Object.assign(cur.log, { areas: 1, read: 1, unit: "box", held: true });
      cur.rows = was;
      pick(cur, c.node);
      return;
    }
    const keep = (lon, lat) => lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3] && places.every((p) => p.has([lon, lat]));
    // (Rows: a typed array of [batch, way, node's text at, its length, lon, lat, is_end,
    // forward, bearing], ROW wide; the batches' text and the nodes', in SQLite's memory.)
    const read = (fields, log = null) => {
      // (Read with its ways' ids: kept, whoever asked, as a held read is another query's too.)
      const ids = fields.includes("osm");
      const out = [], batches = [], nodes = [], ways = [];
      let nodeLen = 0;
      for (let b = ask({ rules: plan.rules, ...(plan.any ? { anyKind: true } : {}), ...(plan.costly ? { costly: true } : {}), bbox, boxes, fields }), first = true; ; first = false) {
        if (first && log) Object.assign(log, { areas: b.areas, read: b.read, unit: b.unit });
        const k = batches.push({ b }) - 1;
        for (let i = 0; i < b.n; i++) {
          if (plan.test && !plan.test(b, i)) continue;
          for (const [id, lon, lat, end, fwd, bearing] of JSON.parse(b.cols.arms[i] || "[]")) {
            if (!keep(lon, lat)) continue;
            const t = `n${id}`;
            out.push(k, i, nodeLen, t.length, lon, lat, end, fwd, bearing);
            nodes.push(t);
            if (ids) ways.push(b.cols.osm[i]);
            nodeLen += t.length;
          }
        }
        if (b.done) break;
        b = ask({ scan: b.scan });
      }
      return { out, batches, nodes, ways };
    };
    const { out, batches, nodes, ways } = read(fields, cur.log);
    const rows = Float64Array.from(out);
    // (Its rows' ways, if not read with it: rowIdsOf.)
    rows.readWays = () => read([...new Set([...plan.need, "arms", "osm"])]);
    rows.batches = batches;
    rows.nodes = nodes;
    rows.ways = ways;
    const heap = () => wasm.heap8u();
    const bytes = enc.encode(nodes.join(""));
    rows.nodeAt = bytes.length ? wasm.alloc(bytes.length) : 0;
    if (bytes.length) heap().set(bytes, rows.nodeAt);
    for (const bt of batches) {
      bt.text = {};
      for (const f of Object.keys(bt.b.text || {})) {
        if (f === "arms") continue;
        const t = bt.b.text[f], at = t.bytes.length ? wasm.alloc(t.bytes.length) : 0;
        if (at) heap().set(t.bytes, at);
        bt.text[f] = { at, starts: t.starts };
      }
      bt.b = null;
    }
    jheld.set(jkey, rows);
    for (const [k2, old] of jheld) {
      if (jheld.size <= HELD) break;
      // (Not one an in's cursor still has, junctionsIn, nor these: their memory in use.)
      if (jpinned.get(old) || old === rows) continue;
      if (old.nodeAt) wasm.dealloc(old.nodeAt);
      for (const bt of old.batches) for (const t of Object.values(bt.text)) if (t.at) wasm.dealloc(t.at);
      jheld.delete(k2);
    }
    cur.rows = rows;
    pick(cur, c.node);
  }
  // junctions' rows' rowids: by what each is, its node, way and arm, not its place in its
  // read, which SQLite's split of an or (each side a read) took for a row it had had (#1028:
  // 6,874 of Kitchener's or Waterloo's 11,079 arms). Only asked for then: so the ways' ids
  // are read then, if they weren't.
  function rowIdsOf(rows) {
    if (rows.ids) return rows.ids;
    let ways = rows.ways;
    if (!ways.length) {
      const again = rows.readWays();
      // (The same rows in the same order: else no way to tell which is whose.)
      const same = again.out.length === rows.length && again.nodes.every((n, j) => n === rows.nodes[j] && [4, 5, 6, 7, 8].every((f) => again.out[j * ROW + f] === rows[j * ROW + f]));
      if (!same) throw new Error("junctions: read twice, two answers: run it again");
      ways = again.ways;
    }
    // (A way through one node twice, the same way out: told apart by which it is.)
    const times = new Map();
    return (rows.ids = rows.nodes.map((n, j) => {
      const k = [n, ways[j], ...rows.subarray(j * ROW + 6, j * ROW + ROW)].join("\t"), t = times.get(k) || 0;
      times.set(k, t + 1);
      return rowIdOf(`${k}\t${t}`);
    }));
  }
  // _tag in (…) (tageq.js: an or of tags, or an in), its values at once (xBestIndex's
  // sqlite3_vtab_in): each value's read, one after the other. Of two keys, a way two of
  // them have (a platform's highway=footway and railway=platform): its arms once, by its
  // way's id, read only then (a highway's every way's: 5 MB in Kitchener).
  function junctionsIn(cur, idxNum, argc, argv) {
    const { cons } = jplans[idxNum], vals = capi.sqlite3_values_to_js(argc, argv);
    const at = cons.findIndex(([, op]) => op === "in");
    unpin(cur);
    cur.tag = tagRead(cons, vals);
    if (at < 0) { cur.parts = []; junctions(cur, idxNum, vals); return; }
    const list = [], pp = wasm.pstack.pointer;
    try {
      const out = wasm.pstack.allocPtr(), pv = argAt(argv, at);
      for (let rc = capi.sqlite3_vtab_in_first(pv, out); rc === 0 && wasm.peekPtr(out); rc = capi.sqlite3_vtab_in_next(pv, out)) list.push(capi.sqlite3_value_to_js(wasm.peekPtr(out)));
    } finally { wasm.pstack.restore(pp); }
    const keys = new Set(list.map((v) => (v == null ? null : String(v).split("=")[0])));
    cur.tag = list.find((v) => v != null);
    const ids = keys.size > 1, seen = new Set(), parts = [];
    for (const v of list) {
      junctions(cur, idxNum, vals.map((x, i) => (i === at ? v : x)), ids);
      let sel = cur.sel;
      if (ids && cur.rows.ways) {
        sel = (sel || Array.from({ length: cur.rows.length / ROW }, (_, j) => j)).filter((j) => !seen.has(cur.rows.ways[j]));
        for (const j of sel) seen.add(cur.rows.ways[j]);
      }
      parts.push({ rows: cur.rows, sel });
      jpinned.set(cur.rows, (jpinned.get(cur.rows) || 0) + 1);
      cur.pinned.push(cur.rows);
    }
    cur.parts = parts;
    nextPart(cur);
  }
  // (The next value's rows, past any with none.)
  function nextPart(cur) {
    for (;;) {
      const p = cur.parts.shift();
      if (!p) { Object.assign(cur, { rows: EMPTY, sel: null, i: 0 }); return; }
      Object.assign(cur, { rows: p.rows, sel: p.sel, i: 0 });
      if (cur.sel ? cur.sel.length : cur.rows.length) return;
    }
  }
  // (node = 'n123': only its rows, by the read's nodes, indexed at the first.)
  function pick(cur, node) {
    cur.sel = null;
    if (!node) return;
    const r = cur.rows;
    if (!r.byNode) {
      r.byNode = new Map();
      r.nodes.forEach((k, j) => (r.byNode.get(k) || r.byNode.set(k, []).get(k)).push(j));
    }
    const want = node.map((x) => (x.v == null ? null : String(x.v)));
    cur.sel = want.every((v) => v === want[0]) && want[0] != null ? r.byNode.get(want[0]) || [] : [];
  }
  const jmod = vtab.setupModule({
    catchExceptions: true,
    methods: {
      xCreate: 0,
      xConnect(pDb, pAux, argc, argv, ppVtab) {
        const rc = capi.sqlite3_declare_vtab(pDb, `CREATE TABLE x(${jcols.map((c) => `${c} ${JCOLS[c]}`).join(",")})`);
        if (!rc) vtab.xVtab.create(ppVtab);
        return rc;
      },
      xDisconnect(pVtab) { vtab.xVtab.dispose(pVtab); },
      xOpen(pVtab, ppCursor) { Object.assign(vtab.xCursor.create(ppCursor), { rows: EMPTY, i: 0 }); },
      xClose(pCursor) { unpin(vtab.xCursor.get(pCursor)); vtab.xCursor.dispose(pCursor); },
      xBestIndex(pVtab, pIdx) {
        const ii = vtab.xIndexInfo(pIdx);
        const cons = [];
        for (let i = 0; i < ii.$nConstraint; i++) {
          const c = ii.nthConstraint(i), col = jcols[c.$iColumn], op = c.$op === WITHIN ? "within" : c.$op === HAS_TAG ? "has_tag" : OPS[c.$op];
          if (!c.$usable || !op) continue;
          const box = (BOX.includes(col) && (op === "ge" || op === "le")) || (col === "geom" && op === "within");
          // (node =: a join's, on a junction: its rows alone, of what's read or held. A tag:
          // _tag's =, or has_tag(tags, …), as pois'.)
          const tag = (col === "_tag" && op === "eq") || (col === "tags" && op === "has_tag");
          if (!box && !tag && !(col === "node" && op === "eq")) continue;
          // (_tag in (…): its values at once, junctionsIn. One.)
          const isIn = col === "_tag" && !cons.some(([, o]) => o === "in") && capi.sqlite3_vtab_in(pIdx, i, -1) && capi.sqlite3_vtab_in(pIdx, i, 1);
          cons.push([col, isIn ? "in" : op]);
          const u = ii.nthConstraintUsage(i);
          u.$argvIndex = cons.length;
          // (The tags, like and within: ours, checked here; node = and the ranges, SQLite's too.)
          u.$omit = tag || op === "within" ? 1 : 0;
        }
        // (A tag, or without one a small box, which only the plan can tell: dearer then.)
        const tagged = cons.some(([c]) => c === "_tag" || c === "tags");
        const enough = cons.some(([c]) => BOX.includes(c) || c === "geom");
        const one = cons.some(([c]) => c === "node");
        ii.$estimatedCost = !enough ? 1e12 : (one ? 1 : tagged ? 100 : 1e6) / (1 + cons.length);
        if (enough && one) ii.$estimatedRows = 4;
        const usedBits = BigInt(ii.$colUsed);
        ii.$idxNum = jplans.push({ cons, used: jcols.filter((_, k) => (usedBits >> BigInt(k)) & 1n) }) - 1;
        ii.dispose();
        return 0;
      },
      xFilter(pCursor, idxNum, idxStr, argc, argv) {
        try { junctionsIn(vtab.xCursor.get(pCursor), idxNum, argc, argv); return 0; } catch (e) { return nfailed(pCursor, e); }
      },
      xNext(pCursor) {
        const c = vtab.xCursor.get(pCursor);
        c.i++;
        if ((c.sel ? c.i >= c.sel.length : c.i * ROW >= c.rows.length) && c.parts?.length) nextPart(c);
        return 0;
      },
      xEof(pCursor) { const c = vtab.xCursor.get(pCursor); return +(c.sel ? c.i >= c.sel.length : c.i * ROW >= c.rows.length); },
      xColumn(pCursor, pCtx, iCol) {
        const c = vtab.xCursor.get(pCursor), r = c.rows, o = (c.sel ? c.sel[c.i] : c.i) * ROW, k = jcols[iCol];
        if (k === "lon" || k === "lat" || k === "bearing") { X.sqlite3_result_double(pCtx, r[o + (k === "lon" ? 4 : k === "lat" ? 5 : 8)]); return; }
        if (k === "is_end" || k === "forward") { X.sqlite3_result_int(pCtx, r[o + (k === "is_end" ? 6 : 7)]); return; }
        if (k === "node") { X.sqlite3_result_text(pCtx, r.nodeAt + r[o + 2], r[o + 3], -1); return; }
        if (k === "_tag") { tagResult(pCtx, c.tag); return; }
        if (k === "geom") {
          const n = enc.encodeInto(`{"type":"Point","coordinates":[${r[o + 4]},${r[o + 5]}]}`, scratch()).written;
          X.sqlite3_result_text(pCtx, scratchAt, n, -1);
          return;
        }
        // (The way's text, from where its read put it in SQLite's memory: '', NULL.)
        const t = r.batches[r[o]].text[k === "way" ? "osm" : k], i = r[o + 1];
        const at = t ? t.starts[i] : 0, n = t ? t.starts[i + 1] - 1 - at : 0;
        if (n > 0) X.sqlite3_result_text(pCtx, t.at + at, n, -1); else X.sqlite3_result_null(pCtx);
      },
      xRowid(pCursor, ppRowid) {
        const c = vtab.xCursor.get(pCursor);
        try { vtab.xRowid(ppRowid, rowIdsOf(c.rows)[c.sel ? c.sel[c.i] : c.i]); return 0; } catch (e) { return nfailed(pCursor, e); }
      },
      // within(geom, …), and has_tag(tags, …) (tag_is too, tageq.js): ours, so xBestIndex sees them.
      xFindFunction(pVtab, nArg, zName, ppFunc, ppArg) {
        const f = nArg === 2 ? wasm.cstrToJs(zName).toLowerCase() : "";
        if (f !== "within" && f !== "has_tag" && f !== "tag_is") return 0;
        wasm.poke(ppFunc, f === "within" ? withinPtr : f === "tag_is" ? tagIsPtr : hasTagPtr, "*");
        wasm.poke(ppArg, 0, "*");
        return f === "within" ? WITHIN : HAS_TAG;
      },
    },
  });
  const jrc = capi.sqlite3_create_module(db.pointer, "junctions", jmod, 0);
  if (jrc) throw new Error(`junctions: sqlite3_create_module: ${jrc}`);
}
