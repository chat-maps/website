// Places' outlines from the boundary file (issue #67): boundaries.fgb, a
// FlatGeobuf of every place in the place index that has a polygon, and
// boundaries.ids, a rangetrie from each place's id ("r123", "w456") to its
// feature's bytes. One outline is two or three small reads; the tiles
// (js/core/data.js fetchOutline) are the fallback.

import { open } from "../../packages/rangetrie/src/index.js";
import { readHeader, readFeature } from "./fgb.js";

export const BOUNDARIES = "https://chat-maps-r2.cldellow.com/site/boundaries/";

// The id index and the file's header, opened once per fetch function and
// address (tests pass their own fetch).
const opened = new WeakMap();

/** `len` bytes from `offset`, refused unless the server sends just those (not 2.4 GB). */
async function range(fetchFn, url, offset, len) {
  const res = await fetchFn(url, { headers: { Range: `bytes=${offset}-${offset + len - 1}` } });
  if (res.status !== 206) {
    res.body?.cancel?.();
    throw new Error(`${url}: no byte ranges (HTTP ${res.status})`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

function openFile(fetchFn, base) {
  const byBase = opened.get(fetchFn) || new Map();
  opened.set(fetchFn, byBase);
  if (!byBase.has(base)) {
    const p = (async () => {
      const url = base + "boundaries.fgb";
      const [index, first] = await Promise.all([open(base + "boundaries.ids", { fetch: fetchFn }), range(fetchFn, url, 0, 4096)]);
      let header = readHeader(first);
      if (header.need) header = readHeader(await range(fetchFn, url, 0, header.need));
      return { index, header, url };
    })();
    p.catch(() => byBase.delete(base)); // try again next time
    byBase.set(base, p);
  }
  return byBase.get(base);
}

/**
 * A place's feature from the boundary file (geometry and properties:
 * name, kind, parents, children, neighbours, …), or null if it has none.
 * With `maxBytes`, also null if its feature is bigger than that (a long
 * coastline: slow to fetch). Throws when the file can't be read.
 */
export async function boundaryOf(osm, { fetch: fetchFn = globalThis.fetch, base = BOUNDARIES, maxBytes = Infinity } = {}) {
  const { index, header, url } = await openFile(fetchFn, base);
  const rec = (await index.lookup(osm)).records.find((r) => r.key === osm);
  if (!rec) return null;
  const [offset, length] = rec.text.split(" ").map(Number);
  if (length > maxBytes) return null;
  return readFeature(await range(fetchFn, url, offset, length), header);
}

// A (Multi)Polygon's box.
function boxOf(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const poly of g.type === "Polygon" ? [g.coordinates] : g.coordinates) {
    for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  }
  return [w, s, e, n];
}

/**
 * The places next to the area's (same admin level, sharing a stretch of
 * border), not in it, with their outlines: what to offer when routes run on
 * past its edge (js/core/expand.js). Null when the boundary file hasn't got
 * every place of the area (a place known only as a point): callers then
 * look places up as before. Throws when the file can't be read.
 * @returns {Promise<{ osm, name, kind: "admin", bbox, area, geometry }[] | null>}
 */
export async function neighbourCandidates(places, opts = {}) {
  const have = new Set(places.map((p) => p.osm));
  const own = await Promise.all(places.map((p) => boundaryOf(p.osm, opts)));
  if (own.some((f) => !f)) return null;
  const ids = [...new Set(own.flatMap((f) => JSON.parse(f.properties.neighbours || "[]")))].filter((id) => !have.has(id));
  const found = await Promise.all(ids.map(async (osm) => ({ osm, f: await boundaryOf(osm, opts) })));
  return found
    .filter(({ f }) => f && /Polygon/.test(f.geometry?.type || ""))
    .map(({ osm, f }) => {
      const bbox = boxOf(f.geometry);
      return { osm, name: f.properties.name_en || f.properties.name, kind: "admin", bbox, area: (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]), geometry: f.geometry };
    });
}
