// The SQL page's tables (sql.html): names, addresses and crossings, eponymous virtual
// tables for SQLite's own WASM build (@sqlite.org/sqlite-wasm) over the planet name index
// (js/goblin/names.js). The conditions a query puts on their columns say what to read:
//
//   names      name or also = 'x' / like 'x%': the names keyed so (lower case, no accents)
//   addresses  number = 'n', and street = 'x' / like 'x%' if said: "n x…"
//   crossings  a and b, each = or like 'x%': the pair, either way round (a row a crossing
//              of King and Queen is twice: a King, b Queen; a Queen, b King)
//
// and, for any of them, lon and lat ranges (between, <, >=, …): only the areas that box
// touches (every area without). Anything else is SQLite's to check, after the read.
// A query without what its table needs is an error that says what to add.
// `like` here matches as the index does (lower case, no accents: 'café%' finds "Cafe
// Pyrus"), so the tables check it themselves; `=` SQLite checks, exactly.
// SQLite asks for rows synchronously; `ask` must answer at once (db.js: it waits on the
// reader worker). Each read is logged to `scans`.
import { norm } from "../core/filters.js";
import { plainStreet } from "../goblin/names.js";

const key = (s) => norm(s).trim();
const BOX = ["lon", "lat"];

const TABLES = {
  names: {
    cols: { name: "TEXT", also: "TEXT", kind: "TEXT", addr: "TEXT", nearby: "TEXT", area: "TEXT", lon: "REAL", lat: "REAL" },
    pushed: ["name", "also"],
    needs: "a name: name = 'Tim Hortons', or name like 'tim hort%' (or the same on also)",
    // One of name or also: the keys under it; rows whose that name starts so.
    read(c, ask) {
      const [col] = ["name", "also"].filter((k) => c[k]);
      if (!col) return null;
      const { prefix, check } = startOf(c[col], key);
      return ask("names", prefix).map((r) => ({ ...r, nearby: r.where })).filter((r) => !check || namesOf(r[col]).some((n) => key(n).startsWith(prefix)));
    },
  },
  addresses: {
    cols: { number: "TEXT", street: "TEXT", city: "TEXT", area: "TEXT", lon: "REAL", lat: "REAL" },
    pushed: ["number", "street"],
    needs: "a house number: number = '35' (and street = … or street like 'king%', to read less)",
    read(c, ask) {
      const num = c.number?.find((x) => x.op === "eq");
      if (!num) return null;
      const n = key(num.v);
      if (!c.street) return ask("addr", `${n} `);
      const { prefix, check } = startOf(c.street, plainStreet);
      return ask("addr", `${n} ${prefix}`).filter((r) => !check || plainStreet(r.street).startsWith(prefix));
    },
  },
  crossings: {
    cols: { a: "TEXT", b: "TEXT", area: "TEXT", lon: "REAL", lat: "REAL" },
    pushed: ["a", "b"],
    needs: "both streets: a like 'king%' and b like 'university%'",
    // A pair is one row, under the first word of one of its names (js/core/namesearch.js
    // crossings): so both are needed to know which, and the row comes both ways round.
    read(c, ask) {
      if (!c.a || !c.b) return null;
      const A = startOf(c.a, key), B = startOf(c.b, key);
      const [p1, q1] = [A.prefix.split(" ")[0], B.prefix.split(" ")[0]];
      const under = [...q1].length < 2 ? p1 : p1.startsWith(q1) ? q1 : q1.startsWith(p1) ? p1 : p1 < q1 ? p1 : q1;
      const out = [];
      for (const r of ask("cross", under)) for (const [a, b] of [[r.a, r.b], [r.b, r.a]]) if (key(a).startsWith(A.prefix) && key(b).startsWith(B.prefix)) out.push({ ...r, a, b });
      return out;
    },
  },
};

// The start of the key a column's conditions say: from = (SQLite checks it) or from
// like 'x%' (a like we check). One that names no start ('%x', 'x_y'): an error.
function startOf(conds, keyOf) {
  const eq = conds.find((x) => x.op === "eq");
  if (eq) return { prefix: keyOf(eq.v), check: false };
  const like = String(conds.find((x) => x.op === "like").v);
  const m = /^([^%_]*)%?$/.exec(like);
  if (!m) throw new Error(`like '${like}': only the start of a name, then %, can be looked up ('king%')`);
  return { prefix: keyOf(m[1]), check: true };
}
const namesOf = (v) => String(v ?? "").split(/;|\|/);

export function installTables(sqlite3, db, ask, scans) {
  const { capi, vtab } = sqlite3;
  const OPS = { [capi.SQLITE_INDEX_CONSTRAINT_EQ]: "eq", [capi.SQLITE_INDEX_CONSTRAINT_LIKE]: "like", [capi.SQLITE_INDEX_CONSTRAINT_GE]: "ge", [capi.SQLITE_INDEX_CONSTRAINT_GT]: "ge", [capi.SQLITE_INDEX_CONSTRAINT_LE]: "le", [capi.SQLITE_INDEX_CONSTRAINT_LT]: "le" };
  // The plans xBestIndex made, by idxNum: [[column, op], …] in xFilter's argument order.
  const plans = [];
  for (const [name, t] of Object.entries(TABLES)) {
    const cols = Object.keys(t.cols);
    function filter(pCursor, idxNum, argc, argv) {
      const vals = capi.sqlite3_values_to_js(argc, argv);
      const c = {};
      plans[idxNum].forEach(([col, op], i) => (c[col] ||= []).push({ op, v: vals[i] }));
      const bound = (col, op, d) => c[col]?.filter((x) => x.op === op && x.v != null).map((x) => +x.v).reduce((a, b) => (op === "ge" ? Math.max(a, b) : Math.min(a, b)), d) ?? d;
      const bbox = c.lon || c.lat ? [bound("lon", "ge", -180), bound("lat", "ge", -90), bound("lon", "le", 180), bound("lat", "le", 90)] : null;
      const ask1 = (table, prefix) => { const { rows, areas } = ask({ table, prefix, bbox }); scans.push({ table: name, key: prefix, areas }); return rows; };
      const rows = t.read(c, ask1);
      if (!rows) throw new Error(`${name} needs ${t.needs}`);
      const cur = vtab.xCursor.get(pCursor);
      cur.rows = rows;
      cur.i = 0;
    }
    const mod = vtab.setupModule({
      catchExceptions: true,
      methods: {
        xCreate: 0, // eponymous only: in a query by its name, no CREATE VIRTUAL TABLE
        xConnect(pDb, pAux, argc, argv, ppVtab) {
          const rc = capi.sqlite3_declare_vtab(pDb, `CREATE TABLE x(${cols.map((c) => `${c} ${t.cols[c]}`).join(",")})`);
          if (!rc) vtab.xVtab.create(ppVtab);
          return rc;
        },
        xDisconnect(pVtab) { vtab.xVtab.dispose(pVtab); },
        xOpen(pVtab, ppCursor) { vtab.xCursor.create(ppCursor).rows = []; },
        xClose(pCursor) { vtab.xCursor.dispose(pCursor); },
        xBestIndex(pVtab, pIdx) {
          const ii = vtab.xIndexInfo(pIdx);
          const plan = [];
          for (let i = 0; i < ii.$nConstraint; i++) {
            const c = ii.nthConstraint(i);
            const col = cols[c.$iColumn], op = OPS[c.$op];
            if (!c.$usable || !op) continue;
            const box = BOX.includes(col) && (op === "ge" || op === "le");
            const pushed = t.pushed.includes(col) && (op === "eq" || op === "like");
            if (!box && !pushed) continue;
            plan.push([col, op]);
            const u = ii.nthConstraintUsage(i);
            u.$argvIndex = plan.length;
            u.$omit = op === "like" ? 1 : 0; // (our like: as the index matches)
          }
          const has = new Set(plan.filter(([c]) => t.pushed.includes(c)).map(([c]) => c));
          // A plan with what the table needs, cheap; without, dear (xFilter then says
          // what's missing), so SQLite takes any other first.
          const enough = name === "crossings" ? has.has("a") && has.has("b") : name === "addresses" ? plan.some(([c, o]) => c === "number" && o === "eq") : has.size > 0;
          ii.$estimatedCost = enough ? 100 / (1 + plan.length) : 1e12;
          ii.$idxNum = plans.push(plan) - 1;
          ii.dispose();
          return 0;
        },
        // (Its errors as the query's: in the table's zErrMsg, which SQLite reports.)
        xFilter(pCursor, idxNum, idxStr, argc, argv) {
          try {
            filter(pCursor, idxNum, argc, argv);
            return 0;
          } catch (e) {
            const vt = vtab.xVtab.get(vtab.xCursor.get(pCursor).$pVtab);
            if (vt.$zErrMsg) capi.sqlite3_free(vt.$zErrMsg);
            vt.$zErrMsg = sqlite3.wasm.allocCString(String(e?.message || e));
            return capi.SQLITE_ERROR;
          }
        },
        xNext(pCursor) { vtab.xCursor.get(pCursor).i++; },
        xEof(pCursor) { const c = vtab.xCursor.get(pCursor); return +(c.i >= c.rows.length); },
        xColumn(pCursor, pCtx, iCol) {
          const c = vtab.xCursor.get(pCursor), r = c.rows[c.i];
          const k = cols[iCol];
          const v = k === "lon" ? num(r.x) : k === "lat" ? num(r.y) : r[k];
          capi.sqlite3_result_js(pCtx, v === "" || v === undefined ? null : v);
        },
        xRowid(pCursor, ppRowid) { vtab.xRowid(ppRowid, vtab.xCursor.get(pCursor).i); },
      },
    });
    const rc = capi.sqlite3_create_module(db.pointer, name, mod, 0);
    if (rc) throw new Error(`${name}: sqlite3_create_module: ${rc}`);
  }
}
const num = (s) => (s == null || s === "" ? null : +s / 1e5);
