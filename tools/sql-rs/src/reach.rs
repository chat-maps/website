// SPDX-License-Identifier: AGPL-3.0-only
// What reaches each smallest square (#1391). A tile's records are as big as it, so what's at a point may
// be in any tile above it, up to the world's: most of what's read there is elsewhere. So
// each smallest square (a tile with none in it, or a quarter's quarter of one, where it has none) has a
// list of what reaches it from any other tile: its block, its place there, and a mask of the
// square, 16 by 16: where it's edge, where it's inside, where it's neither. A place in few squares
// then reads their own tiles' blocks, as ever, and of the others' only those that lists say.
// A file apart, made of a build's tiles: reach.0.bin, its pages' places in index.json.
use crate::host::Want as Read;
use crate::outline::Square;
use crate::shapes::Place;
use crate::tiles::{meets, tile_box, Area, Data, TileAt};
use crate::Res;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

pub const N: usize = 16;
/// A square's cells, each two bits, west to east and south to north.
pub const MASK: usize = N * N / 4;
const EDGE: u8 = 1;
const INSIDE: u8 = 2;
/// The zoom of a page's cell.
const PAGE: i64 = 6;
/// Of more squares than this, an area is read as any other.
const MOST: usize = 100000;

pub type Cell = [i64; 3];
/// Where a row is in a square: its box, and its mask.
pub type Part = ([f64; 4], [u8; MASK]);

#[derive(Deserialize, Serialize, Clone, Default)]
pub struct Said {
    pub file: String,
    /// Each page's: its cell's column and row at zoom 6 (-1: of squares bigger than that), where it starts, its bytes.
    pub pages: Vec<(i64, i64, u64, u64)>,
}
#[derive(Clone, Copy)]
struct Leaf {
    cell: Cell,
    bbox: [f64; 4],
    at: u64,
    n: u64,
}
#[derive(Default)]
pub struct Lists {
    pages: Mutex<HashMap<u64, Arc<Vec<Leaf>>>>,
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
    let mut p = 0;
    let (n, mut at) = (uv(b, &mut p)?, uv(b, &mut p)?);
    (0..n).map(|_| {
        let cell = [uv(b, &mut p)? as i64, uv(b, &mut p)? as i64, uv(b, &mut p)? as i64];
        let n = uv(b, &mut p)?;
        at += n;
        Some(Leaf { cell, bbox: tile_box(cell[0] as u32, cell[1], cell[2]), at: at - n, n })
    }).collect()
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
    /// The pages an area's squares are in, that aren't had yet.
    pub fn reach_pages(&self, area: &Area) -> Vec<Read> {
        let Some(s) = self.reach.as_ref().filter(|_| area.ring) else { return Vec::new() };
        let had = self.reach_had.pages.lock().unwrap();
        s.pages.iter().filter(|p| (p.0 < 0 || meets(&tile_box(PAGE as u32, p.0, p.1), &area.bbox)) && !had.contains_key(&p.2)).map(|p| Read { file: s.file.clone(), at: p.2, n: Some(p.3 as usize) }).collect()
    }
    pub fn reach_paged(&self, want: &[Read], got: Vec<Vec<u8>>) -> Res<()> {
        for (w, b) in want.iter().zip(got) {
            let page = page_of(&self.unpack_one(&b)?).ok_or("a page of what reaches each square: not as it should be")?;
            self.reach_had.pages.lock().unwrap().insert(w.at, Arc::new(page));
        }
        Ok(())
    }
    /// What reaches an area's squares, of its tiles. None: it's not to be read so.
    pub fn reached(&self, area: &Area, tiles: &[TileAt]) -> Res<Option<Reached>> {
        let Some(s) = self.reach.as_ref().filter(|_| area.ring) else { return Ok(None) };
        let want = self.reach_pages(area);
        self.reach_paged(&want, self.host.read_all(&want)?)?;
        let leaves: Vec<Leaf> = {
            let had = self.reach_had.pages.lock().unwrap();
            s.pages.iter().filter_map(|p| had.get(&p.2)).flat_map(|p| p.iter()).filter(|l| area.meets(&l.bbox)).copied().collect()
        };
        if leaves.len() > most() {
            return Ok(None);
        }
        let of: HashMap<Cell, u64> = tiles.iter().map(|t| (t.cell, t.offset)).collect();
        let own = leaves.iter().filter_map(|l| of.get(&l.cell).or_else(|| of.get(&[l.cell[0] - 2, l.cell[1].div_euclid(4), l.cell[2].div_euclid(4)])).copied()).collect();
        let mut had = self.reach_had.lists.lock().unwrap();
        let want: Vec<Read> = leaves.iter().filter(|l| l.n > 0 && !had.contains_key(&l.at)).map(|l| Read { file: s.file.clone(), at: l.at, n: Some(l.n as usize) }).collect();
        for (w, b) in want.iter().zip(self.host.read_all(&want)?) {
            had.insert(w.at, Arc::new(list_of(&self.unpack_one(&b)?).ok_or("what reaches a square: not as it should be")?));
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
#[cfg(not(target_arch = "wasm32"))]
fn most() -> usize {
    std::env::var("REACH_MOST").ok().and_then(|v| v.parse().ok()).unwrap_or(MOST)
}
#[cfg(target_arch = "wasm32")]
fn most() -> usize {
    MOST
}

/// Making them, of a build in a folder.
#[cfg(not(target_arch = "wasm32"))]
pub mod make {
    use super::*;
    use crate::tiledec::{self, Geom};
    use crate::tiles::Bigs;
    use rayon::prelude::*;
    use std::cell::OnceCell;
    type Pt = [f64; 2];
    /// (Degrees: a shape's points as they're asked about are rounded, and tiles' boxes.)
    const E: f64 = 1e-6;
    /// (Tiles' boxes are to 5 places: a child's may be a little out of its parent's.)
    const SLACK: f64 = 3e-5;
    const POLYGON: u8 = tiledec::POLYGON;

    struct Seg {
        a: Pt,
        b: Pt,
        /// Which of its polygons it's of (none: a line, a point).
        poly: u32,
    }
    const LINE: u32 = u32::MAX;
    struct Shape {
        segs: Vec<Seg>,
        polys: u32,
        bbox: [f64; 4],
        rows: OnceCell<Rows>,
    }
    fn walk(g: &Geom, s: &mut Shape) {
        fn line(s: &mut Shape, l: &[Pt], poly: u32) {
            if l.len() == 1 {
                s.segs.push(Seg { a: l[0], b: l[0], poly });
            }
            s.segs.extend(l.windows(2).map(|w| Seg { a: w[0], b: w[1], poly }));
            if poly != LINE && l.len() > 2 && l[0] != l[l.len() - 1] {
                s.segs.push(Seg { a: l[l.len() - 1], b: l[0], poly });
            }
        }
        match g {
            Geom::Point(p) => line(s, &[*p], LINE),
            Geom::Line(tiledec::LINESTRING, l) => line(s, l, LINE),
            Geom::Line(_, l) => l.iter().for_each(|p| line(s, &[*p], LINE)),
            Geom::Lines(POLYGON, ls) => {
                s.polys += 1;
                ls.iter().for_each(|l| line(s, l, s.polys - 1));
            }
            Geom::Lines(_, ls) => ls.iter().for_each(|l| line(s, l, LINE)),
            Geom::Polygons(ps) => for p in ps {
                s.polys += 1;
                p.iter().for_each(|l| line(s, l, s.polys - 1));
            },
            Geom::Collection(gs) => gs.iter().for_each(|g| walk(g, s)),
        }
    }
    /// Its areas' edges, by the rows they're in.
    struct Rows {
        lo: f64,
        h: f64,
        rows: Vec<Vec<u32>>,
    }
    impl Shape {
        fn of(g: &Geom) -> Shape {
            let mut s = Shape { segs: Vec::new(), polys: 0, bbox: [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], rows: OnceCell::new() };
            walk(g, &mut s);
            for p in s.segs.iter().flat_map(|s| [s.a, s.b]) {
                s.bbox = [s.bbox[0].min(p[0]), s.bbox[1].min(p[1]), s.bbox[2].max(p[0]), s.bbox[3].max(p[1])];
            }
            s
        }
        fn rows(&self) -> &Rows {
            self.rows.get_or_init(|| {
                let (lo, hi) = (self.bbox[1], self.bbox[3]);
                let k = (self.segs.len() / 4).clamp(1, 20_000);
                let h = ((hi - lo) / k as f64).max(1e-12);
                let mut rows = vec![Vec::new(); k];
                let f = |y: f64| (((y - lo) / h) as usize).min(k - 1);
                for (i, s) in self.segs.iter().enumerate().filter(|s| s.1.poly != LINE) {
                    (f(s.a[1].min(s.b[1]))..=f(s.a[1].max(s.b[1]))).for_each(|r| rows[r].push(i as u32));
                }
                Rows { lo, h, rows }
            })
        }
        /// Where a line of latitude crosses its areas' edges.
        fn crossed(&self, y: f64) -> Vec<(u32, f64)> {
            let r = self.rows();
            let k = (y - r.lo) / r.h;
            if self.polys == 0 || k < 0.0 || k >= r.rows.len() as f64 {
                return Vec::new();
            }
            let mut out: Vec<(u32, f64)> = r.rows[k as usize].iter().filter_map(|&i| {
                let s = &self.segs[i as usize];
                ((s.a[1] > y) != (s.b[1] > y)).then(|| (s.poly, s.a[0] + (y - s.a[1]) / (s.b[1] - s.a[1]) * (s.b[0] - s.a[0])))
            }).collect();
            out.sort_by_key(|c| c.0);
            out
        }
        fn inside(crossed: &[(u32, f64)], x: f64) -> bool {
            crossed.chunk_by(|a, b| a.0 == b.0).any(|c| c.iter().filter(|c| c.1 > x).count() % 2 == 1)
        }
    }
    fn cuts(s: &Seg, b: &[f64; 4]) -> bool {
        if s.a[0].max(s.b[0]) < b[0] || s.a[0].min(s.b[0]) > b[2] || s.a[1].max(s.b[1]) < b[1] || s.a[1].min(s.b[1]) > b[3] {
            return false;
        }
        let (dx, dy) = (s.b[0] - s.a[0], s.b[1] - s.a[1]);
        let c = |x: f64, y: f64| dx * (y - s.a[1]) - dy * (x - s.a[0]);
        let v = [c(b[0], b[1]), c(b[2], b[1]), c(b[0], b[3]), c(b[2], b[3])];
        !(v.iter().all(|&x| x > 0.0) || v.iter().all(|&x| x < 0.0))
    }
    fn wide(b: [f64; 4], e: f64) -> [f64; 4] {
        [b[0] - e, b[1] - e, b[2] + e, b[3] + e]
    }

    struct Tree {
        tiles: HashSet<Cell>,
        inner: HashSet<Cell>,
        /// Of these squares alone (none: all).
        only: Vec<[f64; 4]>,
    }
    fn children(c: Cell) -> impl Iterator<Item = Cell> {
        (0..16).map(move |i| [c[0] + 2, c[1] * 4 + i % 4, c[2] * 4 + i / 4])
    }
    impl Tree {
        fn new(cells: impl Iterator<Item = Cell>) -> Tree {
            let mut tree = Tree { tiles: cells.collect(), inner: HashSet::new(), only: Vec::new() };
            for &[mut z, mut x, mut y] in &tree.tiles {
                while z > 0 {
                    (z, x, y) = (z - 2, x.div_euclid(4), y.div_euclid(4));
                    if !tree.inner.insert([z, x, y]) {
                        break;
                    }
                }
            }
            tree
        }
        fn wants(&self, b: &[f64; 4]) -> bool {
            self.only.is_empty() || self.only.iter().any(|o| b[0] < o[2] - E && b[2] > o[0] + E && b[1] < o[3] - E && b[3] > o[1] + E)
        }
        fn leaves(&self, c: Cell, out: &mut Vec<Cell>) {
            if self.inner.contains(&c) { children(c).for_each(|k| self.leaves(k, out)) } else { out.push(c) }
        }
        /// Every square in one that's all inside.
        fn visit(&self, own: Cell, c: Cell, s: &Shape, of: &[u32], out: &mut dyn FnMut(Cell, Option<[u8; MASK]>)) {
            let b = tile_box(c[0] as u32, c[1], c[2]);
            if self.inner.contains(&c) {
                for k in children(c) {
                    // (Where its own tile has no smaller one, it's read as ever.)
                    if k == own && !self.inner.contains(&k) || c == own && !self.tiles.contains(&k) && !self.inner.contains(&k) {
                        continue;
                    }
                    let kb = tile_box(k[0] as u32, k[1], k[2]);
                    if !meets(&wide(kb, SLACK), &s.bbox) || !self.wants(&kb) {
                        continue;
                    }
                    let slack = wide(kb, SLACK);
                    let some: Vec<u32> = of.iter().copied().filter(|&i| cuts(&s.segs[i as usize], &slack)).collect();
                    if !some.is_empty() {
                        self.visit(own, k, s, &some, out);
                    } else if s.polys > 0 && Shape::inside(&s.crossed((kb[1] + kb[3]) / 2.0), (kb[0] + kb[2]) / 2.0) {
                        let mut all = Vec::new();
                        self.leaves(k, &mut all);
                        // (Not those that are its own tile's.)
                        all.into_iter().filter(|l| *l != own && self.wants(&tile_box(l[0] as u32, l[1], l[2])) && !(!self.tiles.contains(l) && [l[0] - 2, l[1].div_euclid(4), l[2].div_euclid(4)] == own)).for_each(|l| out(l, None));
                    }
                }
                return;
            }
            let (w, h) = ((b[2] - b[0]) / N as f64, (b[3] - b[1]) / N as f64);
            let mut m = [0u8; N * N];
            let f = |v: f64| v.clamp(0.0, (N - 1) as f64) as usize;
            for &i in of {
                let g = &s.segs[i as usize];
                let (xs, ys) = ([g.a[0].min(g.b[0]) - E, g.a[0].max(g.b[0]) + E], [g.a[1].min(g.b[1]) - E, g.a[1].max(g.b[1]) + E]);
                if xs[1] < b[0] || xs[0] > b[2] || ys[1] < b[1] || ys[0] > b[3] {
                    continue;
                }
                for y in f((ys[0] - b[1]) / h)..=f((ys[1] - b[1]) / h) {
                    for x in f((xs[0] - b[0]) / w)..=f((xs[1] - b[0]) / w) {
                        if m[y * N + x] == 0 && cuts(g, &wide([b[0] + x as f64 * w, b[1] + y as f64 * h, b[0] + (x + 1) as f64 * w, b[1] + (y + 1) as f64 * h], E)) {
                            m[y * N + x] = EDGE;
                        }
                    }
                }
            }
            if s.polys > 0 {
                for y in 0..N {
                    let xs = s.crossed(b[1] + (y as f64 + 0.5) * h);
                    for x in 0..N {
                        if m[y * N + x] == 0 && Shape::inside(&xs, b[0] + (x as f64 + 0.5) * w) {
                            m[y * N + x] = INSIDE;
                        }
                    }
                }
            }
            if m.iter().any(|&v| v > 0) {
                let mut packed = [0u8; MASK];
                m.iter().enumerate().for_each(|(i, v)| packed[i / 4] |= v << (2 * (i % 4)));
                out(c, Some(packed));
            }
        }
    }

    fn put(o: &mut Vec<u8>, mut v: u64) {
        while v > 127 {
            o.push(v as u8 | 128);
            v >>= 7;
        }
        o.push(v as u8);
    }
    type Entry = (Cell, u64, u32, Option<Box<[u8; MASK]>>);
    impl Data {
        /// What each of a tile's records reaches, of other squares.
        fn reaches_of(&self, tree: &Tree, t: &TileAt, parts: Vec<(u64, Vec<u8>)>) -> Res<Vec<Entry>> {
            let own = t.cell;
            let inner = tree.inner.contains(&own);
            let mut out = Vec::new();
            for (at, raw) in parts {
                let bigs: Bigs = self.bigs_in(&raw)?;
                let tile = Arc::new(tiledec::decode(&raw, &|_, _| true));
                for i in 0..tile.recs.len() {
                    let r = &tile.recs[i];
                    if !tree.only.is_empty() && crate::tiles::box_of(r).is_some_and(|b| !tree.wants(&wide(b, 2.0 * E))) {
                        continue;
                    }
                    let huge = bigs.get(&(r.t, r.id));
                    let read = huge.map(|h| self.big(h, b'g', usize::MAX).and_then(|g| match g { None if r.g.is_none() => self.big(h, b'o', usize::MAX), g => Ok(g) })).transpose()?.flatten();
                    let s = match read.as_ref().or(r.g.as_ref()).or(r.o.as_ref()) {
                        Some(g) => Shape::of(g),
                        // (No shape: its point.)
                        None => match crate::tiles::Row::place(r, &bigs) {
                            Some((x, y, _)) => Shape::of(&Geom::Point([x as f64 / 1e7, y as f64 / 1e7])),
                            None => continue,
                        },
                    };
                    if s.segs.is_empty() || !inner && s.bbox[0] > t.bbox[0] + E && s.bbox[1] > t.bbox[1] + E && s.bbox[2] < t.bbox[2] - E && s.bbox[3] < t.bbox[3] - E {
                        continue;
                    }
                    let all: Vec<u32> = (0..s.segs.len() as u32).collect();
                    tree.visit(own, [0, 0, 0], &s, &all, &mut |c, m| out.push((c, at, r.n, m.map(Box::new))));
                }
            }
            Ok(out)
        }
    }
    struct Folder(std::path::PathBuf);
    impl crate::host::Host for Folder {
        fn read_all(&self, want: &[Read]) -> Res<Vec<Vec<u8>>> {
            use std::io::{Read as _, Seek, SeekFrom};
            want.iter().map(|w| {
                let io = |e: std::io::Error| format!("{}: {e}", w.file);
                let mut f = std::fs::File::open(self.0.join(&w.file)).map_err(io)?;
                f.seek(SeekFrom::Start(w.at)).map_err(io)?;
                let mut b = Vec::new();
                match w.n {
                    Some(n) => f.take(n as u64).read_to_end(&mut b),
                    None => f.read_to_end(&mut b),
                }.map_err(io)?;
                Ok(b)
            }).collect()
        }
        fn local(&self) -> bool {
            true
        }
    }
    pub fn run(dir: &str) -> Res<()> {
        let t0 = std::time::Instant::now();
        let d = Data::open(Arc::new(Folder(dir.into())))?;
        let mut tiles = d.all_tiles()?;
        let tree = Tree::new(tiles.iter().map(|t| t.cell));
        tiles.sort_by_key(|t| std::cmp::Reverse(t.end() - t.offset + t.big));
        let each = tiles.par_iter().with_max_len(1).map(|t| d.reaches_of(&tree, t, d.all_parts(t)?)).collect::<Res<Vec<_>>>()?;
        let mut by: HashMap<Cell, Vec<Entry>> = HashMap::new();
        let mut total = 0;
        for e in each.into_iter().flatten() {
            total += 1;
            by.entry(e.0).or_default().push(e);
        }
        let mut leaves = Vec::new();
        tree.leaves([0, 0, 0], &mut leaves);
        eprintln!("{total} things");
        write(dir, &leaves, &by)?;
        eprintln!("{:.0} s", t0.elapsed().as_secs_f64());
        Ok(())
    }
    /// Those of the squares round some points alone, of the live build: in a folder, with its index.json.
    pub fn near(dir: &str, points: &[Pt]) -> Res<()> {
        let host = Arc::new(crate::live::Live::open(8 << 30, 0)?);
        let d = Data::open(host.clone())?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        std::fs::write(format!("{dir}/index.json"), crate::host::Host::read(&*host, "index.json", 0, None)?).map_err(|e| e.to_string())?;
        let (mut leaves, mut by): (Vec<Cell>, HashMap<Cell, Vec<Entry>>) = Default::default();
        for p in points {
            let q = [p[0] - 0.008, p[1] - 0.006, p[0] + 0.008, p[1] + 0.006];
            let mut tree = Tree::new(d.tiles_listed(&Area { bbox: q, outline: None, ring: true })?.iter().map(|t| t.cell));
            let mut all = Vec::new();
            tree.leaves([0, 0, 0], &mut all);
            all.retain(|c| meets(&tile_box(c[0] as u32, c[1], c[2]), &q) && !leaves.contains(c));
            tree.only = all.iter().map(|c| tile_box(c[0] as u32, c[1], c[2])).collect();
            if all.is_empty() {
                continue;
            }
            let b = tree.only.iter().fold(q, |a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]);
            let area = Area { bbox: b, outline: None, ring: true };
            let tiles = d.tiles_in_area(&area)?;
            let mut each: HashMap<usize, Vec<(u64, Vec<u8>)>> = HashMap::new();
            for (i, _, raw, _, at) in d.parts_of(&tiles, &[], &area)? {
                each.entry(i).or_default().push((at, raw));
            }
            let n: usize = each.into_iter().collect::<Vec<_>>().into_par_iter().map(|(i, parts)| d.reaches_of(&tree, &tiles[i], parts)).collect::<Res<Vec<_>>>()?.into_iter().flatten().map(|e| by.entry(e.0).or_default().push(e)).count();
            eprintln!("{p:?}: squares {all:?}, {n} things; {:?} MB so far", crate::host::Host::spent(&*host).map(|s| s.bytes >> 20));
            leaves.extend(all);
        }
        write(dir, &leaves, &by)
    }
    fn write(dir: &str, leaves: &[Cell], by: &HashMap<Cell, Vec<Entry>>) -> Res<()> {
        let packed = |b: &[u8]| zstd::bulk::compress(b, 12).map_err(|e| e.to_string());
        let lists: Vec<Vec<u8>> = leaves.par_iter().map(|c| {
            let Some(l) = by.get(c) else { return Ok(Vec::new()) };
            let mut l: Vec<&Entry> = l.iter().collect();
            l.sort_by_key(|e| (e.1, e.2));
            let blocks: Vec<&[&Entry]> = l.chunk_by(|a, b| a.1 == b.1).collect();
            let (mut o, mut at) = (Vec::new(), 0);
            put(&mut o, blocks.len() as u64);
            for b in blocks {
                put(&mut o, b[0].1 - at);
                at = b[0].1;
                put(&mut o, b.len() as u64);
                let mut i = 0;
                for e in b {
                    put(&mut o, (e.2 - i) as u64);
                    i = e.2;
                }
            }
            for e in &l {
                match &e.3 {
                    None => o.push(0),
                    Some(m) => {
                        o.push(1);
                        o.extend_from_slice(&m[..]);
                    }
                }
            }
            packed(&o)
        }).collect::<Res<_>>()?;
        // Each page's lists, then it.
        let page = |c: &Cell| if c[0] < PAGE { (-1, -1) } else { let k = 1i64 << (c[0] - PAGE); (c[1].div_euclid(k), c[2].div_euclid(k)) };
        let mut order: Vec<usize> = (0..leaves.len()).collect();
        order.sort_by_key(|&i| (page(&leaves[i]), leaves[i]));
        let (mut file, mut said) = (Vec::new(), Said { file: "reach.0.bin".into(), pages: Vec::new() });
        for of in order.chunk_by(|&a, &b| page(&leaves[a]) == page(&leaves[b])) {
            let mut o = Vec::new();
            put(&mut o, of.len() as u64);
            put(&mut o, file.len() as u64);
            for &i in of {
                leaves[i].iter().for_each(|&v| put(&mut o, v as u64));
                put(&mut o, lists[i].len() as u64);
                file.extend_from_slice(&lists[i]);
            }
            let (p, b) = (page(&leaves[of[0]]), packed(&o)?);
            said.pages.push((p.0, p.1, file.len() as u64, b.len() as u64));
            file.extend(b);
        }
        let io = |e: std::io::Error| e.to_string();
        std::fs::write(format!("{dir}/{}", said.file), &file).map_err(io)?;
        let path = format!("{dir}/index.json");
        let mut index: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).map_err(io)?).map_err(|e| e.to_string())?;
        index["reach"] = serde_json::to_value(&said).map_err(|e| e.to_string())?;
        std::fs::write(&path, index.to_string()).map_err(io)?;
        let mut sizes: Vec<usize> = lists.iter().map(Vec::len).collect();
        sizes.sort();
        eprintln!("{} squares: {:.2} MB ({} pages, {} kB); a square's: middle {} B, most {} kB", leaves.len(), file.len() as f64 / 1e6, said.pages.len(), said.pages.iter().map(|p| p.3).sum::<u64>() / 1024, sizes[sizes.len() / 2], sizes[sizes.len() - 1] / 1024);
        Ok(())
    }
}
