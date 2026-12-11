// The site is static files (wrangler.jsonc); this Worker adds two things,
// an upload proxy for the site's pictures (tools/media.mjs):
//
//   PUT    /upload/<path>   →  R2 bucket chat-maps, key site/<path>
//   DELETE /upload/<path>   →  removes that key
//
// and a record of the messages the app didn't understand (issue #34):
//
//   POST   /misses          →  a row in the D1 database MISSES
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
    if (url.pathname === "/misses") return miss(request, env);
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

// ---------- misses (issue #34) ----------
// The app sends a gzipped JSON object ({ kind, text, ... }: js/main.js
// reportMiss); it's kept as sent, gzipped, so rows stay small. tools/misses.mjs
// reads them back, by rowid (which only grows: expiry drops the oldest) or by
// time. Each write drops rows older than KEEP_DAYS, found by the index on
// `at`, so it reads only those (D1 bills for rows read).
export const MISS_MAX = 4096; // bytes, gzipped
export const MISS_MAX_JSON = 32768; // bytes, unzipped
export const KEEP_DAYS = 14;

export async function miss(request, env, now = Date.now()) {
  if (request.method !== "POST") return new Response("POST only", { status: 405, headers: { allow: "POST" } });
  // At most a few a minute from one address (wrangler.jsonc ratelimits); the address isn't kept.
  if (env.MISS_LIMIT && !(await env.MISS_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") || "" })).success) return new Response("too many", { status: 429 });
  const body = new Uint8Array(await request.arrayBuffer());
  if (!body.length || body.length > MISS_MAX) return new Response("too big", { status: 413 });
  let kind;
  try {
    const text = await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    if (text.length > MISS_MAX_JSON) return new Response("too big", { status: 413 });
    const m = JSON.parse(text);
    if (typeof m?.kind !== "string" || typeof m.text !== "string") throw new Error("kind and text");
    kind = m.kind.slice(0, 40);
  } catch {
    return new Response("not a gzipped miss", { status: 400 });
  }
  if (!env.MISSES) return new Response("no database (the MISSES binding)", { status: 503 });
  const at = Math.floor(now / 1000), host = new URL(request.url).host;
  await env.MISSES.batch([
    env.MISSES.prepare("CREATE TABLE IF NOT EXISTS misses (at INTEGER NOT NULL, host TEXT NOT NULL, kind TEXT NOT NULL, data BLOB NOT NULL)"),
    env.MISSES.prepare("CREATE INDEX IF NOT EXISTS misses_at ON misses (at)"),
    env.MISSES.prepare("INSERT INTO misses (at, host, kind, data) VALUES (?, ?, ?, ?)").bind(at, host, kind, body),
    env.MISSES.prepare("DELETE FROM misses WHERE at < ?").bind(at - KEEP_DAYS * 86400),
  ]);
  return new Response(null, { status: 204 });
}
