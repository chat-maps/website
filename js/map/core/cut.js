// A region's cut (tools/goblin/region.mjs), served on a local server (tools/serve.mjs
// --goblins): ?cut=/goblins/<name>. Its map data and name index (js/map/core/data.js), place
// index (js/map/core/places.js) and boundaries (js/map/core/boundaries.js) are read from it, not
// files.furfle.com's. Null for none. (As a whole URL: the goblin worker's own is another.)
const here = typeof location !== "undefined" ? location : null;
const local = !!here && ["localhost", "127.0.0.1"].includes(here.hostname);
const asked = here ? new URLSearchParams(here.search).get("cut") : null;
export const CUT = local && asked ? new URL(asked, here.href).href.replace(/\/+$/, "") : null;
