// Street crossings, from a local GOB, for the name index (#350: "pin king and university"):
// every point where streets of two or more names meet, the node they share. A way's
// points are its nodes' own, so a shared node is the same point, to the unit, in both.
//   node tools/goblin/crossings.mjs GOB OUT.tsv
// (Or tools/goblin-rs's: goblin-rs crossings GOB OUT.tsv, the same file to the byte, faster:
// CI's goblin-rs job checks they're the same. A change here is a change there.)
// OUT.tsv: a line a point, sorted by x then y (GOB units: js/gob/mercator.js), its names
// after, in the order the GOB first has them there:
//   x <tab> y <tab> name <tab> name [<tab> name …]
// The streets: ways (not areas) with a name and a highway of ROADS.
// Memory: a GOB's names, once, and a strip of its points at a time (STRIPS of them, by x:
// the planet's whole would be GBs): each strip's points go to a file of their own (OUT.tsv's
// folder), read back one strip at a time, then deleted.
import { open, mkdtemp, rm } from "node:fs/promises";
import { openSync, writeSync, closeSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openGob } from "../../js/gob/index.js";

const ROADS = new Set(
  "motorway trunk primary secondary tertiary unclassified residential living_street pedestrian road busway motorway_link trunk_link primary_link secondary_link tertiary_link".split(" "),
);
const STRIPS = 64; // by x: each 2^26 GOB units wide
const stripOf = (x) => Math.floor((x + 2 ** 31) / 2 ** 26);
// (A name written as a field: no tabs or line breaks in it.)
const field = (s) => s.replace(/[\t\n\r]/g, " ");

const [gobPath, outPath] = process.argv.slice(2);
if (!gobPath || !outPath) throw new Error("usage: node tools/goblin/crossings.mjs GOB OUT.tsv");
const fh = await open(gobPath);
const gob = await openGob({ read: async (o, n) => { const b = Buffer.alloc(n); await fh.read(b, 0, n, o); return new Uint8Array(b.buffer, b.byteOffset, n); } }, { tileCacheSize: 4 });

const tmp = await mkdtemp(join(dirname(resolve(outPath)), ".crossings-"));
const files = Array.from({ length: STRIPS }, (_, s) => openSync(join(tmp, `${s}.bin`), "w"));
// Each strip's points so far, (x, y, name id) as 12 bytes, written out every FLUSH of them.
const FLUSH = 1 << 16;
const pending = Array.from({ length: STRIPS }, () => ({ buf: Buffer.alloc(12 * FLUSH), n: 0 }));
const flush = (s) => {
  const p = pending[s];
  if (p.n) writeSync(files[s], p.buf, 0, 12 * p.n);
  p.n = 0;
};
const names = [];
const nameId = new Map();
let ways = 0, points = 0;
for (const tip of gob.catalog.tiles.keys()) {
  const t = await gob.loadTile(tip);
  for (let i = t.nodeCount; i < t.nodeCount + t.wayCount; i++) {
    const tags = t.tags[i];
    if (!tags || !ROADS.has(tags.highway) || !tags.name) continue;
    const f = t.feature(i);
    if (f.area || !f.coords) continue;
    const name = field(tags.name);
    let id = nameId.get(name);
    if (id === undefined) nameId.set(name, (id = names.push(name) - 1));
    ways++;
    const c = f.coords;
    for (let k = 0; k < c.length; k += 2) {
      const s = stripOf(c[k]);
      const p = pending[s];
      p.buf.writeInt32LE(c[k], 12 * p.n);
      p.buf.writeInt32LE(c[k + 1], 12 * p.n + 4);
      p.buf.writeUInt32LE(id, 12 * p.n + 8);
      if (++p.n === FLUSH) flush(s);
      points++;
    }
  }
}
await fh.close();
for (let s = 0; s < STRIPS; s++) flush(s), closeSync(files[s]);

const out = openSync(outPath, "w");
let crossings = 0;
for (let s = 0; s < STRIPS; s++) {
  const b = readFileSync(join(tmp, `${s}.bin`));
  const n = b.length / 12;
  const xs = new Int32Array(n), ys = new Int32Array(n), ids = new Uint32Array(n);
  for (let i = 0; i < n; i++) (xs[i] = b.readInt32LE(12 * i)), (ys[i] = b.readInt32LE(12 * i + 4)), (ids[i] = b.readUInt32LE(12 * i + 8));
  // By x, then y, then as they came (the GOB's order).
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, c) => xs[a] - xs[c] || ys[a] - ys[c] || a - c);
  const lines = [];
  for (let i = 0; i < n; ) {
    const x = xs[order[i]], y = ys[order[i]];
    const at = [];
    for (; i < n && xs[order[i]] === x && ys[order[i]] === y; i++) if (!at.includes(ids[order[i]])) at.push(ids[order[i]]);
    if (at.length > 1) lines.push(`${x}\t${y}\t${at.map((id) => names[id]).join("\t")}\n`);
  }
  crossings += lines.length;
  if (lines.length) writeSync(out, lines.join(""));
}
closeSync(out);
await rm(tmp, { recursive: true });
console.log(`${ways} named streets, ${points} points, ${names.length} names: ${crossings} crossings`);
