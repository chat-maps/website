// The SQL page's help as a page of its own (sql/help.html, /sql/help): every page of the
// modal's, one after another (help.js renderHelpPage).
import { EXAMPLES } from "./examples.js";
import { renderHelpPage } from "./help.js";

renderHelpPage(document.querySelector(".help"), { examples: EXAMPLES });
// (A link to a section, /sql/help#pois: there, now that it's made.)
if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
