// The SQL page's named parameters (sql.js): :place, @place or $place in a query, each a
// box under it, its value bound when the query runs (a link keeps the values).

/** A query's parameters' names, as written (":place"), in order, each once: not in a
 *  string, a quoted name or a comment. */
export function paramsOf(sql) {
  const out = [];
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const end = ch === "[" ? "]" : ch;
      for (i++; i < sql.length && sql[i] !== end; i++);
    } else if (ch === "-" && sql[i + 1] === "-") {
      for (; i < sql.length && sql[i] !== "\n"; i++);
    } else if (ch === "/" && sql[i + 1] === "*") {
      const j = sql.indexOf("*/", i + 2);
      i = j < 0 ? sql.length : j + 1;
    } else if ((ch === ":" || ch === "@" || ch === "$") && /[A-Za-z_]/.test(sql[i + 1] || "") && !(ch === ":" && sql[i - 1] === ":")) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i + 1));
      const name = ch + m[0];
      if (!out.includes(name)) out.push(name);
      i += m[0].length;
    }
  }
  return out;
}

/** A box's text as a value to bind: a number if it reads as one, NULL if empty, else text. */
export function valueOf(text) {
  const t = String(text ?? "");
  if (t === "") return null;
  return /^-?(\d+\.?\d*|\.\d+)$/.test(t.trim()) ? Number(t) : t;
}
