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
  "frequent transit in Kitchener, ON",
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

async function make(page, base, text, out) {
  await page.goto(`${base}/map?q=${encodeURIComponent(text)}`);
  // Done: the reply is in, and nothing is loading (for a while: a place's
  // outline comes first, then each layer).
  const done = () => page.waitForFunction(() => !document.querySelector("#send").disabled && document.querySelectorAll("#log > *").length >= 2 && document.querySelector("#progress").hidden, null, { timeout: 300000 });
  await done();
  await page.waitForTimeout(2000);
  await done();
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
  const context = await browser.newContext({ viewport: { width: 1560, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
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
    // 600×450 (4:3), centred: twice the card's size on screen.
    execFileSync("python3", ["-I", "-c", `
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGB")
w, h = im.size; cw = min(w, h * 4 // 3); ch = cw * 3 // 4
im = im.crop(((w - cw) // 2, (h - ch) // 2, (w + cw) // 2, (h + ch) // 2)).resize((600, 450), Image.LANCZOS)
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
