// sql.html: a SQL box, its answer as a table (and on the map: its shapes, or lon and lat), and a
// log of every request the index's reader made. SQLite runs in one worker (db.js), the
// reader in another (reader.js); they share memory, which needs the page cross-origin
// isolated: _headers (tools/build.mjs) says so for the page and its workers.
// ?names=planet-names-YYYYMMDD: another build's name index (as js/core/data.js).
import { toCSV, toGeoJSON, shapeColumn } from "./export.js";
import { paramsOf, valueOf } from "./params.js";
import { chartable, lineChart } from "./chart.js";
const $ = (id) => document.getElementById(id);
const BUDGET = 5; // (MB: the budget input's default, sql.html)
const MAP_MAX = 5000; // (rows drawn on the map at most)
const K = "lon between -80.65 and -80.4 and lat between 43.38 and 43.53"; // (Kitchener-Waterloo)
const EXAMPLES = [
  ["an address", `select number, street, city, lon, lat\nfrom addresses\nwhere number = '327' and street like 'northlake%'\n  and within(geom, 'Waterloo, Ontario')`],
  ["a crossing", `select a, b, lon, lat\nfrom crossings\nwhere a like 'king%' and b like 'university%'\n  and within(geom, 'Waterloo, Ontario')`],
  ["the nearest 35s", `select number, street, lon, lat\nfrom addresses\nwhere number = '35' and ${K}\norder by (lon + 80.52) * (lon + 80.52) + (lat - 43.46) * (lat - 43.46)\nlimit 20`],
  ["every address on a street", `select number, street, city, lon, lat\nfrom addresses\nwhere street = 'Northlake Drive' and within(geom, 'Waterloo, Ontario')\norder by cast(number as int)`],
  ["35 King Street, the planet over", `select number, street, city, lon, lat\nfrom addresses\nwhere number = '35' and street like 'king street%'`],
  ["Kitchener's commonest streets with a 35", `select street, count(*) as n\nfrom addresses\nwhere number = '35' and within(geom, 'Kitchener')\ngroup by street order by n desc limit 20`],
  ["a name", `select name, also, kind, lon, lat\nfrom names\nwhere also like 'egg fountain%' and within(geom, 'Waterloo, Ontario')`],
  ["Tim Hortons in Ontario, by kind", `select kind, count(*) as n\nfrom names\nwhere name like 'tim hortons%' and within(geom, 'Ontario')\ngroup by kind order by n desc`],
  ["any five Tim Hortons", `select name, kind, lon, lat\nfrom names\nwhere name like 'tim hortons%'\nlimit 5`],
  ["every address numbered 1 (over budget)", `select count(*) as n\nfrom addresses\nwhere number = '1'`],
  ["35s within 300 m of Kitchener's Tim Hortons", `select n.addr as tims, a.number || ' ' || a.street as address, round(distance(n.geom, a.geom)) as metres\nfrom names n, addresses a\nwhere n.name = 'Tim Hortons' and within(n.geom, 'Kitchener')\n  and a.number = '35' and within(a.geom, around(n.geom, 300))\norder by metres`],
  ["Blue Mountain's runs, on the map", `select name, json_extract(tags, '$.piste:difficulty') as difficulty, shape\nfrom pois\nwhere kind = 'piste:type=downhill' and within(geom, 'The Blue Mountains')`],
  ["Kitchener's neighbourhoods with the most cafés", `select n.name, count(*) as cafes\nfrom pois n, pois c\nwhere n.kind = 'boundary=administrative' and has_tag(n.tags, 'admin_level=10')\n  and within(n.geom, 'Kitchener')\n  and c.kind = 'amenity=cafe' and within(c.geom, n.shape)\ngroup by n.name order by cafes desc limit 10`],
  // (A third item: its budget, in MB, where it reads more than BUDGET; a fourth, its
  // parameters' values.)
  ["libraries in each county of a province (9 MB)", `-- :province and :level: the boxes under the query.\n-- A left join: a county with no library has 0.\nselect c.name, count(l.osm) as libraries\nfrom pois c\nleft join pois l on l.kind = 'amenity=library' and within(l.geom, c.shape)\nwhere c.kind = 'boundary=administrative' and within(c.geom, :province)\n  and has_tag(c.tags, 'admin_level=' || :level)\ngroup by c.name order by libraries desc`, 10, { ":province": "Ontario", ":level": "6" }],
  ["Kitchener's neighbourhoods with no playground", `select n.name, count(p.osm) as playgrounds, n.shape\nfrom pois n\nleft join pois p on p.kind = 'leisure=playground' and within(p.geom, n.shape)\nwhere n.kind = 'boundary=administrative' and has_tag(n.tags, 'admin_level=10')\n  and within(n.geom, 'Kitchener')\ngroup by n.name having playgrounds = 0 order by n.name`],
  ["Ontario's Tim Hortons with no opening hours (6 MB)", `-- Tim Hortons is mapped as a café or as fast food: both. Its osm id links to it on\n-- openstreetmap.org, to add the hours.\nselect name, osm, json_extract(tags, '$.addr:city') as city, lon, lat from (\n  select * from pois where kind = 'amenity=cafe' and has_tag(tags, 'brand=Tim Hortons') and within(geom, 'Ontario')\n  union all\n  select * from pois where kind = 'amenity=fast_food' and has_tag(tags, 'brand=Tim Hortons') and within(geom, 'Ontario')\n)\nwhere json_extract(tags, '$.opening_hours') is null\norder by city nulls last`, 10],
  ["Waterloo's longest streets", `-- road_length: a divided road's two carriageways counted once. (Two streets of one\n-- name would be one here, and a way that leaves Waterloo counts whole.)\nselect name, round(road_length(collect(shape))) as metres, collect(shape) as shape\nfrom pois\nwhere kind like 'highway=%' and name is not null and within(geom, 'Waterloo, Ontario')\n  and json_extract(tags, '$.highway') in ('primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'trunk')\ngroup by name order by metres desc limit 10`],
  ["Waterloo's biggest parks", `select name, round(area(shape)) as m2, centroid(shape) as centre, shape\nfrom pois\nwhere kind = 'leisure=park' and within(geom, 'Waterloo, Ontario')\norder by m2 desc limit 10`],
  ["Kitchener's cafés, by cuisine", `select json_extract(tags, '$.cuisine') as cuisine, count(*) as n\nfrom pois\nwhere kind = 'amenity=cafe' and within(geom, 'Kitchener')\ngroup by cuisine order by n desc`],
  ["ski runs at Blue Mountain, by difficulty", `-- A run may be drawn as several ways: count its name once.\nselect json_extract(tags, '$.piste:difficulty') as difficulty,\n  count(distinct coalesce(name, osm)) as runs, count(*) as ways\nfrom pois\nwhere kind = 'piste:type=downhill' and within(geom, 'The Blue Mountains')\ngroup by difficulty order by runs desc`],
  ["Waterloo homes more than 800 m from a bus stop (9 MB)", `-- Homes from pois (addresses has no osm id): each links to it on openstreetmap.org.\n-- The stops around each are read once, then from memory.\nselect json_extract(h.tags, '$.addr:housenumber') || ' ' || json_extract(h.tags, '$.addr:street') as address,\n  h.osm, h.lon, h.lat\nfrom pois h\nwhere h.kind like 'addr:housenumber=%' and within(h.geom, 'Waterloo, Ontario')\n  and not exists (select 1 from pois s where s.kind = 'highway=bus_stop' and within(s.geom, around(h.geom, 800)))\norder by address`, 20],
  ["how far Waterloo homes are from a bus stop, as a chart (9 MB)", `-- Each home's nearest stop (nearest(): within 2 km, else none), then the share of homes\n-- within each 50 m: a cumulative distribution. A result of numbers by numbers, in order, is charted.\nwith d as materialized (\n  select n.distance as m\n  from pois h left join nearest('highway=bus_stop', h.geom) n\n  where h.kind like 'addr:housenumber=%' and within(h.geom, 'Waterloo, Ontario')\n),\nb as (select cast(m / 50 as int) * 50 + 50 as metres, count(*) as n from d where m is not null group by 1)\nselect metres, round(100.0 * sum(n) over (order by metres) / (select count(*) from d), 1) as "% of homes"\nfrom b order by metres`, 20],
  ["Kitchener's commonest amenities", `-- From the map's data's counts, a tile at a time: count an estimate (a tile partly in\n-- Kitchener counts its part), between least and most.\nselect value, count, least, most\nfrom tag_counts\nwhere key = 'amenity' and within(geom, 'Kitchener')\norder by count desc limit 20`],
  ["Toronto's cuisines", `select value as cuisine, count\nfrom tag_counts\nwhere key = 'cuisine' and within(geom, 'Toronto')\norder by count desc limit 20`],
  ["the whole planet (1.3 MB)", `select area, count(*) as n\nfrom names\nwhere name like 'tim hortons%'\ngroup by area order by n desc`],
];
// The examples menu's groups, by label (anything not named: "Map features").
const GROUPS = ["Addresses", "Names", "Map features", "Tag counts", "Joins", "Charts"];
const GROUP = {
  "an address": "Addresses", "a crossing": "Addresses", "the nearest 35s": "Addresses", "every address on a street": "Addresses",
  "35 King Street, the planet over": "Addresses", "Kitchener's commonest streets with a 35": "Addresses", "every address numbered 1 (over budget)": "Addresses",
  "a name": "Names", "Tim Hortons in Ontario, by kind": "Names", "any five Tim Hortons": "Names", "the whole planet (1.3 MB)": "Names",
  "35s within 300 m of Kitchener's Tim Hortons": "Joins", "Kitchener's neighbourhoods with the most cafés": "Joins", "libraries in each county of a province (9 MB)": "Joins",
  "Kitchener's neighbourhoods with no playground": "Joins", "Waterloo homes more than 800 m from a bus stop (9 MB)": "Joins",
  "how far Waterloo homes are from a bus stop, as a chart (9 MB)": "Charts",
  "Kitchener's commonest amenities": "Tag counts", "Toronto's cuisines": "Tag counts",
};
// The benchmark's queries: one of each shape (see bench()).
const BENCH = [
  ["one address", `select * from addresses where number = '327' and street like 'northlake%' and within(geom, 'Waterloo, Ontario')`],
  ["Tim Hortons in Ontario, by kind", `select kind, count(*) from names where name like 'tim hortons%' and within(geom, 'Ontario') group by kind`],
  ["every address in Waterloo", `select count(*), avg(lon), avg(lat) from addresses where within(geom, 'Waterloo, Ontario')`],
  ["a join: 35s near Kitchener's Tim Hortons", `select count(*) from names n, addresses a where n.name like 'tim hortons%' and within(n.geom, 'Kitchener') and a.number = '35' and within(a.geom, 'Kitchener') and abs(a.lon - n.lon) < 0.01 and abs(a.lat - n.lat) < 0.01`],
  ["the first 5 Tim Hortons", `select name, lon, lat from names where name like 'tim hortons%' limit 5`],
  ["every address numbered 1, the planet over", `select count(*) from addresses where number = '1'`],
];

const named = (k, d) => (/^[a-z0-9-]+$/.test(new URLSearchParams(location.search).get(k) || "") ? new URLSearchParams(location.search).get(k) : d);
const NAMES = named("names", "planet-names-20261218c");
// The map's data (a goblin sidecar), for pois: the map's own (js/core/data.js GOBLIN_URL).
const GOBLIN = named("goblin", "planet-20261218c");
if (!crossOriginIsolated) $("status").textContent = "This page needs to share memory between its workers, and this browser won't let it (it needs the page cross-origin isolated).";
else start();

function start() {
  const map = new maplibregl.Map({ container: "map", style: "https://tiles.openfreemap.org/styles/positron", center: [-80.52, 43.46], zoom: 11 });
  map.addControl(new maplibregl.NavigationControl(), "top-right");
  map.on("load", () => {
    map.addSource("rows", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    // (Areas, then lines and areas' edges, then points: each shape as what it is.)
    // (Multi- too: collect()'s.)
    const is = (...t) => ["in", ["geometry-type"], ["literal", t]];
    const area = is("Polygon", "MultiPolygon"), line = is("LineString", "MultiLineString"), point = is("Point", "MultiPoint");
    map.addLayer({ id: "rows-fill", type: "fill", source: "rows", filter: area, paint: { "fill-color": "#2563eb", "fill-opacity": 0.15 } });
    map.addLayer({ id: "rows-line", type: "line", source: "rows", filter: ["any", area, line], paint: { "line-color": "#2563eb", "line-width": 2 } });
    map.addLayer({ id: "rows", type: "circle", source: "rows", filter: point, paint: { "circle-radius": 6, "circle-color": "#2563eb", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
    // A shape clicked: its row, in a popup and in the table.
    for (const id of ["rows", "rows-line", "rows-fill"]) {
      map.on("click", id, (e) => {
        const i = e.features[0]?.properties.row;
        if (i == null || !shown) return;
        const { columns, rows, drawn } = shown;
        const box = el("table", "pop");
        columns.forEach((c, k) => { if (k === drawn) return; const tr = document.createElement("tr"); tr.append(el("th", "", c), td(c, rows[i][k])); box.append(tr); });
        new maplibregl.Popup({ maxWidth: "320px" }).setLngLat(e.lngLat).setDOMContent(box).addTo(map);
        const tr = $("out").querySelectorAll("tr")[i + 1];
        $("out").querySelectorAll("tr.picked").forEach((t) => t.classList.remove("picked"));
        if (tr) { tr.classList.add("picked"); tr.scrollIntoView({ block: "nearest" }); }
        e.preventDefault();
      });
      map.on("mouseenter", id, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", id, () => (map.getCanvas().style.cursor = ""));
    }
  });
  let shown = null;
  const cell = (v) => (typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(5) : v ?? "");
  // A cell, as a td: an osm column's id (w45) a link to it on openstreetmap.org.
  const OSM = { n: "node", w: "way", r: "relation" };
  const td = (column, v, cls) => {
    const d = el("td", cls, cell(v)), m = column === "osm" && typeof v === "string" && /^([nwr])(\d+)$/.exec(v);
    if (m) d.replaceChildren(Object.assign(el("a", "", v), { href: `https://www.openstreetmap.org/${OSM[m[1]]}/${m[2]}`, target: "_blank", rel: "noopener" }));
    return d;
  };

  const ctrl = new SharedArrayBuffer(16), data = new SharedArrayBuffer(4 << 20);
  const { port1, port2 } = new MessageChannel();
  const reader = new Worker(new URL("reader.js", import.meta.url), { type: "module" });
  const db = new Worker(new URL("db.js", import.meta.url), { type: "module" });
  for (const [w, who] of [[reader, "The index's reader"], [db, "SQLite"]]) w.addEventListener("error", (e) => { $("status").textContent = `${who} didn't start: ${e.message || "an error"}`; });
  reader.postMessage({ port: port1, ctrl, data, base: `https://files.furfle.com/site/goblin/${NAMES}`, goblin: `https://files.furfle.com/site/goblin/${GOBLIN}` }, [port1]);
  db.postMessage({ port: port2, ctrl, data }, [port2]);

  let reads = { requests: 0, bytes: 0 };
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || "", textContent: text ?? "" });
  const kb = (b) => (b < 10240 ? `${(b / 1024).toFixed(1)} kB` : `${Math.round(b / 1024)} kB`);
  reader.onmessage = ({ data: m }) => {
    if (m.error) $("status").textContent = `The index: ${m.error}`;
    if (!m.request) return;
    const r = m.request;
    reads.requests++; reads.bytes += r.bytes;
    const tr = document.createElement("tr");
    tr.append(el("td", "", r.url.replace(/^.*\/([^/]+\/[^/?]+)(\?.*)?$/, "$1")), el("td", "", r.range.replace("bytes=", "")), el("td", "n", kb(r.bytes)), el("td", "n", `${Math.round(r.ms)} ms`));
    $("reqs").prepend(tr);
  };

  let ready = 0, asked = 0;
  const go = () => { if (++ready === 2) { $("run").disabled = false; $("run").textContent = "Run"; location.hash === "#bench" ? bench() : run(); } };
  reader.addEventListener("message", ({ data: m }) => m.ready && go());
  // Each query's answer, by id; one at a time (the page waits for each).
  const waiting = new Map();
  db.onmessage = ({ data: m }) => {
    if (m.ready) return go();
    waiting.get(m.id)?.({ ...m, reads });
    waiting.delete(m.id);
  };
  function query(sql, budget, bind) {
    reads = { requests: 0, bytes: 0 };
    const id = ++asked;
    db.postMessage({ id, sql, budget, bind });
    return new Promise((resolve) => waiting.set(id, resolve));
  }
  const ms = (t) => `${Math.round(t)} ms`;
  const split = ({ indexMs, handoverMs, sqliteMs }) => `index ${ms(indexMs)}, handing over ${ms(handoverMs)}, SQLite ${ms(sqliteMs)}`;

  // Its named parameters (:place): a box each, under the query; what's typed, kept by
  // name while the query changes (and in a link). Enter in one runs it.
  const values = new Map();
  let shownParams = "";
  function showParams() {
    const names = paramsOf($("sql").value);
    if (names.join() === shownParams) return;
    shownParams = names.join();
    $("params").replaceChildren(...names.map((n) => {
      const l = el("label", "", n), i = el("input");
      i.value = values.get(n) ?? "";
      i.setAttribute("aria-label", `parameter ${n}`);
      i.addEventListener("input", () => values.set(n, i.value));
      i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (!$("run").disabled) run(); } });
      l.append(i);
      return l;
    }));
  }
  const bindings = () => { const names = paramsOf($("sql").value); return names.length ? Object.fromEntries(names.map((n) => [n, valueOf(values.get(n))])) : undefined; };
  // A link's hash: the query, its parameters' values, and its budget if not the default
  // ("#sql=…&:place=Ontario&budget=50").
  function linkHash() {
    const mb = Number($("budget").value);
    const ps = paramsOf($("sql").value).filter((n) => values.get(n)).map((n) => [n, values.get(n)]);
    return "#" + new URLSearchParams([["sql", $("sql").value], ...ps, ...(mb > 0 && mb !== BUDGET ? [["budget", String(mb)]] : [])]).toString().replace(/\+/g, "%20");
  }
  // The status line, and its details (shown or not as the reader chose: Details).
  function status(head, details = "") {
    $("status").textContent = head;
    $("status").title = head;
    $("details").textContent = details;
    $("more").hidden = !details;
    $("details").hidden = !details || $("more").getAttribute("aria-expanded") !== "true";
  }
  $("more").addEventListener("click", () => {
    const open = $("more").getAttribute("aria-expanded") !== "true";
    $("more").setAttribute("aria-expanded", String(open));
    $("more").textContent = open ? "Hide details" : "Details";
    $("details").hidden = !open;
  });
  async function run() {
    $("run").disabled = true;
    status("Running…", $("details").textContent);
    const mb = Number($("budget").value);
    // (The query in the address: a link to it.)
    history.replaceState(null, "", linkHash());
    const m = await query($("sql").value, mb > 0 ? mb * 1048576 : undefined, bindings());
    $("run").disabled = false;
    const read = (m.scans || []).map((x) => `${x.table} "${x.key}"${x.via === "addrall" || x.via === "addrcell" ? ` (${x.via})` : ""} in ${x.read < x.areas ? `${x.read} of ` : ""}${x.areas} ${x.unit || "area"}${x.areas === 1 ? "" : x.unit === "box" ? "es" : "s"}${x.places?.length ? `, within ${x.places.join(" and ")}` : ""}${x.times > 1 ? `, ${x.times} times` : ""}${x.held ? " (from memory)" : ""}`);
    const spent = `${ms(m.ms)} (${split(m.timing)}), ${m.reads.requests} requests, ${kb(m.reads.bytes)}${read.length ? `. Read ${[...new Set(read)].slice(0, 3).join("; ")}${new Set(read).size > 3 ? "; …" : ""}` : ""}`;
    // The status: one line (rows, time, bytes); the rest under Details.
    const head = `${m.error ? (/^over budget/.test(m.error) ? "Over budget" : "Error") : `${m.rows.length} row${m.rows.length === 1 ? "" : "s"}`} · ${(m.ms / 1000).toFixed(1)} s · ${m.reads.bytes < 1048576 ? kb(m.reads.bytes) : `${(m.reads.bytes / 1048576).toFixed(1)} MB`} read`;
    status(head, `${m.error ? "" : `${m.rows.length} row${m.rows.length === 1 ? "" : "s"}, `}${spent}`);
    if (m.error) {
      const p = el("p", "err", m.error.replace(/^over budget: /, ""));
      // Over budget: a button to run it again with ten times as much.
      if (/^over budget/.test(m.error)) {
        const more = +(Number($("budget").value) * 10).toPrecision(3);
        const b = el("button", "", `Run with ${more} MB`);
        b.addEventListener("click", () => { $("budget").value = more; run(); });
        p.append(b);
      }
      $("out").replaceChildren(p);
      return;
    }
    show(m.columns, m.rows);
  }

  // The benchmark (#bench): queries of different shapes, each run twice (first: what
  // this page hasn't read yet is read; again: all from what's read), with where the
  // second run's time went. As a table, and as Markdown to paste (tools/sqlbench.mjs
  // prints it). Its budget: 200 MB.
  async function bench() {
    $("run").disabled = true;
    const out = [];
    const md = ["| Query | Rows | Read | First | Again | Again: index | handing over | SQLite |", "|---|---|---|---|---|---|---|---|"];
    for (const [label, sql] of BENCH) {
      $("status").textContent = `Benchmark: ${label}…`;
      const first = await query(sql, 200 * 1048576);
      const again = await query(sql, 200 * 1048576);
      const t = again.timing;
      const row = [label, first.error ? `error: ${first.error}` : String(first.rows.length), kb(first.reads.bytes), ms(first.ms), ms(again.ms), ms(t.indexMs), ms(t.handoverMs), ms(t.sqliteMs)];
      out.push(row);
      md.push(`| ${row.join(" | ")} |`);
      table(["Query", "Rows", "Read", "First", "Again", "Again: index", "handing over", "SQLite"], out);
    }
    $("out").append(el("pre", "md", md.join("\n")));
    $("status").textContent = `Benchmark done: ${navigator.userAgent.match(/(Firefox|Chrome|Safari)\/[\d.]+/)?.[0] ?? "this browser"}, ${navigator.hardwareConcurrency} cores.`;
    $("run").disabled = false;
    window.benchDone = md.join("\n");
  }
  function table(columns, rows) {
    const t = document.createElement("table");
    const head = document.createElement("tr");
    head.append(...columns.map((c) => el("th", "", c)));
    t.append(head);
    for (const row of rows) { const tr = document.createElement("tr"); tr.append(...row.map((v, i) => el("td", i ? "n" : "", v))); t.append(tr); }
    $("out").replaceChildren(t);
  }

  function show(columns, rows) {
    const t = document.createElement("table");
    const head = document.createElement("tr");
    head.append(...columns.map((c) => el("th", "", c)));
    t.append(head);
    for (const row of rows.slice(0, 500)) {
      const tr = document.createElement("tr");
      tr.append(...row.map((v, k) => td(columns[k], v, typeof v === "number" ? "n" : "")));
      t.append(tr);
    }
    // Downloads: all its rows (not only the 500 shown), as CSV, and as GeoJSON if it has shapes.
    const down = el("p", "downloads", "Download: ");
    const save = (label, name, type, text) => {
      const a = el("a", "", label);
      a.href = "#";
      a.addEventListener("click", (e) => {
        e.preventDefault();
        const u = URL.createObjectURL(new Blob([text()], { type }));
        Object.assign(document.createElement("a"), { href: u, download: name }).click();
        setTimeout(() => URL.revokeObjectURL(u), 1000);
      });
      return a;
    };
    down.append(save("CSV", "query.csv", "text/csv", () => toCSV(columns, rows)));
    if (shapeColumn(columns, rows) >= 0 || (columns.includes("lon") && columns.includes("lat"))) down.append(" · ", save("GeoJSON", "query.geojson", "application/geo+json", () => JSON.stringify(toGeoJSON(columns, rows))));
    // A chart, where the rows are its shape (chart.js: numbers by numbers, in order).
    const shape = chartable(columns, rows);
    $("out").replaceChildren(...(rows.length ? [down] : []), ...(shape ? [lineChart(columns, rows, shape)] : []), t, ...(rows.length > 500 ? [el("p", "", `(the first 500 of ${rows.length})`)] : []));
    // On the map: the first column of GeoJSON shapes (shape before geom: a feature's own
    // over its point), else lon and lat. Each its row's (row: its index), the first MAP_MAX.
    const geo = (v) => typeof v === "string" && v.startsWith('{"type":"');
    const drawn = shapeColumn(columns, rows);
    const [x, y] = [columns.indexOf("lon"), columns.indexOf("lat")];
    const features = [];
    rows.slice(0, MAP_MAX).forEach((r, i) => {
      let g = null;
      if (drawn >= 0 && geo(r[drawn])) { try { g = JSON.parse(r[drawn]); } catch {} }
      else if (drawn < 0 && x >= 0 && y >= 0 && r[x] != null && r[y] != null) g = { type: "Point", coordinates: [r[x], r[y]] };
      if (g?.coordinates) features.push({ type: "Feature", properties: { row: i }, geometry: g });
    });
    shown = { columns, rows, drawn };
    map.getSource("rows")?.setData({ type: "FeatureCollection", features });
    if (features.length) {
      const b = new maplibregl.LngLatBounds();
      const walk = (c) => (typeof c[0] === "number" ? b.extend(c) : c.forEach(walk));
      for (const f of features) walk(f.geometry.coordinates);
      map.fitBounds(b, { padding: 60, maxZoom: 15, duration: 0 });
    }
  }

  // The examples, a menu by group; the one whose text the box holds, chosen in it (edit
  // the query and it's "Examples…" again).
  const groups = new Map(GROUPS.map((g) => [g, Object.assign(document.createElement("optgroup"), { label: g })]));
  EXAMPLES.forEach(([label], i) => groups.get(GROUP[label] || "Map features").append(Object.assign(document.createElement("option"), { value: String(i), textContent: label })));
  $("examples").append(...groups.values());
  $("examples").addEventListener("change", () => {
    const ex = EXAMPLES[Number($("examples").value)];
    if (!$("examples").value || !ex) return;
    const [, sql, mb = BUDGET, ps = {}] = ex;
    $("sql").value = sql; $("budget").value = mb;
    for (const [k, v] of Object.entries(ps)) values.set(k, v);
    shownParams = null; showParams();
    if (!$("run").disabled) run();
  });
  const markPill = () => { const v = $("sql").value.trim(), i = EXAMPLES.findIndex(([, sql]) => sql.trim() === v); $("examples").value = i < 0 ? "" : String(i); };
  $("sql").addEventListener("input", () => { markPill(); showParams(); });
  $("run").addEventListener("click", run);
  $("bench").addEventListener("click", (e) => { e.preventDefault(); history.replaceState(null, "", "#bench"); if (!$("run").disabled) bench(); });
  $("sql").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!$("run").disabled) run(); } });
  const hash = location.hash === "#bench" ? new URLSearchParams() : new URLSearchParams(location.hash.slice(1));
  $("sql").value = hash.get("sql") || EXAMPLES[0][1];
  for (const [k, v] of hash) if (/^[:@$]/.test(k)) values.set(k, v);
  showParams();
  markPill();
  if (Number(hash.get("budget")) > 0) $("budget").value = hash.get("budget");
  // Copy link: this query's (run or not), with its budget.
  $("copy").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}${location.search}${linkHash()}`;
    try { await navigator.clipboard.writeText(url); $("copy").textContent = "Copied"; } catch { prompt("The link:", url); }
    setTimeout(() => ($("copy").textContent = "Copy link"), 1500);
  });
}
