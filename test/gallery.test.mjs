import test from "node:test";
import assert from "node:assert/strict";
import { galleryHtml, withGallery, readGallery, extentOf } from "../tools/gallery.mjs";

test("the gallery goes between the home page's markers, and reads back", () => {
  const home = "<main>\n    <!-- gallery: written by tools/gallery.mjs -->\n    <p>old</p>\n    <!-- /gallery -->\n</main>";
  const items = [
    { text: "parks & schools in Guelph, ON", image: "https://files.furfle.com/site/home/a.1234567890.webp", link: "/map#map=1.abc_-" },
    { text: "bus routes in Lexington, KY", image: "https://files.furfle.com/site/home/b.0987654321.webp", link: "/map#map=1.xyz" },
  ];
  const out = withGallery(home, galleryHtml(items));
  assert.ok(!out.includes("<p>old</p>"));
  assert.match(out, /<figcaption><a href="\/map#map=1\.abc_-">“parks &amp; schools in Guelph, ON”<\/a><\/figcaption>/);
  assert.deepEqual(readGallery(out), items);
  assert.equal(withGallery(out, galleryHtml(items)), out);
});

test("the SQL gallery has markers of its own, and leaves chat's alone", () => {
  const home = "<!-- gallery: a -->\n<p>chat</p>\n<!-- /gallery -->\n<!-- sql gallery: b -->\n<p>old</p>\n<!-- /sql gallery -->";
  const out = withGallery(home, galleryHtml([{ text: "cafés in Paris", image: "https://x/a.webp", link: "/sql#sql=select" }]), "sql gallery");
  assert.ok(out.includes("<p>chat</p>") && !out.includes("<p>old</p>"));
  assert.match(out, /<figcaption><a href="\/sql#sql=select">Cafés in Paris<\/a>/);
});

test("extentOf: the box around every feature's coordinates", () => {
  const fc = { features: [
    { geometry: { type: "Point", coordinates: [-84.5, 38.0] } },
    { geometry: { type: "MultiLineString", coordinates: [[[-84.6, 38.1], [-84.4, 37.9]]] } },
    { geometry: null },
  ] };
  assert.deepEqual(extentOf(fc), [-84.6, 37.9, -84.4, 38.1]);
  assert.equal(extentOf({ features: [] }), null);
  const runs = { features: [
    { properties: { "@type": "way", "@id": 1 }, geometry: { type: "LineString", coordinates: [[-122.95, 50.1], [-122.9, 50.05]] } },
    { properties: { "@type": "way", "@id": 2 }, geometry: { type: "LineString", coordinates: [[-123.03, 50.13], [-123.02, 50.12]] } },
  ] };
  assert.deepEqual(extentOf(runs, ["way/2"]), [-122.95, 50.05, -122.9, 50.1]);
});
