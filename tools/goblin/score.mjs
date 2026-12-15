// Scores a goblin suite run (tools/goblin/suite.mjs) against the GOB's: per message, the
// features both found, those only one did (by how the sidecar keeps them), tags that
// differ, lengths and areas that differ by more than `TOL`, and plugin facts that differ.
//   node tools/goblin/score.mjs GOB.json GOBLIN.json [--detail]
import { readFileSync } from "node:fs";

const [a, b] = process.argv.slice(2, 4).map((f) => JSON.parse(readFileSync(f, "utf8")));
const detail = process.argv.includes("--detail");
// A shape differs if its length or area is off by more than 5% and more than 10 m or 200 m²
// (simplified to ~5 m, a house's area may be off by 10%; that's no difference on a map).
const pct = (x, y) => (x || y ? Math.abs(x - y) / Math.max(x, y) : 0);
const shapeOff = (a, b) => a.type !== b.type || (pct(a.km, b.km) > 0.05 && Math.abs(a.km - b.km) > 0.01) || (pct(a.km2, b.km2) > 0.05 && Math.abs(a.km2 - b.km2) > 0.0002);
// Tags the sidecar leaves out on purpose (tools/goblin/build.mjs NOISE).
const NOISE = /^(source|source:.*|.*:source|note|note:.*|fixme|FIXME|created_by|tiger:.*|check_date.*|attribution|import_uuid|nhd:.*|gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*|geodesk:.*)$/;
const kept = (t) => JSON.stringify(Object.fromEntries(Object.entries(t).filter(([k]) => !NOISE.test(k)).sort()));
let bad = 0;
console.log("message".padEnd(38), "gob  goblin  same  only-gob only-goblin  tags  geom  facts  | bytes gob → goblin");
for (const ra of a.results) {
  const rb = b.results.find((r) => r.text === ra.text);
  for (const la of ra.layers || []) {
    const lb = rb?.layers?.find((l) => l.label === la.label);
    if (!lb || la.error || lb.error) { console.log(ra.text, la.label, "error:", la.error || lb?.error || "missing"); bad++; continue; }
    const s = { same: 0, onlyA: [], onlyATile: [], onlyB: [], tags: [], geom: [], facts: [] };
    for (const [id, fa] of Object.entries(la.features)) {
      const fb = lb.features[id];
      if (!fb) { s.onlyA.push(id); continue; }
      let ok = true;
      if (kept(fa.tags) !== kept(fb.tags)) { s.tags.push(id); ok = false; }
      // Shapes the tiles draw have only a point (or, below 14, a coarse outline) here: not compared.
      if (!fb.tile && !fb.ov && fb.type !== "Point" && shapeOff(fa, fb)) { s.geom.push(`${id} ${fa.type} ${(fa.km ?? fa.km2 ?? 0).toFixed(3)} vs ${fb.type} ${(fb.km ?? fb.km2 ?? 0).toFixed(3)}`); ok = false; }
      if (JSON.stringify(fa.facts) !== JSON.stringify(fb.facts)) { s.facts.push(`${id} ${JSON.stringify(fa.facts).slice(0, 80)} vs ${JSON.stringify(fb.facts).slice(0, 80)}`); ok = false; }
      if (ok) s.same++;
    }
    for (const id of Object.keys(lb.features)) if (!la.features[id]) s.onlyB.push(id);
    const issues = s.onlyA.length + s.onlyB.length + s.tags.length + s.geom.length + s.facts.length;
    if (issues) bad++;
    console.log(ra.text.slice(0, 38).padEnd(38), String(la.n).padStart(4), String(lb.n).padStart(6), String(s.same).padStart(5), String(s.onlyA.length).padStart(8), String(s.onlyB.length).padStart(11), String(s.tags.length).padStart(5), String(s.geom.length).padStart(5), String(s.facts.length).padStart(6), ` | ${(la.bytes / 1e6).toFixed(1)} → ${(lb.bytes / 1e6).toFixed(1)} MB`);
    if (detail) for (const k of ["onlyA", "onlyB", "tags", "geom", "facts"]) if (s[k].length) console.log(`    ${k}: ${s[k].slice(0, 6).join(" | ")}`);
  }
}
console.log(`\n${bad} layer(s) with differences`);
