// sql.html: a SQL box, its answer as a table (and on the map, with lon and lat), and a
// log of every request the index's reader made. SQLite runs in one worker (db.js), the
// reader in another (reader.js); they share memory, which needs the page cross-origin
// isolated: _headers (tools/build.mjs) says so for the page and its workers.
// ?names=planet-names-YYYYMMDD: another build's name index (as js/core/data.js).
const $ = (id) => document.getElementById(id);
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
  ["the whole planet (1.3 MB)", `select area, count(*) as n\nfrom names\nwhere name like 'tim hortons%'\ngroup by area order by n desc`],
];

const NAMES = /^[a-z0-9-]+$/.test(new URLSearchParams(location.search).get("names") || "") ? new URLSearchParams(location.search).get("names") : "planet-names-20261218b";
if (!crossOriginIsolated) $("status").textContent = "This page needs to share memory between its workers, and this browser won't let it (it needs the page cross-origin isolated).";
else start();

function start() {
  const map = new maplibregl.Map({ container: "map", style: "https://tiles.openfreemap.org/styles/positron", center: [-80.52, 43.46], zoom: 11 });
  map.addControl(new maplibregl.NavigationControl(), "top-right");
  map.on("load", () => {
    map.addSource("rows", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "rows", type: "circle", source: "rows", paint: { "circle-radius": 6, "circle-color": "#2563eb", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
  });

  const ctrl = new SharedArrayBuffer(16), data = new SharedArrayBuffer(4 << 20);
  const { port1, port2 } = new MessageChannel();
  const reader = new Worker(new URL("reader.js", import.meta.url), { type: "module" });
  const db = new Worker(new URL("db.js", import.meta.url), { type: "module" });
  for (const [w, who] of [[reader, "The index's reader"], [db, "SQLite"]]) w.addEventListener("error", (e) => { $("status").textContent = `${who} didn't start: ${e.message || "an error"}`; });
  reader.postMessage({ port: port1, ctrl, data, base: `https://files.furfle.com/site/goblin/${NAMES}` }, [port1]);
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
  const go = () => { if (++ready === 2) { $("run").disabled = false; $("run").textContent = "Run"; run(); } };
  reader.addEventListener("message", ({ data: m }) => m.ready && go());
  db.onmessage = ({ data: m }) => {
    if (m.ready) return go();
    if (m.id !== asked) return;
    $("run").disabled = false;
    const read = (m.scans || []).map((x) => `${x.table} "${x.key}"${x.via === "addrall" || x.via === "addrcell" ? ` (${x.via})` : ""} in ${x.read < x.areas ? `${x.read} of ` : ""}${x.areas} ${x.unit || "area"}${x.areas === 1 ? "" : "s"}${x.places?.length ? `, within ${x.places.join(" and ")}` : ""}`);
    const spent = `${Math.round(m.ms)} ms, ${reads.requests} requests, ${kb(reads.bytes)}${read.length ? `. Read ${[...new Set(read)].slice(0, 3).join("; ")}${new Set(read).size > 3 ? "; …" : ""}` : ""}`;
    if (m.error) {
      $("status").textContent = spent;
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
    $("status").textContent = `${m.rows.length} row${m.rows.length === 1 ? "" : "s"}, ${spent}`;
    show(m.columns, m.rows);
  };

  function run() {
    reads = { requests: 0, bytes: 0 };
    $("run").disabled = true;
    $("status").textContent = "Running…";
    history.replaceState(null, "", "#sql=" + encodeURIComponent($("sql").value));
    const mb = Number($("budget").value);
    db.postMessage({ id: ++asked, sql: $("sql").value, budget: mb > 0 ? mb * 1048576 : undefined });
  }

  function show(columns, rows) {
    const t = document.createElement("table");
    const head = document.createElement("tr");
    head.append(...columns.map((c) => el("th", "", c)));
    t.append(head);
    for (const row of rows.slice(0, 500)) {
      const tr = document.createElement("tr");
      tr.append(...row.map((v) => el("td", typeof v === "number" ? "n" : "", typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(5) : v ?? "")));
      t.append(tr);
    }
    $("out").replaceChildren(t, ...(rows.length > 500 ? [el("p", "", `(the first 500 of ${rows.length})`)] : []));
    const [x, y] = [columns.indexOf("lon"), columns.indexOf("lat")];
    const features = x < 0 || y < 0 ? [] : rows.filter((r) => r[x] != null && r[y] != null).map((r) => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [r[x], r[y]] } }));
    map.getSource("rows")?.setData({ type: "FeatureCollection", features });
    if (features.length) {
      const b = new maplibregl.LngLatBounds();
      for (const f of features) b.extend(f.geometry.coordinates);
      map.fitBounds(b, { padding: 60, maxZoom: 15, duration: 0 });
    }
  }

  for (const [label, sql] of EXAMPLES) {
    const a = el("a", "", label);
    a.addEventListener("click", () => { $("sql").value = sql; if (!$("run").disabled) run(); });
    $("examples").append(a);
  }
  $("run").addEventListener("click", run);
  $("sql").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!$("run").disabled) run(); } });
  const fromHash = new URLSearchParams(location.hash.slice(1)).get("sql");
  $("sql").value = fromHash || EXAMPLES[0][1];
}
