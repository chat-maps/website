// Just enough FlatGeobuf (https://flatgeobuf.org) for the boundary file
// (issue #67): its header, where its features are, and one feature as
// GeoJSON. The flatgeobuf library (its dist/flatgeobuf-geojson.min.js) reads
// by box; the boundary file is read by id, one feature at a known byte range.

const MAGIC = [0x66, 0x67, 0x62]; // "fgb"
const NODE_ITEM_BYTES = 40;
const utf8 = new TextDecoder();

// FlatBuffers tables: little-endian, offsets relative to where they're read.
const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
function table(b, dv, pos) {
  const vt = pos - dv.getInt32(pos, true);
  const vtSize = dv.getUint16(vt, true);
  const field = (i) => (4 + 2 * i < vtSize ? dv.getUint16(vt + 4 + 2 * i, true) : 0);
  const at = (i) => (field(i) ? pos + field(i) : 0);
  const ref = (p) => p + dv.getUint32(p, true);
  return {
    u8: (i, d = 0) => (at(i) ? dv.getUint8(at(i)) : d),
    u16: (i, d = 0) => (at(i) ? dv.getUint16(at(i), true) : d),
    u64: (i, d = 0) => (at(i) ? Number(dv.getBigUint64(at(i), true)) : d),
    str: (i) => (at(i) ? utf8.decode(b.subarray(ref(at(i)) + 4, ref(at(i)) + 4 + dv.getUint32(ref(at(i)), true))) : null),
    // A vector: its length and where its items start.
    vec: (i) => (at(i) ? { n: dv.getUint32(ref(at(i)), true), p: ref(at(i)) + 4 } : { n: 0, p: 0 }),
    table: (i) => (at(i) ? table(b, dv, ref(at(i))) : null),
    tableAt: (p) => table(b, dv, ref(p)),
  };
}

/** The packed R-tree's size in bytes, for `n` features (0: no index). */
export function indexBytes(n, nodeSize) {
  if (!nodeSize || !n) return 0;
  nodeSize = Math.min(Math.max(nodeSize, 2), 65535);
  let level = n;
  let nodes = n;
  do {
    level = Math.ceil(level / nodeSize);
    nodes += level;
  } while (level !== 1);
  return nodes * NODE_ITEM_BYTES;
}

/**
 * The header, from the file's first bytes (enough to hold it: `need` says
 * how many when not). `featuresStart`: where the first feature is.
 */
export function readHeader(bytes) {
  if (MAGIC.some((m, i) => bytes[i] !== m)) throw new Error("not a FlatGeobuf file");
  const dv = view(bytes);
  const size = dv.getUint32(8, true);
  if (bytes.length < 12 + size) return { need: 12 + size };
  const hb = bytes.subarray(12, 12 + size);
  const h = table(hb, view(hb), view(hb).getUint32(0, true));
  const columns = [];
  const cs = h.vec(7);
  for (let k = 0; k < cs.n; k++) {
    const c = h.tableAt(cs.p + 4 * k);
    columns.push({ name: c.str(0), type: c.u8(1) });
  }
  const count = h.u64(8);
  const nodeSize = h.u16(9, 16);
  return { geometryType: h.u8(2), columns, count, nodeSize, featuresStart: 12 + size + indexBytes(count, nodeSize) };
}

// Column types (flatgeobuf's ColumnType) and their sizes; 0: length-prefixed.
const SIZE = [1, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8, 0, 0, 0, 0];

function readProps(bytes, columns, only) {
  const props = {};
  if (!bytes.length) return props;
  const dv = view(bytes);
  for (let p = 0; p < bytes.length; ) {
    const col = columns[dv.getUint16(p, true)];
    p += 2;
    const size = SIZE[col.type];
    let v;
    if (size === 0) {
      const n = dv.getUint32(p, true);
      v = col.type === 14 ? bytes.slice(p + 4, p + 4 + n) : utf8.decode(bytes.subarray(p + 4, p + 4 + n));
      p += 4 + n;
    } else {
      v = [() => dv.getInt8(p), () => dv.getUint8(p), () => !!dv.getUint8(p), () => dv.getInt16(p, true), () => dv.getUint16(p, true),
        () => dv.getInt32(p, true), () => dv.getUint32(p, true), () => Number(dv.getBigInt64(p, true)), () => Number(dv.getBigUint64(p, true)),
        () => dv.getFloat32(p, true), () => dv.getFloat64(p, true)][col.type]();
      p += size;
    }
    props[col.name] = v;
    if (only && col.name === only) break;
  }
  return props;
}

// A Geometry table as GeoJSON coordinates: polygons only need rings (ends
// mark where each ring stops, in points); points and lines likewise.
function geometryOf(g, type, dv) {
  type = g.u8(6) || type;
  if (type === 6 || type === 5 || type === 4) {
    const parts = g.vec(7);
    const inner = type - 3;
    const cs = [];
    for (let k = 0; k < parts.n; k++) cs.push(geometryOf(g.tableAt(parts.p + 4 * k), inner, dv).coordinates);
    if (!parts.n) {
      // A multi-geometry written flat: points (4) or one part's rings.
      const single = geometryOf(g, inner, dv).coordinates;
      return { type: ["", "", "", "", "MultiPoint", "MultiLineString", "MultiPolygon"][type], coordinates: type === 4 ? single : [single] };
    }
    return { type: ["", "", "", "", "MultiPoint", "MultiLineString", "MultiPolygon"][type], coordinates: cs };
  }
  const xy = g.vec(1);
  const pts = [];
  for (let k = 0; k < xy.n; k += 2) pts.push([dv.getFloat64(xy.p + 8 * k, true), dv.getFloat64(xy.p + 8 * k + 8, true)]);
  if (type === 1) return { type: "Point", coordinates: pts[0] };
  if (type === 2) return { type: "LineString", coordinates: pts };
  const ends = g.vec(0);
  const rings = [];
  if (!ends.n) rings.push(pts);
  for (let k = 0, start = 0; k < ends.n; k++) {
    const end = dv.getUint32(ends.p + 4 * k, true);
    rings.push(pts.slice(start, end));
    start = end;
  }
  return { type: type === 3 ? "Polygon" : "MultiLineString", coordinates: rings };
}

/**
 * One feature as GeoJSON, from its bytes (without the length in front):
 * `header` from readHeader.
 */
export function readFeature(bytes, header) {
  const dv = view(bytes);
  const f = table(bytes, dv, dv.getUint32(0, true));
  const pv = f.vec(1);
  const properties = readProps(bytes.subarray(pv.p, pv.p + pv.n), header.columns);
  const g = f.table(0);
  return { type: "Feature", properties, geometry: g ? geometryOf(g, header.geometryType, dv) : null };
}

/**
 * Each feature's id (its first column) and bytes in the file, in file order.
 * `read(offset, length)` gives the file's bytes; `size` its length.
 */
export function* featureOffsets(read, size) {
  let header = readHeader(read(0, Math.min(size, 65536)));
  if (header.need) header = readHeader(read(0, header.need));
  const first = header.columns[0]?.name;
  for (let p = header.featuresStart, k = 0; k < header.count && p < size; k++) {
    const length = view(read(p, 4)).getUint32(0, true);
    const bytes = read(p + 4, length);
    const dv = view(bytes);
    const f = table(bytes, dv, dv.getUint32(0, true));
    const pv = f.vec(1);
    const id = readProps(bytes.subarray(pv.p, pv.p + pv.n), header.columns, first)[first];
    yield { id, offset: p + 4, length };
    p += 4 + length;
  }
}
