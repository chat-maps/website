// SPDX-License-Identifier: AGPL-3.0-only
// What the API reads of the live data, kept on disk (#1049): the ranges of the files in
// files.furfle.com/site, in one SQLite file (its transactions: two runs at once, or one
// stopped part way, leave whole ranges or none).
//
// Kept as they are: a build's files (goblin/<name>/…), and the places' and boundaries' with
// a hash in their name, never changed once published. places/latest.json and
// boundaries/boundaries.json, which name the last, are asked for again (by ETag) after an
// hour. Nothing else is kept. Deleted: builds that aren't live (`live`), the places' and boundaries' files
// those no longer name, and past `limit` bytes, what was used longest ago.
//
// Never why a query fails: a cache that can't be read or written is as one with nothing in it.
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const CACHE_FILE = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "furfle", "sql.db");
const VERSION = 2; // (the tables': another's are made again)
export const HOUR = 3600; // (seconds: a pointer isn't asked for again sooner; nor a range's last use written)
const HASHED = /^(places|boundaries)\/[^/]*-[0-9a-f]{12,}(\.\d+)?\.[a-z]+$/;
// (The boundary file's pieces, <its name>.<n>.bin, aren't in its pointer: known by the file's name.)
const named = (file) => file.replace(/\.\d+\.bin$/, ".");
const POINTERS = new Set(["places/latest.json", "boundaries/boundaries.json"]);
const now = () => Math.floor(Date.now() / 1000);
/** Whether a time (seconds) is in the last hour. (Not to come: a clock put back.) */
export const isRecent = (t) => t != null && t <= now() && now() - t < HOUR;

// (Node 22 warns that its SQLite is experimental, on stderr, each run.)
function sqlite() {
  const warn = process.emitWarning;
  process.emitWarning = (w, ...a) => { if (!/SQLite/.test(String(w?.message ?? w))) warn.call(process, w, ...a); };
  try { return process.getBuiltinModule("node:sqlite").DatabaseSync; } finally { process.emitWarning = warn; }
}

function opened(file) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new (sqlite())(file);
  try {
    db.exec("pragma busy_timeout = 2000; pragma auto_vacuum = incremental; pragma journal_mode = wal; pragma synchronous = normal");
    if (db.prepare("pragma user_version").get().user_version !== VERSION) {
      db.exec(`begin immediate;
        drop table if exists files; drop table if exists ranges; drop table if exists bytes;
        create table files (id integer primary key, path text not null unique, size integer, etag text, checked integer);
        create table ranges (id integer primary key, file integer not null, start integer not null, len integer not null, used integer not null, unique (file, start, len));
        create table bytes (id integer primary key, data blob not null);
        pragma user_version = ${VERSION}; commit`);
    }
    return db;
  } catch (e) { db.close(); throw e; }
}

/** fetch, with what's kept in `file` answered from it: { fetch, kept }. site: the bucket's
 *  URL; limit: the most bytes to keep; live: the builds to keep (else none are deleted).
 *  kept(url, init): whether it would answer from the cache now. An answer from it has the
 *  header x-kept. */
export function cachedFetch(fetchFn, { file = CACHE_FILE, site, limit, live = null }) {
  let db = null, off = false, total = 0, noWrites = 0;
  const known = new Map(); // path -> { id, size, etag, ranges: [[start, end, id, used]] }
  // (Anything the database can't do: a miss. A file that isn't one, or is damaged: made again, once.)
  const tried = (f, none = null) => {
    if (off) return none;
    try { return f(open()); } catch (e) {
      if (/not a database|malformed|corrupt/i.test(e.message)) {
        try { db?.close(); } catch {}
        db = null; known.clear(); off = true;
        try { for (const x of ["", "-wal", "-shm"]) rmSync(file + x, { force: true }); db = opened(file); total = 0; off = false; } catch {}
      } else if (!db) off = true;
      else if (/locked|busy/i.test(e.message)) noWrites = Date.now() + 10000;
      return none;
    }
  };
  function open() {
    if (db) return db;
    db = opened(file);
    if (live) drop("path like 'goblin/%' and not exists (select 1 from json_each(?) where files.path like 'goblin/' || value || '/%')", JSON.stringify(live));
    total = db.prepare("select coalesce(sum(len), 0) as n from ranges").get().n;
    if (total > limit) evict();
    return db;
  }
  const all = (f) => { db.exec("begin immediate"); try { f(); db.exec("commit"); } catch (e) { try { db.exec("rollback"); } catch {} throw e; } };
  // The files `where` says, deleted, and the disk they took given back.
  function drop(where, ...args) {
    const ids = db.prepare(`select id from files where ${where}`).all(...args).map((r) => r.id);
    if (!ids.length) return;
    const list = JSON.stringify(ids);
    all(() => {
      db.prepare("delete from bytes where id in (select id from ranges where file in (select value from json_each(?)))").run(list);
      for (const [t, k] of [["ranges", "file"], ["files", "id"]]) db.prepare(`delete from ${t} where ${k} in (select value from json_each(?))`).run(list);
    });
    db.exec("pragma incremental_vacuum");
    known.clear();
    total = db.prepare("select coalesce(sum(len), 0) as n from ranges").get().n;
  }
  // To nine tenths of the limit (so not each time), what was used longest ago first.
  function evict() {
    const ids = [];
    let left = db.prepare("select coalesce(sum(len), 0) as n from ranges").get().n;
    for (const r of db.prepare("select id, len from ranges order by used, id").iterate()) {
      if (left <= limit * 0.9) break;
      ids.push(r.id); left -= r.len;
    }
    all(() => { for (const t of ["bytes", "ranges"]) db.prepare(`delete from ${t} where id in (select value from json_each(?))`).run(JSON.stringify(ids)); });
    db.exec("pragma incremental_vacuum");
    known.clear();
    total = left;
  }
  const about = (path) => {
    let f = known.get(path);
    if (!f) {
      const r = db.prepare("select id, size, etag, checked from files where path = ?").get(path);
      f = { id: null, size: null, etag: null, checked: null, ...r, ranges: r ? db.prepare("select start, len, id, used from ranges where file = ?").all(r.id).map((x) => [x.start, x.start + x.len, x.id, x.used]) : [] };
      known.set(path, f);
    }
    return f;
  };
  // What's kept of a file that covers [start, end): its ranges, end to end; null: not all of it.
  const cover = (f, start, end) => {
    const out = [];
    for (let at = start; at < end;) {
      let best = null;
      for (const r of f.ranges) if (r[0] <= at && r[1] > at && (!best || r[1] > best[1])) best = r;
      if (!best) return null;
      out.push(best);
      at = best[1];
    }
    return out;
  };
  // Whether all of [start, end) is kept: by its ranges, those that touch made one (a plan
  // asks it of tens of thousands of blocks).
  const covers = (f, start, end) => {
    if (f.runs?.of !== f.ranges.length) {
      f.runs = [];
      for (const [a, b] of [...f.ranges].sort((x, y) => x[0] - y[0])) { const last = f.runs.at(-1); if (last && a <= last[1]) last[1] = Math.max(last[1], b); else f.runs.push([a, b]); }
      f.runs.of = f.ranges.length;
    }
    let lo = 0, hi = f.runs.length - 1, at = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (f.runs[m][0] <= start) { at = m; lo = m + 1; } else hi = m - 1; }
    return start < end && at >= 0 && f.runs[at][1] >= end;
  };
  // [start, end) of a request (end null: all of it, its size not known).
  const spanOf = (f, m) => [m ? +m[1] : 0, m ? Math.min(+m[2] + 1, f.size ?? Infinity) : f.size];
  function read(path, m) {
    return tried((db) => {
      const f = about(path), [start, end] = spanOf(f, m), parts = end == null ? null : cover(f, start, end);
      if (!parts?.length) return null;
      // (Its range's row as well: one deleted by another run gives its id to the next kept.)
      const out = new Uint8Array(end - start), t = now(), get = db.prepare("select data from bytes join ranges using (id) where id = ? and file = ? and start = ? and len = ?");
      let at = start;
      for (const [from, to, id] of parts) {
        const data = get.get(id, f.id, from, to - from)?.data;
        if (data?.length !== to - from) { known.delete(path); return null; } // (deleted since, by another run)
        const b = data.subarray(at - from, Math.min(to, end) - from);
        out.set(b, at - start);
        at += b.length;
      }
      const old = parts.filter((r) => t - r[3] > HOUR);
      if (old.length) {
        for (const r of old) r[3] = t;
        // (Its use not noted: still an answer.)
        try { db.prepare("update ranges set used = ? where id in (select value from json_each(?))").run(t, JSON.stringify(old.map((r) => r[2]))); } catch {}
      }
      return { bytes: out, start, size: f.size };
    });
  }
  function keep(path, start, bytes, size, etag = null) {
    // (Another run held it too long, deleting a build say: no more writes for a bit, each a wait.)
    if (!bytes.length || bytes.length > limit || Date.now() < noWrites) return;
    tried((db) => {
      all(() => {
        db.prepare("insert into files (path, size, etag, checked) values (?, ?, ?, ?) on conflict (path) do update set size = coalesce(excluded.size, size), etag = excluded.etag, checked = excluded.checked").run(path, size, etag, etag ? now() : null);
        const { id } = db.prepare("select id from files where path = ?").get(path);
        // (A file asked for by its ETag, changed.)
        if (etag) for (const r of db.prepare("select id from ranges where file = ?").all(id)) for (const t of ["bytes", "ranges"]) db.prepare(`delete from ${t} where id = ?`).run(r.id);
        const r = db.prepare("insert or ignore into ranges (file, start, len, used) values (?, ?, ?, ?)").run(id, start, bytes.length, now());
        if (r.changes) { db.prepare("insert into bytes (id, data) values (?, ?)").run(r.lastInsertRowid, bytes); total += bytes.length; }
        const f = known.get(path);
        if (f && r.changes && !etag) { f.id = id; f.size = size ?? f.size; f.ranges.push([start, start + bytes.length, Number(r.lastInsertRowid), now()]); } else known.delete(path);
      });
      if (total > limit) evict();
    });
  }
  const pathOf = (url) => { const u = new URL(url); u.search = ""; return u.href.startsWith(`${site}/`) ? decodeURIComponent(u.href.slice(site.length + 1)) : null; };
  const RANGE = /^bytes=(\d+)-(\d+)$/;
  const headerOf = (init) => new Headers(init?.headers).get("range");
  const answer = ({ bytes, start, size }, m) => new Response(bytes, { status: m ? 206 : 200, headers: { "x-kept": "1", "content-length": String(bytes.length), ...(m && { "content-range": `bytes ${start}-${start + bytes.length - 1}/${size ?? "*"}` }) } });

  // A pointer: the one kept, if it was asked for in the last hour; else asked for, by its
  // ETag; and the files it no longer names, deleted.
  async function pointer(path, url, init) {
    const { etag, checked } = tried(() => about(path)) || {};
    if (isRecent(checked)) { const got = read(path, null); if (got) return answer(got, null); }
    const res = await fetchFn(url, etag ? { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), "if-none-match": etag } } : init);
    if (res.status === 304) tried((db) => { db.prepare("update files set checked = ? where path = ?").run(now(), path); about(path).checked = now(); });
    if (res.status === 304) { const got = read(path, null); return got ? answer(got, null) : fetchFn(url, init); }
    if (res.status !== 200) return res;
    const bytes = new Uint8Array(await res.arrayBuffer()), sent = res.headers.get("etag");
    if (sent) keep(path, 0, bytes, bytes.length, sent);
    const text = new TextDecoder().decode(bytes), dir = path.slice(0, path.indexOf("/") + 1);
    tried((db) => {
      const gone = db.prepare("select id, path from files where path like ? and path <> ?").all(`${dir}%`, path).filter((f) => !text.includes(named(f.path.slice(dir.length))));
      if (gone.length) drop("id in (select value from json_each(?))", JSON.stringify(gone.map((f) => f.id)));
    });
    return new Response(bytes, { status: 200, headers: { "content-length": res.headers.get("content-length") ?? String(bytes.length), "content-type": res.headers.get("content-type") ?? "" } });
  }

  const immutable = (path) => path != null && (/^goblin\/[^/]+\/./.test(path) || HASHED.test(path));
  const fetch = async (url, init) => {
    const path = pathOf(url), range = headerOf(init), m = RANGE.exec(range || "");
    if (POINTERS.has(path) && !range) return pointer(path, url, init);
    if (!immutable(path) || range && !m) return fetchFn(url, init);
    init?.signal?.throwIfAborted();
    const got = read(path, m);
    if (got) return answer(got, m);
    const res = await fetchFn(url, init);
    // (What was asked for, all of it, or nothing's kept.)
    const span = m && /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get("content-range") || "");
    if (!res.body || (m ? res.status !== 206 || !span || +span[1] !== +m[1] || +span[2] !== Math.min(+m[2], +span[3] - 1) : res.status !== 200)) return res;
    const length = m ? +span[2] - +span[1] + 1 : res.headers.get("content-encoding") ? null : Number(res.headers.get("content-length")) || null;
    const chunks = [];
    let n = 0;
    return new Response(res.body.pipeThrough(new TransformStream({
      transform(c, ctl) { chunks.push(c); n += c.length; ctl.enqueue(c); },
      flush() {
        if (length != null && n !== length) return;
        const all = new Uint8Array(n);
        chunks.reduce((at, c) => (all.set(c, at), at + c.length), 0);
        keep(path, m ? +m[1] : 0, all, m ? +span[3] : n);
      },
    })), { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  const kept = (url, init) => {
    const path = pathOf(url), m = RANGE.exec(headerOf(init) || "");
    if (!m || !immutable(path)) return false;
    return !!tried(() => { const f = about(path); return covers(f, ...spanOf(f, m)); });
  };
  return Object.assign(fetch, { kept });
}
