// The home page's two galleries of examples: maps made with chat (each request
// sent to /map in a real browser) and with SQL (each query run on /sql). Each
// is screenshot, uploaded to R2 (see tools/media.mjs) and written into
// index.html between its gallery's markers, linked to the map or the query.
//
//   node tools/gallery.mjs [https://www.furfle.com] [only these, by number: 1 3]
//     (chat's first, then SQL's; or a local site, node tools/serve.mjs 8123)
//   DRY=1 node tools/gallery.mjs …   (make the pictures, upload and write nothing)
//
// The maps read live data, so a re-run can differ; run it when the examples
// change, or now and then. Needs Playwright (and python3 with Pillow, for WebP).

import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { EXAMPLES as PAGE } from "../js/sqlpage/examples.js";
import { linkHashOf } from "../js/sqlpage/params.js";

export const EXAMPLES = [
  "median income in Montreal",
  "bus routes in Lexington, KY",
  "ski lifts and runs in Whistler, BC",
];

const TUBE = `select name, shape, tags ->> 'colour' as color
from pois
where tags ->> 'route' = 'subway'
  and within(geom, 'London, England')`;

const PARIS = `with n as (
  select n.osm, n.name, count(p.osm) as cafes, n.shape
  from pois n
  left join pois p on p.tags ->> 'amenity' = 'cafe' and within(p.geom, n.shape)
  where n.tags ->> 'boundary' = 'administrative' and has_tag(n.tags, 'admin_level=9')
    and within(n.geom, 'Paris, France') and json_extract(n.shape, '$.type') in ('Polygon', 'MultiPolygon')
  group by n.osm
)
select name, cafes, shape, cafes as label, 0.6 as opacity,
  case when cafes < 100 then '#fde68a' when cafes < 150 then '#f59e0b' else '#92400e' end as color
from n order by cafes desc`;

// The SQL page's own example of a grid, in another city.
const GRID = PAGE.find((e) => e.label.startsWith("Kitchener in a grid: which spots")).sql.replace("'Kitchener'", "'Vancouver, British Columbia'");

export const SQL_EXAMPLES = [
  { text: "the London Underground, in its own colours", sql: TUBE },
  { text: "cafés in each Paris arrondissement", sql: PARIS },
  { text: "which spots in Vancouver have a supermarket, pharmacy and school within 800 m", sql: GRID, budget: 20 },
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A gallery's HTML, from [{ text, image, link }]: chat's in quotes, as what was said. */
export function galleryHtml(items) {
  return `<div class="gallery">\n${items
    .map((g) => `<figure><a href="${esc(g.link)}"><img src="${esc(g.image)}" alt="A map of ${esc(g.text)}" loading="lazy" width="600" height="450" /></a><figcaption><a href="${esc(g.link)}">${g.link.startsWith("/sql") ? esc(g.text[0].toUpperCase() + g.text.slice(1)) : `“${esc(g.text)}”`}</a></figcaption></figure>`)
    .join("\n")}\n</div>\n`;
}

/** The home page with a gallery (between its markers: "gallery", or "sql gallery") replaced. */
export function withGallery(home, html, name = "gallery") {
  return home.replace(new RegExp(`(<!-- ${name}:[^>]*-->\\n)[\\s\\S]*?(\\s*<!-- /${name} -->)`), (_, a, b) => a + html.replace(/^(?=.)/gm, "    ") + b.replace(/^\n/, ""));
}

// The cards already on the page, to keep those not re-made.
export function readGallery(home) {
  return [...home.matchAll(/<figure><a href="([^"]+)"><img src="([^"]+)" alt="A map of ([^"]+)"/g)].map((m) => ({ link: m[1].replace(/&amp;/g, "&"), image: m[2], text: m[3].replace(/&amp;/g, "&") }));
}

// Things a picture isn't fitted to, by example: OSM refs ("way/1"). Whistler:
// two unpatrolled backcountry runs by Mount Sproatt, outside the resort's
// ski area, which would leave a third of the card empty.
export const LEAVE_OUT = {
  "ski lifts and runs in Whistler, BC": ["way/258225077", "way/258225078"],
};

// The box around a GeoJSON export's features, but those left out:
// [west, south, east, north], or null.
export function extentOf(fc, leaveOut = []) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c) => {
    if (typeof c?.[0] === "number") {
      b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]);
      b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]);
    } else for (const x of c || []) walk(x);
  };
  for (const f of fc?.features || []) if (!leaveOut.includes(`${f.properties?.["@type"]}/${f.properties?.["@id"]}`)) walk(f.geometry?.coordinates);
  return b[0] <= b[2] ? b : null;
}

// Keeps the page's map, for fitting the picture to the layers (the app
// fits it to the place, which may be much bigger: a county, a municipality).
const keepMap = () => {
  let lib;
  Object.defineProperty(window, "maplibregl", {
    configurable: true,
    get: () => lib,
    set(v) {
      const Map = v.Map;
      v.Map = class extends Map { constructor(...a) { super(...a); window.__galleryMap = this; } };
      lib = v;
    },
  });
};

// Runs a query on the SQL page and saves its map; the link that opens it.
async function makeSql(page, base, { text, sql, budget }, out) {
  const link = "/sql" + linkHashOf([["sql", sql], ...(budget ? [["budget", String(budget)]] : [])]);
  await page.setViewportSize({ width: 2070, height: 900 }); // its map, beside the query, about 4:3
  await page.goto(base + link);
  await page.waitForFunction(() => /^\d+ rows?\b|^Error|^Over budget/.test(document.getElementById("status").textContent), null, { timeout: 180000 });
  const status = await page.textContent("#status");
  if (!/^[1-9]\d* rows?\b/.test(status)) throw new Error(`${text}: ${status}`);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(4000); // tiles and labels settle
  await page.locator("#map").screenshot({ path: out });
  return link;
}

async function make(page, base, text, out) {
  await page.goto(`${base}/map?q=${encodeURIComponent(text)}`);
  // Done: the reply is in, and nothing is loading (for a while: a place's
  // outline comes first, then each layer).
  const done = () => page.waitForFunction(() => !document.querySelector("#send").disabled && document.querySelectorAll("#log > *").length >= 2 && document.querySelector("#progress").hidden, null, { timeout: 300000 });
  await done();
  await page.waitForTimeout(2000);
  await done();
  // Fit to the layers: their extent, from the map's GeoJSON export.
  await page.click("#menubtn");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#geojson")]);
  const box = extentOf(JSON.parse(readFileSync(await download.path(), "utf8")), LEAVE_OUT[text]);
  await page.keyboard.press("Escape");
  if (box) await page.evaluate((b) => window.__galleryMap.fitBounds(b, { padding: 30, duration: 0 }), box);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(4000); // tiles and labels settle
  await page.locator("#stage").screenshot({ path: out });
  await page.click("#menubtn");
  await page.click("#sharelink");
  await page.waitForTimeout(500);
  const link = await page.evaluate(() => navigator.clipboard.readText());
  if (!link.includes("#map=")) throw new Error(`${text}: no share link (${link.slice(0, 80)})`);
  return "/map" + link.slice(link.indexOf("#"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(fileURLToPath(new URL("..", import.meta.url)));
  const base = (process.argv[2] || "https://www.furfle.com").replace(/\/$/, "");
  const only = process.argv.slice(3).map(Number);
  const { chromium } = createRequire(import.meta.url)("playwright");
  const dir = mkdtempSync(join(tmpdir(), "gallery-"));
  const homeFile = join(root, "index.html");
  const before = readGallery(readFileSync(homeFile, "utf8"));
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1885, height: 900 }, permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true });
  await context.addInitScript(keepMap);
  const items = [];
  for (const [i, ex] of [...EXAMPLES, ...SQL_EXAMPLES].entries()) {
    const text = ex.text || ex;
    const old = before.find((g) => g.text === text);
    if (only.length && !only.includes(i + 1)) {
      if (old) items.push(old);
      continue;
    }
    const page = await context.newPage();
    const png = join(dir, `${i + 1}.png`);
    const link = await (ex.sql ? makeSql(page, base, ex, png) : make(page, base, text, png));
    await page.close();
    const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    const webp = join(dir, `${slug}.webp`);
    // 800×600 (4:3), centred: about twice the card's size on screen (~330px).
    execFileSync("python3", ["-I", "-c", `
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGB")
w, h = im.size; cw = min(w, h * 4 // 3); ch = cw * 3 // 4
im = im.crop(((w - cw) // 2, (h - ch) // 2, (w + cw) // 2, (h + ch) // 2)).resize((800, 600), Image.LANCZOS)
im.save(sys.argv[2], quality=85, method=6)`, png, webp]);
    if (process.env.DRY) {
      console.log(`${i + 1}. ${text}\n   ${webp}`);
      continue;
    }
    const image = execFileSync("node", [join(root, "tools/media.mjs"), "home", webp], { encoding: "utf8" }).trim().split(/\s+/)[0];
    console.log(`${i + 1}. ${text}\n   ${image}`);
    items.push({ text, image, link });
  }
  await browser.close();
  if (process.env.DRY) process.exit(0);
  const isSql = (g) => g.link.startsWith("/sql");
  const home = withGallery(readFileSync(homeFile, "utf8"), galleryHtml(items.filter((g) => !isSql(g))));
  writeFileSync(homeFile, withGallery(home, galleryHtml(items.filter(isSql)), "sql gallery"));
  console.log("wrote index.html");
}
