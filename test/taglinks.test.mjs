// SPDX-License-Identifier: AGPL-3.0-only
// The links in a tag's value (js/shared/taglinks.js), and in a popup's list of tags.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tagLinks } from "../js/shared/taglinks.js";
import { summarize, summaryHTML } from "../js/map/core/featureinfo.js";

const hrefs = (k, v) => tagLinks(k, v).map((p) => p.href).filter(Boolean);

test("tag links: web addresses, Wikidata, Wikipedia", () => {
  assert.deepEqual(hrefs("image", "https://a.ca/b?c=1;d"), ["https://a.ca/b?c=1;d"]);
  assert.deepEqual(hrefs("contact:website", "www.a.ca/x"), ["https://www.a.ca/x"]);
  assert.deepEqual(hrefs("website", "https://a.ca; https://b.ca"), ["https://a.ca", "https://b.ca"]);
  assert.deepEqual(hrefs("wikidata", "Q42"), ["https://www.wikidata.org/wiki/Q42"]);
  assert.deepEqual(hrefs("brand:wikidata", "Q1;Q2"), ["https://www.wikidata.org/wiki/Q1", "https://www.wikidata.org/wiki/Q2"]);
  assert.deepEqual(hrefs("wikipedia", "en:Mount Logan"), ["https://en.wikipedia.org/wiki/Mount_Logan"]);
  assert.deepEqual(hrefs("wikipedia:fr", "Mont Logan"), ["https://fr.wikipedia.org/wiki/Mont_Logan"]);
});

test("tag links: nothing else is one, and the text is kept", () => {
  for (const [k, v] of [["name", "Q42"], ["wikidata", "no"], ["name", "a.ca"], ["website", "javascript:alert(1)"], ["website", "yes"], ["wikipedia", "Mount Logan"], ["note", "see https://a.ca now"]]) assert.deepEqual(tagLinks(k, v), [{ text: v, href: null }], `${k}=${v}`);
  for (const v of ["Q1 ; Q2", "https://a.ca;x"]) assert.equal(tagLinks("wikidata", v).map((p) => p.text).join(""), v);
});

test("popup: a wikidata row, and links in the list of tags", () => {
  const html = summaryHTML(summarize({ "@type": "node", "@id": 1, name: "A", wikidata: "Q42", image: 'https://a.ca/"<b>' }));
  assert.equal(html.match(/href="https:\/\/www\.wikidata\.org\/wiki\/Q42"/g).length, 2);
  assert.ok(html.includes('href="https://a.ca/&quot;&lt;b&gt;"') && !html.includes("<b>"));
});
