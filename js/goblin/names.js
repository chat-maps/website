// A sidecar's name index (tools/goblin/names.mjs, #334): sorted keys in gzipped
// blocks, read by byte range, so a name or an address is found by reading a block or
// two, not the tiles. What the build and the reader share, and the reader.
import { norm } from "../core/filters.js";

// What a row holds after its key, in order.
// flags: 1 known to Wikidata, 2 a place pins suggest; area: log2 of its box's m² (0: a point);
// addr: its house number and street ("1 Austin Terrace"), which tells places of a name apart.
export const NAME_FIELDS = ["name", "also", "kind", "flags", "area", "addr", "x", "y"];
export const ADDR_FIELDS = ["number", "street", "city", "x", "y"];
export const BLOCK = 8000; // a block's rows, in characters before gzip
export const PAGE = 128; // blocks a page lists
// The tag that says what a place is (the first of these it has).
export const KIND_KEYS = ["amenity", "shop", "tourism", "leisure", "historic", "boundary", "railway", "aeroway", "natural", "water", "waterway", "landuse", "office", "craft", "healthcare", "place", "public_transport", "highway", "man_made", "building"];
const CJK = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
let segmenter = null;

/** A name's keys: from each of its words on ("egg fountain", "fountain"); text
 *  written without spaces from each word Intl.Segmenter finds in it. */
export function nameKeys(v) {
  const t = norm(v).trim();
  if (!t) return [];
  const out = new Set();
  if (CJK.test(t) && typeof Intl?.Segmenter === "function") {
    segmenter ||= new Intl.Segmenter("ja", { granularity: "word" });
    for (const g of segmenter.segment(t)) if (g.isWordLike) out.add(t.slice(g.index).trim());
  } else {
    const ws = t.split(" ");
    ws.forEach((_, i) => out.add(ws.slice(i).join(" ")));
  }
  return [...out];
}

/** A street as an address key has it ("Dekay St." → "dekay st"). */
export const plainStreet = (s) => norm(s).trim();

/** The z8 map cell (~110 km in Ontario) of a point, as the top table keys it: "70/93". */
export function cellOf([lng, lat], zoom = 8) {
  const n = 2 ** zoom, r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)));
  return `${x}/${y}`;
}

/** The cells a box covers ([w, s, e, n]), at most `max` of them, those nearest `near` first. */
export function cellsOf([w, s, e, n], near, max = 4) {
  const cells = new Map();
  const steps = 8;
  for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) {
    const p = [w + ((e - w) * i) / steps, s + ((n - s) * j) / steps];
    const c = cellOf(p);
    const d = Math.hypot(p[0] - near[0], p[1] - near[1]);
    if (!cells.has(c) || cells.get(c) > d) cells.set(c, d);
  }
  return [...cells].sort((a, b) => a[1] - b[1]).slice(0, max).map(([c]) => c);
}

/**
 * The index at `base` (a folder with index.json): search(table, prefix) reads the
 * rows whose key starts with `prefix`, at most `maxBlocks` blocks of them (`more`:
 * there were more). `traffic` adds up what was read: { bytes, requests }.
 */
export async function openNames(base, { fetch: fetchFn = globalThis.fetch } = {}) {
  const res = await fetchFn(`${base}/index.json`);
  if (!res.ok) throw new Error(`names: ${base}/index.json: HTTP ${res.status}`);
  const index = await res.json();
  if (index.format !== "names-1") throw new Error(`names: ${base}: unknown format ${index.format}`);
  const traffic = { bytes: 0, requests: 0 };
  const cache = new Map();
  const gunzip = async (bytes) => new Response(new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"))).text();
  // `length` bytes at `offset` of a table, from the part that holds them.
  const read = (t, offset, length) => {
    let part = t.parts[0];
    for (const p of t.parts) if (p.start <= offset) part = p;
    const file = part.file, at = offset - part.start;
    const key = `${file}|${at}`;
    if (!cache.has(key)) {
      const p = (async () => {
        const r = await fetchFn(`${base}/${file}?r=${at}-${length}`, { headers: { Range: `bytes=${at}-${at + length - 1}` } });
        if (r.status !== 206) throw new Error(`names: ${file}: HTTP ${r.status}`);
        const bytes = new Uint8Array(await r.arrayBuffer());
        traffic.bytes += bytes.length; traffic.requests++;
        return bytes;
      })();
      p.catch(() => cache.delete(key));
      cache.set(key, p);
    }
    return cache.get(key);
  };
  // The entries of a sorted list ([first key, offset, length]) that can hold keys starting
  // with p: from the last that starts before p (those starting with p itself may follow
  // one that ends with p's rows), to the last starting before p's last possible key.
  const span = (list, p) => {
    const last = (test) => { let lo = 0, hi = list.length - 1, at = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (test(list[m][0])) { at = m; lo = m + 1; } else hi = m - 1; } return at; };
    return list.slice(last((k) => k < p), last((k) => k < `${p}￿`) + 1);
  };
  const pages = new Map();
  const pageOf = (t, [, offset, length]) => {
    const key = `${t.parts[0].file}|${offset}`;
    if (!pages.has(key)) pages.set(key, read(t, offset, length).then(async (b) => JSON.parse(await gunzip(b))));
    return pages.get(key);
  };
  const rowsOf = async (t, block, fields) => {
    const text = await gunzip(await read(t, block[1], block[2]));
    let prev = "";
    return text.split("\n").map((line) => {
      const t1 = line.indexOf("\t");
      const shared = +line.slice(0, t1);
      const f = line.slice(t1 + 1).split("\t");
      const key = prev.slice(0, shared) + f[0];
      prev = key;
      return Object.fromEntries([["key", key], ...fields.map((k, i) => [k, f[i + 1]])]);
    });
  };
  async function search(table, prefix, { maxBlocks = 64 } = {}) {
    const t = index.tables[table];
    if (!t) return { rows: [], more: false };
    const fields = table === "addr" ? ADDR_FIELDS : NAME_FIELDS;
    const blocks = (await Promise.all(span(t.pages, prefix).map((pg) => pageOf(t, pg)))).flatMap((bs) => span(bs, prefix));
    const more = blocks.length > maxBlocks;
    const rows = (await Promise.all(blocks.slice(0, maxBlocks).map((b) => rowsOf(t, b, fields)))).flat().filter((r) => r.key.startsWith(prefix));
    return { rows, more };
  }
  return { index, search, traffic };
}

/** A names row as a feature for js/core/pins.js: its names, kind and address, at its
 *  point, or as a square of its size round it (so js/core/pins.js weighs a campus over a
 *  building, and takes a neighbourhood's outline and its point for one place). */
export function nameFeature(r) {
  const [k, v] = r.kind ? [r.kind.slice(0, r.kind.indexOf("=")), r.kind.slice(r.kind.indexOf("=") + 1)] : [];
  const sp = r.addr ? r.addr.indexOf(" ") : -1;
  const address = sp > 0 ? { "addr:housenumber": r.addr.slice(0, sp), "addr:street": r.addr.slice(sp + 1) } : {};
  const properties = { name: r.name, ...(r.also ? { alt_name: r.also } : {}), ...(k ? { [k]: v } : {}), ...(+r.flags & 1 ? { wikidata: "Q" } : {}), ...address };
  const x = +r.x / 1e5, y = +r.y / 1e5;
  if (!+r.area) return { type: "Feature", properties, geometry: { type: "Point", coordinates: [x, y] } };
  const half = Math.sqrt(2 ** +r.area) / 2, dy = half / 110540, dx = half / (111320 * Math.cos((y * Math.PI) / 180));
  return { type: "Feature", properties, geometry: { type: "Polygon", coordinates: [[[x - dx, y - dy], [x + dx, y - dy], [x + dx, y + dy], [x - dx, y + dy], [x - dx, y - dy]]] } };
}

/** An addr row as a feature for js/core/pins.js addressMatches. */
export function addressFeature(r) {
  return { type: "Feature", properties: { "addr:housenumber": r.number, "addr:street": r.street, ...(r.city ? { "addr:city": r.city } : {}) }, geometry: { type: "Point", coordinates: [+r.x / 1e5, +r.y / 1e5] } };
}
