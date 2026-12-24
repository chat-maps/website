// Share links: the whole map in the URL, after the # (so it never reaches
// the server): #map=1.<data>, where <data> is the saved map (js/map/core/mapdoc.js)
// as JSON, compressed (raw DEFLATE, the browser's CompressionStream) and
// base64url-encoded. "1." names how the link is packed, apart from the
// map's own version inside, so the packing can change without breaking
// old links.

import { toDoc, fromDoc } from "./mapdoc.js";

const PREFIX = "#map=1.";

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
const toB64url = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** The link for a map spec: `base` (e.g. the page's address) + #map=1.… */
export async function shareLink(spec, base) {
  const json = new TextEncoder().encode(JSON.stringify(toDoc(spec)));
  return `${base}${PREFIX}${toB64url(await pipe(json, new CompressionStream("deflate-raw")))}`;
}

/** Whether a URL's hash is a share link. */
export const isShareHash = (hash) => typeof hash === "string" && hash.startsWith("#map=");

/**
 * The map spec in a share link's hash.
 * @throws {Error} with a reason to show: not a map, damaged, or from a newer app
 */
export async function specFromHash(hash) {
  if (!hash.startsWith(PREFIX)) throw new Error(isShareHash(hash) ? "this link was made by a newer version of the app: reload the page" : "not a map link");
  let doc;
  try {
    const bytes = await pipe(fromB64url(hash.slice(PREFIX.length)), new DecompressionStream("deflate-raw"));
    doc = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("the link is damaged or cut off (was all of it copied?)");
  }
  return fromDoc(doc);
}
