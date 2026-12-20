// SPDX-License-Identifier: AGPL-3.0-only
// The by-kind copy's root (tools/goblin/kindspieces.mjs, #506) in binary (#584): its parts'
// starts and its top refs, the most of kinds.root.json (on the planet 31 of its 40 kB,
// gzipped), as unsigned LEB128 varints (signed ones zigzagged); the rest as JSON before
// them. Gzipped, kinds.root.bin:
//   the JSON's length and the JSON (version, keys, file, count, ends: all but parts, refs
//   and lengths; and big, the few top refs' big refs that have them, by the ref's place
//   in refs), the parts' starts (how many, the most one is from the one before, then
//   each's distance from the one before short of that: parts are filled to about
//   PART_MAX, so these are small), the top
//   refs (how many, then each: its box's corners in 1e-5° from the one before's, its at
//   from the one before's end, its length, level, base and dirBase, and its names' first
//   from the one before's last and how many after), and each piece's length.
// A top ref as the root has it: [box, at, length, null (its summary, in its piece), level,
// big, base, dirBase, [first, last] of the names].

const zig = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
const unzig = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
const Q = 1e5;

/** Whether a root (kinds.root.json's object) can be written so: its refs as above. */
export const binaryRoot = (root) => Array.isArray(root.parts) && root.parts.every((p) => typeof p === "number") && root.refs.every((r) => r.length === 9 && r[3] === null && Array.isArray(r[5]) && r[0].every((v) => Number.isInteger(Math.round(v * Q)) && Math.abs(Math.round(v * Q) - v * Q) < 1e-6));

/** kinds.root.json's object -> its bytes, before gzip. */
export function encodeRoot(root) {
  if (!binaryRoot(root)) throw new Error("kinds root: not one binary can say");
  const out = [];
  const put = (n) => {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`kinds root: not a size: ${n}`);
    for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) | 128);
    out.push(n);
  };
  const { parts, refs, lengths, ...rest } = root;
  const big = Object.fromEntries(refs.flatMap((r, i) => (r[5].length ? [[i, r[5]]] : [])));
  const json = new TextEncoder().encode(JSON.stringify(Object.keys(big).length ? { ...rest, big } : rest));
  put(json.length);
  out.push(...json);
  const gaps = parts.map((s, i) => s - (i ? parts[i - 1] : 0)), most = Math.max(0, ...gaps);
  put(parts.length); put(most);
  for (const g of gaps) put(most - g);
  put(refs.length);
  let box = [0, 0, 0, 0], end = 0, last = 0;
  for (const [b, at, length, , level, , base, dirBase, [lo, hi]] of refs) {
    const q = b.map((v) => Math.round(v * Q));
    q.forEach((v, k) => put(zig(v - box[k])));
    box = q;
    put(zig(at - end)); put(length); put(level); put(base); put(dirBase);
    end = at + length;
    put(zig(lo - last)); put(hi - lo);
    last = hi;
  }
  put(lengths.length);
  for (const n of lengths) put(n);
  return Uint8Array.from(out);
}

/** Its bytes (gunzipped) -> kinds.root.json's object, as encodeRoot took it. */
export function decodeRoot(bytes) {
  let at = 0;
  const get = () => {
    let n = 0, m = 1, b;
    do { b = bytes[at++]; n += (b & 127) * m; m *= 128; } while (b & 128);
    return n;
  };
  const n = get();
  const { big = {}, ...rest } = JSON.parse(new TextDecoder().decode(bytes.subarray(at, at + n)));
  at += n;
  const parts = [];
  for (let k = get(), most = get(), s = 0; k > 0; k--) parts.push((s += most - get()));
  const refs = [];
  let box = [0, 0, 0, 0], end = 0, last = 0;
  for (let k = get(); k > 0; k--) {
    box = box.map((v) => v + unzig(get()));
    const r0 = end + unzig(get()), length = get(), level = get(), base = get(), dirBase = get();
    end = r0 + length;
    const lo = last + unzig(get()), hi = lo + get();
    last = hi;
    refs.push([box.map((v) => v / Q), r0, length, null, level, big[refs.length] || [], base, dirBase, [lo, hi]]);
  }
  const lengths = [];
  for (let k = get(); k > 0; k--) lengths.push(get());
  if (at !== bytes.length) throw new Error("kinds root: bytes left over");
  return { ...rest, parts, refs, lengths };
}
