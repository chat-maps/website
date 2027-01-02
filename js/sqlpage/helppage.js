// The SQL page's help as a page of its own (sql/help.html, /sql/help): every page of the
// modal's, one after another (help.js renderHelpPage). The built site's has them already
// (tools/sqlhelp.mjs).
import { EXAMPLES } from "./examples.js";
import { markHelpPage, renderHelpPage } from "./help.js";

const root = document.querySelector(".help"), made = root.querySelector(".help-body");
if (!made) renderHelpPage(root, { examples: EXAMPLES });
markHelpPage(root);
// (A link to a section, /sql/help#pois: there, now that it's made.)
if (!made && location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
