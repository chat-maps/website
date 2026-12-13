// Runs the spike's queries against the planet GOL and prints features, requests, bytes and time.
//   node tools/gol-spike/run.mjs
// Environment: BLOCK (bytes per range request, default 65536), PAR (requests in flight, default 16),
// Q (run only queries whose name contains this), CLIP=1 (relation members only from the query's tiles),
// KEYS=1 (list the GOL's indexed keys), GOB=0 (skip the same query against the planet GOB).
import { BlockSource, openGol, query } from './gol.mjs';
import { boxFromBbox } from '../../js/gob/mercator.js';
import { openGob, matchTags } from '../../js/gob/index.js';
const URL = 'https://download.openplanetdata.com/osm/planet/gol/v2/planet-latest.osm.gol';
const block = +(process.env.BLOCK || 65536);
const src = new BlockSource(URL, { block, parallel: +(process.env.PAR || 16) });
let t0 = performance.now();
const gol = await openGol(src);
console.log('open', Math.round(performance.now() - t0), 'ms', src.stats, 'rev', gol.revision, gol.timestamp.toISOString(), 'indexed keys', gol.categories.size);
if (process.env.KEYS) console.log([...gol.categories].map(([k, c]) => `${gol.strings[k]}:${c}`).join(' '));
const Q = [
  ['GRT bus routes', [-80.6, 43.42, -80.45, 43.5], { type: 'route', route: 'bus' }, ['relation']],
  ['Whistler pistes', [-123.0, 50.05, -122.85, 50.13], { 'piste:type': '*' }, ['way', 'relation']],
  ['Paris cafes', [2.30, 48.84, 2.38, 48.88], { amenity: 'cafe' }, ['node', 'way']],
  ['Waterloo waterways', [-80.6, 43.42, -80.45, 43.5], { waterway: '*' }, ['way']],
  ['Waterloo buildings', [-80.6, 43.42, -80.45, 43.5], { building: '*' }, ['way']],
];
const only = process.env.Q;
const useGob = process.env.GOB !== '0';
for (const [name, bbox, spec, types] of Q) {
  if (only && !name.includes(only)) continue;
  src.blocks.clear(); src.stats = { requests: 0, bytes: 0 };
  t0 = performance.now();
  const r = await query(gol, boxFromBbox(bbox), spec, types, { clip: !!process.env.CLIP });
  const pts = r.features.reduce((a, f) => a + (f.coords ? f.coords.length / 2 : 1) + (f.members || []).reduce((b, m) => b + (m.coords ? m.coords.length / 2 : 1), 0), 0);
  console.log(`${name}: ${r.features.length} features (${pts} points), ${r.tiles} tiles, ${src.stats.requests} req, ${(src.stats.bytes / 1e6).toFixed(1)} MB, ${Math.round(performance.now() - t0)} ms`, JSON.stringify(r.counts), r.features.some(f => f.members) ? `scan ${r.scan.requests} req ${(r.scan.bytes / 1e6).toFixed(1)} MB; members ${JSON.stringify(r.memberStats)}` : '');
  if (useGob) {
    const gob = await openGob();             // fresh per query: no tiles cached from the last one
    t0 = performance.now();
    const fc = await gob.query({ bbox, filter: matchTags(spec, { types }) });
    console.log(`  GOB: ${fc.features.length} features, ${fc.stats.tiles + fc.stats.extraTiles} tiles, ${(fc.stats.downloaded / 1e6).toFixed(1)} MB, ${Math.round(performance.now() - t0)} ms`);
  }
}
