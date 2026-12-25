// The tag rewrite (#884): SQL in, SQL out, the same rows. db.js's, alone, before SQLite runs
// a query (test/sqlboundary.test.mjs checks both: it imports only the tokenizer, and only
// db.js imports it).
//
// What it may put in the SQL, nothing else (the boundary test checks the examples): the
// tables.js names tag_is(…) and _tag, and in, and, typeof, ||, =, brackets and string
// literals, around what was there. A condition it doesn't understand: left as it is.
//
// tags ->> 'key' = 'value' as tag_is(tags, 'key=value') (#748): pois' tag index reads a
// has_tag()'s tag, and SQLite hands a virtual table a function of a column (tables.js
// xFindFunction), not an = on an expression of one. tag_is is ->>'s = exactly (NULL where
// the key isn't there: NOT and OR as before), and pois takes it as it takes has_tag.
//
// Only where the SQL can't mean anything else: a string literal on the right, the key a
// label ('name', '$.name' or '$."addr:street"', with no = in it), and nothing either side
// that binds tighter than = (x || tags ->> 'k' = 'v' is (x || …) = 'v': left as it is).

import { tokens, unquote, isWord, isName } from "./sqltokens.js";

const isTags = (k) => (k?.t === "word" && k.s.toLowerCase() === "tags") || (k?.t === "ident" && k.s[0] === '"' && unquote(k.s).toLowerCase() === "tags");
// (What may come before and after: nothing in it binds tighter than =.)
const BEFORE = ["WHERE", "ON", "AND", "OR", "NOT", "WHEN", "THEN", "ELSE", "SELECT", "HAVING", "CASE", "DISTINCT", "ALL"];
const AFTER = ["AND", "OR", "THEN", "WHEN", "ELSE", "END", "GROUP", "ORDER", "LIMIT", "HAVING", "WINDOW", "UNION", "EXCEPT", "INTERSECT", "AS", "FROM", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "NATURAL", "WHERE", "ON"];
const beforeOk = (k) => !k || (k.t === "op" && ["(", ","].includes(k.s)) || isWord(k, ...BEFORE);
const afterOk = (k) => !k || (k.t === "op" && [")", ",", ";"].includes(k.s)) || isWord(k, ...AFTER);

// The key ->> names, if a label: 'name', '$.name', '$."addr:street"'. (Else null.)
function keyOf(lit) {
  const s = unquote(lit);
  if (!s.startsWith("$")) return s;
  const m = /^\$\.(?:([A-Za-z_][A-Za-z0-9_]*)|"([^"]*)")$/.exec(s);
  return m ? m[1] ?? m[2] : null;
}

// A tag's value as the SQL can say it, at token i: [alias.]tags ->> 'key',
// json_extract([alias.]tags, '$.key') (the same, for a key), or either in brackets.
// { start, end (the token after), key, from, to (the tags column's tokens) }, or null.
function tagValue(ks, i) {
  if (ks[i]?.s === "(") {
    const e = tagValue(ks, i + 1);
    return e && ks[e.end]?.s === ")" ? { ...e, start: i, end: e.end + 1 } : null;
  }
  const col = (j) => (isTags(ks[j]) ? j : isName(ks[j]) && ks[j + 1]?.s === "." && isTags(ks[j + 2]) ? j + 2 : -1);
  if (isWord(ks[i], "JSON_EXTRACT") && ks[i + 1]?.s === "(") {
    const t = col(i + 2), [comma, path, close] = t < 0 ? [] : ks.slice(t + 1, t + 4);
    if (comma?.s !== "," || path?.t !== "str" || close?.s !== ")" || !unquote(path.s).startsWith("$")) return null;
    return { start: i, end: t + 4, key: keyOf(path.s), from: i + 2, to: t };
  }
  const t = col(i);
  if (t < 0 || ks[t + 1]?.s !== "->>" || ks[t + 2]?.t !== "str") return null;
  return { start: i, end: t + 3, key: keyOf(ks[t + 2].s), from: i, to: t };
}
const isEq = (k) => k?.s === "=" || k?.s === "==";
// A key and a value tables.js reads as themselves (#1021): pois' tags say * for any value
// and ~ for a part of a ;-list (has_tag, tagOf), and want a value. So a key with = or ~ in
// it, and a value that's '', '*' or starts with ~, stay as SQLite's ->>.
const plainKey = (k) => k != null && !/[=~]/.test(k);
const plainValue = (v) => v !== "" && v !== "*" && !v.startsWith("~");
// value is not null (or not null, notnull), at token j: the token after, or -1.
function notNullAt(ks, j) {
  if (isWord(ks[j], "IS") && isWord(ks[j + 1], "NOT") && isWord(ks[j + 2], "NULL")) return j + 3;
  if (isWord(ks[j], "NOT") && isWord(ks[j + 1], "NULL")) return j + 2;
  return isWord(ks[j], "NOTNULL") ? j + 1 : -1;
}

/** The SQL with each test of a tag's value (as above) as tag_is(tags, 'key=value'):
 *  value = 'v' (or 'v' = value); and value is not null (or notnull, not null) as
 *  tag_is(tags, 'key'), the key there with any value. Only in a where or an on, where a
 *  table can take it: elsewhere (a select's columns, a case), SQLite's own ->> is quicker
 *  than tag_is, which reads the tags' JSON in JS, each row. */
export function tagEqAsTagIs(sql) {
  const ks = tokens(sql);
  const inClause = clauses(ks);
  let out = "", from = 0;
  for (let i = 0; i < ks.length; i++) {
    if (!inClause[i] || !beforeOk(ks[i - 1])) continue;
    let e = tagValue(ks, i), val = null, end;
    if (e && isEq(ks[e.end]) && ks[e.end + 1]?.t === "str") [val, end] = [ks[e.end + 1], e.end + 2];
    else if (e && notNullAt(ks, e.end) > 0) end = notNullAt(ks, e.end);
    else if (ks[i].t === "str" && isEq(ks[i + 1]) && (e = tagValue(ks, i + 2))) [val, end] = [ks[i], e.end];
    else continue;
    if (!afterOk(ks[end]) || !plainKey(e.key) || (val && !plainValue(unquote(val.s)))) continue;
    const tag = (val ? `${e.key}=${unquote(val.s)}` : e.key).replaceAll("'", "''");
    out += sql.slice(from, ks[i].at) + `tag_is(${sql.slice(ks[e.from].at, ks[e.to].end)}, '${tag}')`;
    from = ks[end - 1].end;
    i = end - 1;
  }
  return out + sql.slice(from);
}

// Which tokens are in a where or an on (any bracket within it too): true at each.
function clauses(ks) {
  const out = new Array(ks.length).fill(false);
  for (let i = 0; i < ks.length; i++) {
    if (!isWord(ks[i], "WHERE", "ON")) continue;
    let depth = 0, j = i + 1;
    for (; j < ks.length; j++) {
      const k = ks[j];
      if (k.s === "(" || isWord(k, "CASE")) depth++;
      else if (k.s === ")" || isWord(k, "END")) { if (depth === 0) break; depth--; }
      else if (depth) continue;
      else if (k.s === ";" || k.s === "," || isWord(k, ...ENDS)) break;
    }
    for (let k = i + 1; k < j; k++) out[k] = true;
  }
  return out;
}

// A where's or an on's own conditions, the ones and'd at its top (#867, #868): [from, to]
// token spans, each without the brackets around all of it. (Not a between's and, nor a
// case's, nor anything in brackets of its own.)
const ENDS = ["GROUP", "ORDER", "LIMIT", "HAVING", "WINDOW", "UNION", "EXCEPT", "INTERSECT", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "NATURAL", "WHERE", "ON", "RETURNING"];
function conditions(ks) {
  const out = [];
  // (Each clause's subquery: the bracket it's in, -1 none.)
  const open = [], scopeAt = [];
  for (let i = 0; i < ks.length; i++) {
    scopeAt[i] = open.length ? open[open.length - 1] : -1;
    if (ks[i].s === "(") open.push(i);
    else if (ks[i].s === ")") open.pop();
  }
  for (let i = 0; i < ks.length; i++) {
    if (!isWord(ks[i], "WHERE", "ON")) continue;
    const scope = scopeAt[i];
    let depth = 0, between = 0, from = i + 1, j = i + 1;
    for (; j < ks.length; j++) {
      const k = ks[j];
      if (k.s === "(" || isWord(k, "CASE")) depth++;
      else if (k.s === ")" || isWord(k, "END")) { if (depth === 0) break; depth--; }
      else if (depth) continue;
      else if (k.s === ";" || k.s === "," || isWord(k, ...ENDS)) break;
      else if (isWord(k, "BETWEEN")) between++;
      else if (isWord(k, "AND")) { if (between) between--; else { out.push([from, j, scope]); from = j + 1; } }
    }
    out.push([from, j, scope]);
  }
  return out.map(([a, b, scope]) => {
    // (Brackets around all of it, off.)
    for (;;) {
      if (ks[a]?.s !== "(" || ks[b - 1]?.s !== ")") return [a, b, scope];
      let d = 0, k = a;
      for (; k < b; k++) { if (ks[k].s === "(") d++; else if (ks[k].s === ")" && --d === 0) break; }
      if (k !== b - 1) return [a, b, scope];
      a++; b--;
    }
  });
}

// has_tag([alias.]tags, 'key=value'), 'key' or 'key~part' (a part of a list), all of tokens
// x to y: { from, to (the tags column's), tag }, or null.
function hasTagTest(ks, x, y) {
  if (!isWord(ks[x], "HAS_TAG") || ks[x + 1]?.s !== "(" || closes(ks, x + 1) !== y - 1) return null;
  const [t, comma, tag] = ks.slice(y - 4, y - 1), n = y - x;
  if (!isTags(t) || comma.s !== "," || tag.t !== "str" || !(n === 6 || (n === 8 && isName(ks[x + 2]) && ks[x + 3].s === "."))) return null;
  const s = unquote(tag.s);
  if (/^[^=~]+~./.test(s)) return { from: x + 2, to: y - 4, tag: s };
  const at = s.indexOf("="), key = at < 0 ? s : s.slice(0, at);
  if (!key || !plainKey(key) || (at >= 0 && !plainValue(s.slice(at + 1)))) return null;
  return { from: x + 2, to: y - 4, tag: at < 0 ? `${key}=*` : s };
}

// A condition's tags, if it's only tests of one table's tags' values: value = 'v' ('v' =
// value), value in ('v', …), value is not null (#1021: 'key=*'), or'd; or value = :param. { col: the tags column's text, tags:
// ['key=value', …], many: whether an in or an or (one = is tagEqAsTagIs's) } or { col,
// param: its text, key }; or null.
function tagTests(sql, ks, a, b) {
  const parts = [];
  let d = 0, from = a;
  for (let k = a; k < b; k++) {
    if (ks[k].s === "(" || isWord(ks[k], "CASE")) d++;
    else if (ks[k].s === ")" || isWord(ks[k], "END")) d--;
    else if (!d && isWord(ks[k], "OR")) { parts.push([from, k]); from = k + 1; }
  }
  parts.push([from, b]);
  let col = null;
  const tags = [];
  let param = null, many = parts.length > 1;
  for (let [x, y] of parts) {
    while (ks[x]?.s === "(" && closes(ks, x) === y - 1) { x++; y--; }
    // (has_tag(tags, 'key=value'), 'key' or 'key~part', alone: as value = or is not null, #1028.)
    const h = parts.length === 1 && hasTagTest(ks, x, y);
    if (h) return { col: sql.slice(ks[h.from].at, ks[h.to].end), tags: [h.tag], many: false };
    let e = tagValue(ks, x), vals = null, any = false;
    if (e && isEq(ks[e.end]) && e.end + 2 === y && ks[e.end + 1].t === "str") vals = [ks[e.end + 1]];
    else if (e && notNullAt(ks, e.end) === y) any = true;
    else if (e && isEq(ks[e.end]) && e.end + 2 === y && ks[e.end + 1].t === "param" && parts.length === 1) param = ks[e.end + 1].s;
    else if (ks[x].t === "str" && isEq(ks[x + 1]) && (e = tagValue(ks, x + 2)) && e.end === y) vals = [ks[x]];
    else if (e && isWord(ks[e.end], "IN") && ks[e.end + 1]?.s === "(" && ks[y - 1].s === ")" && closes(ks, e.end + 1) === y - 1) {
      vals = [];
      for (let k = e.end + 2; k < y - 1; k += 2) {
        if (ks[k].t !== "str" || !(ks[k + 1].s === "," || k + 1 === y - 1)) return null;
        vals.push(ks[k]);
      }
      if (!vals.length) return null;
      many = true;
    } else return null;
    if (!e || !plainKey(e.key) || vals?.some((v) => !plainValue(unquote(v.s)))) return null;
    const c = sql.slice(ks[e.from].at, ks[e.to].end);
    if (col != null && c !== col) return null;
    col = c;
    if (param) return { col, param, key: e.key };
    // (Is not null: the key with any value, #1021.)
    if (any) tags.push(`${e.key}=*`);
    else for (const v of vals) tags.push(`${e.key}=${unquote(v.s)}`);
  }
  return { col, tags, many };
}
// The subqueries with an or of places among their conditions (#1028: within(geom, 'A') or
// within(geom, 'B')), by the bracket they're in. SQLite reads each side of an or by itself,
// and hands it a column's other tests (_tag's) but not a function's (tag_is's): so a tag
// read with one is best its _tag, or each side reads everything in its place.
function placeOrs(ks, conds) {
  const out = new Set();
  for (const [a, b, scope] of conds) {
    let d = 0, or = false, place = false;
    for (let k = a; k < b; k++) {
      if (ks[k].s === "(" || isWord(ks[k], "CASE")) d++;
      else if (ks[k].s === ")" || isWord(ks[k], "END")) d--;
      else if (!d && isWord(ks[k], "OR")) or = true;
      else if (isWord(ks[k], "WITHIN", "INTERSECTS", "LON", "LAT")) place = true;
    }
    if (or && place) out.add(scope);
  }
  return out;
}
// The token that closes the bracket at i.
function closes(ks, i) {
  for (let d = 0, k = i; k < ks.length; k++) { if (ks[k].s === "(") d++; else if (ks[k].s === ")" && --d === 0) return k; }
  return -1;
}
const lit = (s) => `'${s.replaceAll("'", "''")}'`;

/** The SQL with each of a where's or an on's own conditions that tests only a table's tags'
 *  values, in (…), or'd, or = a parameter (or any, beside an or of places, #1028), as that table's _tag in (…) (pois' and
 *  junctions', tables.js, #867): SQLite hands a table each of an in's values, so it reads
 *  each tag's. (Not a table with no _tag: a CTE's tags, say. The SQL then won't prepare,
 *  and the page runs it without these, tagEqAsTagIs alone.) */
export function tagTestsAsTagCol(sql) {
  const ks = tokens(sql);
  let out = "", from = 0;
  // (One a table: SQLite hands a table an in's values one at a time, one in's. A second,
  // its tag_is or SQLite's. A table: its column's text in a subquery, its where and ons.)
  const done = new Set(), conds = conditions(ks), split = placeOrs(ks, conds);
  for (const [a, b, scope] of conds) {
    if (a >= b) continue;
    const t = tagTests(sql, ks, a, b);
    if (!t || (t.tags && !t.many && !split.has(scope))) continue;
    const col = t.col.replace(/(^|\.)\s*("?)tags\2\s*$/i, "$1_tag");
    const which = `${scope} ${col.replace(/\s+/g, "").toLowerCase()}`;
    if (done.has(which)) continue;
    done.add(which);
    // (A parameter's: as ->>'s = has it, only a text one; NULL, none.)
    const to = t.param ? `(${col} = ${lit(t.key + "=")} || ${t.param} and typeof(${t.param}) = 'text')` : `${col} in (${[...new Set(t.tags)].map(lit).join(", ")})`;
    out += sql.slice(from, ks[a].at) + to;
    from = ks[b - 1].end;
  }
  return out + sql.slice(from);
}

/** The SQL as the page runs it: tagTestsAsTagCol's, then tagEqAsTagIs's; or, where a
 *  _tag it wrote isn't a table's (no statement of it prepares for that), tagEqAsTagIs's
 *  alone. (db: an oo1 DB with the tables.) */
export function tagsRewritten(db, sql) {
  const one = tagEqAsTagIs(sql), two = tagEqAsTagIs(tagTestsAsTagCol(sql));
  if (two === one) return one;
  // (Each statement prepared, not run: one that fails for anything else, as the SQL
  // would anyway, isn't ours to judge.)
  const ks = tokens(two);
  let from = 0;
  for (const k of [...ks.filter((x) => x.s === ";"), { at: two.length }]) {
    const st = two.slice(from, k.at);
    from = k.at + 1;
    if (!st.trim()) continue;
    try { db.prepare(st).finalize(); } catch (e) { if (/\b_tag\b/.test(String(e?.message || e))) return one; }
  }
  return two;
}
