// SPDX-License-Identifier: AGPL-3.0-only
//! The latest (#640): a full build, and over it a layer: a small build of what's changed since
//! (goblin-rs layer). pois is then the rows of both, each read by an engine of its own, whose caches and
//! places in files aren't the other's. What the layer replaces isn't a row of the full build's (Hide:
//! passed over where its blocks are decoded, so that a limit or a count is of what's left), and
//! where an index counts it unread, the layer's old/ says how many of those to take away.
//!
//! A layer's folder: a build's files; hide.bin, what it replaces (type << 60 | id, u64s); and old/, a
//! build of those as they were.
use crate::host::Host;
use crate::table::{Cursor, Engine, Pois};
use crate::tiles::{By, Data};
use crate::vtab::{Ctx, Table, Value};
use crate::Res;
use rusqlite::ffi;
use rustc_hash::FxHashSet;
use std::ffi::{c_int, CStr};
use std::sync::{atomic::Ordering::Relaxed, Arc};

/// What of a build isn't to be seen.
#[derive(Clone, Default)]
pub struct Hide(Option<Arc<FxHashSet<u64>>>);
impl Hide {
    pub fn read(b: &[u8]) -> Res<Hide> {
        if b.len() % 8 != 0 {
            return Err("hide.bin: not whole".into());
        }
        Ok(Hide(Some(Arc::new(b.chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect()))))
    }
    #[inline]
    pub fn has(&self, t: u8, id: i64) -> bool {
        self.0.as_ref().is_some_and(|h| h.contains(&((t as u64) << 60 | id as u64)))
    }
    pub fn any(&self) -> bool {
        self.0.is_some()
    }
}

/// What a full build's engine has of the layer over it.
pub struct Late {
    pub new: &'static Engine,
    host: Arc<dyn Host>,
}
impl Late {
    pub fn new(new: &'static Engine, host: Arc<dyn Host>) -> Late {
        Late { new, host }
    }
    pub fn begins(&self) {
        self.host.begins();
    }
    pub fn spent(&self) -> Option<crate::host::Spent> {
        self.host.spent()
    }
    /// The full build's data, without what's replaced.
    pub fn over(&self, mut d: Data) -> Res<Data> {
        d.hide = Hide::read(&self.host.read("hide.bin", 0, None)?)?;
        d.old = Some(Box::new(Data::open(Arc::new(In(self.host.clone(), "old/")))?));
        Ok(d)
    }
}
/// A folder of a host's.
struct In(Arc<dyn Host>, &'static str);
impl Host for In {
    fn read_all(&self, want: &[crate::host::Want]) -> Res<Vec<Vec<u8>>> {
        self.0.read_all(&want.iter().map(|w| crate::host::Want { file: format!("{}{}", self.1, w.file), ..w.clone() }).collect::<Vec<_>>())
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
        for (c, e) in c.of.iter_mut().zip(of) {
            Pois.filter(e, c, num, plan, args)?;
        }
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
    #[test]
    fn what_a_layer_replaces_is_by_type_and_id() {
        let h = Hide::read(&[5u64, 1 << 60 | 7].iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>()).unwrap();
        assert!(h.has(0, 5) && h.has(1, 7) && !h.has(0, 7) && !h.has(1, 5) && !h.has(2, 5));
        assert!(Hide::read(&[1, 2, 3]).is_err() && !Hide::default().has(0, 5));
    }
}
