// SPDX-License-Identifier: AGPL-3.0-only
// What reaches each smallest square (#1391), for tools/sql-rs (its reach.rs reads this): a query of one
// place then needn't search the big tiles above it for the few things there that are in it.
// A smallest square is a tile with none in it, or, of a tile with smaller ones only in some of its
// quarters (or their quarters), each that has none: its own tile's the smallest one it's in. Its list has what
// reaches it from every other tile: where its block starts in the pack, its place in the block,
// and a mask of the square, 16 by 16, two bits a cell: near its edge (or a line), inside it, neither.
// By the shapes as the pack has them (a huge one's own, not its outline).
//   goblin-rs reach GOBLIN_DIR   (a build, or a region's cut)
// Into the folder: reach.N.bin, the lists side by side, each packed on its own; reach.pages.bin, which
// squares there are and how long each one's list is, a page for each piece of the tiles' list
// (tiles.pieces.bin: those of squares of zoom 6 or less in its first), packed too; and index.json's
// `reach`: { file, pages: their lengths, in the pieces' order; parts: where each reach.N.bin starts }.
// A page (varints): how many squares, where the first's list starts in all the lists, then each
// one's zoom, column and row (each from the last one's, zigzag) and its list's length (0: nothing reaches it).
// A list: how many blocks, then each's start (from the last's), how many records of it, and their
// places in it (from the last's); then for each record a byte: 0, all inside; 1, its mask is next, 64 bytes.
use crate::mercator::{bbox_from_box, column_from_x, row_from_y, tile_bounds};
use crate::names::TileAt;
use crate::packparts::PackParts;
use crate::tiledec::{self, Geom};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::OnceCell;
use std::io::Write;
use std::sync::Mutex;

type Pt = [f64; 2];
/// A square: its zoom, column and row.
type Cell = [i64; 3];
type Box4 = [f64; 4];
const N: usize = 16;
const MASK: usize = N * N / 4;
const EDGE: u8 = 1;
const INSIDE: u8 = 2;
/// The zoom of the tiles' list's pieces' cells (js/goblin/tilesbin.js PIECE_ZOOM).
const PAGE: i64 = 6;
/// (Degrees: a shape's points as they're asked about are rounded, and tiles' boxes.)
const E: f64 = 1e-6;
/// (Tiles' boxes are to 5 places: a child's may be a little out of its parent's.)
const SLACK: f64 = 3e-5;
const POLYGON: u8 = tiledec::POLYGON;
/// How many files the entries are put in till they're all found, each of some squares next to each other.
const SPILLS: usize = 256;

fn tile_box(c: Cell) -> Box4 {
    bbox_from_box(&tile_bounds(c[0] as u32, c[1], c[2])).map(crate::geometry::r5)
}
fn meets(a: &Box4, b: &Box4) -> bool {
    a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
}
fn within(a: &Box4, b: &Box4) -> bool {
    a[0] > b[0] && a[1] > b[1] && a[2] < b[2] && a[3] < b[3]
}
fn parent(c: Cell) -> Cell {
    [c[0] - 1, c[1] >> 1, c[2] >> 1]
}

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
    bbox: Box4,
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
fn cuts(s: &Seg, b: &Box4) -> bool {
    if s.a[0].max(s.b[0]) < b[0] || s.a[0].min(s.b[0]) > b[2] || s.a[1].max(s.b[1]) < b[1] || s.a[1].min(s.b[1]) > b[3] {
        return false;
    }
    let (dx, dy) = (s.b[0] - s.a[0], s.b[1] - s.a[1]);
    let c = |x: f64, y: f64| dx * (y - s.a[1]) - dy * (x - s.a[0]);
    let v = [c(b[0], b[1]), c(b[2], b[1]), c(b[0], b[3]), c(b[2], b[3])];
    !(v.iter().all(|&x| x > 0.0) || v.iter().all(|&x| x < 0.0))
}
fn wide(b: Box4, e: f64) -> Box4 {
    [b[0] - e, b[1] - e, b[2] + e, b[3] + e]
}

struct Tree {
    tiles: FxHashSet<Cell>,
    /// The squares with smaller tiles in them.
    inner: FxHashSet<Cell>,
    /// Those squares' boxes, and their quarters'.
    boxes: FxHashMap<Cell, Box4>,
}
fn children(c: Cell) -> impl Iterator<Item = Cell> {
    (0..4).map(move |i| [c[0] + 1, c[1] * 2 + i % 2, c[2] * 2 + i / 2])
}
impl Tree {
    fn new(cells: impl Iterator<Item = Cell>) -> Tree {
        let mut tree = Tree { tiles: cells.collect(), inner: FxHashSet::default(), boxes: FxHashMap::default() };
        for &(mut c) in &tree.tiles {
            while c[0] > 0 {
                c = parent(c);
                if !tree.inner.insert(c) {
                    break;
                }
            }
        }
        tree.boxes = tree.inner.iter().flat_map(|&c| children(c)).chain([[0; 3]]).map(|c| (c, tile_box(c))).collect();
        tree
    }
    /// The smallest squares in one, in order.
    fn leaves(&self, c: Cell, out: &mut Vec<Cell>) {
        if self.inner.contains(&c) { children(c).for_each(|k| self.leaves(k, out)) } else { out.push(c) }
    }
    /// Whether a smallest square is a tile's own: the smallest tile it's in.
    fn own(&self, leaf: Cell, tile: Cell) -> bool {
        let mut c = leaf;
        while c[0] > tile[0] && !self.tiles.contains(&c) {
            c = parent(c);
        }
        c == tile
    }
    /// Whether what's in a box is in none but a tile's own squares, without a look at it.
    fn only_own(&self, tile: Cell, b: &Box4) -> bool {
        within(&wide(*b, SLACK), &self.boxes[&tile]) && self.clear(tile, tile, b)
    }
    fn clear(&self, tile: Cell, c: Cell, b: &Box4) -> bool {
        if self.inner.contains(&c) { children(c).all(|k| !meets(&wide(self.boxes[&k], SLACK), b) || self.clear(tile, k, b)) } else { self.own(c, tile) }
    }
    /// The squares in one that a shape of a tile reaches, but the tile's own: each one's mask (None: all
    /// inside). of: which of its edges may be in this one.
    fn visit(&self, tile: Cell, c: Cell, s: &Shape, of: &[u32], out: &mut dyn FnMut(Cell, Option<[u8; MASK]>)) {
        if self.inner.contains(&c) {
            for k in children(c) {
                let inner = self.inner.contains(&k);
                let kb = self.boxes[&k];
                let slack = wide(kb, SLACK);
                if !inner && self.own(k, tile) || !meets(&slack, &s.bbox) {
                    continue;
                }
                let some: Vec<u32> = of.iter().copied().filter(|&i| cuts(&s.segs[i as usize], &slack)).collect();
                if !some.is_empty() {
                    self.visit(tile, k, s, &some, out);
                } else if s.polys > 0 && Shape::inside(&s.crossed((kb[1] + kb[3]) / 2.0), (kb[0] + kb[2]) / 2.0) {
                    let mut all = Vec::new();
                    self.leaves(k, &mut all);
                    all.into_iter().filter(|&l| !self.own(l, tile)).for_each(|l| out(l, None));
                }
            }
        } else if !self.own(c, tile) {
            let m = mask(s, of, &self.boxes[&c]);
            if m.iter().any(|&v| v > 0) {
                let mut packed = [0u8; MASK];
                m.iter().enumerate().for_each(|(i, v)| packed[i / 4] |= v << (2 * (i % 4)));
                out(c, Some(packed));
            }
        }
    }
}
/// Where a shape is in a square: its cells near an edge of it, and the rest that are inside it.
fn mask(s: &Shape, of: &[u32], b: &Box4) -> [u8; N * N] {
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
    m
}

fn put(o: &mut Vec<u8>, mut v: u64) {
    while v > 127 {
        o.push(v as u8 | 128);
        v >>= 7;
    }
    o.push(v as u8);
}
fn zig(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}
/// A block's box, from its four bytes (js/goblin/tilesbin.js blockBox).
fn block_box(t: &Box4, q: [u8; 4]) -> Box4 {
    let at = |q: u8, i: usize| t[i] + (q as f64 / 85.0 - 1.0) * (t[i + 2] - t[i]);
    [
        if q[0] == 0 { f64::NEG_INFINITY } else { at(q[0], 0) },
        if q[1] == 0 { f64::NEG_INFINITY } else { at(q[1], 1) },
        if q[2] == 255 { f64::INFINITY } else { at(q[2], 0) },
        if q[3] == 255 { f64::INFINITY } else { at(q[3], 1) },
    ]
}

/// What a square's list has of one record: the square (its place among them), the record's block, its
/// place there, its mask (None: all inside).
struct Entry {
    leaf: u32,
    at: u64,
    n: u32,
    mask: Option<[u8; MASK]>,
}
impl Entry {
    fn write(&self, o: &mut Vec<u8>) {
        o.extend_from_slice(&self.leaf.to_le_bytes());
        o.extend_from_slice(&self.at.to_le_bytes());
        o.extend_from_slice(&self.n.to_le_bytes());
        o.push(self.mask.is_some() as u8);
        self.mask.iter().for_each(|m| o.extend_from_slice(m));
    }
    fn read(b: &mut &[u8]) -> Option<Entry> {
        let mut take = |n: usize| { let (a, rest) = b.split_at_checked(n)?; *b = rest; Some(a) };
        let (leaf, at, n) = (take(4)?, take(8)?, take(4)?);
        let mask = if take(1)?[0] == 1 { Some(take(MASK)?.try_into().unwrap()) } else { None };
        Some(Entry { leaf: u32::from_le_bytes(leaf.try_into().unwrap()), at: u64::from_le_bytes(at.try_into().unwrap()), n: u32::from_le_bytes(n.try_into().unwrap()), mask })
    }
}

struct Maker<'a> {
    tree: Tree,
    pack: PackParts,
    /// Which huge shapes a region's cut has only the outline of (tools/furfle).
    left: FxHashSet<(u8, i64)>,
    /// Each square's place among them.
    place: FxHashMap<Cell, u32>,
    dir: &'a str,
}
impl Maker<'_> {
    /// What a block's records reach, of squares but its tile's own.
    fn block(&self, tile: Cell, at: u64, n: u64, out: &mut Vec<Entry>) {
        let raw = crate::pack::unpack(&self.pack.read(at, n));
        let mut huge: FxHashMap<(u8, i64), (u64, usize, bool)> = FxHashMap::default();
        for h in tiledec::huge_in(&raw).unwrap_or_else(|| panic!("reach: {}: a block's huge shapes, at {at}", self.dir)) {
            // (Its own shape, else its outline.)
            let e = huge.entry((h.t, h.id)).or_insert((h.at, h.len, h.outline));
            if e.2 && !h.outline {
                *e = (h.at, h.len, false);
            }
        }
        for (i, r) in tiledec::decode(&raw, &|_, _| true).recs.iter().enumerate() {
            // (One a cut has no shape of: anywhere in its box, for all this says.)
            let left = self.left.contains(&(r.t, r.id));
            let whole = huge.get(&(r.t, r.id)).filter(|h| !left && (!h.2 || r.g.is_none())).and_then(|h| {
                tiledec::decode(&crate::pack::unpack(&self.pack.read(h.0, h.1 as u64)), &|_, _| true).recs.into_iter().next()?.g
            });
            let s = match (whole.as_ref().or(r.g.as_ref()).or(r.o.as_deref()), r.p, r.b()) {
                (Some(g), ..) => Shape::of(g),
                (_, _, Some(b)) if left => Shape::of(&Geom::Lines(POLYGON, vec![vec![[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]])),
                (_, Some(p), _) => Shape::of(&Geom::Point(p)),
                (_, _, Some(b)) => Shape::of(&Geom::Point([(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0])),
                _ => continue,
            };
            // (From the smallest square that has all of it.)
            let (mut c, b) = (tile, wide(s.bbox, 2.0 * SLACK));
            if s.segs.is_empty() || self.tree.only_own(tile, &s.bbox) {
                continue;
            }
            while c[0] > 0 && !within(&b, &self.tree.boxes[&c]) {
                c = parent(c);
            }
            let all: Vec<u32> = (0..s.segs.len() as u32).collect();
            self.tree.visit(tile, c, &s, &all, &mut |c, m| {
                let mask = if left { Some(m.map_or([0x55; MASK], |m| m.map(|v| (v | v >> 1) & 0x55))) } else { m };
                out.push(Entry { leaf: self.place[&c], at, n: i as u32, mask });
            });
        }
    }
}

/// A square's list, packed: its entries, in order.
fn list(l: &[Entry]) -> Vec<u8> {
    let blocks: Vec<&[Entry]> = l.chunk_by(|a, b| a.at == b.at).collect();
    let (mut o, mut at) = (Vec::new(), 0);
    put(&mut o, blocks.len() as u64);
    for b in blocks {
        put(&mut o, b[0].at - at);
        at = b[0].at;
        put(&mut o, b.len() as u64);
        let mut last = 0;
        for e in b {
            put(&mut o, (e.n - last) as u64);
            last = e.n;
        }
    }
    for e in l {
        o.push(e.mask.is_some() as u8);
        e.mask.iter().for_each(|m| o.extend_from_slice(m));
    }
    zstd::bulk::compress(&o, 12).unwrap()
}

pub fn run(dir: &str) {
    let index: serde_json::Value = serde_json::from_slice(&std::fs::read(format!("{dir}/index.json")).unwrap_or_else(|e| panic!("{dir}/index.json: {e}"))).unwrap();
    let tiles: Vec<(Cell, TileAt)> = crate::names::tile_list(dir, &index).into_iter().map(|t| {
        let mid = |a: f64, b: f64| (a + b) / 2.0;
        let (x, y) = (crate::mercator::x_from_lon(mid(t.bbox[0], t.bbox[2])), crate::mercator::y_from_lat(mid(t.bbox[1], t.bbox[3])));
        (if t.zoom == 0 { [0, 0, 0] } else { [t.zoom as i64, column_from_x(x as i64, t.zoom), row_from_y(y as i64, t.zoom)] }, t)
    }).collect();
    let part_max: u64 = std::env::var("PART_MAX").ok().and_then(|v| v.parse().ok()).unwrap_or(4_000_000);
    // The tiles' list's pieces' cells, in order (js/goblin/tilesbin.js piecesOf): each one's page.
    let page_of = |c: Cell| if c[0] <= PAGE { None } else { let k = 1 << (c[0] - PAGE); Some((c[1].div_euclid(k), c[2].div_euclid(k))) };
    let mut pages: FxHashMap<Option<(i64, i64)>, usize> = FxHashMap::from_iter([(None, 0)]);
    for (c, _) in tiles.iter().filter(|t| t.0[0] >= PAGE) {
        let k = if c[0] == PAGE { Some((c[1], c[2])) } else { page_of(*c) };
        let n = pages.len();
        pages.entry(k).or_insert(n);
    }
    // A region's cut's own tiles, of all the build's that its list has.
    let region = &index["region"];
    let had: Option<FxHashSet<u64>> = region["tiles"].as_array().map(|a| a.iter().filter_map(|v| v.as_u64()).collect());
    let bbox: Option<Vec<f64>> = region["bbox"].as_array().map(|a| a.iter().filter_map(|v| v.as_f64()).collect());
    let mine: Vec<&(Cell, TileAt)> = tiles.iter().filter(|(_, t)| had.as_ref().is_none_or(|h| h.contains(&t.offset)) && bbox.as_ref().is_none_or(|b| meets(&t.bbox, &[b[0], b[1], b[2], b[3]]))).collect();
    let tree = Tree::new(mine.iter().map(|t| t.0));
    let mut leaves = Vec::new();
    tree.leaves([0, 0, 0], &mut leaves);
    leaves.sort_by_cached_key(|&c| (pages[&page_of(c)], c));
    let place = leaves.iter().enumerate().map(|(i, c)| (*c, i as u32)).collect();
    let left = region["left"].as_array().into_iter().flatten().filter_map(|v| {
        let s = v.as_str()?;
        Some((match s.get(..1)? { "n" => 0, "w" => 1, _ => 2 }, s[1..].parse().ok()?))
    }).collect();
    let maker = Maker { tree, pack: PackParts::of_index(dir, &index).expect("reach: a packed build only"), left, place, dir };

    // Each block that may have something of another square's: what it reaches, on disk by where the squares are.
    let p = crate::Phase::start("blocks read");
    let tmp = format!("{dir}/reach.tmp");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    let per = leaves.len().div_ceil(SPILLS).max(1);
    let spills: Vec<Mutex<std::fs::File>> = (0..leaves.len().div_ceil(per)).map(|i| Mutex::new(std::fs::File::create(format!("{tmp}/{i}")).unwrap())).collect();
    let mut blocks: Vec<(Cell, u64, u64)> = mine.iter().flat_map(|(c, t)| {
        let maker = &maker;
        t.parts().into_iter().filter(move |(_, n, b)| *n > 0 && !b.is_some_and(|b| maker.tree.only_own(*c, &block_box(&t.bbox, b)))).map(|(at, n, _)| (*c, at, n))
    }).collect();
    let bytes: u64 = blocks.iter().map(|b| b.2).sum();
    // (The most first: one at the end would be waited for.)
    blocks.sort_by_key(|b| (std::cmp::Reverse(b.2), b.1));
    let total: usize = blocks.par_iter().with_max_len(1).map(|&(c, at, n)| {
        let mut out = Vec::new();
        maker.block(c, at, n, &mut out);
        out.sort_unstable_by_key(|e| e.leaf);
        for some in out.chunk_by(|a, b| a.leaf as usize / per == b.leaf as usize / per) {
            let mut b = Vec::new();
            some.iter().for_each(|e| e.write(&mut b));
            spills[some[0].leaf as usize / per].lock().unwrap().write_all(&b).unwrap();
        }
        out.len()
    }).sum();
    drop(spills);
    p.done();

    // The lists, some files' at a time, in the squares' order.
    let p = crate::Phase::start("lists written");
    let (mut lengths, mut parts, mut end) = (Vec::with_capacity(leaves.len()), Vec::<u64>::new(), 0u64);
    let mut file: Option<std::io::BufWriter<std::fs::File>> = None;
    let spilled: Vec<usize> = (0..leaves.len()).step_by(per).collect();
    for some in spilled.chunks(rayon::current_num_threads()) {
        let made: Vec<Vec<Vec<u8>>> = some.par_iter().map(|&first| {
            let path = format!("{tmp}/{}", first / per);
            let raw = std::fs::read(&path).unwrap();
            std::fs::remove_file(&path).unwrap();
            let (mut b, mut all) = (&raw[..], Vec::new());
            while !b.is_empty() {
                all.push(Entry::read(&mut b).expect("reach.tmp: cut short"));
            }
            drop(raw);
            all.sort_unstable_by_key(|e| (e.leaf, e.at, e.n));
            let mut out = vec![Vec::new(); per.min(leaves.len() - first)];
            for l in all.chunk_by(|a, b| a.leaf == b.leaf) {
                out[l[0].leaf as usize - first] = list(l);
            }
            out
        }).collect();
        for l in made.into_iter().flatten() {
            if file.is_none() || end + l.len() as u64 > parts[parts.len() - 1] + part_max && end > parts[parts.len() - 1] {
                file = Some(std::io::BufWriter::new(std::fs::File::create(format!("{dir}/reach.{}.bin", parts.len())).unwrap()));
                parts.push(end);
            }
            file.as_mut().unwrap().write_all(&l).unwrap();
            end += l.len() as u64;
            lengths.push(l.len() as u64);
        }
    }
    file.unwrap().into_inner().unwrap();
    std::fs::remove_dir_all(&tmp).unwrap();
    // The pages.
    let (mut starts, mut at) = (Vec::with_capacity(leaves.len()), 0);
    for n in &lengths {
        starts.push(at);
        at += n;
    }
    let mut each: Vec<Vec<usize>> = vec![Vec::new(); pages.len()];
    leaves.iter().enumerate().for_each(|(i, &c)| each[pages[&page_of(c)]].push(i));
    let made: Vec<Vec<u8>> = each.par_iter().map(|of| {
        if of.is_empty() {
            return Vec::new();
        }
        let (mut o, mut last) = (Vec::new(), [0; 3]);
        put(&mut o, of.len() as u64);
        put(&mut o, starts[of[0]]);
        for &i in of {
            for (v, l) in leaves[i].iter().zip(&mut last) {
                put(&mut o, zig(v - *l));
                *l = *v;
            }
            put(&mut o, lengths[i]);
        }
        zstd::bulk::compress(&o, 19).unwrap()
    }).collect();
    std::fs::write(format!("{dir}/reach.pages.bin"), made.concat()).unwrap();
    p.done();

    let mut index = index;
    index["reach"] = serde_json::json!({ "file": "reach.pages.bin", "pages": made.iter().map(Vec::len).collect::<Vec<_>>(), "parts": parts });
    let mut s = String::new();
    crate::themed::js_json(&mut s, &index);
    // (All at once: another step may be reading it.)
    std::fs::write(format!("{dir}/index.json.part"), s).unwrap();
    std::fs::rename(format!("{dir}/index.json.part"), format!("{dir}/index.json")).unwrap();
    println!("reach: {} squares, {total} things that reach them, {:.1} MB (their pages {:.0} kB, the first {:.0} kB); {} of {} blocks read, {:.1} MB", leaves.len(), end as f64 / 1e6, made.iter().map(Vec::len).sum::<usize>() as f64 / 1e3, made[0].len() as f64 / 1e3, blocks.len(), mine.iter().map(|t| t.1.parts().iter().filter(|p| p.1 > 0).count()).sum::<usize>(), bytes as f64 / 1e6);
}

#[cfg(test)]
mod tests {
    use super::*;

    // A tile, one in its south-east quarter's north-west quarter, and one beside it.
    fn tree() -> Tree {
        Tree::new([[8, 70, 92], [10, 282, 370], [8, 71, 92]].into_iter())
    }
    fn reached(tree: &Tree, tile: Cell, g: &Geom) -> FxHashMap<Cell, Option<[u8; MASK]>> {
        let (s, mut out) = (Shape::of(g), FxHashMap::default());
        let all: Vec<u32> = (0..s.segs.len() as u32).collect();
        tree.visit(tile, [0; 3], &s, &all, &mut |c, m| assert!(out.insert(c, m).is_none()));
        out
    }

    #[test]
    fn the_smallest_squares() {
        let (t, mut all) = (tree(), Vec::new());
        t.leaves([8, 70, 92], &mut all);
        // (Three quarters that have none, and of the fourth, three and the tile.)
        assert_eq!(all, [[9, 140, 184], [9, 141, 184], [9, 140, 185], [10, 282, 370], [10, 283, 370], [10, 282, 371], [10, 283, 371]]);
        assert!(all.iter().all(|&c| t.own(c, if c == [10, 282, 370] { c } else { [8, 70, 92] })));
        assert!(!t.own([10, 282, 370], [8, 70, 92]) && !t.own([9, 144, 184], [8, 71, 92]) && t.own([8, 71, 92], [8, 71, 92]));
    }

    #[test]
    fn what_a_shape_reaches() {
        let t = tree();
        let [w, s, e, n] = tile_box([10, 282, 370]);
        let (dx, dy) = (e - w, n - s);
        // An area of the big tile's over all of the small one: all inside. Not said of its own squares.
        let over = |k: f64| Geom::Lines(POLYGON, vec![vec![[w - k * dx, s - k * dy], [e + k * dx, s - k * dy], [e + k * dx, n + k * dy], [w - k * dx, n + k * dy], [w - k * dx, s - k * dy]]]);
        assert_eq!(reached(&t, [8, 70, 92], &over(0.5)), FxHashMap::from_iter([([10, 282, 370], None)]));
        // The small tile's own: said of the big one's squares that it's in, not of itself.
        let of: FxHashSet<Cell> = reached(&t, [10, 282, 370], &over(0.1)).into_keys().collect();
        assert!(of.contains(&[9, 140, 184]) && of.contains(&[10, 283, 371]) && !of.contains(&[10, 282, 370]) && !of.contains(&[8, 71, 92]));
        // A line across its middle: a row of edges. In a hole: nothing.
        let at = |m: &[u8; MASK], x: usize, y: usize| m[(y * N + x) / 4] >> (2 * (x % 4)) & 3;
        let m = reached(&t, [8, 70, 92], &Geom::Line(tiledec::LINESTRING, vec![[w - dx, s + 0.53 * dy], [e + dx, s + 0.53 * dy]]))[&[10, 282, 370]].unwrap();
        assert!((0..N).all(|x| (0..N).all(|y| at(&m, x, y) == if y == 8 { EDGE } else { 0 })));
        let (Geom::Lines(_, out), Geom::Lines(_, hole)) = (over(0.5), over(-0.25)) else { unreachable!() };
        let m = reached(&t, [8, 70, 92], &Geom::Lines(POLYGON, vec![out[0].clone(), hole[0].clone()]))[&[10, 282, 370]].unwrap();
        assert_eq!([at(&m, 1, 1), at(&m, 8, 8), at(&m, 14, 8)], [INSIDE, 0, INSIDE]);
        assert!((3..=4).any(|x| at(&m, x, 8) == EDGE));
        // What's in a tile's own squares alone isn't looked at.
        assert!(t.only_own([10, 282, 370], &[w + 0.1 * dx, s + 0.1 * dy, e - 0.1 * dx, n - 0.1 * dy]) && !t.only_own([10, 282, 370], &[w + 0.1 * dx, s, e, n]));
        assert!(!t.only_own([8, 70, 92], &[w + 0.1 * dx, s + 0.1 * dy, e - 0.1 * dx, n - 0.1 * dy]) && t.only_own([8, 70, 92], &[e + 0.1 * dx, s + 0.1 * dy, e + 0.2 * dx, n - 0.1 * dy]));
    }

    #[test]
    fn an_entry_on_disk() {
        let mut b = Vec::new();
        let two = [Entry { leaf: 7, at: 1 << 40, n: 3, mask: None }, Entry { leaf: 8, at: 5, n: 0, mask: Some([9; MASK]) }];
        two.iter().for_each(|e| e.write(&mut b));
        let mut left = &b[..];
        for e in &two {
            let got = Entry::read(&mut left).unwrap();
            assert_eq!((got.leaf, got.at, got.n, got.mask), (e.leaf, e.at, e.n, e.mask));
        }
        assert!(left.is_empty() && Entry::read(&mut &b[..9]).is_none());
    }
}
