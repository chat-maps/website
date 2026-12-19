// The by-kind copy's layout (tools/goblin/kinds.mjs): a kind's records, in spatial
// order, in blocks, and its directory, a tree of pieces over them; each ref summarized
// as head columns (js/goblin/columns.js).
import { headOf } from "../../js/goblin/themes.js";
import { columnsOf } from "../../js/goblin/columns.js";
import { KEYS } from "../../js/goblin/kinds.js";
import { endsAfter } from "../../js/goblin/names.js";

/** Morton code of a point, 16 bits a side: a kind's records in this order. */
export const morton = (x, y) => {
  const X = Math.floor(((x + 180) / 360) * 65535), Y = Math.floor(((y + 90) / 180) * 65535);
  let m = 0;
  for (let i = 15; i >= 0; i--) m = m * 4 + ((X >> i) & 1) * 2 + ((Y >> i) & 1);
  return m;
};
export const boxOf = (boxes) => boxes.reduce((b, x) => [Math.min(b[0], x[0]), Math.min(b[1], x[1]), Math.max(b[2], x[2]), Math.max(b[3], x[3])], [180, 90, -180, -90]);

/** What's under a ref, from its records' probes: [types, themes, { key: entries }]. */
export const summaryOf = (probes) => {
  let types = 0, themes = 0;
  for (const p of probes) { types |= p[2]; themes |= p[3]; }
  return [types, themes, Object.fromEntries(columnsOf({ probes }))];
};
/** Of several summaries, one: each key's entries together (and "without it", for those
 *  without the key). A key of more than cap values: "some value" for them all. */
export const merged = (list, cap) => {
  let types = 0, themes = 0;
  const keys = new Set();
  for (const [t, th, cols] of list) { types |= t; themes |= th; for (const k in cols) keys.add(k); }
  const cols = {};
  for (const k of [...keys].sort()) {
    const m = new Map();
    const add = (v, ty, th, nty = ty, nth = th) => {
      let e = m.get(v);
      if (!e) m.set(v, (e = [v, 0, 0, 0, 0]));
      e[1] |= ty; e[2] |= th; e[3] |= nty; e[4] |= nth;
    };
    for (const [t, th, c] of list) for (const e of Object.hasOwn(c, k) ? c[k] : [[null, t, th]]) add(...e);
    let entries = [...m.values()];
    if (entries.filter((e) => typeof e[0] === "string").length > cap) {
      const some = [true, 0, 0, 0, 0];
      entries = entries.filter((e) => { if (typeof e[0] !== "string" && e[0] !== true) return true; for (let i = 1; i < 5; i++) some[i] |= e[i]; return false; });
      entries.push(some);
    }
    cols[k] = entries.map((e) => (e[3] === e[1] && e[4] === e[2] ? e.slice(0, 3) : e));
  }
  return [types, themes, cols];
};

/** A summary as written: keys of the same entries (some value, or none: names, addresses)
 *  together, [types, themes, { key: entries }, [[keys, entries]]]. rest (kinds.json's,
 *  #442): the keys of no value but "some value" not written (but the kinds' keys,
 *  js/goblin/kinds.js KEYS, written even where it has none: a ref without one is passed
 *  over), and after, [..., rest
 *  entries], for every key it doesn't list: "some value" of all of theirs' bits, and none
 *  of any type. (A planet's kinds.json's refs list thousands of keys each, mostly rare
 *  ones of no value kept: most of its 9.5 MB.) */
export const compact = ([types, themes, cols0], rest = false) => {
  const cols = rest ? { ...cols0, ...Object.fromEntries(KEYS.filter((k) => !Object.hasOwn(cols0, k)).map((k) => [k, [[null, types, themes]]])) } : cols0;
  const same = new Map();
  const some = [true, 0, 0, 0, 0];
  let unlisted = false;
  for (const k in cols) {
    if (rest && !KEYS.includes(k) && cols[k].every((e) => typeof e[0] !== "string")) {
      unlisted = true;
      for (const [v, ty, th, nty = ty, nth = th] of cols[k]) if (v === true) { some[1] |= ty; some[2] |= th; some[3] |= nty; some[4] |= nth; }
      continue;
    }
    const s = JSON.stringify(cols[k]);
    if (!same.has(s)) same.set(s, []);
    same.get(s).push(k);
  }
  const own = {}, groups = [];
  for (const [s, keys] of same) if (keys.length > 1) groups.push([keys, JSON.parse(s)]); else own[keys[0]] = cols[keys[0]];
  if (!unlisted) return [types, themes, own, groups];
  const somes = some[1] ? [some[3] === some[1] && some[4] === some[2] ? some.slice(0, 3) : some] : [];
  return [types, themes, own, groups, [...somes, [null, types, themes]]];
};
const written = ([box, at, length, summary, level, big, ...base], rest = false) => [box, at, length, compact(summary, rest), level, big, ...base];

/** A tree over refs given in order (push(ref)), its pieces written as they fill: then
 *  finish(), its top, at most `root` refs. A level's pieces of about options.dir of JSON
 *  each (two refs at least: each level has fewer), a gzipped list of refs a level down.
 *  (A piece is written once its level is sure to be grouped: past root refs.) */
/** (extra(list): more for a piece's ref, after its own, from the refs in it.) */
export function treeWriter({ write, gz, stats = {}, options = OPTIONS, root = options.root, extra = null }) {
  const levels = []; // [{ refs, sizes, grouped }]
  const piece = async (n, list) => {
    const bytes = gz(JSON.stringify(list.map((r) => written(r))));
    stats.dirBytes = (stats.dirBytes || 0) + bytes.length;
    const level = 1 + Math.max(...list.map((r) => r[4]));
    await push(n + 1, [boxOf(list.map((r) => r[0])), await write(bytes), bytes.length, merged(list.map((r) => r[3]), options.cap), level, [], ...(extra ? extra(list) : [])]);
  };
  // The first piece of a level's refs, if full: how many refs.
  const full = (lv) => {
    let size = 0;
    for (let i = 0; i < lv.refs.length; i++) if ((size += lv.sizes[i]) >= options.dir && i >= 1) return i + 1;
    return 0;
  };
  const push = async (n, ref) => {
    const lv = (levels[n] ||= { refs: [], sizes: [], grouped: false });
    lv.refs.push(ref);
    lv.sizes.push(JSON.stringify(ref).length);
    if (lv.refs.length > root) lv.grouped = true;
    for (let k; lv.grouped && (k = full(lv)); ) await piece(n, lv.refs.splice(0, k), lv.sizes.splice(0, k));
  };
  return {
    push: (ref) => push(0, ref),
    async finish() {
      for (let n = 0; ; n++) {
        const lv = levels[n];
        if (!lv) return [];
        if (!lv.grouped) return lv.refs;
        // (The rest of a level grouped: in pieces, the last whatever's left.)
        for (let k; lv.refs.length; ) { k = full(lv) || lv.refs.length; await piece(n, lv.refs.splice(0, k), lv.sizes.splice(0, k)); }
      }
    },
  };
}
/** Refs (a level, in order) -> at most `root` of them, as treeWriter. */
export async function treeOf(refs, options) {
  const tree = treeWriter(options);
  for (const r of refs) await tree.push(r);
  return tree.finish();
}
export { written };

export const OPTIONS = {
  block: (Number(process.env.BLOCK_KB) || 128) * 1024, // (a block's raw JSON, about)
  cellBits: Number(process.env.CELL_BITS ?? 8),
  // Few levels of big pieces: a directory is read once a session, and each level is a
  // request (BC: 16 KB/4/64 took 189 requests for ski areas, these 127). The by-kind
  // copy's, smaller (#442: the planet's, 256 KB: Toronto's parks read 0.7 MB, not 16.6;
  // tools/goblin/kinds.mjs), the named areas' these.
  dir: (Number(process.env.DIR_KB) || 1024) * 1024, // (a directory piece's JSON, about)
  root: Number(process.env.ROOT) || 64,
  top: Number(process.env.TOP) || 4096, // (kinds.json's refs, at most)
  cap: Number(process.env.CAP) || 32,
  capBlock: Number(process.env.CAP_BLOCK) || 256,
};

/** A kind's writer: add(record, morton, box, big, weight) in Morton order, then
 *  finish(): its top refs ([bbox, at, length, summary, level, big], tools/goblin/kinds.mjs).
 *  block(records) -> { done }, once there's room for it: done, its [at, length, summary].
 *  write(bytes) -> its offset (a directory piece's), gz(string) -> bytes. */
export function kindWriter({ block, write, gz, stats = {}, options = OPTIONS }) {
  const { cellBits } = options;
  const tree = treeWriter({ write, gz, stats, options });
  const refs = []; // (its blocks being encoded, in order)
  let cur = [], w = 0;
  // (A block stays in one cell of the Morton grid, cellBits a side, 8 by default (~110 km
  // at Ontario's): a rare kind's few records in a province aren't one block, read for any
  // small box in it.)
  const cellOf = (m) => Math.floor(m / 4 ** (16 - cellBits));
  const flush = async () => {
    if (!cur.length) return;
    const list = cur;
    cur = [];
    w = 0;
    const { done } = await block(list.map((x) => x.r));
    refs.push(done.then(([at, length, summary]) => {
      stats.blocks = (stats.blocks || 0) + 1;
      stats.blockBytes = (stats.blockBytes || 0) + length;
      return [boxOf(list.map((x) => x.box)), at, length, merged([summary], options.capBlock), 0, list.flatMap((x) => x.big || [])];
    }));
    while (refs.length > 8) await tree.push(await refs.shift());
  };
  return {
    async add(r, m, box, big, weight = JSON.stringify(r).length) {
      if (cur.length && cellOf(m) !== cellOf(cur[0].m)) await flush();
      cur.push({ r, m, box, big });
      w += weight;
      // (Ends where the records say, past 3/4 of a block, at 2 at most: so a record added
      // changes its block and the next, not every one after it in the cell, #432.)
      if (w >= 2 * options.block || (w >= 0.75 * options.block && endsAfter(r, options.block / 4))) await flush();
    },
    // Its directory, up to at most root refs.
    async finish() {
      await flush();
      while (refs.length) await tree.push(await refs.shift());
      return tree.finish();
    },
  };
}
