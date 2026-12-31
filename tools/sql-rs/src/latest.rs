// SPDX-License-Identifier: AGPL-3.0-only
//! The latest (#640): a full build, and over it a layer: a small build of what's changed since
//! (goblin-rs layer). pois is then the rows of both, each read by an engine of its own, whose caches and
//! places in files aren't the other's. What the layer replaces isn't a row of the full build's (Hide:
//! passed over where its blocks are decoded, so that a limit or a count is of what's left), and
//! where an index counts it unread, the layer's old/ says how many of those to take away.
//!
//! A layer's folder: a build's files; hide.bin, what it replaces (Hide; goblin-rs layer's OUT.gob.hide.bin);
//! and old/, a build of those as they were (of its OUT.gob.was).
use crate::host::{Host, Want};
use crate::table::{Cursor, Engine, Pois};
use crate::tiles::{By, Data};
use crate::vtab::{Ctx, Table, Value};
use crate::Res;
use rusqlite::ffi;
use std::ffi::{c_int, CStr};
use std::sync::{atomic::{AtomicU64, Ordering::Relaxed}, Arc, Mutex};

/// What of a build isn't to be seen: a layer's hide.bin, read whole (a day of the planet's edits is under 1 MB).
/// zstd'd: each feature's key, in order, as its gap from the one before; varints.
#[derive(Default)]
pub struct Hide {
    ids: Vec<u64>,
    /// A bit for each by its hash, 8 or more for each there is: most aren't there, which this mostly tells.
    bits: Vec<u64>,
}
pub fn key(t: u8, id: i64) -> u64 {
    (t as u64) << 60 | id as u64
}
impl Hide {
    pub fn read(host: &dyn Host) -> Res<Hide> {
        let bad = || "hide.bin: not as it should be".to_string();
        let raw = zstd::decode_all(&host.read("hide.bin", 0, None)?[..]).map_err(|_| bad())?;
        let mut at = 0u64;
        Ok(Hide::of(crate::edited::varints(&raw).ok_or_else(bad)?.into_iter().map(|g| { at = at.wrapping_add(g); at }).collect()))
    }
    /// (In order.)
    fn of(ids: Vec<u64>) -> Hide {
        let mut h = Hide { bits: if ids.is_empty() { Vec::new() } else { vec![0; (ids.len() / 8 + 1).next_power_of_two()] }, ids };
        for i in 0..h.ids.len() {
            let (w, b) = h.bit(h.ids[i]);
            h.bits[w] |= b;
        }
        h
    }
    #[inline]
    fn bit(&self, k: u64) -> (usize, u64) {
        let h = k.wrapping_mul(0x9e37_79b9_7f4a_7c15);
        ((h >> 32) as usize & (self.bits.len() - 1), 1 << (h >> 26 & 63))
    }
    #[inline]
    pub fn has(&self, t: u8, id: i64) -> bool {
        if self.bits.is_empty() {
            return false;
        }
        let k = key(t, id);
        let (w, b) = self.bit(k);
        self.bits[w] & b != 0 && self.ids.binary_search(&k).is_ok()
    }
    pub fn any(&self) -> bool {
        !self.ids.is_empty()
    }
}

/// Two things that read, at once: neither waits for the other's. (Not on rayon's threads, host.rs. WASM
/// has no threads: there, one after the other.) The first's error, if both have one.
pub fn both<A, B: Send>(a: impl FnOnce() -> Res<A>, b: impl FnOnce() -> Res<B> + Send) -> Res<(A, B)> {
    if cfg!(target_arch = "wasm32") {
        return Ok((a()?, b()?));
    }
    let (a, b) = std::thread::scope(|s| {
        let b = s.spawn(b);
        (a(), b.join().unwrap_or_else(|_| Err("the engine failed: a bug, or data it can't read".into())))
    });
    Ok((a?, b?))
}
/// Whether the layer's part of a read is worth a thread: not of files on a disk here; and a join's inner table is asked for again and
/// again, mostly of what's in hand, which is sooner done than a thread's begun.
#[derive(Default)]
pub struct Pace {
    local: bool,
    /// How long the layer's part last took, in microseconds, + 1 (0: none yet).
    last: AtomicU64,
}
impl Pace {
    const WORTH: u64 = 1000;
    pub fn both(&self, a: impl FnOnce() -> Res<()>, b: impl FnOnce() -> Res<()> + Send) -> Res<()> {
        // (WASM: no clock here, nor a thread to time.)
        if self.local || cfg!(target_arch = "wasm32") {
            a()?;
            return b();
        }
        let b = || {
            let t = std::time::Instant::now();
            let got = b();
            self.last.store(t.elapsed().as_micros() as u64 + 1, Relaxed);
            got
        };
        if (1..=Self::WORTH).contains(&self.last.load(Relaxed)) {
            a()?;
            return b();
        }
        both(a, b).map(drop)
    }
    pub fn starts(&self) {
        self.last.store(0, Relaxed);
    }
}
/// What a full build's engine has of the layer over it.
pub struct Late {
    pub new: &'static Engine,
    /// What it replaces, as it was (old/).
    pub was: &'static Engine,
    pub pace: Pace,
    /// Held while an outline's read.
    pub outline: Mutex<()>,
    host: Arc<dyn Host>,
}
impl Late {
    pub fn new(new: &'static Engine, host: Arc<dyn Host>) -> Late {
        Late { new, was: Box::leak(Box::new(Engine::new(Arc::new(In(host.clone(), "old/"))))), pace: Pace { local: host.local(), ..Pace::default() }, host, outline: Mutex::default() }
    }
    pub fn begins(&self) {
        self.host.begins();
    }
    pub fn spent(&self) -> Option<crate::host::Spent> {
        self.host.spent()
    }
    /// The full build's data, without what's replaced.
    pub fn over(&self, open: impl FnOnce() -> Res<Data>) -> Res<Data> {
        let (mut d, (hide, _)) = both(open, || both(|| Hide::read(&*self.host), || self.was.data()))?;
        (d.hide, d.old) = (hide, Some(self.was));
        Ok(d)
    }
}
/// A folder of a host's.
struct In(Arc<dyn Host>, &'static str);
impl Host for In {
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        self.0.read_all(&want.iter().map(|w| Want { file: format!("{}{}", self.1, w.file), ..w.clone() }).collect::<Vec<_>>())
    }
    fn local(&self) -> bool {
        self.0.local()
    }
}

/// pois, of both.
#[derive(Clone, Copy)]
pub struct Latest;
#[derive(Default)]
pub struct Two {
    /// The full build's, and the layer's.
    of: [Cursor; 2],
    /// Which one's row it's at.
    at: usize,
    /// The order they're each in, most first, if SQLite was told they are.
    by: Option<By>,
    /// What each one's row has of that, once asked.
    most: [Option<Option<f64>>; 2],
}
fn engines(e: &'static Engine) -> [&'static Engine; 2] {
    [e, e.late.get().map_or(e, |l| l.new)]
}
impl Two {
    /// To whichever's row is next.
    fn settle(&mut self, e: &'static Engine) -> Res<()> {
        let left = [0, 1].map(|i| !Pois.eof(&self.of[i]));
        self.at = match (left, self.by) {
            ([false, _], _) => 1,
            ([_, false], _) | (_, None) => 0,
            (_, Some(by)) => {
                for (i, e) in engines(e).into_iter().enumerate() {
                    if self.most[i].is_none() {
                        self.most[i] = Some(self.of[i].most(e, by)?);
                    }
                }
                // (None: as a null, after them all.)
                let [a, b] = self.most.map(|m| m.flatten().unwrap_or(f64::NEG_INFINITY));
                (b > a) as usize
            }
        };
        Ok(())
    }
}
impl Table for Latest {
    type Cursor = Two;
    fn name(self) -> &'static CStr {
        Pois.name()
    }
    fn schema(self) -> &'static CStr {
        Pois.schema()
    }
    /// (Not what shares a node with a row: that may be the other build's.)
    fn takes(self, op: c_int) -> bool {
        op != crate::vtab::SHARES && Pois.takes(op)
    }
    fn folds(self) -> bool {
        Pois.folds()
    }
    unsafe fn plan(self, e: &'static Engine, info: *mut ffi::sqlite3_index_info) -> String {
        Pois.plan(e, info)
    }
    unsafe fn filter(self, e: &'static Engine, c: &mut Two, num: c_int, plan: &[u8], args: &[Value]) -> Res<()> {
        *c = Two { by: crate::table::order_of(num), ..Two::default() };
        let of = engines(e);
        of[1].as_asked(e);
        let sought = crate::table::sought(plan, args);
        let [full, late] = &mut c.of;
        let s = sought.clone();
        e.late.get().map_or(&Pace::default(), |l| &l.pace).both(|| crate::table::seek(of[0], full, num, s), || crate::table::seek(of[1], late, num, sought))?;
        c.settle(e)
    }
    fn next(self, e: &'static Engine, c: &mut Two) -> Res<()> {
        c.most[c.at] = None;
        Pois.next(engines(e)[c.at], &mut c.of[c.at])?;
        c.settle(e)
    }
    fn eof(self, c: &Two) -> bool {
        Pois.eof(&c.of[c.at])
    }
    fn rowid(self, c: &Two) -> i64 {
        Pois.rowid(&c.of[c.at])
    }
    fn stands_for(self, c: &Two) -> u64 {
        Pois.stands_for(&c.of[c.at])
    }
    unsafe fn column(self, e: &'static Engine, c: &mut Two, ctx: Ctx, col: c_int) -> Res<()> {
        Pois.column(engines(e)[c.at], &mut c.of[c.at], ctx, col)
    }
}

impl Engine {
    /// A layer's engine: asked as the full build's is.
    fn as_asked(&self, e: &Engine) {
        for (to, from) in [(&self.counts, &e.counts), (&self.alike, &e.alike), (&self.givens, &e.givens)] {
            to.store(from.load(Relaxed), Relaxed);
        }
        self.brief.store(e.brief.load(Relaxed), Relaxed);
        self.keys(e.keys_now().to_vec());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Files(Vec<(&'static str, Vec<u8>)>, std::sync::atomic::AtomicUsize);
    impl Host for Files {
        fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
            self.1.fetch_add(want.len(), Relaxed);
            want.iter().map(|w| {
                let b = &self.0.iter().find(|f| f.0 == w.file).ok_or("no such file")?.1;
                Ok(b[w.at as usize..w.n.map_or(b.len(), |n| w.at as usize + n)].to_vec())
            }).collect()
        }
    }
    #[test]
    fn what_a_layer_replaces() {
        let ids: Vec<u64> = (0..3000u64).map(|i| i * 7).chain((0..3000).map(|i| key(1, 5 + i * 3))).chain([key(2, 9), key(2, 1 << 40)]).collect();
        let (mut raw, mut last) = (Vec::new(), 0);
        for k in &ids {
            let mut g = k - last;
            last = *k;
            while g > 127 { raw.push(g as u8 | 128); g >>= 7 }
            raw.push(g as u8);
        }
        let read = |b: Vec<u8>| Hide::read(&Files(vec![("hide.bin", b)], Default::default()));
        let h = read(zstd::bulk::compress(&raw, 3).unwrap()).unwrap();
        assert!(h.any() && ids.iter().all(|k| h.has((k >> 60) as u8, (k & ((1 << 60) - 1)) as i64)));
        assert!((0..20_000).all(|i| h.has(0, i) == (i % 7 == 0 && i < 21_000) && h.has(1, i) == (i >= 5 && i < 9005 && (i - 5) % 3 == 0) && h.has(2, i) == (i == 9)));
        // (None at all; and one that can't be read is an error, not none.)
        let none = read(zstd::bulk::compress(&[], 3).unwrap()).unwrap();
        assert!(!none.any() && !none.has(0, 0) && !Hide::default().has(0, 5));
        assert!(read(vec![1, 2, 3]).is_err());
    }
}
