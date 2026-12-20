// The name index's QRank by cell (#596, goblin-rs names write_qrank_cells): qrank.bin, in
// gzipped blocks of [cell delta, id delta, rank] varints, each block listed in index.json's
// qrank ([first cell, last cell, offset, bytes, entries]). A cell is z10's x * 2^10 + y.
// For region cuts (tools/goblin/region.mjs) and pois' popularity (js/sql/reader.js).
import { cellOf } from "./names.js";

const gunzip = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());

/** The ranks (Wikidata id number -> rank, the names table's popularity) of the index's
 *  entries in `bbox`, read by range: only the blocks over its columns. `qrank`: its
 *  index.json's. `blocks`: a Map to keep decoded blocks in, by offset, for the next. */
export async function qrankIn(base, qrank, bbox, { fetch: fetchFn = globalThis.fetch, blocks = null } = {}) {
  const z = qrank.zoom, xy = (p) => cellOf(p, z).split("/").map(Number);
  const [x0, y1] = xy([bbox[0], bbox[1]]), [x1, y0] = xy([bbox[2], bbox[3]]);
  const key = (x, y) => x * 2 ** z + y;
  const ranks = new Map();
  for (const [first, last, offset, bytes] of qrank.blocks) {
    let meets = false;
    for (let x = Math.max(x0, Math.floor(first / 2 ** z)); x <= Math.min(x1, Math.floor(last / 2 ** z)) && !meets; x++) meets = key(x, y0) <= last && key(x, y1) >= first;
    if (!meets) continue;
    let b = blocks?.get(offset);
    if (!b) {
      const res = await fetchFn(`${base}/${qrank.file}`, { headers: { Range: `bytes=${offset}-${offset + bytes - 1}` } });
      if (!res.ok) throw new Error(`qrank: ${base}/${qrank.file}: HTTP ${res.status}`);
      b = await gunzip(new Uint8Array(await res.arrayBuffer()));
      blocks?.set(offset, b);
    }
    let at = 0;
    const get = () => { let n = 0, m = 1, c; do { c = b[at++]; n += (c & 127) * m; m *= 128; } while (c & 128); return n; };
    let cell = 0, id = 0;
    while (at < b.length) {
      const dc = get();
      if (dc) id = 0;
      cell += dc; id += get();
      const rank = b[at++];
      const x = Math.floor(cell / 2 ** z), y = cell % 2 ** z;
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) ranks.set(id, Math.max(rank, ranks.get(id) || 0));
    }
  }
  return ranks;
}
