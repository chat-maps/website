// SPDX-License-Identifier: AGPL-3.0-only
//! What the engine asks of whatever it runs in: a file's bytes. So the same engine can run in a
//! page's worker, with reads of its own. Here: a region's cut (tools/goblin/region.mjs) on disk.
use crate::Res;
use std::collections::HashMap;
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
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>>;

    fn read(&self, file: &str, at: u64, n: Option<usize>) -> Res<Vec<u8>> {
        Ok(self.read_all(&[Want { file: file.into(), at, n }])?.remove(0))
    }
    /// What it has read: bytes from the network, and from its cache.
    fn spent(&self) -> Option<(u64, u64)> {
        None
    }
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

pub struct Cut {
    dir: String,
    /// The ranges the cut has of each file: the rest of it is a hole, which reads as zeros.
    have: HashMap<String, Vec<(u64, u64)>>,
}
impl Cut {
    pub fn open(dir: &str) -> Res<Cut> {
        #[derive(serde::Deserialize)]
        struct Region {
            files: HashMap<String, Vec<(u64, u64)>>,
        }
        let f = format!("{dir}/region.json");
        let b = std::fs::read(&f).map_err(|e| format!("{dir}: not a region's cut (region.json: {e})"))?;
        let r: Region = serde_json::from_slice(&b).map_err(|e| format!("{f}: {e}"))?;
        Ok(Cut { dir: dir.into(), have: r.files })
    }
}
impl Host for Cut {
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        use rayon::prelude::*;
        want.par_iter().map(|w| self.one(&w.file, w.at, w.n)).collect()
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
}
