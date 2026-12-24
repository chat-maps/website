// /map?q=…: a request to run as soon as the map opens. The home page's box
// and its examples link here.

export const MAX_ASK = 500;

/** The request in a page address's query string (location.search), or null. */
export function askOf(search) {
  const text = new URLSearchParams(search).get("q")?.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, MAX_ASK) : null;
}
