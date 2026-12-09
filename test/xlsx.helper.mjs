// A small .xlsx made in memory, for tests (no binary fixtures): a zip of the
// given files, some stored and some deflated, as spreadsheet programs write.

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const deflate = async (b) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());

/** A zip of { name: text }: every other file deflated. */
export async function makeZip(files) {
  const parts = [], dir = [];
  let offset = 0, i = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = new TextEncoder().encode(text), nameB = new TextEncoder().encode(name);
    const method = i++ % 2 ? 0 : 8;
    const data = method ? await deflate(raw) : raw;
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(8, method, true); head.setUint32(14, crc32(raw), true);
    head.setUint32(18, data.length, true); head.setUint32(22, raw.length, true); head.setUint16(26, nameB.length, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(10, method, true); cd.setUint32(16, crc32(raw), true);
    cd.setUint32(20, data.length, true); cd.setUint32(24, raw.length, true); cd.setUint16(28, nameB.length, true); cd.setUint32(42, offset, true);
    parts.push(new Uint8Array(head.buffer), nameB, data);
    dir.push(new Uint8Array(cd.buffer), nameB);
    offset += 30 + nameB.length + data.length;
  }
  const dirLen = dir.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, dir.length / 2, true); end.setUint16(10, dir.length / 2, true);
  end.setUint32(12, dirLen, true); end.setUint32(16, offset, true);
  const all = [...parts, ...dir, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const b of all) { out.set(b, p); p += b.length; }
  return out;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const colName = (c) => { let s = ""; for (c++; c; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };

/**
 * A workbook of sheets { name, rows }: a row's cells are strings (shared
 * strings), numbers, { n, style } (style: "date" | "money" | "percent"),
 * { s, link } (a linked string), or null. Styles as Google Sheets writes them.
 */
export async function makeXlsx(sheets) {
  const strings = [];
  const si = (s) => { let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
  const STYLE = { date: 1, money: 2, percent: 3 };
  const files = {};
  sheets.forEach(({ name, rows }, n) => {
    const links = [];
    const xmlRows = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => {
      const ref = `${colName(c)}${r + 1}`;
      if (v === null || v === undefined) return "";
      if (typeof v === "number") return `<c r="${ref}" s="0"><v>${v}</v></c>`;
      if (typeof v === "string") return `<c r="${ref}" t="s"><v>${si(v)}</v></c>`;
      if ("n" in v) return `<c r="${ref}" s="${STYLE[v.style] || 0}"><v>${v.n}</v></c>`;
      links.push([ref, v.link]);
      return `<c r="${ref}" t="s"><v>${si(v.s)}</v></c>`;
    }).join("")}</row>`).join("");
    const hl = links.length ? `<hyperlinks>${links.map(([ref], i) => `<hyperlink r:id="rId${i + 1}" ref="${ref}"/>`).join("")}</hyperlinks>` : "";
    files[`xl/worksheets/sheet${n + 1}.xml`] = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns:r="r"><sheetData>${xmlRows}</sheetData>${hl}</worksheet>`;
    files[`xl/worksheets/_rels/sheet${n + 1}.xml.rels`] = `<Relationships>${links.map(([, url], i) => `<Relationship Id="rId${i + 1}" Type="hyperlink" Target="${esc(url)}" TargetMode="External"/>`).join("")}</Relationships>`;
  });
  files["xl/sharedStrings.xml"] = `<sst>${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("")}</sst>`;
  files["xl/styles.xml"] = `<styleSheet><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="&quot;$&quot;#,##0"/><numFmt numFmtId="166" formatCode="0.00%"/></numFmts>` +
    `<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="165" applyNumberFormat="1"/><xf numFmtId="166" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  files["xl/workbook.xml"] = `<workbook xmlns:r="r"><sheets>${sheets.map((s, n) => `<sheet name="${esc(s.name)}" sheetId="${n + 1}" r:id="rIdS${n + 1}"/>`).join("")}</sheets></workbook>`;
  files["xl/_rels/workbook.xml.rels"] = `<Relationships>${sheets.map((_, n) => `<Relationship Id="rIdS${n + 1}" Target="worksheets/sheet${n + 1}.xml"/>`).join("")}</Relationships>`;
  return makeZip(files);
}
