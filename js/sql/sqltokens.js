// The SQL page's tokenizer: SQL as words, strings, numbers, parameters and operators, by
// their place in it (comments and space left out). The tag rewrite (tageq.js) and the
// SQL page's other readers of SQL (shapesql.js) use it. It imports nothing (#884:
// test/sqlboundary.test.mjs).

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
export const isName = (k) => k?.t === "word" || k?.t === "ident";

// How many of the SQL's statements give rows (they start with select, with or values): the
// page shows one result, so more than one is refused (db.js), not run with all but the
// first's rows lost.
export function resultCount(sql) {
  let n = 0, first = true;
  for (const t of tokens(sql)) {
    if (t.t === "op" && t.s === ";") { first = true; continue; }
    if (first && t.t === "word" && /^(select|with|values)$/i.test(t.s)) n++;
    first = false;
  }
  return n;
}
