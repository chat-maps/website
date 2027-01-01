// SPDX-License-Identifier: AGPL-3.0-only
//! The live planet's files (files.furfle.com), as tools/sql/index.mjs and cache.mjs read them:
//! what's asked for together in as few requests as is worth it, within a budget, and kept on
//! disk: in the same file as the Node CLI's, each using what the other has read.
use crate::host::{Host, Spent, Want};
use crate::Res;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SITE: &str = "https://files.furfle.com/site";
/// Where the latest is (goblin-rs latest's UPLOAD).
pub const LATEST: &str = "https://files.furfle.com/site/latest";
const LIVE: &str = "https://www.furfle.com/js/shared/live.js";
/// (The build this was written for: where the site can't say, and never has.)
const LIVE_JS: &str = include_str!("../../../js/shared/live.js");
const VERSION: i64 = 2; // (the cache's tables', cache.mjs)
const HOUR: i64 = 3600;
/// Bytes between two ranges that are cheaper read than asked for apart.
const GAP: u64 = 32768;
const AT_ONCE: usize = 24;
const POINTERS: [&str; 2] = ["places/latest.json", "boundaries/boundaries.json"];

/// What its requests say they're from: furfle-cli 20261226-69180b7, say (tools/furfle).
pub static AGENT: OnceLock<String> = OnceLock::new();
pub fn agent() -> &'static str {
    AGENT.get().map_or("furfle-sql", |a| a)
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}
fn recent(t: Option<i64>) -> bool {
    t.is_some_and(|t| t <= now() && now() - t < HOUR)
}
pub fn mb(b: u64) -> String {
    let m = b as f64 / 1048576.0;
    if m < 1.0 { format!("{} kB", (b as f64 / 1024.0).round()) } else if m < 10.0 { format!("{m:.1} MB") } else { format!("{m:.0} MB") }
}

/// What the latest is over: a build and its names; or what the latest.json at a URL says.
pub enum Over {
    Build([String; 2]),
    At(String),
}

pub struct Live {
    /// The latest's, if it was asked for by its URL: where its files are (as Want says them), and what it says.
    pub said: Option<(String, crate::latest::Said)>,
    /// The map's data, and the name index.
    builds: [String; 2],
    cache: Option<Cache>,
    http: OnceLock<Res<reqwest::blocking::Client>>,
    budget: AtomicU64,
    spent: AtomicU64,
    kept: AtomicU64,
    requests: AtomicU64,
    kept_reads: AtomicU64,
    had: Mutex<Had>,
    /// Whether a query has begun: what opening it read is the first's.
    begun: AtomicBool,
}

impl Live {
    /// budget: the most bytes a run may read from the network; keep: the most to keep on disk; over: what the latest is over, if it's asked for.
    pub fn open(budget: u64, keep: u64, over: Option<Over>) -> Res<Live> {
        let mut l = Live { said: None, builds: Default::default(), cache: None, http: OnceLock::new(), budget: AtomicU64::new(budget), spent: AtomicU64::new(0), kept: AtomicU64::new(0), requests: AtomicU64::new(0), kept_reads: AtomicU64::new(0), had: Default::default(), begun: AtomicBool::new(false) };
        let over = match over {
            None => None,
            Some(Over::Build(b)) => Some(b),
            // (Asked for each time: a cache's would be of minutes ago.)
            Some(Over::At(url)) => {
                let b = l.get(&format!("{url}/latest.json"), None, None).map_err(|e| format!("--latest: {e}"))?.bytes.unwrap_or_default();
                l.spent.fetch_add(b.len() as u64, Relaxed);
                let said: crate::latest::Said = serde_json::from_slice(&b).map_err(|e| format!("{url}/latest.json: {e}"))?;
                let over = [said.build.clone(), said.names.clone()];
                l.said = Some((format!("{url}/"), said));
                Some(over)
            }
        };
        let dir = cache_dir().filter(|_| keep > 0);
        // (A build said, not the live one: not sure, so the cache keeps the others' files.)
        let (live, sure) = match said_builds(std::env::var("FURFLE_BUILD").ok().as_deref())? {
            Some(b) if over.as_ref().is_some_and(|o| *o != b) => return Err(format!("FURFLE_BUILD isn't {}, which --latest is over", over.unwrap_or_default()[0])),
            Some(b) => (b, false),
            None => match (over, l.live_now(dir.as_deref().map(|d| d.join("live.json")))) {
                // (Till its layers are over the live one.)
                (Some(b), (live, _)) if b != live => (b, false),
                (_, live) => live,
            },
        };
        l.builds = live.clone();
        // (Nothing kept on disk, --cache 0 or no home: what a run reads still kept in memory for
        // it, and for a prompt's next queries, so a join's lookups don't read the same ranges
        // again, up to MEMORY.)
        l.cache = Some(match dir {
            Some(d) => Cache { file: d.join("sql.db"), limit: keep, live: sure.then_some(live), db: Mutex::new(None) },
            None => Cache { file: PathBuf::from(IN_MEMORY), limit: MEMORY, live: None, db: Mutex::new(None) },
        });
        Ok(l)
    }

    /// The builds it reads: the map's data, and the name index.
    pub fn builds(&self) -> &[String; 2] {
        &self.builds
    }

    /// The builds the site reads now, asked for once an hour; whether that's sure.
    fn live_now(&self, file: Option<PathBuf>) -> ([String; 2], bool) {
        #[derive(serde::Deserialize, serde::Serialize)]
        struct Said {
            url: String,
            at: i64,
            live: [String; 2],
        }
        let named = |js: &str, k: &str| {
            let v = js.split(&format!("export const {k} = \"")).nth(1)?.split('"').next()?;
            (!v.is_empty() && v.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')).then(|| v.to_string())
        };
        let both = |js: &str| Some([named(js, "LIVE_GOBLIN")?, named(js, "LIVE_NAMES")?]);
        let last = file.as_ref().and_then(|f| serde_json::from_slice::<Said>(&std::fs::read(f).ok()?).ok()).filter(|s| s.url == LIVE && s.live.iter().all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')));
        if let Some(l) = last.as_ref().filter(|l| recent(Some(l.at))) {
            return (l.live.clone(), true);
        }
        self.requests.fetch_add(1, Relaxed);
        let said = self.http().ok().and_then(|h| h.get(LIVE).timeout(Duration::from_secs(5)).send().ok()?.error_for_status().ok()?.text().ok()).and_then(|js| {
            self.spent.fetch_add(js.len() as u64, Relaxed);
            both(&js)
        });
        match said {
            Some(live) => {
                if let Some(f) = file {
                    // (Whole or not at all: another run may be reading it.)
                    let part = f.with_extension(format!("{}.part", std::process::id()));
                    let s = serde_json::to_vec(&Said { url: LIVE.into(), at: now(), live: live.clone() }).unwrap_or_default();
                    let _ = make_dir(&f).and_then(|_| std::fs::write(&part, s)).and_then(|_| std::fs::rename(&part, &f));
                }
                (live, true)
            }
            None => (last.map(|l| l.live).or_else(|| both(LIVE_JS)).unwrap_or_default(), false),
        }
    }

    fn http(&self) -> Res<&reqwest::blocking::Client> {
        // (Made at the first request: a run answered from the cache does without.)
        self.http.get_or_init(|| reqwest::blocking::Client::builder().user_agent(agent()).timeout(Duration::from_secs(60)).connect_timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())).as_ref().map_err(Clone::clone)
    }

    /// A file's path in the bucket: the build's, or the places' and boundaries', which are their own.
    fn path(&self, file: &str) -> String {
        // (A layer's, by its URL.)
        if file.starts_with("http") || file.starts_with("places/") || file.starts_with("boundaries/") { file.into() } else { match file.strip_prefix("names/") {
            Some(f) => format!("goblin/{}/{f}", self.builds[1]),
            None => format!("goblin/{}/{file}", self.builds[0]),
        } }
    }

    /// One request, tried again if the network or the server fails it.
    fn get(&self, path: &str, span: Option<(u64, u64)>, etag: Option<&str>) -> Res<Got> {
        let http = self.http()?;
        let mut wait = Duration::from_millis(250);
        for tries in 0.. {
            self.requests.fetch_add(1, Relaxed);
            let mut r = http.get(if path.starts_with("http") { path.to_string() } else { format!("{SITE}/{path}") });
            if let Some((a, b)) = span {
                r = r.header("range", format!("bytes={a}-{}", b - 1));
            }
            if let Some(e) = etag {
                r = r.header("if-none-match", e);
            }
            let said = r.send().and_then(|r| {
                let (status, head) = (r.status().as_u16(), r.headers().clone());
                Ok((status, head, r.bytes()?.to_vec()))
            });
            let e = match said {
                Ok((status, head, bytes)) => {
                    let of = |k: &str| head.get(k).and_then(|v| v.to_str().ok()).map(String::from);
                    match (status, span) {
                        (304, _) if etag.is_some() => return Ok(Got { bytes: None, size: None, etag: None }),
                        (200, None) => return Ok(Got { size: Some(bytes.len() as u64), bytes: Some(bytes), etag: of("etag") }),
                        (206, Some((a, b))) if bytes.len() as u64 == b - a && of("content-range").is_some_and(|c| c.starts_with(&format!("bytes {a}-"))) => {
                            return Ok(Got { bytes: Some(bytes), size: of("content-range").and_then(|c| c.split('/').nth(1)?.parse().ok()), etag: None });
                        }
                        (500.. | 429 | 408, _) => format!("HTTP {status}"),
                        _ => return Err(format!("{path}: HTTP {status}{}", if status == 206 { ", not the bytes asked for" } else { "" })),
                    }
                }
                Err(e) => e.without_url().to_string(),
            };
            if tries >= 3 {
                return Err(format!("{path}: {e}"));
            }
            std::thread::sleep(wait);
            wait *= 3;
        }
        unreachable!()
    }

    /// `n` more bytes from the network: an error if that's over the budget.
    fn spend(&self, n: u64) -> Res<()> {
        let all = self.spent.load(Relaxed) + n;
        let budget = self.budget.load(Relaxed);
        if all > budget {
            return Err(format!("over budget: this query needs at least {}, over its {} budget", mb(all), mb(budget)));
        }
        self.spent.fetch_add(n, Relaxed);
        Ok(())
    }

    /// A range read from the cache: counted, if the query hasn't had it.
    fn from_disk(&self, path: &str, a: u64, b: u64) {
        let new = self.had.lock().unwrap().add(path, a, b);
        if new > 0 {
            self.kept.fetch_add(new, Relaxed);
            self.kept_reads.fetch_add(1, Relaxed);
        }
    }

    /// A pointer: the one kept, if it was asked for in the last hour; else by its ETag.
    fn pointer(&self, path: &str) -> Res<Vec<u8>> {
        let had = self.cache.as_ref().and_then(|c| c.whole(path));
        if let Some((b, _, at)) = &had {
            if recent(*at) {
                self.from_disk(path, 0, b.len() as u64);
                return Ok(b.clone());
            }
        }
        let got = self.get(path, None, had.as_ref().and_then(|h| h.1.as_deref()))?;
        let c = self.cache.as_ref();
        match (got.bytes, had) {
            (Some(b), _) => {
                self.spent.fetch_add(b.len() as u64, Relaxed);
                self.had.lock().unwrap().add(path, 0, b.len() as u64);
                if let (Some(c), Some(e)) = (c, &got.etag) {
                    c.point(path, &b, e);
                }
                Ok(b)
            }
            (None, Some((b, ..))) => {
                if let Some(c) = c {
                    c.checked(path);
                }
                Ok(b)
            }
            _ => Err(format!("{path}: HTTP 304")),
        }
    }
}

struct Got {
    bytes: Option<Vec<u8>>,
    size: Option<u64>,
    etag: Option<String>,
}

/// What a query has had so far, of each file: ranges apart, by where they start. Each is counted
/// once, for where it first came from: read again, it's the system's page cache's, if not ours.
#[derive(Default)]
struct Had(HashMap<String, BTreeMap<u64, u64>>);
impl Had {
    /// Adds a range (all of a file: from 0, as long as it is): how many of its bytes are new.
    fn add(&mut self, path: &str, a: u64, b: u64) -> u64 {
        if !self.0.contains_key(path) {
            self.0.insert(path.into(), BTreeMap::new());
        }
        let of = self.0.get_mut(path).unwrap();
        let (mut from, mut to, mut new) = (a, b, b.saturating_sub(a));
        // (Those it meets, last to first: one with it.)
        while let Some((&s, &e)) = of.range(..=to).next_back().filter(|(_, e)| **e >= from) {
            new -= e.min(b).saturating_sub(s.max(a));
            (from, to) = (from.min(s), to.max(e));
            of.remove(&s);
        }
        of.insert(from, to);
        new
    }
}

/// Ranges to ask for: near ones, one. (Each [start, end), and which wants it has.)
type Run = (String, Option<(u64, u64)>, Vec<usize>);
fn runs(want: Vec<(usize, String, Option<(u64, u64)>)>) -> Vec<Run> {
    let mut by: BTreeMap<String, Vec<(usize, Option<(u64, u64)>)>> = BTreeMap::new();
    for (i, path, span) in want {
        by.entry(path).or_default().push((i, span));
    }
    let mut out: Vec<Run> = Vec::new();
    for (path, mut each) in by {
        each.sort_by_key(|e| e.1);
        let first = out.len();
        for (i, span) in each {
            match (out[first..].last_mut(), span) {
                (Some((_, Some(last), of)), Some((a, b))) if a <= last.1 + GAP => {
                    last.1 = last.1.max(b);
                    of.push(i);
                }
                (Some((_, None, of)), None) => of.push(i),
                _ => out.push((path.clone(), span, vec![i])),
            }
        }
    }
    out
}

impl Host for Live {
    fn budget(&self) -> Option<u64> {
        Some(self.budget.load(Relaxed))
    }
    fn set_budget(&self, bytes: u64) -> bool {
        self.budget.store(bytes, Relaxed);
        true
    }
    fn build(&self) -> Option<String> {
        Some(self.builds[0].clone())
    }
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        let mut out: Vec<Option<Vec<u8>>> = vec![None; want.len()];
        let mut left = Vec::new();
        for (i, w) in want.iter().enumerate() {
            let path = self.path(&w.file);
            if POINTERS.contains(&path.as_str()) && w.n.is_none() {
                out[i] = Some(self.pointer(&path)?);
            } else {
                left.push((i, path, w.n.map(|n| (w.at, w.at + n as u64))));
            }
        }
        if let Some(c) = &self.cache {
            let got = c.read(&left);
            let mut disk = Vec::new();
            left = left.into_iter().zip(got).filter_map(|(l, b)| match b {
                Some(b) => {
                    // (Near ones read together count as one, as they would from the network.)
                    disk.push((l.0, l.1, l.2.or(Some((0, b.len() as u64)))));
                    out[l.0] = Some(b);
                    None
                }
                None => Some(l),
            }).collect();
            let mut had = self.had.lock().unwrap();
            let mut new = Vec::new();
            for (i, path, span) in disk {
                let (a, b) = span.unwrap_or_default();
                let n = had.add(&path, a, b);
                self.kept.fetch_add(n, Relaxed);
                if n > 0 {
                    new.push((i, path, span));
                }
            }
            self.kept_reads.fetch_add(runs(new).len() as u64, Relaxed);
        }
        if !left.is_empty() {
            let runs = runs(left);
            self.spend(runs.iter().filter_map(|r| r.1).map(|(a, b)| b - a).sum())?;
            let (next, got) = (AtomicUsize::new(0), Mutex::new(Vec::new()));
            std::thread::scope(|s| {
                for _ in 0..runs.len().min(AT_ONCE) {
                    s.spawn(|| loop {
                        let i = next.fetch_add(1, Relaxed);
                        let Some((path, span, _)) = runs.get(i) else { break };
                        let r = self.get(path, *span, None);
                        // (One failed: no more.)
                        if r.is_err() {
                            next.store(runs.len(), Relaxed);
                        }
                        got.lock().unwrap().push((i, r));
                    });
                }
            });
            let mut keep = Vec::new();
            for (i, r) in got.into_inner().unwrap() {
                let (path, span, of) = &runs[i];
                let (r, start) = (r?, span.map_or(0, |s| s.0));
                let bytes = r.bytes.unwrap_or_default();
                if span.is_none() {
                    self.spend(bytes.len() as u64)?;
                }
                for &w in of {
                    let at = (want[w].at - start) as usize;
                    out[w] = Some(want[w].n.map_or_else(|| bytes.clone(), |n| bytes[at..at + n].to_vec()));
                }
                self.had.lock().unwrap().add(path, start, start + bytes.len() as u64);
                keep.push((path.clone(), start, bytes, r.size));
            }
            if let Some(c) = &self.cache {
                c.keep(&keep);
            }
        }
        out.into_iter().map(|b| b.ok_or_else(|| "a read that didn't come back".to_string())).collect()
    }
    fn begins(&self) {
        if !self.begun.swap(true, Relaxed) {
            return;
        }
        for n in [&self.spent, &self.kept, &self.requests, &self.kept_reads] {
            n.store(0, Relaxed);
        }
        *self.had.lock().unwrap() = Had::default();
    }
    fn spent(&self) -> Option<Spent> {
        Some(Spent { bytes: self.spent.load(Relaxed), requests: self.requests.load(Relaxed), kept: self.kept.load(Relaxed), kept_reads: self.kept_reads.load(Relaxed) })
    }
}

/// FURFLE_BUILD's builds (#1466), to read one that isn't live yet: a build ("planet-20261231a",
/// its name index the one named as pipeline.sh names it, "planet-names-20261231a"), or both, a
/// comma between ("planet-20261231a,planet-names-20261231a"). None: unset or empty, the live ones.
pub fn said_builds(v: Option<&str>) -> Res<Option<[String; 2]>> {
    let Some(v) = v.map(str::trim).filter(|v| !v.is_empty()) else { return Ok(None) };
    let bad = || format!("FURFLE_BUILD={v}: a build, \"planet-20261231a\", or it and its names, \"planet-20261231a,planet-names-20261231a\"");
    let ok = |n: &str| !n.is_empty() && n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    let both = match v.split_once(',') {
        Some((a, b)) => [a.trim().to_string(), b.trim().to_string()],
        None => {
            let (region, rest) = v.split_once('-').ok_or_else(bad)?;
            [v.to_string(), format!("{region}-names-{rest}")]
        }
    };
    if !both.iter().all(|n| ok(n)) {
        return Err(bad());
    }
    Ok(Some(both))
}

pub fn cache_dir() -> Option<PathBuf> {
    let set = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = set("XDG_CACHE_HOME").or_else(|| set("HOME").or_else(|| set("USERPROFILE")).map(|h| h.join(".cache")))?;
    Some(base.join("furfle"))
}
/// Where what's kept for the person is, not a cache's (the prompt's history): XDG's state
/// folder, ~/.local/state/furfle.
pub fn state_dir() -> Option<PathBuf> {
    let set = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = set("XDG_STATE_HOME").or_else(|| set("HOME").or_else(|| set("USERPROFILE")).map(|h| h.join(".local").join("state")))?;
    Some(base.join("furfle"))
}
/// The folder a file goes in, made if it isn't there, only its owner's.
pub fn make_dir(file: &Path) -> std::io::Result<()> {
    let Some(dir) = file.parent() else { return Ok(()) };
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
}

/// The cache (tools/sql/cache.mjs, whose file and tables these are). Never why a query fails:
/// one that can't be read or written is as one with nothing in it.
/// SQLite's name for a database in memory, not a file: the cache with nothing kept on disk.
const IN_MEMORY: &str = ":memory:";
/// The most that cache holds.
const MEMORY: u64 = 512 << 20;
/// The longest its log is left: the next run reads all of it to open the file, 30 ms for 70 MB.
const LOG: u64 = 4 << 20;
const BUSY: Duration = Duration::from_secs(2);
/// The most of its file that's mapped. (SQLite's own most: 2 GB, less a little.)
const MAPPED: i64 = 2 << 30;
/// The most kept, in pages of 4 kB, that's written again to make the file smaller; and the least room there is to.
const SMALL: i64 = 4096;
struct Cache {
    file: PathBuf,
    limit: u64,
    /// The builds that are live: others' files are deleted. None: not sure.
    live: Option<[String; 2]>,
    /// (None: not opened yet. Some(None): it can't be.)
    db: Mutex<Option<Option<Connection>>>,
}
type Sq<T> = rusqlite::Result<T>;
const DROP: [&str; 3] = [
    "delete from bytes where id in (select id from ranges where file in (select id from gone))",
    "delete from ranges where file in (select id from gone)",
    "delete from files where id in (select id from gone)",
];

impl Cache {
    fn with<T>(&self, f: impl Fn(&mut Connection) -> Sq<T>) -> Option<T> {
        let mut db = self.db.lock().unwrap();
        for again in [false, true] {
            let c = db.get_or_insert_with(|| self.open().ok());
            match f(c.as_mut()?) {
                Ok(v) => return Some(v),
                // (Damaged, or no database: made again, once.)
                Err(rusqlite::Error::SqliteFailure(e, _)) if !again && matches!(e.code, rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase) => {
                    *db = None;
                    self.remove();
                }
                Err(_) => return None,
            }
        }
        None
    }
    /// A long log emptied, into the file. (Its bytes are there already, but for a few: SQLite copies them
    /// as it writes, and leaves the log as it is.) Not while another run reads it: the next one's to do.
    fn empty_log(&self, db: &Connection) -> Sq<()> {
        let mut log = self.file.clone().into_os_string();
        log.push("-wal");
        if self.file.as_os_str() == IN_MEMORY || std::fs::metadata(log).map_or(0, |m| m.len()) <= LOG {
            return Ok(());
        }
        db.busy_timeout(Duration::ZERO)?;
        let _ = db.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(()));
        db.busy_timeout(BUSY)
    }
    fn remove(&self) {
        if self.file.as_os_str() == IN_MEMORY {
            return;
        }
        for end in ["", "-wal", "-shm"] {
            let mut f = self.file.clone().into_os_string();
            f.push(end);
            let _ = std::fs::remove_file(f);
        }
    }
    fn open(&self) -> Sq<Connection> {
        if self.file.as_os_str() != IN_MEMORY {
            let _ = make_dir(&self.file);
        }
        match self.opened() {
            Err(rusqlite::Error::SqliteFailure(e, _)) if matches!(e.code, rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase) => {
                self.remove();
                self.opened()
            }
            r => r,
        }
    }
    fn opened(&self) -> Sq<Connection> {
        let mut db = Connection::open(&self.file)?;
        db.busy_timeout(BUSY)?;
        if db.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))? != VERSION {
            db.execute_batch(&format!(
                "pragma auto_vacuum = incremental; pragma journal_mode = wal;
                begin immediate;
                drop table if exists files; drop table if exists ranges; drop table if exists bytes;
                create table files (id integer primary key, path text not null unique, size integer, etag text, checked integer);
                create table ranges (id integer primary key, file integer not null, start integer not null, len integer not null, used integer not null, unique (file, start, len));
                create table bytes (id integer primary key, data blob not null);
                pragma user_version = {VERSION}; commit"
            ))?;
        }
        db.execute_batch("pragma synchronous = normal; create temp table gone (id integer primary key)")?;
        // (Read as memory, not 4 kB at a time: of 70 MB, a third of the time, with read's blobs.)
        db.query_row(&format!("pragma mmap_size = {MAPPED}"), [], |_| Ok(())).optional()?;
        if let Some(live) = &self.live {
            let keep = live.iter().map(|b| format!("goblin/{b}/")).collect::<Vec<_>>();
            drop_files(&mut db, "path like 'goblin/%' and substr(path, 1, length(?1)) <> ?1 and substr(path, 1, length(?2)) <> ?2", params![keep[0], keep[1]])?;
        }
        shrink(&db)?;
        self.empty_log(&db)?;
        Ok(db)
    }

    /// Each of these, if all of it is kept: across several ranges, where they meet.
    /// (A range's bytes, maybe megabytes, are found once, for all that want some: thousands may, #1293;
    /// and each want's are put right where they go, not all of them somewhere first.)
    fn read(&self, want: &[(usize, String, Option<(u64, u64)>)]) -> Vec<Option<Vec<u8>>> {
        /// A want's bytes from `to` on: n of a range's, from `at` in it.
        struct Piece { want: usize, to: usize, at: usize, n: usize }
        #[derive(Clone, Copy)]
        struct Range { id: i64, start: i64, end: i64, used: i64 }
        self.with(|db| {
            let t = now();
            let (mut out, mut used) = (Vec::with_capacity(want.len()), Vec::new());
            {
                // (As the file is at one moment, whatever another run does to it.)
                let db = db.transaction()?;
                let mut file = db.prepare_cached("select id, size from files where path = ?")?;
                let mut kept = db.prepare_cached("select id, start, start + len, used from ranges where file = ? order by start")?;
                // (A file's ranges, each by its start, and of those up to it the one that reaches furthest: asked for
                // once, not for each piece. A sort apiece was most of a query's time, with musl.)
                let mut near: std::collections::HashMap<i64, Vec<(i64, Range)>> = std::collections::HashMap::new();
                let mut files = std::collections::HashMap::new();
                // (Each range: its length, and what's wanted of it.)
                let mut ranges: BTreeMap<i64, (i64, Vec<Piece>)> = BTreeMap::new();
                for (i, (_, path, span)) in want.iter().enumerate() {
                    if !files.contains_key(path) {
                        files.insert(path.clone(), file.query_row([path], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?))).optional()?);
                    }
                    let Some((id, size)) = files[path] else { out.push(None); continue };
                    let Some((from, to)) = span.map(|(a, b)| (a as i64, b as i64)).or(size.map(|n| (0, n))) else { out.push(None); continue };
                    if !near.contains_key(&id) {
                        let mut l: Vec<(i64, Range)> = Vec::new();
                        let mut rows = kept.query([id])?;
                        while let Some(r) = rows.next()? {
                            let r = Range { id: r.get(0)?, start: r.get(1)?, end: r.get(2)?, used: r.get(3)? };
                            l.push((r.start, l.last().map(|l| l.1).filter(|had| had.end >= r.end).unwrap_or(r)));
                        }
                        near.insert(id, l);
                    }
                    let near = &near[&id];
                    let (mut at, mut of) = (from, Vec::new());
                    while at < to {
                        let Some(&(_, r)) = near[..near.partition_point(|r| r.0 <= at)].last().filter(|r| r.1.end > at) else { break };
                        let end = to.min(r.end);
                        of.push((r, Piece { want: i, to: (at - from) as usize, at: (at - r.start) as usize, n: (end - at) as usize }));
                        at = end;
                    }
                    // (Not all of it kept: none of it's loaded.)
                    if at < to {
                        out.push(None);
                        continue;
                    }
                    out.push(Some(vec![0; (to - from) as usize]));
                    for (r, p) in of {
                        let had = ranges.entry(r.id).or_insert_with(|| {
                            if t - r.used > HOUR {
                                used.push(r.id);
                            }
                            (r.end - r.start, Vec::new())
                        });
                        had.1.push(p);
                    }
                }
                for (r, (len, pieces)) in ranges {
                    let whole = match db.blob_open("main", "bytes", "data", r, true) {
                        Ok(d) if d.len() as i64 == len => {
                            for p in &pieces {
                                if let Some(b) = &mut out[p.want] {
                                    d.read_at_exact(&mut b[p.to..p.to + p.n], p.at)?;
                                }
                            }
                            true
                        }
                        Err(e) if e.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseCorrupt) => return Err(e),
                        // (Not as long as it says, or not there.)
                        _ => false,
                    };
                    if !whole {
                        pieces.iter().for_each(|p| out[p.want] = None);
                    }
                }
            }
            if !used.is_empty() {
                // (Its use not noted: still an answer.)
                let _ = db.execute("update ranges set used = ? where id in (select value from json_each(?))", params![t, serde_json::to_string(&used).unwrap_or_default()]);
            }
            Ok(out)
        }).unwrap_or_else(|| vec![None; want.len()])
    }

    fn keep(&self, got: &[(String, u64, Vec<u8>, Option<u64>)]) {
        self.with(|db| {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            for (path, start, bytes, size) in got.iter().filter(|g| !g.2.is_empty() && g.2.len() as u64 <= self.limit) {
                let id: i64 = tx.query_row("insert into files (path, size) values (?, ?) on conflict (path) do update set size = coalesce(excluded.size, size) returning id", params![path, size.map(|n| n as i64)], |r| r.get(0))?;
                if tx.execute("insert or ignore into ranges (file, start, len, used) values (?, ?, ?, ?)", params![id, *start as i64, bytes.len() as i64, now()])? > 0 {
                    tx.execute("insert into bytes (id, data) values (?, ?)", params![tx.last_insert_rowid(), bytes])?;
                }
            }
            tx.commit()?;
            self.evict(db)?;
            self.empty_log(db)
        });
    }
    /// Past the limit, to nine tenths of it: what was used longest ago first.
    fn evict(&self, db: &mut Connection) -> Sq<()> {
        let all: i64 = db.query_row("select coalesce(sum(len), 0) from ranges", [], |r| r.get(0))?;
        if all as u64 <= self.limit {
            return Ok(());
        }
        let over = all - (self.limit as f64 * 0.9) as i64;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        tx.execute_batch("delete from gone")?;
        tx.execute("insert into gone select id from (select id, sum(len) over (order by used, id) - len as before from ranges) where before < ?", [over])?;
        tx.execute_batch("delete from bytes where id in (select id from gone); delete from ranges where id in (select id from gone)")?;
        // (The file stays as long: what's read next goes in the room this leaves.)
        tx.commit()
    }

    /// All of a file: its bytes, ETag, and when it was last asked for.
    fn whole(&self, path: &str) -> Option<(Vec<u8>, Option<String>, Option<i64>)> {
        self.with(|db| db.query_row("select data, etag, checked from files f join ranges r on r.file = f.id and start = 0 and len = size join bytes b on b.id = r.id where path = ?", [path], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()).flatten()
    }
    fn checked(&self, path: &str) {
        self.with(|db| db.execute("update files set checked = ? where path = ?", params![now(), path]));
    }
    /// A pointer's new answer, in place of its old one's; the files it no longer names, deleted.
    fn point(&self, path: &str, bytes: &[u8], etag: &str) {
        let dir = &path[..path.find('/').map_or(0, |i| i + 1)];
        let text = String::from_utf8_lossy(bytes);
        self.with(|db| {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let id: i64 = tx.query_row("insert into files (path, size, etag, checked) values (?, ?, ?, ?) on conflict (path) do update set size = excluded.size, etag = excluded.etag, checked = excluded.checked returning id", params![path, bytes.len() as i64, etag, now()], |r| r.get(0))?;
            tx.execute("delete from bytes where id in (select id from ranges where file = ?)", [id])?;
            tx.execute("delete from ranges where file = ?", [id])?;
            tx.execute("insert into ranges (file, start, len, used) values (?, 0, ?, ?)", params![id, bytes.len() as i64, now()])?;
            tx.execute("insert into bytes (id, data) values (?, ?)", params![tx.last_insert_rowid(), bytes])?;
            tx.commit()?;
            // (The boundary file's pieces, <its name>.<n>.bin, aren't named: by the file's.)
            drop_files(db, "substr(path, 1, length(?1)) = ?1 and path <> ?2 and instr(?3, substr(case when path like 'boundaries/%.%.bin' then rtrim(substr(path, 1, length(path) - 4), '0123456789') else path end, length(?1) + 1)) = 0", params![dir, path, text])
        });
    }
}

/// The files `which` says, deleted: their room is for what's read next (shrink).
fn drop_files(db: &mut Connection, which: &str, p: &[&dyn rusqlite::ToSql]) -> Sq<()> {
    let any: bool = db.query_row(&format!("select exists (select 1 from files where {which})"), p, |r| r.get(0))?;
    if !any {
        return Ok(());
    }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute_batch("delete from gone")?;
    tx.execute(&format!("insert into gone select id from files where {which}"), p)?;
    for d in DROP {
        tx.execute_batch(d)?;
    }
    tx.commit()
}
/// The file made as small as what's in it, where that's little and the rest is room (an old build's
/// files, deleted): written again, in no time. (Its room given back a page at a time, incremental_vacuum,
/// was 8 s of 350 MB.) Not while another run writes: the next one's to do.
fn shrink(db: &Connection) -> Sq<()> {
    let ask = |what: &str| db.query_row(&format!("pragma {what}"), [], |r| r.get::<_, i64>(0));
    let (all, room) = (ask("page_count")?, ask("freelist_count")?);
    if all - room > SMALL || room < SMALL {
        return Ok(());
    }
    db.busy_timeout(Duration::ZERO)?;
    if db.execute_batch("vacuum").is_ok() {
        let _ = db.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(()));
    }
    db.busy_timeout(BUSY)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// FURFLE_BUILD (#1466): a build and its names as pipeline.sh names them, or both said.
    #[test]
    fn a_build_said_not_the_live_one() {
        let b = |v| said_builds(Some(v));
        assert_eq!(b("planet-20261231a").unwrap(), Some(["planet-20261231a".into(), "planet-names-20261231a".into()]));
        assert_eq!(b("ontario-20261230b").unwrap(), Some(["ontario-20261230b".into(), "ontario-names-20261230b".into()]));
        assert_eq!(b(" planet-20261231a , planet-names-20261230a ").unwrap(), Some(["planet-20261231a".into(), "planet-names-20261230a".into()]));
        assert_eq!((b("").unwrap(), said_builds(None).unwrap()), (None, None));
        for v in ["planet", "../etc", "planet-2026,", "Planet-20261231a"] {
            assert!(b(v).is_err(), "{v}");
        }
    }

    /// What the cache gives, of ranges kept: a piece of one, over several, or none if any's missing.
    #[test]
    fn a_range_had_before_isnt_new() {
        let mut had = Had::default();
        assert_eq!(had.add("a", 10, 20), 10);
        assert_eq!(had.add("a", 10, 20), 0);
        assert_eq!(had.add("b", 10, 20), 10, "another file's");
        assert_eq!(had.add("a", 15, 25), 5);
        assert_eq!(had.add("a", 30, 40), 10);
        assert_eq!(had.add("a", 0, 50), 25, "round both");
        assert_eq!(had.add("a", 12, 48), 0);
        assert_eq!(had.add("a", 50, 60), 10, "right after");
        assert_eq!(had.0["a"], BTreeMap::from([(0, 60)]));
    }
    /// A long log is emptied once written, and one a run left is by the next; not a short one, nor
    /// while another reads it, which isn't waited for.
    #[test]
    fn a_long_log_is_emptied() {
        let dir = std::env::temp_dir().join(format!("furfle-cache-log-test-{}", std::process::id()));
        let open = || Cache { file: dir.join("sql.db"), limit: 1 << 30, live: None, db: Mutex::new(None) };
        let log = || std::fs::metadata(dir.join("sql.db-wal")).map_or(0, |m| m.len());
        let some = |name: &str, n: usize| [(name.to_string(), 0, vec![7u8; n], Some(n as u64))];
        let has = |c: &Cache, name: &str, n: u64| c.read(&[(0, name.into(), Some((0, n)))])[0].is_some();
        let c = open();
        c.keep(&some("a", 100_000));
        assert!(log() > 0);
        c.keep(&some("b", 6 << 20));
        assert_eq!(log(), 0);
        // (Another's read, begun before the next write: it goes on, and the log stays.)
        let other = Connection::open(dir.join("sql.db")).unwrap();
        other.execute_batch("begin; select count(*) from files").unwrap();
        let _: i64 = other.query_row("select count(*) from files", [], |r| r.get(0)).unwrap();
        let t = std::time::Instant::now();
        c.keep(&some("c", 6 << 20));
        assert!(log() > LOG && t.elapsed() < BUSY);
        assert!(has(&c, "c", 6 << 20));
        other.execute_batch("commit").unwrap();
        let next = open();
        assert!(has(&next, "a", 100_000) && has(&next, "b", 6 << 20) && has(&next, "c", 6 << 20));
        assert_eq!(log(), 0);
        drop((c, next, other));
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn the_cache_gives_what_was_kept() {
        let dir = std::env::temp_dir().join(format!("furfle-cache-test-{}", std::process::id()));
        let c = Cache { file: dir.join("sql.db"), limit: 1 << 20, live: None, db: Mutex::new(None) };
        let bytes: Vec<u8> = (0..60_000u32).map(|i| (i * 7 % 251) as u8).collect();
        // (Two that meet, one over their end, one apart from them; and a file whole.)
        let part = |a: usize, b: usize| ("f".to_string(), a as u64, bytes[a..b].to_vec(), Some(bytes.len() as u64));
        c.keep(&[part(0, 20_000), part(20_000, 30_000), part(25_000, 40_000), part(50_000, 60_000), ("g".into(), 0, bytes[..9].to_vec(), Some(9))]);
        let check = |spans: &[(u64, u64)], kept: &dyn Fn(u64, u64) -> bool| {
            let want: Vec<_> = spans.iter().enumerate().map(|(i, s)| (i, "f".to_string(), Some(*s))).collect();
            for (s, got) in spans.iter().zip(c.read(&want)) {
                assert!(got.as_deref() == kept(s.0, s.1).then(|| &bytes[s.0 as usize..s.1 as usize]), "{s:?}");
            }
        };
        // (Many of one range, out of order and more than once; over two and three; past what's kept.)
        let mut spans: Vec<(u64, u64)> = (0..500).map(|i| (i * 7919 % 60_000, (i * 7919 % 60_000 + i * 31 % 900).min(60_000))).collect();
        spans.extend([(0, 40_000), (19_999, 20_001), (15_000, 35_000), (39_000, 40_001), (45_000, 51_000), (50_000, 60_000), (5, 5), (5, 9), (5, 9)]);
        let within = |a: u64, b: u64| a == b || b <= 40_000 || a >= 50_000;
        check(&spans, &within);
        assert_eq!(c.read(&[(0, "g".into(), None), (1, "h".into(), None), (2, "h".into(), Some((0, 1)))]), [Some(bytes[..9].to_vec()), None, None]);
        // (Ranges in ranges, the longest first or in the middle: each place by the one that reaches furthest.)
        let nested = |a: usize, b: usize| ("n".to_string(), a as u64, bytes[a..b].to_vec(), None);
        c.keep(&[nested(100, 5_000), nested(200, 300), nested(200, 400), nested(4_000, 6_000), nested(4_500, 4_600), nested(5_999, 7_000), nested(7_001, 8_000)]);
        for (a, b, kept) in [(100, 7_000, true), (250, 350, true), (350, 4_999, true), (4_550, 6_500, true), (6_999, 7_001, false), (7_001, 8_000, true), (99, 200, false), (7_500, 8_001, false)] {
            assert!(c.read(&[(0, "n".into(), Some((a, b)))])[0].as_deref() == kept.then(|| &bytes[a as usize..b as usize]), "{a}-{b}");
        }
        // (A range whose bytes aren't as many as it says: not given, nor what needs some of it.)
        c.with(|db| db.execute("update bytes set data = x'00' where id = (select id from ranges where start = 20000)", [])).unwrap();
        check(&[(0, 20_000), (19_000, 21_000), (20_000, 20_010), (50_000, 50_010)], &|a, b| b <= 20_000 || a >= 50_000);
        drop(c);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The boundary file's pieces, which its pointer doesn't name: kept while it names their build.
    #[test]
    fn a_boundary_files_pieces_go_with_it() {
        let dir = std::env::temp_dir().join(format!("furfle-cache-pieces-test-{}", std::process::id()));
        let c = Cache { file: dir.join("sql.db"), limit: 1 << 20, live: None, db: Mutex::new(None) };
        let files = ["boundaries/boundaries-ab12.0.bin", "boundaries/boundaries-ab12.12.bin", "boundaries/boundaries-ab12.idx", "places/places-ab12.bin"];
        c.keep(&files.map(|f| (f.to_string(), 0, vec![1u8; 9], Some(9))));
        let has = || files.map(|f| c.read(&[(0, f.into(), Some((0, 9)))])[0].is_some());
        c.point(POINTERS[1], br#"{"fgb":"boundaries-ab12.fgb","idx":"boundaries-ab12.idx"}"#, "1");
        assert_eq!(has(), [true; 4]);
        c.point(POINTERS[1], br#"{"fgb":"boundaries-cd34.fgb","idx":"boundaries-cd34.idx"}"#, "2");
        assert_eq!(has(), [false, false, false, true]);
        drop(c);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Ranges of many pages: each want's bytes, but of one that's gone, or isn't as long as it
    /// says; and the same in the log, in the file, and once another run has made the file smaller.
    #[test]
    fn long_ranges_are_read_from_the_log_and_the_file() {
        let dir = std::env::temp_dir().join(format!("furfle-cache-long-test-{}", std::process::id()));
        let open = || Cache { file: dir.join("sql.db"), limit: 1 << 30, live: None, db: Mutex::new(None) };
        const N: usize = 300_000;
        let bytes: Vec<u8> = (0..N * 20).map(|i| (i * 7 % 251 + i / N) as u8).collect();
        let c = open();
        let keep = |c: &Cache, path: &str| c.keep(&bytes.chunks(N).enumerate().map(|(i, b)| (path.to_string(), (i * N) as u64, b.to_vec(), None)).collect::<Vec<_>>());
        // (Across ranges, parts of one, and in no order.)
        let spans: Vec<(usize, usize)> = (0..60).map(|i| (i * 37 % 60 * 90_000, i * 37 % 60 * 90_000 + 1 + i * 9_000)).collect();
        let want: Vec<_> = spans.iter().enumerate().map(|(i, s)| (i, "f".to_string(), Some((s.0 as u64, s.1 as u64)))).collect();
        let check = |c: &Cache, kept: &dyn Fn(usize, usize) -> bool| {
            for (s, got) in spans.iter().zip(c.read(&want)) {
                assert!(got.as_deref() == kept(s.0, s.1).then(|| &bytes[s.0..s.1]), "{s:?}");
            }
        };
        keep(&c, "a");
        c.with(|db| db.execute_batch("pragma wal_autocheckpoint = 0")).unwrap();
        keep(&c, "f");
        check(&c, &|_, _| true);
        c.with(|db| db.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(()))).unwrap();
        check(&c, &|_, _| true);
        // (Another run deletes the first file's: its pages are given back, and f's moved into them.)
        let size = || std::fs::metadata(dir.join("sql.db")).unwrap().len();
        let (next, had) = (open(), size());
        next.with(|db| drop_files(db, "path = 'a'", params![])).unwrap();
        next.with(|db| {
            let mut st = db.prepare("pragma incremental_vacuum")?;
            let mut pages = st.query([])?;
            while pages.next()?.is_some() {}
            Ok(())
        }).unwrap();
        next.with(|db| db.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(()))).unwrap();
        assert!(size() < had * 2 / 3);
        check(&c, &|_, _| true);
        c.with(|db| db.execute("update bytes set data = x'00' where id = (select id from ranges where start = ?)", [N as i64 * 3])).unwrap();
        next.with(|db| db.execute("delete from bytes where id = (select id from ranges where start = ?)", [N as i64 * 9])).unwrap();
        check(&c, &|a, b| (b <= N * 3 || a >= N * 4) && (b <= N * 9 || a >= N * 10));
        drop((c, next));
        std::fs::remove_dir_all(dir).unwrap();
    }
    /// An old build's files, once deleted, leave a small file: the next run's to do if another is
    /// writing, which isn't waited for; and one that has read it still can.
    #[test]
    fn a_file_with_little_left_in_it_is_made_small() {
        let dir = std::env::temp_dir().join(format!("furfle-cache-small-test-{}", std::process::id()));
        let of = |build: &str| Cache { file: dir.join("sql.db"), limit: 1 << 30, live: Some([build.into(), "names".into()]), db: Mutex::new(None) };
        let size = || std::fs::metadata(dir.join("sql.db")).unwrap().len();
        let some = |name: &str, n: usize| [(name.to_string(), 0, vec![7u8; n], Some(n as u64))];
        let has = |c: &Cache, name: &str, n: usize| c.read(&[(0, name.into(), Some((0, n as u64)))])[0].as_deref() == Some(&vec![7u8; n][..]);
        const OLD: usize = 24 << 20;
        let old = of("old");
        old.keep(&some("goblin/old/a", OLD));
        old.keep(&some("places/b", 100_000));
        assert!(has(&old, "goblin/old/a", OLD) && size() > OLD as u64);
        // (Two runs of the new build: the first has its files deleted, and then another writes.)
        let new = of("new");
        assert!(!has(&new, "goblin/old/a", OLD) && has(&new, "places/b", 100_000));
        assert!(size() < 1 << 20, "{}", size());
        assert!(!has(&old, "goblin/old/a", OLD) && has(&old, "places/b", 100_000));
        old.keep(&some("goblin/old/a", OLD));
        old.with(|db| drop_files(db, "path = 'goblin/old/a'", params![])).unwrap();
        old.with(|db| db.execute_batch("begin immediate")).unwrap();
        let (t, busy) = (std::time::Instant::now(), of("new"));
        assert!(has(&busy, "places/b", 100_000) && t.elapsed() < BUSY && size() > OLD as u64);
        old.with(|db| db.execute_batch("commit")).unwrap();
        let next = of("new");
        assert!(has(&next, "places/b", 100_000) && size() < 1 << 20);
        // (Much kept: left as long as it is.)
        next.keep(&some("goblin/new/a", OLD));
        next.keep(&some("goblin/new/b", OLD));
        next.with(|db| drop_files(db, "path = 'goblin/new/b'", params![])).unwrap();
        assert!(has(&of("new"), "goblin/new/a", OLD) && size() > 2 * OLD as u64);
        assert!(has(&busy, "goblin/new/a", OLD));
        drop((old, new, busy, next));
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn with_nothing_on_disk_what_a_run_reads_is_kept_in_memory() {
        let c = Cache { file: PathBuf::from(IN_MEMORY), limit: MEMORY, live: None, db: Mutex::new(None) };
        let bytes: Vec<u8> = (0..5_000u32).map(|i| (i % 251) as u8).collect();
        c.keep(&[("f".to_string(), 1_000, bytes[1_000..3_000].to_vec(), Some(bytes.len() as u64))]);
        let got = c.read(&[(0, "f".to_string(), Some((1_500, 2_500))), (1, "f".to_string(), Some((0, 100)))]);
        assert_eq!(got[0].as_deref(), Some(&bytes[1_500..2_500]));
        assert!(got[1].is_none(), "what wasn't read isn't there");
        assert!(!std::path::Path::new(IN_MEMORY).exists(), "no file made");
    }
}
