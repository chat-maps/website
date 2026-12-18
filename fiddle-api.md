> [!CAUTION]
> LLM-generated and not yet reviewed by a human.

# osmfiddle: writing scripts for it

osmfiddle is a page (`/fiddle`, on the site this file is on) where JavaScript runs against
OpenStreetMap for the whole planet. Scripts ask for places and features, work with them as
GeoJSON, and show them on a map. It's a prototype (#423 in chat-maps/website).

This file is everything a script can use. It's written for people, and for other agents
asked to write scripts.

## How a script runs

- A script is the body of an async function: use `await` freely, and `return` at the top level.
- It has three globals: `osm` (the library), `log(...)` (writes to the log under the code) and
  `show(features, options)` (draws on the map). Nothing else is set up: no DOM, no imports.
  It runs in a web worker, so `fetch` works but isn't needed.
- What it returns is shown as well: features are drawn and listed in a table; any other value
  is printed. Return the result of `show(...)` to draw it once, with its options.
- Coordinates are `[longitude, latitude]`, distances are metres, as in GeoJSON.

## What to know before writing one

- **Where first.** Every `osm.features` query needs an area (`await osm.area("Guelph")`) or a
  `bbox`. `osm.area` takes a place name ("Waterloo, Ontario", "Ohio", "Toronto"); add the
  province, state or country when a name is common. It returns `null` if nothing matches.
- **What by tags or in words.** `tags` uses OpenStreetMap tags (`{ amenity: "hospital" }`,
  `{ highway: ["primary", "secondary"] }`, `"*"` for any value). `concept` takes plain words
  from the app's catalog ("cafes", "schools", "pharmacies", "groceries"); `osm.concept(words)`
  says what tags a phrase means.
- **Size.** A query reads map tiles over the network. Each one may read at most 50 MB by
  default, or it fails saying how much it would have read. A city is a few MB; a province or
  state of something common is too big. `osm.estimate(query)` says how much a query would read
  without reading it. Pass `budget: { bytes }` to allow more.
- **Shapes.** Shapes are simplified to about 5 m. Some features (most buildings, lakes, woods)
  come back as only a point. Roads, parks and boundaries keep their shape.
- **Measuring.** `osm.ops` works in memory and reads nothing. `near` and `countBy` use each
  feature's middle point.
- **Properties.** A feature's `properties` are its OSM tags, plus `@type` and `@id` (its OSM ID).
  Operations add their own, starting with `_` (`_metres`, `_nearest`, `_count`, `_perKm2`).

## Handing a script to someone

Give them a link that opens it in the fiddle:

    <site>/fiddle#js=<the script, URL-encoded (encodeURIComponent)>

`<site>` is the site this file is on. The script opens in the editor and waits for them to
click Run.

## The API

```ts
// SPDX-License-Identifier: AGPL-3.0-only
// What the fiddle's code can call (js/osm/index.js, js/osm/ops.js, js/fiddle/runner.js),
// for the editor's completion and hover help only: nothing checks the library against it.

/** A point: [lng, lat]. */
type LngLat = number[];
type BBox = [west: number, south: number, east: number, north: number];
type Props = { name?: string; "@type"?: "node" | "way" | "relation"; "@id"?: number; _metres?: number; _nearest?: string | null; _count?: number; _perKm2?: number; [key: string]: any };
interface Feature { type: "Feature"; id?: string | number; properties: Props; geometry: { type: string; coordinates: any } }
interface FeatureCollection { type: "FeatureCollection"; features: Feature[]; stats?: { query: string; [key: string]: any } }
type Features = FeatureCollection | Feature[];

/** A place and its outline, from osm.area(). */
interface Area { osm: string; name: string; kind: string; context: string; bbox: BBox; geometry: Feature["geometry"]; children: { osm: string; name: string; bbox: BBox }[] }
/** A tag filter: { amenity: "cafe" }, { shop: ["bakery", "pastry"] }, { name: "*" } for any value. */
type Tags = Record<string, string | string[]>;
interface Concept { id: string; name: string; tags: Tags; not?: Tags; also?: Tags[]; types: string }

interface Where {
  /** Where to look: an area from osm.area() (results are kept to its outline)… */
  area?: Area;
  /** …or a box. */
  bbox?: BBox;
}
interface Query extends Where {
  /** What to find, in words, from the app's catalog: "cafes", "golf courses", "pharmacies". */
  concept?: string;
  /** …or by tags: { leisure: "park" }. */
  tags?: Tags;
  /** With tags: leave out those with these. */
  not?: Tags;
  /** With tags: also those with any of these. */
  also?: Tags[];
  /** With tags: n(odes), w(ays), r(elations); default "nwr". */
  types?: string;
  /** …or the app's layer rules. */
  rules?: any[];
  /** Read at most this much (default 50 MB here): more is an error saying how much. */
  budget?: { bytes: number };
  onProgress?: (p: { done?: number; total?: number; bytes?: number }) => void;
  signal?: AbortSignal;
}

interface Osm {
  /** The builds being read: { sidecar, names }. */
  builds: { sidecar: string; names: string | null };
  /** A place by name, with its outline (best match), or null. `near` breaks ties: [lng, lat]. */
  area(name: string, options?: { near?: LngLat }): Promise<Area | null>;
  /** The places inside an area (neighbourhoods, a county's towns), each with its outline. */
  areasIn(area: Area): Promise<Area[]>;
  /** What a phrase means, from the app's catalog, or null. */
  concept(phrase: string): Promise<Concept | null>;
  /** What a query would read, before reading it. */
  estimate(query: Query): Promise<{ tiles: number; bytes: number }>;
  /**
   * Features matching what's asked for, in the area or box. Shapes are simplified to ~5 m;
   * one the basemap draws (most buildings, lakes, woods) comes back as only its point.
   * @example await osm.features({ area: await osm.area("Guelph"), tags: { amenity: "school" } })
   */
  features(query: Query): Promise<FeatureCollection>;
  /** The name index. */
  names: {
    /** Places called `name`, or with it as words of a longer name. */
    find(name: string, where?: Where): Promise<FeatureCollection>;
    /** Places to suggest as `typed` is typed, likeliest first. */
    suggest(typed: string, where?: Where & { near?: LngLat }): Promise<FeatureCollection>;
    /** Places at an address: "35 dekay". */
    address(text: string, where?: Where): Promise<FeatureCollection>;
    /** Where two streets meet: ("king", "university"). */
    crossing(a: string, b: string, where?: Where): Promise<FeatureCollection>;
    /** What the name index has read so far. */
    traffic(): Promise<{ bytes: number; requests: number }>;
  };
  /** Spatial operations; none of them read anything. */
  ops: {
    /** A feature's middle, as [lng, lat]. */
    pointOf(f: Feature): LngLat | null;
    /** Those inside an area (or areas). */
    within(fs: Features, area: Area | Area[]): FeatureCollection;
    /** Metres between two features or [lng, lat] points. */
    distance(a: Feature | LngLat, b: Feature | LngLat): number;
    /**
     * Those of `fs` within `metres` of any of `others`, each with _metres and _nearest (its name).
     * Measured from each of `fs`'s middle. `invert`: those farther away than that.
     */
    near(fs: Features, others: Features, metres: number, options?: { invert?: boolean }): FeatureCollection;
    /** The `k` (default 1) nearest `point`, nearest first, each with _metres. */
    nearest(point: LngLat, fs: Features, k?: number): FeatureCollection;
    /** How many, how long (metres, of lines) and how big (m², of areas). */
    measure(fs: Features): { count: number; metres: number; squareMetres: number };
    /** The areas, each with _count (how many of `fs` are in it) and _perKm2. */
    countBy(fs: Features, areas: Area[] | Features): FeatureCollection;
    /** Those whose shape is only a point. */
    points(fs: Features): FeatureCollection;
    /** Those that pass: a test, or properties to match ({ sport: ["golf", "tennis"] }). */
    where(fs: Features, test: ((f: Feature) => boolean) | Record<string, any>): FeatureCollection;
  };
}

/** The planet: OpenStreetMap, read as you ask. */
declare const osm: Osm;
/** Write to the log, below. */
declare function log(...values: any[]): void;
/**
 * Draw features on the map (and in the table). `colorBy`: a number property to shade by;
 * `label`: a property to write on each point.
 * Return features (or a value) to show them as the result.
 */
declare function show<T extends Features>(features: T, options?: { name?: string; color?: string; colorBy?: string; label?: string }): T;
```

## Examples

### How far to an emergency department? (Toronto)

```js
const city = await osm.area("Toronto");
const hospitals = await osm.features({ area: city, tags: { amenity: "hospital" } });
const er = osm.ops.where(hospitals, { emergency: "yes" });
log(`${hospitals.features.length} hospitals, ${er.features.length} with an emergency department`);

// A grid of ~500 m squares over the city, each shaded by how far it is to the nearest ER.
const [w, s, e, n] = city.bbox, step = 0.005;
const ers = er.features.map(osm.ops.pointOf);
const cells = [];
for (let x = w; x < e; x += step) for (let y = s; y < n; y += step * 0.75) {
  const mid = [x + step / 2, y + step * 0.375];
  const km = Math.min(...ers.map((p) => osm.ops.distance(mid, p))) / 1000;
  cells.push({ type: "Feature", properties: { km: +km.toFixed(1) },
    geometry: { type: "Polygon", coordinates: [[[x, y], [x + step, y], [x + step, y + step * 0.75], [x, y + step * 0.75], [x, y]]] } });
}
show(osm.ops.within(cells, city), { name: "km to an ER", colorBy: "km" });
return show(er, { name: "emergency departments", color: "#b42318" });
```

### A pub crawl, nearest first (Guelph)

```js
const town = await osm.area("Guelph");
const pubs = await osm.features({ area: town, tags: { amenity: ["pub", "bar"] } });
log(`${pubs.features.length} pubs and bars in Guelph`);

// Start at the one nearest Guelph City Hall; then, each time, walk to the nearest not yet visited.
let here = [-80.2482, 43.5437], left = pubs.features.filter((f) => f.properties.name);
const stops = [], route = [here];
while (stops.length < 8 && left.length) {
  const [next] = osm.ops.nearest(here, left, 1).features;
  here = osm.ops.pointOf(next);
  stops.push({ ...next, geometry: { type: "Point", coordinates: here }, properties: { stop: stops.length + 1, name: next.properties.name, walk_m: next.properties._metres } });
  route.push(here);
  left = left.filter((f) => f.properties["@id"] !== next.properties["@id"]);
}
const km = stops.reduce((m, f) => m + f.properties.walk_m, 0) / 1000;
log(`${stops.length} stops, ${km.toFixed(1)} km on foot (as the crow flies)`);
show([{ type: "Feature", properties: { name: "the crawl" }, geometry: { type: "LineString", coordinates: route } }], { name: "route", color: "#c2410c" });
return show(stops, { name: "stops", color: "#c2410c", label: "stop" });
```

### Streets named after trees (Kitchener-Waterloo)

```js
// Streets named after trees, in Kitchener and Waterloo.
const TREES = { Maple: "#c2410c", Oak: "#7c5a2a", Pine: "#2f7a4d", Birch: "#8a919c", Cedar: "#a05a1c", Willow: "#6a9a3a", Elm: "#2a5db0", Spruce: "#1f5f5f", Cherry: "#b42357", Ash: "#6a4fa3" };
const q = { tags: { highway: ["residential", "living_street", "unclassified", "tertiary", "secondary", "primary"], name: "*" } };
const streets = [];
for (const town of ["Kitchener", "Waterloo, Ontario"]) streets.push(...(await osm.features({ ...q, area: await osm.area(town) })).features);

const found = [];
for (const [tree, color] of Object.entries(TREES)) {
  const word = new RegExp(`\\b${tree}\\b`, "i");
  const named = osm.ops.where(streets, (f) => word.test(f.properties.name));
  const names = [...new Set(named.features.map((f) => f.properties.name))].sort();
  if (!names.length) continue;
  found.push({ tree, names });
  show(named, { name: tree, color });
}
log(`${streets.length} street pieces; these are named for trees:`);
found.sort((a, b) => b.names.length - a.names.length);
for (const { tree, names } of found) log(`${tree} (${names.length}): ${names.join(", ")}`);
```
