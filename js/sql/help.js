// The SQL page's help (sql.html): a modal, a page at a time, chosen in its sidebar: what
// a query reads, each table (its columns, what it needs, its examples), and the functions,
// parameters and budget. Its examples are the page's own (examples.js), by label; Try it
// hands one to `onTry` (sql.js: loads it and runs it).
// On a table's page, an example on that table alone shows in green what decides what's read:
// conditions on the table's pushed columns (tables.js), within(), has_tag(), lon/lat ranges.

// Each table: its columns, [name, what it is, whether it decides what's read], and what a
// query on it needs. (test/sqlhelp.test.mjs: the same columns as tables.js, and pushed ones.)
export const TABLES = {
  names: {
    blurb: "Anything with a name: shops, parks, schools, streets, places.",
    needs: "<b>Needs a name.</b> Must filter on <code>name</code> or <code>alias</code>. e.g. <code>name = 'Tim Hortons'</code> or <code>alias like 'tim hort%'</code>, or <code>name like '%public library%'</code>.",
    cols: [
      ["name", "Its name.", "read"],
      ["alias", "Any of its names: its name, or an old, short, official or brand name. A thing has a row for each of its names; <code>name</code> searches only the main one.", "read"],
      ["kind", "What it is: <code>amenity=cafe</code>, <code>highway=residential</code>… When a thing has multiple kinds, only one is shown.  TODO: join against the pois table to find all of its kinds."],
      ["addr", "Its address, where it has one."],
      ["town", "The city, town, village or hamlet it's in, or nearest to, computed by finding the administrative boundary that contains its lat/lon."],
      ["region", "Its town's region (OSM <code>admin_level</code> 4), in English where OSM has it."],
      ["country", "Its town's country (OSM <code>admin_level</code> 2), in English where OSM has it."],
      ["popularity", "How well known it is based on <a href=\"https://qrank.wmcloud.org/\" target=\"_blank\" rel=\"noopener\">QRank</a>. Bigger numbers are more popular."],
      ["size_m2", "The size of its bounding box, in square metres, roughly. 0 for a point."],
      ["lon, lat, geom", "Its point for nodes, or a point in/on the shape for ways/relations. <code>geom</code> is the same point as GeoJSON", "box"],
    ],
    examples: ["a name", "Tim Hortons in Ontario, by kind", "Kitchener's Tim Hortons, the slow way (2.3 MB)", "Kitchener's Tim Hortons, the quick way", "any five Tim Hortons", "public libraries in the Region of Waterloo", "the best-known Waterloos", "the whole planet, by town (2.5 MB)"],
  },
  addresses: {
    blurb: "Every house number, with its street and city.",
    needs: "<b>Needs a house number or a box.</b> <code>number = '35'</code>, or <code>within(geom, …)</code> or <code>lon</code>/<code>lat</code> ranges.",
    cols: [
      ["number", "The house number, as text: <code>'35'</code>, <code>'12A'</code>.", "read"],
      ["street", "Its <code>addr:street</code>: <code>= 'Northlake Drive'</code> or <code>like 'northlake%'</code>.", "read"],
      ["city", "Its <code>addr:city</code>, when present."],
      ["town", "The city, town, village or hamlet it's in, or nearest to, computed by finding the administrative boundary that contains its lat/lon."],
      ["region", "Its town's region (OSM <code>admin_level</code> 4), in English where OSM has it."],
      ["country", "Its town's country (OSM <code>admin_level</code> 2), in English where OSM has it."],
      ["lon, lat, geom", "Its point for nodes, or a point in/on the shape for ways/relations. <code>geom</code> is the same point as GeoJSON", "box"],
    ],
    examples: ["an address", "every address on a street", "the nearest 35s", "35 King Street, the planet over", "Kitchener's commonest streets with a 35"],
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
    needs: "<b>Needs a tag and a box.</b> <code>kind = 'amenity=cafe'</code> (or <code>like 'amenity=%'</code>), and <code>within(geom, …)</code> or <code>lon</code>/<code>lat</code> ranges.",
    cols: [
      ["kind", "One tag, <code>key=value</code>. A feature with several tags will appear as multiple rows, once per tag.", "read"],
      ["name", "Its <code>name</code> tag, if any."],
      ["osm", "Its OSM id, <code>w45</code>: links to openstreetmap.org, and <code>within()</code> takes it."],
      ["tags", "All its tags, as JSON. To filter by a tag, use <a href=\"#\" data-go=\"functions\"><code>has_tag(tags, 'brand=Tim Hortons')</code></a>: it limits network data, and <code>json_extract</code> doesn't.", "has_tag"],
      ["lon, lat, geom", "Its point for nodes, or a point in/on the shape for ways/relations. <code>geom</code> is the same point as GeoJSON", "box"],
      ["shape", "Its GeoJSON: point, line or outline. For <code>length()</code>, <code>area()</code>, <code>within(x.geom, n.shape)</code>, etc. For speed, prefer <code>geom</code> if you don't need the full shape."],
      ["members", "A relation's members, as JSON: <code>[{\"osm\": \"n123\", \"role\": \"platform\"}, …]</code>. Empty for nodes and ways. Use <code>json_each(members)</code> to join them."],
    ],
    examples: ["Waterloo's biggest parks", "Kitchener's cafés, by cuisine", "Blue Mountain's runs, on the map", "ski runs at Blue Mountain, by difficulty", "Waterloo's longest streets", "Ontario's Tim Hortons with no opening hours (6 MB)", "the bus routes that stop at Kitchener's Central Station"],
  },
  tag_counts: {
    blurb: "Quick tallies of a tag's values over an area, like Kitchener's commonest amenities, without downloading any features.",
    needs: "<b>Needs a key and a box.</b> <code>key = 'amenity'</code>, and <code>within(geom, …)</code> or <code>lon</code>/<code>lat</code> ranges.",
    note: "<b>What it can't count</b><ul><li>Descriptive keys: names, addresses, <code>brand</code>, <code>operator</code>, <code>website</code>, <code>opening_hours</code>…</li><li>Rare free-text values: <code>cuisine=Thai</code> is dropped, <code>cuisine=thai</code> is counted.</li><li>For those, use <a href=\"#\" data-go=\"pois\"><code>pois</code></a> with <code>has_tag()</code>.</li></ul>",
    estimate: "<p><b>Why it's an estimate.</b> Counts are kept per tile. A tile wholly inside your box counts in full; a tile on its edge counts in proportion to how much of it is inside.</p><p><span class=\"sw in\"></span><code>least</code>: only the tiles wholly inside. <span class=\"sw edge\"></span><code>most</code>: every tile it touches, edge and inside.</p>",
    cols: [
      ["key", "The tag's key: <code>amenity</code>.", "read"],
      ["value", "One of its values: <code>cafe</code>."],
      ["count", "The estimate."],
      ["least, most", "The bounds around it."],
      ["lon, lat, geom", "The area to count over (not a feature's point).", "box"],
    ],
    examples: ["Kitchener's commonest amenities", "Toronto's cuisines"],
  },
};

// tag_counts' estimate, drawn: a box (blue) over a grid of tiles, the one wholly inside
// (least's) and those it only touches (most's too).
const TILES_SVG = (() => {
  const inside = new Set(["1,1"]), touched = new Set(["1,0", "2,0", "0,1", "2,1", "0,2", "1,2", "2,2"]);
  let r = "";
  for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) {
    const k = `${x},${y}`, f = inside.has(k) ? "#bbf7d0" : touched.has(k) ? "#fef3c7" : "#fff";
    r += `<rect x="${x * 50}" y="${y * 50}" width="50" height="50" fill="${f}"/>`;
  }
  return `<svg viewBox="0 0 200 150" width="200" height="150" aria-hidden="true"><g stroke="#d1d5db">${r}</g><rect x="30" y="30" width="105" height="95" fill="none" stroke="#2563eb" stroke-width="2.5"/></svg>`;
})();

const CARD = { names: "places by name", addresses: "house numbers", crossings: "intersections", pois: "map features", tag_counts: "tallies" };
const NEEDS = { names: "needs a name", addresses: "needs a number or a box", crossings: "needs at least one street", pois: "needs a tag and a box", tag_counts: "needs a key and a box" };
const TAG = { read: ["k", "limits network data"], box: ["k", "limits network data"], has_tag: ["k", "limits network data"] };

// The functions, in groups: [heading, [call, what it does, whether it limits network data]].
const FUNCTIONS = [
  ["Choosing what's read", [
    ["within(geom, place)", "Keeps the rows inside a place, and reads only the areas its outline touches. A place is a name (<code>'Kitchener'</code>), an OSM id (<code>'r2062153'</code>), a circle (<code>around()</code>) or a shape (<code>n.shape</code>).<br>TIP: <code>Waterloo, Ontario</code> is safer than <code>Waterloo</code> !", true],
    ["around(geom, metres)", "A circle, for <code>within()</code>: <code>within(a.geom, around(n.geom, 300))</code>, within 300 m of each <code>n</code>. Reads only the circle's box.", true],
    ["has_tag(tags, 'key=value')", "<code>pois</code> only: whether a feature has the tag (or <code>'key'</code>, any value). Reads only what has it.", true],
  ]],
  ["Measuring", [
    ["distance(a, b)", "Metres between two points."],
    ["dwithin(a, b, metres)", "Whether two points are within <code>metres</code> of each other. For speed, prefer <code>within(a.geom, around(b.geom, metres))</code>."],
    ["length(shape)", "Metres along a line."],
    ["road_length(collect(shape))", "The same, but a divided road's two sides once."],
    ["area(shape)", "Square metres."],
    ["centroid(shape)", "Its middle, as a point."],
    ["intersects(a, b)", "Whether two shapes touch."],
    ["collect(shape)", "Joins a group's shapes into one (an aggregate)."],
  ]],
];
// nearest(), a table: [call, what it does], its arguments, a join of it.
const NEAREST = {
  row: ["nearest(kind, geom, k, metres)", "A table: the <code>k</code> features of <code>kind</code> nearest each point, none further than <code>metres</code> (1 and 2,000 if left out), with their <code>distance</code>. <code>left join</code> it to keep the rows with none.", true],
  args: "<code>kind</code>, a <code>pois</code> tag (<code>'highway=bus_stop'</code>); <code>geom</code>, the point; then <code>k</code> (default 1) and <code>metres</code> (default 2,000), if wanted.",
  cols: "<code>pois</code>' columns (<code>kind</code>, <code>name</code>, <code>osm</code>, <code>tags</code>, <code>lon</code>, <code>lat</code>, <code>geom</code>, <code>shape</code>), and <code>distance</code>, in metres.",
  join: "select h.osm, n.name, n.distance\nfrom pois h left join nearest('highway=bus_stop', h.geom) n\nwhere h.kind = 'amenity=cafe' and within(h.geom, 'Kitchener')",
};

// The example on "How a query reads": each condition numbered, as the notes beside it.
const READS = ["Kitchener's cafés with outdoor seating", `select name, lon, lat\nfrom pois\nwhere kind = 'amenity=cafe'\n  and within(geom, 'Kitchener')\n  and json_extract(tags, '$.outdoor_seating') = 'yes'`];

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

// The spans of `sql` that decide what a table reads, as [start, end]: on its pushed columns
// (= / like / in, a literal or a parameter), within(…), has_tag(…), lon/lat between. Only
// for a query on that table alone (no join, no subquery): else none.
export function readSpans(sql, pushed) {
  // (Which tables: by the query, not its comments, which may say "from".)
  const code = sql.replace(/--[^\n]*/g, "");
  if ((code.match(/\bfrom\b/gi) || []).length !== 1 || /\bjoin\b|\bfrom\s+\w+(\s+\w+)?\s*,/i.test(code)) return [];
  const spans = [], comment = (i) => sql.slice(sql.lastIndexOf("\n", i) + 1, i).includes("--");
  const lit = String.raw`(?:'(?:[^']|'')*'|[:@$]\w+)`;
  const cond = new RegExp(String.raw`\b(?:\w+\.)?(?:${pushed.join("|")})\s*(?:=|like|in)\s*(?:${lit}|\((?:\s*${lit}\s*,?)+\))`, "gi");
  for (const m of sql.matchAll(cond)) spans.push([m.index, m.index + m[0].length]);
  for (const m of sql.matchAll(/\b(?:\w+\.)?(?:lon|lat)\s+between\s+[-\d.]+\s+and\s+[-\d.]+/gi)) spans.push([m.index, m.index + m[0].length]);
  for (const m of sql.matchAll(/\b(within|has_tag)\(/g)) {
    let depth = 0, i = m.index + m[1].length;
    for (; i < sql.length; i++) { if (sql[i] === "(") depth++; else if (sql[i] === ")" && --depth === 0) break; }
    spans.push([m.index, i + 1]);
  }
  // (Sorted, and none inside another: has_tag()'s literal inside within()'s, say.)
  const kept = [];
  for (const sp of spans.filter(([a]) => !comment(a)).sort((x, y) => x[0] - y[0] || y[1] - x[1])) if (!kept.length || sp[0] >= kept.at(-1)[1]) kept.push(sp);
  return kept;
}
function highlight(sql, pushed) {
  const spans = pushed ? readSpans(sql, pushed) : [];
  let out = "", at = 0;
  for (const [a, b] of spans) { out += colour(sql.slice(at, a)) + `<span class="read">${colour(sql.slice(a, b))}</span>`; at = b; }
  return out + colour(sql.slice(at));
}

// The pages, in the sidebar's order: [id, its label, its section].
const PAGES = [
  ["start", "Start here"], ["reads", "How a query reads"],
  ...Object.keys(TABLES).map((t) => [t, t, "Tables"]),
  ["functions", "Places & geometry", "Reference"], ["params", "Parameters", "Reference"], ["budget", "The read budget", "Reference"],
];
// Each page's examples, by label (examples.js's: test/sqlhelp.test.mjs).
export const PAGE_EXAMPLES = {
  ...Object.fromEntries(Object.entries(TABLES).map(([t, d]) => [t, d.examples])),
  functions: ["35s within 300 m of Kitchener's Tim Hortons", "Kitchener's neighbourhoods with the most cafés", "Kitchener's neighbourhoods with no playground", "Waterloo homes more than 800 m from a bus stop (9 MB)"],
  nearest: ["how far Waterloo homes are from a bus stop, as a chart (9 MB)"],
  params: ["libraries in each county of a province (9 MB)"],
  budget: ["every address numbered 1 (over budget)"],
};

const el = (tag, cls, html) => Object.assign(document.createElement(tag), { className: cls || "" }, html != null ? { innerHTML: html } : {});

// Open the help, at a page (its id: "start", a table's name…). `examples`: the page's
// (examples.js); `onTry(example)`, an example chosen; `onBench()`, the benchmark.
let open = null;
export function openHelp({ examples, onTry, onBench, page = "start" }) {
  if (open) return open.go(page);
  const byLabel = new Map(examples.map((e) => [e[0], e]));
  const back = el("div", "help-back"), box = el("div", "help");
  box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-labelledby", "help-title");
  const top = el("div", "help-top", `<h2 id="help-title">SQL help</h2><span class="hint">Esc to close · <kbd>?</kbd> to reopen</span>`);
  const x = el("button", "help-x"); x.type = "button"; x.textContent = "×"; x.setAttribute("aria-label", "Close");
  top.append(x);
  const nav = el("nav", "help-nav"), body = el("div", "help-body");
  box.append(top, nav, body); back.append(box);
  let section;
  for (const [id, label, sec] of PAGES) {
    if (sec && sec !== section) nav.append(el("h4", "", esc((section = sec))));
    const a = el("a", "", sec === "Tables" ? `<code>${esc(label)}</code><small>${esc(CARD[id])}</small>` : esc(label));
    a.href = "#"; a.dataset.page = id;
    a.addEventListener("click", (e) => { e.preventDefault(); go(id); });
    nav.append(a);
  }
  const before = document.activeElement;
  const close = () => { back.remove(); document.removeEventListener("keydown", key); open = null; before?.focus?.(); };
  const key = (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
  document.addEventListener("keydown", key);
  x.addEventListener("click", close);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  // A link in the help's text to another of its pages: <a data-go="functions">.
  body.addEventListener("click", (e) => { const a = e.target.closest("a[data-go]"); if (a) { e.preventDefault(); go(a.dataset.go); } });

  // An example, as a card: its label, its SQL (green: what decides what's read, on a
  // table's own page), and Try it.
  const card = (ex, pushed) => {
    const [label, sql, mb] = ex;
    const c = el("div", "help-ex");
    const h = el("div", "help-ex-h", `<span>${esc(label.replace(/ \((\d+(\.\d+)? MB|over budget)\)$/, ""))}${mb ? `<em>reads up to ${mb} MB</em>` : /over budget/.test(label) ? "<em>stops over its budget</em>" : ""}</span>`);
    const b = el("button", "help-try"); b.type = "button"; b.textContent = "Try it";
    b.addEventListener("click", () => { close(); onTry(ex); });
    h.append(b);
    c.append(h, el("pre", "", highlight(sql, pushed)));
    return c;
  };
  const examplesOf = (id, pushed) => (PAGE_EXAMPLES[id] || []).map((l) => byLabel.get(l)).filter(Boolean).map((e) => card(e, pushed));
  const legend = () => el("p", "help-legend", `<span class="read">Green</span>: limits how much data is sent over the network. The more of your conditions are green, the less is downloaded.`);

  function render(id) {
    const parts = [];
    if (id === "start") {
      parts.push(el("h3", "", "SQLite, over the whole planet, in your browser"));
      parts.push(el("p", "help-lede", `We expose five <a href="https://www.sqlite.org/vtab.html" target="_blank" rel="noopener">virtual tables</a>. Queries against them read only as much as needed to satisfy the WHERE and LIMIT clauses -- it's important to specify them!`));
      const cards = el("div", "help-cards");
      for (const [t, d] of Object.entries(TABLES)) {
        const a = el("a", "help-card", `<div class="help-card-h"><b>${t}</b><span class="help-needs">${NEEDS[t]}</span></div><p>${d.blurb.split(". ")[0].replace(/\.$/, "")}.</p><span class="help-more">Learn more →</span>`);
        a.href = "#"; a.addEventListener("click", (e) => { e.preventDefault(); go(t); });
        cards.append(a);
      }
      parts.push(cards);
    } else if (id === "reads") {
      parts.push(el("h3", "", "Every query says what or where"));
      parts.push(el("p", "help-lede", "Only the data necessary for your query is fetched. Conditions in the query's <code>where</code> inform which slices of the planet are read."));
      const pre = el("pre", "", highlight(READS[1], TABLES.pois.cols.filter((c) => c[2] === "read").map((c) => c[0])).replace(/(&#39;|')amenity=cafe'<\/span><\/span>/, "$&<sup class=\"n\">2</sup>").replace(/Kitchener'<\/span>\)<\/span>/, "$&<sup class=\"n\">3</sup>").replace(/'yes'<\/span>/, "$&<sup class=\"n\">4</sup>").replace('<span class="kw">from</span> pois', '<span class="kw">from</span> <span class="read">pois</span><sup class="n">1</sup>'));
      const ex = card(READS); ex.querySelector("pre").replaceWith(pre);
      const grid = el("div", "help-split");
      grid.append(el("ol", "help-anno",
        "<li><b>Which table:</b> <code>pois</code> decides what can be read at all: the map's features by tag. Each table has its own columns and needs its own conditions.</li>" +
        "<li><b>What:</b> <code>kind</code> picks which features are read: only cafés.</li>" +
        "<li><b>Where:</b> <code>within()</code> limits results to only those inside of Kitchener's administrative boundary. <code>lon</code> and <code>lat</code> ranges can do the same for a box.</li>" +
        "<li><b>Checked after:</b> everything else, like this <code>json_extract</code>. You'll always get correct results, but the extra conditions don't help to limit the amount of data read to answer your query.</li>"), ex);
      parts.push(grid, el("p", "help-lede", "If you forget to add a filter to constrain the size of your request, the query will stop and ask you to add one."));
      parts.push(el("p", "help-lede", "Results are streamed until the query is complete or the data read limit (in MB) is reached. You can increase the limit if desired."));
    } else if (TABLES[id]) {
      const d = TABLES[id], pushed = d.cols.filter((c) => c[2] === "read").map((c) => c[0]);
      parts.push(el("h3", "", `<code>${id}</code> ${esc(CARD[id])}`), el("p", "help-lede", d.blurb), el("div", "help-need", d.needs));
      if (d.note) parts.push(el("div", "help-note", d.note));
      if (d.estimate) parts.push(el("div", "help-est", TILES_SVG + `<div>${d.estimate}</div>`));
      const t = el("table", "help-cols", "<thead><tr><th>Column</th><th>What it is</th><th></th></tr></thead>");
      const tb = el("tbody");
      for (const [c, what, tag] of d.cols) tb.append(el("tr", "", `<td>${esc(c)}</td><td>${what}</td><td>${tag ? `<span class="help-tag k">${TAG[tag][1]}</span>` : `<span class="help-tag f">checked after</span>`}</td>`));
      t.append(tb);
      parts.push(t, el("h5", "", "Examples"), legend(), ...examplesOf(id, pushed));
    } else if (id === "functions") {
      parts.push(el("h3", "", "Places & geometry"));
      parts.push(el("p", "help-lede", "Every table has <code>geom</code>, its row's point as GeoJSON, and <code>pois</code> has <code>shape</code>, its outline or line. So what can you do with them?"));
      const tag = (less) => less ? `<span class="help-tag k">limits network data</span>` : `<span class="help-tag f">checked after</span>`;
      for (const [heading, fns] of FUNCTIONS) {
        const t = el("table", "help-cols", "<thead><tr><th>Function</th><th>What it does</th><th></th></tr></thead>");
        const tb = el("tbody");
        for (const [f, what, less] of fns) tb.append(el("tr", "", `<td>${esc(f)}</td><td>${what}</td><td>${tag(less)}</td>`));
        t.append(tb);
        parts.push(el("h4", "help-group", esc(heading)), t);
      }
      const [nf, nwhat, nless] = NEAREST.row;
      parts.push(el("h4", "help-group", "Table-valued"));
      const nt = el("table", "help-cols", "<thead><tr><th>Table</th><th>What it is</th><th></th></tr></thead>");
      const ntb = el("tbody");
      ntb.append(el("tr", "", `<td>${esc(nf)}</td><td>${nwhat}</td><td>${tag(nless)}</td>`));
      ntb.append(el("tr", "", `<td>arguments</td><td>${NEAREST.args}</td><td></td>`));
      ntb.append(el("tr", "", `<td>columns</td><td>${NEAREST.cols}</td><td></td>`));
      nt.append(ntb);
      parts.push(nt, el("pre", "help-snippet", highlight(NEAREST.join)), ...examplesOf("nearest"));
      parts.push(el("h5", "", "Joins"), ...examplesOf(id));
    } else if (id === "params") {
      parts.push(el("h3", "", "Parameters"));
      parts.push(el("p", "help-lede", "A named parameter, <code>:place</code> (or <code>@place</code>, <code>$place</code>), gets a box under the query. What's typed there is its value (a number, if it reads as one), and Copy link keeps it."));
      parts.push(el("h5", "", "Example"), ...examplesOf(id));
    } else if (id === "budget") {
      parts.push(el("h3", "", "The read budget"));
      parts.push(el("p", "help-lede", "A query stops once it has read more than its budget from the network, in MB, beside Run. What it has read already is free: raise the budget and run it again to go on. Each example sets the budget it needs."));
      const p = el("p", "help-lede", "The ");
      const a = el("a", "", "benchmark"); a.href = "#bench";
      a.addEventListener("click", (e) => { e.preventDefault(); close(); onBench?.(); });
      p.append(a, " runs queries of different shapes, each twice, and shows where the time went.");
      parts.push(p, el("h5", "", "Example"), ...examplesOf(id));
    }
    body.replaceChildren(...parts);
    body.scrollTop = 0;
  }
  function go(id) {
    if (!PAGES.some(([p]) => p === id)) id = "start";
    for (const a of nav.querySelectorAll("a")) a.classList.toggle("on", a.dataset.page === id);
    render(id);
  }
  document.body.append(back);
  go(page);
  x.focus();
  open = { go, close };
}
