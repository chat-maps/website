// SPDX-License-Identifier: AGPL-3.0-only
// The links in a tag's value, for the popups: web addresses, Wikidata items, Wikipedia
// articles.

const WEB = /^https?:\/\/\S+$/i;
// Keys whose value is a web address, even written without its https://.
const SITE = /(^|:)(website|url)$/;
const BARE = /^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d+)?(?:[/?#]\S*)?$/u;

const article = (lang, title) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.trim().replace(/ /g, "_")).replace(/%23/, "#")}`;

function hrefOf(key, v) {
  if (WEB.test(v)) return v;
  if (/(^|:)wikidata$/.test(key)) return /^Q\d+$/.test(v) ? `https://www.wikidata.org/wiki/${v}` : null;
  // (wikipedia=en:Title, brand:wikipedia=en:Title; or wikipedia:en=Title.)
  const lang = /(?:^|:)wikipedia:([a-z-]+)$/.exec(key)?.[1];
  if (lang || /(^|:)wikipedia$/.test(key)) {
    const m = /^([a-z][a-z-]+):(.+)$/.exec(v);
    return m ? article(m[1], m[2]) : lang ? article(lang, v) : null;
  }
  return SITE.test(key) && BARE.test(v) ? `https://${v}` : null;
}

/**
 * A tag's value in parts, each with its link or none: several values (";" between them)
 * each have their own. The parts' texts, joined, are the value.
 * @param {string} key @param {*} value
 * @returns {{ text: string, href: string|null }[]}
 */
export function tagLinks(key, value) {
  const v = String(value), whole = hrefOf(key, v);
  // (A web address can have a ";" of its own: split only where another begins.)
  if (whole && !/;\s*https?:/i.test(v)) return [{ text: v, href: whole }];
  const parts = v.split(/(\s*;\s*)/).map((text) => ({ text, href: hrefOf(key, text) }));
  return parts.some((p) => p.href) ? parts : [{ text: v, href: null }];
}
