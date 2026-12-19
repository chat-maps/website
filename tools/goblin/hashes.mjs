// A build's hashes, for comparing two builds exactly (#432): what changed from one to the
// next, file by file and piece by piece, without decoding them. Into OUT:
//   files.sha256        every file of the packs and the name index: sha256sum's lines
//   tiles.tsv.gz        each tile: quadkey, zoom, tip, bytes, then a hash of each of its
//                       pieces in the order they're stored (head, way names, each theme,
//                       poi's pieces in its place, huge shapes): js/goblin/tilesbin.js quadkey
//   names/TABLE.bin     each block of the name index's table, in order: 8 bytes of its hash
//   kinds.bin, areas.bin  each block, then each directory piece, of the by-kind and
//                       named-areas copies, as their trees list them: 8 bytes each
// (A hash: sha256's first 8 bytes, hex in tiles.tsv.gz.)
//   node tools/goblin/hashes.mjs PACKS_DIR NAMES_DIR OUT
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { join, relative } from "node:path";
import { readIndex } from "./indexfile.mjs";
import { partsOf, partAt } from "../../js/goblin/parts.js";
import { quadkey } from "../../js/goblin/tilesbin.js";
import { namesTables, entriesOf } from "../../js/goblin/names.js";

const [packs, names, out] = process.argv.slice(2);
if (!out) throw new Error("usage: node tools/goblin/hashes.mjs PACKS_DIR NAMES_DIR OUT");
mkdirSync(out, { recursive: true });
const h8 = (b) => createHash("sha256").update(b).digest().subarray(0, 8);

// Every file, by its path from the folder above both.
const top = join(packs, "..");
const lines = [];
const walk = (d) => {
  if (!existsSync(d)) return;
  for (const f of readdirSync(d).sort()) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else lines.push(`${createHash("sha256").update(readFileSync(p)).digest("hex")}  ${relative(top, p)}`);
  }
};
walk(packs);
walk(names);
writeFileSync(join(out, "files.sha256"), lines.join("\n") + "\n");

// A pack's bytes (its parts, read as asked: [part's file] -> its bytes, the last kept).
const reader = (dir, parts) => {
  let file = null, bytes = null;
  return (at, length) => {
    const p = partAt(parts, at);
    if (p.file !== file) { file = p.file; bytes = readFileSync(join(dir, file)); }
    if (at - p.start + length > bytes.length) throw new Error(`hashes: ${file}: shorter than its index says`);
    return bytes.subarray(at - p.start, at - p.start + length);
  };
};

// The tiles' pieces.
const index = readIndex(packs);
const tileParts = index.parts ? partsOf(index.parts, "tiles") : [{ file: index.pack, start: 0 }];
const readTile = reader(packs, tileParts);
const rows = [];
for (const t of index.tiles) {
  const sizes = [t.head, t.wayNames || 0, ...t.chunks.flatMap((c, i) => (i === 0 && t.pieces ? t.pieces : [c])), t.big || 0];
  let at = t.offset;
  const hs = sizes.map((n) => { const h = n ? h8(readTile(at, n)).toString("hex") : "-"; at += n; return h; });
  rows.push([quadkey(t) || "-", t.zoom, t.tip, t.bytes, ...hs].join("\t"));
}
writeFileSync(join(out, "tiles.tsv.gz"), gzipSync(rows.join("\n") + "\n"));

// The name index's blocks: each table's lists, down its levels.
if (existsSync(join(names, "index.json"))) {
  const ni = namesTables(JSON.parse(readFileSync(join(names, "index.json"), "utf8")));
  mkdirSync(join(out, "names"), { recursive: true });
  for (const [name, t] of Object.entries(ni.tables)) {
    if (!t.parts) continue;
    const read = reader(names, t.parts);
    let list = t.pages;
    for (let l = 0; l < (t.levels || 0); l++) list = list.flatMap(([, at, n]) => entriesOf(JSON.parse(gunzipSync(read(at, n)).toString("utf8"))));
    writeFileSync(join(out, "names", `${name}.bin`), Buffer.concat(list.map(([, at, n]) => h8(read(at, n)))));
  }
}

// The copies' blocks and directory pieces (js/goblin/index.js fromKinds' tree).
for (const stem of ["kinds", "areas"]) {
  const c = index[stem];
  if (!c?.index) continue;
  const dir = JSON.parse(readFileSync(join(packs, c.index), "utf8"));
  const read = reader(packs, partsOf(dir.parts, stem));
  const blocks = [], dirs = [];
  const visit = (refs, [base, dirBase]) => {
    for (const [, at, length, , level, , b = base, d = dirBase] of refs) {
      const bytes = read((level ? d : b) + at, length);
      if (!level) blocks.push(h8(bytes));
      else { dirs.push(h8(bytes)); visit(JSON.parse(gunzipSync(bytes).toString("utf8")), [b, d]); }
    }
  };
  visit(dir.refs, [0, 0]);
  writeFileSync(join(out, `${stem}.bin`), Buffer.concat([...blocks, ...dirs]));
  console.log(`hashes: ${stem}: ${blocks.length} blocks, ${dirs.length} directory pieces`);
}
console.log(`hashes: ${lines.length} files, ${rows.length} tiles`);
