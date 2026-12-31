// SPDX-License-Identifier: AGPL-3.0-only
//! A read that may stop before its last row: a limit's, any rows it wants a few blocks or tiles
//! at a time; or order by area(shape) (or popularity) desc's, the most first, by what the by-kind
//! copy's refs say is the most of any under each.
//! It keeps the rows it has given: asked the same again, it gives those first.
use crate::kinds::Ref;
use crate::lastedit::Dates;
use crate::table::Engine;
use crate::tiles::{rows_of, Area, Data, Row, Tag, TileAt};
use crate::Res;
use rayon::prelude::*;
use rustc_hash::FxHashSet;
use std::collections::VecDeque;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum By {
    Popularity,
    /// area(shape)'s: at most what the copy says is its rows' most, of their sizes (tiledec size_of).
    Area,
    /// line_length(shape)'s: at most what the copy says is its longest (#1267).
    Length,
    /// edited's: no later than its block's newest day (#1264). Its list says that of blocks alone.
    Edited,
}
/// What's still to read: a ref of the copy's (its kinds: Few's), blocks by their numbers in the
/// tag index, a tile, or all of it, as a read with no limit is.
pub enum Left {
    Ref(Ref),
    Blocks(VecDeque<u64>),
    /// The complete tag index's (#877): blocks of the tiles, by their numbers in it.
    Tix(VecDeque<u32>),
    Tile(Box<TileAt>),
    /// Pieces of the tiles' list (Data::piece_places'), their tiles not listed yet.
    Pieces(VecDeque<usize>),
    Whole,
}
/// One tag-list's: an in's has one for each value.
pub struct Way {
    pub tags: Vec<Tag>,
    pub said: Option<String>,
    pub kinds: Vec<u64>,
    pub left: VecDeque<Left>,
}
struct Rated {
    most: f64,
    sure: bool,
    row: Row,
    way: usize,
}
pub struct Few {
    ways: Vec<Way>,
    area: Area,
    points: [f64; 4],
    by: Option<By>,
    dates: Option<Dates>,
    /// How many to read next, and (by size) how many rows to say.
    step: usize,
    want: usize,
    seen: FxHashSet<(u8, i64)>,
    /// (By size.) Refs to read, the least first, and rows not said yet.
    refs: Vec<(f64, usize, Ref)>,
    rated: Vec<Rated>,
    pub rows: Vec<(Row, usize)>,
    done: bool,
    /// Stopped by an error, part way: not one to go on with.
    pub broken: bool,
}

impl Few {
    pub fn new(d: &Data, ways: Vec<Way>, area: Area, points: [f64; 4], by: Option<By>, dates: Option<Dates>, limit: Option<usize>) -> Res<Few> {
        let mut f = Few { ways, area, points, by, dates, step: if by.is_some() { limit.unwrap_or(0).max(4) } else { 2 }, want: limit.unwrap_or(64).max(1), seen: Default::default(), refs: Vec::new(), rated: Vec::new(), rows: Vec::new(), done: false, broken: false };
        if by.is_some() {
            for (i, w) in f.ways.iter_mut().enumerate() {
                let refs = w.left.drain(..).filter_map(|l| if let Left::Ref(r) = l { Some(r) } else { None }).collect();
                f.refs.extend(rated(d, refs, by, &f.dates)?.into_iter().map(|(most, r)| (most, i, r)));
            }
        }
        Ok(f)
    }
    pub fn said(&self, way: usize) -> &str {
        self.ways[way].said.as_deref().unwrap_or("")
    }
    /// Whether there's a row at a place, reading till there is or there are no more.
    pub fn at(&mut self, e: &Engine, i: usize) -> Res<bool> {
        while i >= self.rows.len() && !self.done {
            self.broken = true;
            match self.by {
                None => self.some(e.data()?)?,
                Some(_) => self.most(e)?,
            }
            self.broken = false;
        }
        Ok(i < self.rows.len())
    }

    fn fits(&self, r: &Row) -> bool {
        self.area.outline.as_ref().is_none_or(|o| o.has([r.x as f64 / 1e7, r.y as f64 / 1e7]))
    }
    /// Whether it's of the dates asked for: by its block's metadata, read before.
    fn dated(&self, d: &Data, r: &Row) -> Res<bool> {
        let Some(dates) = &self.dates else { return Ok(true) };
        Ok(crate::table::edit_of(d, std::iter::empty(), r)?.is_some_and(|m| dates.has(&m)))
    }
    /// The next few of any.
    fn some(&mut self, d: &Data) -> Res<()> {
        let Some(at) = self.ways.iter().position(|w| !w.left.is_empty()) else {
            self.done = true;
            return Ok(());
        };
        let (n, w) = (self.step, &mut self.ways[at]);
        let got = match w.left.pop_front().unwrap() {
            Left::Ref(first) => {
                let mut refs = vec![first];
                while refs.len() < n && matches!(w.left.front(), Some(Left::Ref(r)) if (r.level > 0) == (refs[0].level > 0)) {
                    let Some(Left::Ref(r)) = w.left.pop_front() else { unreachable!() };
                    refs.push(r);
                }
                if refs[0].level > 0 {
                    let under = d.refs_under(&[(refs.iter().collect(), &w.tags, &w.kinds)], &self.area)?.remove(0);
                    // (Those all in the place first: what's at its edge may be none of its.)
                    let mut under: Vec<Ref> = d.dated(vec![under], &self.dates)?.remove(0);
                    under.sort_by_key(|r| !d.all_in(&self.area, &r.bbox));
                    under.into_iter().rev().for_each(|r| w.left.push_front(Left::Ref(r)));
                    return Ok(());
                }
                d.blocks_rows(&[(refs.iter().map(|r| ((r.at, r.len), &r.big)).collect(), &w.tags)], &self.area, &self.points)?.remove(0)
            }
            Left::Blocks(mut list) => {
                let some: Vec<u64> = list.drain(..list.len().min(4 * n)).collect();
                if !list.is_empty() {
                    w.left.push_front(Left::Blocks(list));
                }
                let at = d.dated_at(d.indexed(&[&some])?.remove(0), &self.dates)?;
                d.blocks_rows(&[(at.iter().map(|(s, b)| (*s, b)).collect(), &w.tags)], &self.area, &self.points)?.remove(0)
            }
            Left::Tix(mut list) => {
                let some: Vec<u32> = list.drain(..list.len().min(4 * n)).collect();
                if !list.is_empty() {
                    w.left.push_front(Left::Tix(list));
                }
                vec![d.tix_rows(&some, &w.tags, &self.area, &self.points)?]
            }
            Left::Tile(first) => {
                let mut tiles = vec![*first];
                while tiles.len() < n && matches!(w.left.front(), Some(Left::Tile(_))) {
                    let Some(Left::Tile(t)) = w.left.pop_front() else { unreachable!() };
                    tiles.push(*t);
                }
                d.parts_of(&tiles, &w.tags, &self.area)?.into_par_iter().map(|(_, bigs, raw, src, at)| Ok(rows_of(&raw, (src, at), &w.tags, &bigs, &self.area.bbox, &self.points, false, &d.hide.at(at)?))).collect::<Res<_>>()?
            }
            Left::Pieces(mut list) => {
                // (A few pieces' tiles, ahead of the rest of the pieces.)
                let some: Vec<usize> = list.drain(..list.len().min(n)).collect();
                if !list.is_empty() {
                    w.left.push_front(Left::Pieces(list));
                }
                let mut tiles = d.piece_tiles(&some, &self.area)?;
                d.sort_tiles(&self.area, &mut tiles);
                tiles.into_iter().rev().for_each(|t| w.left.push_front(Left::Tile(Box::new(t))));
                return Ok(());
            }
            Left::Whole => vec![d.query(&w.tags, Area { bbox: self.area.bbox, outline: self.area.outline.clone(), ring: false, bare: false }, self.points, &self.dates)?],
        };
        self.step *= 2;
        for r in got.into_iter().flatten() {
            if self.fits(&r) && self.seen.insert((r.rec().t, r.rec().id)) {
                self.rows.push((r, at));
            }
        }
        Ok(())
    }

    /// The next with the most: at least `want`, or all there are.
    fn most(&mut self, e: &Engine) -> Res<()> {
        let (d, by, mut n) = (e.data()?, self.by, self.want);
        self.want *= 2;
        loop {
            // (Both with the most last.)
            self.refs.sort_by(|a, b| a.0.total_cmp(&b.0));
            let unread = self.refs.last().map_or(f64::NEG_INFINITY, |r| r.0);
            loop {
                self.rated.sort_by(|a, b| a.most.total_cmp(&b.most));
                while n > 0 && self.rated.last().is_some_and(|r| r.sure && r.most >= unread) {
                    let r = self.rated.pop().unwrap();
                    self.rows.push((r.row, r.way));
                    n -= 1;
                }
                if n == 0 {
                    return Ok(());
                }
                if self.rated.last().is_none_or(|r| r.most < unread) {
                    break;
                }
                // (Their shapes, to say: of those that may have more than the first that's sure.)
                let least = self.rated.iter().rev().find(|r| r.sure).map_or(unread, |r| r.most.max(unread));
                let ask: Vec<usize> = (0..self.rated.len()).rev().take_while(|&i| self.rated[i].most >= least).filter(|&i| !self.rated[i].sure).collect();
                e.bigs_ahead(&ask.iter().map(|&i| self.rated[i].row.clone()).collect::<Vec<_>>(), crate::log::Fate::Used)?;
                for i in ask {
                    let row = &self.rated[i].row;
                    self.rated[i].most = or_least(e.most_of(by.unwrap(), row)?);
                    self.rated[i].sure = true;
                }
            }
            if self.refs.is_empty() {
                self.done = true;
                return Ok(());
            }
            // (Not those that can't be of this n: with no more than the n-th there is.)
            let floor = self.rated.iter().rev().filter(|r| r.sure).nth(n - 1).map_or(f64::NEG_INFINITY, |r| r.most);
            let from = self.refs.len().saturating_sub(self.step).max(self.refs.partition_point(|r| r.0 <= floor)).min(self.refs.len() - 1);
            // (Nothing's sure before all that may have any are read: those at once.)
            let from = from.min(self.refs.partition_point(|r| r.0 < f64::INFINITY));
            let (dirs, blocks): (Vec<_>, Vec<_>) = self.refs.split_off(from).into_iter().partition(|r| r.2.level > 0);
            if !blocks.is_empty() {
                self.step *= 2;
            }
            // (Those of all the ways, together.)
            let of = |refs: &[(f64, usize, Ref)], way| (0..refs.len()).filter(|&i| refs[i].1 == way).collect::<Vec<_>>();
            if !dirs.is_empty() {
                let each: Vec<(Vec<&Ref>, &[Tag], &[u64])> = self.ways.iter().enumerate().map(|(way, w)| (of(&dirs, way).into_iter().map(|i| &dirs[i].2).collect(), &w.tags[..], &w.kinds[..])).collect();
                for (way, under) in d.refs_under(&each, &self.area)?.into_iter().enumerate() {
                    self.refs.extend(rated(d, under, by, &self.dates)?.into_iter().map(|(most, r)| (most, way, r)));
                }
            }
            if blocks.is_empty() {
                continue;
            }
            let found = d.blocks_rows_with(&self.ways.iter().enumerate().map(|(way, w)| (of(&blocks, way).into_iter().map(|i| ((blocks[i].2.at, blocks[i].2.len), &blocks[i].2.big)).collect(), &w.tags[..])).collect::<Vec<_>>(), &self.area, &self.points, by == Some(By::Edited) || self.dates.is_some())?;
            if by == Some(By::Edited) || self.dates.is_some() {
                d.edits.ready(&*d.host, &blocks.iter().map(|r| crate::lastedit::of_copy(r.2.at)).collect::<Vec<_>>())?;
            }
            for (way, got) in found.into_iter().enumerate() {
                let of: Vec<_> = blocks.iter().filter(|r| r.1 == way).collect();
                // (A length not known yet: no more than its block's longest.)
                for (at_most, row) in of.iter().zip(got).flat_map(|(r, rows)| rows.into_iter().map(|row| (r.0, row))) {
                    if self.fits(&row) && self.dated(d, &row)? && self.seen.insert((row.rec().t, row.rec().id)) {
                        let by = by.unwrap();
                        let (most, sure) = e.told(by, &row).map_or_else(|| (if by == By::Area { row.size_at_most() } else { at_most }, false), |a| (or_least(a), true));
                        self.rated.push(Rated { most, sure, row, way });
                    }
                }
            }
        }
    }
}
/// (Null: after any number, as SQLite has it of the most first.)
pub fn or_least(v: Option<f64>) -> f64 {
    v.unwrap_or(f64::NEG_INFINITY)
}
pub fn popularity(r: &Row) -> i64 {
    r.tile.get(r.rec(), "@pop").and_then(|v| v.parse().ok()).unwrap_or(0)
}
/// Refs that may have any of the dates, each with the most its rows can be.
fn rated(d: &Data, refs: Vec<Ref>, by: Option<By>, dates: &Option<Dates>) -> Res<Vec<(f64, Ref)>> {
    if by == Some(By::Edited) {
        return d.newest(refs, dates);
    }
    Ok(d.dated(vec![refs], dates)?.remove(0).into_iter().map(|r| (most(&r, by), r)).collect())
}
fn most(r: &Ref, by: Option<By>) -> f64 {
    match by {
        Some(By::Popularity) => r.pop.map_or(f64::INFINITY, |p| p as f64),
        // (Data::newest's to say.)
        Some(By::Edited) => f64::INFINITY,
        Some(By::Length) => r.long.map_or(f64::INFINITY, crate::codec::sixteenth),
        _ => r.most.map_or(f64::INFINITY, |k| crate::jsmath::round(crate::codec::sixteenth(k))),
    }
}
