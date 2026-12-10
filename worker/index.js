// The site is static files (wrangler.jsonc); this Worker adds one thing, an
// upload proxy for the site's pictures (tools/media.mjs):
//
//   PUT    /upload/<path>   →  R2 bucket chat-maps, key site/<path>
//   DELETE /upload/<path>   →  removes that key
//
// It forwards the request, with the caller's own Cloudflare API token, to
// Cloudflare's R2 upload API: the token decides what's allowed, and the
// account, bucket and folder are fixed here, so it relays nothing else.
// (Going from inside Cloudflare avoids the throttling uploads from a shared
// network address can meet.) Anything else is the static files.

export const ACCOUNT = "ce5627cfc65c8b54d40bb91c0ba7298b";
export const BUCKET = "chat-maps";
export const FOLDER = "site/";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/upload/")) return upload(request, url.pathname.slice("/upload/".length));
    return env.ASSETS.fetch(request);
  },
};

const json = (status, message) => new Response(JSON.stringify({ success: false, errors: [{ message }] }), { status, headers: { "content-type": "application/json" } });

/** Forwards a PUT or DELETE of `path` (under site/) to Cloudflare's R2 API. */
export async function upload(request, path, fetchFn = fetch) {
  const method = request.method;
  if (method !== "PUT" && method !== "DELETE") return new Response(JSON.stringify({ success: false, errors: [{ message: "PUT or DELETE only" }] }), { status: 405, headers: { allow: "PUT, DELETE", "content-type": "application/json" } });
  const auth = request.headers.get("authorization");
  if (!auth) return json(401, "send a Cloudflare API token (Authorization: Bearer …)");
  // Lower-case names in folders: no "..", no empty parts, nothing to escape.
  if (!/^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_.-]*)*$/.test(path) || path.includes("..")) return json(400, `not an upload path: ${path}`);
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects/${FOLDER}${path}`;
  const res = method === "DELETE"
    ? await fetchFn(url, { method, headers: { authorization: auth } })
    : await fetchFn(url, {
      method,
      headers: { authorization: auth, "content-type": request.headers.get("content-type") || "application/octet-stream" },
      body: request.body,
    });
  return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") || "application/json" } });
}
