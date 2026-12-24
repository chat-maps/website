// SPDX-License-Identifier: AGPL-3.0-only
// Decoder for one GOB tile (a "TES" tile in geodesk-gol: TesReader /
// TesChecker). Produces a plain JS model of the tile's features.
//
// Tile body, in order:
//   1. feature index      (type groups node/way/relation; delta-coded IDs)
//   2. local strings
//   3. shared tag tables
//   4. shared relation tables (parent relations; where they are, read on asking: tile.parents(i))
//   5. feature records     (one per feature whose "changed" bit is set)
//   6. removed features
//   7. export table        (local features other tiles can reference)
//
// Several tables are prefixed with their size in the *GOL* encoding rather
// than a count, so the reader tracks the GOL byte cost of each entry.

import { ByteReader, isWide, unzigzag } from "./bytes.js";

export const NODE = 0;
export const WAY = 1;
export const RELATION = 2;

const F = {
  TAGS_CHANGED: 1 << 0,
  SHARED_TAGS: 1 << 1,
  RELATIONS_CHANGED: 1 << 2,
  GEOMETRY_CHANGED: 1 << 3,
  MEMBERS_CHANGED: 1 << 4, // ways, relations
  NODE_IDS_CHANGED: 1 << 5, // ways
  BBOX_CHANGED: 1 << 5, // relations
  IS_AREA: 1 << 6, // ways, relations
};

const START_TIP = 0x4000;
const MEMBERS_START_TEX = 0x400;
const MEMBERS_TEX_BITS = 11;
const RELATIONS_START_TEX = 0x800;
const RELATIONS_TEX_BITS = 12;
const WAYNODES_TEX_BITS = 12;
const TIP_DELTA_BITS = 15;

const MIN_NUMBER = -256;
function wideNumber(v) {
  const mantissa = Math.floor(v / 4) + MIN_NUMBER;
  const scale = v & 3;
  if (scale === 0) return String(mantissa);
  const neg = mantissa < 0;
  const digits = String(Math.abs(mantissa)).padStart(scale + 1, "0");
  return (neg ? "-" : "") + digits.slice(0, -scale) + "." + digits.slice(-scale);
}

/**
 * Decode an uncompressed tile.
 * @param {Uint8Array} bytes  uncompressed tile body
 * @param {object} ctx  { strings: global string table, bounds: tile bounds (GeoDesk units) }
 * @returns {Tile}
 *
 * Decoding is lazy: one pass reads every feature's id and tags, and node
 * positions, into flat arrays, but builds no per-feature objects and skips
 * way coordinates. A query filters on tags first and then asks for the few
 * features it keeps with tile.feature(i), which decodes their geometry then.
 * A relation's member table is decoded only when its members are read: a
 * relation is stored in every tile it overlaps, so a big boundary or route
 * repeats its whole member list in each (Kitchener-Waterloo's 14 tiles hold
 * 3,883 relations with 828,183 members).
 *
 * tile.feature(i): { type, id, tags, ... } plus, by type:
 *   node:     x, y
 *   way:      coords (Float64Array of x,y pairs), area
 *   relation: bounds, area, members: [{ local } | { tip, tex }, role]
 * Coordinates are GeoDesk int32 Mercator units.
 */
export function decodeTile(bytes, ctx) {
  const r = new ByteReader(bytes);
  const g = ctx.strings;

  // 1. Feature index
  const featureCount = r.varint();
  const ids = new Float64Array(featureCount);
  const changed = new Uint8Array(featureCount);
  const typeStart = [0, featureCount, featureCount];
  {
    let type = 0;
    let prevId = 0;
    let i = 0;
    while (i < featureCount) {
      const ref = r.varint();
      if (ref === 0) {
        type++;
        typeStart[type] = i;
        prevId = 0;
        continue;
      }
      const id = Math.floor(ref / 2) + prevId;
      changed[i] = ref & 1;
      ids[i] = id;
      prevId = id;
      i++;
    }
    // Type groups with no features may leave trailing starts unset.
    if (type < 2) typeStart[2] = featureCount;
    if (type < 1) typeStart[1] = featureCount;
  }
  const nodeCount = typeStart[1];
  const wayCount = typeStart[2] - typeStart[1];

  // 2. Local strings
  const stringCount = r.varint();
  const local = new Array(stringCount);
  for (let i = 0; i < stringCount; i++) local[i] = r.shortString();

  // 3. Shared tag tables
  const tagTableCount = r.varint();
  const tagTables = new Array(tagTableCount);
  for (let i = 0; i < tagTableCount; i++) tagTables[i] = readTagTable(r, g, local);

  // 4. Shared relation tables (where they are)
  const relTableCount = r.varint();
  const relTables = new Array(relTableCount);
  for (let i = 0; i < relTableCount; i++) {
    const size = r.varint();
    relTables[i] = [r.p, size];
    skipRelationTable(r, size);
  }

  // 5. Feature records. Nodes: position. Ways: where their coordinates start
  // and the point they are delta-coded from. Relations: decoded in full (few).
  const tags = new Array(featureCount).fill(null);
  const xs = new Int32Array(featureCount); // node position / way delta base
  const ys = new Int32Array(featureCount);
  const geom = new Int32Array(featureCount); // way: offset of its coordinate count; 0 = none
  const hasPos = new Uint8Array(featureCount); // node with a position
  const area = new Uint8Array(featureCount);
  const relations = new Map(); // index -> relation feature
  const parentAt = new Uint32Array(featureCount); // where each feature's parent-relation table is
  const parentSize = new Uint32Array(featureCount);
  let prevX = ctx.bounds.minX;
  let prevY = ctx.bounds.minY;
  for (let i = 0; i < featureCount; i++) {
    if (!changed[i]) continue;
    const flags = r.u8();
    if (flags & F.TAGS_CHANGED) {
      tags[i] = flags & F.SHARED_TAGS ? tagTables[r.varint()] : readTagTable(r, g, local);
    }
    if (flags & F.RELATIONS_CHANGED) {
      const v = r.varint();
      if (v & 1) [parentAt[i], parentSize[i]] = relTables[Math.floor(v / 2)];
      else if (v !== 0) {
        parentAt[i] = r.p;
        parentSize[i] = v;
        skipRelationTable(r, v);
      }
    }
    if (i < nodeCount) {
      if (flags & F.GEOMETRY_CHANGED) {
        prevX += r.svarint();
        prevY += r.svarint();
        xs[i] = prevX;
        ys[i] = prevY;
        hasPos[i] = 1;
      }
    } else if (i < typeStart[2]) {
      area[i] = (flags & F.IS_AREA) !== 0 ? 1 : 0;
      if (flags & F.GEOMETRY_CHANGED) {
        geom[i] = r.p;
        xs[i] = prevX;
        ys[i] = prevY;
        const n = r.varint();
        if (n > 0) {
          // The next feature is delta-coded from this way's first point.
          prevX += r.svarint();
          prevY += r.svarint();
          r.skipVarints(2 * n - 2);
        }
        if (flags & F.NODE_IDS_CHANGED) r.skipVarints(n);
      }
      if (flags & F.MEMBERS_CHANGED) skipWayNodeTable(r, r.varint());
    } else {
      const f = { type: RELATION, id: ids[i], tags: tags[i], area: (flags & F.IS_AREA) !== 0 };
      if (flags & F.BBOX_CHANGED) {
        const minX = prevX + r.svarint();
        const minY = prevY + r.svarint();
        f.bounds = { minX, minY, maxX: minX + r.varint(), maxY: minY + r.varint() };
        prevX = minX;
        prevY = minY;
      }
      if (flags & F.MEMBERS_CHANGED) {
        const size = r.varint();
        const at = r.p;
        skipMemberTable(r, size);
        lazyMembers(f, () => readMemberTable(new ByteReader(bytes, at), size, g, local));
      }
      relations.set(i, f);
    }
  }

  // 6. Removed features (a full snapshot should have none; parse to advance)
  {
    let count = r.varint();
    while (count) {
      if (r.varint() !== 0) count--;
    }
  }

  // 7. Export table: tex -> local feature index (or -1)
  const exports = readExports(r);
  if (r.remaining !== 0) throw new Error(`GOB: ${r.remaining} trailing bytes after tile`);

  return new Tile({ bytes, ids, tags, xs, ys, geom, hasPos, area, relations, parentAt, parentSize, nodeCount, wayCount, exports });
}

class Tile {
  constructor(parts) {
    Object.assign(this, parts);
    this.count = parts.ids.length;
    this.memo = new Map(); // index -> feature object, once asked for
  }

  type(i) {
    return i < this.nodeCount ? NODE : i < this.nodeCount + this.wayCount ? WAY : RELATION;
  }

  /** Feature i as an object (made once, then reused). */
  feature(i) {
    if (!(i >= 0 && i < this.count)) return undefined;
    let f = this.memo.get(i);
    if (f) return f;
    const type = this.type(i);
    if (type === RELATION) return this.relations.get(i) || { type, id: this.ids[i], tags: this.tags[i] };
    f = { type, id: this.ids[i], tags: this.tags[i] };
    if (type === NODE) {
      if (this.hasPos[i]) {
        f.x = this.xs[i];
        f.y = this.ys[i];
      }
    } else {
      f.area = this.area[i] === 1;
      if (this.geom[i]) f.coords = this.#coords(i);
    }
    this.memo.set(i, f);
    return f;
  }

  #coords(i) {
    const r = new ByteReader(this.bytes, this.geom[i]);
    const n = r.varint();
    const coords = new Float64Array(n * 2);
    let x = this.xs[i];
    let y = this.ys[i];
    for (let k = 0; k < n; k++) {
      x += r.svarint();
      y += r.svarint();
      coords[2 * k] = x;
      coords[2 * k + 1] = y;
    }
    return northEdge(coords);
  }

  /** The relations feature i is a member of: { local } (a feature index in this tile), or { tip, tex }. */
  parents(i) {
    const size = this.parentSize[i];
    const out = [];
    if (!size) return out;
    const r = new ByteReader(this.bytes, this.parentAt[i]);
    let used = 0, foreign = false, tip = START_TIP, tex = RELATIONS_START_TEX;
    while (used < size) {
      const rel = r.varint();
      const different = rel & 1;
      foreign = foreign || !!different;
      if (foreign) {
        const d = unzigzag(Math.floor(rel / 2));
        tex += d;
        used += isWide(d, RELATIONS_TEX_BITS) ? 4 : 2;
        if (different) {
          const td = r.svarint();
          tip += td;
          used += isWide(td, TIP_DELTA_BITS) ? 4 : 2;
        }
        out.push({ tip, tex });
      } else {
        used += 4;
        out.push({ local: this.nodeCount + this.wayCount + Math.floor(rel / 2) });
      }
    }
    return out;
  }

  /** Every feature as an object; for tests and tools (it undoes the laziness). */
  get features() {
    return Array.from({ length: this.count }, (_, i) => this.feature(i));
  }
}

function readTagTable(r, g, local) {
  const tagged = r.varint();
  const size = tagged - (tagged & 1);
  const tags = {};
  let used = 0;
  if (tagged & 1) {
    const localSize = r.varint() * 2;
    while (used < localSize) {
      const keyBits = r.varint();
      const type = keyBits & 3;
      tags[local[keyBits >>> 2]] = tagValue(type, r.varint(), g, local);
      used += 6 + (type & 2);
    }
  }
  let prevKey = 0;
  while (used < size) {
    const keyBits = r.varint() + prevKey;
    prevKey = keyBits & 0xfffc;
    const type = keyBits & 3;
    tags[g[keyBits >>> 2]] = tagValue(type, r.varint(), g, local);
    used += 4 + (type & 2);
  }
  return tags;
}

function tagValue(type, v, g, local) {
  switch (type) {
    case 0:
      return String(v + MIN_NUMBER);
    case 1:
      return g[v];
    case 2:
      return wideNumber(v);
    default:
      return local[v];
  }
}

// Parent-relation table. Entries: local (4 bytes) until the first foreign
// entry, then foreign (2 or 4 bytes, plus 2 or 4 for a tip delta).
function skipRelationTable(r, size) {
  let used = 0;
  let foreign = false;
  while (used < size) {
    const rel = r.varint();
    const differentTile = rel & 1;
    foreign = foreign || !!differentTile;
    if (foreign) {
      used += isWide(unzigzag(Math.floor(rel / 2)), RELATIONS_TEX_BITS) ? 4 : 2;
      if (differentTile) used += isWide(r.svarint(), TIP_DELTA_BITS) ? 4 : 2;
    } else {
      used += 4;
    }
  }
}

// Way-node table (feature nodes only; way geometry is stored inline).
function skipWayNodeTable(r, size) {
  let used = 0;
  while (used < size) {
    const node = r.varint();
    if (node & 1) {
      used += isWide(unzigzag(Math.floor(node / 4)), WAYNODES_TEX_BITS) ? 4 : 2;
      if (node & 2) used += isWide(r.svarint(), TIP_DELTA_BITS) ? 4 : 2;
    } else {
      used += 4;
    }
  }
}

// f.members, decoded the first time it is read.
function lazyMembers(f, read) {
  Object.defineProperty(f, "members", {
    configurable: true,
    enumerable: true,
    get() {
      const members = read();
      Object.defineProperty(f, "members", { value: members, enumerable: true, writable: true });
      return members;
    },
  });
}

// Advance past a member table without building it (sizes as in readMemberTable).
function skipMemberTable(r, size) {
  let used = 0;
  while (used < size) {
    const m = r.varint();
    if (m & 1) {
      used += isWide(unzigzag(Math.floor(m / 8)), MEMBERS_TEX_BITS) ? 4 : 2;
      if (m & 4) used += isWide(r.svarint(), TIP_DELTA_BITS) ? 4 : 2;
    } else {
      used += 4;
    }
    if (m & 2) used += r.varint() & 1 ? 2 : 4;
  }
}

// Relation members. Local members point into this tile's feature index;
// foreign members are (tip, tex) pairs resolved via the target tile's
// export table. Tip and tex are delta-coded across the table.
function readMemberTable(r, size, g, local) {
  const members = [];
  let used = 0;
  let tip = START_TIP;
  let tex = MEMBERS_START_TEX;
  let role = "";
  while (used < size) {
    const m = r.varint();
    let member;
    if (m & 1) {
      const texDelta = unzigzag(Math.floor(m / 8));
      tex += texDelta;
      used += isWide(texDelta, MEMBERS_TEX_BITS) ? 4 : 2;
      if (m & 4) {
        const tipDelta = r.svarint();
        tip += tipDelta;
        used += isWide(tipDelta, TIP_DELTA_BITS) ? 4 : 2;
      }
      member = { tip, tex };
    } else {
      member = { local: Math.floor(m / 4) };
      used += 4;
    }
    if (m & 2) {
      const rv = r.varint();
      if (rv & 1) {
        role = g[rv >>> 1];
        used += 2;
      } else {
        role = local[rv >>> 1];
        used += 4;
      }
    }
    member.role = role;
    members.push(member);
  }
  return members;
}

function readExports(r) {
  const tagged = r.varint();
  const v2 = tagged & 1;
  const replace = !v2 || tagged & 2;
  const count = v2 ? Math.floor(tagged / 4) : Math.floor(tagged / 2);
  const exports = new Int32Array(count).fill(-1);
  if (count === 0) return exports;
  if (!replace) throw new Error("GOB: partial export-table patch in a snapshot tile");
  const bias = v2 ? 0 : 1;
  for (let i = 0; i < count; i++) exports[i] = r.varint() + bias - 1;
  return exports;
}

const BOTTOM = -2147483648, TOP = 2147483647;
/** A way's points past the map's north edge (85.05°N) back at it (#900): the GOB has them at
 *  its south edge (y -2^31, as C++ casts an out-of-range y), so a run of points at the south
 *  edge next to a point in the north goes to the north edge. (Antarctica's, south of the edge,
 *  there rightly: their neighbours are south too. goblin-rs tile.rs north_edge: the same.) */
export function northEdge(c) {
  const n = c.length / 2;
  for (let a = 0; a < n; ) {
    if (c[2 * a + 1] !== BOTTOM) { a++; continue; }
    let b = a;
    while (b + 1 < n && c[2 * (b + 1) + 1] === BOTTOM) b++;
    if ((a > 0 && c[2 * (a - 1) + 1] > 0) || (b + 1 < n && c[2 * (b + 1) + 1] > 0)) for (let k = a; k <= b; k++) c[2 * k + 1] = TOP;
    a = b + 1;
  }
  return c;
}
