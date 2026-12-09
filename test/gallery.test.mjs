import test from "node:test";
import assert from "node:assert/strict";
import { galleryHtml, withGallery, readGallery } from "../tools/gallery.mjs";

test("the gallery goes between the home page's markers, and reads back", () => {
  const home = "<main>\n    <!-- gallery: written by tools/gallery.mjs -->\n    <p>old</p>\n    <!-- /gallery -->\n</main>";
  const items = [
    { text: "parks & schools in Guelph, ON", image: "https://chat-maps-r2.cldellow.com/site/home/a.1234567890.webp", link: "/map#map=1.abc_-" },
    { text: "bus routes in Lexington, KY", image: "https://chat-maps-r2.cldellow.com/site/home/b.0987654321.webp", link: "/map#map=1.xyz" },
  ];
  const out = withGallery(home, galleryHtml(items));
  assert.ok(!out.includes("<p>old</p>"));
  assert.match(out, /<figcaption><a href="\/map#map=1\.abc_-">“parks &amp; schools in Guelph, ON”<\/a><\/figcaption>/);
  assert.deepEqual(readGallery(out), items);
  assert.equal(withGallery(out, galleryHtml(items)), out);
});
