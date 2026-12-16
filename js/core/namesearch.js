// Pins by name or address from a sidecar's name index (js/goblin/names.js, #334): as
// features js/core/pins.js picks among, as from js/core/data.js's queries, but read
// from a block or two of the index instead of every tile of the area. Each area of the
// index the map's box touches (js/goblin/names.js areasFor) is searched, side by side.
import { openNames, nameFeature, addressFeature, cellsOf, boxCells, plainStreet, LOCAL_ZOOM, LOCAL_MAX, NAMED_BLOCKS } from "../goblin/names.js";
import { norm } from "./filters.js";
import { inArea } from "./area.js";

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
    /** Places to suggest for "pin <typed>" (js/core/pins.js nameSuggestions picks among
     *  them): in a town or a city, every place of the area whose name has a word starting
     *  so (from the local table, by its map cells), so that typing on never finds more; in
     *  a bigger area, or a cell with too many to read, the likeliest (the top table). From two
   *  letters ("td"); at two, none if there are too many to read (the top table's are by three). */
    async like(typed, { bbox, area = null, near }) {
      const q = norm(typed).trim();
      const n = [...q].length;
      if (n < 2) return [];
      const rows = await inAreas(bbox, near, async (ix, id) => {
        const top = async () => (await Promise.all(cellsOf(bbox, near).map((c) => ix.search("top", `${c}|${[...q].slice(0, 3).join("")}`, { area: id })))).flatMap((r) => r.rows).filter((x) => nameKeysStartingWith(x, q));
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
      return rows.filter((r) => +r.flags & 2).map(nameFeature).filter((f) => within(f, bbox, area));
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
        if (!cells) return void (n && (await Promise.all([ix.warm("names", q, { area }), ...cellsOf(bbox, near).map((c) => ix.warm("top", `${c}|${q}`, { area, maxPages: 2 }))])));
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
     *  js/core/pins.js pinsForName. */
    async named(name, { bbox, area = null }) {
      const q = norm(name).trim();
      if (!q) return [];
      const rows = await inAreas(bbox, null, async (ix, id) => (await ix.search("names", q, { area: id, maxBlocks: NAMED_BLOCKS, partial: true })).rows);
      return rows.filter((r) => r.key === q || r.key.startsWith(`${q} `)).map(nameFeature).filter((f) => within(f, bbox, area));
    },
    /** Places numbered `number` on a street starting as `street` does (by its first
     *  letter: js/core/pins.js addressMatches tells the rest), for "pin 35 dekay". */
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
const LOCAL_BLOCKS = 24;

// Whether one of a row's names has a word from which it starts as q does.
const nameKeysStartingWith = (row, q) => [row.name, row.also].some((v) => v && ` ${norm(v).trim()}`.includes(` ${q}`));
