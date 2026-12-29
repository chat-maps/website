// SPDX-License-Identifier: AGPL-3.0-only
// What reaches each smallest square (#1391; goblin-rs reach.rs makes them, and says how they're written).
// A tile's records are as big as it, so what's at a point may be in any tile above it, up to the
// world's: most of what's read there is elsewhere. So each smallest square (a tile with none in it,
// or a part of one that has none) has a list of what reaches it from any other tile: its block,
// its place there, and a mask of the square, 16 by 16: where it's edge, where it's inside, where
// neither. A place's query then reads its squares' own tiles' blocks, as ever, and of the others'
// only those that the lists say; and the masks say of most huge shapes whether they reach it.
use crate::host::Want as Read;
use crate::outline::Square;
use crate::shapes::Place;
use crate::tiles::{tile_box, Area, Data, Row, TileAt};
use crate::Res;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

const N: usize = 16;
/// A square's cells, each two bits, west to east and south to north.
const MASK: usize = N * N / 4;
const EDGE: u8 = 1;
const INSIDE: u8 = 2;

type Cell = [i64; 3];
/// Where a row is in a square: its box, and its mask.
pub type Part = ([f64; 4], [u8; MASK]);

/// index.json's: the pages' file and each one's length, a page for each piece of the tiles' list,
/// and where each of the lists' files starts.
#[derive(Deserialize)]
pub struct Said {
    file: String,
    pages: Vec<u64>,
    parts: Vec<u64>,
}
#[derive(Clone, Copy)]
struct Leaf {
    cell: Cell,
    bbox: [f64; 4],
    /// Its list: where it is in them all, and its length (0: nothing reaches it).
    at: u64,
    n: u64,
}
#[derive(Default)]
pub struct Lists {
    pages: Mutex<HashMap<usize, Arc<Vec<Leaf>>>>,
    lists: Mutex<HashMap<u64, Arc<List>>>,
}
/// Blocks by where they start, and of each, records by their place in it.
type List = Vec<(u64, Vec<(u32, [u8; MASK])>)>;
/// What an area's squares say: which tiles are to be read as ever, and of the others', which records.
pub struct Reached {
    pub own: HashSet<u64>,
    pub blocks: HashMap<u64, HashMap<u32, Arc<Vec<Part>>>>,
}
impl Reached {
    /// Whether a tile's part is to be read.
    pub fn wants(&self, t: &TileAt, at: u64) -> bool {
        self.own.contains(&t.offset) || self.blocks.contains_key(&at)
    }
    /// The rows of a tile's part that it says are near, each with where it is.
    pub fn of(&self, t: &TileAt, at: u64, rows: &mut Vec<Row>) {
        if !self.own.contains(&t.offset) {
            let of = self.blocks.get(&at);
            rows.retain_mut(|r| { r.parts = of.and_then(|o| o.get(&r.rec().n)).cloned(); r.parts.is_some() });
        }
    }
}

/// What a row's squares say of a place all in them: Square::All, it reaches it; None, it doesn't.
pub fn told(parts: &[Part], place: &Place) -> Square {
    let mut out = Square::None;
    for (b, m) in parts {
        let (w, h) = ((b[2] - b[0]) / N as f64, (b[3] - b[1]) / N as f64);
        // (One of its points in a cell that's all inside.)
        for p in place.starts() {
            let (x, y) = ((p[0] - b[0]) / w, (p[1] - b[1]) / h);
            if x > 0.0 && y > 0.0 && x < N as f64 && y < N as f64 && get(m, x as usize, y as usize) == INSIDE {
                return Square::All;
            }
        }
        if out == Square::None && place.near(b) {
            let q = &place.bbox;
            let f = |v: f64| v.clamp(0.0, (N - 1) as f64) as usize;
            // (A cell over: what's between two.)
            let ([x0, x1], [y0, y1]) = ([f((q[0] - b[0]) / w - 0.01), f((q[2] - b[0]) / w + 0.01)], [f((q[1] - b[1]) / h - 0.01), f((q[3] - b[1]) / h + 0.01)]);
            if (y0..=y1).any(|y| (x0..=x1).any(|x| get(m, x, y) > 0 && place.near(&[b[0] + x as f64 * w, b[1] + y as f64 * h, b[0] + (x + 1) as f64 * w, b[1] + (y + 1) as f64 * h]))) {
                out = Square::Some;
            }
        }
    }
    out
}
fn get(m: &[u8; MASK], x: usize, y: usize) -> u8 {
    m[(y * N + x) / 4] >> (2 * ((y * N + x) % 4)) & 3
}

fn uv(b: &[u8], p: &mut usize) -> Option<u64> {
    let (mut n, mut s) = (0u64, 0);
    loop {
        let c = *b.get(*p)?;
        *p += 1;
        n |= ((c & 127) as u64) << s;
        s += 7;
        if c < 128 {
            return Some(n);
        }
    }
}
fn page_of(b: &[u8]) -> Option<Vec<Leaf>> {
    let (mut p, mut cell) = (0, [0i64; 3]);
    let (n, mut at) = (uv(b, &mut p)?, uv(b, &mut p)?);
    let out = (0..n).map(|_| {
        for c in &mut cell {
            let v = uv(b, &mut p)?;
            *c += (v >> 1) as i64 ^ -((v & 1) as i64);
        }
        let n = uv(b, &mut p)?;
        at += n;
        Some(Leaf { cell, bbox: tile_box(cell[0] as u32, cell[1], cell[2]), at: at - n, n })
    }).collect::<Option<_>>()?;
    (p == b.len()).then_some(out)
}
fn list_of(b: &[u8]) -> Option<List> {
    let (mut p, mut at) = (0, 0);
    let n = uv(b, &mut p)?;
    let mut out: List = (0..n).map(|_| {
        at += uv(b, &mut p)?;
        let (k, mut i) = (uv(b, &mut p)?, 0);
        let of = (0..k).map(|_| { i += uv(b, &mut p)?; Some((i as u32, [0; MASK])) }).collect::<Option<_>>()?;
        Some((at, of))
    }).collect::<Option<_>>()?;
    for r in out.iter_mut().flat_map(|b| &mut b.1) {
        let kind = *b.get(p)?;
        p += 1;
        if kind == 0 {
            r.1 = [INSIDE * 0x55; MASK];
        } else {
            r.1.copy_from_slice(b.get(p..p + MASK)?);
            p += MASK;
        }
    }
    (p == b.len()).then_some(out)
}

impl Data {
    /// The pages of an area's squares: their places among the pages, of those there are.
    fn reach_pages(&self, area: &Area) -> Vec<usize> {
        let Some(s) = self.reach.as_ref().filter(|_| area.ring) else { return Vec::new() };
        self.piece_places(area).into_iter().filter(|&i| s.pages.get(i).is_some_and(|n| *n > 0)).collect()
    }
    /// Those not had yet: to be read with the tiles' list's pieces, then given to reach_paged.
    pub fn reach_wants(&self, area: &Area) -> Vec<(usize, Read)> {
        let pages = self.reach_pages(area);
        let had = self.reach_had.pages.lock().unwrap();
        pages.into_iter().filter(|i| !had.contains_key(i)).filter_map(|i| {
            let s = self.reach.as_ref()?;
            Some((i, Read { file: s.file.clone(), at: s.pages[..i].iter().sum(), n: Some(s.pages[i] as usize) }))
        }).collect()
    }
    pub fn reach_paged(&self, got: impl Iterator<Item = (usize, Vec<u8>)>) -> Res<()> {
        for (i, b) in got {
            let page = page_of(&self.unpack_one(&b)?).ok_or("a page of what reaches each square: not as it should be")?;
            self.reach_had.pages.lock().unwrap().insert(i, Arc::new(page));
        }
        Ok(())
    }
    /// An area's squares, and which of the tiles it's in are theirs (each's: the smallest it's in).
    /// None: it isn't read by them.
    fn squares(&self, area: &Area, tiles: &[TileAt]) -> Res<Option<(Vec<Leaf>, HashSet<u64>)>> {
        if self.reach.is_none() || !area.ring {
            return Ok(None);
        }
        let new = self.reach_wants(area);
        let want: Vec<Read> = new.iter().map(|w| w.1.clone()).collect();
        self.reach_paged(new.iter().map(|w| w.0).zip(self.host.read_all(&want)?))?;
        let leaves: Vec<Leaf> = {
            let had = self.reach_had.pages.lock().unwrap();
            self.reach_pages(area).iter().filter_map(|i| had.get(i)).flat_map(|p| p.iter()).filter(|l| area.meets(&l.bbox)).copied().collect()
        };
        let of: HashMap<Cell, u64> = tiles.iter().map(|t| (t.cell, t.offset)).collect();
        let own = leaves.iter().filter_map(|l| (0..=l.cell[0]).find_map(|k| of.get(&[l.cell[0] - k, l.cell[1] >> k, l.cell[2] >> k]).copied())).collect();
        Ok(Some((leaves, own)))
    }
    /// How many tiles an area's rows are looked for in: of those it's in, its squares' own, where
    /// lists say what's in the rest.
    pub fn looked_in(&self, area: &Area, tiles: &[TileAt]) -> Res<usize> {
        Ok(self.squares(area, tiles)?.map_or(tiles.len(), |s| s.1.len()))
    }
    /// What reaches an area's squares, of the tiles it's in, whose parts (of each tile: where, and how
    /// long) are to be read. None: they're to be read as they are.
    pub fn reached(&self, area: &Area, tiles: &[TileAt], parts: &[Vec<(u64, u64)>]) -> Res<Option<Reached>> {
        let (Some(said), Some((leaves, own))) = (&self.reach, self.squares(area, tiles)?) else { return Ok(None) };
        let mut had = self.reach_had.lists.lock().unwrap();
        let new: Vec<&Leaf> = leaves.iter().filter(|l| l.n > 0 && !had.contains_key(&l.at)).collect();
        // (Lists of more bytes than what they might save: that's read, not them.)
        let others: u64 = tiles.iter().zip(parts).filter(|(t, _)| !own.contains(&t.offset)).flat_map(|(_, p)| p).map(|p| p.1).sum();
        if new.iter().map(|l| l.n).sum::<u64>() > others {
            return Ok(None);
        }
        let want: Vec<Read> = new.iter().map(|l| {
            let i = said.parts.partition_point(|&s| s <= l.at).max(1) - 1;
            Read { file: format!("reach.{i}.bin"), at: l.at - said.parts[i], n: Some(l.n as usize) }
        }).collect();
        for (l, b) in new.iter().zip(self.host.read_all(&want)?) {
            had.insert(l.at, Arc::new(list_of(&self.unpack_one(&b)?).ok_or("what reaches a square: not as it should be")?));
        }
        let mut blocks: HashMap<u64, HashMap<u32, Vec<Part>>> = HashMap::new();
        for l in leaves.iter().filter(|l| l.n > 0) {
            for (at, of) in had[&l.at].iter() {
                for (i, m) in of {
                    // (Its cells there, if it's only near.)
                    let part = (l.bbox, *m);
                    let near = area.outline.as_ref().map_or_else(|| in_box(&part, &area.bbox), |o| told(&[part], o) != Square::None);
                    if near {
                        blocks.entry(*at).or_default().entry(*i).or_default().push(part);
                    }
                }
            }
        }
        Ok(Some(Reached { own, blocks: blocks.into_iter().map(|(at, of)| (at, of.into_iter().map(|(i, p)| (i, Arc::new(p))).collect())).collect() }))
    }
}
/// Whether it's in any cell that a box meets.
fn in_box((b, m): &Part, q: &[f64; 4]) -> bool {
    let (w, h) = ((b[2] - b[0]) / N as f64, (b[3] - b[1]) / N as f64);
    let f = |v: f64| v.clamp(0.0, (N - 1) as f64) as usize;
    let ([x0, x1], [y0, y1]) = ([f((q[0] - b[0]) / w - 0.01), f((q[2] - b[0]) / w + 0.01)], [f((q[1] - b[1]) / h - 0.01), f((q[3] - b[1]) / h + 0.01)]);
    (y0..=y1).any(|y| (x0..=x1).any(|x| get(m, x, y) > 0))
}
