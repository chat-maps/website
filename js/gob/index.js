// SPDX-License-Identifier: AGPL-3.0-only
//
// GOB reader: query OpenStreetMap features straight out of a GeoDesk
// Geo-Object Bundle (.gob) over HTTP range requests, fully client-side.
//
// This is the module's public interface. It depends on nothing outside
// js/gob/ and runs in browsers and Node 18+ (fetch + DecompressionStream).
//
//   import { openGob, matchTags } from "./gob/index.js";
//   const gob = await openGob();                      // OpenPlanetData's daily planet
//   const fc = await gob.query({
//     bbox: [-80.6, 43.4, -80.4, 43.5],               // [west, south, east, north]
//     filter: matchTags({ amenity: "school" }),
//   });                                               // -> GeoJSON FeatureCollection
//
// Feature properties are the OSM tags plus "@type" ("node" | "way" |
// "relation") and "@id". Relations are assembled across tiles: area
// relations become (Multi)Polygons, others become MultiLineStrings of their
// member ways (or MultiPoints when they only have nodes).

import { parseHeader, catalogSize, parseCatalog, parseMetadata, walkTileIndex } from "./archive.js";
import { unsealChunk } from "./bytes.js";
import { boxFromBbox, boxesIntersect } from "./mercator.js";
import { decodeTile, NODE, WAY, RELATION } from "./tile.js";
import { pointGeometry, wayGeometry, wayCoords, areaGeometry, collectionGeometry } from "./geometry.js";

export const DEFAULT_GOB_URL =
  "https://download.openplanetdata.com/osm/planet/gob/v1/planet-latest.osm.gob";

const TYPE_NAMES = ["node", "way", "relation"];

/**
 * A byte source reads ranges of the archive: { read(offset, length) -> Promise<Uint8Array> }.
 * For a persistent cache, pass openGob a `store` rather than wrapping this.
 */
export function httpSource(url = DEFAULT_GOB_URL, { fetch: fetchFn = globalThis.fetch } = {}) {
  let version = null; // Last-Modified of the first response
  return {
    url,
    async read(offset, length, { signal } = {}) {
      const res = await fetchFn(url, {
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
        signal,
      });
      if (res.status !== 206) {
        // A 200 here would be the whole planet file; never read its body.
        res.body?.cancel?.();
        throw new Error(`GOB: range request failed (HTTP ${res.status})`);
      }
      // The file at the URL is replaced with each nightly build, which moves
      // every tile. Byte ranges from two builds must never be mixed.
      const lm = res.headers.get("last-modified");
      if (version === null) version = lm;
      else if (lm && lm !== version) {
        res.body?.cancel?.();
        throw new GobChangedError();
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length !== length) throw new Error(`GOB: short read (${bytes.length} of ${length} bytes)`);
      return bytes;
    },
  };
}

/** Thrown when the file behind a URL is replaced mid-session: open it again. */
export class GobChangedError extends Error {
  constructor() {
    super("GOB: the archive was replaced by a newer build; open it again");
    this.name = "GobChangedError";
  }
}

/**
 * Open a GOB archive. Reads the header, tile catalog and metadata
 * (about 0.8 MB for the planet).
 * @param {string|object} urlOrSource  URL, or a byte source ({ read(offset, length) })
 * @param {object} [opts]
 * @param {number} [opts.tileCacheSize=64]  decoded tiles kept in memory
 * @param {boolean} [opts.verify=true]      check CRC32C checksums
 * @param {object} [opts.store]  persistent cache for raw chunks, e.g. in browser
 *   storage: { get(key) -> Promise<Uint8Array|undefined>, put(key, bytes) -> Promise }.
 *   Keys start with the archive's guid, so builds never mix. Store errors are ignored.
 */
export async function openGob(urlOrSource = DEFAULT_GOB_URL, { tileCacheSize = 64, verify = true, store = null } = {}) {
  const source = typeof urlOrSource === "string" ? httpSource(urlOrSource) : urlOrSource;
  const header = parseHeader(await source.read(0, 64));
  const cs = catalogSize(header);
  const read = (key, offset, length, opts) => readThrough(store, `${header.guid}/${key}`, source, offset, length, opts);
  const parseHead = async (fresh) => {
    const { bytes: head, network } = await read("head", 0, cs + header.metadataChunkSize, { fresh });
    try {
      const catalog = parseCatalog(head.subarray(0, cs), header, { verify });
      return { catalog, meta: await parseMetadata(head.subarray(cs), { verify }) };
    } catch (err) {
      if (network) throw err;
      return parseHead(true); // a damaged stored copy: download it again
    }
  };
  const { catalog, meta } = await parseHead(false);
  return new Gob(read, header, catalog, meta, { tileCacheSize, verify });
}

// Read a byte range, from the store if it has it (saving it there if not).
async function readThrough(store, key, source, offset, length, opts = {}) {
  if (store && !opts.fresh) {
    const hit = await Promise.resolve()
      .then(() => store.get(key))
      .catch(() => undefined);
    if (hit && hit.length === length) return { bytes: hit, network: false };
  }
  const bytes = await source.read(offset, length, opts);
  if (store) Promise.resolve().then(() => store.put(key, bytes)).catch(() => {});
  return { bytes, network: true };
}

class Gob {
  constructor(read, header, catalog, meta, opts) {
    this.read = read;
    this.header = header;
    this.catalog = catalog;
    this.meta = meta;
    this.opts = opts;
    this.cache = new Map(); // tip -> Promise<tile>, in LRU order
    this.tileInfo = new Map(); // tip -> { zoom, col, row, bounds }
  }

  /** Archive identity. `guid` changes with every nightly build. */
  get info() {
    const h = this.header;
    return {
      guid: h.guid,
      revision: h.revision,
      timestamp: h.timestamp,
      tileCount: h.tileCount,
      size: this.catalog.totalSize,
    };
  }

  /**
   * Tiles intersecting a bbox, with their compressed sizes.
   * @param {number[]} bbox  [west, south, east, north]
   */
  tilesFor(bbox) {
    const out = [];
    walkTileIndex(this.meta.tileIndex, this.meta.zoomLevels, boxFromBbox(bbox), (t) => {
      this.tileInfo.set(t.tip, t);
      const entry = this.catalog.tiles.get(t.tip);
      if (entry) out.push({ tip: t.tip, zoom: t.zoom, col: t.col, row: t.row, bytes: entry.size });
    });
    return out;
  }

  /**
   * Query features in a bbox.
   * @param {object} q
   * @param {number[]} q.bbox  [west, south, east, north]
   * @param {(tags: object, type: "node"|"way"|"relation", id: number) => boolean} q.filter
   * @param {boolean|"tags"} [q.relations=true]  assemble geometry for matching relations;
   *   "tags": return them with their tags and no geometry (null), reading no more tiles
   * @param {number} [q.maxExtraTiles=64] tiles outside the bbox to load for relation members
   * @param {(p: {phase: "tiles"|"relations", done: number, total: number, bytes: number, downloaded: number}) => void} [q.onProgress]
   *   "tiles": reading the query's tiles; then "relations": assembling matched relations
   *   (which may download more tiles).
   * @param {AbortSignal} [q.signal]
   * @returns {Promise<GeoJSON.FeatureCollection & {stats: object}>}
   */
  async query({ bbox, filter, relations = true, maxExtraTiles = 64, onProgress, signal } = {}) {
    if (!bbox || bbox.length !== 4) throw new Error("query: bbox [west, south, east, north] is required");
    if (typeof filter !== "function") throw new Error("query: filter function is required");
    const box = boxFromBbox(bbox);
    const tiles = this.tilesFor(bbox);
    // bytes: compressed size of the tiles read (the query's, and its relations'
    // members'); downloaded: the part that came over the network (the rest was in
    // memory or in the store), in `requests` reads; reads: [tip, bytes, downloaded?]
    // for each tile, to add up a message's queries without counting a tile twice.
    const stats = { tiles: tiles.length, extraTiles: 0, bytes: 0, downloaded: 0, requests: 0, reads: [], incompleteRelations: 0, outsideRelations: 0 };

    let done = 0;
    const progress = () => onProgress?.({ phase: "tiles", done, total: tiles.length, bytes: stats.bytes, downloaded: stats.downloaded });
    progress();
    const loaded = await mapLimit(tiles, 6, async (t) => {
      const { tile, network } = await this.#fetchTile(t.tip, { signal });
      stats.bytes += t.bytes;
      if (network) { stats.downloaded += t.bytes; stats.requests++; }
      stats.reads.push([t.tip, t.bytes, network]);
      done++;
      progress();
      return [t.tip, tile];
    });

    const seen = new Set();
    const out = [];
    const matchedRelations = [];
    for (const [tip, tile] of loaded) {
      // Filter on tags first: a feature becomes an object (with its
      // geometry decoded) only once it matches.
      const { tags, ids, count } = tile;
      for (let i = 0; i < count; i++) {
        const t = tags[i];
        if (!t) continue;
        const type = tile.type(i);
        const k = type * 1e15 + ids[i];
        if (seen.has(k)) continue;
        if (!filter(t, TYPE_NAMES[type], ids[i])) continue;
        const f = tile.feature(i);
        if (!featureIntersects(f, box)) continue;
        seen.add(k);
        if (f.type === RELATION) {
          if (relations === "tags") out.push(toFeature(f, null));
          else if (relations) matchedRelations.push({ tip, rel: f });
        } else {
          out.push(toFeature(f, f.type === NODE ? pointGeometry(f.x, f.y) : wayGeometry(f)));
        }
      }
    }

    if (matchedRelations.length) {
      // Query tiles stay pinned here even if the LRU cache evicts them.
      const pinned = new Map(loaded);
      const extra = new Set();
      let assembled = 0;
      const relProgress = () =>
        onProgress?.({ phase: "relations", done: assembled, total: matchedRelations.length, bytes: stats.bytes, downloaded: stats.downloaded });
      const getTile = async (tip, canFetch) => {
        const t = pinned.get(tip);
        if (t) return t;
        if (!canFetch || extra.size >= maxExtraTiles) return null;
        extra.add(tip);
        try {
          const { tile, network } = await this.#fetchTile(tip, { signal });
          const size = this.catalog.tiles.get(tip).size;
          stats.bytes += size;
          if (network) { stats.downloaded += size; stats.requests++; }
          stats.reads.push([tip, size, network]);
          pinned.set(tip, tile);
          relProgress();
          return tile;
        } catch (err) {
          if (signal?.aborted) throw err;
          return null; // counted as an unresolved member
        }
      };
      relProgress();
      const costOf = (tip) => (pinned.has(tip) || this.cache.has(tip) ? 0 : (this.catalog.tiles.get(tip)?.size ?? Infinity));
      const reachOf = (tip) => {
        const b = this.tileInfoFor(tip).bounds;
        const w = b.maxX - b.minX + 1;
        return { minX: b.minX - w, minY: b.minY - w, maxX: b.maxX + w, maxY: b.maxY + w };
      };
      for (const { tip, rel } of matchedRelations) {
        signal?.throwIfAborted?.();
        if (rel.area && (await areaOutside(tip, rel, box, { getTile, costOf, reachOf }))) {
          stats.outsideRelations++;
          assembled++;
          relProgress();
          continue;
        }
        const { geometry, incomplete, clipped, stops } = await relationGeometry(tip, rel, getTile);
        assembled++;
        relProgress();
        if (incomplete) stats.incompleteRelations++;
        if (!geometry) continue;
        const flags = {};
        if (incomplete) flags["@incomplete"] = true;
        if (clipped) flags["@clipped"] = true;
        if (stops.length) flags["@stops"] = stops;
        out.push(toFeature(rel, geometry, flags));
      }
      stats.extraTiles = extra.size;
    }

    return { type: "FeatureCollection", features: out, stats };
  }

  /** Load and decode one tile by tip (cached). */
  async loadTile(tip, { signal } = {}) {
    return (await this.#fetchTile(tip, { signal })).tile;
  }

  // -> { tile, network }: network is true only for the call that downloaded it.
  #fetchTile(tip, { signal } = {}) {
    const cached = this.cache.get(tip);
    if (cached) {
      this.cache.delete(tip);
      this.cache.set(tip, cached);
      return cached.then((tile) => ({ tile, network: false }));
    }
    const entry = this.catalog.tiles.get(tip);
    if (!entry) return Promise.reject(new Error(`GOB: no tile with tip ${tip}`));
    const first = (async () => {
      const verify = this.opts.verify;
      let { bytes: sealed, network } = await this.read(`tile/${tip}`, entry.offset, entry.size, { signal });
      let bytes;
      try {
        bytes = await unsealChunk(sealed, { verify });
      } catch (err) {
        if (network) throw err;
        // A damaged stored copy: download it again (and overwrite it).
        ({ bytes: sealed, network } = await this.read(`tile/${tip}`, entry.offset, entry.size, { signal, fresh: true }));
        bytes = await unsealChunk(sealed, { verify });
      }
      const info = this.tileInfoFor(tip);
      return { tile: decodeTile(bytes, { strings: this.meta.strings, bounds: info.bounds }), network };
    })();
    const p = first.then((r) => r.tile);
    p.catch(() => this.cache.delete(tip));
    this.cache.set(tip, p);
    while (this.cache.size > this.opts.tileCacheSize) {
      this.cache.delete(this.cache.keys().next().value);
    }
    return first;
  }

  tileInfoFor(tip) {
    let info = this.tileInfo.get(tip);
    if (!info) {
      // Tip outside any previous query: walk the whole pyramid once.
      const world = { minX: -(2 ** 31), minY: -(2 ** 31), maxX: 2 ** 31 - 1, maxY: 2 ** 31 - 1 };
      walkTileIndex(this.meta.tileIndex, this.meta.zoomLevels, world, (t) => this.tileInfo.set(t.tip, t));
      info = this.tileInfo.get(tip);
      if (!info) throw new Error(`GOB: tip ${tip} is not in the tile index`);
    }
    return info;
  }

}

// Resolve a relation's members (recursing into sub-relations) and build its
// geometry. Area relations (multipolygons, boundaries) need every member to
// close their rings, so they may fetch tiles outside the query. Linear
// relations (routes) use only tiles already loaded and are clipped to them.
// An area's rings are its outer and inner members only: a boundary's
// "subarea" members (a city's neighbourhoods), "label" and "admin_centre"
// aren't its edge.
const AREA_ROLES = new Set(["outer", "inner", ""]);
// Is a member of this role no part of the line a relation of this type is (#1234)? As
// tools/goblin-rs/src/build.rs left_out, which says why.
const HOUSES = new Set(["house", "building", "address", "garage", "garages"]);
const leftOut = (kind, role) =>
  kind === "waterway" ? role === "tributary" || role === "distributary"
  : ["route", "route_master", "superroute", "network"].includes(kind) ? role.startsWith("platform")
  : (kind === "associatedStreet" || kind === "street") && HOUSES.has(role);
export async function relationGeometry(tip, rel, getTile, all = false) {
  const outer = [];
  const inner = [];
  const lines = [];
  const points = [];
  const stops = []; // a route's stops and platforms, "node/123"
  let incomplete = 0;
  let clipped = false;
  const visited = new Set([rel.id]);
  const asArea = rel.area, kind = (!asArea && rel.tags?.type) || "";
  let less = false;

  const walk = async (tip, rel, depth) => {
    if (!rel.members) return;
    const tile = await getTile(tip, true);
    if (!tile) {
      incomplete++;
      return;
    }
    for (const m of rel.members) {
      if (asArea && !AREA_ROLES.has(m.role || "")) continue;
      let member;
      let mtip = tip;
      if (m.local !== undefined) {
        member = tile.feature(m.local);
      } else {
        mtip = m.tip;
        const target = await getTile(mtip, asArea);
        if (!target) {
          if (asArea) incomplete++;
          else clipped = true;
          continue;
        }
        const idx = target.exports[m.tex];
        member = idx >= 0 ? target.feature(idx) : undefined;
      }
      if (!member) {
        incomplete++;
        continue;
      }
      const out = !all && member.type !== NODE && leftOut(kind, m.role || "");
      if (!asArea && /^(platform|stop)/.test(m.role || "") && member.type !== RELATION) stops.push(`${TYPE_NAMES[member.type]}/${member.id}`);
      if (out) less = true;
      else if (member.type === WAY && member.coords) {
        const coords = wayCoords(member);
        if (asArea) (m.role === "inner" ? inner : outer).push(coords);
        else lines.push(coords);
      } else if (member.type === NODE && member.x !== undefined) {
        points.push([member.x, member.y]);
      } else if (member.type === RELATION && depth < 2 && !visited.has(member.id)) {
        visited.add(member.id);
        await walk(mtip, member, depth + 1);
      }
    }
  };
  await walk(tip, rel, 0);

  if (asArea) {
    const res = areaGeometry(outer, inner);
    return { geometry: res.geometry, incomplete: incomplete + res.incomplete, clipped, stops, whole: res.whole };
  }
  // (All it has are those left out: them, rather than nothing.)
  if (less && !lines.length) return relationGeometry(tip, rel, getTile, true);
  // (A way in several of its routes, or of its sub-relations, once. A route may take one twice.)
  const had = new Set();
  const own = kind === "route" ? lines : lines.filter((l) => { const k = l.join(); return !had.has(k) && had.add(k); });
  return { geometry: collectionGeometry(own, points), incomplete, clipped, stops };
}

// Is an area relation surely outside the box? Its record is kept in every
// tile its bounding box touches, so a big lake turns up near places its shore
// never reaches: Lake Huron in Kitchener, whose shore is 47 tiles and 50 MB
// away. Rather than put it together to find that out:
//
// 1. A member stored in another tile lies within one tile's width of that
//    tile (GeoDesk keeps a feature in a block of 2×2 tiles at its level).
//    Only the tiles of members that could reach the box are read, for their
//    exact boxes. If none reaches it, the outline doesn't cross the box, so
//    the box is all inside the area or all outside it.
// 2. Which: a line from the box's middle out past the area's bounds, in the
//    direction with the fewest bytes of member tiles near it. An odd number of
//    crossings with the members' ways is inside.
//
// False whenever it can't tell (members that are relations, tiles that can't
// be read): the relation is then put together as before. reachOf(tip): where
// a feature stored in that tile can be; costOf(tip): bytes to read it.
export async function areaOutside(tip, rel, box, { getTile, costOf, reachOf }) {
  const b = rel.bounds;
  if (!rel.members || !b) return false;
  const tile = await getTile(tip, false);
  if (!tile) return false;
  const members = [];
  for (const m of rel.members) {
    if (!AREA_ROLES.has(m.role || "")) continue;
    if (m.local === undefined) {
      members.push({ m, at: reachOf(m.tip) });
      continue;
    }
    const f = tile.feature(m.local);
    if (!f) return false;
    const at = featureBox(f);
    if (at) members.push({ f, at });
  }
  // A member's own tile tells where it is exactly.
  const resolve = async (member) => {
    if (member.f) return true;
    const t = await getTile(member.m.tip, true);
    const idx = t ? t.exports[member.m.tex] : -1;
    member.f = idx >= 0 ? t.feature(idx) : undefined;
    if (!member.f) return false;
    member.at = featureBox(member.f);
    return true;
  };
  for (const member of members) {
    if (!boxesIntersect(member.at, box)) continue;
    if (!(await resolve(member))) return false;
    if (member.at && boxesIntersect(member.at, box)) return false;
  }

  // Half-units: the line never runs through a vertex (coordinates are integers).
  const x = Math.floor((box.minX + box.maxX) / 2) + 0.5;
  const y = Math.floor((box.minY + box.maxY) / 2) + 0.5;
  const lines = [
    { minX: x, maxX: b.maxX + 1, minY: y, maxY: y, cross: (sx, sy) => sx > x },
    { minX: b.minX - 1, maxX: x, minY: y, maxY: y, cross: (sx, sy) => sx < x },
    { minX: x, maxX: x, minY: y, maxY: b.maxY + 1, cross: (sx, sy) => sy > y },
    { minX: x, maxX: x, minY: b.minY - 1, maxY: y, cross: (sx, sy) => sy < y },
  ].map((line) => {
    const near = members.filter(({ at }) => at && boxesIntersect(at, line));
    const tips = new Set(near.filter(({ f }) => !f).map(({ m }) => m.tip));
    let cost = 0;
    for (const t of tips) cost += costOf(t);
    return { ...line, near, cost, flat: line.minY === line.maxY };
  });
  const line = lines.reduce((a, c) => (c.cost < a.cost ? c : a));
  if (!Number.isFinite(line.cost)) return false;

  let crossings = 0;
  for (const member of line.near) {
    if (!(await resolve(member))) return false;
    const f = member.f;
    if (f.type === RELATION) return false;
    if (f.type !== WAY || !f.coords) continue;
    const c = f.coords;
    for (let i = 2; i < c.length; i += 2) {
      const x1 = c[i - 2], y1 = c[i - 1], x2 = c[i], y2 = c[i + 1];
      if (line.flat) {
        if (y1 > y !== y2 > y && line.cross(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1), y)) crossings++;
      } else if (x1 > x !== x2 > x && line.cross(x, y1 + ((x - x1) * (y2 - y1)) / (x2 - x1))) crossings++;
    }
  }
  return crossings % 2 === 0;
}

function featureBox(f) {
  if (f.type === NODE) return f.x === undefined ? null : { minX: f.x, minY: f.y, maxX: f.x, maxY: f.y };
  if (f.type === RELATION) return f.bounds || { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
  if (!f.coords) return null;
  const c = f.coords;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < c.length; i += 2) {
    if (c[i] < minX) minX = c[i];
    if (c[i] > maxX) maxX = c[i];
    if (c[i + 1] < minY) minY = c[i + 1];
    if (c[i + 1] > maxY) maxY = c[i + 1];
  }
  return { minX, minY, maxX, maxY };
}

function featureIntersects(f, box) {
  if (f.type === NODE) {
    return f.x !== undefined && f.x >= box.minX && f.x <= box.maxX && f.y >= box.minY && f.y <= box.maxY;
  }
  if (f.type === WAY) return !!f.coords && boxesIntersect(featureBox(f), box);
  return !f.bounds || boxesIntersect(f.bounds, box);
}

function toFeature(f, geometry, extra) {
  return {
    type: "Feature",
    id: `${TYPE_NAMES[f.type]}/${f.id}`,
    properties: { ...f.tags, "@type": TYPE_NAMES[f.type], "@id": f.id, ...extra },
    geometry,
  };
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Build a filter from a simple tag spec: every key must match.
 *   { amenity: "school" }                 exact value
 *   { route: ["bus", "tram"] }            any of these values
 *   { name: "*" }                         key present
 * @param {object} spec
 * @param {object} [opts]
 * @param {("node"|"way"|"relation")[]} [opts.types]  restrict feature types
 */
export function matchTags(spec, { types } = {}) {
  const entries = Object.entries(spec).map(([k, v]) => [
    k,
    v === "*" ? null : new Set(Array.isArray(v) ? v.map(String) : [String(v)]),
  ]);
  const typeSet = types ? new Set(types) : null;
  const match = (tags, type) => {
    if (typeSet && !typeSet.has(type)) return false;
    for (const [k, values] of entries) {
      const v = tags[k];
      if (v === undefined) return false;
      if (values && !values.has(v)) return false;
    }
    return true;
  };
  match.keys = Object.keys(spec); // (the keys it reads: js/goblin/columns.js)
  // (What a match must have: each key, with one of its values (null: any).)
  match.requires = Object.fromEntries(entries.map(([k, values]) => [k, values && [...values]]));
  return match;
}
