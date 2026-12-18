// osm(tbl, prefix): an eponymous virtual table over the planet name index
// (js/goblin/names.js), for SQLite's own WASM build (@sqlite.org/sqlite-wasm). SQLite asks for
// rows synchronously; `ask` must answer at once (see db.js: it waits on another worker).
//
//   select number, street, lon, lat from osm('addr', '327 northlake')
//     where near_lon = -80.52 and near_lat = 43.46
//
// The hidden columns say what to read: tbl (names, addr, cross; names if not said),
// prefix (a must: the start of the key), and either want_area (one area's id) or
// near_lon and near_lat (the areas round that point). With neither, every area.
// Anything else in the query is filtered by SQLite after the read.
export const COLS = ["area", "key", "name", "also", "kind", "addr", "where_", "number", "street", "city", "a", "b", "lon", "lat"];
export const HIDDEN = ["tbl", "prefix", "want_area", "near_lon", "near_lat"];

export function installOsm(sqlite3, db, ask) {
  const { capi, vtab } = sqlite3;
  const ncol = COLS.length;
  const mod = vtab.setupModule({
    catchExceptions: true,
    methods: {
      xCreate: 0, // eponymous only: osm(...) in a query, no CREATE VIRTUAL TABLE
      xConnect(pDb, pAux, argc, argv, ppVtab) {
        const rc = capi.sqlite3_declare_vtab(pDb, `CREATE TABLE x(${COLS.join(",")},${HIDDEN.map((h) => h + " HIDDEN").join(",")})`);
        if (!rc) vtab.xVtab.create(ppVtab);
        return rc;
      },
      xDisconnect(pVtab) { vtab.xVtab.dispose(pVtab); },
      xOpen(pVtab, ppCursor) { vtab.xCursor.create(ppCursor).rows = []; },
      xClose(pCursor) { vtab.xCursor.dispose(pCursor); },
      // Equality on hidden columns is ours to use; the plan's idxNum says which, in the
      // order of xFilter's arguments (3 bits each, the count in the low 3).
      xBestIndex(pVtab, pIdx) {
        const ii = vtab.xIndexInfo(pIdx);
        let mask = 0;
        const order = [];
        for (let i = 0; i < ii.$nConstraint; i++) {
          const c = ii.nthConstraint(i);
          const h = c.$iColumn - ncol;
          if (h < 0 || !c.$usable || c.$op !== capi.SQLITE_INDEX_CONSTRAINT_EQ || mask & (1 << h)) continue;
          mask |= 1 << h;
          order.push(h);
          const u = ii.nthConstraintUsage(i);
          u.$argvIndex = order.length;
          u.$omit = 1;
        }
        const ok = mask & 2; // (no prefix: no plan)
        if (ok) {
          ii.$idxNum = order.reduce((acc, h, i) => acc | (h << (3 * i)), 0) * 8 + order.length;
          ii.$estimatedCost = mask & 0b11100 ? 100 : 10000;
        }
        ii.dispose();
        return ok ? 0 : capi.SQLITE_CONSTRAINT;
      },
      xFilter(pCursor, idxNum, idxStr, argc, argv) {
        const vals = capi.sqlite3_values_to_js(argc, argv);
        const q = { tbl: "names" };
        let code = idxNum >> 3;
        for (let i = 0; i < (idxNum & 7); i++, code >>= 3) q[HIDDEN[code & 7]] = vals[i];
        const near = q.near_lon != null && q.near_lat != null ? [+q.near_lon, +q.near_lat] : null;
        const c = vtab.xCursor.get(pCursor);
        c.rows = ask({ table: String(q.tbl), prefix: String(q.prefix), area: q.want_area == null ? null : String(q.want_area), near });
        c.i = 0;
      },
      xNext(pCursor) { vtab.xCursor.get(pCursor).i++; },
      xEof(pCursor) { const c = vtab.xCursor.get(pCursor); return +(c.i >= c.rows.length); },
      xColumn(pCursor, pCtx, iCol) {
        const c = vtab.xCursor.get(pCursor), r = c.rows[c.i];
        const k = COLS[iCol];
        const v = k === "lon" ? num(r.x) : k === "lat" ? num(r.y) : k === "where_" ? r.where : r[k];
        capi.sqlite3_result_js(pCtx, v === "" || v === undefined ? null : v);
      },
      xRowid(pCursor, ppRowid) { vtab.xRowid(ppRowid, vtab.xCursor.get(pCursor).i); },
    },
  });
  const rc = capi.sqlite3_create_module(db.pointer, "osm", mod, 0);
  if (rc) throw new Error(`osm: sqlite3_create_module: ${rc}`);
}
const num = (s) => (s == null || s === "" ? null : +s / 1e5);
