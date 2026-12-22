// The map as a SQL query (#?): "Open as SQL" in the map's menu opens sql.html with the
// query its layers make, over the SQL page's pois table (js/sql/tables.js). Each layer of
// OSM tags is a select (one for each of its tag patterns, and each of the map's places),
// joined with union, which drops a feature that two of them find. What a query can't say
// (a plugin's layer, a filter on a plugin's field, colouring by a field, pins) is left out,
// and a comment at the top says so.
//
// A layer's tags (js/core/filters.js layerFilter): { key: value }, the value a string, a
// list of them (any of), "*" (any value), or "<=15" (a number compared). `also`: other
// patterns it takes in too, a value "~x" its ;-list having x; `not`: patterns it leaves
// out, a value null (no such tag), "*" or "!~x". `types` "rel": relations only.

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const NUMERIC = /^(<=|>=|<|>)(\d+(?:\.\d+)?)$/;
const tag = (k) => `tags->>${q(k)}`;
// A ;-list's having x: "cuisine=donut;coffee_shop" has coffee_shop.
const listHas = (k, x) => `instr(';' || replace(${tag(k)}, '; ', ';') || ';', ${q(`;${x};`)}) > 0`;

// The test of one tag of a pattern, as SQL.
function tagTest(k, v) {
  if (v === null) return `${tag(k)} is null`;
  if (v === "*") return `${tag(k)} is not null`;
  if (Array.isArray(v)) return v.length === 1 ? `${tag(k)} = ${q(v[0])}` : `${tag(k)} in (${v.map(q).join(", ")})`;
  const m = typeof v === "string" && NUMERIC.exec(v);
  if (m) return `cast(${tag(k)} as real) ${m[1]} ${m[2]}`;
  if (typeof v === "string" && v.startsWith("!~")) return `not coalesce(${listHas(k, v.slice(2))}, 0)`;
  if (typeof v === "string" && v.startsWith("~")) return listHas(k, v.slice(1));
  return `${tag(k)} = ${q(v)}`;
}

// A pattern's kind (what pois reads by: kind = 'key=value'), and the tests of its other tags.
// The kind is its first tag of plain values; failing that, any value of its first tag.
function kindOf(pattern) {
  const entries = Object.entries(pattern);
  const plain = (v) => typeof v === "string" ? v !== "*" && !NUMERIC.test(v) && !v.startsWith("~") && !v.startsWith("!~") : Array.isArray(v) && v.length > 0;
  const i = Math.max(0, entries.findIndex(([, v]) => plain(v)));
  if (!entries.length) return null;
  const [k, v] = entries[i];
  const kind = plain(v) ? ([].concat(v).length === 1 ? `kind = ${q(`${k}=${[].concat(v)[0]}`)}` : `kind in (${[].concat(v).map((x) => q(`${k}=${x}`)).join(", ")})`) : `kind like ${q(`${k}=%`)}`;
  // (A kind like 'key=%' says nothing about its value: "*" needs no more; else test it.)
  const rest = entries.filter((_, j) => j !== i || (!plain(v) && v !== "*"));
  return { kind, tests: rest.map(([k2, v2]) => tagTest(k2, v2)) };
}

// "way/123" (a layer's exclude ref) as pois' osm, "w123".
const osmOf = (ref) => { const [t, id] = String(ref).split("/"); return `${t[0]}${id}`; };

// The area a place makes: an OSM boundary by its id; a point's place, its box; a name not
// looked up, by its name.
function areaOf(p) {
  if (typeof p === "string") return `within(geom, ${q(p)})`;
  if (/^[rw]\d+$/.test(p.osm || "")) return `within(geom, ${q(p.osm)})`;
  if (Array.isArray(p.bbox) && p.bbox.length === 4) { const [w, s, e, n] = p.bbox.map((x) => +x.toFixed(5)); return `lon between ${w} and ${e} and lat between ${s} and ${n}`; }
  return `within(geom, ${q(p.name)})`;
}
const placeLabel = (p) => (typeof p === "string" ? p : p.name);

/**
 * The map `spec` as SQL: { sql, viewport, left: [what wasn't carried over] }. `view`: the
 * map's view, [west, south, east, north], the area of a map without places (as :viewport,
 * which `viewport` then is, "w,s,e,n"). `virtual(layer)`: a layer's tags that aren't OSM's
 * (js/plugins/index.js virtualKeys), left out.
 */
export function specToSql(spec, { view = null, virtual = () => [] } = {}) {
  const left = [];
  const places = spec.places || [];
  const areas = places.length ? places.map((p) => ({ test: areaOf(p), label: placeLabel(p) })) : [{ test: "within(geom, :viewport)" }];
  const layers = [];
  for (const l of spec.layers || []) {
    const name = l.label || l.conceptName || "layer";
    if (l.source) { left.push(`${name}: its features aren't OSM's (${l.source.plugin})`); continue; }
    if (l.style?.visible === false) { left.push(`${name}: hidden on the map`); continue; }
    const skip = new Set(virtual(l));
    for (const k of skip) left.push(`${name}: its ${k} (not an OSM tag)`);
    const own = Object.fromEntries(Object.entries(l.tags || {}).filter(([k]) => !skip.has(k)));
    // (The numeric tests apply to every pattern; as layerFilter has it.)
    const numeric = Object.entries(own).filter(([, v]) => typeof v === "string" && NUMERIC.test(v));
    // (A list of brands not yet swapped for its brands, "@grocery-brands", main.js: left out.)
    const listed = (p) => Object.values(p).some((v) => typeof v === "string" && v.startsWith("@"));
    for (const p of l.also || []) if (listed(p)) left.push(`${name}: ${Object.entries(p).map(([k, v]) => `${k}=${v}`).join(" + ")}`);
    const patterns = [own, ...(l.also || []).filter((p) => !listed(p)).map((p) => ({ ...p, ...Object.fromEntries(numeric) }))].filter((p) => Object.keys(p).length);
    if (!patterns.length) { left.push(`${name}: no tags`); continue; }
    if (l.where?.length) left.push(`${name}: its filters (${l.where.map((w) => w.field).join(", ")})`);
    if (l.style?.colorBy) left.push(`${name}: coloured by ${l.style.colorBy}`);
    if (l.style?.routeColors) left.push(`${name}: routes in their own colours`);
    if (l.style?.heat) left.push(`${name}: drawn as a heat map`);
    const nots = (l.not || []).map((p) => Object.entries(p).map(([k, v]) => ([].concat(v ?? [null]).length > 1 ? `(${[].concat(v).map((x) => tagTest(k, x)).join(" or ")})` : tagTest(k, v))).join(" and "));
    layers.push({ l, name, patterns, nots });
  }
  if (spec.pins?.length) left.push(`the map's pins (${spec.pins.length})`);
  const labels = layers.some(({ l }) => l.style?.labels);
  const sized = layers.some(({ l }) => Number.isFinite(l.style?.width) && l.style.width !== 2);
  const selects = [];
  for (const { l, name, patterns, nots } of layers) {
    const cols = ["name", "osm", "tags", "shape", `${q(name)} as layer`, `${q(l.style?.color || "#2563eb")} as color`];
    if (labels) cols.push(l.style?.labels ? "name as label" : "null as label");
    if (sized) cols.push(Number.isFinite(l.style?.width) && l.style.width !== 2 ? `${l.style.width} as size` : "null as size");
    for (const p of patterns) {
      const { kind, tests } = kindOf(p);
      for (const a of areas) {
        const where = [kind, a.test, ...tests];
        if (l.types === "rel") where.push("osm like 'r%'");
        for (const n of nots) where.push(`not coalesce(${n}, 0)`);
        if (l.exclude?.length) where.push(`osm not in (${l.exclude.map((e) => q(osmOf(e.ref))).join(", ")})`);
        selects.push(`-- ${name}${a.label ? `, in ${a.label}` : ""}\nselect ${cols.join(", ")}\nfrom pois\nwhere ${where.join("\n  and ")}`);
      }
    }
  }
  const head = [`-- ${spec.title || "A map"}, from Chat Maps`, ...(left.length ? ["-- Not carried over:", ...left.map((s) => `--   ${s}`)] : [])].join("\n");
  const body = selects.length ? selects.join("\n\nunion\n\n") : "-- (no layer of OSM tags to query)\nselect 1 where 0";
  return { sql: `${head}\n\n${body}`, viewport: places.length || !view ? null : view.map((x) => +x.toFixed(5)).join(","), left };
}

// The budget the link asks for (MB): a map reads a few MB as a matter of course, past the
// SQL page's own default (5).
export const LINK_BUDGET = 25;

/** The SQL page's address for `spec` (as specToSql), from the map's page at `base`. */
export function sqlLink(spec, base, opts = {}) {
  const { sql, viewport } = specToSql(spec, opts);
  const ps = [["sql", sql], ...(viewport ? [[":viewport", viewport]] : []), ["budget", String(LINK_BUDGET)], ["from", "map"]];
  return `${new URL("sql.html", base).href}#${new URLSearchParams(ps).toString().replace(/\+/g, "%20")}`;
}
