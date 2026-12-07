// SPDX-License-Identifier: AGPL-3.0-only
// GOB archive structure: header, tile catalog, metadata (settings, tile
// index, global strings). Format as written by geodesk-gol (TesArchive,
// TileSaver, TileLoader).
//
// Layout:
//   header (64 bytes)
//   catalog: tileCount x { u32 tip, u32 size }, then u32 CRC32C
//   metadata: sealed chunk of metadataChunkSize bytes
//   tiles: sealed chunks, in catalog order

import { ByteReader, crc32c, unsealChunk } from "./bytes.js";
import { columnFromX, rowFromY, tileBounds } from "./mercator.js";

const MAGIC = 0xe0f6b060;
const HEADER_SIZE = 64;

const META = { PROPERTIES: 1, SETTINGS: 2, TILE_INDEX: 3, STRING_TABLE: 4, INDEXED_KEYS: 5 };

function hex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function parseHeader(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, HEADER_SIZE);
  const magic = dv.getUint32(0, true);
  if (magic !== MAGIC) throw new Error("GOB: not a Geo-Object Bundle (bad magic)");
  const major = dv.getUint16(4, true);
  const minor = dv.getUint16(6, true);
  if (major !== 2) throw new Error(`GOB: unsupported format version ${major}.${minor}`);
  // DateTime: int64 milliseconds since the Unix epoch.
  const ts = Number(dv.getBigInt64(40, true));
  return {
    version: `${major}.${minor}`,
    guid: hex(bytes.subarray(8, 24)),
    flags: dv.getUint32(24, true),
    tileCount: dv.getUint32(28, true),
    baseRevision: dv.getUint32(32, true),
    revision: dv.getUint32(36, true),
    timestamp: new Date(ts),
    metadataChunkSize: dv.getUint32(48, true),
  };
}

export function catalogSize(header) {
  return HEADER_SIZE + 8 * header.tileCount + 4;
}

// Returns Map tip -> { offset, size } into the archive.
export function parseCatalog(bytes, header, { verify = true } = {}) {
  const n = header.tileCount;
  const payload = HEADER_SIZE + 8 * n;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (verify && crc32c(bytes.subarray(0, payload)) !== dv.getUint32(payload, true)) {
    throw new Error("GOB: catalog checksum mismatch");
  }
  const tiles = new Map();
  let offset = catalogSize(header) + header.metadataChunkSize;
  for (let i = 0; i < n; i++) {
    const tip = dv.getUint32(HEADER_SIZE + 8 * i, true);
    const size = dv.getUint32(HEADER_SIZE + 8 * i + 4, true);
    tiles.set(tip, { offset, size });
    offset += size;
  }
  return { tiles, totalSize: offset };
}

export async function parseMetadata(sealed, opts) {
  const bytes = await unsealChunk(sealed, opts);
  const r = new ByteReader(bytes);
  const out = {};
  while (r.remaining > 0) {
    const type = r.u8();
    const size = r.varint();
    const body = bytes.subarray(r.p, r.p + size);
    r.p += size;
    switch (type) {
      case META.SETTINGS: {
        const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
        out.zoomLevels = dv.getUint16(0, true);
        break;
      }
      case META.TILE_INDEX:
        // Copy so it is 4-byte aligned.
        out.tileIndex = new Uint32Array(body.slice().buffer);
        break;
      case META.STRING_TABLE:
        out.strings = parseStringTable(body);
        break;
      case META.PROPERTIES:
        out.properties = body.slice();
        break;
      default:
        break;
    }
  }
  if (!out.tileIndex || !out.strings || out.zoomLevels === undefined) {
    throw new Error("GOB: metadata is missing required sections");
  }
  return out;
}

// u16 count, then ShortVarStrings. String #0 is the empty string.
function parseStringTable(bytes) {
  const count = bytes[0] | (bytes[1] << 8);
  const r = new ByteReader(bytes, 2);
  const strings = new Array(count);
  for (let i = 0; i < count; i++) strings[i] = r.shortString();
  return strings;
}

// Zoom levels present in the tile pyramid, as steps between levels.
function levelSteps(zoomLevels) {
  const levels = [];
  let z = zoomLevels >>> 1;
  let zoom = 0;
  while (z) {
    let step = 1;
    while (!(z & 1)) {
      z >>>= 1;
      step++;
    }
    zoom += step;
    levels.push({ zoom, step });
    z >>>= 1;
  }
  return levels;
}

function popcount32(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// Visit every tile in the pyramid that intersects `box` (GeoDesk units),
// parents before children. Calls fn({ tip, zoom, col, row, bounds }).
// Mirrors libgeodesk's TileIndexWalker.
export function walkTileIndex(index, zoomLevels, box, fn) {
  const levels = levelSteps(zoomLevels);

  const visit = (tip, zoom, col, row, depth) => {
    fn({ tip, zoom, col, row, bounds: tileBounds(zoom, col, row) });
    if (depth >= levels.length) return;
    const { zoom: childZoom, step } = levels[depth];
    const extent = 1 << step;
    const lo = index[tip + 1];
    const hi = step === 3 ? index[tip + 2] : 0;
    const first = tip + (step === 3 ? 3 : 2);
    const left = col << step;
    const top = row << step;
    const c0 = Math.max(columnFromX(box.minX, childZoom) - left, 0);
    const c1 = Math.min(columnFromX(box.maxX, childZoom) - left, extent - 1);
    const r0 = Math.max(rowFromY(box.maxY, childZoom) - top, 0);
    const r1 = Math.min(rowFromY(box.minY, childZoom) - top, extent - 1);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const n = (r << step) + c;
        const present = n < 32 ? (lo >>> n) & 1 : (hi >>> (n - 32)) & 1;
        if (!present) continue;
        // Entry number = count of set bits below n.
        const entry =
          n < 32
            ? popcount32(n === 0 ? 0 : lo << (32 - n) >>> 0)
            : popcount32(lo) + popcount32(n === 32 ? 0 : hi << (64 - n) >>> 0);
        let childTip = first + entry;
        const v = index[childTip];
        const hasChildren = (v & 3) === 1;
        if (hasChildren) childTip += ((v | 0) ^ 1) >> 2;
        const ccol = left + c;
        const crow = top + r;
        if (hasChildren) visit(childTip, childZoom, ccol, crow, depth + 1);
        else fn({ tip: childTip, zoom: childZoom, col: ccol, row: crow, bounds: tileBounds(childZoom, ccol, crow) });
      }
    }
  };
  visit(1, 0, 0, 0, 0);
}

// Every tile in the pyramid, keyed by tip.
export function allTiles(index, zoomLevels) {
  const world = { minX: -(2 ** 31), minY: -(2 ** 31), maxX: 2 ** 31 - 1, maxY: 2 ** 31 - 1 };
  const out = new Map();
  walkTileIndex(index, zoomLevels, world, (t) => out.set(t.tip, t));
  return out;
}
