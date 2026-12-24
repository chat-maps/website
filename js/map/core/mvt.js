// Mapbox Vector Tiles (the basemap's OpenFreeMap tiles): just enough of the
// format to read a layer's lines and their properties, in the tile's own
// units (0 to extent across; lines may run past the edges, into the tile's
// buffer). Spec: https://github.com/mapbox/vector-tile-spec (version 2).

// Protocol buffers: a varint, a length-delimited run, or a fixed 32/64 bits.
class Reader {
  constructor(bytes) { this.b = bytes; this.pos = 0; }
  varint() {
    let v = 0, shift = 0, byte;
    do {
      byte = this.b[this.pos++];
      v += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    return v;
  }
  // A field's start: [number, wire type].
  key() { const k = this.varint(); return [Math.floor(k / 8), k & 7]; }
  bytes() { const n = this.varint(); const out = this.b.subarray(this.pos, this.pos + n); this.pos += n; return out; }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.pos += this.varint();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`mvt: unknown wire type ${wire}`);
  }
  // Varints packed in one length-delimited field.
  packed() { const end = this.varint() + this.pos, out = []; while (this.pos < end) out.push(this.varint()); return out; }
}

const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
const text = new TextDecoder();

// A value: string, float, double, int, uint, sint or bool.
function value(bytes) {
  const r = new Reader(bytes);
  let v = null;
  while (r.pos < bytes.length) {
    const [f, w] = r.key();
    if (f === 1) v = text.decode(r.bytes());
    else if (f === 2) { v = new DataView(r.b.buffer, r.b.byteOffset + r.pos, 4).getFloat32(0, true); r.pos += 4; }
    else if (f === 3) { v = new DataView(r.b.buffer, r.b.byteOffset + r.pos, 8).getFloat64(0, true); r.pos += 8; }
    else if (f === 4 || f === 5) v = r.varint();
    else if (f === 6) v = zigzag(r.varint());
    else if (f === 7) v = Boolean(r.varint());
    else r.skip(w);
  }
  return v;
}

/** A feature's geometry commands as lines (or rings) of [x, y]. */
export function geometryLines(cmds) {
  const out = [];
  let x = 0, y = 0, line = null;
  for (let i = 0; i < cmds.length;) {
    const c = cmds[i++], id = c & 7, n = c >> 3;
    if (id === 7) { if (line?.length) line.push(line[0]); continue; } // ClosePath
    for (let k = 0; k < n; k++) {
      x += zigzag(cmds[i++]);
      y += zigzag(cmds[i++]);
      if (id === 1) out.push((line = [[x, y]]));
      else line.push([x, y]);
    }
  }
  return out;
}

/**
 * The tile's layers by name: { extent, features: [{ id (if it has one), type (1 point,
 * 2 line, 3 polygon), properties, geometry (commands; geometryLines reads them) }] }.
 * Only the layers in `only` (names), if given.
 */
export function decodeTile(bytes, only = null) {
  const r = new Reader(bytes);
  const layers = {};
  while (r.pos < bytes.length) {
    const [f, w] = r.key();
    if (f !== 3) { r.skip(w); continue; }
    const lr = new Reader(r.bytes());
    const layer = { name: "", extent: 4096, keys: [], values: [], raw: [] };
    while (lr.pos < lr.b.length) {
      const [lf, lw] = lr.key();
      if (lf === 1) layer.name = text.decode(lr.bytes());
      else if (lf === 2) layer.raw.push(lr.bytes());
      else if (lf === 3) layer.keys.push(text.decode(lr.bytes()));
      else if (lf === 4) layer.values.push(value(lr.bytes()));
      else if (lf === 5) layer.extent = lr.varint();
      else lr.skip(lw);
    }
    if (only && !only.includes(layer.name)) continue;
    layers[layer.name] = {
      extent: layer.extent,
      features: layer.raw.map((fb) => {
        const fr = new Reader(fb);
        const feat = { type: 0, properties: {}, geometry: [] };
        while (fr.pos < fb.length) {
          const [ff, fw] = fr.key();
          if (ff === 1) feat.id = fr.varint();
          else if (ff === 2) { const t = fr.packed(); for (let i = 0; i + 1 < t.length; i += 2) feat.properties[layer.keys[t[i]]] = layer.values[t[i + 1]]; }
          else if (ff === 3) feat.type = fr.varint();
          else if (ff === 4) feat.geometry = fr.packed();
          else fr.skip(fw);
        }
        return feat;
      }),
    };
  }
  return layers;
}
