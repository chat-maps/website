// SPDX-License-Identifier: AGPL-3.0-only
//! Things that read, at once, where there are no threads (WASM, #640): each is run till it asks for bytes that aren't in hand, and
//! the next one is; then, as soon as a read that one of them asked for is there, that one's run again, from its start. So a part may be
//! run many times: it's of reads and what comes of them, and Engine::tries puts back what else it says.
use crate::host::Want;
use crate::Res;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};

/// Some reads begun together, by a number of their own.
pub type Batch = (u32, Vec<Want>);
/// How bytes are read, a call that returns when they're there.
#[derive(Clone, Copy)]
pub struct Reads {
    /// These.
    pub all: fn(&[Want]) -> Res<Vec<Vec<u8>>>,
    /// These batches begun; and those of one that's done, of all begun and not yet given: which one, and each one's bytes.
    pub any: fn(&[Batch]) -> Res<(u32, Vec<Vec<u8>>)>,
}
type Key = (String, u64, Option<usize>);

/// A part run so many times, or once so many bytes have come, reads as it goes: one that reads much does it a little at a time, and
/// all of it again each time is more than what it'd wait.
const TIMES: usize = 64;
const MOST: usize = 24 << 20;
const LATER: &str = "the engine failed: a read put off, and not made";

#[derive(Default)]
struct Turn {
    had: HashMap<Key, Vec<u8>>,
    /// What the part being run asks for, each read's.
    wants: Vec<Vec<Want>>,
    /// It reads as it goes.
    now: bool,
}
thread_local!(static READS: Cell<Option<Reads>> = const { Cell::new(None) });
thread_local!(static TURN: RefCell<Option<Turn>> = const { RefCell::new(None) });
thread_local!(static APART: Cell<bool> = const { Cell::new(false) });
thread_local!(static BATCH: Cell<u32> = const { Cell::new(0) });

fn key(w: &Want) -> Key {
    (w.file.clone(), w.at, w.n)
}
/// From here on, on this thread, reads are these.
pub fn by(reads: Reads) {
    READS.set(Some(reads));
}
/// Or each part after the one before, and once: for a test of what's read for nothing (tools/sql-rs/latest.mjs).
pub fn apart(yes: bool) {
    APART.set(yes);
}
pub fn on() -> bool {
    READS.get().is_some()
}
/// Whether what's run now is a part, which may be run again.
pub fn part() -> bool {
    TURN.with_borrow(Option::is_some)
}
/// A host's read_all: what's in hand; or an error, and it's to be read while others run.
pub fn read(want: &[Want]) -> Res<Vec<Vec<u8>>> {
    let reads = READS.get().ok_or("no reads")?;
    let put_off = TURN.with_borrow_mut(|t| {
        let t = t.as_mut()?;
        let left: Vec<Want> = want.iter().filter(|w| !t.had.contains_key(&key(w))).cloned().collect();
        if left.is_empty() {
            return Some(Ok(want.iter().map(|w| t.had[&key(w)].clone()).collect()));
        }
        if t.now {
            return None;
        }
        t.wants.push(left);
        Some(Err(LATER.to_string()))
    });
    put_off.unwrap_or_else(|| (reads.all)(want))
}
/// Whether that's why a read failed: who'd do without it can't say so yet.
pub fn later(e: &str) -> bool {
    e.contains(LATER)
}
fn asked() -> usize {
    TURN.with_borrow(|t| t.as_ref().map_or(0, |t| t.wants.len()))
}
fn turn<T>(f: impl FnOnce(&mut Turn) -> T) -> T {
    TURN.with_borrow_mut(|t| f(t.get_or_insert_default()))
}
/// A part, and what it waits for.
#[derive(Default, Clone)]
struct Part {
    done: bool,
    times: usize,
    waits: bool,
    needs: HashSet<Key>,
}
/// All of them, each till it's done: not, if it asked for anything, whatever it then said. Or the first error one's done with.
pub fn run(parts: &mut [&mut dyn FnMut() -> Res<()>]) -> Res<()> {
    let reads = READS.get().ok_or("no reads")?;
    if APART.get() {
        return parts.iter_mut().try_for_each(|p| p());
    }
    // (Within another's part: what they all ask for, that one does.)
    if TURN.with_borrow(Option::is_some) {
        let before = asked();
        let mut first = Ok(());
        for p in parts {
            let had = asked();
            let r = p();
            if asked() == had {
                first = first.and(r);
            }
        }
        return if asked() == before { first } else { Err(LATER.into()) };
    }
    struct Over;
    impl Drop for Over {
        fn drop(&mut self) {
            TURN.set(None);
        }
    }
    let _over = Over;
    TURN.set(Some(Turn::default()));
    let (mut each, mut coming, mut bytes) = (vec![Part::default(); parts.len()], HashMap::<u32, Vec<Key>>::new(), 0);
    loop {
        let (mut new, mut failed) = (Vec::new(), Ok(()));
        for (run, p) in parts.iter_mut().zip(&mut each).filter(|p| !p.1.done && !p.1.waits) {
            turn(|t| t.now = p.times >= TIMES || bytes > MOST);
            p.times += 1;
            let r = run();
            let wants = turn(|t| std::mem::take(&mut t.wants));
            if wants.is_empty() {
                p.done = true;
                failed = failed.and(r);
                continue;
            }
            p.needs = wants.iter().flatten().map(key).collect();
            p.waits = true;
            // (Not what's asked for already, by another: a place's outline, say.)
            let mut once: HashSet<Key> = coming.values().flatten().cloned().collect();
            for wants in wants {
                let wants: Vec<Want> = wants.into_iter().filter(|w| once.insert(key(w))).collect();
                if !wants.is_empty() {
                    BATCH.set(BATCH.get().wrapping_add(1));
                    coming.insert(BATCH.get(), wants.iter().map(key).collect());
                    new.push((BATCH.get(), wants));
                }
            }
        }
        failed?;
        if each.iter().all(|p| p.done) {
            return Ok(());
        }
        // (Not one left from a run that failed.)
        let (keys, got) = loop {
            let (which, got) = (reads.any)(&std::mem::take(&mut new))?;
            if let Some(keys) = coming.remove(&which) {
                break (keys, got);
            }
        };
        bytes += got.iter().map(Vec::len).sum::<usize>();
        // (Any of what it asked for: it may be of several things, each of which goes on with its own.)
        each.iter_mut().for_each(|p| p.waits &= !keys.iter().any(|k| p.needs.contains(k)));
        turn(|t| t.had.extend(keys.into_iter().zip(got)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    thread_local!(static ASKED: RefCell<Vec<Vec<u64>>> = const { RefCell::new(Vec::new()) });
    thread_local!(static BEGUN: RefCell<Vec<Batch>> = const { RefCell::new(Vec::new()) });
    /// A file whose bytes say what's next: at 10, 11; …. None past 1000.
    fn next(want: &[Want]) -> Res<Vec<Vec<u8>>> {
        ASKED.with_borrow_mut(|a| a.push(want.iter().map(|w| w.at).collect()));
        want.iter().map(|w| if w.at < 1000 { Ok((w.at + 1).to_le_bytes().to_vec()) } else { Err(format!("nothing at {}", w.at)) }).collect()
    }
    /// (Those from 100 on are slow: given when there's nothing else.)
    fn soonest(new: &[Batch]) -> Res<(u32, Vec<Vec<u8>>)> {
        let b = BEGUN.with_borrow_mut(|b| {
            b.extend(new.iter().cloned());
            let i = b.iter().position(|b| b.1[0].at < 100).unwrap_or(0);
            b.remove(i)
        });
        Ok((b.0, next(&b.1)?))
    }
    fn start() {
        by(Reads { all: next, any: soonest });
        ASKED.take();
        BEGUN.take();
    }
    /// So many reads, each where the one before says.
    fn chain(mut at: u64, n: usize) -> Res<u64> {
        for _ in 0..n {
            at = u64::from_le_bytes(read(&[Want { file: "a".into(), at, n: Some(8) }])?[0][..].try_into().unwrap());
        }
        Ok(at)
    }

    #[test]
    fn a_slow_one_holds_up_no_other() {
        start();
        let (mut a, mut b, mut c) = (0, 0, 0);
        run(&mut [&mut || chain(100, 2).map(|v| a = v), &mut || chain(20, 3).map(|v| b = v), &mut || { c += 1; Ok(()) }]).unwrap();
        assert_eq!((a, b, c), (102, 23, 1));
        assert_eq!(ASKED.take(), [[20], [21], [22], [100], [101]]);
        // (None to come: as it goes.)
        assert_eq!(chain(30, 2), Ok(32));
        assert_eq!(ASKED.take(), [[30], [31]]);
    }
    #[test]
    fn what_two_ask_for_is_read_once() {
        start();
        let (mut a, mut b) = (0, 0);
        run(&mut [&mut || chain(10, 3).map(|v| a = v), &mut || chain(10, 3).map(|v| b = v)]).unwrap();
        assert_eq!((a, b), (13, 13));
        assert_eq!(ASKED.take(), [[10], [11], [12]]);
    }
    #[test]
    fn one_in_another_and_one_who_hides_it() {
        start();
        let (mut a, mut b, mut c) = (0, 0, 0);
        run(&mut [
            &mut || run(&mut [&mut || chain(10, 2).map(|v| a = v), &mut || chain(20, 2).map(|v| b = v)]),
            // (A read put off isn't one that failed.)
            &mut || { c = chain(40, 2).unwrap_or(7); Ok(()) },
        ]).unwrap();
        assert_eq!((a, b, c), (12, 22, 42));
        assert_eq!(ASKED.take(), [[10], [20], [40], [11], [21], [41]]);
    }
    #[test]
    fn what_goes_wrong() {
        start();
        assert_eq!(run(&mut [&mut || chain(10, 5).map(drop), &mut || Err("no".into())]), Err("no".into()));
        assert_eq!(run(&mut [&mut || chain(999, 2).map(drop)]), Err("nothing at 1000".into()));
        // (What was begun for one that failed is no other's.)
        assert_eq!(run(&mut [&mut || chain(20, 1).map(drop), &mut || if asked() > 0 { Err("no".into()) } else { chain(200, 1).map(drop)?; Err("no".into()) }]), Err("no".into()));
        BEGUN.with_borrow_mut(|b| b.push((u32::MAX, vec![Want { file: "a".into(), at: 1, n: Some(8) }])));
        let mut a = 0;
        run(&mut [&mut || chain(20, 1).map(|v| a = v)]).unwrap();
        assert_eq!(a, 21);
        // (And it's over: not put off.)
        assert_eq!(chain(1000, 1), Err("nothing at 1000".into()));
    }
    #[test]
    fn a_long_one_as_it_goes() {
        start();
        let (mut a, mut times) = (0, 0);
        run(&mut [&mut || { times += 1; chain(10, 80).map(|v| a = v) }]).unwrap();
        assert_eq!((a, times), (90, TIMES + 1));
        assert_eq!(ASKED.take().len(), 80);
    }
}
