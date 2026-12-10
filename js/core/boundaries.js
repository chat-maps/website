// Places' outlines from the boundary file (issue #67; built by chat-maps/data-places):
// boundaries.json, a small pointer naming the current build's files and
// listing the pages of its id index; boundaries-<hash>.fgb, a FlatGeobuf of
// every place in the place index that has a polygon (and parts of places:
// districts, neighbourhoods); boundaries-<hash>.idx, its id index, a line
// per feature ("r123\t<offset>\t<length>") sorted by id. One outline is a
// page of the index and the feature: two small reads, once the pointer and
// the file's header are in. The tiles (js/core/data.js fetchOutline) are
// the fallback.

import { readHeader, readFeature } from "../lib/data-places-fgb.js";

export const BOUNDARIES = "https://chat-maps-r2.cldellow.com/site/boundaries/";

// The open build (pointer, header, pages read), once per fetch function and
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
      // (Not from the browser's cache: a new build may be out.)
      const res = await fetchFn(base + "boundaries.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`${base}boundaries.json: HTTP ${res.status}`);
      const pointer = await res.json();
      const url = base + pointer.fgb;
      const header = readHeader(await range(fetchFn, url, 0, pointer.headerBytes));
      return { pointer, header, url, idx: base + pointer.idx, pages: new Map() };
    })();
    p.catch(() => byBase.delete(base)); // try again next time
    byBase.set(base, p);
  }
  return byBase.get(base);
}

// Where a feature's bytes are, from its page of the id index: [offset, length] or null.
async function locate(fetchFn, file, osm) {
  const { pointer, pages } = file;
  // The last page whose first id is at most osm.
  let lo = 0, hi = pointer.pages.length - 1;
  if (hi < 0 || osm < pointer.pages[0][0]) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pointer.pages[mid][0] <= osm) lo = mid;
    else hi = mid - 1;
  }
  if (!pages.has(lo)) {
    const start = pointer.pages[lo][1], end = lo + 1 < pointer.pages.length ? pointer.pages[lo + 1][1] : pointer.idxBytes;
    const p = range(fetchFn, file.idx, start, end - start).then((b) => new TextDecoder().decode(b).split("\n"));
    p.catch(() => pages.delete(lo));
    pages.set(lo, p);
  }
  for (const line of await pages.get(lo)) {
    const [id, offset, length] = line.split("\t");
    if (id === osm) return [Number(offset), Number(length)];
  }
  return null;
}

/**
 * A place's feature from the boundary file (geometry and properties:
 * name, kind, parents, children, neighbours, …), or null if it has none.
 * With `maxBytes`, also null if its feature is bigger than that (a long
 * coastline: slow to fetch). Throws when the file can't be read.
 *
 * A page open while a new build went out may hold an old pointer: its
 * files gone, or (were they ever replaced in place) another place's bytes
 * where this one's were. Either way the pointer is read again, once.
 */
export async function boundaryOf(osm, { fetch: fetchFn = globalThis.fetch, base = BOUNDARIES, maxBytes = Infinity } = {}) {
  for (let attempt = 0; ; attempt++) {
    const opening = openFile(fetchFn, base);
    const file = await opening;
    try {
      const at = await locate(fetchFn, file, osm);
      if (!at) return null;
      if (at[1] > maxBytes) return null;
      const f = readFeature(await range(fetchFn, file.url, at[0], at[1]), file.header);
      if (f.properties.osm !== osm) throw new Error(`boundary file: ${osm} read as ${f.properties.osm}`);
      parentsRead.set(`${base}|${osm}`, JSON.parse(f.properties.parents || "[]"));
      return f;
    } catch (err) {
      if (attempt > 0) throw err;
      // Forget this build (unless another call has already) and read the pointer again.
      if (opened.get(fetchFn)?.get(base) === opening) opened.get(fetchFn).delete(base);
    }
  }
}

// Each place's parents as read, by address and id: a place's country is
// among them (js/core/brands.js), and its outline has usually been read.
const parentsRead = new Map();

/**
 * The places around a place, nearest first (its country among them), from
 * its feature in the boundary file: read again only if it hasn't been. []
 * if it has none. Throws when the file can't be read.
 */
export async function parentsOf(osm, opts = {}) {
  const key = `${opts.base || BOUNDARIES}|${osm}`;
  if (!parentsRead.has(key) && !(await boundaryOf(osm, opts))) return [];
  return parentsRead.get(key);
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
