// SPDX-License-Identifier: AGPL-3.0-only
// What the site asks files.furfle.com for says which page asks, and which version of the site
// it is, in its Referer: https://www.furfle.com/map?site=20261226-69180b7 (the commit's day and
// hash, tools/build.mjs). Never the page's own ?query. (Not a User-Agent: Chrome won't set one,
// and elsewhere it'd need a preflight, which the bucket's CORS rules refuse.) Imported first, by
// the pages (js/pages/provenance.js) and the workers that read it.
const FILES = "https://files.furfle.com/";

/** fetchFn, but what it reads of files.furfle.com's says it's from `from`, a path here. */
export const saying = (fetchFn, from) => (url, init) =>
  fetchFn(url, String(url?.url ?? url).startsWith(FILES) ? { ...init, referrer: from, referrerPolicy: "no-referrer-when-downgrade" } : init);

// A worker's: its page's, which is its name (new Worker(url, { name: FROM })).
if (typeof WorkerGlobalScope !== "undefined" && globalThis.name.startsWith("/")) globalThis.fetch = saying(globalThis.fetch.bind(globalThis), globalThis.name);
