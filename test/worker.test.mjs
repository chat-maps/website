import test from "node:test";
import assert from "node:assert/strict";
import worker, { upload, sourceId } from "../worker/index.js";

const ok = () => new Response(JSON.stringify({ success: true }), { headers: { "content-type": "application/json" } });
const put = (path, headers = { authorization: "Bearer t" }) => new Request(`https://www.furfle.com/upload/${path}`, { method: "PUT", headers: { "content-type": "image/webp", ...headers }, body: "bytes" });

test("an upload goes to chat-maps/site/<path>, with the caller's token", async () => {
  const sent = [];
  const res = await upload(put("home/a.1234567890.webp"), "home/a.1234567890.webp", async (url, init) => (sent.push({ url, init }), ok()));
  assert.equal(res.status, 200);
  assert.equal(sent[0].url, "https://api.cloudflare.com/client/v4/accounts/8bff8eb260187c73b1cbd37122c44312/r2/buckets/chat-maps/objects/site/home/a.1234567890.webp");
  assert.equal(sent[0].init.method, "PUT");
  assert.equal(sent[0].init.headers.authorization, "Bearer t");
  assert.equal(sent[0].init.headers["content-type"], "image/webp");
});

test("a DELETE removes chat-maps/site/<path>, with the caller's token", async () => {
  const sent = [];
  const del = new Request("https://www.furfle.com/upload/places/old.bin", { method: "DELETE", headers: { authorization: "Bearer t" } });
  const res = await upload(del, "places/old.bin", async (url, init) => (sent.push({ url, init }), ok()));
  assert.equal(res.status, 200);
  assert.equal(sent[0].url, "https://api.cloudflare.com/client/v4/accounts/8bff8eb260187c73b1cbd37122c44312/r2/buckets/chat-maps/objects/site/places/old.bin");
  assert.equal(sent[0].init.method, "DELETE");
  assert.equal(sent[0].init.headers.authorization, "Bearer t");
  assert.equal(sent[0].init.body, undefined);
  const never = async () => assert.fail("forwarded");
  assert.equal((await upload(new Request("https://www.furfle.com/upload/x", { method: "DELETE" }), "places/old.bin", never)).status, 401);
  assert.equal((await upload(new Request("https://www.furfle.com/upload/x", { method: "DELETE", headers: { authorization: "Bearer t" } }), "../x", never)).status, 400);
});

test("it relays nothing else: other paths, methods, or no token", async () => {
  const never = async () => assert.fail("forwarded");
  for (const path of ["../census/x", "home/../../x", "Home/a.webp", "home//a.webp", "", "home/a b.webp", "%2e%2e/x"]) {
    assert.equal((await upload(put(path), path, never)).status, 400, path);
  }
  assert.equal((await upload(put("home/a.webp", {}), "home/a.webp", never)).status, 401);
  assert.equal((await upload(new Request("https://www.furfle.com/upload/home/a.webp"), "home/a.webp", never)).status, 405);
  assert.equal((await upload(new Request("https://www.furfle.com/upload/home/a.webp", { method: "POST", body: "x" }), "home/a.webp", never)).status, 405);
});

test("anything but /upload/ is the static files", async () => {
  const asked = [];
  const env = { ASSETS: { fetch: async (r) => (asked.push(new URL(r.url).pathname), new Response("page")) } };
  assert.equal(await (await worker.fetch(new Request("https://www.furfle.com/blog/x"), env)).text(), "page");
  assert.deepEqual(asked, ["/blog/x"]);
});

// ---------- POST /misses (issue #34) ----------
const gz = async (s) => new Uint8Array(await new Response(new Blob([s]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
const post = (body, ip = "203.0.113.57") => new Request("https://www.furfle.com/misses", { method: "POST", body, headers: { "cf-connecting-ip": ip } });
// A D1 stand-in: the statements each batch ran, with their values. `old`: a
// table from before source_id, until a statement adds it.
function fakeD1({ old = false } = {}) {
  const ran = [];
  const db = {
    ran,
    prepare: (sql) => ({ sql, args: [], bind(...a) { return { sql, args: a }; }, async run() { ran.push({ sql, args: [] }); if (sql.startsWith("ALTER TABLE misses ADD COLUMN source_id")) old = false; } }),
    batch: async (stmts) => {
      if (old && stmts.some((s) => s.sql.includes("source_id") && s.sql.startsWith("INSERT"))) throw new Error("D1_ERROR: table misses has no column named source_id: SQLITE_ERROR");
      ran.push(...stmts);
      return [];
    },
  };
  return db;
}

test("a miss is kept gzipped, as sent, with its kind and when", async () => {
  const db = fakeD1();
  const body = await gz(JSON.stringify({ kind: "not understood", text: "drop west vancouver", offered: [] }));
  const res = await worker.fetch(post(body), { MISSES: db });
  assert.equal(res.status, 204);
  const insert = db.ran.find((s) => s.sql.startsWith("INSERT"));
  assert.equal(insert.args[1], "www.furfle.com");
  assert.equal(insert.args[2], "not understood");
  assert.deepEqual([...insert.args[3]], [...body]);
  // Where from: the network, not the address.
  assert.equal(insert.args[4], "203.0.113.0/24");
  // Old rows go, found by the index on when (so only they are read).
  assert.ok(db.ran.some((s) => s.sql.startsWith("DELETE FROM misses WHERE at <")));
  assert.ok(db.ran.some((s) => s.sql === "CREATE INDEX IF NOT EXISTS misses_at ON misses (at)"));
});

test("a miss that isn't gzipped JSON, is too big, or isn't a POST is turned away", async () => {
  const db = fakeD1();
  assert.equal((await worker.fetch(post("drop west vancouver"), { MISSES: db })).status, 400);
  assert.equal((await worker.fetch(post(await gz(JSON.stringify({ text: "no kind" }))), { MISSES: db })).status, 400);
  // Gzips well past the limit when unzipped: refused, though small sent.
  assert.equal((await worker.fetch(post(await gz(JSON.stringify({ kind: "x", text: "a".repeat(100000) }))), { MISSES: db })).status, 413);
  assert.equal((await worker.fetch(post(new Uint8Array(5000)), { MISSES: db })).status, 413);
  assert.equal((await worker.fetch(new Request("https://www.furfle.com/misses"), { MISSES: db })).status, 405);
  // Over the rate limit.
  const limited = { MISSES: db, MISS_LIMIT: { limit: async () => ({ success: false }) } };
  assert.equal((await worker.fetch(post(await gz(JSON.stringify({ kind: "x", text: "y" }))), limited)).status, 429);
  assert.equal(db.ran.length, 0);
});

test("a miss's source is its network, not its address", () => {
  assert.equal(sourceId("203.0.113.57"), "203.0.113.0/24");
  assert.equal(sourceId("2607:f8b0:400b:80f::200e"), "2607:f8b0:400b::/48");
  assert.equal(sourceId("2001:db8::1"), "2001:db8:0::/48");
  assert.equal(sourceId(null), null);
  assert.equal(sourceId("junk"), null);
});

test("a table from before source_id gets it, and the miss is still kept", async () => {
  const db = fakeD1({ old: true });
  const res = await worker.fetch(post(await gz(JSON.stringify({ kind: "not understood", text: "drop dots" })), "2001:db8:1:2::5"), { MISSES: db });
  assert.equal(res.status, 204);
  assert.ok(db.ran.some((s) => s.sql === "ALTER TABLE misses ADD COLUMN source_id TEXT"));
  assert.equal(db.ran.find((s) => s.sql.startsWith("INSERT")).args[4], "2001:db8:1::/48");
});

// ---------- GET /map: the visitor's rough place (issue #338) ----------
const PAGE = '<!doctype html>\n<html>\n<head>\n  <meta charset="utf-8" />\n</head>\n<body></body>\n</html>\n';
const assets = (seen = []) => ({ fetch: async (r) => { seen.push(r); return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", etag: '"abc"', "cache-control": "public, max-age=0, must-revalidate" } }); } });
const visit = (cf, init = {}) => { const r = new Request("https://www.furfle.com/map", init); Object.defineProperty(r, "cf", { value: cf }); return r; };

test("the map's page has Cloudflare's guess of where the visitor is, to 0.01°, and isn't kept", async () => {
  const seen = [];
  const res = await worker.fetch(visit({ longitude: "2.35222", latitude: "48.85661", city: "Paris" }, { headers: { "if-none-match": '"abc"' } }), { ASSETS: assets(seen) });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<head>\n  <meta name="near" content="2\.35,48\.86" \/>/);
  assert.doesNotMatch(html, /Paris/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("etag"), null);
  // (The whole page asked for, not a 304 for what the browser has.)
  assert.equal(seen[0].headers.get("if-none-match"), null);
});

test("without a guess, the map's page is as it is", async () => {
  for (const cf of [undefined, {}, { longitude: "0", latitude: "0" }, { longitude: "x", latitude: "43" }, { longitude: "200", latitude: "43" }]) {
    const html = await (await worker.fetch(visit(cf), { ASSETS: assets() })).text();
    assert.doesNotMatch(html, /name="near"/, JSON.stringify(cf));
  }
});

test("a redirect or a miss for /map is passed on", async () => {
  const env = { ASSETS: { fetch: async () => new Response(null, { status: 307, headers: { location: "/map" } }) } };
  const res = await worker.fetch(visit({ longitude: "2.35", latitude: "48.86" }), env);
  assert.equal(res.status, 307);
});
