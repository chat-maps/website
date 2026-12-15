// Measures how much of a GOL tile is index (header, root lists, R-tree branches) and leaf entries,
// on a random sample of tiles, to size a per-tile index file.  node tools/gol-spike/measure.mjs [N]
import { BlockSource, openGol, TileReader } from './gol.mjs';
import { allTiles } from '../../js/gob/archive.js';
const src = new BlockSource('https://download.openplanetdata.com/osm/planet/gol/v2/planet-latest.osm.gol', { parallel: 64 });
const gol = await openGol(src);
const tips = [...allTiles(gol.index, gol.zoomLevels).keys()].filter(tip => (gol.index[tip] & 3) >= 2);
console.log(tips.length, 'tiles in the GOL');
const N = +(process.argv[2] || 60);
let seed = 42; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const sample = Array.from({ length: N }, () => tips[Math.floor(rnd() * tips.length)]);
const dv = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const tot = { size: 0, head: 0, branch: 0, leaf: 0, features: 0 };
await Promise.all(sample.map(async (tip) => {
  const t = new TileReader(gol, tip);
  const h = dv(await t.bytes(0, 28));
  const m = { size: h.getUint32(0, true) + 4, head: 28, branch: 0, leaf: 0, features: 0 };
  await Promise.all([8, 12, 16, 20].map(async (ofs) => {
    const rel = h.getInt32(ofs, true); if (!rel) return;
    let p = ofs + rel; const roots = [];
    for (;;) { const b = dv(await t.bytes(p, 8)); const ptr = b.getInt32(0, true); m.head += 8; roots.push(p + (ptr ^ (ptr & 1))); if (ptr & 1) break; p += 8; }
    const isNode = ofs === 8;
    const branch = async (p) => {
      const b = dv(await t.bytes(p, 20 * 256)); const kids = [];
      for (let i = 0; ; i++) { const q = 20 * i, ptr = b.getInt32(q, true); m.branch += 20;
        kids.push((ptr & 2 ? leaf : branch)(p + q + (ptr & ~3))); if (ptr & 1) break; }
      await Promise.all(kids);
    };
    const leaf = async (p) => {
      const b = dv(await t.bytes(p, 32 * 256));
      for (let q = 0; ; ) { const flags = b.getInt32(q + (isNode ? 8 : 16), true); const n = isNode ? 20 + (flags & 4) : 32;
        m.leaf += n; m.features++; q += n; if (flags & 1) break; }
    };
    await Promise.all(roots.map(branch));
  }));
  for (const k in tot) tot[k] += m[k];
}));
const pct = (k) => (100 * tot[k] / tot.size).toFixed(2) + '%';
const planet = 142418778008;
console.log(`${N} tiles, ${(tot.size / 1e6).toFixed(0)} MB, ${tot.features} indexed features, ${src.stats.requests} req`);
console.log(`head+roots ${pct('head')}, branches ${pct('branch')}, leaves ${pct('leaf')}`);
console.log(`planet estimate: head+roots ${(planet * tot.head / tot.size / 1e6).toFixed(0)} MB, branches ${(planet * tot.branch / tot.size / 1e9).toFixed(2)} GB, leaves ${(planet * tot.leaf / tot.size / 1e9).toFixed(1)} GB`);
console.log(`mean per tile: head+roots ${(tot.head / N / 1024).toFixed(1)} KB, branches ${(tot.branch / N / 1024).toFixed(0)} KB, leaves ${(tot.leaf / N / 1024).toFixed(0)} KB`);
