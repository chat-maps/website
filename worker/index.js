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
// network address can meet.)
//
// And the map's page, GET /map (wrangler.jsonc's run_worker_first: the only
// static file it sees), with Cloudflare's guess of where the visitor is, from
// their address (request.cf), in it, so a new map opens there (issue #338):
//
//   <meta name="near" content="<lon>,<lat>">   (to 0.01°; none without a guess)
//
// Sent to them alone, kept nowhere. Anything else is the static files.

export const ACCOUNT = "8bff8eb260187c73b1cbd37122c44312";
export const BUCKET = "chat-maps";
export const FOLDER = "site/";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/upload/")) return upload(request, url.pathname.slice("/upload/".length));
    if (url.pathname === "/misses") return miss(request, env);
    if (url.pathname === "/map") return mapPage(request, env);
    return env.ASSETS.fetch(request);
  },
};

/** The map's page, with the visitor's rough place in it (above). */
export async function mapPage(request, env) {
  // (The whole page, not a 304: what's in it is the visitor's.)
  const headers = new Headers(request.headers);
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  const res = await env.ASSETS.fetch(new Request(request.url, { method: request.method, headers }));
  if (res.status !== 200 || !(res.headers.get("content-type") || "").startsWith("text/html")) return res;
  const out = new Headers(res.headers);
  for (const h of ["etag", "last-modified", "content-length"]) out.delete(h);
  out.set("cache-control", "no-store");
  const at = nearOf(request.cf);
  const html = await res.text();
  const body = at ? html.replace("<head>", `<head>\n  <meta name="near" content="${at[0]},${at[1]}" />`) : html;
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: out });
}

/** Cloudflare's guess (request.cf's longitude and latitude, strings), to 0.01°, or null. */
export function nearOf(cf) {
  const lon = Number(cf?.longitude), lat = Number(cf?.latitude);
  if (cf?.longitude == null || cf?.latitude == null || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 85) return null;
  if (lon === 0 && lat === 0) return null; // (no guess)
  const r = (v) => Math.round(v * 100) / 100;
  return [r(lon), r(lat)];
}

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
  // At most a few a minute from one address (wrangler.jsonc ratelimits); only part of the address is kept (sourceId).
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
  const source = sourceId(request.headers.get("cf-connecting-ip"));
  const db = env.MISSES;
  const write = () => db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS misses (at INTEGER NOT NULL, host TEXT NOT NULL, kind TEXT NOT NULL, data BLOB NOT NULL, source_id TEXT)"),
    db.prepare("CREATE INDEX IF NOT EXISTS misses_at ON misses (at)"),
    db.prepare("INSERT INTO misses (at, host, kind, data, source_id) VALUES (?, ?, ?, ?, ?)").bind(at, host, kind, body, source),
    db.prepare("DELETE FROM misses WHERE at < ?").bind(at - KEEP_DAYS * 86400),
  ]);
  try {
    await write();
  } catch (err) {
    // A table from before source_id: add it, once, and write again.
    if (!/source_id/.test(err.message)) throw err;
    await db.prepare("ALTER TABLE misses ADD COLUMN source_id TEXT").run();
    await write();
  }
  return new Response(null, { status: 204 });
}

/**
 * Where a miss came from, roughly: today the sender's network, not its
 * address (IPv4 to /24, IPv6 to /48), so misses from one place group
 * together. Named for what it's for, not what it is, so it can become
 * something else (a keyed hash) without renaming the column.
 */
export function sourceId(ip) {
  if (!ip) return null;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (!ip.includes(":")) return null;
  // The first three groups of eight, "::" filled in.
  const [head, tail = ""] = ip.split("::");
  const a = head ? head.split(":") : [], b = ip.includes("::") && tail ? tail.split(":") : [];
  const groups = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return `${groups.slice(0, 3).map((g) => (parseInt(g, 16) || 0).toString(16)).join(":")}::/48`;
}
