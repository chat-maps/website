// Pins by name or address from a sidecar's name index (js/goblin/names.js, #334): as
// features js/core/pins.js picks among, as from js/core/data.js's queries, but read
// from a block or two of the index instead of every tile of the area.
import { openNames, nameFeature, addressFeature, cellsOf, plainStreet } from "../goblin/names.js";
import { norm } from "./filters.js";
import { inArea } from "./area.js";

// Whether a feature from the index is in the box and the area, by its point (a square's middle).
const within = (f, bbox, area) => {
  const g = f.geometry;
  const [x, y] = g.type === "Point" ? g.coordinates : [(g.coordinates[0][0][0] + g.coordinates[0][2][0]) / 2, (g.coordinates[0][0][1] + g.coordinates[0][2][1]) / 2];
  return (!bbox || (x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3])) && (!area || inArea([x, y], area));
};

/** The index at `base`, opened when first asked. */
export function nameSearch(base, options) {
  let opened = null;
  const open = () => (opened ||= openNames(base, options).catch((err) => { opened = null; throw err; }));
  return {
    /** What's read so far: { bytes, requests }. */
    traffic: async () => (await open()).traffic,
    /** Places to suggest for "pin <typed>" (js/core/pins.js nameSuggestions picks among them):
     *  while the first word is 3 letters, the likeliest of the cells round `near`; then
     *  every place with a word starting so. */
    async like(typed, { bbox, area = null, near }) {
      const q = norm(typed).trim();
      if ([...q].length < 3) return [];
      const ix = await open();
      const top = async () => (await Promise.all(cellsOf(bbox, near).map((c) => ix.search("top", `${c}|${[...q].slice(0, 3).join("")}`)))).flatMap((r) => r.rows);
      // Every place so called, if they're few enough to read; else the likeliest of the
      // area's map cells (at three letters, asked for at once: they're usually many).
      const [all, likely] = await Promise.all([ix.search("names", q), [...q].length === 3 ? top() : null]);
      const rows = !all.more ? all.rows : (likely || (await top())).filter((x) => nameKeysStartingWith(x, q));
      return rows.filter((r) => +r.flags & 2).map(nameFeature).filter((f) => within(f, bbox, area));
    },
    /** Reads ahead, while "pin <typed>" is still short of 3 letters, what like() will read
     *  first: the index, then the pages for what's typed, so suggestions wait for one read. */
    async warm(typed, { bbox, near }) {
      const ix = await open();
      const q = norm(typed).trim();
      if (![...q].length || [...q].length >= 3) return;
      await Promise.all([ix.warm("names", q), ...cellsOf(bbox, near).map((c) => ix.warm("top", `${c}|${q}`, { maxPages: 2 }))]);
    },
    /** Places called `name`, or with it as words in a longer name ("pin casa loma"), for
     *  js/core/pins.js pinsForName. */
    async named(name, { bbox, area = null }) {
      const q = norm(name).trim();
      if (!q) return [];
      const ix = await open();
      const { rows } = await ix.search("names", q, { maxBlocks: 256, partial: true });
      return rows.filter((r) => r.key === q || r.key.startsWith(`${q} `)).map(nameFeature).filter((f) => within(f, bbox, area));
    },
    /** Places numbered `number` on a street starting as `street` does (by its first
     *  letter: js/core/pins.js addressMatches tells the rest), for "pin 35 dekay". */
    async addresses(number, street, { bbox, area = null }) {
      const letter = [...plainStreet(street || "")][0];
      if (!letter) return [];
      const ix = await open();
      const { rows } = await ix.search("addr", `${String(number).toLowerCase()} ${letter}`, { maxBlocks: 256, partial: true });
      return rows.map(addressFeature).filter((f) => within(f, bbox, area));
    },
  };
}

// Whether one of a row's names has a word from which it starts as q does.
const nameKeysStartingWith = (row, q) => [row.name, row.also].some((v) => v && ` ${norm(v).trim()}`.includes(` ${q}`));
