// SPDX-License-Identifier: AGPL-3.0-only
//! A read of more of a region's cut than is held at once: its tiles some at a time, each batch
//! dropped before the next. A row is its id alone till the query asks for a column that takes
//! more: then its tags, or its shape too, are made, and the batches after come with them.
use crate::table::Engine;
use crate::tiledec::{self, Id};
use crate::tiles::{has, rows_of, Area, Bigs, Data, Row, Tag, TileAt};
use crate::{geometry, Res};
use rayon::prelude::*;
use rustc_hash::FxHashSet;
use std::cell::Cell;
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
}
struct Reader {
    tags: Vec<Tag>,
    area: Area,
    points: [f64; 4],
    tiles: Vec<TileAt>,
    next: usize,
    /// How many tiles the next batch is.
    most: usize,
    made: Made,
    /// Those there've been, in shards: a feature may be in two tiles, and in two of a tile's parts.
    seen: Vec<Mutex<FxHashSet<u64>>>,
}
struct Part {
    raw: Vec<u8>,
    bigs: Arc<Bigs>,
    ids: Vec<Id>,
    /// Each id's row, once made, and how much of it.
    rows: Vec<Row>,
    made: Made,
}
const SHARDS: usize = 64;
/// Cells in from a box's edge that are sure to be in it (a tile's is rounded, and a label's point).
const EDGE: i64 = 8;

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
        let tile = Arc::new(self.at(&self.ids, made == Made::All));
        self.rows = (0..tile.recs.len()).filter_map(|at| if made == Made::All { Row::of(&tile, at, &self.bigs) } else { Some(Row { tile: tile.clone(), at, x: 0, y: 0, huge: None }) }).collect();
        assert!(self.rows.len() == self.ids.len(), "a tile's records, read again, aren't those they were");
        self.made = made;
    }
}

impl Scan {
    pub fn new(d: &Data, tags: Vec<Tag>, by: Option<String>, area: Area, points: [f64; 4]) -> Res<Option<Scan>> {
        let Some((area, tiles)) = d.scanned(&tags, area)? else { return Ok(None) };
        let reader = Reader { tags, area, points, tiles, next: 0, most: rayon::current_num_threads(), made: Made::Ids, seen: (0..SHARDS).map(|_| Mutex::default()).collect() };
        Ok(Some(Scan { by, reader: Some(reader), ahead: None, made: Made::Ids, parts: Vec::new(), part: 0, i: 0, had: 0 }))
    }
    pub fn done(&self) -> bool {
        self.part >= self.parts.len()
    }
    pub fn id(&self) -> Id {
        self.parts[self.part].ids[self.i]
    }
    pub fn step(&mut self) {
        self.i += 1;
    }
    /// On to a row that's there, reading more if need be.
    pub fn settle(&mut self, e: &'static Engine) -> Res<()> {
        loop {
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
        let d = e.data()?;
        let old = std::mem::take(&mut self.parts);
        (self.part, self.i) = (0, 0);
        let (mut reader, got) = match (self.ahead.take(), self.reader.take()) {
            (Some(a), _) => a.join().map_err(|_| "the engine failed: a bug, or data it can't read".to_string())?,
            (_, Some(mut r)) => { let got = r.batch(d); (r, got) }
            _ => return Ok(false),
        };
        // (Each its own to free: on every core.)
        old.into_par_iter().for_each(drop);
        self.parts = got?;
        self.had += self.parts.iter().map(|p| p.ids.len()).sum::<usize>();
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
            self.ahead = Some(std::thread::spawn(move || { let got = reader.batch(d); (reader, got) }));
        }
        Ok(true)
    }
}

impl Reader {
    fn batch(&mut self, d: &Data) -> Res<Vec<Part>> {
        // (Few to begin with: a limit may end it, and ids alone may not do.)
        let tiles = &self.tiles[self.next..self.tiles.len().min(self.next + self.most)];
        let s = &*self;
        let mut parts: Vec<Part> = d.parts_of(tiles, &s.tags, &s.area)?.into_par_iter().map(|(i, bigs, raw)| s.read(&tiles[i], bigs, raw)).collect();
        s.once(&mut parts);
        self.next += tiles.len();
        self.most = (self.most * 2).min(4 * rayon::current_num_threads()).max(8);
        let made = self.made;
        parts.par_iter_mut().for_each(|p| p.make(made));
        Ok(parts)
    }

    /// A part's ids, of those wanted; its rows, where they had to be made to tell, or will be asked for.
    fn read(&self, tile: &TileAt, bigs: Arc<Bigs>, raw: Vec<u8>) -> Part {
        let mut p = Part { raw, bigs, ids: Vec::new(), rows: Vec::new(), made: Made::Ids };
        let fits = |r: &Row| r.fits(&self.area.bbox, &self.points) && self.area.outline.as_ref().is_none_or(|o| o.has([r.x as f64 / 1e7, r.y as f64 / 1e7]));
        let Some(safe) = self.inside(&tile.bbox).filter(|_| self.made != Made::All) else {
            p.rows = rows_of(&p.raw, &self.tags, &p.bigs, &self.area.bbox, &self.points).into_iter().filter(fits).collect();
            p.ids = p.rows.iter().map(|r| Id { t: r.rec().t, id: r.rec().id, at: u32::MAX }).collect();
            p.made = Made::All;
            return p;
        };
        let got = tiledec::ids(&p.raw, self.tags.is_empty(), &has(&self.tags), &safe);
        // (Those that may be past the tile's edge: by where they are.)
        let unsure: Vec<Id> = got.iter().filter(|g| !g.1).map(|g| g.0).collect();
        let mut fit = Vec::new();
        if !unsure.is_empty() {
            let tile = Arc::new(p.at(&unsure, true));
            fit = (0..tile.recs.len()).map(|at| Row::of(&tile, at, &p.bigs).is_some_and(|r| fits(&r))).collect();
        }
        let mut fit = fit.into_iter();
        p.ids = got.into_iter().filter(|g| g.1 || fit.next().unwrap_or(false)).map(|g| g.0).collect();
        p
    }

    /// If all of a tile is wanted: a box of cells that are, wider than the tile where what's round
    /// it is wanted too (a shape reaches past its tile), but for those at the edge of what is.
    fn inside(&self, b: &[f64; 4]) -> Option<[i64; 4]> {
        let (a, p) = (&self.area.bbox, &self.points);
        let most = [a[0].max(p[0]), a[1].max(p[1]), a[2].min(p[2]), a[3].min(p[3])];
        if b[0] < most[0] || b[1] < most[1] || b[2] > most[2] || b[3] > most[3] {
            return None;
        }
        let safe = match &self.area.outline {
            None => most,
            Some(o) => {
                let (w, h) = (b[2] - b[0], b[3] - b[1]);
                let wide = [(b[0] - w).max(most[0]), (b[1] - h).max(most[1]), (b[2] + w).min(most[2]), (b[3] + h).min(most[3])];
                [wide, *b].into_iter().find(|b| o.holds(b))?
            }
        };
        let ((w, s), (e, n)) = (geometry::cell(&[safe[0], safe[1]]), geometry::cell(&[safe[2], safe[3]]));
        Some([w + EDGE, s + EDGE, e - EDGE, n - EDGE])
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
