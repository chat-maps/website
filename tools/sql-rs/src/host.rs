// SPDX-License-Identifier: AGPL-3.0-only
//! What the engine asks of whatever it runs in: a file's bytes. So the same engine can run in a
//! page's worker, with reads of its own. Here: a region's cut (tools/furfle) on disk.
use crate::Res;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::{Mutex, OnceLock};

/// A file, and which of its bytes: `n` from `at`, or (None) all of it.
#[derive(Clone, Debug)]
pub struct Want {
    pub file: String,
    pub at: u64,
    pub n: Option<usize>,
}

pub trait Host: Send + Sync {
    /// Each one's bytes, in order: asked for together, so that a host far from them can be too.
    /// (Never on rayon's threads: locks that they wait for are held over this, #1194.)
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>>;

    fn read(&self, file: &str, at: u64, n: Option<usize>) -> Res<Vec<u8>> {
        Ok(self.read_all(&[Want { file: file.into(), at, n }])?.remove(0))
    }
    /// Whether its files are on a disk here: a read costs little.
    fn local(&self) -> bool {
        false
    }
    /// The most a query may read from the network, if it has a most (a region's cut doesn't).
    fn budget(&self) -> Option<u64> {
        None
    }
    /// A new most, for the queries after: false if it has none to change.
    fn set_budget(&self, _bytes: u64) -> bool {
        false
    }
    /// A query begins: what's read, and its budget, are from here on.
    fn begins(&self) {}
    /// The name of the build it reads, if it knows (a region's cut says its own).
    fn build(&self) -> Option<String> {
        None
    }
    /// What it has read: from the network, and from its cache.
    fn spent(&self) -> Option<Spent> {
        None
    }
}

/// What a query has read: bytes from the network and the requests that took (each try, and
/// each pointer's check that it's the same), and bytes from the disk (the cache, or a cut) and the reads
/// that took. Each piece once, for where it first came from.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Spent {
    pub bytes: u64,
    pub requests: u64,
    pub kept: u64,
    pub kept_reads: u64,
}

/// What's read once, at the first asking, by whoever asks first: the others wait. A failure
/// isn't kept (a query stopped, or over its budget, isn't the next one's error).
pub struct Once<T>(OnceLock<T>, Mutex<()>);
impl<T> Default for Once<T> {
    fn default() -> Self {
        Once(OnceLock::new(), Mutex::new(()))
    }
}
impl<T> Once<T> {
    pub fn has(&self) -> bool {
        self.0.get().is_some()
    }
    /// It, if it's been read.
    pub fn had(&self) -> Option<&T> {
        self.0.get()
    }
    pub fn get(&self, make: impl FnOnce() -> Res<T>) -> Res<&T> {
        if let Some(v) = self.0.get() {
            return Ok(v);
        }
        let _one = self.1.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(v) = self.0.get() {
            return Ok(v);
        }
        let v = make()?;
        Ok(self.0.get_or_init(|| v))
    }
}

/// (What a cut says of bytes it hasn't.)
pub const NOT_IN_CUT: &str = "aren't in the region's cut";

/// How much of a cut one thread reads before another's worth beginning: bytes.
const ALONE: usize = 1 << 18;

pub struct Cut {
    dir: String,
    /// The ranges the cut has of each file: the rest of it is a hole, which reads as zeros.
    have: HashMap<String, Vec<(u64, u64)>>,
    /// What a query has read of it, as the live site's would be asked for (#1331): ranges near
    /// each other (live.rs GAP) as one request, and its bytes those between too.
    read: std::sync::atomic::AtomicU64,
    asked: std::sync::atomic::AtomicU64,
}
impl Cut {
    /// A layer's folder, which may have only what it hides.
    pub fn layer(dir: &str) -> Cut {
        Cut { dir: dir.into(), have: HashMap::new(), read: Default::default(), asked: Default::default() }
    }
    pub fn open(dir: &str) -> Res<Cut> {
        #[derive(serde::Deserialize)]
        struct Region {
            files: HashMap<String, Vec<(u64, u64)>>,
        }
        let f = format!("{dir}/region.json");
        // (A whole build's folder: it has all of each file.)
        if !std::path::Path::new(&f).exists() && std::path::Path::new(&format!("{dir}/index.json")).exists() {
            return Ok(Cut { dir: dir.into(), have: HashMap::new(), read: Default::default(), asked: Default::default() });
        }
        let b = std::fs::read(&f).map_err(|e| format!("{dir}: not a region's cut (region.json: {e})"))?;
        let r: Region = serde_json::from_slice(&b).map_err(|e| format!("{f}: {e}"))?;
        Ok(Cut { dir: dir.into(), have: r.files, read: Default::default(), asked: Default::default() })
    }
}
impl Host for Cut {
    fn local(&self) -> bool {
        true
    }
    fn begins(&self) {
        self.read.store(0, Relaxed);
        self.asked.store(0, Relaxed);
    }
    fn spent(&self) -> Option<Spent> {
        // (From the disk, none of it from the network.)
        Some(Spent { bytes: 0, requests: 0, kept: self.read.load(Relaxed), kept_reads: self.asked.load(Relaxed) })
    }
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        {
            const GAP: u64 = 32768;
            let mut ranges: Vec<(&str, u64, u64)> = want.iter().map(|w| (w.file.as_str(), w.at, w.at + w.n.map_or(0, |n| n as u64))).collect();
            ranges.sort_unstable();
            let mut last: Option<(&str, u64, u64)> = None;
            for r in ranges {
                match &mut last {
                    Some(l) if l.0 == r.0 && r.1 <= l.2 + GAP => l.2 = l.2.max(r.2),
                    _ => {
                        if let Some(l) = last.take() {
                            self.read.fetch_add(l.2 - l.1, Relaxed);
                            self.asked.fetch_add(1, Relaxed);
                        }
                        last = Some(r);
                    }
                }
            }
            if let Some(l) = last {
                self.read.fetch_add(l.2 - l.1, Relaxed);
                self.asked.fetch_add(1, Relaxed);
            }
        }
        let one = |w: &Want| self.one(&w.file, w.at, w.n);
        // (Little to read: sooner done than a thread's begun.)
        let bytes: usize = want.iter().map(|w| w.n.unwrap_or(ALONE / 8)).sum();
        let threads = (bytes / ALONE + 1).min(want.len()).min(std::thread::available_parallelism().map_or(1, |n| n.get()));
        if threads < 2 {
            return want.iter().map(one).collect();
        }
        let next = AtomicUsize::new(0);
        let some = || std::iter::from_fn(|| { let i = next.fetch_add(1, Relaxed); want.get(i).map(|w| (i, one(w))) }).collect::<Vec<_>>();
        let mut got = std::thread::scope(|s| {
            let others: Vec<_> = (1..threads).map(|_| s.spawn(some)).collect();
            let mut got = some();
            for o in others {
                got.extend(o.join().map_err(|_| "a read of the cut failed".to_string())?);
            }
            Res::Ok(got)
        })?;
        got.sort_unstable_by_key(|g| g.0);
        got.into_iter().map(|g| g.1).collect()
    }
}
impl Cut {
    fn one(&self, file: &str, at: u64, n: Option<usize>) -> Res<Vec<u8>> {
        let path = format!("{}/{file}", self.dir);
        let fail = |e: std::io::Error| format!("{path}: {e}");
        let Some(n) = n else { return std::fs::read(&path).map_err(fail) };
        if let Some(have) = self.have.get(file) {
            if !have.iter().any(|&(s, l)| s <= at && at + n as u64 <= s + l) {
                return Err(format!("{file}: bytes {at} to {} {NOT_IN_CUT}", at + n as u64));
            }
        }
        let mut b = vec![0; n];
        let f = std::fs::File::open(&path).map_err(fail)?;
        #[cfg(unix)]
        std::os::unix::fs::FileExt::read_exact_at(&f, &mut b, at).map_err(fail)?;
        #[cfg(not(unix))]
        {
            use std::io::{Read, Seek, SeekFrom};
            let mut f = f;
            f.seek(SeekFrom::Start(at)).and_then(|_| f.read_exact(&mut b)).map_err(fail)?;
        }
        Ok(b)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failure_is_not_kept_and_what_worked_is() {
        let once = Once::default();
        assert_eq!(once.get(|| Err("stopped".into())), Err("stopped".into()));
        assert_eq!(once.get(|| Ok(1)), Ok(&1));
        assert_eq!(once.get(|| Err("not asked again".into())), Ok(&1));
    }

    #[test]
    fn a_cut_reads_nothing_from_the_network() {
        let dir = std::env::temp_dir().join(format!("furfle-read-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a"), [0; 1000]).unwrap();
        let cut = Cut::layer(dir.to_str().unwrap());
        cut.read_all(&[Want { file: "a".into(), at: 0, n: Some(1000) }]).unwrap();
        assert_eq!(cut.spent(), Some(Spent { bytes: 0, requests: 0, kept: 1000, kept_reads: 1 }));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Whoever reads may hold a lock that all of rayon's threads wait for (#1194).
    #[test]
    fn a_cut_is_read_with_all_of_rayons_threads_waiting() {
        let dir = std::env::temp_dir().join(format!("furfle-cut-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bytes: Vec<u8> = (0..1 << 21).map(|i| (i % 251) as u8).collect();
        std::fs::write(dir.join("a"), &bytes).unwrap();
        std::fs::write(dir.join("region.json"), r#"{"files":{"a":[[0,2097152]]}}"#).unwrap();
        let cut = Cut::open(dir.to_str().unwrap()).unwrap();
        let lock = std::sync::Arc::new(Mutex::new(()));
        let held = lock.lock().unwrap();
        for _ in 0..rayon::current_num_threads() {
            let lock = lock.clone();
            rayon::spawn(move || drop(lock.lock()));
        }
        let (tell, told) = std::sync::mpsc::channel();
        let want: Vec<Want> = (0..32).map(|i| Want { file: "a".into(), at: i << 16, n: Some(1 << 16) }).collect();
        let reader = std::thread::spawn(move || tell.send(cut.read_all(&want)));
        let got = told.recv_timeout(std::time::Duration::from_secs(10));
        drop(held);
        let _ = reader.join();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(got.expect("it waited for them").unwrap().concat(), bytes);
    }
}
