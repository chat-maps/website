// SPDX-License-Identifier: AGPL-3.0-only
// What the fiddle's code can call (js/osm/index.js, js/osm/ops.js, js/fiddle/runner.js),
// for the editor's completion and hover help only: nothing checks the library against it.

/** A point: [lng, lat]. */
type LngLat = number[];
type BBox = [west: number, south: number, east: number, north: number];
type Props = { name?: string; "@type"?: "node" | "way" | "relation"; "@id"?: number; _metres?: number; _nearest?: string | null; _count?: number; _perKm2?: number; [key: string]: any };
interface Feature { type: "Feature" | string; id?: string | number; properties: Props; geometry: { type: string; coordinates: any } }
interface FeatureCollection { type: "FeatureCollection" | string; features: Feature[]; stats?: { query: string; [key: string]: any } }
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
/**
 * A box over the map, labelled `label`, holding `value` until something else is typed in
 * it (Enter runs again). Gives back what's in it: a number if `value` is one.
 * @example const town = input("Town", "Guelph");
 */
declare function input(label: string, value: number): number;
declare function input(label: string, value?: string): string;
/**
 * Bars, below the code (the first 40): rows as [label, value] pairs (a Map too), or objects
 * with `label` and `value` keys (or the keys named). `max`: the scale's end, to give several
 * charts one scale.
 * @example chart([["Main Street", 387], ["Elm Street", 234]], { title: "Streets" })
 */
declare function chart<R>(rows: R, options?: { title?: string; color?: string; label?: string; value?: string; max?: number }): R;
