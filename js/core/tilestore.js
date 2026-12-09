// Browser storage for the GOB reader's raw chunks (js/gob/ `store` option),
// so a reload or a repeat query doesn't download the same map data again.
//
// Uses Cache Storage. Keys start with the archive's build guid; the planet
// file is rebuilt nightly, so entries from other builds are useless and
// prune() deletes them.

const CACHE = "chat-map/gob";
const url = (key) => `https://gob.invalid/${key}`;

export function cacheStore(cacheStorage = globalThis.caches) {
  if (!cacheStorage) return null;
  let cache = null;
  const open = () => (cache ??= cacheStorage.open(CACHE));
  return {
    async get(key) {
      const res = await (await open()).match(url(key));
      return res ? new Uint8Array(await res.arrayBuffer()) : undefined;
    },
    async put(key, bytes) {
      await (await open()).put(url(key), new Response(bytes));
    },
    /** Delete everything not from build `guid`. */
    async prune(guid) {
      const c = await open();
      const keep = url(guid) + "/";
      for (const req of await c.keys()) if (!req.url.startsWith(keep)) await c.delete(req);
    },
  };
}
