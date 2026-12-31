// SPDX-License-Identifier: AGPL-3.0-only
//! The latest (#640): a full build, and over it a layer: a small build of what's changed since
//! (goblin-rs layer). pois is then the rows of both, each read by an engine of its own, whose caches and
//! places in files aren't the other's. What the layer replaces isn't a row of the full build's (Hide:
//! passed over where its blocks are decoded, so that a limit or a count is of what's left), and
//! where an index counts it unread, the layer's old/ says how many of those to take away.
//!
//! A layer's folder: a build's files; hide.bin and hide.top.bin, what it replaces (Hide; made by
//! examples/hide.rs); and old/, a build of those as they were.
use crate::host::{Host, Want};
use crate::table::{Cursor, Engine, Pois};
use crate::tiles::{By, Data};
use crate::vtab::{Ctx, Table, Value};
use crate::Res;
use rusqlite::ffi;
use std::collections::HashMap;
use std::ffi::{c_int, CStr};
use std::sync::{atomic::{AtomicU64, Ordering::Relaxed}, Arc, Mutex};

/// What of a build isn't to be seen, by where it is: each of its blocks (the tiles' by where it starts
/// in the pack, the by-kind copy's as lastedit::of_copy) that has any, and which. In pages, read as the
/// blocks they're of are, so a query reads what its own blocks need, not all there is.
///   hide.bin: pages, each zstd'd: blocks, in order, each: its place (its gap from the one before's; the
///   page's first from 0), how many it hides, and those (type << 60 | id, in order, each its gap from the one before).
///   hide.top.bin, zstd'd: of each page: its first block (its gap from the page before's last), its last
///   (its gap from the first), its bytes.
/// Every number a varint.
#[derive(Default)]
pub struct Hide(Option<Pages>);
type Of = Arc<HashMap<u64, Arc<Vec<u64>>>>;
struct Pages {
    host: Arc<dyn Host>,
    /// First, last, where, bytes.
    top: Vec<(u64, u64, u64, u64)>,
    had: Mutex<HashMap<usize, Of>>,
}
/// A block's.
#[derive(Clone, Default)]
pub struct Hidden(Option<Arc<Vec<u64>>>);
impl Hidden {
    #[inline]
    pub fn has(&self, t: u8, id: i64) -> bool {
        self.0.as_ref().is_some_and(|h| h.binary_search(&key(t, id)).is_ok())
    }
}
pub fn key(t: u8, id: i64) -> u64 {
    (t as u64) << 60 | id as u64
}
/// (A page, before it's packed, at about this many bytes.)
const PAGE: usize = 8 << 10;

fn page_of(raw: &[u8]) -> Option<HashMap<u64, Arc<Vec<u64>>>> {
    let v = crate::edited::varints(raw)?;
    let (mut out, mut i, mut at) = (HashMap::new(), 0, 0u64);
    while i < v.len() {
        at = at.checked_add(v[i])?;
        let n = usize::try_from(*v.get(i + 1)?).ok()?;
        let ids = v.get(i + 2..(i + 2).checked_add(n)?)?;
        out.insert(at, Arc::new(ids.iter().scan(0u64, |a, g| { *a = a.wrapping_add(*g); Some(*a) }).collect()));
        i += 2 + n;
    }
    Some(out)
}
/// hide.bin and hide.top.bin, of these blocks' (each once, in order; its ids in order).
pub fn hide_files(blocks: &[(u64, Vec<u64>)]) -> Res<(Vec<u8>, Vec<u8>)> {
    let put = |o: &mut Vec<u8>, mut v: u64| { while v > 127 { o.push(v as u8 | 128); v >>= 7 } o.push(v as u8) };
    let pack = |b: &[u8]| zstd::bulk::compress(b, 19).map_err(|e| e.to_string());
    let (mut bin, mut top, mut page, mut first, mut last, mut before) = (Vec::new(), Vec::new(), Vec::new(), 0, 0, 0);
    for (i, (at, ids)) in blocks.iter().enumerate() {
        if page.is_empty() {
            (first, last) = (*at, 0);
        }
        put(&mut page, at - last);
        last = *at;
        put(&mut page, ids.len() as u64);
        let mut was = 0;
        for id in ids {
            put(&mut page, id - was);
            was = *id;
        }
        if page.len() >= PAGE || i + 1 == blocks.len() {
            let b = pack(&page)?;
            for v in [first - before, last - first, b.len() as u64] {
                put(&mut top, v);
            }
            before = last;
            bin.extend(b);
            page.clear();
        }
    }
    Ok((bin, pack(&top)?))
}
impl Hide {
    pub fn read(host: Arc<dyn Host>) -> Res<Hide> {
        let bad = || "hide.top.bin: not as it should be".to_string();
        let raw = zstd::decode_all(&host.read("hide.top.bin", 0, None)?[..]).map_err(|_| bad())?;
        let v = crate::edited::varints(&raw).filter(|v| v.len() % 3 == 0).ok_or_else(bad)?;
        let (mut last, mut at) = (0, 0);
        let top = v.chunks_exact(3).map(|p| {
            let first = last + p[0];
            last = first + p[1];
            at += p[2];
            (first, last, at - p[2], p[2])
        }).collect();
        Ok(Hide(Some(Pages { host, top, had: Default::default() })))
    }
    pub fn any(&self) -> bool {
        self.0.is_some()
    }
    /// What these blocks hide, read together, so that at() has it.
    pub fn ready(&self, blocks: impl Iterator<Item = u64>) -> Res<()> {
        let Some(p) = &self.0 else { return Ok(()) };
        let mut had = p.had.lock().unwrap();
        let mut want: Vec<usize> = blocks.filter_map(|b| p.page(b)).filter(|i| !had.contains_key(i)).collect();
        want.sort_unstable();
        want.dedup();
        if want.is_empty() {
            return Ok(());
        }
        let got = p.host.read_all(&want.iter().map(|&i| Want { file: "hide.bin".into(), at: p.top[i].2, n: Some(p.top[i].3 as usize) }).collect::<Vec<_>>())?;
        for (i, b) in want.into_iter().zip(got) {
            let page = zstd::decode_all(&b[..]).ok().and_then(|b| page_of(&b)).ok_or("hide.bin: a page, not as it should be")?;
            had.insert(i, Arc::new(page));
        }
        Ok(())
    }
    /// A read of these blocks, and what they hide read beside it.
    pub fn with<A>(&self, blocks: impl Iterator<Item = u64>, read: impl FnOnce() -> Res<A>) -> Res<A> {
        let Some(p) = &self.0 else { return read() };
        let mut want: Vec<u64> = blocks.collect();
        {
            let had = p.had.lock().unwrap();
            want.retain(|&b| p.page(b).is_some_and(|i| !had.contains_key(&i)));
        }
        if p.host.local() {
            self.ready(want.into_iter())?;
            return read();
        }
        if want.is_empty() { read() } else { Ok(both(read, || self.ready(want.into_iter()))?.0) }
    }
    /// A block's. (Read now, if it wasn't: never taken for none.)
    pub fn at(&self, block: u64) -> Res<Hidden> {
        let Some(p) = &self.0 else { return Ok(Hidden::default()) };
        let Some(i) = p.page(block) else { return Ok(Hidden::default()) };
        self.ready(std::iter::once(block))?;
        let page = p.had.lock().unwrap()[&i].clone();
        Ok(Hidden(page.get(&block).cloned()))
    }
}
impl Pages {
    fn page(&self, block: u64) -> Option<usize> {
        let i = self.top.partition_point(|p| p.0 <= block).checked_sub(1)?;
        (block <= self.top[i].1).then_some(i)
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
        let (mut d, (hide, _)) = both(open, || both(|| Hide::read(self.host.clone()), || self.was.data()))?;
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
    fn what_a_layer_replaces_is_read_by_block() {
        let copy = crate::lastedit::of_copy;
        let mut blocks: Vec<(u64, Vec<u64>)> = (0..3000u64).map(|i| (i * 1000, vec![i * 7, key(1, 5 + i as i64), key(2, 9)])).collect();
        blocks.push((copy(0), vec![1]));
        blocks.push((copy(4000), vec![2, key(1, 2)]));
        let (bin, top) = hide_files(&blocks).unwrap();
        let host = Arc::new(Files(vec![("hide.bin", bin), ("hide.top.bin", top)], Default::default()));
        let h = Hide::read(host.clone()).unwrap();
        assert!(h.at(2000).unwrap().has(1, 7) && host.1.load(Relaxed) == 2);
        assert!(!h.at(2000).unwrap().has(0, 7) && !h.at(2001).unwrap().has(1, 7) && host.1.load(Relaxed) == 2);
        for (at, ids) in &blocks {
            let got = h.at(*at).unwrap();
            assert!(ids.iter().all(|&k| got.has((k >> 60) as u8, (k & ((1 << 60) - 1)) as i64)) && !got.has(1, 1));
        }
        assert!(!h.at(copy(1)).unwrap().has(0, 1) && !h.at(copy(9999)).unwrap().has(0, 2));
        assert!(!Hide::default().any() && !Hide::default().at(5).unwrap().has(0, 5));
        // (None at all; and one that can't be read is an error, not none.)
        let (bin, top) = hide_files(&[]).unwrap();
        assert!(!Hide::read(Arc::new(Files(vec![("hide.bin", bin), ("hide.top.bin", top)], Default::default()))).unwrap().at(0).unwrap().has(0, 0));
        let (_, top) = hide_files(&blocks).unwrap();
        assert!(Hide::read(Arc::new(Files(vec![("hide.top.bin", top)], Default::default()))).unwrap().at(2000).is_err());
    }
}
