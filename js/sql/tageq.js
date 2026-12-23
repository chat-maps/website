// tags ->> 'key' = 'value' as tag_is(tags, 'key=value') (#748): pois' tag index reads a
// has_tag()'s tag, and SQLite hands a virtual table a function of a column (tables.js
// xFindFunction), not an = on an expression of one. tag_is is ->>'s = exactly (NULL where
// the key isn't there: NOT and OR as before), and pois takes it as it takes has_tag.
//
// Only where the SQL can't mean anything else: a string literal on the right, the key a
// label ('name', '$.name' or '$."addr:street"', with no = in it), and nothing either side
// that binds tighter than = (x || tags ->> 'k' = 'v' is (x || …) = 'v': left as it is).

const WORD = /[A-Za-z_][A-Za-z0-9_$]*/y;
const OPS = ["->>", "->", "||", "==", "!=", "<>", "<=", ">=", "<<", ">>"];

// The SQL's tokens: { t: kind, s: its text, at, end }. (Kinds: word, ident ("…", […],
// `…`), str, num, param, op; space and comments left out.)
export function tokens(sql) {
  const out = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i], at = i;
    if (/\s/.test(c)) { i++; continue; }
    if (sql.startsWith("--", i)) { const n = sql.indexOf("\n", i); i = n < 0 ? sql.length : n + 1; continue; }
    if (sql.startsWith("/*", i)) { const n = sql.indexOf("*/", i + 2); i = n < 0 ? sql.length : n + 2; continue; }
    const close = { "'": "'", '"': '"', "`": "`", "[": "]" }[c];
    if (close) {
      i++;
      for (;;) {
        const n = sql.indexOf(close, i);
        if (n < 0) { i = sql.length; break; }
        i = n + 1;
        if (close !== "]" && sql[i] === close) { i++; continue; } // ('' inside '…')
        break;
      }
      out.push({ t: c === "'" ? "str" : "ident", s: sql.slice(at, i), at, end: i });
      continue;
    }
    WORD.lastIndex = i;
    const w = WORD.exec(sql);
    if (w) { i += w[0].length; out.push({ t: "word", s: w[0], at, end: i }); continue; }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(sql[i + 1] ?? ""))) { const m = /[0-9.]+(e[+-]?[0-9]+)?/iy; m.lastIndex = i; i += m.exec(sql)[0].length; out.push({ t: "num", s: sql.slice(at, i), at, end: i }); continue; }
    if (/[?:@$]/.test(c)) { const m = /[?:@$][A-Za-z0-9_]*/y; m.lastIndex = i; i += m.exec(sql)[0].length; out.push({ t: "param", s: sql.slice(at, i), at, end: i }); continue; }
    const op = OPS.find((o) => sql.startsWith(o, i)) || c;
    i += op.length;
    out.push({ t: "op", s: op, at, end: i });
  }
  return out;
}

export const unquote = (s) => s.slice(1, -1).replaceAll(s[0] + s[0], s[0]);
export const isWord = (k, ...ws) => k?.t === "word" && ws.includes(k.s.toUpperCase());
const isTags = (k) => (k?.t === "word" && k.s.toLowerCase() === "tags") || (k?.t === "ident" && k.s[0] === '"' && unquote(k.s).toLowerCase() === "tags");
export const isName = (k) => k?.t === "word" || k?.t === "ident";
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

/** The SQL with each test of a tag's value (as above) as tag_is(tags, 'key=value'):
 *  value = 'v' (or 'v' = value); and value is not null (or notnull, not null) as
 *  tag_is(tags, 'key'), the key there with any value. */
export function tagEqAsTagIs(sql) {
  const ks = tokens(sql);
  let out = "", from = 0;
  for (let i = 0; i < ks.length; i++) {
    if (!beforeOk(ks[i - 1])) continue;
    let e = tagValue(ks, i), val = null, end;
    if (e && isEq(ks[e.end]) && ks[e.end + 1]?.t === "str") [val, end] = [ks[e.end + 1], e.end + 2];
    else if (e && isWord(ks[e.end], "IS") && isWord(ks[e.end + 1], "NOT") && isWord(ks[e.end + 2], "NULL")) end = e.end + 3;
    else if (e && isWord(ks[e.end], "NOT") && isWord(ks[e.end + 1], "NULL")) end = e.end + 2;
    else if (e && isWord(ks[e.end], "NOTNULL")) end = e.end + 1;
    else if (ks[i].t === "str" && isEq(ks[i + 1]) && (e = tagValue(ks, i + 2))) [val, end] = [ks[i], e.end];
    else continue;
    if (!afterOk(ks[end]) || e.key == null || e.key.includes("=")) continue;
    const tag = (val ? `${e.key}=${unquote(val.s)}` : e.key).replaceAll("'", "''");
    out += sql.slice(from, ks[i].at) + `tag_is(${sql.slice(ks[e.from].at, ks[e.to].end)}, '${tag}')`;
    from = ks[end - 1].end;
    i = end - 1;
  }
  return out + sql.slice(from);
}
