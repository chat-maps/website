// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's worker that reads files' bytes for the Rust engine (db.js, which waits):
// what's asked for together, at once, near ranges as one; within the query's budget; each
// request told to the page: { started }, then { request } once its size is known, then
// { settled }. (tools/sql's too, whose fetch may answer from a disk: fetch.kept(url, init)
// says it would, and its answer has x-kept. That's free.)
import "../shared/provenance.js";
import { rangeFetch } from "../shared/rangefetch.js";

// Bytes between two ranges that are cheaper read than asked for apart (as live.rs).
const GAP = 32768;
const SITE = "https://files.furfle.com/site";
const NO_NAMES = "names, addresses and crossings need a name index, and this region's cut has none (made with --no-names): make the cut again without --no-names, into the same folder, to add it";
const mb = (b) => (b < 1048576 ? `${Math.round(b / 1024)} kB` : `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`);

let port, ctrl, data, goblin, names, latest, pending = null, sent = 0, rid = 0;
// The query's: a read left from the one before is none of its own.
let epoch = 0, spent = 0, budget = Infinity, stop = new AbortController();

const urlOf = (file) => {
  if (names === null && file.startsWith("names/")) throw new Error(NO_NAMES);
  if (file.startsWith("latest/")) return latest.url + file.slice(6);
  return /^(places|boundaries)\//.test(file) ? `${SITE}/${file}` : file.startsWith("names/") ? names + file.slice(5) : `${goblin}/${file}`;
};
function spend(n) {
  if (spent + n > budget) throw new Error(`over budget: this query needs at least ${mb(spent + n)}, over its ${mb(budget)} budget`);
  spent += n;
}

const rangeOf = (a, b) => (b === null ? {} : { headers: { Range: `bytes=${a}-${b - 1}` } });
const free = (file, a, b) => !!fetch.kept?.(urlOf(file), rangeOf(a, b));

// At most this many requests at once, each till its body is read; the rest wait their turn. (Of
// some 1,500 at once Chrome refuses many, net::ERR_INSUFFICIENT_RESOURCES: the query failed. As
// js/goblin's MAX_REQUESTS and furfle's AT_ONCE.)
export const MAX_REQUESTS = 32;
let inFlight = 0;
const waiting = [];
const turn = () => (inFlight < MAX_REQUESTS ? void inFlight++ : new Promise((go) => waiting.push(go)));
const next = () => { const go = waiting.shift(); if (go) go(); else inFlight--; }; // (its place, to the next)

// A request that's sent nothing for this long, its answer's start or more of its body, is given
// up on and made again, once; then the query fails, saying so. (Else one that never answers would
// keep its query waiting for ever, saying nothing.)
let stallMs = 20000;
export const stallAfter = (ms) => { stallMs = ms; };
const STALLED = new Error("stalled");

// fetch's answer and all of its body, head(res) told of it first (and what it throws, thrown):
// made again once if it stalls or the network fails it.
async function fetched(url, init, signal, head) {
  for (let again = false; ; again = true) {
    if (signal.aborted) throw signal.reason;
    const own = new AbortController();
    let timer;
    const wait = () => { clearTimeout(timer); timer = setTimeout(() => own.abort(STALLED), stallMs); };
    const off = () => own.abort(signal.reason);
    signal.addEventListener("abort", off, { once: true });
    // (And its body's reads: a stream needn't end when its fetch is stopped.)
    const given = new Promise((_, no) => own.signal.addEventListener("abort", () => no(own.signal.reason), { once: true }));
    given.catch(() => {});
    let reader = null;
    wait();
    try {
      const res = await rangeFetch(url, { ...init, signal: own.signal });
      wait();
      head(res);
      if (!res.body) return { res, body: new Uint8Array(await res.arrayBuffer()) };
      const parts = [];
      reader = res.body.getReader();
      let n = 0;
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), given]);
        if (done) break;
        wait();
        parts.push(value);
        n += value.length;
      }
      const body = parts.length === 1 ? parts[0] : new Uint8Array(n);
      if (parts.length !== 1) { let at = 0; for (const p of parts) { body.set(p, at); at += p.length; } }
      return { res, body };
    } catch (e) {
      reader?.cancel().catch(() => {});
      if (signal.aborted) throw signal.reason;
      const stalled = own.signal.reason === STALLED;
      if (!stalled && !(e instanceof TypeError)) throw e;
      if (again) throw stalled ? new Error(`${url.split("/").pop()}: no answer from the server for ${stallMs / 1000} s, twice: run the query again`) : e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", off);
    }
  }
}

// The bytes [a, b) of a file, or (b null) all of it.
async function get(file, a, b, signal = stop.signal) {
  const mine = epoch, url = urlOf(file), range = b === null ? "" : `bytes=${a}-${b - 1}`;
  await turn();
  let done = () => { done = () => {}; next(); };
  // (Its query over while it waited: not asked for.)
  if (signal.aborted) { done(); throw new Error("stopped"); }
  const id = ++rid, t0 = performance.now(), say = (m) => { if (mine === epoch) postMessage(m); };
  say({ started: { id } });
  let told = false;
  try {
    let kept = false, len = 0;
    const tell = (bytes) => { told = true; say({ request: { id, url, range, bytes, kept, ms: performance.now() - t0 } }); };
    const { res, body } = await fetched(url, rangeOf(a, b), signal, (res) => {
      if (range && res.status === 200) { res.body?.cancel().catch(() => {}); throw new Error(`the server sent the whole of ${url}, not the range asked for: run the query again`); }
      if (!res.ok) { res.body?.cancel().catch(() => {}); throw new Error(`${file}: HTTP ${res.status}`); }
      kept = res.headers.get("x-kept") === "1";
      len = Number(res.headers.get("content-length")) || 0;
      // (Told once: made again, it's the same request.)
      if (len && !told) tell(len);
    });
    done();
    if (range && body.length !== b - a) throw new Error(`${file}: ${body.length} bytes, not the ${b - a} asked for`);
    if (kept) {
      if (!told) tell(body.length);
      say({ settled: { id, bytes: body.length, cached: true } });
      return { body, sent: 0 };
    }
    // (No length: compressed as it was sent; its size as sent, the browser's timing says.)
    const seen = timingOf(res.url || url, body.length);
    if (!len) tell((await seen)?.encodedBodySize || body.length);
    seen.then((t) => say({ settled: { id, bytes: len || t?.encodedBodySize || body.length, cached: !!t && t.transferSize === 0 && t.decodedBodySize > 0 } }));
    return { body, sent: len || body.length };
  } catch (e) {
    done();
    // (Told of, so counted as begun: then settled, or the page would wait for it.)
    say({ settled: { id, bytes: 0, failed: true } });
    throw signal.aborted && !told ? new Error("stopped") : e;
  }
}

// Files read whole, once: a query's, else kept (those read as the page opens, below).
const early = new Map();
// Files' starts on their way, read as the page opens: how much of each, and the promise of it.
const coming = new Map();

// What nearly any query reads first, each once the one before says where it is: read as the page
// opens, not one after another by the first query. (One failed: the query reads it itself.)
function ahead() {
  const none = new AbortController().signal;
  const json = (file) => { const got = get(file, 0, null, none); early.set(file, got); return got.then((r) => JSON.parse(new TextDecoder().decode(r.body))); };
  const start = (file, n) => { const got = get(file, 0, n, none).then(({ body }) => keep(file, 0, body)); got.catch(() => {}); coming.set(file, { n, got }); };
  const whole = (file) => { const got = get(file, 0, null, none); got.catch(() => {}); early.set(file, got); };
  for (const l of latest?.layers || []) start(`latest/${l.name}.layer`, l.first);
  json("index.json").then((i) => {
    if (i.parts?.file) whole(i.parts.file);
    if (i.region) return;
    const pieces = i.tiles?.pieces;
    if (pieces?.list?.[0]?.length === 1) start(pieces.file, pieces.list[0][0]); // (the shallow tiles', in any box)
    if (i.kinds?.root) whole(i.kinds.root);
    if (i.dictionaries?.kinds) whole(`dicts/${i.dictionaries.kinds}.zdict`);
  }).catch(() => {});
  json("places/latest.json").then((p) => start(`places/${p.url.split("/").pop()}`, 16384)).catch(() => {});
  json("boundaries/boundaries.json").catch(() => {});
}

// What's been read, kept for the queries after, and free: a file's ranges, by their start.
// Past KEEP, those used longest ago go, to nine tenths of it.
const KEEP = 128 << 20;
const kept = new Map();
let held = 0, uses = 0;
function after(list, at) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].a <= at) lo = m + 1; else hi = m; }
  return lo;
}
function had(file, a, b) {
  const list = kept.get(file) || [];
  // (The last two that start by there: ranges are as they were asked for, seldom nested.)
  for (let i = after(list, a) - 1, n = 0; i >= 0 && n < 2; i--, n++) {
    const k = list[i];
    if (b <= k.a + k.body.length) { k.used = ++uses; return k.body.subarray(a - k.a, b - k.a); }
  }
  return null;
}
function keep(file, a, body) {
  const list = kept.get(file) || kept.set(file, []).get(file);
  list.splice(after(list, a), 0, { a, body, used: ++uses });
  held += body.length;
  if (held <= KEEP) return;
  for (const [, x] of [...kept].flatMap(([f, l]) => l.map((x) => [f, x])).sort((x, y) => x[1].used - y[1].used)) {
    if (held <= KEEP * 0.9) break;
    held -= x.body.length;
    x.body = null;
  }
  for (const [f, l] of kept) kept.set(f, l.filter((x) => x.body));
}

// Batches begun and not yet given to the engine, by their numbers.
const begun = new Map();
async function readAny(batches) {
  for (const [n, wants] of batches) {
    const got = readAll(wants, 8).then((all) => { const v = new DataView(all.buffer); v.setUint32(0, n, true); v.setUint32(4, wants.length, true); return [n, all]; });
    got.catch(() => {}); // (its turn to be waited for may not come)
    begun.set(n, got);
  }
  const [n, all] = await Promise.race(begun.values());
  begun.delete(n);
  return all;
}

// (head: so many bytes before it all, for who asks to fill.)
async function readAll(wants, head = 0) {
  const mine = stop, out = new Array(wants.length), runs = [], whole = new Map();
  const by = new Map();
  // (Those of them, only: a Promise.all of more than 2^21 never settles in V8, and a query of
  // the whole planet asks for millions of ranges at once.)
  const soon = new Set();
  for (const [file, at, n] of wants) { const c = n !== null && coming.get(file); if (c && at + n <= c.n) soon.add(c.got); }
  await Promise.all([...soon].map((got) => got.catch(() => {})));
  wants.forEach(([file, at, n], i) => {
    if (n === null) whole.set(file, [...(whole.get(file) || []), i]);
    else if (!(out[i] = had(file, at, at + n))) (by.get(file) || by.set(file, []).get(file)).push([at, at + n, i]);
  });
  for (const [file, each] of by) {
    let last = null;
    for (const [a, b, i] of each.sort((x, y) => x[0] - y[0])) {
      if (last && a <= last.b + GAP) { last.b = Math.max(last.b, b); last.of.push([i, a, b]); }
      else runs.push(last = { file, a, b, of: [[i, a, b]] });
    }
  }
  spend(runs.reduce((n, r) => n + (free(r.file, r.a, r.b) ? 0 : r.b - r.a), 0));
  await Promise.all([
    ...runs.map(async (r) => {
      const { body } = await get(r.file, r.a, r.b);
      keep(r.file, r.a, body);
      for (const [i, a, b] of r.of) out[i] = body.subarray(a - r.a, b - r.a);
    }),
    ...[...whole].map(async ([file, of]) => {
      const first = early.get(file);
      early.delete(file);
      const { body, sent: n } = (await first?.catch(() => null)) || (await get(file, 0, null));
      if (!first) spend(n);
      for (const i of of) out[i] = body;
    }),
  ]);
  if (mine.signal.aborted) throw new Error("stopped");
  const all = new Uint8Array(out.reduce((n, b) => n + 4 + b.length, head)), lens = new DataView(all.buffer, head);
  let at = head + 4 * out.length;
  out.forEach((b, i) => { lens.setUint32(4 * i, b.length, true); all.set(b, at); at += b.length; });
  return all;
}

// The answer, a chunk the size of the shared buffer at a time.
function answer(bytes, failed = false) { pending = bytes; sent = 0; Atomics.store(ctrl, 3, failed ? 1 : 0); chunk(); }
function chunk() {
  const n = Math.min(data.length, pending.length - sent);
  data.set(pending.subarray(sent, sent + n));
  sent += n;
  const more = sent < pending.length;
  if (!more) pending = null;
  Atomics.store(ctrl, 1, n);
  Atomics.store(ctrl, 2, more ? 1 : 0);
  Atomics.store(ctrl, 0, 1);
  Atomics.notify(ctrl, 0);
}

onmessage = async ({ data: m }) => {
  if (m.stop) return stop.abort(new Error("stopped"));
  ({ port, goblin, latest } = m); // (latest: { url, layers }, js/shared/latest.js)
  names = m.base;
  data = new Uint8Array(m.data);
  ctrl = new Int32Array(m.ctrl);
  port.onmessage = async ({ data: q }) => {
    if (q.next) return chunk();
    if (q.begin) { stop.abort(new Error("stopped")); begun.clear(); epoch++; spent = 0; stop = new AbortController(); budget = q.budget ?? Infinity; return answer(new Uint8Array(0)); }
    try {
      if (stop.signal.aborted) throw stop.signal.reason;
      answer(await (q.any ? readAny(q.any) : readAll(q.wants)));
    } catch (e) {
      // (One failed: its others, no more. The engine may ask again: told the same, the first
      // that went wrong, as over budget, or that it was stopped.)
      stop.abort(e);
      const why = stop.signal.reason;
      answer(new TextEncoder().encode(String(why?.message || why)), true);
    }
  };
  if (!m.lazy) ahead(); // (tools/sql's reads only what a query does: its bytes, the same every run.)
  if (names === null) return postMessage({ ready: true, source: null, built: null });
  // (With the data's provenance: its OSM source and the commit it was built from.)
  try {
    const got = get("names/index.json", 0, null, new AbortController().signal);
    early.set("names/index.json", got);
    const { source, built } = JSON.parse(new TextDecoder().decode((await got).body));
    postMessage({ ready: true, source: source ?? null, built: built ?? null });
  } catch (e) { postMessage({ error: String(e?.message || e) }); }
};

// A request's resource timing, once the browser has it (soon after its body is read; none in
// a second: null): one not yet taken, of its address and its body's size if one has.
const taken = new WeakSet(), waiters = new Set();
new PerformanceObserver(() => { for (const w of [...waiters]) w(); }).observe({ type: "resource" });
performance.setResourceTimingBufferSize?.(20000);
function timingOf(url, read) {
  const find = () => {
    const es = performance.getEntriesByName(new URL(url, self.location.href).href).filter((e) => !taken.has(e));
    const e = es.find((x) => x.decodedBodySize === read) || es[0] || null;
    if (e) taken.add(e);
    return e;
  };
  const e = find();
  if (e) return Promise.resolve(e);
  return new Promise((resolve) => {
    const done = (e) => { clearTimeout(late); waiters.delete(w); resolve(e); };
    const w = () => { const e = find(); if (e) done(e); };
    const late = setTimeout(() => done(find()), 1000);
    waiters.add(w);
  });
}
