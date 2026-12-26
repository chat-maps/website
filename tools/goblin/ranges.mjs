// A file over HTTP, to stdout in order, from several range requests at once: OSM's planet PBF
// for goblin-rs edits base (#1188), which reads it as a stream. One connection to the planet's
// mirror fell from 27 MB/s to 3 part way; six gave ~150 MB/s.
//   node tools/goblin/ranges.mjs URL [AT_ONCE] | goblin-rs edits base OUT INDEX
// Each piece is CHUNK bytes, tried up to 8 times; at most 2 * AT_ONCE (default 6) held in memory.
const [url, atOnceArg] = process.argv.slice(2);
if (!url) { console.error("usage: node tools/goblin/ranges.mjs URL [AT_ONCE]"); process.exit(2); }
const AT_ONCE = Number(atOnceArg) || 6, CHUNK = 64 << 20, HEADERS = { "user-agent": "furfle-edits" };

const head = await fetch(url, { method: "HEAD", headers: HEADERS, redirect: "follow" });
const size = Number(head.headers.get("content-length"));
if (!head.ok || !size) { console.error(`ranges: ${url}: HTTP ${head.status}, ${size} bytes`); process.exit(1); }
const count = Math.ceil(size / CHUNK);

async function piece(i) {
  const start = i * CHUNK, end = Math.min(start + CHUNK, size) - 1;
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { headers: { ...HEADERS, range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(300_000) });
      if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
      const b = new Uint8Array(await r.arrayBuffer());
      if (b.length !== end - start + 1) throw new Error(`${b.length} bytes, not ${end - start + 1}`);
      return b;
    } catch (e) {
      if (attempt === 8) throw new Error(`ranges: bytes ${start}-${end}: ${e.message}`);
      console.error(`ranges: bytes ${start}-${end}: ${e.message}; again`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}
// Write one piece, waiting for stdout to drain.
const write = (b) => new Promise((ok, fail) => process.stdout.write(b, (e) => (e ? fail(e) : ok())));

const pending = new Map();
let next = 0;
const start = (i) => { if (i < count) pending.set(i, piece(i)); };
for (let i = 0; i < 2 * AT_ONCE; i++) start(next++);
for (let i = 0; i < count; i++) {
  const b = await pending.get(i);
  pending.delete(i);
  start(next++);
  await write(b);
  if (i % 100 === 0) console.error(`ranges: ${((i * CHUNK) / 1e9).toFixed(1)} of ${(size / 1e9).toFixed(1)} GB`);
}
