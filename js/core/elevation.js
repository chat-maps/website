// Heights along lines, from Mapterhorn's terrain tiles (bare ground, open
// data: https://mapterhorn.com/attribution). Tiles are 512px, heights
// "terrarium"-encoded in each pixel's colour. Where a country has fine open
// data the tiles go to zoom 17; elsewhere they stop sooner (30 m worldwide):
// a missing tile means the one a zoom out has all there is.

export const TERRAIN_URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp";
export const TERRAIN_CREDIT = '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">© Mapterhorn</a>';
const SIZE = 512;
const FINEST = 15; // ~1.5 m at mid latitudes: finer doesn't make a better profile
const COARSEST = 12; // every tile exists down to here
const MAX_TILES = 16; // a line's tiles at its zoom, at most
export const MAX_LENGTH = 50000; // m: longer lines (an intercity bus) aren't measured

/** Heights (m) from a tile's RGBA pixels (terrarium: R×256 + G + B/256 − 32768). */
export function decodeTerrarium(rgba) {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
  return out;
}

// Where [lon, lat] is in the world at zoom z, in pixels.
function worldPx([lon, lat], z) {
  const n = SIZE * 2 ** z;
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}

/**
 * Reads heights at points, given a tile loader.
 * @param {(z: number, x: number, y: number) => Promise<Float32Array|null>} loadTile  null: no such tile
 */
export function createSampler(loadTile) {
  const tiles = new Map(); // "z/x/y" -> Promise<Float32Array|null>
  const tile = (z, x, y) => {
    const k = `${z}/${x}/${y}`;
    if (!tiles.has(k)) tiles.set(k, loadTile(z, x, y).catch(() => null));
    return tiles.get(k);
  };
  /** Height at [lon, lat] from the finest tile there, from zoom z out; NaN if none. */
  const heightAt = async (p, z) => {
    // (Down to a zoom or two under the coarsest complete one: an area's
    // relief may ask for a coarser zoom still, which is there too.)
    for (let zz = z; zz >= Math.min(z, COARSEST - 2); zz--) {
      const [px, py] = worldPx(p, zz);
      const [tx, ty] = [Math.floor(px / SIZE), Math.floor(py / SIZE)];
      const t = await tile(zz, tx, ty);
      if (!t) continue;
      const ix = Math.min(SIZE - 1, Math.floor(px - tx * SIZE));
      const iy = Math.min(SIZE - 1, Math.floor(py - ty * SIZE));
      return t[iy * SIZE + ix];
    }
    return NaN;
  };
  return { heightAt };
}

const R = 6371008.8;
const metres = ([lon1, lat1], [lon2, lat2]) => {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
};

/** Points every `step` metres along a line (and its ends), with their distance along it. */
export function samplePoints(line, step) {
  const out = [{ p: line[0], d: 0 }];
  let walked = 0;
  let next = step;
  for (let i = 1; i < line.length; i++) {
    const len = metres(line[i - 1], line[i]);
    while (len > 0 && next < walked + len) {
      const t = (next - walked) / len;
      out.push({ p: [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t], d: next });
      next += step;
    }
    walked += len;
  }
  if (walked > out.at(-1).d) out.push({ p: line.at(-1), d: walked });
  return out;
}

// The finest zoom (to FINEST) at which the line's box needs at most MAX_TILES tiles.
function zoomFor(line) {
  for (let z = FINEST; z > COARSEST; z--) {
    const xs = line.map((p) => worldPx(p, z));
    const span = (k) => Math.floor(Math.max(...xs.map((q) => q[k])) / SIZE) - Math.floor(Math.min(...xs.map((q) => q[k])) / SIZE) + 1;
    if (span(0) * span(1) <= MAX_TILES) return z;
  }
  return COARSEST;
}

/**
 * Climb and descent along heights, ignoring wobbles under `noise` metres (a
 * terrain model's ripples would otherwise add up over a long line).
 */
export function climbAndDescent(heights, noise = 3) {
  let climb = 0, descent = 0;
  let ref = heights.find(Number.isFinite);
  for (const h of heights) {
    if (!Number.isFinite(h)) continue;
    if (h - ref >= noise) { climb += h - ref; ref = h; }
    else if (ref - h >= noise) { descent += ref - h; ref = h; }
  }
  return { climb, descent };
}

/**
 * A line's height profile.
 * @param {number[][]} line  [lon, lat] points
 * @param {{ heightAt: Function }} sampler  from createSampler
 * @returns {Promise<null|{ d: number[], h: number[], length: number, start: number, end: number, min: number, max: number, climb: number, descent: number }>}
 *   null: too long, or no heights there
 */
export async function profile(line, sampler) {
  const length = samplePoints(line, Infinity).at(-1).d;
  if (!length || length > MAX_LENGTH) return null;
  const z = zoomFor(line);
  const step = Math.max(5, Math.min(100, length / 300)); // 300 samples at most; ~20 m for a 6 km run
  const pts = samplePoints(line, step);
  const h = await Promise.all(pts.map((s) => sampler.heightAt(s.p, z)));
  const ok = h.filter(Number.isFinite);
  if (ok.length < 2) return null;
  return { d: pts.map((s) => s.d), h, length, start: ok[0], end: ok.at(-1), min: Math.min(...ok), max: Math.max(...ok), ...climbAndDescent(h) };
}

/** The browser's tile loader: fetch, decode the image, read its pixels. */
export function browserTileLoader(url = TERRAIN_URL) {
  return async (z, x, y) => {
    const res = await fetch(url.replace("{z}", z).replace("{x}", x).replace("{y}", y));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`terrain: HTTP ${res.status}`);
    const img = await createImageBitmap(await res.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    const c = new OffscreenCanvas(img.width, img.height);
    const g = c.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
    g.drawImage(img, 0, 0);
    return decodeTerrarium(g.getImageData(0, 0, img.width, img.height).data);
  };
}

/**
 * A small SVG chart of a profile: the ground's shape, filled, with its top
 * and bottom heights and its length.
 */
export function profileSVG(p, { width = 240, height = 70, color = "#2563eb" } = {}) {
  const pad = { l: 46, r: 6, t: 6, b: 14 };
  const w = width - pad.l - pad.r, hh = height - pad.t - pad.b;
  const lo = p.min, hi = Math.max(p.max, p.min + 10); // at least 10 m tall, so flat stays flat
  const X = (d) => pad.l + (d / p.length) * w;
  const Y = (h) => pad.t + (1 - (h - lo) / (hi - lo)) * hh;
  const pts = p.d.map((d, i) => [d, p.h[i]]).filter(([, h]) => Number.isFinite(h));
  const line = pts.map(([d, h], i) => `${i ? "L" : "M"}${X(d).toFixed(1)} ${Y(h).toFixed(1)}`).join("");
  const area = `${line}L${X(pts.at(-1)[0]).toFixed(1)} ${pad.t + hh}L${X(pts[0][0]).toFixed(1)} ${pad.t + hh}Z`;
  const m = (v) => `${Math.round(v).toLocaleString("en")} m`;
  const km = p.length >= 1000 ? `${(p.length / 1000).toFixed(1)} km` : `${Math.round(p.length)} m`;
  return `<svg class="fi-profile" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="height profile">`
    + `<path d="${area}" fill="${color}" fill-opacity="0.18"/><path d="${line}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`
    + `<text x="${pad.l - 4}" y="${Y(p.max) + 4}" text-anchor="end">${m(p.max)}</text><text x="${pad.l - 4}" y="${pad.t + hh}" text-anchor="end">${m(p.min)}</text>`
    + `<text x="${pad.l}" y="${height - 2}">0</text><text x="${width - pad.r}" y="${height - 2}" text-anchor="end">${km}</text></svg>`;
}
