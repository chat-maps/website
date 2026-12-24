// SPDX-License-Identifier: AGPL-3.0-only
// fetch, with each byte range read at its own address (?r=…, which the bucket
// ignores). The browser reads requests for one address one after another, as its
// cache may answer the next from the last, even when they ask for different
// ranges: the boundary file's five neighbours came 0.35 s apart. (js/goblin does
// the same for its packs.)
export function rangeFetch(url, init) {
  const range = init?.headers?.Range ?? init?.headers?.range;
  const m = typeof url === "string" && range && /^bytes=(\d+)-(\d*)$/.exec(range);
  return globalThis.fetch(m ? `${url}${url.includes("?") ? "&" : "?"}r=${m[1]}-${m[2]}` : url, init);
}

/** opts, reading with rangeFetch when they'd read with the browser's own fetch. */
export const withRangeFetch = (opts = {}) => (!opts.fetch || opts.fetch === globalThis.fetch ? { ...opts, fetch: rangeFetch } : opts);
