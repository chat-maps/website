// SPDX-License-Identifier: AGPL-3.0-only
// A layer's huge areas, and lines (#948), come as coarse outlines (js/goblin/index.js coarseShapes, #905:
// "@coarse", within that many metres of the shape): drawn as they are while that's less
// than a pixel, their whole shapes read once it isn't (js/map/core/data.js fullShapes).

// Metres a pixel is at `zoom` (the map's 512-pixel tiles), at latitude `lat`.
export const metresPerPixel = (zoom, lat) => (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);

const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;

// A geometry's box, [w, s, e, n].
function boxOf(g) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c) => {
    if (typeof c[0] === "number") { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); }
    else for (const x of c) walk(x);
  };
  if (g?.coordinates) walk(g.coordinates);
  return b;
}

// An area this many pixels across or less is a dot on the map (js/map/core/markers.js): its
// outline does, however coarse (#1242: a lake of 1 ha, its shape read at zoom 7).
const DOT = 10;

/**
 * The refs ("type/id") of `features` drawn coarser than `pixel` metres that meet `box`
 * (none: anywhere), each once.
 */
export function coarseIn(features, box, pixel = 0) {
  const out = new Set();
  for (const f of features || []) {
    const c = f.properties?.["@coarse"];
    // (Nor one a region's cut has only the outline of, "@cut": no shape to read, #592.)
    if (c === undefined || c <= pixel || f.properties["@cut"]) continue;
    if (f.properties["@size"] > 0 && Math.sqrt(f.properties["@size"]) < DOT * pixel / 2) continue;
    if (box) {
      const b = boxOf(f.geometry);
      if (b[0] > box[2] || b[2] < box[0] || b[1] > box[3] || b[3] < box[1]) continue;
    }
    out.add(ref(f));
  }
  return [...out];
}

/** Their whole shapes ({ ref: geometry }) in `fc`'s features, in place: how many. */
export function withShapes(fc, shapes) {
  let n = 0;
  for (const f of fc?.features || []) {
    const g = f.properties?.["@coarse"] !== undefined && shapes[ref(f)];
    if (!g) continue;
    f.geometry = g;
    delete f.properties["@coarse"];
    n++;
  }
  return n;
}
