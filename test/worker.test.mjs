import test from "node:test";
import assert from "node:assert/strict";
import worker, { upload } from "../worker/index.js";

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
