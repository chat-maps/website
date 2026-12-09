// Reading an Excel workbook (.xlsx), as Google Sheets exports one: each
// sheet's cells with their values, the link behind a cell, and whether a
// number is shown as a date, a percentage or money. Only what a map needs
// from a spreadsheet; no styles beyond number formats, no formulas (their
// last values are in the file).
//
// An .xlsx is a zip of XML files. The zip is read here, inflated with the
// browser's DecompressionStream; the XML is read with regular expressions,
// which is enough for files a spreadsheet program writes (and works in
// workers and tests, which have no DOMParser).

/**
 * The workbook in `bytes` (an ArrayBuffer or Uint8Array).
 * @returns {Promise<{sheets: {name: string, rows: (Cell|null)[][]}[]}>}
 *   Cell: { v: number|string|boolean, kind: "number"|"date"|"percent"|"money"|"text"|"bool", link?: string }.
 *   A date's v is "YYYY-MM-DD" (or with a time, "YYYY-MM-DDTHH:MM").
 */
export async function readXlsx(bytes) {
  const files = await unzip(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const text = async (name) => (files.has(name) ? new TextDecoder().decode(await files.get(name)()) : "");
  const strings = sharedStrings(await text("xl/sharedStrings.xml"));
  const kinds = formatKinds(await text("xl/styles.xml"));
  const targets = rels(await text("xl/_rels/workbook.xml.rels"));
  const sheets = [];
  for (const s of tags(await text("xl/workbook.xml"), "sheet")) {
    const target = targets.get(s["r:id"]);
    if (!target) continue;
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const relsPath = path.replace(/([^/]+)$/, "_rels/$1.rels");
    sheets.push({ name: unescape(s.name || ""), rows: sheetRows(await text(path), strings, kinds, rels(await text(relsPath))) });
  }
  return { sheets };
}

// ---- zip ----

// The files in a zip: name -> () => Promise<Uint8Array>, read when asked.
async function unzip(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("not a zip file (an .xlsx is one)");
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("damaged zip directory");
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    out.set(name, async () => {
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = b.subarray(start, start + size);
      if (method === 0) return data;
      if (method !== 8) throw new Error(`zip: compression ${method} isn't supported`);
      return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    });
  }
  return out;
}

// ---- XML ----

const unescape = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (_, hex, dec, name) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(+dec) : { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[name.toLowerCase()]);

// The attributes of every <name …> tag in `xml`.
function tags(xml, name) {
  const out = [];
  for (const m of xml.matchAll(new RegExp(`<${name}\\b([^>]*?)/?>`, "g"))) out.push(attrs(m[1]));
  return out;
}
const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, k, v]) => [k, unescape(v)]));

// A relationships file: Id -> Target.
const rels = (xml) => new Map(tags(xml, "Relationship").map((r) => [r.Id, r.Target]));

// The text of each <si> (a run's text joined; phonetic hints left out).
function sharedStrings(xml) {
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(([, si]) => unescape([...si.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
}

// Number formats Excel numbers without writing them out: dates and percentages.
const BUILTIN = { 9: "percent", 10: "percent" };
for (const id of [14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]) BUILTIN[id] = "date";
for (const id of [5, 6, 7, 8, 42, 44]) BUILTIN[id] = "money";

/** What a number format shows a number as: "date", "percent", "money" or "number". */
export function formatKind(code) {
  // A currency sign, written as text ("$"), escaped (\$) or as Google writes it ([$$]); not a locale ([$-409]).
  if (/[$€£¥]/.test(String(code).replace(/\[\$-[0-9a-f]+\]/gi, ""))) return "money";
  // Leave out what isn't the number: quoted text, escapes, [Red] and the like.
  const bare = String(code).replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, "");
  if (/%/.test(bare)) return "percent";
  if (/[dmyh]/i.test(bare.replace(/General/gi, ""))) return "date";
  return "number";
}

// Each cell style (a cell's s="…") -> what its numbers are shown as.
function formatKinds(xml) {
  const codes = new Map(tags(xml, "numFmt").map((f) => [+f.numFmtId, f.formatCode]));
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] || "";
  return tags(xfs, "xf").map((x) => {
    const id = +(x.numFmtId || 0);
    return codes.has(id) ? formatKind(codes.get(id)) : BUILTIN[id] || "number";
  });
}

// "AB12" -> [row 11, column 27]: from 0.
function cellRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64;
  return [+m[2] - 1, col - 1];
}

// Excel's day count (from 1900, with its 29 February 1900) as a date.
export function excelDate(serial) {
  const ms = Math.round((serial - 25569) * 86400) * 1000;
  const iso = new Date(ms).toISOString();
  return serial % 1 ? iso.slice(0, 16) : iso.slice(0, 10);
}

function sheetRows(xml, strings, kinds, links) {
  const rows = [];
  const put = (r, c, cell) => { (rows[r] ||= [])[c] = cell; };
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const a = attrs(m[1]);
    const at = cellRef(a.r || "");
    if (!at || m[2] === undefined) continue;
    const raw = /<v>([\s\S]*?)<\/v>/.exec(m[2])?.[1];
    let cell = null;
    if (a.t === "s") cell = raw === undefined ? null : { v: strings[+raw] ?? "", kind: "text" };
    else if (a.t === "inlineStr") cell = { v: unescape([...m[2].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")), kind: "text" };
    else if (a.t === "str") cell = raw === undefined ? null : { v: unescape(raw), kind: "text" };
    else if (a.t === "b") cell = raw === undefined ? null : { v: raw === "1", kind: "bool" };
    else if (a.t === "e") cell = null; // #N/A, #DIV/0!: nothing to show
    else if (raw !== undefined && raw !== "" && Number.isFinite(+raw)) {
      const kind = kinds[+(a.s || 0)] || "number";
      cell = kind === "date" ? { v: excelDate(+raw), kind } : { v: +raw, kind };
    }
    if (cell && !(cell.kind === "text" && cell.v === "")) put(...at, cell);
  }
  // Links: a cell's (or a range's) web address.
  for (const h of tags(xml, "hyperlink")) {
    const url = links.get(h["r:id"]);
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const [from, to = from] = String(h.ref || "").split(":").map(cellRef);
    if (!from || !to) continue;
    for (let r = from[0]; r <= to[0]; r++) for (let c = from[1]; c <= to[1]; c++) {
      const cell = rows[r]?.[c];
      if (cell) cell.link = url;
      else put(r, c, { v: url, kind: "text", link: url });
    }
  }
  return Array.from(rows, (r) => Array.from(r || [], (c) => c || null));
}
