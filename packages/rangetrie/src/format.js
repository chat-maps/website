// Shared by the builder and the reader. See README.md, "File format".
export const MAGIC = [0x52, 0x54, 0x52, 0x49]; // "RTRI"
export const VERSION = 3; // 2: path-compressed child labels; 3: a directory of the blocks with children
export const READS = [2, 3]; // the versions the reader reads
export const HEADER_BYTES = 24;
export const BLOCK_PREFIX_BYTES = 7; // flags (1) + first child's offset (6)
export const FLAG_LEAF = 1;
export const FLAG_EXACT = 1; // a directory entry: some keys are exactly the block's prefix

export function readU48(b, at) {
  return (b[at] * 2 ** 40) + (b[at + 1] * 2 ** 32) + ((b[at + 2] << 24) >>> 0) + (b[at + 3] << 16) + (b[at + 4] << 8) + b[at + 5];
}

export function writeU48(b, at, n) {
  const hi = Math.floor(n / 2 ** 32);
  const lo = n >>> 0;
  b[at] = hi >>> 8; b[at + 1] = hi & 0xff;
  b[at + 2] = lo >>> 24; b[at + 3] = (lo >>> 16) & 0xff; b[at + 4] = (lo >>> 8) & 0xff; b[at + 5] = lo & 0xff;
}
