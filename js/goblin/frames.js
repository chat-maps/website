// A piece's zstd frames, one after another (#930: a tile's head is two, its huge shapes' list
// written apart). The decoders here read one frame at a time, so each is found by its own
// header and blocks (RFC 8878): the bytes of each, in order.

/** The frames in `bytes` (zstd's, back to back; skippable ones left out), each a subarray. */
export function zstdFrames(bytes) {
  const out = [];
  let at = 0;
  const u32 = (i) => (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) throw new Error("zstd: a frame cut short");
    const magic = u32(at);
    // (A skippable frame: 0x184D2A5?, its length after.)
    if ((magic & 0xfffffff0) === 0x184d2a50) { at += 8 + u32(at + 4); continue; }
    if (magic !== 0xfd2fb528) throw new Error("zstd: not a frame");
    const start = at, d = bytes[at + 4];
    const fcs = d >> 6, single = (d >> 5) & 1, checksum = (d >> 2) & 1, dict = d & 3;
    at += 5 + (single ? 0 : 1) + [0, 1, 2, 4][dict] + [single, 2, 4, 8][fcs];
    for (;;) {
      if (at + 3 > bytes.length) throw new Error("zstd: a frame cut short");
      const h = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
      const last = h & 1, type = (h >> 1) & 3, size = h >>> 3;
      at += 3 + (type === 1 ? 1 : size); // (an RLE block: one byte, repeated)
      if (last) break;
    }
    if (checksum) at += 4;
    if (at > bytes.length) throw new Error("zstd: a frame cut short");
    out.push(bytes.subarray(start, at));
  }
  return out;
}

// A huge line's pieces' records (#961, goblin-rs themed line_pieces), each its lines and
// where they were ("@at": runs of their indices, "0-120 900"): the shape, each line back in
// its place. (A piece without "@at", an older build's: in turn.)
export function joinPieces(recs, tagOf = (r, k) => r.tags?.[k]) {
  const out = [];
  let next = 0;
  for (const r of recs) {
    const g = r.g, ls = !g ? [] : g.type === "LineString" ? [g.coordinates] : g.coordinates;
    const at = tagOf(r, "@at");
    const ix = at ? String(at).split(" ").flatMap((run) => { const [a, b = a] = run.split("-").map(Number); return Array.from({ length: b - a + 1 }, (_, k) => a + k); }) : ls.map(() => next++);
    ls.forEach((l, k) => { out[ix[k]] = l; });
  }
  return { type: "MultiLineString", coordinates: out.filter(Boolean) };
}
