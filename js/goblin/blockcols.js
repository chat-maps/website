// SPDX-License-Identifier: AGPL-3.0-only
// A name index's block by columns (names-10, #1152), back to its text: a line a row, fields
// between tabs, as names-9's blocks are. tools/goblin-rs/src/blockcols.rs writes it, and says how.
const TEXT = 0, NUMS = 1, FROM_X = 2, FROM_Y = 3, IDS = 4, TOWNS = 5, NAMES = 6, NUMBERS = 7;
const DELTA = 16, TOWN_IDS = 72;
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

const zag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
const titled = (k) => k.replace(/(^| )([^ ])/gu, (m, a, b) => a + b.toUpperCase());
/** A town's id's cell's middle, in the map's cells: its number's 72nd, the bits of its z15
 *  cell's column and row by turns. */
function townAt(n) {
  const c = Math.floor(n / TOWN_IDS);
  let x = 0, y = 0;
  for (let i = 0; i < 15; i++) { x |= ((c >> (2 * i)) & 1) << i; y |= ((c >> (2 * i + 1)) & 1) << i; }
  return [x * 2048 - 2 ** 25 + 1024, 2 ** 25 - y * 2048 - 1024];
}

/** A block's text, of its bytes (decompressed). */
export function blockText(b) {
  if (b[0] === 0) return utf8.decode(b.subarray(1));
  let at = 0;
  const bad = () => new Error("names: a block that isn't one");
  const varint = () => {
    for (let n = 0, m = 1; ; m *= 128) {
      if (at >= b.length) throw bad();
      const v = b[at++];
      n += (v & 127) * m;
      if (v < 128) return n;
    }
  };
  const bytes = (n) => { if (at + n > b.length) throw bad(); return b.subarray(at, (at += n)); };
  const text = () => utf8.decode(bytes(varint())).split("\n");
  const list = (n) => {
    const how = b[at++], w = how & 15, out = new Array(n).fill(0);
    if (at + w * n > b.length) throw bad();
    for (let p = 0; p < w; p++) for (let i = 0; i < n; i++) out[i] = out[i] * 256 + b[at++];
    if (how & DELTA) for (let i = 0, last = 0; i < n; i++) out[i] = last += zag(out[i]);
    return out;
  };
  // (less: each value's from what, its town's x or y.)
  const nums = (n, less) => {
    const v = list(n), odd = text();
    for (let i = 0, o = 0; i < n; i++) v[i] = v[i] === 0 ? odd[o++] : String(zag(v[i] - 1) + (less ? less[i] : 0));
    return v;
  };
  const ids = (n) => {
    const of = bytes(n), many = [0, 0, 0, 0], next = [0, 0, 0, 0];
    for (const t of of) many[t]++;
    const by = [list(many[0]), list(many[1]), list(many[2]), text()];
    return Array.from(of, (t) => (t < 3 ? "nwr"[t] + by[t][next[t]++].toString(36) : by[3][next[3]++]));
  };
  const n = varint(), width = varint(), cols = new Array(width);
  let xs = null, ys = null;
  for (let f = 0; f < width; f++) {
    const i = b[at++], how = b[at++];
    if (how === TEXT) cols[i] = text();
    else if (how === NUMS) cols[i] = nums(n);
    else if (how === FROM_X) cols[i] = nums(n, xs);
    else if (how === FROM_Y) cols[i] = nums(n, ys);
    else if (how === IDS) cols[i] = ids(n);
    else if (how === TOWNS) {
      const each = list(varint()), places = list(n), odd = text();
      const wheres = each.map((t) => (t ? townAt(t - 1) : [0, 0]));
      let o = 0;
      const said = each.map((t) => (t ? (t - 1).toString(36) : odd[o++]));
      cols[i] = places.map((p) => said[p]);
      xs = places.map((p) => wheres[p][0]);
      ys = places.map((p) => wheres[p][1]);
    } else if (how === NAMES) {
      const v = text(), shared = cols[0], rest = cols[1];
      for (let r = 0, key = ""; r < n; r++) {
        key = key.slice(0, +shared[r]) + rest[r];
        const c = v[r].charCodeAt(0);
        if (c !== 1 && c !== 2) continue;
        const k = key.slice(key.indexOf("|", key.indexOf("~") + 1) + 1 || key.indexOf("~") + 1);
        v[r] = c === 1 ? v[r].slice(1) + titled(k) : titled(k.split(" ", v[r].charCodeAt(1) - 32).join(" "));
      }
      cols[i] = v;
    } else if (how === NUMBERS) {
      const many = list(n), all = many.reduce((a, c) => a + c, 0), [a, x, y] = [nums(all), nums(all), nums(all)], id = ids(all);
      let o = 0;
      cols[i] = many.map((c) => { let s = ""; for (const end = o + c; o < end; o++) s += `${s && " "}${a[o]},${x[o]},${y[o]},${id[o]}`; return s; });
    } else throw bad();
  }
  let out = "";
  for (let r = 0; r < n; r++) {
    if (r) out += "\n";
    for (let i = 0; i < width; i++) out += i ? `\t${cols[i][r]}` : cols[i][r];
  }
  return out;
}
