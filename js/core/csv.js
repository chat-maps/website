// CSV text as rows of strings: fields in double quotes may hold the
// separator, line breaks and "" for a quote. The separator is guessed from
// the first line: a comma, a semicolon (as open data portals in Europe and
// Opendatasoft's write), a tab or a bar. A byte-order mark is dropped.

const SEPARATORS = [",", ";", "\t", "|"];

/** The separator a CSV's first line uses most, outside quotes. */
export function separatorOf(text) {
  const counts = new Map(SEPARATORS.map((s) => [s, 0]));
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
  }
  const [best, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return n ? best : ",";
}

/** @returns {string[][]} */
export function parseCsv(text) {
  const s = String(text).replace(/^\uFEFF/, "");
  const sep = separatorOf(s);
  const rows = [];
  let row = [], field = "", quoted = false, i = 0;
  const endField = () => { row.push(field); field = ""; };
  const endRow = () => { endField(); rows.push(row); row = []; };
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false;
      } else field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) endField();
    else if (ch === "\n") endRow();
    else if (ch === "\r") { if (s[i + 1] !== "\n") endRow(); }
    else field += ch;
    i++;
  }
  if (field !== "" || row.length) endRow();
  return rows;
}
