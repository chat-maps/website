// SPDX-License-Identifier: AGPL-3.0-only
//! A build's files over the network, and a cut's folder that keeps what's read of them: each range
//! where it is in the build's file. The files are sparse: what isn't read is a hole, no disk.
//! Resumable: each range written is noted in OUT/.cut-progress, a line apiece once it's in its file,
//! so a cut stopped part way, run again, reads what it has from the disk. Done, it goes:
//! region.json says the same.
use furfle_sql::{host::{Host, Want}, live, Res};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed}, Arc, Mutex};
use std::time::Duration;

const SITE: &str = "https://files.furfle.com/site";
/// Where the data is. (FURFLE_SITE: another server of the same files, for test/cuts.)
pub fn site() -> String {
    std::env::var("FURFLE_SITE").unwrap_or_else(|_| SITE.into())
}
pub const AT_ONCE: usize = 32;
/// Bytes between two ranges that are cheaper read than asked for apart; and the most read as one.
pub const GAP: u64 = 32768;
pub const RUN_MAX: u64 = 4 << 20;
const TRIES: u32 = 6;

/// Ranges of a file, sorted, none touching.
#[derive(Default, Clone)]
pub struct Ranges(pub BTreeMap<u64, u64>);
impl Ranges {
    pub fn add(&mut self, s: u64, n: u64) {
        let (mut s, mut e) = (s, s + n);
        while let Some((&a, &b)) = self.0.range(..=e).next_back().filter(|(_, &b)| b >= s) {
            (s, e) = (s.min(a), e.max(b));
            self.0.remove(&a);
        }
        self.0.insert(s, e);
    }
    pub fn has(&self, s: u64, n: u64) -> bool {
        self.0.range(..=s).next_back().is_some_and(|(_, &e)| s + n <= e)
    }
    /// Whether it has any of a range; and what of one it hasn't.
    pub fn meets(&self, s: u64, n: u64) -> bool {
        self.0.range(..s + n).next_back().is_some_and(|(_, &e)| e > s)
    }
    fn missing(&self, s: u64, n: u64) -> Vec<(u64, u64)> {
        let (mut at, mut out) = (s, Vec::new());
        let before = self.0.range(..s).next_back().into_iter();
        for (&a, &e) in before.chain(self.0.range(s..s + n)) {
            if a > at {
                out.push((at, a - at));
            }
            at = at.max(e);
        }
        if at < s + n {
            out.push((at, s + n - at));
        }
        out
    }
    pub fn bytes(&self) -> u64 {
        self.0.iter().map(|(s, e)| e - s).sum()
    }
    pub fn list(&self) -> Vec<[u64; 2]> {
        self.0.iter().map(|(s, e)| [*s, e - s]).collect()
    }
}

/// [start, bytes]s, sorted, those at most GAP apart one (at most `most`, if they're of one part).
pub fn runs(mut list: Vec<(u64, u64)>, most: u64, part: impl Fn(u64) -> usize) -> Vec<(u64, u64)> {
    list.retain(|r| r.1 > 0);
    list.sort_unstable();
    let mut out: Vec<(u64, u64)> = Vec::new();
    for (s, n) in list {
        match out.last_mut() {
            Some((a, len)) if s <= *a + *len + GAP && (s + n).max(*a + *len) - *a <= most && part(s) == part(*a) => *len = (*len).max(s + n - *a),
            _ => out.push((s, n)),
        }
    }
    out
}
/// Which part of a file in parts (their starts) has a byte.
pub fn part_at(starts: &[u64], at: u64) -> usize {
    starts.partition_point(|&s| s <= at).max(1) - 1
}
/// Ranges of a file in parts, each cut where its parts are: (part, start in it, bytes).
pub fn in_parts(starts: &[u64], (at, n): (u64, u64)) -> Vec<(usize, u64, u64)> {
    let (mut pos, mut out) = (at, Vec::new());
    while pos < at + n {
        let i = part_at(starts, pos);
        let stop = (at + n).min(starts.get(i + 1).copied().unwrap_or(u64::MAX));
        out.push((i, pos - starts[i], stop - pos));
        pos = stop;
    }
    out
}

/// Each done, AT_ONCE at a time; the first failure stops the rest.
pub fn each<T: Sync>(list: &[T], f: impl Fn(&T) -> Res<()> + Sync) -> Res<()> {
    let (next, failed) = (AtomicUsize::new(0), Mutex::new(None));
    std::thread::scope(|s| {
        for _ in 0..list.len().min(AT_ONCE) {
            s.spawn(|| while let Some(x) = list.get(next.fetch_add(1, Relaxed)) {
                if let Err(e) = f(x) {
                    next.store(list.len(), Relaxed);
                    failed.lock().unwrap().get_or_insert(e);
                }
            });
        }
    });
    failed.into_inner().unwrap().map_or(Ok(()), Err)
}

/// Where files are read from: the build's, its names', and the places' and outlines', which are their own.
pub struct Net {
    http: reqwest::blocking::Client,
    pub base: String,
    pub names: String,
    /// The requests made, and the bytes they answered, tries that failed too.
    requests: AtomicU64,
    bytes: AtomicU64,
}
impl Net {
    pub fn new(base: String, names: String) -> Res<Net> {
        // (Of each wait for more, as get reads a body piece by piece: a whole one may be slow.)
        let http = reqwest::blocking::Client::builder().user_agent(live::agent()).timeout(Duration::from_secs(30)).connect_timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
        Ok(Net { http, base, names, requests: AtomicU64::new(0), bytes: AtomicU64::new(0) })
    }
    /// The requests made so far, and the bytes read.
    pub fn spent(&self) -> (u64, u64) {
        (self.requests.load(Relaxed), self.bytes.load(Relaxed))
    }
    fn url(&self, file: &str) -> String {
        if file.starts_with("places/") || file.starts_with("boundaries/") {
            return format!("{}/{file}", site());
        }
        file.strip_prefix("names/").map_or_else(|| format!("{}/{file}", self.base), |f| format!("{}/{f}", self.names))
    }
    /// A file, or a range of it. A dropped connection, a stall, a 5xx or a 429, or a range answered
    /// whole, is asked for again, waiting 1 s, 2 s, 4 s... between.
    pub fn get(&self, file: &str, span: Option<(u64, u64)>) -> Res<Vec<u8>> {
        let url = self.url(file);
        let mut tries = 0;
        loop {
            let mut r = self.http.get(&url);
            if let Some((at, n)) = span {
                r = r.header("range", format!("bytes={at}-{}", at + n - 1));
            }
            self.requests.fetch_add(1, Relaxed);
            let said = r.send().map_err(|e| e.without_url().to_string()).and_then(|mut r| {
                let mut b = Vec::with_capacity(r.content_length().unwrap_or(0).min(1 << 26) as usize);
                let read = r.read_to_end(&mut b);
                self.bytes.fetch_add(b.len() as u64, Relaxed);
                read.map_err(|e| e.to_string())?;
                Ok((r.status().as_u16(), b))
            });
            let why = match said {
                Ok((200, b)) if span.is_none() => return Ok(b),
                Ok((206, b)) if span.is_some_and(|s| b.len() as u64 == s.1) => return Ok(b),
                Ok((206, b)) => format!("{} bytes, not the {} asked for", b.len(), span.map_or(0, |s| s.1)),
                Ok((200, _)) => "answered whole, not by range".into(),
                Ok((s, _)) if s >= 500 || s == 429 || s == 408 => format!("HTTP {s}"),
                Ok((s, _)) => return Err(format!("{url}: HTTP {s}")),
                Err(e) => e,
            };
            tries += 1;
            if tries >= TRIES {
                return Err(format!("{url}: {why}, {TRIES} times"));
            }
            eprintln!("\n{url}: {why}; again in {} s", 1 << (tries - 1));
            std::thread::sleep(Duration::from_secs(1 << (tries - 1)));
        }
    }
    pub fn json(&self, file: &str) -> Res<Value> {
        serde_json::from_slice(&self.get(file, None)?).map_err(|e| format!("{}: {e}", self.url(file)))
    }
}
impl Host for Net {
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        all(want, |w| self.get(&w.file, w.n.map(|n| (w.at, n as u64))))
    }
}
fn all(want: &[Want], read: impl Fn(&Want) -> Res<Vec<u8>> + Sync) -> Res<Vec<Vec<u8>>> {
    let got: Vec<Mutex<Vec<u8>>> = want.iter().map(|_| Mutex::default()).collect();
    each(&(0..want.len()).collect::<Vec<_>>(), |&i| {
        *got[i].lock().unwrap() = read(&want[i])?;
        Ok(())
    })?;
    Ok(got.into_iter().map(|b| b.into_inner().unwrap()).collect())
}

struct State {
    /// What was there, or has been written, and which of them whole.
    had: HashMap<String, Ranges>,
    whole: HashSet<String>,
    /// What this cut has.
    kept: BTreeMap<String, Ranges>,
    journal: File,
}
pub struct Folder {
    pub net: Net,
    pub out: PathBuf,
    files: Mutex<HashMap<String, Arc<File>>>,
    state: Mutex<State>,
}
impl Folder {
    /// guid: the build's own id. An error, if the folder's a cut of another.
    pub fn open(net: Net, out: &Path, guid: &Value) -> Res<Folder> {
        let fail = |e: std::io::Error| format!("{}: {e}", out.display());
        std::fs::create_dir_all(out).map_err(fail)?;
        let path = out.join(".cut-progress");
        let mut s = State { had: HashMap::new(), whole: HashSet::new(), kept: BTreeMap::new(), journal: File::options().append(true).create(true).open(&path).map_err(fail)? };
        let said = std::fs::read_to_string(&path).map_err(fail)?;
        let mine = |of: &Value, id: &Value| of.as_str() == Some(&net.base) && id == guid;
        let named = |url: &str| url.rsplit('/').next().unwrap_or(url).to_string();
        let other = |of: &Value| match of.as_str() {
            Some(of) if of != net.base => format!("{} has a cut of {}, and this is {}: remove it, cut to another folder, or go on with that one (FURFLE_BUILD={})", out.display(), named(of), named(&net.base), named(of)),
            _ => format!("{} has a cut of another build: remove it, or cut to another folder", out.display()),
        };
        if said.is_empty() {
            let done = std::fs::read(out.join("region.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
            if let Some(d) = done.as_ref().filter(|d| !mine(&d["of"], &d["source"]["guid"])) {
                let _ = std::fs::remove_file(&path);
                return Err(other(&d["of"]));
            }
            let mut lines = json!({ "of": net.base, "guid": guid }).to_string() + "\n";
            // (A cut done before: its ranges.)
            for (f, l) in done.iter().flat_map(|d| d["files"].as_object()).flatten() {
                for r in l.as_array().into_iter().flatten() {
                    if let (Some(a), Some(n)) = (r[0].as_u64(), r[1].as_u64()) {
                        s.had.entry(f.clone()).or_default().add(a, n);
                        lines += &(json!([f, a, n]).to_string() + "\n");
                    }
                }
            }
            s.journal.write_all(lines.as_bytes()).map_err(fail)?;
        } else {
            let mut lines = said.lines().map(|l| serde_json::from_str::<Value>(l).unwrap_or_default());
            let head = lines.next().unwrap_or_default();
            if !mine(&head["of"], &head["guid"]) {
                return Err(other(&head["of"]));
            }
            for l in lines {
                if let (Some(f), Some(a), Some(n)) = (l[0].as_str(), l[1].as_u64(), l[2].as_u64()) {
                    s.had.entry(f.into()).or_default().add(a, n);
                    if l[3] == true {
                        s.whole.insert(f.into());
                    }
                }
            }
            if !said.ends_with('\n') {
                s.journal.write_all(b"\n").map_err(fail)?;
            }
        }
        Ok(Folder { net, out: out.into(), files: Mutex::default(), state: Mutex::new(s) })
    }
    fn file(&self, name: &str) -> Res<Arc<File>> {
        let mut files = self.files.lock().unwrap();
        if let Some(f) = files.get(name) {
            return Ok(f.clone());
        }
        let path = self.out.join(name);
        let open = || {
            std::fs::create_dir_all(path.parent().unwrap_or(&self.out))?;
            File::options().read(true).write(true).create(true).truncate(false).open(&path)
        };
        let f = Arc::new(open().map_err(|e| format!("{}: {e}", path.display()))?);
        files.insert(name.into(), f.clone());
        Ok(f)
    }
    /// Bytes of a file of the build's, kept where they are in it. (What's there already stays as it
    /// is: a piece trimmed, among what's read with its neighbours.)
    pub fn keep(&self, file: &str, at: u64, b: &[u8], whole: bool) -> Res<()> {
        let n = b.len() as u64;
        let there = { let s = self.state.lock().unwrap(); s.had.get(file).is_some_and(|h| h.has(at, n)) && (!whole || s.whole.contains(file)) };
        if !there {
            let new = if whole { vec![(at, n)] } else { self.state.lock().unwrap().had.get(file).map_or_else(|| vec![(at, n)], |h| h.missing(at, n)) };
            for (a, n) in new {
                write_at(&*self.file(file)?, &b[(a - at) as usize..(a + n - at) as usize], a).map_err(|e| format!("{}/{file}: {e}", self.out.display()))?;
            }
        }
        let mut s = self.state.lock().unwrap();
        if !there {
            let line = if whole { json!([file, at, n, true]) } else { json!([file, at, n]) }.to_string() + "\n";
            s.journal.write_all(line.as_bytes()).map_err(|e| format!("{}: {e}", self.out.display()))?;
            s.had.entry(file.into()).or_default().add(at, n);
            if whole {
                s.whole.insert(file.into());
            }
        }
        s.kept.entry(file.into()).or_default().add(at, n);
        Ok(())
    }
    /// The same, over what's there: a run of them with some trimmed. Zeros are left as holes.
    pub fn replace(&self, file: &str, at: u64, b: &[u8]) -> Res<()> {
        const PAGE: u64 = 4096;
        let n = b.len() as u64;
        let had = self.state.lock().unwrap().had.get(file).is_some_and(|h| h.meets(at, n));
        let f = self.file(file)?;
        let (mut from, mut p, mut holes) = (at, at, Vec::<(u64, u64)>::new());
        while p < at + n {
            let next = ((p / PAGE + 1) * PAGE).min(at + n);
            // (Not the last page: the file's as long as its range.)
            if next < at + n && b[(p - at) as usize..(next - at) as usize].iter().all(|c| *c == 0) {
                write_at(&f, &b[(from - at) as usize..(p - at) as usize], from).map_err(|e| format!("{}/{file}: {e}", self.out.display()))?;
                from = next;
                match holes.last_mut() {
                    Some(h) if h.0 + h.1 == p => h.1 += next - p,
                    _ => holes.push((p, next - p)),
                }
            }
            p = next;
        }
        // (What was there goes from the disk; where a disk has no holes, zeros.)
        for (s, n) in holes.into_iter().filter(|_| had) {
            punch(&f, s, n).or_else(|_| write_at(&f, &b[(s - at) as usize..(s + n - at) as usize], s)).map_err(|e| format!("{}/{file}: {e}", self.out.display()))?;
        }
        write_at(&f, &b[(from - at) as usize..], from).map_err(|e| format!("{}/{file}: {e}", self.out.display()))?;
        let mut s = self.state.lock().unwrap();
        s.journal.write_all((json!([file, at, n]).to_string() + "\n").as_bytes()).map_err(|e| format!("{}: {e}", self.out.display()))?;
        s.had.entry(file.into()).or_default().add(at, n);
        s.kept.entry(file.into()).or_default().add(at, n);
        Ok(())
    }
    /// A range of a file: from the disk, if a run before had it.
    pub fn read(&self, file: &str, at: u64, n: u64) -> Res<Vec<u8>> {
        if self.state.lock().unwrap().had.get(file).is_some_and(|h| h.has(at, n)) {
            return self.from_disk(file, at, n);
        }
        self.net.get(file, Some((at, n)))
    }
    /// The same, kept.
    pub fn range(&self, file: &str, at: u64, n: u64) -> Res<Vec<u8>> {
        let b = self.read(file, at, n)?;
        self.keep(file, at, &b, false)?;
        Ok(b)
    }
    /// All of a file, kept.
    pub fn whole(&self, file: &str) -> Res<Vec<u8>> {
        let there = { let s = self.state.lock().unwrap(); s.whole.contains(file).then(|| s.had[file].bytes()) };
        let b = match there {
            Some(n) => self.from_disk(file, 0, n)?,
            None => self.net.get(file, None)?,
        };
        self.keep(file, 0, &b, true)?;
        Ok(b)
    }
    fn from_disk(&self, file: &str, at: u64, n: u64) -> Res<Vec<u8>> {
        let mut b = vec![0; n as usize];
        read_at(&*self.file(file)?, &mut b, at).map_err(|e| format!("{}/{file}: {e}", self.out.display()))?;
        Ok(b)
    }
    /// A file made here, whole.
    pub fn made(&self, file: &str) -> Res<()> {
        let path = self.out.join(file);
        let n = std::fs::metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?.len();
        // (One of a run before it, longer: it alone.)
        let mut r = Ranges::default();
        r.add(0, n);
        self.state.lock().unwrap().kept.insert(file.into(), r);
        Ok(())
    }
    pub fn kept(&self) -> BTreeMap<String, Ranges> {
        self.state.lock().unwrap().kept.clone()
    }
    pub fn done(&self) {
        let _ = std::fs::remove_file(self.out.join(".cut-progress"));
    }
}
impl Host for Folder {
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        all(want, |w| w.n.map_or_else(|| self.whole(&w.file), |n| self.range(&w.file, w.at, n as u64)))
    }
}

#[cfg(unix)]
fn write_at(f: &File, b: &[u8], at: u64) -> std::io::Result<()> {
    std::os::unix::fs::FileExt::write_all_at(f, b, at)
}
#[cfg(unix)]
fn read_at(f: &File, b: &mut [u8], at: u64) -> std::io::Result<()> {
    std::os::unix::fs::FileExt::read_exact_at(f, b, at)
}

/// Whole pages of a file made a hole, of zeros and no disk.
#[cfg(target_os = "linux")]
fn punch(f: &File, at: u64, n: u64) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let done = unsafe { libc::fallocate(f.as_raw_fd(), libc::FALLOC_FL_PUNCH_HOLE | libc::FALLOC_FL_KEEP_SIZE, at as _, n as _) };
    if done == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}
#[cfg(target_vendor = "apple")]
fn punch(f: &File, at: u64, n: u64) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let hole = libc::fpunchhole_t { fp_flags: 0, reserved: 0, fp_offset: at as _, fp_length: n as _ };
    let done = unsafe { libc::fcntl(f.as_raw_fd(), libc::F_PUNCHHOLE, &hole) };
    if done == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}
#[cfg(not(any(target_os = "linux", target_vendor = "apple")))]
fn punch(_: &File, _: u64, _: u64) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

/// What a folder takes on the disk, as du says it: its files' holes take none.
pub fn on_disk(path: &Path) -> std::io::Result<u64> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::symlink_metadata(path)?;
    let inside = if m.is_dir() { std::fs::read_dir(path)?.map(|f| on_disk(&f?.path())).sum::<std::io::Result<u64>>()? } else { 0 };
    Ok(m.blocks() * 512 + inside)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_trimmed_takes_no_disk_though_it_was_there() {
        let out = std::env::temp_dir().join(format!("furfle-holes-{}", std::process::id()));
        let to = Folder::open(Net::new("b".into(), "n".into()).unwrap(), &out, &json!("g")).unwrap();
        // (From part way into a page, as pieces are.)
        let (at, mut b) = (100, vec![7; 400_000]);
        to.keep("f", 0, &[1; 100], false).unwrap();
        to.keep("f", at, &b, false).unwrap();
        let was = on_disk(&out.join("f")).unwrap();
        b[10_000..390_000].fill(0);
        to.replace("f", at, &b).unwrap();
        assert!(on_disk(&out.join("f")).unwrap() + 300_000 < was);
        let now = std::fs::read(out.join("f")).unwrap();
        assert!(now[..100] == [1; 100] && now[100..] == b);
        std::fs::remove_dir_all(&out).unwrap();
    }

    #[test]
    fn ranges_that_overlap_or_touch_are_one() {
        let mut r = Ranges::default();
        for (s, n) in [(10, 5), (0, 4), (4, 2), (12, 10), (30, 1)] {
            r.add(s, n);
        }
        assert_eq!(r.list(), [[0, 6], [10, 12], [30, 1]]);
        assert!(r.has(11, 11) && r.has(0, 6) && !r.has(5, 2) && !r.has(8, 1));
        assert_eq!(r.bytes(), 19);
        r.add(3, 40);
        assert_eq!(r.list(), [[0, 43]]);
    }
    #[test]
    fn neighbours_are_read_as_one_and_a_run_ends_with_its_part() {
        assert_eq!(runs(vec![(50_000, 10), (0, 100), (200, 0), (20_000, 5)], u64::MAX, |_| 0), [(0, 50_010)]);
        assert_eq!(runs(vec![(0, 100), (40_000, 1)], u64::MAX, |_| 0), [(0, 100), (40_000, 1)]);
        assert_eq!(runs(vec![(0, 100), (100, 100)], 150, |_| 0).len(), 2);
        assert_eq!(runs(vec![(0, 100), (100, 100)], 1000, |x| part_at(&[0, 100], x)).len(), 2);
        assert_eq!(in_parts(&[0, 100, 200], (50, 200)), [(0, 50, 50), (1, 0, 100), (2, 0, 50)]);
    }
}
