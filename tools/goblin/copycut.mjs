// WIP, not wired in (#1060): run after a cut, node tools/goblin/copycut.mjs CUT.
// Prototype (#592 follow-up): add the by-kind copy to a region's cut.
// Its blocks: copied as they are, at the build's offsets (sparse, as the tiles are).
// Its directories: rewritten, only the refs that meet the region, into one new part.
// Its root: the top refs that meet the region, their pieces copied as they are.
//   node copycut.mjs CUT
import { readFileSync, writeFileSync, openSync, writeSync, closeSync, existsSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { decodeRoot, encodeRoot } from "../../js/goblin/kindsroot.js";
import { unpack, loadDictionary } from "../../js/goblin/unpack.js";
import { partsOf, partAt } from "../../js/goblin/parts.js";
import { retrying, outlineMeets, placeOutline } from "./region.mjs";

const cut = process.argv[2];
const index = JSON.parse(readFileSync(`${cut}/index.json`, "utf8"));
const base = index.region.of;
const fetchFn = retrying(globalThis.fetch);
const build = await (await fetchFn(`${base}/index.json`)).json();
const meets = index.region.place ? outlineMeets((await placeOutline(index.region.place.osm)).geometry) : (b) => !(b[2] < index.region.bbox[0] || b[0] > index.region.bbox[2] || b[3] < index.region.bbox[1] || b[1] > index.region.bbox[3]);

const readDict = async (id) => new Uint8Array(readFileSync(`${cut}/dicts/${id}.zdict`));
const range = async (file, at, length) => {
  const r = await fetchFn(`${base}/${file}`, { headers: { range: `bytes=${at}-${at + length - 1}` } });
  if (r.status !== 206) throw new Error(`${file}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
};
let fetched = 0, requests = 0;
const t0 = Date.now();

// The root.
const rootFile = build.kinds.root;
const root = decodeRoot(gunzipSync(Buffer.from(await (await fetchFn(`${base}/${rootFile}`)).arrayBuffer())));
const files = partsOf(root.parts, "kinds");
const rangeAt = async (at, length) => { const f = partAt(files, at); fetched += length; requests++; return range(f.file, at - f.start, length); };

// A list of refs, as from() has them: absolute offsets, their bases.
const absolute = (list, [base0, dirBase0]) => list.map((raw) => {
  const b = raw[6] ?? base0, d = raw[7] ?? dirBase0;
  return { raw, abs: (raw[4] ? d : b) + raw[1], bases: [b, d] };
});

// Blocks to copy: [abs, length]; directories rewritten: bytes in the new part.
const blocks = [];
const out = []; // the new part's pieces, in order
let outAt = 0, dirsRead = 0, dirsWritten = 0, dirsReadBytes = 0;
const NEW_PART = files.at(-1).start + 2 ** 33; // (past the build's last part, whatever its size)
const queue = [];
let running = 0;
const limit = (fn) => new Promise((yes, no) => { const go = () => { running++; fn().then(yes, no).finally(() => { running--; queue.shift()?.(); }); }; running < 32 ? go() : queue.push(go); });

// A directory, rewritten: returns its new [abs, length], or null if nothing in it meets.
async function rewrite(abs, length, bases) {
  const bytes = await limit(() => rangeAt(abs, length));
  dirsRead++; dirsReadBytes += length;
  const list = JSON.parse(new TextDecoder().decode(await unpack(bytes, readDict)));
  const kids = absolute(list, bases).filter((k) => meets(k.raw[0]));
  const kept = (await Promise.all(kids.map(async (k) => {
    if (!k.raw[4]) { blocks.push([k.abs, k.raw[2]]); return [k, k.abs, k.raw[2]]; }
    const r = await rewrite(k.abs, k.raw[2], k.bases);
    return r && [k, ...r];
  }))).filter(Boolean);
  if (!kept.length) return null;
  const rows = kept.map(([k, at, len]) => {
    const r = [...k.raw];
    while (r.length < 8) r.push(null);
    r[1] = at; r[2] = len; r[6] = 0; r[7] = 0;
    return r;
  });
  const z = gzipSync(JSON.stringify(rows), { level: 9 });
  const at = NEW_PART + outAt;
  out.push(z); outAt += z.length; dirsWritten++;
  return [at, z.length];
}

// The top refs, and their pieces.
let pieceAt = 0;
const pieces = root.lengths.map((length) => { const p = { at: pieceAt, length }; pieceAt += length; return p; });
const keep = root.refs.map((r, i) => i).filter((i) => meets(root.refs[i][0]));
const pieceBytes = await Promise.all(keep.map((i) => limit(async () => { fetched += pieces[i].length; requests++; return range(root.file, pieces[i].at, pieces[i].length); })));
const top = (await Promise.all(keep.map(async (i) => {
  const r = root.refs[i];
  const [b, d] = [r[6], r[7]];
  const abs = (r[4] ? d : b) + r[1];
  if (!r[4]) { blocks.push([abs, r[2]]); return [i, r]; }
  const got = await rewrite(abs, r[2], [b, d]);
  if (!got) return null;
  const n = [...r]; n[1] = got[0]; n[2] = got[1]; n[6] = 0; n[7] = 0;
  return [i, n];
}))).map((x, k) => x && [...x, pieceBytes[k]]).filter(Boolean);
console.log(`walked: ${dirsRead} directories read (${(dirsReadBytes / 1e6).toFixed(1)} MB), ${dirsWritten} written (${(outAt / 1e6).toFixed(1)} MB), ${blocks.length} blocks, ${((Date.now() - t0) / 1e3).toFixed(0)} s`);

// The blocks: neighbours within 32 kB in one read, each part's within its own file.
blocks.sort((a, b) => a[0] - b[0]);
const runs = [];
for (const [at, len] of blocks) {
  const last = runs.at(-1);
  if (last && at - last[1] <= 32768 && partAt(files, at) === partAt(files, last[0]) && at + len - last[0] <= 4 << 20) last[1] = Math.max(last[1], at + len);
  else runs.push([at, at + len]);
}
let blockBytes = 0;
await Promise.all(runs.map(([a, e]) => limit(async () => {
  const bytes = await rangeAt(a, e - a);
  const f = partAt(files, a);
  const fd = openSync(`${cut}/${f.file}`, existsSync(`${cut}/${f.file}`) ? "r+" : "w");
  writeSync(fd, bytes, 0, bytes.length, a - f.start);
  closeSync(fd);
  blockBytes += bytes.length;
})));

// The new part: the rewritten directories.
const parts = [...root.parts, NEW_PART];
writeFileSync(`${cut}/kinds.${parts.length - 1}.pack`, Buffer.concat(out));
// The new root and its pieces.
const newPieces = Buffer.concat(top.map(([, , b]) => b));
const { refs: _r, lengths: _l, parts: _p, ends, ...rest } = root;
const newRoot = { ...rest, parts, file: "kinds.cut.pieces", refs: top.map(([, r]) => r), lengths: top.map(([, , b]) => b.length), ...(ends && { ends: top.map(([i]) => ends[i]) }) };
writeFileSync(`${cut}/kinds.cut.pieces`, newPieces);
writeFileSync(`${cut}/kinds.cut.root.bin`, gzipSync(encodeRoot(newRoot), { level: 9 }));
const { tags, ...kinds } = build.kinds;
index.kinds = { ...kinds, root: "kinds.cut.root.bin" };
writeFileSync(`${cut}/index.json`, JSON.stringify(index));
console.log(`top refs ${top.length} of ${root.refs.length} (pieces ${(newPieces.length / 1e6).toFixed(2)} MB); blocks ${(blockBytes / 1e6).toFixed(1)} MB in ${runs.length} reads; directories ${(outAt / 1e6).toFixed(2)} MB; fetched ${(fetched / 1e6).toFixed(1)} MB in ${requests} requests; ${((Date.now() - t0) / 1e3).toFixed(0)} s`);
