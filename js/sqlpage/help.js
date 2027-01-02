// The SQL page's help (sql.html): a modal, a page at a time, chosen in its sidebar: what
// a query reads, each table (its columns, what it needs, its examples), and the functions,
// parameters and budget. Its examples are the page's own (examples.js), by label; Try it
// hands one to `onTry` (sql.js: loads it and runs it).
// Each example shows in green what decides what's read (readSpans): conditions on a table's
// pushed columns (tables.js), within(), has_tag(), nearest(), intersects(shape, …) on pois,
// lon/lat ranges.
import { thumbOf } from "./examples.js";
import { linkHashOf } from "./params.js";

// Each table: its columns, [name, what it is, whether it decides what's read].
// (test/sqlhelp.test.mjs: the same columns as tables.js, and pushed ones.)
export const TABLES = {
  pois: {
    blurb: "The <code>pois</code> table has every feature in the map's data: cafes, parks, bus routes, boundaries, whatever OSM mappers have mapped. You can query by name, address, tags or location.",
    cols: [
      ["name", "Its <code>name</code> tag, if any. <code>name = 'Tim Hortons'</code>, <code>name like 'tim hort%'</code> and <code>name match 'tim hortons'</code> limit network data.<p><code>match</code> finds every word, in any order, ignoring case and accents. A last word ending in <code>*</code> matches its start: <code>name match 'tim hort*'</code>.</p>", "read"],
      ["names", "All its names, <code>;</code>-separated: its <code>name</code>, <code>alt_name</code>, <code>loc_name</code>, <code>short_name</code>, <code>official_name</code>, <code>old_name</code> and <code>brand</code>, and an airport's <code>iata</code>, <code>icao</code> and <code>faa</code>.<p>Each of those tags is a column too (<code>alt_name</code>, <code>brand</code>, ...).</p><p>Not in <code>select *</code>.</p>", "read"],
      ["address", "Its address: house number, street, city, and region it's in.<p><code>address match '35 dekay st kitchener'</code> limits network data and requires every word to be present, in any order.</p>", "read"],
      ["osm", "Its OSM id, e.g. <code>n54</code>, <code>w5013364</code> or <code>r7444</code>.", "read"],
      ["tags", "All its tags, as JSON. <code>tags ->> 'brand' = 'Tim Hortons'</code> limits network data.<p>For a quick summary of what a feature is, use <a href=\"#\" data-go=\"functions\"><code>osm_summary(tags)</code></a>: <code>amenity=cafe</code>, <code>highway=residential</code>...</p>", "has_tag"],
      ["popularity", "How well known it is based on <a href=\"https://qrank.wmcloud.org/\" target=\"_blank\" rel=\"noopener\">QRank</a>. Bigger numbers are more popular."],
      ["lon, lat, geom", "Its point for nodes, or a point in/on the shape for ways/relations. <code>geom</code> is the same point as GeoJSON", "box"],
      ["shape", "Its GeoJSON: point, line or outline. For <code>line_length()</code>, <code>area()</code>, <code>within(x.geom, n.shape)</code>, etc. For speed, prefer <code>geom</code> if you don't need the full shape."],
      ["members", "A relation's members, as JSON: <code>[{\"osm\": \"n123\", \"role\": \"platform\"}, ...]</code>. Empty for nodes and ways. Use <code>json_each(members)</code> to join them."],
      ["parents", "The relations it's a member of, as JSON: <code>[\"r123\", ...]</code>."],
      ["shared_nodes", "The points it shares with other features, as JSON: <code>[[lon, lat], ...]</code>. Use <code>json_each(shared_nodes)</code> to join them.<p>Not in <code>select *</code>.</p>"],
      ["edited", "When it was last edited: <code>2026-12-26T04:22:18Z</code> if within 30 days of the data, else the day, <code>2022-04-17</code>.<p>Not in <code>select *</code>.</p>"],
      ["version", "Its OSM version as of that edit.<p>Not in <code>select *</code>.</p>"],
    ],
    examples: [],
  },
};

// The tables in two groups: those looked up by a name (or a number) in the name index, and
// those read from the map's data by a tag in a place. (The sidebar's sections, and Start here's.)
const CARD = { pois: "table schema" };
const TAG = { read: ["k", "limits network data"], box: ["k", "limits network data"], has_tag: ["k", "limits network data"] };

// The table meta's page: not one of TABLES, as there's nothing to look for in it. [column,
// what it is]. (test/sqltables.test.mjs: the engine's columns.)
export const META = [
  ["osm_timestamp", "How recent the OpenStreetMap data is, in UTC."],
  ["osm_revision", "The OpenStreetMap revision the data is from."],
  ["build", "The name of the build being read."],
  ["build_commit", "The commit of the code that made the build."],
  ["format", "The format of the build's files."],
  ["region", "The place the data was cut to, like <code>Ontario</code>. Null if it was cut to a box."],
  ["region_osm", "That place's OpenStreetMap id, like <code>r68841</code>."],
  ["region_bbox", "The box around the cut: west, south, east, north."],
  ["cut_made", "When the cut was made, in UTC."],
];

// The functions, in groups: [heading, [call, what it does, whether it limits network data
// (true, or "sometimes": intersects(), with pois' shape first, #719)]].
const FUNCTIONS = [
  ["Choosing what's read", [
    ["within(geom, place)", "Keeps the rows inside a place, and reads only the areas its outline touches. A place is a name (<code>'Kitchener'</code>), an OSM id (<code>'r2062153'</code>), a circle (<code>around()</code>) or a shape (<code>n.shape</code>).<p>Consider <code>intersects</code> when testing linear features.</p>", true],
    ["around(geom, metres)", "A circle, for <code>within()</code>: <code>within(a.geom, around(n.geom, 300))</code>, within 300 m of each <code>n</code>.<p>Reads only the circle's box.</p>", true],
    ["outline(place)", "The outline <code>within()</code> uses for a place, returned as a GeoJSON shape."],
    ["osm_id(place)", "Returns the OSM id of the given place, e.g. <code>osm_id('Canada') = 'r1428125'</code>"],
    ["intersects(a, b)", "Whether two shapes touch. The second argument can additionally take the same kind of arguments as <code>within</code>, in which case it limits network data.", "sometimes"],
  ]],
  ["Measuring", [
    ["distance(a, b)", "Metres between two points, or shapes (a line's or an area's nearest edge).", "sometimes"],
    ["line_length(shape)", "Metres along a line."],
    ["area(shape)", "Square metres."],
    ["centroid(shape)", "Its middle, as a point."],
    ["hull(shapes)", "returns the smallest convex polygon that contains every point of the input"],
    ["simplify(shape, metres)", "Drops detail finer than <code>metres</code>. Useful for big lakes, parks, borders. At 300 or more, the biggest shapes download less, too."],
    ["collect(shape)", "Joins a group's shapes into one (an aggregate)."],
  ]],
  ["Helpers", [
    ["osm_summary(tags)", "What a feature is, as one tag: <code>amenity=cafe</code>, <code>highway=residential</code>. When it has several, the one the planet build ranks first. A route master's is its <code>route_master</code>. NULL if it has none of those keys."],
  ]],
];
// The map's styling columns (js/sqlpage/layers.js): [column, what it does].
export const STYLING = [
  ["layer", "Groups rows: each value gets its own colour and a line in the legend. To draw several things at once, join one query per layer with <code>union all</code>."],
  ["color", "<code>'green'</code>, <code>'#16a34a'</code>, any CSS colour. All objects in a layer must share the same colour."],
  ["opacity", "0 to 1: how solid an area's fill, a line or a point is. Areas are 0.15 unless set."],
  ["size", "In pixels: a point's radius (6 unless set), or a line's or an outline's width (2)."],
  ["label", "Text drawn by the shape."],
];
// nearest(), a table: [call, what it does], its arguments, its columns, an example of it (a label).
export const NEAREST = {
  row: ["nearest(tag, geom, k, metres)", "A table: the <code>k</code> features with <code>tag</code> nearest each point, none further than <code>metres</code> (1 and 2,000 if left out), with their <code>distance</code>. <code>left join</code> it to keep the rows with none.", true],
  args: "<code>tag</code>, a <a href=\"#\" data-go=\"pois\"><code>pois</code></a> tag (<code>'highway=bus_stop'</code>); <code>geom</code>, the point; then <code>k</code> (default 1) and <code>metres</code> (default 2,000), if wanted.",
  cols: "<a href=\"#\" data-go=\"pois\"><code>pois</code></a>' columns (<code>name</code>, <code>osm</code>, <code>tags</code>, <code>lon</code>, <code>lat</code>, <code>geom</code>, <code>shape</code>), and <code>distance</code>, in metres.",
  example: "Kitchener's cafés, each with its nearest bus stop and its routes",
};

// The example on "How a query reads": each condition numbered, as the notes beside it.
export const READS = { label: "Paris cafés with coffee in their name", shows: "map", sql: `select name, lon, lat\nfrom pois\nwhere tags ->> 'amenity' = 'cafe'\n  and within(geom, 'Paris, France')\n  and name like '%coffee%'` };

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// SQL as HTML: keywords, strings, functions and comments coloured.
const KW = new Set("select from where and or not as order by group having limit desc asc left join on in is null like between with materialized union all distinct exists cast int over sum count case when then else end nulls last".split(" "));
function colour(sql) {
  return sql.replace(/(--[^\n]*)|('(?:[^']|'')*')|([A-Za-z_][\w]*)(\s*\()?|([^A-Za-z_'-]+|-)/g, (m, cm, st, id, paren, rest) => {
    if (cm) return `<span class="cm">${esc(cm)}</span>`;
    if (st) return `<span class="st">${esc(st)}</span>`;
    if (id) {
      if (paren) return `<span class="fn">${esc(id)}</span>${esc(paren)}`;
      return KW.has(id.toLowerCase()) ? `<span class="kw">${esc(id)}</span>` : esc(id);
    }
    return esc(m);
  });
}

// The spans of `sql` that decide what's read, as [start, end]: a table's pushed columns
// (= / like / in, a literal or a parameter), within(…), has_tag(…), lon/lat between,
// nearest(…), and intersects(…) with pois' shape first (#719: tables.js; the other way
// round, SQLite's after the read). Whose column each is: by its alias (pois n: n.kind), or, unqualified, the one
// table the query reads (in a subquery or a union too). An alias no table has (a join's
// json_each, nearest's): not marked. Never inside a comment.
const PUSHED = Object.fromEntries(Object.entries(TABLES).map(([t, d]) => [t, d.cols.filter((c) => c[2] === "read").map((c) => c[0])]));
const NOT_ALIAS = String.raw`(?:where|from|select|join|left|right|full|outer|inner|cross|natural|on|using|group|order|limit|having|union|except|intersect|as)\b`;
export function readSpans(sql) {
  const code = notHaving(sql.replace(/--[^\n]*/g, (c) => " ".repeat(c.length)));
  const tables = new Map(); // alias (or a table's own name) -> table
  for (const m of code.matchAll(new RegExp(String.raw`(?:\bfrom|\bjoin|,)\s+(?!${NOT_ALIAS})(\w+)(?:\s+(?:as\s+)?(?!${NOT_ALIAS})(\w+))?`, "gi"))) {
    const t = m[1].toLowerCase();
    if (!PUSHED[t]) continue;
    tables.set(t, t);
    if (m[2]) tables.set(m[2], t);
  }
  const named = new Set(tables.values());
  const tableOf = (q) => (q ? tables.get(q) : named.size === 1 ? [...named][0] : undefined);
  const spans = [];
  const lit = String.raw`(?:'(?:[^']|'')*'|[:@$]\w+)`;
  const cond = new RegExp(String.raw`\b(?:(\w+)\.)?(\w+)\s*(=|like|in|match)\s*(${lit}|\((?:\s*${lit}\s*,?)+\))`, "gi");
  // (A like that starts with a wildcard, '%coffee%', reads what it would without it.)
  for (const m of code.matchAll(cond)) if (PUSHED[tableOf(m[1])]?.includes(m[2].toLowerCase()) && !(/^like$/i.test(m[3]) && /^'[%_]/.test(m[4]))) spans.push([m.index, m.index + m[0].length]);
  // (A tag test, pois': tags ->> 'k', bracketed or as json_extract, = a
  // value or :param, in a list, or is not null: what the read's by, tageq.js.)
  const tag = String.raw`(?:\(\s*(?:(\w+)\.)?tags\s*->>\s*'[^']*'\s*\)|(?:(\w+)\.)?tags\s*->>\s*'[^']*'|json_extract\(\s*(?:(\w+)\.)?tags\s*,\s*'\$\.[^']*'\s*\))`;
  const test = new RegExp(String.raw`${tag}\s*(?:=\s*${lit}|in\s*\((?:\s*${lit}\s*,?)+\)|is\s+not\s+null)`, "gi");
  for (const m of code.matchAll(test)) if (tableOf(m[1] || m[2] || m[3]) === "pois") spans.push([m.index, m.index + m[0].length]);
  for (const m of code.matchAll(/\b(?:(\w+)\.)?(?:lon|lat)\s+between\s+[-\d.]+\s+and\s+[-\d.]+/gi)) if (tableOf(m[1])) spans.push([m.index, m.index + m[0].length]);
  for (const m of code.matchAll(/\b(within|has_tag|nearest|intersects|shared_node_count)\(\s*(?:(\w+)\.)?(\w*)/gi)) {
    const f = m[1].toLowerCase();
    // (shared_node_count: read by if either is a table's osm, the other a feature's.)
    const args = f === "shared_node_count" ? [...code.slice(m.index).matchAll(/(?:\(|,)\s*(?:(\w+)\.)?(\w+)/g)].slice(0, 2) : [];
    if (f === "shared_node_count" ? !args.some((x) => x[2].toLowerCase() === "osm" && tableOf(x[1])) : f !== "nearest" && !tableOf(m[2])) continue;
    if (f === "intersects" && !(tableOf(m[2]) === "pois" && m[3].toLowerCase() === "shape")) continue;
    let depth = 0, i = m.index + m[1].length;
    for (; i < code.length; i++) { if (code[i] === "(") depth++; else if (code[i] === ")" && --depth === 0) break; }
    spans.push([m.index, i + 1]);
  }
  // (distance(…) < m, <= m, or m > it, and dwithin(…, m), of a table's geom or shape: read
  // by a circle, hidden.rs near_as_circle, #1394.)
  const num = String.raw`(?:[-\d.]+|[:@$]\w+)`;
  for (const m of code.matchAll(/\b(distance|dwithin)\(/gi)) {
    let depth = 0, i = m.index + m[1].length;
    for (; i < code.length; i++) { if (code[i] === "(") depth++; else if (code[i] === ")" && --depth === 0) break; }
    const inner = code.slice(m.index + m[0].length, i);
    if (![...inner.matchAll(/(?:^|,)\s*(?:(\w+)\.)?(geom|shape)\b/gi)].some((x) => tableOf(x[1]))) continue;
    if (m[1].toLowerCase() === "dwithin") { spans.push([m.index, i + 1]); continue; }
    const after = code.slice(i + 1).match(new RegExp(String.raw`^\s*<=?\s*${num}`));
    const before = code.slice(0, m.index).match(new RegExp(String.raw`${num}\s*>=?\s*$`));
    if (after) spans.push([m.index, i + 1 + after[0].length]);
    else if (before) spans.push([m.index - before[0].length, i + 1]);
  }
  // (Sorted, and none inside another: has_tag()'s literal inside within()'s, say.)
  const kept = [];
  for (const sp of spans.sort((x, y) => x[0] - y[0] || y[1] - x[1])) if (!kept.length || sp[0] >= kept.at(-1)[1]) kept.push(sp);
  return kept;
}
// sql with its having clauses blanked: they're checked after the read, whatever they
// test. (A clause: from having to the next order by, limit, window, union, except or
// intersect at its depth, or the ) that closes its subquery.)
function notHaving(sql) {
  const out = sql.split("");
  for (const m of sql.matchAll(/\bhaving\b/gi)) {
    let depth = 0, i = m.index;
    for (; i < sql.length; i++) {
      if (sql[i] === "'") { i = sql.indexOf("'", i + 1); if (i < 0) i = sql.length; continue; }
      if (sql[i] === "(") depth++;
      else if (sql[i] === ")" && --depth < 0) break;
      else if (!depth && /^(?:order\s+by|limit|window|union|except|intersect)\b/i.test(sql.slice(i)) && /\W/.test(sql[i - 1])) break;
    }
    for (let k = m.index; k < i; k++) if (out[k] !== "\n") out[k] = " ";
  }
  return out.join("");
}
// The conditions of a where, an on or a having that aren't read by (readSpans): each of
// those an and or an or joins, as [start, end], none inside another or round a read one.
export function afterSpans(sql, reads = readSpans(sql)) {
  // (Comments and strings blanked: no keyword in them.)
  const code = sql.replace(/--[^\n]*/g, (c) => " ".repeat(c.length)).replace(/'(?:[^']|'')*'/g, (q) => "'" + " ".repeat(q.length - 2) + "'");
  const ends = /^(?:group\s+by|order\s+by|limit|window|union|except|intersect|join|left|right|inner|outer|cross|natural|where|select|from|on|having)\b/i;
  const parts = [];
  for (const m of code.matchAll(/\b(?:where|on|having)\b/gi)) {
    let depth = 0, from = m.index + m[0].length, between = false, i = from;
    const part = (to) => { const t = code.slice(from, to); const a = from + t.length - t.trimStart().length, b = to - (t.length - t.trimEnd().length); if (b > a) parts.push([a, b]); };
    for (; i < code.length; i++) {
      const c = code[i];
      if (c === "(") depth++;
      else if (c === ")" && --depth < 0) break;
      else if (depth || !/\W/.test(code[i - 1] || " ")) continue;
      else if (i > from && ends.test(code.slice(i))) break;
      else if (/^between\b/i.test(code.slice(i))) between = true;
      else if (/^(?:and|or)\b/i.test(code.slice(i))) {
        if (between && /^and\b/i.test(code.slice(i))) { between = false; continue; }
        part(i);
        from = i + (/^and/i.test(code.slice(i)) ? 3 : 2);
      } else if (c === ";") break;
    }
    part(Math.min(i, code.length));
  }
  const kept = [];
  for (const sp of parts.filter(([a, b]) => !reads.some(([x, y]) => x < b && a < y)).sort((x, y) => x[0] - y[0] || y[1] - x[1])) if (!kept.length || sp[0] >= kept.at(-1)[1]) kept.push(sp);
  return kept;
}

function highlight(sql) {
  const reads = readSpans(sql);
  const spans = [...reads.map((s) => [...s, "read"]), ...afterSpans(sql, reads).map((s) => [...s, "after"])].sort((x, y) => x[0] - y[0]);
  let out = "", at = 0;
  for (const [a, b, cls] of spans) { out += colour(sql.slice(at, a)) + `<span class="${cls}">${colour(sql.slice(a, b))}</span>`; at = b; }
  return out + colour(sql.slice(at));
}

// The pages, in the sidebar's order: [id, its label, its section].
// The ways to find things in pois, each a page of examples, one building on the last; then
// how features connect. (Their titles, ledes and roadmap lines: Claude's rough draft, for
// Colin to rewrite.)
const GUIDES = {
  tags: {
    title: "By tag and place",
    lede: "Many queries pick features by a tag and a place.",
    examples: ["Waterloo's biggest parks", "public libraries in the Region of Waterloo", "Paris cafés with outdoor seating", "ski runs in Colorado, by ski area and difficulty"],
  },
  names: {
    title: "By name",
    lede: "Features can be efficiently queried by name using <code>match</code> or <code>=</code>.",
    examples: ["a name", "the best-known Perths", "Kitchener's Tim Hortons, the slow way", "Kitchener's Tim Hortons, the quick way", "Canadian Tire in Toronto, by kind"],
  },
  addresses: {
    title: "By address",
    lede: "<code>address match</code> finds a feature by its address.",
    examples: ["an address", "what's at 1 Ferry Building, San Francisco", "every address on a street"],
  },
  connections: {
    title: "How features connect",
    lede: "Roads, railways and paths meet where they share an OSM node. <code>intersects()</code> says whether two shapes touch; <code>shared_nodes</code> says where they're joined.",
    examples: ["where streets meet Weber", "where roads cross railways in Kitchener", "dead ends in Waterloo"],
  },
};
const PAGES = [
  ["start", "Start here"],
  ...Object.keys(TABLES).map((t) => [t, t]),
  ...["tags", "names", "addresses"].map((g) => [g, GUIDES[g].title]),
  ["connections", GUIDES.connections.title, "Going further"],
  ["relations", "Relations", "Going further"], ["functions", "Places & geometry", "Going further"], ["styling", "Map styling", "Going further"], ["advanced", "Advanced examples", "Going further"],
  ["params", "Parameters", "Reference"], ["budget", "The read budget", "Reference"], ["meta", "About the data", "Reference"], ["license", "License", "Reference"],
];
// Start here's roadmap: its steps after the tables, each its pages, with a line each.
// (Claude's rough draft of the headings and lines, for Colin to rewrite.)
const ROADMAP = [
  ["Finding things", [["tags", "Features by what they are and where."], ["names", "Features by name."], ["addresses", "Features by address."]]],
  ["Go further", [["connections", "Where roads and paths meet."], ["relations", "Routes, boundaries and what they're made of."], ["functions", "Lengths, areas, distances, and what's inside what."], ["styling", "Colours, labels and widths on the map."], ["advanced", "Bigger queries, built up a step at a time."]]],
  ["When you're stuck", [["params", "Inputs for a query: :place."], ["budget", "Why a query stopped, and how to let it read more."], ["meta", "How recent the data is, and where it's from."]]],
];
// Each page's examples, by label (examples.js's: test/sqlhelp.test.mjs).
export const PAGE_EXAMPLES = {
  ...Object.fromEntries(Object.entries(TABLES).map(([t, d]) => [t, d.examples])),
  ...Object.fromEntries(Object.entries(GUIDES).map(([g, d]) => [g, d.examples])),
  functions: ["Drawing the shape of Canada", "grocery stores within 800 m of each ION station", "playgrounds within 200 m of the Iron Horse Trail", "Kitchener's neighbourhoods with no playground", "Waterloo homes, coloured by how far they are from a bus stop"],
  styling: ["cafés in each Paris arrondissement", "parks and bus stops in the Region of Waterloo", "Kitchener's bus routes, in their own colours", "dams and weirs on the Grand River"],
  advanced: ["what drains into the Grand River", "Kitchener in a grid: which spots have a school, a grocery store, a café, a pub and a park within 800 m", "Metro Vancouver's busiest bus corridors", "a brewery crawl across the Region of Waterloo, the nearest one next", "how far you can bike from home without crossing a busy road", "Waterloo addresses with nonexistent streets"],
  relations: ["a TGV line by its OSM id", "...then its members: the TGV line's two routes", "ION's stops, in order", "the routes that serve Kitchener's Central Station, by its parents"],
  params: ["fast food in the map's view", "homes in a place more than a walk from a bus stop"],
  meta: ["how recent the data is"],
};

const el = (tag, cls, html) => Object.assign(document.createElement(tag), { className: cls || "" }, html != null ? { innerHTML: html } : {});

// The help as a page of its own (sql/help.html, js/sqlpage/helppage.js): every page above, one
// after another, each its section (/sql/help#pois). The same pages as the modal's, made by
// the same code (pageParts): only their links go elsewhere. Ctrl-, shift- or middle-click a
// help button or a link in the help, and it opens there.
export const HELP_URL = "/sql/help";
// A click the browser should take (a new tab or window), not the page.
export const elsewhere = (e) => e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1;
// An example on the SQL page (its query, its parameters' values and its budget, as Copy link has them).
export const tryUrl = (ex) => "/sql" + linkHashOf([["sql", ex.sql], ...Object.entries(ex.params || {}), ...(ex.budget ? [["budget", String(ex.budget)]] : [])]);
// A link to another of the help's pages (<a data-go="functions">): to its section on the
// page of its own (the modal catches a plain click: go()).
const pointLinks = (root) => { for (const a of root.querySelectorAll("a[data-go]")) a.setAttribute("href", `${HELP_URL}#${a.dataset.go}`); };

// An example, as a card: its label, what its result shows besides a table (a badge), its
// budget, Try it (a link to the SQL page with it in the query's box: tryIt(ex, e) has a
// plain click, if given); its picture; its caption; its SQL (green: what decides what's read).
// `current`: the label of the one in the query's box, if it is one.
function card(ex, { tryIt, current } = {}) {
  const c = el("div", "help-ex");
  // (The one in the query's box, picked out: where the reader came from.)
  if (current != null && ex.label === current) c.setAttribute("aria-current", "true");
  const shows = ex.shows ? `<b class="help-shows ${ex.shows}">${ex.shows}</b>` : "";
  const mb = ex.budget ? `<em>reads up to ${ex.budget} MB</em>` : "";
  const h = el("div", "help-ex-h", `<span>${esc(ex.label)}${shows}${mb}</span>`);
  const b = el("a", "help-try"); b.setAttribute("href", tryUrl(ex)); b.textContent = "Try it";
  if (tryIt) b.addEventListener("click", (e) => { if (!elsewhere(e)) { e.preventDefault(); tryIt(ex); } });
  h.append(b);
  c.append(h);
  // (Its picture, a map's: tools/sqlthumbs.mjs makes them. Read only when
  // its page is shown.)
  const pic = thumbOf(ex);
  if (pic) c.append(el("span", "", `<img class="help-ex-pic" src="${esc(pic)}" alt="" width="240" height="140" loading="lazy">`).firstChild);
  // (A caption's `code`, and [links](https://…).)
  if (ex.caption) c.append(el("p", "help-ex-cap", esc(ex.caption).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')));
  c.append(el("pre", "", highlight(ex.sql)));
  return c;
}

// A page of the help (its id: "start", a table's name…), as elements: the modal shows one at
// a time, the page of its own all of them. `byLabel`: the examples, by label; `cardOf(ex)`
// one's card.
function pageParts(id, { byLabel, cardOf }) {
  const card = cardOf;
  const parts = [];
const examplesOf = (id) => (PAGE_EXAMPLES[id] || []).map((l) => byLabel.get(l)).filter(Boolean).map(card);
const legend = () => el("p", "help-legend", `<span class="read">Green</span>: limits how much data is sent over the network. The more of your conditions are green, the less is downloaded. <span class="after">Yellow</span>: checked after the data is fetched.`);
  if (id === "start") {
    parts.push(el("h3", "", "Query OpenStreetMap using SQL"));
    parts.push(el("div", "help-note", "<b>Prefer to use the command line?</b>Use the <a href=\"/blog/furfle-cli\"><code>furfle</code> command line tool</a> to query the dataset."));
    // A roadmap: how a query reads, then the rest. (Its step headings and
    // lines: Claude's rough draft, for Colin to rewrite.)
    const label = (p) => PAGES.find(([q]) => q === p)[1];
    const link = (p, line) => { const a = el("a", "help-card help-mini", `<b>${esc(label(p))}</b><p>${esc(line)}</p>`); a.dataset.go = p; return a; };
    parts.push(el("p", "help-lede", "With a typical client-server app, you send your query, the server does computations and returns the answer."));
    parts.push(el("p", "help-lede", "Furfle SQL is not like that."));
    parts.push(el("p", "help-lede", "Instead, your computer uses your query to determine which pieces of data are needed. It fetches those pieces from Furfle and does its own computations to produce the answer. This means it is important to filter your queries so that the least amount of data needs to be fetched."));
    const pre = el("pre", "", highlight(READS.sql).replace(/(&#39;|')cafe'<\/span>(<\/span>)?/, "$&<sup class=\"n\">2</sup>").replace(/Paris, France'<\/span>\)<\/span>/, "$&<sup class=\"n\">3</sup>").replace(/'%coffee%'<\/span>/, "$&<sup class=\"n\">4</sup>").replace('<span class="kw">from</span> pois', '<span class="kw">from</span> pois<sup class="n">1</sup>'));
    const ex = card(READS); ex.querySelector("pre").replaceWith(pre);
    // (The example first, then its notes below it.)
    parts.push(ex, el("ol", "help-anno",
      "<li><b>The table:</b> <a href=\"#\" data-go=\"pois\"><code>pois</code></a> has every feature on the map.</li>" +
      "<li><b>What:</b> a tag picks which features are read: only cafés. See <a href=\"https://wiki.openstreetmap.org/wiki/Map_features\" target=\"_blank\" rel=\"noopener\">Map features</a> on the wiki for popular tags.</li>" +
      "<li><b>Where:</b> <code>within()</code> limits results to only those inside of a named administrative boundary.</li>" +
      "<li><b>Checked after:</b> other <code>where</code> clauses are evaluated after the data is fetched, they don't help to limit network reads.</li>"));
    parts.push(el("p", "help-lede", "Results are streamed until the query is complete or the <a href=\"#\" data-go=\"budget\">configurable data read limit</a> is reached."));
    ROADMAP.forEach(([h, pages]) => {
      const g = el("div", "help-cards help-grid");
      for (const [p, line] of pages) g.append(link(p, line));
      parts.push(el("h4", "help-step", esc(h)), g);
    });
  } else if (TABLES[id]) {
    const d = TABLES[id];
    parts.push(el("h3", "", `<code>${id}</code> ${esc(CARD[id])}`), el("p", "help-lede", d.blurb));
    if (d.note) parts.push(el("div", "help-note", d.note));
    const t = el("table", "help-cols", "<thead><tr><th>Column</th><th>What it is</th><th></th></tr></thead>");
    const tb = el("tbody");
    for (const [c, what, tag] of d.cols) tb.append(el("tr", "", `<td>${esc(c)}</td><td>${what}</td><td>${tag ? `<span class="help-tag k">${TAG[tag][1]}</span>` : `<span class="help-tag f">checked after</span>`}</td>`));
    t.append(tb);
    parts.push(t);
    if (examplesOf(id).length) parts.push(el("h5", "", "Examples"), legend(), ...examplesOf(id));
  } else if (GUIDES[id]) {
    const d = GUIDES[id];
    parts.push(el("h3", "", esc(d.title)), el("p", "help-lede", d.lede), legend(), ...examplesOf(id));
  } else if (id === "functions") {
    parts.push(el("h3", "", "Places & geometry"));
    parts.push(el("p", "help-lede", "<code>pois</code> has <code>geom</code>, its row's point as GeoJSON, and <code>shape</code>, its outline or line. So what can you do with them?"));
    const tag = (less) => less === "sometimes" ? `<span class="help-tag s">sometimes</span>` : less ? `<span class="help-tag k">limits network data</span>` : `<span class="help-tag f">checked after</span>`;
    for (const [heading, fns] of FUNCTIONS) {
      const t = el("table", "help-cols", "<thead><tr><th>Function</th><th>What it does</th><th></th></tr></thead>");
      const tb = el("tbody");
      for (const [f, what, less] of fns) tb.append(el("tr", "", `<td>${esc(f)}</td><td>${what}</td><td>${tag(less)}</td>`));
      t.append(tb);
      parts.push(el("h4", "help-group", esc(heading)), t);
    }
    const [nf, nwhat, nless] = NEAREST.row;
    parts.push(el("h4", "help-group", "Table-valued"));
    const fn = el("div", "help-fn", `<div class="help-fn-h"><code>${esc(nf)}</code>${tag(nless)}</div><p>${nwhat}</p><dl><dt>Arguments</dt><dd>${NEAREST.args}</dd><dt>Columns</dt><dd>${NEAREST.cols}</dd></dl>`);
    const nex = byLabel.get(NEAREST.example);
    if (nex) fn.append(card(nex));
    parts.push(fn);
    parts.push(el("h4", "help-group help-ex-all", "Examples"), legend(), ...examplesOf(id));
  } else if (id === "styling") {
    parts.push(el("h3", "", "Map styling"));
    parts.push(el("p", "help-lede", "Rows with a shape are drawn on the map: the <code>shape</code> column, else the first column of GeoJSON, else <code>lon</code> and <code>lat</code>. You can control the precise presentation with some specially named columns."));
    const t = el("table", "help-cols help-two", "<thead><tr><th>Column</th><th>What it does</th></tr></thead>");
    const tb = el("tbody");
    for (const [c, what] of STYLING) tb.append(el("tr", "", `<td>${esc(c)}</td><td>${what}</td>`));
    t.append(tb);
    // (Claude's rough draft, for Colin to rewrite.)
    parts.push(t, el("p", "help-lede", "To also draw something your query only uses, name its CTE <code>layer_...</code>: <code>with layer_river as (...)</code> draws the river under the results."));
    parts.push(el("p", "help-lede", "To draw a place's boundary, select <a href=\"#\" data-go=\"functions\"><code>outline('Kitchener')</code></a> as a row's shape."));
    parts.push(el("h5", "", "Examples"), legend(), ...examplesOf(id));
  } else if (id === "advanced") {
    parts.push(el("h3", "", "Advanced examples"));
    parts.push(el("p", "help-lede", 'You can use <a href="https://www.sqlite.org/lang_with.html" target="_blank" rel="noopener">CTEs</a> to build up more complex queries. Here are some examples.'));
    parts.push(legend(), ...examplesOf(id));
  } else if (id === "relations") {
    // (Claude's rough draft, for Colin to rewrite.)
    parts.push(el("h3", "", "Relations"));
    parts.push(el("p", "help-lede", 'Routes, boundaries and multipolygons are <a href="https://wiki.openstreetmap.org/wiki/Relation" target="_blank" rel="noopener">relations</a>: OSM\'s way of grouping other features. In <a href="#" data-go="pois"><code>pois</code></a>, a relation\'s <code>members</code> lists what\'s in it, and every feature\'s <code>parents</code> lists the relations it\'s in. A relation can be found by its id anywhere, with no box: <code>osm = \'r5936749\'</code>.'));
    parts.push(legend(), ...examplesOf(id));
  } else if (id === "params") {
    parts.push(el("h3", "", "Parameters"));
    // (Each parameter's text, then its example.)
    const one = (label) => [byLabel.get(label)].filter(Boolean).map(card);
    parts.push(el("p", "help-lede", "<b>:viewport</b>. <code>:viewport</code> is a special parameter that is a GeoJSON shape representing the current viewport of the map. Use with <code>within(...)</code> to search an area by map."));
    parts.push(el("h5", "", "Example"), legend(), ...one("fast food in the map's view"));
    parts.push(el("p", "help-lede", "Any other named parameter, <code>:place</code>, gets an input box under the query. The value entered in the box will be substituted for the placeholder when the query runs."));
    parts.push(el("h5", "", "Example"), ...one("homes in a place more than a walk from a bus stop"));
  } else if (id === "budget") {
    parts.push(el("h3", "", "The read budget"));
    parts.push(el("p", "help-lede", "A query stops once it exceeds its read budget. You can adjust the budget to be higher. Re-running the same query may succeed even without adjusting the budget -- the previously fetched data will be re-used and not count against the budget on the re-run."));
    parts.push(el("h5", "", "Example"), legend(), ...examplesOf(id));
  } else if (id === "meta") {
    parts.push(el("h3", "", "About the data"));
    parts.push(el("p", "help-lede", "The <code>meta</code> table's single row contains data about the data itself."));
    const t = el("table", "help-cols", "<thead><tr><th>Column</th><th>What it is</th></tr></thead>"), tb = el("tbody");
    for (const [c, what] of META) tb.append(el("tr", "", `<td>${esc(c)}</td><td>${what}</td>`));
    t.append(tb);
    parts.push(t, el("p", "help-lede", "The last four are for a region's cut, a copy of one place's data on your own computer. On this page, which reads the whole planet, they're null."));
    parts.push(el("h5", "", "Example"), ...examplesOf(id));
  } else if (id === "license") {
    parts.push(el("h3", "", "License"));
    parts.push(el("p", "help-lede", 'The data is from OpenStreetMap, © OpenStreetMap contributors, and is available under the <a target="_blank" rel="noopener" href="https://opendatacommons.org/licenses/odbl/">Open Database License</a> (ODbL).'));
    parts.push(el("ul", "", '<li>If you publicly share something made with it, like a map, a chart or a screenshot, credit "© OpenStreetMap contributors" and link to <a target="_blank" rel="noopener" href="https://www.openstreetmap.org/copyright">https://www.openstreetmap.org/copyright</a>.</li><li>If you publicly share the data itself, or a database made from it (query results, or results combined with your own data), it must be under the ODbL too, with the same credit.</li>'));
    parts.push(el("p", "help-lede", 'The OSM Foundation\'s <a target="_blank" rel="noopener" href="https://osmfoundation.org/wiki/Licence/Community_Guidelines">community guidelines</a> has more details.'));
  }
  return parts;
}

// The sidebar: a link to each page, under its section's heading.
function navOf() {
  const nav = el("nav", "help-nav");
  let section;
  for (const [id, label, sec] of PAGES) {
    if (sec && sec !== section) nav.append(el("h4", "", esc((section = sec))));
    const a = el("a", "", TABLES[id] ? `<code>${esc(label)}</code><small>${esc(CARD[id])}</small>` : esc(label));
    a.dataset.go = a.dataset.page = id;
    nav.append(a);
  }
  return nav;
}

// Open the help, at a page (its id: "start", a table's name…). `examples`: the page's
// (examples.js); `onTry(example)`, an example chosen; `current()`, the label of the one in
// the query's box, if it is one.
let open = null;
// Where the help was when last shut: its page and how far down (opened again with no page
// of its own: there again).
let last = null;
export function openHelp({ examples, onTry, page, current = () => null }) {
  if (open) return open.go(page ?? "start");
  const byLabel = new Map(examples.map((e) => [e.label, e]));
  const back = el("div", "help-back"), box = el("div", "help");
  box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-labelledby", "help-title");
  const top = el("div", "help-top", `<h2 id="help-title">SQL help</h2><span class="hint">Esc to close · <kbd>?</kbd> to reopen</span>`);
  const x = el("button", "help-x"); x.type = "button"; x.textContent = "×"; x.setAttribute("aria-label", "Close");
  top.append(x);
  const nav = navOf(), body = el("div", "help-body");
  box.append(top, nav, body); back.append(box);
  const before = document.activeElement;
  const close = () => { last = { page: shown, scroll: body.scrollTop }; back.remove(); document.removeEventListener("keydown", key); open = null; before?.focus?.(); };
  const key = (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
  document.addEventListener("keydown", key);
  x.addEventListener("click", close);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  // A link to another of its pages (the sidebar's, or in its text: <a data-go="functions">):
  // that page, here; ctrl- or shift-clicked, the browser's: the page of its own, there.
  box.addEventListener("click", (e) => { const a = e.target.closest("a[data-go]"); if (a && !elsewhere(e)) { e.preventDefault(); go(a.dataset.go); } });
  pointLinks(nav);
  const cardOf = (ex) => card(ex, { current: current(), tryIt: (ex) => { close(); onTry(ex); } });

  function render(id) {
    body.replaceChildren(...pageParts(id, { byLabel, cardOf }));
    pointLinks(body);
    body.scrollTop = 0;
  }
  let shown;
  function go(id) {
    if (!PAGES.some(([p]) => p === id)) id = "start";
    shown = id;
    for (const a of nav.querySelectorAll("a")) a.classList.toggle("on", a.dataset.page === id);
    render(id);
    showTab();
  }
  // On a phone the sidebar is a row of tabs, wider than the screen: the page's tab in the
  // middle of it, so reopened on Parameters, its tab shows. (Its own scroll only, not the page's.)
  function showTab() {
    const a = nav.querySelector("a.on");
    if (!a || nav.scrollWidth <= nav.clientWidth) return;
    const n = nav.getBoundingClientRect(), r = a.getBoundingClientRect();
    nav.scrollLeft += r.left - n.left - (nav.clientWidth - r.width) / 2;
  }
  document.body.append(back);
  go(page ?? last?.page ?? "start");
  if (page == null && last) body.scrollTop = last.scroll;
  x.focus();
  open = { go, close };
}

// The help as a page of its own, in `root`: the sidebar, then every page, each its section
// (its id: /sql/help#pois), as the modal shows them. Made when the site's built
// (tools/sqlhelp.mjs), so it's all there with no JavaScript, for search engines and LLMs too;
// run unbuilt (npm run serve), by the page.
export function renderHelpPage(root, { examples }) {
  const byLabel = new Map(examples.map((e) => [e.label, e]));
  const cardOf = (ex) => card(ex);
  const nav = navOf(), body = el("div", "help-body");
  for (const [id] of PAGES) {
    const sec = el("section", "help-section");
    sec.id = id;
    sec.append(...pageParts(id, { byLabel, cardOf }));
    body.append(sec);
  }
  root.append(nav, body);
  // (Its links to another page: to that section, here.)
  for (const a of root.querySelectorAll("a[data-go]")) a.setAttribute("href", `#${a.dataset.go}`);
}
// The sidebar marks the section being read.
export function markHelpPage(root) {
  const nav = root.querySelector(".help-nav"), body = root.querySelector(".help-body");
  const mark = () => {
    const at = [...body.children].find((s) => s.getBoundingClientRect().bottom > 120) ?? body.lastElementChild;
    for (const a of nav.querySelectorAll("a")) a.classList.toggle("on", a.dataset.page === at.id);
  };
  addEventListener("scroll", mark, { passive: true });
  mark();
}
