import test from "node:test";
import assert from "node:assert/strict";
import worker, { upload } from "../worker/index.js";

const ok = () => new Response(JSON.stringify({ success: true }), { headers: { "content-type": "application/json" } });
const put = (path, headers = { authorization: "Bearer t" }) => new Request(`https://maps.cldellow.com/upload/${path}`, { method: "PUT", headers: { "content-type": "image/webp", ...headers }, body: "bytes" });

test("an upload goes to chat-maps/site/<path>, with the caller's token", async () => {
  const sent = [];
  const res = await upload(put("home/a.1234567890.webp"), "home/a.1234567890.webp", async (url, init) => (sent.push({ url, init }), ok()));
  assert.equal(res.status, 200);
  assert.equal(sent[0].url, "https://api.cloudflare.com/client/v4/accounts/ce5627cfc65c8b54d40bb91c0ba7298b/r2/buckets/chat-maps/objects/site/home/a.1234567890.webp");
  assert.equal(sent[0].init.method, "PUT");
  assert.equal(sent[0].init.headers.authorization, "Bearer t");
  assert.equal(sent[0].init.headers["content-type"], "image/webp");
});

test("a DELETE removes chat-maps/site/<path>, with the caller's token", async () => {
  const sent = [];
  const del = new Request("https://maps.cldellow.com/upload/places/old.bin", { method: "DELETE", headers: { authorization: "Bearer t" } });
  const res = await upload(del, "places/old.bin", async (url, init) => (sent.push({ url, init }), ok()));
  assert.equal(res.status, 200);
  assert.equal(sent[0].url, "https://api.cloudflare.com/client/v4/accounts/ce5627cfc65c8b54d40bb91c0ba7298b/r2/buckets/chat-maps/objects/site/places/old.bin");
  assert.equal(sent[0].init.method, "DELETE");
  assert.equal(sent[0].init.headers.authorization, "Bearer t");
  assert.equal(sent[0].init.body, undefined);
  const never = async () => assert.fail("forwarded");
  assert.equal((await upload(new Request("https://maps.cldellow.com/upload/x", { method: "DELETE" }), "places/old.bin", never)).status, 401);
  assert.equal((await upload(new Request("https://maps.cldellow.com/upload/x", { method: "DELETE", headers: { authorization: "Bearer t" } }), "../x", never)).status, 400);
});

test("it relays nothing else: other paths, methods, or no token", async () => {
  const never = async () => assert.fail("forwarded");
  for (const path of ["../census/x", "home/../../x", "Home/a.webp", "home//a.webp", "", "home/a b.webp", "%2e%2e/x"]) {
    assert.equal((await upload(put(path), path, never)).status, 400, path);
  }
  assert.equal((await upload(put("home/a.webp", {}), "home/a.webp", never)).status, 401);
  assert.equal((await upload(new Request("https://maps.cldellow.com/upload/home/a.webp"), "home/a.webp", never)).status, 405);
  assert.equal((await upload(new Request("https://maps.cldellow.com/upload/home/a.webp", { method: "POST", body: "x" }), "home/a.webp", never)).status, 405);
});

test("anything but /upload/ is the static files", async () => {
  const asked = [];
  const env = { ASSETS: { fetch: async (r) => (asked.push(new URL(r.url).pathname), new Response("page")) } };
  assert.equal(await (await worker.fetch(new Request("https://maps.cldellow.com/blog/x"), env)).text(), "page");
  assert.deepEqual(asked, ["/blog/x"]);
});
