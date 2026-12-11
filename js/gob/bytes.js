// SPDX-License-Identifier: AGPL-3.0-only
// Byte-level helpers for the GOB reader: varints, zigzag, short strings,
// CRC32C and raw-deflate decompression.
//
// 64-bit varints are decoded into JS Numbers. That is exact up to 2^53, which
// covers OSM IDs and GeoDesk coordinate deltas.

const utf8 = new TextDecoder("utf-8");

export class ByteReader {
  constructor(bytes, pos = 0) {
    this.buf = bytes;
    this.p = pos;
  }

  get remaining() {
    return this.buf.length - this.p;
  }

  u8() {
    if (this.p >= this.buf.length) throw new RangeError("GOB: read past end of buffer");
    return this.buf[this.p++];
  }

  // Unsigned varint, exact up to 2^53.
  varint() {
    const b = this.buf;
    let p = this.p;
    let byte = b[p++];
    if (byte < 0x80) {
      this.p = p;
      return byte;
    }
    let v = byte & 0x7f;
    let mul = 128;
    for (;;) {
      if (p >= b.length) throw new RangeError("GOB: truncated varint");
      byte = b[p++];
      v += (byte & 0x7f) * mul;
      if (byte < 0x80) break;
      mul *= 128;
    }
    this.p = p;
    return v;
  }

  // Zigzag-encoded signed varint.
  svarint() {
    return unzigzag(this.varint());
  }

  skipVarints(n) {
    const b = this.buf;
    let p = this.p;
    while (n > 0) {
      if (b[p++] < 0x80) n--;
    }
    this.p = p;
  }

  // ShortVarString: 1- or 2-byte length (7 bits, then 8 more), then UTF-8 bytes.
  shortString() {
    const b = this.buf;
    let len = b[this.p++];
    if (len & 0x80) len = (len & 0x7f) | (b[this.p++] << 7);
    const s = utf8.decode(b.subarray(this.p, this.p + len));
    this.p += len;
    return s;
  }
}

export function unzigzag(v) {
  // v is a non-negative Number; works beyond 32 bits.
  return v % 2 === 0 ? v / 2 : -(v + 1) / 2;
}

// Does a signed delta not fit in `bits` bits (two's complement)?
export function isWide(delta, bits) {
  const lim = 2 ** (bits - 1);
  return delta < -lim || delta >= lim;
}

// ---- CRC32C (Castagnoli) ----
// Slicing-by-16: sixteen 256-entry tables (16 KB, in one array: separate
// arrays were slower than slicing-by-8), so each step folds in 16
// bytes (read as four 32-bit words) with sixteen lookups instead of one
// lookup per byte. Table k is the CRC of a byte followed by k zero bytes.
// Reading words, not bytes, is what makes it fast in Chromium (about 4x the
// bytewise loop; reading bytes in eight-byte steps gains only 1.2x there).
let T = null; // table k at T[k * 256]
function makeCrcTable() {
  const t = new Int32Array(16 * 256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  for (let i = 0; i < 256; i++) {
    for (let k = 1; k < 16; k++) {
      const prev = t[(k - 1) * 256 + i];
      t[k * 256 + i] = (prev >>> 8) ^ t[prev & 0xff];
    }
  }
  return t;
}
// Int32Array reads in host byte order; the word path assumes little-endian.
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export function crc32c(bytes) {
  const t = (T ||= makeCrcTable());
  const n = bytes.length;
  let c = -1;
  let i = 0;
  if (LITTLE_ENDIAN) {
    // Bytewise up to a 4-byte boundary, then 16 bytes at a time as words.
    while (i < n && (bytes.byteOffset + i) & 3) c = t[(c ^ bytes[i++]) & 0xff] ^ (c >>> 8);
    const nw = ((n - i) >>> 4) << 2;
    const w = nw ? new Int32Array(bytes.buffer, bytes.byteOffset + i, nw) : null;
    for (let j = 0; j < nw; j += 4) {
      c ^= w[j];
      const d = w[j + 1];
      const e = w[j + 2];
      const f = w[j + 3];
      c =
        t[3840 + (c & 0xff)] ^ t[3584 + ((c >>> 8) & 0xff)] ^ t[3328 + ((c >>> 16) & 0xff)] ^ t[3072 + (c >>> 24)] ^
        t[2816 + (d & 0xff)] ^ t[2560 + ((d >>> 8) & 0xff)] ^ t[2304 + ((d >>> 16) & 0xff)] ^ t[2048 + (d >>> 24)] ^
        t[1792 + (e & 0xff)] ^ t[1536 + ((e >>> 8) & 0xff)] ^ t[1280 + ((e >>> 16) & 0xff)] ^ t[1024 + (e >>> 24)] ^
        t[768 + (f & 0xff)] ^ t[512 + ((f >>> 8) & 0xff)] ^ t[256 + ((f >>> 16) & 0xff)] ^ t[f >>> 24];
    }
    i += nw * 4;
  }
  for (; i < n; i++) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// A "sealed chunk": u32 uncompressed size, u32 CRC32C of the uncompressed
// data, then raw DEFLATE.
export async function unsealChunk(bytes, { verify = true } = {}) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = dv.getUint32(0, true);
  const checksum = dv.getUint32(4, true);
  const out = await inflateRaw(bytes.subarray(8));
  if (out.length !== size) throw new Error(`GOB: chunk inflated to ${out.length} bytes, expected ${size}`);
  if (verify && crc32c(out) !== checksum) throw new Error("GOB: chunk checksum mismatch");
  return out;
}
