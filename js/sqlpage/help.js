// The SQL page's help (sql.html): a modal, a page at a time, chosen in its sidebar: what
// a query reads, each table (its columns, what it needs, its examples), and the functions,
// parameters and budget. Its examples are the page's own (examples.js), by label; Try it
// hands one to `onTry` (sql.js: loads it and runs it).
// Each example shows in green what decides what's read (readSpans): conditions on a table's
// pushed columns (tables.js), within(), has_tag(), nearest(), intersects(shape, …) on pois,
// lon/lat ranges.
import { thumbOf } from "./examples.js";
import { linkHashOf } from "./params.js";

// Each table: its columns, [name, what it is, whether it decides what's read], and what a
// query on it needs. (test/sqlhelp.test.mjs: the same columns as tables.js, and pushed ones.)
export const TABLES = {
  names: {
    blurb: "Anything with a name: shops, parks, schools, streets, places.",
    needs: "<b>Needs a name.</b> Must filter on <code>name</code> or <code>alias</code>. e.g. <code>name = 'Tim Hortons'</code> or <code>alias like 'tim hort%'</code>.",
    cols: [
      ["name", "Its <code>name</code>, else its <code>brand</code>, else the first of its other names (see <code>alias</code>).", "read"],
      ["alias", "Any of its names: its <code>name</code>, <code>alt_name</code>, <code>loc_name</code>, <code>short_name</code>, <code>official_name</code>, <code>old_name</code> or <code>brand</code>, each of a <code>;</code>-separated list. A thing has a row for each of its names; <code>name</code> searches only the main one.", "read"],
      ["alias_key", "Which key the alias comes from: <code>name</code>, <code>alt_name</code>, <code>loc_name</code>, <code>short_name</code>, <code>official_name</code>, <code>old_name</code> or <code>brand</code>."],
      ["osm", "Its OpenStreetMap id: n, w or r and a number, like r2062153."],
      ["kind", "What it is: <code>amenity=cafe</code>, <code>highway=residential</code>… When a thing has multiple kinds, only one is shown. You can join against <code>pois</code> to compute its full set of tags."],
      ["addr", "Its <code>addr:housenumber</code> and <code>addr:street</code>, as <code>35 King Street</code>, where it has both."],
      ["town", "The city, town, village or hamlet it's in, or nearest to, computed by finding the administrative boundary that contains its lat/lon."],
      ["region", "Its town's region (OSM <code>admin_level</code> 4), in English where OSM has it."],
      ["country", "Its town's country (OSM <code>admin_level</code> 2), in English where OSM has it."],
      ["popularity", "How well known it is based on <a href=\"https://qrank.wmcloud.org/\" target=\"_blank\" rel=\"noopener\">QRank</a>. Bigger numbers are more popular."],
      ["size_m2", "Its area in square metres, roughly. 0 for a point or a line."],
      ["lon, lat, geom", "Its point for nodes, or a point in/on the shape for ways/relations. <code>geom</code> is the same point as GeoJSON", "box"],
    ],
    examples: ["a name", "Canadian Tire in Ontario, by kind", "Kitchener's Tim Hortons, the slow way", "Kitchener's Tim Hortons, the quick way", "any five Tim Hortons", "public libraries in the Region of Waterloo", "the best-known Waterloos"],
  },
  addresses: {
    blurb: "Every house number, with its street and city.",
    needs: "<b>Needs a house number or a box.</b> <code>number = '35'</code>, or <code>within(geom, …)</code> or <code>lon</code>/<code>lat</code> ranges.",
    cols: [
      ["number", "The house number, as text: <code>'35'</code>, <code>'12A'</code>.", "read"],
      ["street", "Its <code>addr:street</code>: <code>= 'Northlake Drive'</code> or <code>like 'northlake%'</code>.", "read"],
      ["city", "Its <code>addr:city</code>, when present."],
      ["osm", "The OSM feature with this address, as <code>'w2034991'</code> (way), <code>'r…'</code> (relation) or <code>'n…'</code> (node). Join to <code>pois</code> with <code>p.osm = a.osm</code> (pois needs its own box)."],
      ["kind", "What it is: <code>building=house</code>, <code>amenity=cafe</code>…; null for a bare address point."],
      ["town", "The city, town, village or hamlet it's in, or nearest to, computed by finding the administrative boundary that contains its lat/lon."],
      ["region", "Its town's region (OSM <code>admin_level</code> 4), in English where OSM has it."],
      ["country", "Its town's country (OSM <code>admin_level</code> 2), in English where OSM has it."],
      ["lon, lat, geom", "Its point for nodes, or a point in/on the shape for ways/relations. <code>geom</code> is the same point as GeoJSON", "box"],
    ],
    examples: ["an address", "every address on a street", "every 10 Downing Street in the world"],
  },
  crossings: {
    blurb: "Where two streets meet. Each crossing exists in both orders: <code>a</code> King, <code>b</code> Queen, and <code>a</code> Queen, <code>b</code> King.",
    needs: "<b>Needs at least one street.</b> <code>a like 'king%' and b like 'university%'</code> (or <code>=</code>).",
    cols: [
      ["a", "One street.", "read"],
      ["b", "The other.", "read"],
      ["town", "The city, town, village or hamlet it's in, or nearest to, computed by finding the administrative boundary that contains its lat/lon."],
      ["region", "Its town's region (OSM <code>admin_level</code> 4), in English where OSM has it."],
      ["country", "Its town's country (OSM <code>admin_level</code> 2), in English where OSM has it."],
      ["lon, lat, geom", "Where they cross; <code>geom</code> as GeoJSON.", "box"],
    ],
    examples: ["where King meets Weber (three times)", "every street that crosses Weber"],
  },
  pois: {
    blurb: "Every feature in the map's data, indexed by each of its tags. Cafés, parks, bus stops, ski runs, boundaries: anything OSM maps.",
    // TODO(Colin, review): the no-box line below promises more than it gives (#789). A
    // draft, from the issue:
    //   has_tag without a kind can silently return only some of the rows. The tag index
    //   covers only the by-kind copy: the poi, land and routes themes, plus rare keys
    //   from roads, buildings and points. A tag on roads, buildings, addresses or most
    //   points isn't in it. Without a box, a tag that's also on roads, buildings or
    //   points returns the copy's rows only, with no warning. (With a box it's now
    //   complete when the box's tiles fit the read limit, #791; else the index's, and
    //   partial.) Fix planned: the build counts, per key, the records outside the copy;
    //   if there are any, the page asks for a box or a kind rather than answering in part.
    needs: "<b>Best with a tag and a box.</b> <code>tags ->> 'amenity' = 'cafe'</code> (or <code>in ('cafe', 'bar')</code>, or <code>is not null</code> for any value), and <code>within(geom, …)</code> or <code>lon</code>/<code>lat</code> ranges.<br>Can be used without a tag, will read every feature in the box limited only by the <a href=\"#\" data-go=\"budget\">read limit</a>.<br>Can be used without a box when a tag is present.<br><code>has_tag(tags, 'amenity=cafe')</code> and <code>has_tag(tags, 'amenity')</code> work the same way, and are always read by their tag, however the rest of the query is written.",
    cols: [
      ["name", "Its <code>name</code> tag, if any."],
      ["osm", "Its OSM id, <code>w45</code>: links to openstreetmap.org, and <code>within()</code> takes it.", "read"],
      ["tags", "All its tags, as JSON. <code>tags ->> 'brand' = 'Tim Hortons'</code> (or <a href=\"#\" data-go=\"functions\"><code>has_tag(tags, 'brand=Tim Hortons')</code></a>) limits network data. For a quick summary of what a feature is, use <a href=\"#\" data-go=\"functions\"><code>osm_summary(tags)</code></a>: <code>amenity=cafe</code>, <code>highway=residential</code>…", "has_tag"],
      ["popularity", "How well known it is based on <a href=\"https://qrank.wmcloud.org/\" target=\"_blank\" rel=\"noopener\">QRank</a>. Bigger numbers are more popular."],
      ["lon, lat, geom", "Its point for nodes, or a point in/on the shape for ways/relations. <code>geom</code> is the same point as GeoJSON", "box"],
      ["shape", "Its GeoJSON: point, line or outline. For <code>line_length()</code>, <code>area()</code>, <code>within(x.geom, n.shape)</code>, etc. For speed, prefer <code>geom</code> if you don't need the full shape."],
      ["members", "A relation's members, as JSON: <code>[{\"osm\": \"n123\", \"role\": \"platform\"}, …]</code>. Empty for nodes and ways. Use <code>json_each(members)</code> to join them."],
      ["parents", "The relations it's a member of, as JSON: <code>[\"r123\", …]</code>."],
      ["junctions", "A road's, rail's or transit way's ends, the points it shares with another, and its tagged nodes (a stop sign, a gate), as JSON: <code>[{\"osm\": \"n123\", \"index\": 3}, …]</code>. <code>index</code> is the point in its shape."],
      ["edited", "When it was last edited: <code>2026-12-26T04:22:18Z</code> if within 30 days of the data, else the day, <code>2022-04-17</code>. Null if not known."],
      ["version", "Its OSM version as of that edit."],
    ],
    examples: ["Waterloo's biggest parks", "ski runs in The Blue Mountains, by ski area and difficulty", "Waterloo's longest streets", "Paris cafés with outdoor seating"],
  },
  // (junctions: Claude's rough draft, for Colin to rewrite.)
  junctions: {
    blurb: "Where roads, paths and railways meet or end, and the tagged nodes along them: stop signs, gates, crossings. A row for each way leaving one: one where a way ends, two where it passes through.",
    needs: "<b>Best with a tag and a box.</b> Like <code>pois</code>: <code>tags ->> 'highway' = 'residential'</code> (or <code>in ('primary', 'secondary')</code>, or <code>is not null</code> for any value) and <code>within(geom, ...)</code> or <code>lon</code>/<code>lat</code> ranges.<br>Can be used without a tag, will read every feature in the box limited only by the <a href=\"#\" data-go=\"budget\">read limit</a>.",
    cols: [
      ["node", "The junction's OSM node, <code>n123</code>. Its rows share it: <code>group by node</code> to count the ways out of it."],
      ["lon, lat, geom", "The junction's point. <code>geom</code> is the same point as GeoJSON.", "box"],
      ["way", "The way's OSM id, <code>w45</code>, as in <code>pois.osm</code>."],
      ["name", "The way's <code>name</code> tag, if any."],
      ["tags", "All the way's tags, as JSON."],
      ["is_end", "1 where the way ends here, else 0. A closed way (a loop) has no ends."],
      ["forward", "1 if this row leaves along the way's own direction (the way it's drawn, and a one-way street's), 0 if against it."],
      ["bearing", "The direction it leaves in, in degrees clockwise from north."],
    ],
    examples: ["dead ends in Waterloo", "five-way intersections in the Region of Waterloo", "where roads cross railways in Kitchener"],
  },
};

// The tables in two groups: those looked up by a name (or a number) in the name index, and
// those read from the map's data by a tag in a place. (The sidebar's sections, and Start here's.)
const GROUP = { names: "By name…", addresses: "By name…", crossings: "By name…", pois: "By tag/place…", junctions: "By tag/place…" };
const CARD = { names: "places by name", addresses: "house numbers", crossings: "street intersections", pois: "map features", junctions: "where ways meet or stop" };
const NEEDS = { names: "needs a name", addresses: "needs a number or a box", crossings: "needs at least one street", pois: "best with a tag and a box", junctions: "best with a tag and a box" };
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
    ["within(geom, place)", "Keeps the rows inside a place, and reads only the areas its outline touches. A place is a name (<code>'Kitchener'</code>), an OSM id (<code>'r2062153'</code>), a circle (<code>around()</code>) or a shape (<code>n.shape</code>).<br>Consider <code>intersects</code> when testing linear features.", true],
    ["around(geom, metres)", "A circle, for <code>within()</code>: <code>within(a.geom, around(n.geom, 300))</code>, within 300 m of each <code>n</code>. Reads only the circle's box.", true],
    ["outline(place)", "The outline <code>within()</code> uses for a place, as a shape, to draw it: <code>select outline('Kitchener') as shape</code>."],
    ["osm_id(place)", "Returns the OSM id of the given place, e.g. <code>osm_id('Canada') = 'r1428125'</code>"],
    ["has_tag(tags, 'key=value')", "<code>pois</code> and <code>junctions</code>: whether a feature has the tag (or <code>'key'</code>, any value). Reads only what has it. The same as <code>tags ->> 'key' = 'value'</code> (or <code>tags ->> 'key' is not null</code>).", true],
    ["intersects(a, b)", "Whether two shapes touch. The second argument can additionally take the same kind of arguments as <code>within</code>, in which case it limits network data.", "sometimes"],
  ]],
  ["Measuring", [
    ["distance(a, b)", "Metres between two points, or shapes (a line's or an area's nearest edge)."],
    ["dwithin(a, b, metres)", "Whether two points, or shapes, are within <code>metres</code> of each other. For speed, prefer <code>within(a.geom, around(b.geom, metres))</code>."],
    ["line_length(shape)", "Metres along a line."],
    ["road_length(collect(shape))", "The same, but a divided road's two sides once."],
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
  ["color", "A row's own colour: <code>'green'</code>, <code>'#16a34a'</code>, any CSS colour. A layer takes the first one its rows give."],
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
  const cond = new RegExp(String.raw`\b(?:(\w+)\.)?(\w+)\s*(?:=|like|in)\s*(?:${lit}|\((?:\s*${lit}\s*,?)+\))`, "gi");
  for (const m of code.matchAll(cond)) if (PUSHED[tableOf(m[1])]?.includes(m[2].toLowerCase())) spans.push([m.index, m.index + m[0].length]);
  // (A tag test, pois' and junctions': tags ->> 'k', bracketed or as json_extract, = a
  // value or :param, in a list, or is not null: what the read's by, tageq.js.)
  const tag = String.raw`(?:\(\s*(?:(\w+)\.)?tags\s*->>\s*'[^']*'\s*\)|(?:(\w+)\.)?tags\s*->>\s*'[^']*'|json_extract\(\s*(?:(\w+)\.)?tags\s*,\s*'\$\.[^']*'\s*\))`;
  const test = new RegExp(String.raw`${tag}\s*(?:=\s*${lit}|in\s*\((?:\s*${lit}\s*,?)+\)|is\s+not\s+null)`, "gi");
  for (const m of code.matchAll(test)) if (["pois", "junctions"].includes(tableOf(m[1] || m[2] || m[3]))) spans.push([m.index, m.index + m[0].length]);
  for (const m of code.matchAll(/\b(?:(\w+)\.)?(?:lon|lat)\s+between\s+[-\d.]+\s+and\s+[-\d.]+/gi)) if (tableOf(m[1])) spans.push([m.index, m.index + m[0].length]);
  for (const m of code.matchAll(/\b(within|has_tag|nearest|intersects)\(\s*(?:(\w+)\.)?(\w*)/gi)) {
    const f = m[1].toLowerCase();
    if (f !== "nearest" && !tableOf(m[2])) continue;
    if (f === "intersects" && !(tableOf(m[2]) === "pois" && m[3].toLowerCase() === "shape")) continue;
    let depth = 0, i = m.index + m[1].length;
    for (; i < code.length; i++) { if (code[i] === "(") depth++; else if (code[i] === ")" && --depth === 0) break; }
    spans.push([m.index, i + 1]);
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
function highlight(sql) {
  const spans = readSpans(sql);
  let out = "", at = 0;
  for (const [a, b] of spans) { out += colour(sql.slice(at, a)) + `<span class="read">${colour(sql.slice(a, b))}</span>`; at = b; }
  return out + colour(sql.slice(at));
}

// The pages, in the sidebar's order: [id, its label, its section].
const PAGES = [
  ["start", "Start here"],
  ...Object.keys(TABLES).map((t) => [t, t, GROUP[t]]),
  ["relations", "Relations", "Going further"], ["functions", "Places & geometry", "Going further"], ["styling", "Map styling", "Going further"], ["advanced", "Advanced examples", "Going further"],
  ["osm", "Finding things in OSM", "Reference"], ["params", "Parameters", "Reference"], ["budget", "The read budget", "Reference"], ["meta", "About the data", "Reference"],
];
// Start here's roadmap: its steps after the tables, each its pages, with a line each.
// (Claude's rough draft of the headings and lines, for Colin to rewrite.)
const ROADMAP = [
  ["Go further", [["relations", "Routes, boundaries and what they're made of."], ["functions", "Lengths, areas, distances, and what's inside what."], ["styling", "Colours, labels and widths on the map."], ["advanced", "Bigger queries, built up a step at a time."]]],
  ["When you're stuck", [["osm", "What OSM calls the thing you're after."], ["params", "Inputs for a query: :place."], ["budget", "Why a query stopped, and how to let it read more."], ["meta", "How recent the data is, and where it's from."]]],
];
// Each page's examples, by label (examples.js's: test/sqlhelp.test.mjs).
export const PAGE_EXAMPLES = {
  ...Object.fromEntries(Object.entries(TABLES).map(([t, d]) => [t, d.examples])),
  osm: ["Kitchener's commonest amenities", "…then list one of them: Kitchener's places of worship", "what tags Kitchener's cafés have", "Kitchener's cafés, by cuisine", "every tag of each thing named Kitchener City Hall"],
  functions: ["Drawing the shape of Canada", "how many homes are within 500 m of each ION station", "playgrounds within 200 m of the Iron Horse Trail", "Kitchener's neighbourhoods with the most cafés", "Kitchener's neighbourhoods with no playground", "Waterloo homes, coloured by how far they are from a bus stop"],
  styling: ["Kitchener's parks, on the map", "ski runs in The Blue Mountains, on the map", "Kitchener's parks and bus stops, in its boundary", "Kitchener's neighbourhoods, coloured by their playgrounds", "Kitchener's bus routes, in their own colours", "Kitchener's libraries, 1 km around each, and the schools inside"],
  advanced: ["Waterloo's parks, their nearest bus stops, and the routes that stop there", "cafés in each of Kitchener's neighbourhoods, as bubbles", "Kitchener's neighbourhoods, by cafés per square kilometre", "how far Waterloo homes are from a bus stop, as a chart", "Kitchener in a grid: how far each spot is from a supermarket", "Kitchener in a grid: which spots have a supermarket, a pharmacy and a school within 800 m", "Kitchener's busiest bus corridors", "a brewery crawl across the Region of Waterloo, the nearest one next", "how far you can bike from home without crossing a busy road", "Waterloo addresses with nonexistent streets"],
  relations: ["a TGV line by its OSM id, with no box", "…then its members: the TGV line's two routes", "ION's stops, in order", "the bus routes that stop at Kitchener's Central Station", "the routes that serve Kitchener's Central Station, by its parents", "Switzerland, from its boundary"],
  params: ["fast food in the map's view", "homes in a place more than a walk from a bus stop"],
  budget: ["every address numbered 1"],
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
const pointLinks = (root) => { for (const a of root.querySelectorAll("a[data-go]")) a.href = `${HELP_URL}#${a.dataset.go}`; };

// An example, as a card: its label, what its result shows besides a table (a badge), its
// budget, Try it (a link to the SQL page with it in the query's box: tryIt(ex, e) has a
// plain click, if given); its picture; its caption; its SQL (green: what decides what's read).
// `current`: the label of the one in the query's box, if it is one.
function card(ex, { tryIt, current } = {}) {
  const c = el("div", "help-ex");
  // (The one in the query's box, picked out: where the reader came from.)
  if (current != null && ex.label === current) c.setAttribute("aria-current", "true");
  const shows = ex.shows ? `<b class="help-shows ${ex.shows}">${ex.shows}</b>` : "";
  const mb = ex.budget ? `<em>reads up to ${ex.budget} MB</em>` : ex.over ? "<em>stops over its budget</em>" : "";
  const h = el("div", "help-ex-h", `<span>${esc(ex.label)}${shows}${mb}</span>`);
  const b = el("a", "help-try"); b.href = tryUrl(ex); b.textContent = "Try it";
  if (tryIt) b.addEventListener("click", (e) => { if (!elsewhere(e)) { e.preventDefault(); tryIt(ex); } });
  h.append(b);
  c.append(h);
  // (Its picture, a map's or a chart's: tools/sqlthumbs.mjs makes them. Read only when
  // its page is shown.)
  const pic = thumbOf(ex);
  if (pic) c.append(Object.assign(document.createElement("img"), { className: "help-ex-pic", src: pic, alt: "", width: 240, height: 140, loading: "lazy" }));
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
const legend = () => el("p", "help-legend", `<span class="read">Green</span>: limits how much data is sent over the network. The more of your conditions are green, the less is downloaded.`);
  if (id === "start") {
    parts.push(el("h3", "", "Query OpenStreetMap using SQL"));
    // A roadmap: how a query reads, then a table, then the rest. (Its step headings and
    // lines: Claude's rough draft, for Colin to rewrite.)
    const label = (p) => PAGES.find(([q]) => q === p)[1];
    const link = (p, line) => { const a = el("a", "help-card help-mini", `<b>${esc(label(p))}</b><p>${esc(line)}</p>`); a.dataset.go = p; return a; };
    parts.push(el("p", "help-lede", "Only the data used by your query is fetched. Its <code>where</code> clause informs which slices of the planet are needed."));
    const pre = el("pre", "", highlight(READS.sql).replace(/(&#39;|')cafe'<\/span>(<\/span>)?/, "$&<sup class=\"n\">2</sup>").replace(/Paris, France'<\/span>\)<\/span>/, "$&<sup class=\"n\">3</sup>").replace(/'%coffee%'<\/span>/, "$&<sup class=\"n\">4</sup>").replace('<span class="kw">from</span> pois', '<span class="kw">from</span> <span class="read">pois</span><sup class="n">1</sup>'));
    const ex = card(READS); ex.querySelector("pre").replaceWith(pre);
    const grid = el("div", "help-split");
    grid.append(el("ol", "help-anno",
      "<li><b>Which table:</b> we expose 5 tables covering different use cases</li>" +
      "<li><b>What:</b> a tag picks which features are read: only cafés.</li>" +
      "<li><b>Where:</b> <code>within()</code> (or <code>intersects()</code>) limits results to only those inside of a named administrative boundary. <code>lon</code> and <code>lat</code> ranges can do the same for a box.</li>" +
      "<li><b>Checked after:</b> other <code>where</code> clauses are evaluated after the data is fetched, they don't help to limit network reads.</li>"), ex);
    parts.push(grid, el("p", "help-lede", "Without a filter to limit its size, the query will stop and ask for one."));
    parts.push(el("p", "help-lede", "Results are streamed until the query is complete or the <a href=\"#\" data-go=\"budget\">configurable data read limit</a> is reached."));
    parts.push(el("h4", "help-step", "Pick a table"));
    let cards, group;
    for (const [t, d] of Object.entries(TABLES)) {
      if (GROUP[t] !== group) parts.push(el("h4", "help-group", esc((group = GROUP[t]))), (cards = el("div", "help-cards help-grid")));
      const a = el("a", "help-card", `<div class="help-card-h"><b>${t}</b><span class="help-needs">${NEEDS[t]}</span></div><p>${d.blurb.split(". ")[0].replace(/\.$/, "")}.</p><span class="help-more">Learn more →</span>`);
      a.dataset.go = t;
      cards.append(a);
    }
    ROADMAP.forEach(([h, pages]) => {
      const g = el("div", "help-cards help-grid");
      for (const [p, line] of pages) g.append(link(p, line));
      parts.push(el("h4", "help-step", esc(h)), g);
    });
  } else if (TABLES[id]) {
    const d = TABLES[id];
    parts.push(el("h3", "", `<code>${id}</code> ${esc(CARD[id])}`), el("p", "help-lede", d.blurb), el("div", "help-need", d.needs));
    if (d.note) parts.push(el("div", "help-note", d.note));
    const t = el("table", "help-cols", "<thead><tr><th>Column</th><th>What it is</th><th></th></tr></thead>");
    const tb = el("tbody");
    for (const [c, what, tag] of d.cols) tb.append(el("tr", "", `<td>${esc(c)}</td><td>${what}</td><td>${tag ? `<span class="help-tag k">${TAG[tag][1]}</span>` : `<span class="help-tag f">checked after</span>`}</td>`));
    t.append(tb);
    parts.push(t, el("h5", "", "Examples"), legend(), ...examplesOf(id));
  } else if (id === "functions") {
    parts.push(el("h3", "", "Places & geometry"));
    parts.push(el("p", "help-lede", "Every table has <code>geom</code>, its row's point as GeoJSON, and <code>pois</code> has <code>shape</code>, its outline or line. So what can you do with them?"));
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
    parts.push(t, el("p", "help-lede", "To draw a place's boundary, select <a href=\"#\" data-go=\"functions\"><code>outline('Kitchener')</code></a> as a row's shape."));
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
  } else if (id === "osm") {
    parts.push(el("h3", "", "Finding things in OSM"));
    parts.push(el("p", "help-lede", 'Not sure what OpenStreetMap calls something? Wiki\'s <a href="https://wiki.openstreetmap.org/wiki/Map_features" target="_blank" rel="noopener">map features</a> page is a good starting point.'));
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
// (its id: /sql/help#pois), as the modal shows them. The sidebar marks the one being read.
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
  for (const a of root.querySelectorAll("a[data-go]")) a.href = `#${a.dataset.go}`;
  const mark = () => {
    const at = [...body.children].find((s) => s.getBoundingClientRect().bottom > 120) ?? body.lastElementChild;
    for (const a of nav.querySelectorAll("a")) a.classList.toggle("on", a.dataset.page === at.id);
  };
  addEventListener("scroll", mark, { passive: true });
  mark();
}
