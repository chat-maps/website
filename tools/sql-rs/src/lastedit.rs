// SPDX-License-Identifier: AGPL-3.0-only
//! Each row's last edit and version (#1171), pois' `edited` and `version`: the build's metadata
//! (goblin-rs meta.rs), of the tile pack's blocks (index.json's meta) and the by-kind copy's
//! (kinds.meta). A row's block is its decoded tile's `src` (of_tile, of_copy; 0: none known),
//! its record's place in it `n`. None for a build without EDITS,
//! or a region's cut of one or from before #1263.
use crate::edited::{self, Listed, Meta};
use crate::host::{Host, Once, Want};
use crate::Res;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
pub struct TileIx {
    from: String,
    files: Vec<TileFile>,
    tiles: String,
}
#[derive(Deserialize)]
struct TileFile {
    file: String,
    tile: u64,
}
#[derive(Deserialize)]
pub struct KindsIx {
    from: String,
    files: Vec<KindsFile>,
    list: String,
    top: String,
}
#[derive(Deserialize)]
struct KindsFile {
    file: String,
    start: u64,
}

pub const COPY: u64 = 1 << 63;
/// A tile pack's block's source: its tile's place among the pack's tiles, its own among the tile's.
pub fn of_tile(tile: u64, block: u32) -> u64 {
    1 + (tile << 20 | block as u64)
}
/// The by-kind copy's block's (or coarse twin's): where it starts in the copy's pack.
pub fn of_copy(start: u64) -> u64 {
    COPY | start
}
/// (Of the blocks held, at most this many records: the next read, all of them read again.)
const HELD: usize = 4_000_000;

type Block = Arc<Vec<Option<Meta>>>;

/// What a query's where says of edited (#1264): at least and at most, as text, which SQLite
/// compares. It tests each row itself: this says which blocks may have one that passes.
#[derive(Clone, PartialEq, Eq, Hash, Debug, Default)]
pub struct Dates {
    from: Option<String>,
    to: Option<String>,
}
impl Dates {
    pub fn from(&mut self, s: String) {
        self.from = Some(match self.from.take() { Some(was) => was.max(s), None => s });
    }
    pub fn to(&mut self, s: String) {
        self.to = Some(match self.to.take() { Some(was) => was.min(s), None => s });
    }
    pub fn any(&self) -> bool {
        self.from.is_some() || self.to.is_some()
    }
    /// (Up to its day's last second.)
    fn may(&self, days: &Days) -> bool {
        let last = |d: u64| format!("{}T23:59:59Z", day_text(d));
        days.newest > 0 && self.from.as_ref().is_none_or(|f| last(days.newest) >= *f) && self.to.as_ref().is_none_or(|t| day_text(days.oldest) <= *t)
    }
    pub fn has(&self, m: &Meta) -> bool {
        let t = edited::time_text(m);
        self.from.as_ref().is_none_or(|f| t >= *f) && self.to.as_ref().is_none_or(|l| t <= *l)
    }
}
/// The newest and oldest day of a block's edits, each + 1 (0: none known).
#[derive(Clone, Copy, Debug)]
pub struct Days {
    newest: u64,
    oldest: u64,
}
fn day_text(day: u64) -> String {
    edited::format_time(edited::EPOCH + (day as i64 - 1) * 86400)[..10].to_string()
}
/// An edit as a number, in the order of its text: a day alone comes before its first second.
pub fn rank(m: &Meta) -> f64 {
    m.time as f64 + if m.exact { 0.5 } else { 0.0 }
}
impl Days {
    /// No less than any of its edits' rank.
    pub fn most(&self) -> f64 {
        if self.newest == 0 { f64::NEG_INFINITY } else { (edited::EPOCH + self.newest as i64 * 86400) as f64 }
    }
}
/// What copy_wants asked for, for copy_got.
pub struct CopyAsk {
    srcs: Vec<u64>,
    listed: Vec<(u64, Listed)>,
    frames: Vec<(u64, u64)>,
}
pub struct Edits {
    tiles: Option<(TileIx, i64)>,
    kinds: Option<(KindsIx, i64)>,
    /// Each tile's metadata: its file, where in it, its bytes.
    places: Once<Vec<(usize, u64, u64)>>,
    /// The copy's list's pages: each one's first block's start, where it is, its bytes.
    top: Once<Vec<(u64, u64, u64)>>,
    pages: Mutex<HashMap<usize, Arc<Vec<Listed>>>>,
    blocks: Mutex<(HashMap<u64, Block>, usize)>,
}

impl Edits {
    pub fn new(tiles: Option<TileIx>, kinds: Option<KindsIx>) -> Edits {
        let from = |s: &str| edited::parse_time(s);
        Edits {
            tiles: tiles.and_then(|t| Some((from(&t.from)?, t)).map(|(f, t)| (t, f))),
            kinds: kinds.and_then(|k| Some((from(&k.from)?, k)).map(|(f, k)| (k, f))),
            places: Once::default(),
            top: Once::default(),
            pages: Default::default(),
            blocks: Default::default(),
        }
    }
    /// Whether the build has any.
    pub fn any(&self) -> bool {
        self.tiles.is_some() || self.kinds.is_some()
    }
    /// Whether it says each block of the by-kind copy's newest and oldest day.
    pub fn says_days(&self) -> bool {
        self.kinds.is_some()
    }
    /// Those of the copy's blocks that start here. (None: not listed.)
    pub fn days(&self, host: &dyn Host, starts: &[u64]) -> Res<Vec<Option<Days>>> {
        Ok(self.listed(host, starts)?.into_iter().map(|l| l.map(|l| Days { newest: l.newest, oldest: l.oldest })).collect())
    }
    /// Which of them may have a row with such a date.
    pub fn may(&self, host: &dyn Host, starts: &[u64], dates: &Dates) -> Res<Vec<bool>> {
        Ok(self.days(host, starts)?.iter().map(|d| d.as_ref().is_none_or(|d| dates.may(d))).collect())
    }
    /// A record's, if its block's been read (ready).
    pub fn of(&self, src: u64, n: u32) -> Option<Option<Meta>> {
        if src == 0 {
            return Some(None);
        }
        let b = self.blocks.lock().unwrap();
        b.0.get(&src).map(|m| m.get(n as usize).copied().flatten())
    }
    /// These blocks' metadata read, those not yet: together, so that a host far away is asked once.
    pub fn ready(&self, host: &dyn Host, srcs: &[u64]) -> Res<()> {
        let mut want: Vec<u64> = {
            let b = self.blocks.lock().unwrap();
            srcs.iter().copied().filter(|&s| s != 0 && !b.0.contains_key(&s)).collect()
        };
        want.sort_unstable();
        want.dedup();
        let (copy, tiles): (Vec<u64>, Vec<u64>) = want.into_iter().partition(|s| s & COPY != 0);
        let mut got: Vec<(u64, Block)> = Vec::new();
        if !tiles.is_empty() {
            got.extend(self.tiles_ready(host, &tiles)?);
        }
        if !copy.is_empty() {
            got.extend(self.copy_ready(host, &copy)?);
        }
        self.keep(srcs, got);
        Ok(())
    }
    /// What reading the copy's blocks' metadata takes, of these blocks' not held: its reads, to
    /// be read with others (with the blocks themselves: so a host far away is asked once
    /// for both), and what copy_got needs of them then.
    pub fn copy_wants(&self, host: &dyn Host, srcs: &[u64]) -> Res<(Vec<Want>, CopyAsk)> {
        let mut want: Vec<u64> = {
            let b = self.blocks.lock().unwrap();
            srcs.iter().copied().filter(|&s| s != 0 && s & COPY != 0 && !b.0.contains_key(&s)).collect()
        };
        want.sort_unstable();
        want.dedup();
        if want.is_empty() || self.kinds.is_none() {
            return Ok((Vec::new(), CopyAsk { srcs: want, listed: Vec::new(), frames: Vec::new() }));
        }
        let (listed, frames, reads) = self.copy_plan(host, &want)?;
        Ok((reads, CopyAsk { srcs: want, listed, frames }))
    }
    /// Those reads' bytes, kept.
    pub fn copy_got(&self, ask: CopyAsk, got: Vec<Vec<u8>>) -> Res<()> {
        if ask.srcs.is_empty() {
            return Ok(());
        }
        let blocks = self.copy_made(ask.listed, &ask.frames, got)?;
        self.keep(&ask.srcs, blocks);
        Ok(())
    }
    /// Read the top (kmeta.top.bin) now, with these, if it isn't yet: so that a query
    /// with dates asks for it with its first reads, not after them.
    pub fn with_top(&self, mut want: Vec<Want>) -> (Vec<Want>, bool) {
        let top = self.kinds.as_ref().filter(|_| !self.top.has()).map(|(ix, _)| ix.top.clone());
        let had = top.is_some();
        if let Some(f) = top {
            want.push(Want { file: f, at: 0, n: None });
        }
        (want, had)
    }
    /// The top's bytes, as with_top asked for them, kept.
    pub fn top_got(&self, raw: Vec<u8>) -> Res<()> {
        let Some((ix, _)) = &self.kinds else { return Ok(()) };
        self.top.get(|| Self::top_of(ix, &raw)).map(|_| ())
    }
    fn top_of(ix: &KindsIx, raw: &[u8]) -> Res<Vec<(u64, u64, u64)>> {
        let t = edited::read_top(&zstd::decode_all(raw).map_err(|e| format!("{}: {e}", ix.top))?).ok_or_else(|| format!("{}: not as it should be", ix.top))?;
        let mut at = 0;
        Ok(t.into_iter().map(|(first, len)| { at += len; (first, at - len, len) }).collect())
    }
    fn keep(&self, srcs: &[u64], got: Vec<(u64, Block)>) {
        let mut b = self.blocks.lock().unwrap();
        let n: usize = got.iter().map(|g| g.1.len()).sum();
        if b.1 + n > HELD {
            *b = Default::default();
        }
        b.1 += n;
        // (A block read but not known: none of it, so it's not asked for again.)
        for s in srcs.iter().filter(|&&s| s != 0) {
            b.0.entry(*s).or_default();
        }
        b.0.extend(got);
    }

    fn tiles_ready(&self, host: &dyn Host, srcs: &[u64]) -> Res<Vec<(u64, Block)>> {
        let Some((ix, from)) = &self.tiles else { return Ok(Vec::new()) };
        let places = self.places.get(|| {
            let lens = edited::varints(&zstd::decode_all(&host.read(&ix.tiles, 0, None)?[..]).map_err(|e| format!("{}: {e}", ix.tiles))?).ok_or_else(|| format!("{}: not varints", ix.tiles))?;
            let (mut out, mut at, mut f) = (Vec::with_capacity(lens.len()), 0, 0);
            for (i, len) in lens.into_iter().enumerate() {
                while ix.files.get(f + 1).is_some_and(|n| n.tile <= i as u64) {
                    (f, at) = (f + 1, 0);
                }
                out.push((f, at, len));
                at += len;
            }
            Ok(out)
        })?;
        let tile = |s: u64| (s - 1) >> 20;
        let mut tiles: Vec<u64> = srcs.iter().map(|&s| tile(s)).filter(|&t| places.get(t as usize).is_some_and(|p| p.2 > 0)).collect();
        tiles.dedup();
        let want: Vec<Want> = tiles.iter().map(|&t| { let (f, at, n) = places[t as usize]; Want { file: ix.files[f].file.clone(), at, n: Some(n as usize) } }).collect();
        let got = host.read_all(&want)?;
        let mut out = Vec::new();
        for (t, b) in tiles.iter().zip(got) {
            let blocks = edited::read_tile(&b, *from).ok_or_else(|| format!("{}: tile {t}'s metadata, not as it should be", ix.files[places[*t as usize].0].file))?;
            out.extend(blocks.into_iter().enumerate().map(|(k, m)| (of_tile(*t, k as u32), Arc::new(m))));
        }
        Ok(out)
    }

    /// The copy's list's entries of the blocks that start here, their pages read.
    fn listed(&self, host: &dyn Host, starts: &[u64]) -> Res<Vec<Option<Listed>>> {
        let Some((ix, _)) = &self.kinds else { return Ok(vec![None; starts.len()]) };
        let top = self.top.get(|| Self::top_of(ix, &host.read(&ix.top, 0, None)?))?;
        let page_of = |start: u64| top.partition_point(|p| p.0 <= start).checked_sub(1);
        let mut pages: Vec<usize> = starts.iter().filter_map(|&s| page_of(s)).collect();
        pages.sort_unstable();
        pages.dedup();
        let missing: Vec<usize> = { let p = self.pages.lock().unwrap(); pages.iter().copied().filter(|i| !p.contains_key(i)).collect() };
        let got = host.read_all(&missing.iter().map(|&i| Want { file: ix.list.clone(), at: top[i].1, n: Some(top[i].2 as usize) }).collect::<Vec<_>>())?;
        {
            let mut p = self.pages.lock().unwrap();
            for (i, b) in missing.iter().zip(got) {
                let page = edited::read_page(&zstd::decode_all(&b[..]).map_err(|e| format!("{}: {e}", ix.list))?).ok_or_else(|| format!("{}: a page not as it should be", ix.list))?;
                p.insert(*i, Arc::new(page));
            }
        }
        let p = self.pages.lock().unwrap();
        Ok(starts.iter().map(|start| {
            let page = p.get(&page_of(*start)?)?;
            page.binary_search_by_key(start, |l| l.start).ok().map(|j| page[j])
        }).collect())
    }
    fn copy_ready(&self, host: &dyn Host, srcs: &[u64]) -> Res<Vec<(u64, Block)>> {
        if self.kinds.is_none() {
            return Ok(Vec::new());
        }
        let (listed, frames, want) = self.copy_plan(host, srcs)?;
        let got = host.read_all(&want)?;
        self.copy_made(listed, &frames, got)
    }
    /// Each block's entry (its pages read), and its frame's read; a twin's frame is its block's, read once.
    #[allow(clippy::type_complexity)]
    fn copy_plan(&self, host: &dyn Host, srcs: &[u64]) -> Res<(Vec<(u64, Listed)>, Vec<(u64, u64)>, Vec<Want>)> {
        let Some((ix, _)) = &self.kinds else { return Ok(Default::default()) };
        let starts: Vec<u64> = srcs.iter().map(|s| s & !COPY).collect();
        let listed: Vec<(u64, Listed)> = srcs.iter().copied().zip(self.listed(host, &starts)?).filter_map(|(s, l)| Some((s, l?))).collect();
        let mut frames: Vec<(u64, u64)> = listed.iter().filter(|l| l.1.len > 0).map(|l| (l.1.at, l.1.len)).collect();
        frames.sort_unstable();
        frames.dedup();
        let file_of = |at: u64| ix.files.partition_point(|f| f.start <= at).max(1) - 1;
        let want = frames.iter().map(|&(at, n)| { let f = file_of(at); Want { file: ix.files[f].file.clone(), at: at - ix.files[f].start, n: Some(n as usize) } }).collect();
        Ok((listed, frames, want))
    }
    fn copy_made(&self, listed: Vec<(u64, Listed)>, frames: &[(u64, u64)], got: Vec<Vec<u8>>) -> Res<Vec<(u64, Block)>> {
        let Some((ix, from)) = &self.kinds else { return Ok(Vec::new()) };
        let bytes: HashMap<u64, Vec<u8>> = frames.iter().map(|f| f.0).zip(got).collect();
        listed.into_iter().map(|(s, l)| {
            let z = if l.len > 0 { &bytes[&l.at][..] } else { &[][..] };
            let m = edited::read_frame(z, l.count, *from).ok_or_else(|| format!("{}: a block's metadata not as it should be", ix.list))?;
            Ok((s, Arc::new(m)))
        }).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Every date a where may say, against every block of a few edits: none skipped that has one.
    #[test]
    fn a_block_skipped_has_no_row_that_passes() {
        let day = |t: i64| (t - edited::EPOCH) as u64 / 86400 + 1;
        let at = edited::parse_time("2026-11-26T01:00:00Z").unwrap();
        // (Days alone to the second they're known from, that day's too.)
        let edit = |t: i64| if t < at { Meta { time: t - (t - edited::EPOCH) % 86400, exact: false, version: 1 } } else { Meta { time: t, exact: true, version: 1 } };
        let times: Vec<i64> = [-900 * 86400, -40 * 86400, -86400, -3700, -1, 0, 1, 82799, 82800, 86400 * 3].map(|d| at + d).to_vec();
        let mut said: Vec<String> = times.iter().flat_map(|&t| { let f = edited::format_time(t); [f[..4].into(), f[..7].into(), f[..10].into(), f[..13].into(), f] }).collect();
        said.extend(["", "2026-11-26T", "2026-11-26 01:00:00", "2026-11-26T23:59:59Z", "2026-11-26T24", "3", "x"].map(String::from));
        let (mut skipped, mut read) = (0, 0);
        for a in &times {
            for b in &times {
                let (lo, hi) = (*a.min(b), *a.max(b));
                let (days, rows) = (Days { newest: day(hi), oldest: day(lo) }, [edit(lo), edit(hi)]);
                assert!(rows.iter().all(|m| rank(m) <= days.most()));
                assert_eq!(rank(&rows[0]).total_cmp(&rank(&rows[1])), edited::time_text(&rows[0]).cmp(&edited::time_text(&rows[1])));
                for s in &said {
                    for (from, to) in [(true, false), (false, true), (true, true)] {
                        let mut d = Dates::default();
                        if from { d.from(s.clone()) }
                        if to { d.to(s.clone()) }
                        let may = d.may(&days);
                        assert!(may || !rows.iter().any(|m| d.has(m)), "{d:?} {rows:?}");
                        if may { read += 1 } else { skipped += 1 }
                    }
                }
            }
        }
        assert!(skipped > 1000 && read > 1000, "{skipped} {read}");
        assert!(!Dates { from: Some("2".into()), to: None }.may(&Days { newest: 0, oldest: 0 }), "none known: none passes");
    }
}
