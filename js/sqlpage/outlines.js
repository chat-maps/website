// SPDX-License-Identifier: AGPL-3.0-only
// The result's huge shapes that came as their coarse outlines (#1156). A query that only
// hands shapes back gets a huge one's stored outline, within some metres of it, and is told
// which they are (tools/sql-rs given()): a hundredth of the bytes, and drawn the same until
// zoomed in. The whole shapes are read once they're needed: for the map's view, after it has
// moved to the rows (sql.js), and for a download. No DOM.

/**
 * coarse: [{ row, col, osm }], those of `rows` that are outlines. read(ids): their whole
 * shapes, a Map of GeoJSON by id. filled(cells): told which cells are whole now.
 */
export function outlinesOf(rows, coarse, metres, { read, filled = () => {} }) {
  const cells = new Map(); // id -> its cells, while they're outlines
  for (const c of coarse) cells.has(c.osm) ? cells.get(c.osm).push(c) : cells.set(c.osm, [c]);
  const at = new Map(coarse.map((c) => [`${c.row},${c.col}`, c.osm]));
  let last = Promise.resolve();
  const whole = async (ids) => {
    const want = [...new Set(ids)].filter((id) => cells.has(id));
    if (!want.length) return;
    const got = await read(want), done = [];
    for (const id of want) {
      const g = got.get(id);
      if (!g) continue;
      for (const c of cells.get(id)) { rows[c.row][c.col] = g; at.delete(`${c.row},${c.col}`); done.push(c); }
      cells.delete(id);
    }
    if (done.length) filled(done);
    const none = want.filter((id) => cells.has(id));
    if (none.length) throw new Error(`no whole shape for ${none.slice(0, 3).join(", ")}${none.length > 3 ? "…" : ""}`);
  };
  return {
    metres,
    /** Whose outline a cell is; none, once it's whole or if it always was. */
    of: (row, col) => at.get(`${row},${col}`),
    /** How many shapes are still outlines. */
    get left() { return cells.size; },
    /** Reads these ids' whole shapes into the rows (none said: all that are left). One read at
     *  a time, none twice. Throws if any couldn't be read; those that could stay whole. */
    whole(ids) {
      const r = last.then(() => whole(ids ?? cells.keys()));
      last = r.catch(() => {});
      return r;
    },
  };
}
