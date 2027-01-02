// SPDX-License-Identifier: AGPL-3.0-only
// The SQL help's own page (sql/help.html), with its text in the HTML: made by the page's own
// code (js/sqlpage/help.js) when the site's built (build.mjs), so it can be read with no
// JavaScript, as search engines and LLMs do.
import { parseHTML } from "linkedom";
import { EXAMPLES } from "../js/sqlpage/examples.js";
import { renderHelpPage } from "../js/sqlpage/help.js";

/** sql/help.html, filled in. */
export function filled(html) {
  const { document } = parseHTML(html), root = document.querySelector(".help"), had = globalThis.document;
  globalThis.document = document;
  try { renderHelpPage(root, { examples: EXAMPLES }); } finally { globalThis.document = had; }
  root.querySelector("noscript").remove();
  return document.toString();
}
