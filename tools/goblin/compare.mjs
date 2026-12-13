// Compares containment (js/plugins/inside, skiarea; shops in malls) between a local GOB and a goblin sidecar.
//   [BB='[w,s,e,n]'] [SKI=1] node tools/goblin/compare.mjs LOCAL.gob SIDECAR_DIR
import { open, readFile } from 'node:fs/promises';
import { openGob } from '../../js/gob/index.js';
import { openGoblin } from '../../js/goblin/index.js';
import { makeFilter } from '../../js/core/filters.js';
import { inArea } from '../../js/core/area.js';
import * as inside from '../../js/plugins/inside/index.js';
import * as ski from '../../js/plugins/skiarea/index.js';
const [gobPath, sideDir] = process.argv.slice(2);
const fh = await open(gobPath);
const gob = await openGob({ read: async (o, n) => { const b = Buffer.alloc(n); await fh.read(b, 0, n, o); return new Uint8Array(b.buffer, b.byteOffset, n); } });
const side = await openGoblin('local', { fetch: async (u) => new Response(await readFile(sideDir + u.slice('local'.length))) });
const BB = process.env.BB ? JSON.parse(process.env.BB) : [-80.62, 43.38, -80.38, 43.53];
const q = (src, rules) => src.query({ bbox: BB, filter: makeFilter(['rules', rules]), maxExtraTiles: 200 }).then((fc) => fc.features);
const key = (f) => f.properties['@type'] + '/' + f.properties['@id'];
const isArea = (g) => /Polygon/.test(g?.type || '');
async function compare(label, run) {
  const [a, b] = [await run(gob), await run(side)];
  let same = 0, diff = [], onlyA = 0;
  for (const [k, v] of a) { if (!b.has(k)) { onlyA++; diff.push([k, v, '(not an area in goblin)']); continue; } if (JSON.stringify(v) === JSON.stringify(b.get(k))) same++; else diff.push([k, v, b.get(k)]); }
  console.log(`\n== ${label}: ${a.size} containers; ${same} same, ${diff.length - onlyA} differ, ${onlyA} not areas in goblin, of which ${diff.filter((d) => typeof d[2] === 'string' && JSON.stringify(d[1]) !== '[]').length} have contents`); diff.sort((x, y) => (typeof x[2] === 'string') - (typeof y[2] === 'string'));
  for (const d of diff.slice(0, 8)) console.log('  ', d[0], '| gob:', JSON.stringify(d[1]).slice(0, 110), '| goblin:', JSON.stringify(d[2]).slice(0, 110));
}
for (const kind of inside.KINDS) {
  await compare(`inside: ${JSON.stringify(kind.match)}`, async (src) => {
    const areas = (await q(src, [kind.match])).filter((f) => isArea(f.geometry));
    const found = await q(src, kind.contents.flatMap((c) => c.rules));
    return new Map([...inside.contentsOf(areas, found, kind)].map(([a, t]) => [key(a), t.map((x) => x.name).sort()]));
  });
}
await compare('shops in malls', async (src) => {
  const malls = (await q(src, [{ shop: 'mall' }])).filter((f) => isArea(f.geometry));
  const shops = (await q(src, [{ shop: true }, { amenity: ['restaurant', 'fast_food', 'cafe', 'bank'] }])).filter((f) => f.properties.shop !== 'mall');
  const pt = (f) => (f.geometry.type === 'Point' ? f.geometry.coordinates : null);
  return new Map(malls.map((m) => [key(m), shops.filter((s) => pt(s) && inArea(pt(s), [m.geometry])).map(key).sort()]));
});
await compare('ski areas', async (src) => {
  const areas = (await q(src, [{ landuse: 'winter_sports' }])).filter((f) => isArea(f.geometry));
  const found = await q(src, [{ 'piste:type': 'downhill' }, { aerialway: true }]);
  return new Map([...ski.contentsOf(areas, found)].map(([a, c]) => [key(a), { m: Object.fromEntries(Object.entries(c.metres).map(([k, v]) => [k, Math.round(v / 10) * 10])), runs: c.runs, lifts: c.lifts }]));
});
if (process.env.SKI) {
  const run = async (src) => { const areas = (await q(src, [{ landuse: 'winter_sports' }])).filter((f) => isArea(f.geometry)); const found = await q(src, [{ 'piste:type': 'downhill' }, { aerialway: true }]); return new Map([...ski.contentsOf(areas, found)].map(([a, c]) => [key(a), { name: a.properties.name, c }])); };
  const [a, b] = [await run(gob), await run(side)];
  for (const [k, { name, c }] of a) { const d = b.get(k)?.c; const tot = (m) => Object.values(m).reduce((x, y) => x + y, 0);
    console.log((name || k).padEnd(28), 'runs same:', JSON.stringify(c.runs) === JSON.stringify(d.runs), ' lifts same:', JSON.stringify(c.lifts) === JSON.stringify(d.lifts), ` km ${(tot(c.metres) / 1000).toFixed(2)} vs ${(tot(d.metres) / 1000).toFixed(2)} (${(100 * (tot(d.metres) - tot(c.metres)) / (tot(c.metres) || 1)).toFixed(2)}%)`); }
}
