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
let crcTable = null;
function makeCrcTable() {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
}

export function crc32c(bytes) {
  if (!crcTable) crcTable = makeCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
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
