// The home page's gallery of example maps: each is made in a real browser by
// sending its request to /map, then screenshot, uploaded to R2 (see
// tools/media.mjs) and written into index.html between the gallery markers,
// linked to its share link.
//
//   node tools/serve.mjs 8123 &      (the site, served locally)
//   node tools/gallery.mjs [http://localhost:8123] [only these, by number: 1 3]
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

export const EXAMPLES = [
  "grocery stores and bike routes in Victoria, BC",
  "bus routes in Lexington, KY",
  "renters and owners as dots in Toronto",
  "parks and schools in Guelph, ON",
  "ski lifts and runs in Whistler, BC",
  "frequent transit in Kitchener and Waterloo, ON",
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The gallery's HTML, from [{ text, image, link }]. */
export function galleryHtml(items) {
  return `<div class="gallery">\n${items
    .map((g) => `<figure><a href="${esc(g.link)}"><img src="${esc(g.image)}" alt="A map of ${esc(g.text)}" loading="lazy" width="600" height="450" /></a><figcaption><a href="${esc(g.link)}">“${esc(g.text)}”</a></figcaption></figure>`)
    .join("\n")}\n</div>\n`;
}

/** The home page with its gallery (between the markers) replaced. */
export function withGallery(home, html) {
  return home.replace(/(<!-- gallery:[^>]*-->\n)[\s\S]*?(\s*<!-- \/gallery -->)/, (_, a, b) => a + html.replace(/^(?=.)/gm, "    ") + b.replace(/^\n/, ""));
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
  const base = (process.argv[2] || "http://localhost:8123").replace(/\/$/, "");
  const only = process.argv.slice(3).map(Number);
  const { chromium } = createRequire(import.meta.url)("playwright");
  const dir = mkdtempSync(join(tmpdir(), "gallery-"));
  const homeFile = join(root, "index.html");
  const before = readGallery(readFileSync(homeFile, "utf8"));
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1560, height: 900 }, permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true });
  await context.addInitScript(keepMap);
  const items = [];
  for (const [i, text] of EXAMPLES.entries()) {
    const old = before.find((g) => g.text === text);
    if (only.length && !only.includes(i + 1)) {
      if (old) items.push(old);
      continue;
    }
    const page = await context.newPage();
    const png = join(dir, `${i + 1}.png`);
    const link = await make(page, base, text, png);
    await page.close();
    const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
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
  writeFileSync(homeFile, withGallery(readFileSync(homeFile, "utf8"), galleryHtml(items)));
  console.log("wrote index.html");
}
