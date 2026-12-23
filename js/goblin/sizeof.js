// About how many bytes a value holds in memory (#827: the index's cache, capped by bytes, not
// entries): bytes and typed arrays as they are, strings two bytes a character, objects and
// arrays by what's in them plus a little for each. A long array or a big object by a sample of
// what it holds, so a tile's records, thousands of them, cost a few hundred visits, not a walk
// of every coordinate. An estimate, to keep the cache near its cap, not a count.
const SAMPLE = 24;

export function sizeOf(v, depth = 0) {
  if (v == null || typeof v === "boolean" || typeof v === "number") return 8;
  if (typeof v === "string") return 16 + 2 * v.length;
  if (typeof v === "bigint") return 16;
  if (ArrayBuffer.isView(v)) return 64 + v.byteLength;
  if (v instanceof ArrayBuffer) return 64 + v.byteLength;
  if (typeof v !== "object" || depth > 8) return 32;
  if (Array.isArray(v)) return 16 + 8 * v.length + sampled(v.length, (i) => sizeOf(v[i], depth + 1));
  if (v instanceof Map) {
    const es = [...v.entries()];
    return 64 + sampled(es.length, (i) => 40 + sizeOf(es[i][0], depth + 1) + sizeOf(es[i][1], depth + 1));
  }
  if (v instanceof Set) {
    const es = [...v];
    return 64 + sampled(es.length, (i) => 24 + sizeOf(es[i], depth + 1));
  }
  const ks = Object.keys(v);
  return 32 + sampled(ks.length, (i) => 8 + sizeOf(v[ks[i]], depth + 1));
}

// Of n things, the sum of size(i): all of them if few, else SAMPLE of them spread evenly,
// scaled up.
function sampled(n, size) {
  if (n <= SAMPLE) { let s = 0; for (let i = 0; i < n; i++) s += size(i); return s; }
  let s = 0;
  for (let j = 0; j < SAMPLE; j++) s += size(Math.floor((j * n) / SAMPLE));
  return Math.round((s * n) / SAMPLE);
}
