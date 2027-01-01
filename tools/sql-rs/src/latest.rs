// SPDX-License-Identifier: AGPL-3.0-only
//! The latest (#640): a full build, and over it a layer: a small build of what's changed since
//! (goblin-rs layer); and maybe more, each over those before. pois is then the rows of them all, each read by an engine of its own, whose
//! caches and places in files aren't the others'. What a layer replaces isn't a row of those it's over (Hide:
//! passed over where its blocks are decoded, so that a limit or a count is of what's left), and
//! where an index counts it unread, the layer's old/ says how many of those to take away.
//!
//! A layer's folder: a build's files; hide.bin, what it replaces (Hide; goblin-rs layer's OUT.gob.hide.bin);
//! and old/, a build of those as they were (of its OUT.gob.was). One over another layer has that one's too, in old.1/.
use crate::host::{Host, Want};
use crate::table::{Cursor, Engine, Pois};
use crate::tiles::{By, Data};
use crate::together;
use crate::vtab::{Ctx, Table, Value};
use crate::Res;
use rusqlite::ffi;
use std::collections::{HashMap, VecDeque};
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
    /// A layer's, in order.
    fn read(host: &dyn Host) -> Res<Vec<u64>> {
        let bad = || "hide.bin: not as it should be".to_string();
        let raw = zstd::decode_all(&host.read("hide.bin", 0, None)?[..]).map_err(|_| bad())?;
        let mut at = 0u64;
        Ok(crate::edited::varints(&raw).ok_or_else(bad)?.into_iter().map(|g| { at = at.wrapping_add(g); at }).collect())
    }
    /// Of all of these, each in order.
    fn of(mut each: Vec<Vec<u64>>) -> Hide {
        // (The short ones first: a day's is most of them.)
        each.sort_by_key(Vec::len);
        let ids = each.into_iter().reduce(|a, b| merged(&a, b)).unwrap_or_default();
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
/// Both, in order, each once. (a: the shorter.)
fn merged(a: &[u64], b: Vec<u64>) -> Vec<u64> {
    if a.is_empty() {
        return b;
    }
    let (mut out, mut from) = (Vec::with_capacity(a.len() + b.len()), 0);
    for &k in a {
        let to = from + b[from..].partition_point(|&x| x < k);
        out.extend_from_slice(&b[from..to]);
        out.push(k);
        from = to + (b.get(to) == Some(&k)) as usize;
    }
    out.extend_from_slice(&b[from..]);
    out
}

/// Two things that read, at once: neither waits for the other's. (Not on rayon's threads, host.rs. WASM
/// has no threads: there, each may be run again, together.rs.) The first's error, if both have one.
pub fn both<A, B: Send>(mut a: impl FnMut() -> Res<A>, mut b: impl FnMut() -> Res<B> + Send) -> Res<(A, B)> {
    if together::on() {
        let (mut x, mut y) = (None, None);
        together::run(&mut [&mut || a().map(|v| x = Some(v)), &mut || b().map(|v| y = Some(v))])?;
        return Ok((x.ok_or("a part not done")?, y.ok_or("a part not done")?));
    }
    let (a, b) = std::thread::scope(|s| {
        let b = s.spawn(b);
        (a(), b.join().unwrap_or_else(|_| Err("the engine failed: a bug, or data it can't read".into())))
    });
    Ok((a?, b?))
}
/// `n` of them.
pub fn all<T: Send>(n: usize, f: impl Fn(usize) -> Res<T> + Sync) -> Res<Vec<T>> {
    let got: Vec<Mutex<Option<T>>> = (0..n).map(|_| Mutex::new(None)).collect();
    let one = |i: usize| f(i).map(|v| *got[i].lock().unwrap() = Some(v));
    if n == 1 {
        one(0)?;
    } else if together::on() {
        let mut parts: Vec<_> = (0..n).map(|i| move || one(i)).collect();
        together::run(&mut parts.iter_mut().map(|p| p as &mut dyn FnMut() -> Res<()>).collect::<Vec<_>>())?;
    } else if n > 1 {
        let one = &one;
        std::thread::scope(|s| {
            let others: Vec<_> = (1..n).map(|i| s.spawn(move || one(i))).collect();
            others.into_iter().fold(one(0), |r, o| r.and(o.join().unwrap_or_else(|_| Err("the engine failed: a bug, or data it can't read".into()))))
        })?;
    }
    got.into_iter().map(|g| g.into_inner().unwrap().ok_or_else(|| "a part not done".into())).collect()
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
    pub fn both(&self, mut a: impl FnMut() -> Res<()>, mut b: impl FnMut() -> Res<()> + Send) -> Res<()> {
        if self.local {
            a()?;
            return b();
        }
        let mut b = || {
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
/// What a full build's engine has of the layers over it: each over those before.
pub struct Late {
    /// The full build's own, then each layer's.
    pub all: Vec<&'static Engine>,
    /// Of each layer, how it's asked beside those before it.
    pace: Vec<Pace>,
    /// Held while an outline's read.
    pub outline: Mutex<()>,
    hosts: Vec<Arc<dyn Host>>,
    /// Up to when what they're of is, if that's said.
    pub to: Option<String>,
}
/// A layer: its files, whether there's anything in it (else it only hides), and which of what it's over it has as they were:
/// 0, the full build; 1, the first layer; and so on (None: all).
pub struct Layer {
    pub host: Arc<dyn Host>,
    pub has: bool,
    pub old: Option<Vec<usize>>,
}
/// What the job that makes them says there is (goblin-rs latest): latest.json.
#[derive(serde::Deserialize)]
pub struct Said {
    /// The full build they're over, and its names.
    pub build: String,
    pub names: String,
    /// Up to when it is: 2026-12-31T19:00:00Z.
    pub to: String,
    pub layers: Vec<SaidLayer>,
}
#[derive(serde::Deserialize)]
pub struct SaidLayer {
    pub name: String,
    pub has: bool,
    pub old: Vec<usize>,
    /// How much of its file to read first (goblin-rs latest).
    pub first: u64,
}
impl Said {
    /// Its layers, in `host`'s files: what every query of each reads, read at once.
    pub fn layers(&self, host: &Arc<dyn Host>, dir: &str) -> Res<Vec<Layer>> {
        let file = |l: &SaidLayer| format!("{dir}{}.layer", l.name);
        let first = host.read_all(&self.layers.iter().map(|l| Want { file: file(l), at: 0, n: Some(l.first as usize) }).collect::<Vec<_>>())?;
        self.layers.iter().zip(first).map(|(l, b)| {
            let places = crate::onefile::places(&b).ok_or_else(|| format!("{}: not a layer", file(l)))?;
            let end = places.values().map(|p| p.0 + p.1).max().unwrap_or(0);
            Ok(Layer { host: Arc::new(File { host: host.clone(), file: file(l), places, end, first: b, near: Mutex::default() }), has: l.has, old: Some(l.old.clone()) })
        }).collect()
    }
}
/// A layer's files, in the one they're in.
struct File {
    host: Arc<dyn Host>,
    file: String,
    places: HashMap<String, (u64, u64)>,
    end: u64,
    /// The front of it, in hand.
    first: Vec<u8>,
    /// And what was lately read: where each is.
    near: Mutex<VecDeque<(u64, Vec<u8>)>>,
}
/// A layer's reads are mostly of a few bytes that say where the next is, a few on: of a few, at least this many are read.
const AHEAD: u64 = 16384;
const FEW: usize = 4;
const NEAR: usize = 64;
impl Host for File {
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        let (mut out, mut left, mut of) = (vec![Vec::new(); want.len()], Vec::new(), Vec::new());
        let near = |at: u64, n: u64| self.near.lock().unwrap().iter().find_map(|(from, b)| b.get(at.checked_sub(*from)? as usize..(at + n - from) as usize).map(<[u8]>::to_vec));
        for (i, w) in want.iter().enumerate() {
            let &(from, len) = self.places.get(&w.file).ok_or_else(|| format!("{}: no {}", self.file, w.file))?;
            let n = w.n.map_or(len.saturating_sub(w.at), |n| n as u64);
            if w.at.checked_add(n).is_none_or(|e| e > len) {
                return Err(format!("{}: {} is {len} bytes, not {}", self.file, w.file, w.at.saturating_add(n)));
            }
            let at = from + w.at;
            match self.first.get(at as usize..(at + n) as usize).map(<[u8]>::to_vec).or_else(|| near(at, n)) {
                Some(b) => out[i] = b,
                None => {
                    left.push(Want { file: self.file.clone(), at, n: Some(n as usize) });
                    of.push(i);
                }
            }
        }
        if left.is_empty() {
            return Ok(out);
        }
        let asked: Vec<usize> = left.iter().map(|w| w.n.unwrap_or(0)).collect();
        if left.len() <= FEW {
            left.iter_mut().for_each(|w| w.n = w.n.map(|n| n.max(AHEAD.min(self.end - w.at) as usize)));
        }
        for (((i, mut b), n), w) in of.into_iter().zip(self.host.read_all(&left)?).zip(asked).zip(left) {
            if b.len() > n {
                out[i] = b[..n].to_vec();
                let mut near = self.near.lock().unwrap();
                near.truncate(NEAR - 1);
                near.push_front((w.at, std::mem::take(&mut b)));
            } else {
                out[i] = b;
            }
        }
        Ok(out)
    }
    fn local(&self) -> bool {
        self.host.local()
    }
    fn budget(&self) -> Option<u64> {
        self.host.budget()
    }
}
/// What a layer replaces of something it's over.
pub struct Gone {
    host: Arc<dyn Host>,
    /// Those, as they were; None, if it's nothing.
    pub was: Option<&'static Engine>,
}
fn engine(host: Arc<dyn Host>) -> &'static Engine {
    Box::leak(Box::new(Engine::new(host)))
}
impl Late {
    /// The layers, over a full build. (Each one's folder has what it replaces: old/, of the full build's; old.1/, of the first layer's; and so on.)
    pub fn put(full: &'static Engine, layers: Vec<Layer>, to: Option<String>) {
        let had: Vec<(usize, &'static Engine)> = std::iter::once((0, full)).chain(layers.iter().enumerate().filter(|l| l.1.has).map(|(i, l)| (i + 1, engine(l.host.clone())))).collect();
        for &(i, e) in &had {
            if i > 0 {
                let _ = e.under.set(full);
            }
            let old = if i == 0 { "old/".to_string() } else { format!("old.{i}/") };
            let _ = e.gone.set(layers[i..].iter().map(|l| Gone { host: l.host.clone(), was: l.old.as_ref().is_none_or(|o| o.contains(&i)).then(|| engine(Arc::new(In(l.host.clone(), old.clone())))) }).collect());
        }
        let _ = full.late.set(Late { all: had.into_iter().map(|h| h.1).collect(), pace: layers.iter().map(|l| Pace { local: l.host.local(), ..Pace::default() }).collect(), hosts: layers.into_iter().map(|l| l.host).collect(), outline: Mutex::default(), to });
    }
    pub fn begins(&self) {
        self.hosts.iter().for_each(|h| h.begins());
    }
    pub fn starts(&self, sql: &str) {
        self.all[1..].iter().for_each(|e| e.starts(sql));
        self.pace.iter().for_each(Pace::starts);
    }
    pub fn spent(&self) -> Vec<crate::host::Spent> {
        self.hosts.iter().filter_map(|h| h.spent()).collect()
    }
    /// The full build's part of a read, and each layer's, at once if that's worth it.
    pub fn each(&self, mut full: impl FnMut() -> Res<()>, mut layers: Vec<Part>) -> Res<()> {
        fn rest(pace: &[Pace], parts: &mut [Part]) -> Res<()> {
            match parts {
                [] => Ok(()),
                [one] => one(),
                [first, more @ ..] => pace[0].both(first, || rest(&pace[1..], more)),
            }
        }
        if together::on() {
            return together::run(&mut std::iter::once(&mut full as &mut dyn FnMut() -> Res<()>).chain(layers.iter_mut().map(|p| &mut **p as &mut dyn FnMut() -> Res<()>)).collect::<Vec<_>>());
        }
        self.pace[0].both(full, || rest(&self.pace[1..], &mut layers))
    }
}
/// A layer's part of a read. (It may be run again from its start.)
pub type Part<'a> = Box<dyn FnMut() -> Res<()> + Send + 'a>;
/// A build's data, or a layer's, without what the layers over it replace.
pub fn over(gone: &[Gone], open: &dyn Fn() -> Res<Data>) -> Res<Data> {
    if gone.is_empty() {
        return open();
    }
    let was: Vec<&'static Engine> = gone.iter().filter_map(|g| g.was).collect();
    let (mut d, (hide, _)) = both(open, || both(|| all(gone.len(), |i| Hide::read(&*gone[i].host)), || all(was.len(), |i| was[i].data().map(drop))))?;
    d.hide = Hide::of(hide);
    d.old = was;
    Ok(d)
}
/// A folder of a host's.
struct In(Arc<dyn Host>, String);
impl Host for In {
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        self.0.read_all(&want.iter().map(|w| Want { file: format!("{}{}", self.1, w.file), ..w.clone() }).collect::<Vec<_>>())
    }
    fn local(&self) -> bool {
        self.0.local()
    }
}

/// pois, of all of them.
#[derive(Clone, Copy)]
pub struct Latest;
#[derive(Default)]
pub struct Each {
    /// The full build's, and each layer's.
    of: Vec<Cursor>,
    /// Which one's row it's at.
    at: usize,
    /// The order they're each in, most first, if SQLite was told they are.
    by: Option<By>,
    /// What each one's row has of that, once asked.
    most: Vec<Option<Option<f64>>>,
}
fn engines(e: &'static Engine) -> &'static [&'static Engine] {
    e.late.get().map_or(&[], |l| &l.all)
}
impl Each {
    /// To whichever's row is next.
    fn settle(&mut self, e: &'static Engine) -> Res<()> {
        let left = |c: &Cursor| !Pois.eof(c);
        let Some(by) = self.by else {
            // (One's, then the next's.)
            while self.at + 1 < self.of.len() && !left(&self.of[self.at]) {
                self.at += 1;
            }
            return Ok(());
        };
        let mut best: Option<(usize, f64)> = None;
        for (i, e) in engines(e).iter().enumerate().filter(|(i, _)| left(&self.of[*i])) {
            if self.most[i].is_none() {
                self.most[i] = Some(self.of[i].most(e, by)?);
            }
            // (None: as a null, after them all.)
            let m = self.most[i].flatten().unwrap_or(f64::NEG_INFINITY);
            if best.is_none_or(|b| m > b.1) {
                best = Some((i, m));
            }
        }
        self.at = best.map_or(self.at, |b| b.0);
        Ok(())
    }
}
impl Table for Latest {
    type Cursor = Each;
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
    unsafe fn filter(self, e: &'static Engine, c: &mut Each, num: c_int, plan: &[u8], args: &[Value]) -> Res<()> {
        let (of, sought) = (engines(e), crate::table::sought(plan, args));
        *c = Each { by: crate::table::order_of(num), of: of.iter().map(|_| Cursor::default()).collect(), most: vec![None; of.len()], at: 0 };
        let (Some((full, layers)), Some(l)) = (c.of.split_first_mut(), e.late.get()) else { return Ok(()) };
        let parts = layers.iter_mut().zip(&of[1..]).map(|(c, &of)| {
            of.as_asked(e);
            let (s, mut again) = (sought.clone(), false);
            Box::new(move || {
                of.tries(std::mem::replace(&mut again, true));
                crate::table::seek(of, c, num, s.clone())
            }) as Part
        }).collect();
        let mut again = false;
        l.each(|| {
            e.tries(std::mem::replace(&mut again, true));
            crate::table::seek(e, full, num, sought.clone())
        }, parts)?;
        c.settle(e)
    }
    fn next(self, e: &'static Engine, c: &mut Each) -> Res<()> {
        c.most[c.at] = None;
        Pois.next(engines(e)[c.at], &mut c.of[c.at])?;
        c.settle(e)
    }
    fn eof(self, c: &Each) -> bool {
        c.of.get(c.at).is_none_or(|c| Pois.eof(c))
    }
    fn rowid(self, c: &Each) -> i64 {
        Pois.rowid(&c.of[c.at])
    }
    fn stands_for(self, c: &Each) -> u64 {
        Pois.stands_for(&c.of[c.at])
    }
    unsafe fn column(self, e: &'static Engine, c: &mut Each, ctx: Ctx, col: c_int) -> Res<()> {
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
        let read = |b: Vec<u8>| Hide::read(&Files(vec![("hide.bin", b)], Default::default())).map(|ids| Hide::of(vec![ids]));
        let h = read(zstd::bulk::compress(&raw, 3).unwrap()).unwrap();
        assert!(h.any() && ids.iter().all(|k| h.has((k >> 60) as u8, (k & ((1 << 60) - 1)) as i64)));
        assert!((0..20_000).all(|i| h.has(0, i) == (i % 7 == 0 && i < 21_000) && h.has(1, i) == (i >= 5 && i < 9005 && (i - 5) % 3 == 0) && h.has(2, i) == (i == 9)));
        // (None at all; and one that can't be read is an error, not none.)
        let none = read(zstd::bulk::compress(&[], 3).unwrap()).unwrap();
        assert!(!none.any() && !none.has(0, 0) && !Hide::default().has(0, 5));
        assert!(read(vec![1, 2, 3]).is_err());
        // (Several layers': all of theirs, each once.)
        let h = Hide::of(vec![vec![3, 5, 9], vec![], (0..8).map(|i| i * 2).collect(), vec![1, 5, 20]]);
        assert_eq!(h.ids, [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 14, 20]);
        assert!(h.has(0, 20) && !h.has(0, 7));
    }
}
