// Builds data/transit/: how often each transit route runs, from GTFS feeds.
// The app reads these small files to colour or pick routes by frequency
// (OSM's interval tags are often missing). Which feeds: data/transit/feeds.json,
// mostly the Mobility Database's catalogue for some countries (every active
// feed there that downloads without a key, from the database's own copy).
//
//   node tools/build-transit.mjs [feed-id ...] [--out dir]
//
// For each feed: download the zip, pick a typical weekday, Saturday and Sunday
// in the next three weeks (the days with the most trips, so not holidays),
// and for each route work out the average wait between departures in a few
// time bands. stop_times.txt can be hundreds of MB, so it is streamed and
// only each trip's first departure is kept. Needs `unzip` on the PATH.
//
// Output: <out>/<feed-id>.json per feed and <out>/index.json (each feed's
// bounding box, so the app knows which feeds cover an area).

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("../", import.meta.url);
const args = process.argv.slice(2);
const oi = args.indexOf("--out");
const out = oi >= 0 ? args.splice(oi, 2)[1] : new URL("data/transit/", root).pathname;
const config = JSON.parse(readFileSync(new URL("data/transit/feeds.json", root), "utf8"));
const only = new Set(args);

// Time bands, in minutes after midnight.
export const BANDS = {
  peak: { days: "weekday", from: 7 * 60, to: 9 * 60 },
  midday: { days: "weekday", from: 10 * 60, to: 15 * 60 },
  evening: { days: "weekday", from: 19 * 60, to: 22 * 60 },
  saturday: { days: "saturday", from: 10 * 60, to: 18 * 60 },
  sunday: { days: "sunday", from: 10 * 60, to: 18 * 60 },
};

// GTFS route_type → OSM route=*. Extended types (100-1700) by their hundreds.
const ROUTE_TYPES = { 0: "tram", 1: "subway", 2: "train", 3: "bus", 4: "ferry", 5: "tram", 6: "aerialway", 7: "funicular", 11: "trolleybus", 12: "monorail" };
const EXTENDED = { 1: "train", 2: "bus", 4: "subway", 7: "bus", 8: "trolleybus", 9: "tram", 10: "ferry", 12: "ferry", 13: "aerialway", 14: "funicular" };
const routeType = (t) => ROUTE_TYPES[t] || EXTENDED[Math.floor(t / 100)] || "bus";

// ---- the feeds ----

/**
 * The feeds to build: the catalogue's active ones in `countries` that need no
 * key, then any listed by hand; `networks` adds OSM names to a feed by id.
 * @param {object} config  data/transit/feeds.json
 * @param {string} catalogCSV  the Mobility Database's feeds_v2.csv
 */
export function feedList(config, catalogCSV) {
  const countries = new Set(config.catalog?.countries || []);
  const out = [];
  for (const r of catalogCSV ? parseCSV(catalogCSV) : []) {
    if (r.data_type !== "gtfs" || r.status !== "active" || r["redirect.id"] || !countries.has(r["location.country_code"])) continue;
    if (r["urls.authentication_type"] && r["urls.authentication_type"] !== "0") continue;
    const url = r["urls.latest"] || r["urls.direct_download"];
    if (!url) continue;
    const name = [r.provider, r.name].filter(Boolean).join(" – ");
    out.push({ id: r.id, name, url, country: r["location.country_code"], license: r["urls.license"] || undefined });
  }
  out.push(...(config.feeds || []));
  for (const f of out) f.networks = [...new Set([...(f.networks || []), ...(config.networks?.[f.id] || [])])];
  return out;
}

// ---- CSV ----

/** A whole CSV file into row objects (quoted fields may hold commas, "" and line breaks). */
export function parseCSV(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field), rows.push(row), (row = []), (field = "");
    } else field += c;
  }
  if (field || row.length) row.push(field), rows.push(row);
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0]);
  return (body || []).map((r) => Object.fromEntries(head.map((h, i) => [h.replace(/^\uFEFF/, ""), r[i] ?? ""])));
}

// One line of CSV into fields (quoted fields may hold commas and "").
export function splitCSV(line) {
  const out = [];
  let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let v = "";
      i++;
      while (i < line.length) {
        if (line[i] === '"' && line[i + 1] === '"') (v += '"'), (i += 2);
        else if (line[i] === '"') break;
        else v += line[i++];
      }
      out.push(v);
      i = line.indexOf(",", i);
      if (i < 0) break;
      i++;
    } else {
      const j = line.indexOf(",", i);
      out.push((j < 0 ? line.slice(i) : line.slice(i, j)).trim());
      if (j < 0) break;
      i = j + 1;
    }
  }
  return out;
}

// Calls onRow(object) for each row of a file in the zip; resolves false if the file isn't there.
function readRows(zip, file, onRow) {
  return new Promise((resolve, reject) => {
    const p = spawn("unzip", ["-p", zip, file]);
    const rl = createInterface({ input: p.stdout, crlfDelay: Infinity });
    let head = null;
    let any = false;
    rl.on("line", (line) => {
      if (!head) {
        head = splitCSV(line.replace(/^﻿/, ""));
        return;
      }
      if (!line) return;
      any = true;
      const f = splitCSV(line);
      const row = {};
      head.forEach((h, i) => (row[h] = f[i] ?? ""));
      onRow(row);
    });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 || code === 11 ? resolve(code === 0 || any) : reject(new Error(`unzip ${file}: exit ${code}`))));
  });
}

// ---- dates ----

const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
const dayOf = (s) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// "HH:MM:SS" (HH may pass 24) → minutes.
const mins = (t) => {
  const m = /^(\d+):(\d\d)/.exec(t);
  return m ? +m[1] * 60 + +m[2] : NaN;
};

// ---- one feed ----

export async function buildFeed(feed, zip, today = new Date()) {
  const agencies = [];
  await readRows(zip, "agency.txt", (r) => agencies.push({ id: r.agency_id, name: r.agency_name, url: r.agency_url }));

  const routes = new Map();
  await readRows(zip, "routes.txt", (r) => {
    routes.set(r.route_id, {
      ref: r.route_short_name || undefined,
      name: r.route_long_name || undefined,
      type: routeType(+r.route_type),
      color: r.route_color ? `#${r.route_color.toUpperCase()}` : undefined,
      textColor: r.route_text_color ? `#${r.route_text_color.toUpperCase()}` : undefined,
      agency: agencies.length > 1 ? agencies.find((a) => a.id === r.agency_id)?.name : undefined,
    });
  });

  // Which services run on which days.
  const services = new Map(); // service_id -> Set of yyyymmdd
  let start = "99999999", end = "00000000";
  const window = [];
  const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  for (let i = 0; i < 21; i++) window.push(ymd(new Date(from.getTime() + i * 864e5)));
  const runs = (sid) => services.get(sid) || services.set(sid, new Set()).get(sid);
  await readRows(zip, "calendar.txt", (r) => {
    start = r.start_date < start ? r.start_date : start;
    end = r.end_date > end ? r.end_date : end;
    for (const d of window) {
      if (d >= r.start_date && d <= r.end_date && r[WEEKDAYS[dayOf(d).getUTCDay()]] === "1") runs(r.service_id).add(d);
    }
  });
  await readRows(zip, "calendar_dates.txt", (r) => {
    if (r.exception_type === "1") {
      start = r.date < start ? r.date : start;
      end = r.date > end ? r.date : end;
    }
    if (!window.includes(r.date)) return;
    if (r.exception_type === "1") runs(r.service_id).add(r.date);
    else services.get(r.service_id)?.delete(r.date);
  });

  const trips = new Map(); // trip_id -> {route, service, dir}
  await readRows(zip, "trips.txt", (r) => trips.set(r.trip_id, { route: r.route_id, service: r.service_id, dir: r.direction_id || "0" }));

  // A typical day of each kind: the one with the most trips in the window.
  const perDay = new Map();
  for (const t of trips.values()) for (const d of services.get(t.service) || []) perDay.set(d, (perDay.get(d) || 0) + 1);
  const pick = (ok) => window.filter((d) => ok(dayOf(d).getUTCDay())).sort((a, b) => (perDay.get(b) || 0) - (perDay.get(a) || 0))[0];
  const days = { weekday: pick((w) => w >= 2 && w <= 4), saturday: pick((w) => w === 6), sunday: pick((w) => w === 0) };
  for (const k of Object.keys(days)) if (!perDay.get(days[k])) days[k] = null;

  // First departure of each trip.
  const first = new Map(); // trip_id -> [seq, minutes]
  let lon0 = 180, lat0 = 90, lon1 = -180, lat1 = -90;
  await readRows(zip, "stops.txt", (r) => {
    const lon = +r.stop_lon, lat = +r.stop_lat;
    if (!lon && !lat) return;
    lon0 = Math.min(lon0, lon), lat0 = Math.min(lat0, lat), lon1 = Math.max(lon1, lon), lat1 = Math.max(lat1, lat);
  });
  await readRows(zip, "stop_times.txt", (r) => {
    const seq = +r.stop_sequence;
    const f = first.get(r.trip_id);
    if (f && f[0] <= seq) return;
    const t = mins(r.departure_time || r.arrival_time);
    if (Number.isFinite(t)) first.set(r.trip_id, [seq, t]);
  });

  // Departures per route, direction and kind of day.
  const deps = new Map(); // route -> {weekday: {dir: [t]}, ...}
  for (const [id, t] of trips) {
    const dep = first.get(id)?.[1];
    if (dep === undefined) continue;
    const on = services.get(t.service);
    if (!on) continue;
    for (const [kind, d] of Object.entries(days)) {
      if (!d || !on.has(d)) continue;
      const r = deps.get(t.route) || deps.set(t.route, {}).get(t.route);
      ((r[kind] ||= {})[t.dir] ||= []).push(dep);
    }
  }

  const out = {};
  for (const [id, route] of routes) {
    const d = deps.get(id) || {};
    const waits = {};
    for (const [band, b] of Object.entries(BANDS)) waits[band] = wait(d[b.days], b.from, b.to);
    const weekday = Object.values(d.weekday || {}).flat();
    out[id] = {
      ...route,
      waits,
      // When it runs on a weekday: first and last departure, "HH:MM".
      span: weekday.length ? [hhmm(Math.min(...weekday)), hhmm(Math.max(...weekday))] : null,
    };
  }

  return {
    id: feed.id,
    name: feed.name,
    networks: feed.networks || [],
    license: feed.license,
    bbox: [lon0, lat0, lon1, lat1].map((x) => +x.toFixed(4)),
    agencies: agencies.map(({ name, url }) => ({ name, url })),
    valid: [start, end],
    days,
    built: ymd(today),
    routes: out,
  };
}

// Average minutes between departures in [from, to), in the busier direction;
// null if nothing leaves in the band.
export function wait(byDir, from, to) {
  let most = 0;
  for (const ts of Object.values(byDir || {})) most = Math.max(most, ts.filter((t) => t >= from && t < to).length);
  return most ? Math.round((to - from) / most) : null;
}

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// ---- run ----

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(out, { recursive: true });
  const indexFile = join(out, "index.json");
  const index = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : { feeds: {} };
  const tmp = mkdtempSync(join(tmpdir(), "gtfs-"));
  let catalogCSV = "";
  if (config.catalog?.url) {
    const res = await fetch(config.catalog.url);
    if (!res.ok) throw new Error(`the feed catalogue: HTTP ${res.status}`);
    catalogCSV = await res.text();
  }
  const feeds = feedList(config, catalogCSV);
  console.log(`${feeds.length} feeds`);
  let failed = 0;
  for (const feed of feeds) {
    if (only.size && !only.has(feed.id)) continue;
    const zip = join(tmp, `${feed.id}.zip`);
    try {
      process.stdout.write(`${feed.id}: downloading… `);
      const res = await fetch(feed.url, { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
      process.stdout.write("reading… ");
      const data = await buildFeed(feed, zip);
      writeFileSync(join(out, `${feed.id}.json`), JSON.stringify(data));
      index.feeds[feed.id] = { name: feed.name, bbox: data.bbox, built: data.built };
      console.log(`${Object.keys(data.routes).length} routes, days ${JSON.stringify(data.days)}`);
    } catch (err) {
      failed++;
      console.log(`failed: ${err.message}`);
    } finally {
      rmSync(zip, { force: true });
    }
  }
  // Drop feeds no longer listed.
  for (const id of Object.keys(index.feeds)) if (!feeds.some((f) => f.id === id)) delete index.feeds[id], rmSync(join(out, `${id}.json`), { force: true });
  writeFileSync(indexFile, JSON.stringify(index, null, 1));
  rmSync(tmp, { recursive: true, force: true });
  // A few of the catalogue's copies are always broken; many failing means something is wrong here.
  if (failed) console.log(`${failed} of ${feeds.length} feeds failed; their previous data was kept`);
  if (failed > Math.max(1, feeds.length * 0.05)) process.exitCode = 1;
}
