// Pins by name or address from a sidecar's name index (js/goblin/names.js, #334): as
// features js/map/core/pins.js picks among, as from js/map/core/data.js's queries, but read
// from a block or two of the index instead of every tile of the area. Each area of the
// index the map's box touches (js/goblin/names.js areasFor) is searched, side by side.
import { openNames, nameFeature, addressFeature, cellsOf, likeliest, tierKeys, boxCells, plainStreet, LOCAL_ZOOM, LOCAL_MAX, NAMED_BLOCKS } from "../../goblin/names.js";
import { norm } from "../../shared/filters.js";
import { inArea } from "../../shared/area.js";

// Whether a feature from the index is in the box and the area, by its point (a square's middle).
const within = (f, bbox, area) => {
  const [x, y] = f.point || f.geometry.coordinates;
  return (!bbox || (x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3])) && (!area || inArea([x, y], area));
};

/** The index at `base`, opened when first asked. */
export function nameSearch(base, options) {
  let opened = null;
  const open = () => (opened ||= openNames(base, options).catch((err) => { opened = null; throw err; }));
  // What `fn` finds in each area the box touches, side by side, all together.
  const inAreas = async (bbox, near, fn) => {
    const ix = await open();
    return (await Promise.all(ix.areasFor(bbox, near).map((id) => fn(ix, id)))).flat();
  };
  return {
    /** What's read so far: { bytes, requests }. */
    traffic: async () => (await open()).traffic,
    /** Places to suggest for "pin <typed>" (js/map/core/pins.js nameSuggestions picks among
     *  them): in a town or a city, every place of the area whose name has a word starting
     *  so (from the local table, by its map cells), so that typing on never finds more; in
     *  a bigger area, or a cell with too many to read, the likeliest (the top table). From two
   *  letters ("td"); at two, none if there are too many to read (the top table's are by three). */
    async like(typed, { bbox, area = null, near }) {
      const q = norm(typed).trim();
      const n = [...q].length;
      if (n < 2) return [];
      let tiers = null;
      const rows = await inAreas(bbox, near, async (ix, id) => {
        // (The tiers table's, every area's as one, read once for all of them.)
        const top = async () => (ix.index.tables.tiers ? (tiers ||= likeliest(ix, cellsOf(bbox, near), q)) : likeliest(ix, cellsOf(bbox, near), q, { area: id })).then((rows) => rows.filter((x) => nameKeysStartingWith(x, q)));
        const cells = localCells(ix, bbox, near);
        if (cells) {
          const found = await Promise.all(cells.map((c) => ix.search("local", `${c}|${q}`, { area: id, maxBlocks: LOCAL_BLOCKS })));
          const more = found.some((r) => r.more);
          return more && n < 3 ? [] : more ? [...found.flatMap((r) => r.rows), ...(await top())] : found.flatMap((r) => r.rows);
        }
        // Every place so called, if they're few enough to read; else the likeliest.
        const [all, likely] = await Promise.all([ix.search("names", q, { area: id }), n === 3 ? top() : null]);
        return !all.more ? all.rows : n < 3 ? [] : likely || (await top());
      });
      return [...new Set(rows)].filter((r) => +r.flags & 2).map(nameFeature).filter((f) => within(f, bbox, area));
    },
    /** Reads ahead what like() will want, while "pin <typed>" is short of 3 letters: the
     *  pages for it, and at two letters every place of the area's cells starting so (if not
     *  too many), so that what's typed next is found with nothing more read. */
    async warm(typed, { bbox, near }) {
      const q = norm(typed).trim();
      const n = [...q].length;
      if (n >= 3) return;
      await inAreas(bbox, near, async (ix, area) => {
        const cells = localCells(ix, bbox, near);
        if (!cells) return void (n && (await Promise.all([ix.warm("names", q, { area }), ...(ix.index.tables.tiers ? tierKeys(cellsOf(bbox, near), q).map((k) => ix.warm("tiers", k, { area: "", maxPages: 2 })) : cellsOf(bbox, near).map((c) => ix.warm("top", `${c}|${q}`, { area, maxPages: 2 })))])));
        if (n === 2) await Promise.all(cells.map((c) => ix.search("local", `${c}|${q}`, { area, maxBlocks: LOCAL_BLOCKS })));
        else await Promise.all(cells.map((c) => ix.warm("local", `${c}|${q}`, { area, maxPages: 64 })));
      });
    },
    /** Reads ahead, for an area just picked, the index and the pages of its cells. */
    async prepare({ bbox, near }) {
      await inAreas(bbox, near, async (ix, area) => {
        const cells = localCells(ix, bbox, near);
        if (cells) await Promise.all(cells.map((c) => ix.warm("local", `${c}|`, { area, maxPages: 64 })));
      });
    },
    /** Reads ahead the pages for house number `number`, while its street isn't typed yet. */
    async warmAddress(number, { bbox, near } = {}) {
      await inAreas(bbox, near, (ix, area) => ix.warm("addr", `${String(number).toLowerCase()} `, { area, maxPages: 4 }));
    },
    /** Places called `name`, or with it as words in a longer name ("pin casa loma"), for
     *  js/map/core/pins.js pinsForName. */
    async named(name, { bbox, area = null }) {
      const q = norm(name).trim();
      if (!q) return [];
      const rows = await inAreas(bbox, null, async (ix, id) => (await ix.search("names", q, { area: id, maxBlocks: NAMED_BLOCKS, partial: true })).rows);
      return rows.filter((r) => r.key === q || r.key.startsWith(`${q} `)).map(nameFeature).filter((f) => within(f, bbox, area));
    },
    /** Where two streets meet ("pin king and university", #350): points where a street whose
     *  words start as `a`'s do ("king st n": King Street North) meets one whose words start
     *  as `b`'s, a feature a point, called "A & B" in the order said. `best`: only those with
     *  the most words said whole ("king and queen": King Street & Queen Street, not
     *  Kingsway Crescent & Queensway Drive, if there's one). With `b` short of two letters
     *  ("pin king and", "king and q"), those of `a`'s: with an index built both ways round
     *  (#575), all of them; before, only those whose row has `a`'s first, but read without
     *  reading every street of a letter. */
    async crossings(a, b, { bbox, area = null, best = false }) {
      const p = norm(a).trim(), q = norm(b).trim();
      if (!p) return [];
      // A pair is a row, its names in order (js/goblin/names.js CROSS_FIELDS), keyed by the
      // first's. Built both ways round (index.json's cross both, #575): under either's first
      // word, so the one with less to read (or with the second short, the first's: every
      // crossing it has). Before: once, under the first word of the one first in order, so
      // the other is the row's second; unless one's first word starts the other's, when
      // either can be first: under the shorter (and with the second short, only those whose
      // row has the first's first).
      const [p1, q1] = [p.split(" ")[0], q.split(" ")[0]];
      const short = [...q1].length < 2;
      const once = short ? p1 : p1.startsWith(q1) ? q1 : q1.startsWith(p1) ? p1 : p1 < q1 ? p1 : q1;
      const underFor = async (ix, id) => {
        if (!ix.index.tables.cross?.both) return once;
        if (short) return p1;
        const [bp, bq] = await Promise.all([p1, q1].map((w) => ix.plan("cross", w, { area: id })));
        return bq.bytes < bp.bytes ? q1 : p1;
      };
      const rows = await inAreas(bbox, null, async (ix, id) => (await ix.search("cross", await underFor(ix, id), { area: id, maxBlocks: NAMED_BLOCKS, partial: true })).rows);
      const byPoint = new Map();
      for (const r of rows) {
        const [ka, kb] = r.key.split("|");
        // (Either way round: the names said, the row's names as they match.)
        const ab = [wordsStart(ka, p), wordsStart(kb, q)], ba = short ? [-1, -1] : [wordsStart(kb, p), wordsStart(ka, q)];
        const fit = [[ab, `${r.a} & ${r.b}`], [ba, `${r.b} & ${r.a}`]].filter(([[x, y]]) => x >= 0 && y >= 0).sort((m, n) => n[0][0] + n[0][1] - (m[0][0] + m[0][1]))[0];
        if (!fit) continue;
        const score = fit[0][0] + fit[0][1], at = `${r.x},${r.y}`;
        if (!byPoint.has(at) || byPoint.get(at).score < score) byPoint.set(at, { score, name: fit[1], x: +r.x / 1e7, y: +r.y / 1e7 });
      }
      let found = [...byPoint.values()].map((c) => ({ type: "Feature", properties: { name: c.name }, score: c.score, geometry: { type: "Point", coordinates: [c.x, c.y] } })).filter((f) => within(f, bbox, area));
      if (best) { const top = Math.max(...found.map((f) => f.score)); found = found.filter((f) => f.score === top); }
      return found;
    },
    /** Places numbered `number` on a street starting as `street` does (by its first
     *  letter: js/map/core/pins.js addressMatches tells the rest), for "pin 35 dekay". */
    async addresses(number, street, { bbox, area = null }) {
      const letter = [...plainStreet(street || "")][0];
      if (!letter) return [];
      const rows = await inAreas(bbox, null, async (ix, id) => (await ix.search("addr", `${String(number).toLowerCase()} ${letter}`, { area: id, maxBlocks: NAMED_BLOCKS, partial: true })).rows);
      return rows.map(addressFeature).filter((f) => within(f, bbox, area));
    },
  };
}

// An area's cells in the local table, if it has one and the area isn't too big for it.
const localCells = (ix, bbox, near) => {
  if (!ix.index.tables.local) return null;
  const cells = boxCells(bbox, near, LOCAL_ZOOM);
  return cells.length && cells.length <= LOCAL_MAX ? cells : null;
};
// The most blocks read of a cell for what's typed (~2.5 kB each): more, and it's top's best instead.
// (goblin-rs names builds the tiers' z10 and z12 cells only for those: names.rs LOCAL_BLOCKS.)
export const LOCAL_BLOCKS = 24;

// Whether a name's words start as those said do, each ("king st n": "king street north"): how
// many of them are the word whole (-1: they don't start so).
const wordsStart = (key, said) => {
  const k = key.split(" "), s = said.split(" ");
  if (s.length > k.length) return -1;
  let whole = 0;
  for (let i = 0; i < s.length; i++) {
    if (!k[i].startsWith(s[i])) return -1;
    if (k[i] === s[i]) whole++;
  }
  return whole;
};

// Whether one of a row's names has a word from which it starts as q does.
const nameKeysStartingWith = (row, q) => [row.name, row.also].some((v) => v && ` ${norm(v).trim()}`.includes(` ${q}`));
