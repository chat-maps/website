// Brand statistics from a planet-wide dump of shops and amenities: per
// country, tag (shop=convenience, amenity=cafe, …) and brand, how many there
// are, how many are mapped as areas and their median footprint, how many are
// open 24/7, sell fuel or are private. Issue #7: which convenience-store
// brands are grocers (tools/brands/brand-lists.mjs).
//
// The dump (about 20M features, 1.8 GB):
//   osmium tags-filter planet.osm.pbf nwr/shop=supermarket,convenience,… nwr/amenity=… -o pois.osm.pbf
//   osmium export pois.osm.pbf -f geojsonseq --geometry-types=point,polygon -a type,id -o pois.geojsonseq
//   zstd -19 pois.geojsonseq
// published at https://chat-maps-r2.cldellow.com/pbfs/pois.geojsonseq.zst. Countries:
// OpenStreetMap's, from tools/brands/countries.mjs: a shop's country is the
// smallest administrative boundary with an ISO 3166-1 code around it, as the
// app finds a map's (issue #7).
//
//   node tools/brands/countries.mjs chatmaps-areas.osm.pbf boundaries.fgb > countries.geojsonseq
//   node tools/brands/scan.mjs pois.geojsonseq.zst countries.geojsonseq > all.tsv
//   awk -F'\t' 'NR==1 || ($3!="*" && $3 !~ /^n:/ && $5>=5 && $1!="ALL")' all.tsv > tools/brands/brand-stats.tsv
//
// all.tsv also has each country's totals per tag (brand "*"), brands keyed
// by name ("n:…") and worldwide rows (country "ALL"); brand-stats.tsv keeps
// the brands (a brand:wikidata, or "b:" and the brand tag) with 5 or more.
// Takes about 10 minutes.
import fs from "node:fs";
import zlib from "node:zlib";
import readline from "node:readline";

const [, , src, ctyFile] = process.argv;

// ---- countries: 1° grid of candidate pieces, ray casting; the smallest country wins ----
const pieces = fs.readFileSync(ctyFile, "utf8").split("\n").filter(Boolean).map((line) => {
  const f = JSON.parse(line);
  const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [];
  return { code: f.properties.iso, area: f.properties.area, polys };
});
const grid = new Map();
pieces.forEach((c, i) => {
  for (const poly of c.polys) {
    let [w, s, e, n] = [180, 90, -180, -90];
    for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    for (let x = Math.floor(w); x <= Math.floor(e); x++) for (let y = Math.floor(s); y <= Math.floor(n); y++) {
      const k = x * 1000 + y;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([i, poly]);
    }
  }
});
function inRing(x, y, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const ctyCache = new Map();
function countryOf(x, y) {
  const ck = `${x.toFixed(2)},${y.toFixed(2)}`;
  if (ctyCache.has(ck)) return ctyCache.get(ck);
  let found = "??", best = Infinity;
  const cands = grid.get(Math.floor(x) * 1000 + Math.floor(y)) || [];
  for (const [i, poly] of cands) {
    if (pieces[i].area < best && inRing(x, y, poly[0]) && !poly.slice(1).some((h) => inRing(x, y, h))) {
      found = pieces[i].code;
      best = pieces[i].area;
    }
  }
  if (ctyCache.size < 2e6) ctyCache.set(ck, found);
  return found;
}

// ---- geometry ----
function ringArea(r) {
  // m², local equirectangular
  const lat0 = (r[0][1] * Math.PI) / 180, kx = 111320 * Math.cos(lat0), ky = 110540;
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] * kx) * (r[i][1] * ky) - (r[i][0] * kx) * (r[j][1] * ky);
  return Math.abs(a / 2);
}
function pointAndArea(g) {
  if (g.type === "Point") return [g.coordinates, null];
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : null;
  if (!polys) { const c = g.coordinates.flat(3); return [[c[0], c[1]], null]; }
  let area = 0;
  for (const p of polys) area += ringArea(p[0]) - p.slice(1).reduce((s, h) => s + ringArea(h), 0);
  const r = polys[0][0];
  let sx = 0, sy = 0;
  for (const [x, y] of r) { sx += x; sy += y; }
  return [[sx / r.length, sy / r.length], area];
}

// ---- what to record ----
const NAMED = new Set([
  "shop=supermarket", "shop=convenience", "shop=greengrocer", "shop=deli", "shop=general", "shop=health_food",
  "shop=chemist", "shop=hardware", "shop=doityourself", "shop=alcohol", "shop=wine", "shop=beverages",
  "amenity=cafe", "amenity=fast_food", "amenity=pharmacy", "amenity=fuel", "amenity=pub", "amenity=bar",
]);
const KEYS = ["shop", "amenity", "leisure", "healthcare", "landuse"];
const agg = new Map();
const SAMPLES = 64;
function rec(country, tag, brand, label, area, p) {
  const k = `${country}\t${tag}\t${brand}`;
  let r = agg.get(k);
  if (!r) agg.set(k, (r = { label, n: 0, poly: 0, areas: [], h24: 0, fuel: 0, priv: 0, labels: null }));
  r.n++;
  if (area !== null) {
    r.poly++;
    if (r.areas.length < SAMPLES) r.areas.push(area);
    else { const j = Math.floor(Math.random() * r.poly); if (j < SAMPLES) r.areas[j] = area; }
  }
  if (p.opening_hours === "24/7") r.h24++;
  if (tag.startsWith("shop=") && (p.amenity === "fuel" || Object.keys(p).some((k) => k.startsWith("fuel:")))) r.fuel++;
  if (p.access === "private" || p.access === "customers" || p.access === "no") r.priv++;
}

const rl = readline.createInterface({ input: fs.createReadStream(src).pipe(zlib.createZstdDecompress()), crlfDelay: Infinity });
let lines = 0;
const t0 = Date.now();
for await (const line of rl) {
  if (!line) continue;
  lines++;
  if (lines % 1e6 === 0) process.stderr.write(`${lines / 1e6}M ${((Date.now() - t0) / 1000) | 0}s agg=${agg.size}\n`);
  let f;
  try { f = JSON.parse(line.charCodeAt(0) === 30 ? line.slice(1) : line); } catch { continue; }
  const p = f.properties || {};
  const [[x, y], area] = pointAndArea(f.geometry);
  const c = countryOf(x, y);
  const tags = [];
  for (const k of KEYS) if (p[k]) tags.push(k === "healthcare" ? "healthcare=*" : `${k}=${p[k]}`);
  if (p.building === "school") tags.push("building=school" + (p.amenity ? "+amenity" : ""));
  for (const tag of tags) {
    rec(c, tag, "*", "", area, p);
    if (!NAMED.has(tag)) continue;
    const brand = p["brand:wikidata"] ? p["brand:wikidata"] : p.brand ? "b:" + p.brand.toLowerCase() : p.name ? "n:" + p.name.toLowerCase() : "";
    if (!brand) continue;
    const label = p.brand || p.name || "";
    rec(c, tag, brand, label, area, p);
    rec("ALL", tag, brand, label, area, p);
  }
}
process.stderr.write(`done ${lines} lines agg=${agg.size} ${((Date.now() - t0) / 1000) | 0}s\n`);
const med = (a) => { if (!a.length) return ""; const s = [...a].sort((x, y) => x - y); return Math.round(s[s.length >> 1]); };
process.stdout.write("country\ttag\tbrand\tlabel\tn\tpoly\tmedian_m2\th24\tfuel\tprivate\n");
for (const [k, r] of agg) {
  // drop one-off names to keep the file small
  if (r.n < 2 && !k.endsWith("\t*")) continue;
  process.stdout.write(`${k}\t${r.label.replace(/[\t\n]/g, " ")}\t${r.n}\t${r.poly}\t${med(r.areas)}\t${r.h24}\t${r.fuel}\t${r.priv}\n`);
}
