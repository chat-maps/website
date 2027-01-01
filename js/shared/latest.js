// SPDX-License-Identifier: AGPL-3.0-only
// The latest (#640): what's changed in OSM since the full build, as layers over it (goblin-rs
// latest; tools/sql-rs/src/latest.rs reads them for SQL, js/goblin/latest.js for the map). Opt-in:
// ?latest, on /sql and /map. Routes, borders and whole rivers are still the full build's.
const LATEST = "https://patches.furfle.com";

/** Where the latest is, if the page's address asks for it; else null. (On a local server,
 *  ?latest=<url> too: a folder of goblin-rs latest's, served by tools/serve.mjs --goblins.) */
export function latestUrl(here = typeof location !== "undefined" ? location : null) {
  const v = here ? new URLSearchParams(here.search).get("latest") : null;
  if (v === null || v === "0") return null;
  return v.includes("/") && ["localhost", "127.0.0.1"].includes(here.hostname) ? new URL(v, here.href).href.replace(/\/+$/, "") : LATEST;
}
/** A build's files, by its name. */
export const buildUrl = (name) => `https://files.furfle.com/site/goblin/${name}`;

/** latest.json: { build, names, to, layers: [{ name, has, old, first }] }. */
export async function readLatest(url, fetch = (...a) => globalThis.fetch(...a)) {
  const res = await fetch(`${url}/latest.json`, { cache: "no-store" });
  if (!res.ok) throw new Error(`the latest edits: latest.json: HTTP ${res.status}`);
  const said = await res.json();
  if (![said.build, said.names, ...said.layers.map((l) => l.name)].every((n) => /^[A-Za-z0-9-]+$/.test(n))) throw new Error("the latest edits: latest.json isn't as it should be");
  return said;
}
/** "1 Jan 2027, 16:22 UTC". */
export const whenOf = (to) => `${new Date(to).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
