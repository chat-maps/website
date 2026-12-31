// SPDX-License-Identifier: AGPL-3.0-only
//! A read of more than is held at once: its tiles some at a time, each batch dropped before the
//! next. A region's cut's are read so; the planet's are read together, as each read is a wait and
//! what it all comes to is to be told a budget first, and unpacked so. A row is its id alone till the query asks for a column that takes
//! more: then its tags, or its shape too, are made, and the batches after come with them.
use std::hash::BuildHasher;
use crate::table::Engine;
use crate::outline::Square;
use crate::tiledec::{self, Id};
use crate::tiles::{has, rows_of, Area, Bigs, Data, Packed, Row, Tag, TileAt};
use crate::{geometry, Res};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::Cell;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

/// How much of a row is made.
#[derive(Clone, Copy, PartialEq, PartialOrd, Debug)]
pub enum Made {
    Ids,
    /// Its tags, and not where it is.
    Tags,
    All,
}

pub struct Scan {
    pub by: Option<String>,
    /// (None: away, reading the next batch.)
    reader: Option<Reader>,
    ahead: Option<std::thread::JoinHandle<(Reader, Res<Vec<Part>>)>>,
    made: Made,
    parts: Vec<Part>,
    part: usize,
    i: usize,
    /// How many rows it's had so far.
    pub had: usize,
    /// Or the rows counted by their values of these tags: a batch's counts, in place of its parts.
    keys: Option<Arc<Vec<String>>>,
    pub groups: Vec<Group>,
    /// The planet's: each part's metadata's block, in order.
    pub srcs: Vec<u64>,
}
/// Values of some tags (None: not the tag), and how many rows have them.
pub type Group = (Vec<Option<String>>, u64);
/// Counts of parts of the rows, as one's of them all. (In shards, by their values' hashes: of a
/// million values, joining each thread's into one took longer than the counting.)
pub fn grouped(each: impl ParallelIterator<Item = Vec<Group>>) -> Vec<Group> {
    const SHARDS: usize = 32;
    type Counts = FxHashMap<Vec<Option<String>>, u64>;
    // (Bits of it that a map doesn't place its own by: not the lowest, nor the top seven.)
    let shard = |k: &Vec<Option<String>>| (rustc_hash::FxBuildHasher.hash_one(k) >> 50) as usize & (SHARDS - 1);
    let mine: Vec<Vec<Counts>> = each.fold(Vec::new, |mut m: Vec<Counts>, l| {
        m.resize_with(SHARDS, Counts::default);
        l.into_iter().for_each(|(k, n)| *m[shard(&k)].entry(k).or_default() += n);
        m
    }).filter(|m| !m.is_empty()).collect();
    let mut shards: Vec<Vec<Counts>> = (0..SHARDS).map(|_| Vec::with_capacity(mine.len())).collect();
    mine.into_iter().for_each(|m| shards.iter_mut().zip(m).for_each(|(s, c)| s.push(c)));
    shards.into_par_iter().map(|s| {
        let most = s.iter().map(Counts::len).max().unwrap_or(0);
        let mut all = Counts::with_capacity_and_hasher(most, Default::default());
        s.into_iter().flatten().for_each(|(k, n)| *all.entry(k).or_default() += n);
        all.into_iter().collect::<Vec<_>>()
    }).collect::<Vec<_>>().into_iter().flatten().collect()
}
struct Reader {
    tags: Vec<Tag>,
    area: Area,
    points: [f64; 4],
    tiles: Vec<TileAt>,
    /// The planet's: those parts not unpacked yet.
    packed: Option<VecDeque<Packed>>,
    next: usize,
    /// How many tiles the next batch is.
    most: usize,
    made: Made,
    /// Those there've been, in shards: a feature may be in two tiles, and in two of a tile's parts.
    seen: Vec<Mutex<FxHashSet<u64>>>,
}
struct Part {
    raw: Vec<u8>,
    /// Its block, for its rows' last edits (lastedit.rs), and where it starts (Tile's at).
    src: u64,
    at: u64,
    bigs: Arc<Bigs>,
    ids: Vec<Id>,
    /// Each id's row, once made, and how much of it.
    rows: Vec<Row>,
    made: Made,
}
const SHARDS: usize = 64;
/// Cells in from a box's edge that are sure to be in it (a tile's is rounded, and a label's point).
const EDGE: i64 = 8;
/// A tile's width in squares of its grid (Judge).
const SQUARES: i64 = 32;

/// What a record's box of cells says of it.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Fits {
    Yes,
    No,
    /// To be read, to tell.
    Maybe,
}
/// A tile's records told by their boxes alone, where they can be: in what's asked for, or not.
struct Judge {
    /// The box asked for.
    most: [i64; 4],
    /// The place's squares, if there's one: a grid from its south-west cell, 1 << shift cells a
    /// square, nx to a row; as wide again as the tile on each side (a shape reaches past it).
    grid: Option<([i64; 2], u32, i64, Vec<Square>)>,
    unknown: bool,
}
impl Judge {
    fn new(area: &Area, p: &[f64; 4], tile: &[f64; 4]) -> Judge {
        let cells = |b: &[f64; 4]| { let ((w, s), (e, n)) = (geometry::cell(&[b[0], b[1]]), geometry::cell(&[b[2], b[3]])); [w, s, e, n] };
        let a = &area.bbox;
        let most = cells(&[a[0].max(p[0]), a[1].max(p[1]), a[2].min(p[2]), a[3].min(p[3])]);
        let Some(o) = &area.outline else { return Judge { most, grid: None, unknown: false } };
        let tile = cells(tile);
        let (w, h) = ((tile[2] - tile[0]).max(1), (tile[3] - tile[1]).max(1));
        let shift = ((w / SQUARES).max(1) as u64).ilog2();
        let from = [tile[0] - w, tile[1] - h];
        let lines = |n: i64| (3 * n >> shift) + 1;
        let (nx, ny) = (lines(w), lines(h));
        let xs: Vec<f64> = (0..=nx).map(|i| geometry::from_cell(from[0] + (i << shift), 0)[0]).collect();
        let ys: Vec<f64> = (0..=ny).map(|i| geometry::from_cell(0, from[1] + (i << shift))[1]).collect();
        let squares = if area.ring { Some(o.squares_told(&xs, &ys)) } else { o.squares(&xs, &ys) };
        let grid = squares.map(|s| (from, shift, nx, s));
        Judge { most, unknown: grid.is_none(), grid }
    }
    fn fits(&self, b: Option<[i64; 4]>) -> Fits {
        let (Some(b), m) = (b, &self.most) else { return Fits::Maybe };
        let b = [b[0] - EDGE, b[1] - EDGE, b[2] + EDGE, b[3] + EDGE];
        if b[0] > m[2] || b[1] > m[3] || b[2] < m[0] || b[3] < m[1] {
            return Fits::No;
        }
        let boxed = b[0] >= m[0] && b[1] >= m[1] && b[2] <= m[2] && b[3] <= m[3];
        let Some((from, shift, nx, squares)) = &self.grid else { return if boxed && !self.unknown { Fits::Yes } else { Fits::Maybe } };
        let [x0, y0, x1, y1] = [b[0] - from[0], b[1] - from[1], b[2] - from[0], b[3] - from[1]].map(|v| v >> shift);
        if x0 < 0 || y0 < 0 || x1 >= *nx || y1 >= squares.len() as i64 / nx {
            return Fits::Maybe;
        }
        let first = squares[(y0 * nx + x0) as usize];
        if first == Square::Some || (x0, y0) != (x1, y1) && (y0..=y1).any(|y| squares[(y * nx + x0) as usize..=(y * nx + x1) as usize].iter().any(|s| *s != first)) {
            return Fits::Maybe;
        }
        match first {
            Square::None => Fits::No,
            _ if boxed => Fits::Yes,
            _ => Fits::Maybe,
        }
    }
}

impl Part {
    /// Its records at these places among the tile's, in order.
    fn at(&self, ids: &[Id], shapes: bool) -> tiledec::Tile {
        let (n, k) = (Cell::new(0), Cell::new(0));
        tiledec::decode_as(&self.raw, &|_, _| {
            let at = n.replace(n.get() + 1);
            let wanted = ids.get(k.get()).is_some_and(|i| i.at == at);
            k.set(k.get() + wanted as usize);
            wanted
        }, shapes)
    }
    fn make(&mut self, made: Made) {
        if made <= self.made {
            return;
        }
        if self.ids.is_empty() {
            self.made = made;
            return;
        }
        let mut tile = self.at(&self.ids, made == Made::All);
        (tile.src, tile.at) = (self.src, self.at);
        let tile = Arc::new(tile);
        self.rows = (0..tile.recs.len()).filter_map(|at| if made == Made::All { Row::of(&tile, at, &self.bigs) } else { Some(Row::bare(&tile, at)) }).collect();
        assert!(self.rows.len() == self.ids.len(), "a tile's records, read again, aren't those they were");
        self.made = made;
    }
}

impl Scan {
    pub fn new(d: &Data, tags: Vec<Tag>, by: Option<String>, area: Area, points: [f64; 4]) -> Res<Option<Scan>> {
        let Some((area, tiles)) = d.scanned(&tags, area)? else { return Ok(None) };
        let packed = if d.cut() { None } else { Some(d.parts_packed(&tiles, &tags, &area)?) };
        let srcs = packed.iter().flatten().map(|p| p.src).collect();
        let reader = Reader { tags, area, points, tiles, packed, next: 0, most: rayon::current_num_threads(), made: Made::Ids, seen: (0..SHARDS).map(|_| Mutex::default()).collect() };
        Ok(Some(Scan { by, reader: Some(reader), ahead: None, made: Made::Ids, parts: Vec::new(), part: 0, i: 0, had: 0, keys: None, groups: Vec::new(), srcs }))
    }
    /// From its start, counts by these tags' values, not rows.
    pub fn count_by(&mut self, keys: Arc<Vec<String>>) {
        self.keys = Some(keys);
    }
    pub fn done(&self) -> bool {
        self.part >= self.parts.len() && self.groups.is_empty()
    }
    pub fn id(&self) -> Id {
        self.parts[self.part].ids[self.i]
    }
    pub fn step(&mut self) {
        self.i += 1;
    }
    /// How many rows there are from here on before settle next has to be asked; and past them.
    pub fn left(&self) -> usize {
        self.parts[self.part].ids.len() - self.i
    }
    pub fn pass(&mut self) {
        self.i = self.parts[self.part].ids.len();
    }
    /// On to a row that's there, reading more if need be.
    pub fn settle(&mut self, e: &'static Engine) -> Res<()> {
        loop {
            if !self.groups.is_empty() {
                return Ok(());
            }
            match self.parts.get(self.part) {
                Some(p) if self.i < p.ids.len() => return Ok(()),
                Some(_) => {
                    self.part += 1;
                    self.i = 0;
                }
                None => {
                    if !self.more(e)? {
                        return Ok(());
                    }
                }
            }
        }
    }
    /// The row it's at, with this much of it: from now on, all of them.
    /// (A part whose rows were all made to tell whose they are has them: that says nothing of the rest.)
    pub fn row(&mut self, made: Made) -> &Row {
        self.made = if made > self.made { made } else { self.made };
        if self.parts[self.part].made < made {
            self.parts[self.part..].par_iter_mut().for_each(|p| p.make(made));
        }
        &self.parts[self.part].rows[self.i]
    }

    /// The next batch, if there is one; and the one after it begun, while SQLite has this one's rows.
    fn more(&mut self, e: &'static Engine) -> Res<bool> {
        let old = std::mem::take(&mut self.parts);
        (self.part, self.i) = (0, 0);
        let (mut reader, got) = match (self.ahead.take(), self.reader.take()) {
            (Some(a), _) => a.join().map_err(|_| "the engine failed: a bug, or data it can't read".to_string())?,
            (_, Some(mut r)) => { let got = r.batch(e); (r, got) }
            _ => return Ok(false),
        };
        // (Each its own to free: on every core.)
        old.into_par_iter().for_each(drop);
        self.parts = got?;
        self.had += self.parts.iter().map(|p| p.ids.len()).sum::<usize>();
        if let Some(keys) = &self.keys {
            self.groups = grouped(self.parts.par_iter().map(|p| tiledec::tally(&p.raw, &p.ids, keys)));
            std::mem::take(&mut self.parts).into_par_iter().for_each(drop);
        }
        let made = self.made;
        self.parts.par_iter_mut().for_each(|p| p.make(made));
        reader.made = made;
        if reader.next >= reader.tiles.len() {
            return Ok(true);
        }
        // (A limit may want no more: not read ahead.)
        if cfg!(target_arch = "wasm32") || e.limited() {
            self.reader = Some(reader);
        } else {
            self.ahead = Some(std::thread::spawn(move || { let got = reader.batch(e); (reader, got) }));
        }
        Ok(true)
    }
}

impl Reader {
    fn batch(&mut self, e: &Engine) -> Res<Vec<Part>> {
        let d = e.data()?;
        // (Few to begin with: a limit may end it, and ids alone may not do.)
        let end = self.tiles.len().min(self.next + self.most);
        let mine = self.packed.as_mut().map(|p| { let n = p.partition_point(|p| p.tile < end); p.drain(..n).collect::<Vec<_>>() });
        let tiles = &self.tiles[self.next..end];
        let s = &*self;
        let raws = match mine {
            Some(some) => d.parts_unpacked(some, s.next)?,
            None => d.parts_of(tiles, &s.tags, &s.area)?,
        };
        let judges: Vec<Judge> = tiles.par_iter().map(|t| Judge::new(&s.area, &s.points, &t.bbox)).collect();
        // (What tells whether their huge shapes reach it, read together.)
        if let Some(o) = s.area.outline.as_ref().filter(|_| s.area.ring) {
            let hides = raws.iter().map(|r| Ok((r.4, d.hide.at(r.4)?))).collect::<Res<std::collections::HashMap<_, _>>>()?;
            let huge: Vec<Row> = raws.par_iter().filter(|r| !r.1.is_empty()).flat_map_iter(|(_, bigs, raw, src, at)| rows_of(raw, (*src, *at), &s.tags, bigs, &s.area.bbox, &s.points, false, &hides[at]).into_iter().filter(|r| r.huge.is_some())).collect();
            e.huge_ahead(huge.iter(), o)?;
        }
        let mut parts: Vec<Part> = raws.into_par_iter().map(|(i, bigs, raw, src, at)| s.read(e, &judges[i], bigs, raw, (src, at), &d.hide.at(at)?)).collect::<Res<_>>()?;
        s.once(&mut parts);
        self.next += tiles.len();
        self.most = (self.most * 2).min(4 * rayon::current_num_threads()).max(8);
        let made = self.made;
        parts.par_iter_mut().for_each(|p| p.make(made));
        Ok(parts)
    }

    /// A part's ids, of those wanted; its rows too, if they'll be asked for.
    fn read(&self, e: &Engine, judge: &Judge, bigs: Arc<Bigs>, raw: Vec<u8>, (src, at): (u64, u64), hide: &crate::latest::Hidden) -> Res<Part> {
        let mut p = Part { raw, src, at, bigs, ids: Vec::new(), rows: Vec::new(), made: Made::Ids };
        let fits = |r: &Row| r.fits(&self.area.bbox, &self.points) && self.area.outline.as_ref().is_none_or(|o| o.has([r.x as f64 / 1e7, r.y as f64 / 1e7]));
        // (Those that reach it: by their shapes.)
        let reach = self.area.outline.as_ref().filter(|_| self.area.ring);
        if self.made == Made::All {
            p.rows = rows_of(&p.raw, (p.src, p.at), &self.tags, &p.bigs, &self.area.bbox, &self.points, false, hide);
            p.rows = match reach {
                Some(o) => e.reaching(std::mem::take(&mut p.rows), o)?,
                None => p.rows.into_iter().filter(fits).collect(),
            };
            p.ids = p.rows.iter().map(|r| Id { t: r.rec().t, id: r.rec().id, at: u32::MAX }).collect();
            p.made = Made::All;
            return Ok(p);
        }
        let failed = std::cell::RefCell::new(None);
        p.ids = tiledec::ids(&p.raw, self.tags.is_empty(), &has(&self.tags), |id, b, made| !hide.has(id.t, id.id) && match judge.fits(b.filter(|_| reach.is_none() || !p.bigs.contains_key(&(id.t, id.id)))) {
            Fits::Yes => true,
            Fits::No => false,
            Fits::Maybe if reach.is_some() => {
                let rec = made();
                let huge = p.bigs.get(&(rec.t, rec.id));
                Row::place(&rec, &p.bigs).is_some_and(|at| Row::placed(&at, &self.area.bbox, &self.points) && match e.reaches(&rec, huge, [at.0 as f64 / 1e7, at.1 as f64 / 1e7], reach.unwrap()) {
                    Ok(is) => is,
                    Err(e) => { failed.replace(Some(e)); false }
                })
            }
            // (By where it is.)
            Fits::Maybe => Row::place(&made(), &p.bigs).is_some_and(|at| {
                Row::placed(&at, &self.area.bbox, &self.points) && self.area.outline.as_ref().is_none_or(|o| o.has([at.0 as f64 / 1e7, at.1 as f64 / 1e7]))
            }),
        });
        failed.into_inner().map_or(Ok(p), Err)
    }

    /// Without those there've been: the first of each stays.
    fn once(&self, parts: &mut [Part]) {
        let key = |i: &Id| (i.id as u64) << 2 | i.t as u64;
        // (By a hash's top bits, so that each shard is its own core's.)
        let shard = |k: u64| (k.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 58) as usize;
        let by: Vec<Vec<Vec<(u64, u32)>>> = parts.par_iter().map(|p| {
            let mut out = vec![Vec::with_capacity(p.ids.len() / SHARDS * 5 / 4); SHARDS];
            for (at, i) in p.ids.iter().enumerate() {
                let k = key(i);
                out[shard(k)].push((k, at as u32));
            }
            out
        }).collect();
        let again: Vec<(usize, u32)> = (0..SHARDS).into_par_iter().flat_map_iter(|s| {
            let mut seen = self.seen[s].lock().unwrap();
            seen.reserve(by.iter().map(|b| b[s].len()).sum());
            let mut out = Vec::new();
            for (p, b) in by.iter().enumerate() {
                out.extend(b[s].iter().filter(|(k, _)| !seen.insert(*k)).map(|&(_, at)| (p, at)));
            }
            out
        }).collect();
        by.into_par_iter().for_each(drop);
        let mut of = vec![FxHashSet::default(); parts.len()];
        for (p, at) in again {
            of[p].insert(at);
        }
        parts.par_iter_mut().zip(of).filter(|(_, gone)| !gone.is_empty()).for_each(|(p, gone)| {
            let mut n = 0..;
            p.ids.retain(|_| !gone.contains(&n.next().unwrap()));
            let mut n = 0..;
            p.rows.retain(|_| !gone.contains(&n.next().unwrap()));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shapes::{Place, Shape};

    #[test]
    fn a_box_of_cells_told_is_as_its_points_are() {
        // (A diamond with a hole, and tiles over its edges, its hole and past it.)
        let rings = vec![vec![[-80.0, 43.0], [-79.0, 44.0], [-80.0, 45.0], [-81.0, 44.0], [-80.0, 43.0]], vec![[-80.1, 43.9], [-79.9, 43.9], [-79.9, 44.1], [-80.1, 44.1], [-80.1, 43.9]]];
        let place = Arc::new(Place::new(Shape::Polygon(rings)).unwrap());
        let points = [-80.6, 43.2, -70.0, 50.0];
        let mut told = [0; 3];
        for outline in [None, Some(place)] {
            let area = Area { bbox: Area::round(points), outline, ring: false, bare: false };
            for (x, y) in (0..12).flat_map(|x| (0..12).map(move |y| (x, y))) {
                let (x, y) = (-81.2 + x as f64 * 0.2, 42.9 + y as f64 * 0.2);
                let tile = [x, y, x + 0.2, y + 0.2];
                let judge = Judge::new(&area, &points, &tile);
                let (w, s) = geometry::cell(&[x, y]);
                for i in 0..400i64 {
                    // (Boxes of many sizes, some past the tile.)
                    let (dx, dy, size) = (i * 7919 % 50_000 - 5_000, i * 104_729 % 60_000 - 5_000, 1 << (i % 15));
                    let b = [w + dx, s + dy, w + dx + size, s + dy + size];
                    let fits = judge.fits(Some(b));
                    told[fits as usize] += 1;
                    let is = |x: i64, y: i64| {
                        let p = geometry::from_cell(x, y);
                        p[0] >= points[0] && p[1] >= points[1] && p[0] <= points[2] && p[1] <= points[3] && area.outline.as_ref().is_none_or(|o| o.has(p))
                    };
                    for (x, y) in [(b[0], b[1]), (b[2], b[1]), (b[0], b[3]), (b[2], b[3]), (b[0] + size / 2, b[1] + size / 2)] {
                        assert!(fits == Fits::Maybe || (fits == Fits::Yes) == is(x, y), "{b:?} {fits:?}");
                    }
                }
                assert_eq!(judge.fits(None), Fits::Maybe);
            }
        }
        // (Most of them, by their boxes alone.)
        assert!(told[0] > 30_000 && told[1] > 30_000 && told[2] < 30_000, "{told:?}");
    }

    #[test]
    fn a_grids_squares_in_a_circle_are_as_its_points_are() {
        let mut told = [0; 3];
        for (c, m) in [([-79.38, 43.65], 20_000.0), ([-79.38, 43.65], 300.0), ([10.0, 84.0], 90_000.0), ([0.0, -0.01], 5_000.0), ([30.0, -70.0], 3_000_000.0), ([179.99, 5.0], 40_000.0)] {
            let place = Place::new(Shape::Around(c, m)).unwrap();
            let (dx, dy) = (place.bbox[2] - c[0], place.bbox[3] - c[1]);
            // (Grids over all of it, and over an edge.)
            for (w, s, size) in [(-1.3, -1.3, 2.6), (0.3, 0.2, 1.1), (-0.2, -1.05, 0.3)] {
                let line = |from: f64, by: f64| (0..=40).map(|i| from + by * i as f64 / 40.0).collect::<Vec<_>>();
                let (xs, ys) = (line(c[0] + w * dx, size * dx), line((c[1] + s * dy).max(-89.0), size * dy).into_iter().map(|y| y.min(89.0)).collect::<Vec<_>>());
                let squares = place.squares(&xs, &ys).unwrap();
                for (k, q) in squares.into_iter().enumerate() {
                    let (x, y) = (k % 40, k / 40);
                    told[q as usize] += 1;
                    for (i, j) in (0..=8).flat_map(|i| (0..=8).map(move |j| (i as f64 / 8.0, j as f64 / 8.0))) {
                        let p = [xs[x] + (xs[x + 1] - xs[x]) * i, ys[y] + (ys[y + 1] - ys[y]) * j];
                        assert!(q == Square::Some || (q == Square::All) == place.has(p), "{c:?} {m} {p:?} {q:?}");
                    }
                }
            }
        }
        assert!(told.iter().all(|n| *n > 500), "{told:?}");
    }
}
