// SPDX-License-Identifier: AGPL-3.0-only
//! What the engine asks of whatever it runs in: a file's bytes. So the same engine can run in a
//! page's worker, with reads of its own. Here: a region's cut (tools/goblin/region.mjs) on disk.
use crate::Res;
use std::collections::HashMap;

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
