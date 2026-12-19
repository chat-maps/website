// test/columns.test.mjs's and test/goblin-probe.test.mjs's sample tile.
import { readFileSync } from "node:fs";
// A tile of n records from the catalog's tags, some named, some with a value too rare to
// keep (stripped), some with a common one, of every type.
export function sampleRecords(n, seed = 7) {
  const catalog = JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url)));
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  return Array.from({ length: n }, (_, i) => {
    const l = catalog[Math.floor(rnd() * catalog.length) % 25];
    const tags = Object.fromEntries(Object.entries(l.tags).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v === "*" ? "yes" : String(v).replace(/^[<>]=?/, "")]));
    if (rnd() < 0.4) tags.name = `Place ${i}`;
    if (rnd() < 0.3) tags.sport = `Ice Hockey ${Math.floor(rnd() * 1000)}`; // (rare: stripped)
    else if (rnd() < 0.3) tags.sport = "Ice Hockey"; // (not a word, but common: kept)
    if (rnd() < 0.5) tags.surface = rnd() < 0.5 ? "asphalt" : "gravel";
    return { t: "nwr"[Math.floor(rnd() * 3)], id: i, tags };
  });
}
