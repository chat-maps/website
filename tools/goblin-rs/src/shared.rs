// SPDX-License-Identifier: AGPL-3.0-only
// Lines simplified, SIMPLIFY metres (0.6; unset or 0: as mapped), so that what's shared stays
// shared (#933): a point goes only if every line it's on runs through it the same way (the
// same points either side), and then from all of them. A line is cut at the points that
// stay whatever they add (pinned), and each stretch between them simplified by itself, the
// same way round whichever line it's read from.
//
// Pinned:
//   - where lines meet, part or end: a point with other points either side in another line
//     (or elsewhere in the same one), and an open line's ends
//   - a junction the record names (its j)
//   - every point of a building, of a squared ring, and of a small or thin ring (SMALL, THIN)
//   - every node SIMPLIFY_GOB (the build's GOB) has as a feature: tagged, a relation's
//     member, or at another's place (a gate, a stop, a turn restriction's via)
//   - a line's points either side of an area's edge (below)
// Points are told apart by their cells, so nodes at one place are one, and a region's GOB,
// with no way node IDs, does.
//
// By areas, so the planet's points are never all in memory. A point's area is the deepest
// tile over it (Areas); a stretch, cut at their edges, is in one. First, from each tile, the
// parts of its lines in others' areas go to a scratch file (runs, spill). Then each area by
// itself, from its tile's lines and those: which of its cells' points go. They're
// written, by zoom-12 tile, to the sidecar's simplified.bin, which themed and kinds read
// (mapped, not loaded) to drop them from every line: a point goes from all its lines or none,
// whatever the areas said.

use crate::bytes::{unzigzag, ByteReader};
use crate::codec::{Rec, Ring};
use crate::geometry::{cell, Geom, Pt, CELL};
use crate::relindex::put;
use rustc_hash::{FxHashMap, FxHashSet};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::os::unix::fs::FileExt;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

/// A ring (or a closed line) whose area is under (SMALL × SIMPLIFY)², or that's THIN × SIMPLIFY across or less
/// (twice its area, by its way round), stays as mapped: 900 m² and 6 m, at 0.6. (So none
/// goes flat: its way round moved by SIMPLIFY takes at most a fifth of it.)
const SMALL: f64 = 50.0;
const THIN: f64 = 10.0;

/// SIMPLIFY, in metres (None: as mapped).
pub fn metres() -> Option<f64> {
    static M: OnceLock<Option<f64>> = OnceLock::new();
    *M.get_or_init(|| match std::env::var("SIMPLIFY") {
        Ok(v) if !v.is_empty() => Some(v.parse::<f64>().unwrap_or_else(|_| panic!("SIMPLIFY={v}: want metres"))).filter(|m| *m > 0.0),
        _ => None,
    })
}

type Cell = (i64, i64);
/// The cells' west and south, from the middle: each of a point's is within 0..2^26.
const HALF: i64 = 1 << 25;
/// A zoom-12 tile's side in cells, as bits.
const Z12: u32 = 14;
/// A cell as one number, by its zoom-12 tile (24 bits), its block of 256 × 256 cells there
/// (12), then its place in that (16): in order, as Dropped has them.
fn key(c: Cell) -> u64 {
    let x = (c.0 + HALF).clamp(0, 2 * HALF - 1) as u64;
    let y = (c.1 + HALF).clamp(0, 2 * HALF - 1) as u64;
    let (bx, by) = (x >> 8 & 63, y >> 8 & 63);
    (y >> Z12) << 40 | (x >> Z12) << 28 | by << 22 | bx << 16 | (y & 255) << 8 | x & 255
}
fn z12(k: u64) -> usize {
    (k >> 28) as usize
}
/// Whether a cell is on or beside a zoom-12 tile's edge: always kept, as a point there may be
/// rounded to one side, and its line's tiles be the other's.
fn at_edge(c: Cell) -> bool {
    let e = |v: i64| ((v + HALF + 1) & ((1 << Z12) - 1)) < 3;
    e(c.0) || e(c.1)
}

/// Each zoom-12 tile's deepest tile, by its place in the index's list (NONE: no tile).
pub struct Areas(Vec<u32>);
const NONE: u32 = u32::MAX;
impl Areas {
    pub fn new(tiles: &[(u32, i64, i64)]) -> Areas {
        let mut a = vec![NONE; 1 << 24];
        let mut order: Vec<usize> = (0..tiles.len()).collect();
        order.sort_by_key(|&i| tiles[i].0);
        for i in order {
            let (zoom, col, row) = tiles[i];
            assert!(zoom <= 12, "simplify: a tile at zoom {zoom}");
            let b = crate::mercator::tile_bounds(zoom, col, row);
            let (x, y, n) = (((b.min_x + (1 << 31)) >> 20) as usize, ((b.min_y + (1 << 31)) >> 20) as usize, 1usize << (12 - zoom));
            for y in y..y + n {
                a[y << 12 | x..][..n].fill(i as u32);
            }
        }
        Areas(a)
    }
    fn of(&self, c: Cell) -> u32 {
        self.0[z12(key(c))]
    }
    /// Whether all of a box ([w, s, e, n], a cell wider each side: near's) is in area `a`:
    /// then so are all a record's points in it. (No for a box over more than 8 × 8 zoom-12
    /// tiles: not worth looking.)
    fn holds(&self, b: &[f64; 4], a: u32) -> bool {
        let ((w, s), (e, n)) = (cell(&[b[0], b[1]]), cell(&[b[2], b[3]]));
        let (lo, hi) = (key((w - 1, s.min(n) - 1)), key((e + 1, s.max(n) + 1)));
        let ((x0, y0), (x1, y1)) = ((z12(lo) & 4095, z12(lo) >> 12), (z12(hi) & 4095, z12(hi) >> 12));
        x1 >= x0 && y1 >= y0 && x1 - x0 < 8 && y1 - y0 < 8 && (y0..=y1).all(|y| self.0[y << 12 | x0..=y << 12 | x1].iter().all(|&t| t == a))
    }
}

/// A line's points in one area, one after another.
#[derive(Clone, Copy, PartialEq)]
enum Run {
    /// Points that stay.
    Pins = 0,
    /// Its first and last stay.
    Open = 1,
    /// All of a closed line (without its last point, its first again).
    Closed = 2,
}

/// A record's lines as runs, each in one area.
fn runs(r: &Rec, m: f64, areas: &Areas, f: &mut dyn FnMut(u32, Run, &[Cell])) {
    if let Some(p) = r.p.filter(|_| r.g.is_none() && r.t == 0) {
        let c = cell(&p);
        f(areas.of(c), Run::Pins, &[c]);
    }
    for (is_g, g) in [(true, &r.g), (false, &r.o)] {
        let Some(g) = g else { continue };
        each_line(g, &mut |li, pts, what| {
            let square = is_g && is_square(r, li);
            if square {
                // (Decoded, its corners aren't quite where they were.)
                pts.iter().for_each(|p| near(p, 0.3, &mut |c| f(areas.of(c), Run::Pins, &[c])));
            }
            let (mut c, closed) = cells(pts, if is_g { r.gc.as_deref() } else { r.oc.as_deref() }, li);
            let n = c.len();
            if n == 0 {
                return;
            }
            let kept = square || stays(r, &c, closed, what, m);
            let at: Vec<u32> = c.iter().map(|&c| areas.of(c)).collect();
            if at.iter().all(|a| *a == at[0]) {
                return f(at[0], if kept { Run::Pins } else if closed { Run::Closed } else { Run::Open }, &c);
            }
            let mut at = at;
            if closed {
                // (From where it comes into an area.)
                let s = (0..n).find(|&i| at[i] != at[(i + n - 1) % n]).unwrap();
                c.to_mut().rotate_left(s);
                at.rotate_left(s);
            }
            let mut i = 0;
            while i < n {
                let j = (i..n).find(|&j| at[j] != at[i]).unwrap_or(n);
                f(at[i], if kept { Run::Pins } else { Run::Open }, &c[i..j]);
                i = j;
            }
        });
    }
    if let (Some(j), Some(l)) = (&r.j, r.g.as_ref().and_then(first_line)) {
        for p in j.iter().filter_map(|(k, _)| l.get(*k as usize)) {
            f(areas.of(cell(p)), Run::Pins, &[cell(p)]);
        }
    }
}

/// Whether a line (its cells) keeps every point, whatever else is on them.
fn stays(r: &Rec, c: &[Cell], closed: bool, what: What, m: f64) -> bool {
    is_stiff(r) || what == What::Points || (closed || what == What::Ring) && {
        let metre = cell_metres(c[0].1);
        let n = c.len();
        let (mut twice, mut round) = (0i128, 0.0);
        for i in 0..n {
            let ((ax, ay), (bx, by)) = (c[i], c[(i + 1) % n]);
            twice += ((ax - c[0].0) * (by - c[0].1) - (bx - c[0].0) * (ay - c[0].1)) as i128;
            round += ((bx - ax) as f64).hypot((by - ay) as f64);
        }
        let (twice, round) = (twice.unsigned_abs() as f64 * metre * metre, round * metre);
        twice / 2.0 < (SMALL * m).powi(2) || twice < THIN * m * round
    }
}

/// A point's cell, and those it's within `by` cells of being in: a node halfway between two
/// may be in either once rounded.
fn near(p: &Pt, by: f64, f: &mut dyn FnMut(Cell)) {
    use crate::mercator::x_from_lon;
    // (Its y once: cell_y_and's, which cell's is.)
    let x = x_from_lon(p[0]) / CELL;
    let (cy, y) = crate::geometry::cell_y_and(p[1]);
    let c = (crate::jsmath::round(x) as i64, cy);
    debug_assert_eq!(c, cell(p));
    f(c);
    let mut last = c;
    for (dx, dy) in [(-by, -by), (-by, by), (by, by), (by, -by)] {
        let d = ((x + dx + 0.5).floor() as i64, (y + dy + 0.5).floor() as i64);
        if d != c && d != last {
            f(d);
            last = d;
        }
    }
}

/// A run as bytes: its count and kind, then each cell from the one before.
fn write_run(out: &mut Vec<u8>, kind: Run, c: &[Cell]) {
    put(out, (c.len() as u64) << 2 | kind as u64);
    let zig = |v: i64| ((v << 1) ^ (v >> 63)) as u64;
    let mut l = (0, 0);
    for &(x, y) in c {
        put(out, zig(x - l.0));
        put(out, zig(y - l.1));
        l = (x, y);
    }
}
fn read_runs(b: &[u8], f: &mut dyn FnMut(Run, &[Cell])) {
    let mut r = ByteReader::new(b, 0);
    let mut c = Vec::new();
    while r.p < b.len() {
        let h = r.varint();
        let mut l = (0, 0);
        c.clear();
        for _ in 0..h >> 2 {
            l = (l.0 + unzigzag(r.varint()), l.1 + unzigzag(r.varint()));
            c.push(l);
        }
        f([Run::Pins, Run::Open, Run::Closed][(h & 3) as usize], &c);
    }
}

/// The points lines say things of (SIMPLIFY_CHECK's): what each line says of each.
#[derive(Default)]
struct Area {
    /// A cell's points either side, hashed, its lowest bit 1; 0: pinned.
    at: FxHashMap<u64, u64>,
}
impl Area {
    fn see(&mut self, kind: Run, c: &[Cell]) {
        let n = c.len();
        for i in 0..n {
            let ends = kind == Run::Open && (i == 0 || i == n - 1);
            if kind == Run::Pins || ends || at_edge(c[i]) {
                self.at.insert(key(c[i]), 0);
                continue;
            }
            let (a, b) = (key(c[(i + n - 1) % n]), key(c[(i + 1) % n]));
            let mut h = rustc_hash::FxHasher::default();
            (a.min(b), a.max(b)).hash(&mut h);
            let v = h.finish() | 1;
            self.at.entry(key(c[i])).and_modify(|x| if *x != v { *x = 0 }).or_insert(v);
        }
    }
}

/// A run's points that go, given those that stay whatever (keep), into out: Douglas-Peucker
/// between those that stay, the same whichever line it's read from.
fn run_dropped(kind: Run, c: &[Cell], mut keep: Vec<bool>, m: f64, out: &mut Vec<u64>) {
    let n = c.len();
    if keep.iter().all(|k| *k) {
        return;
    }
    // (From a pinned point, or with none the least cell: the same whichever line has it.)
    let start = if kind == Run::Closed { keep.iter().position(|&k| k).unwrap_or_else(|| (0..n).min_by_key(|&i| key(c[i])).unwrap()) } else { 0 };
    let end = if kind == Run::Closed { n } else { n - 1 };
    let at = |i: usize| (start + i) % n;
    let mut from = 0;
    for i in 1..=end {
        if keep[at(i)] || i == end {
            if i > from + 1 {
                stretch(&(from..=i).map(at).collect::<Vec<_>>(), c, m, &mut keep);
            }
            from = i;
        }
    }
    out.extend((0..n).filter(|&i| !keep[i]).map(|i| key(c[i])));
}

/// Area's, sorted, not hashed (the second pass's: the same points go). Its runs' cells one
/// after another; each point seen as (its cell, its points either side hashed or 0 pinned,
/// where it is in those cells or NOWHERE), all sorted by cell once, so each cell's say is
/// worked out in one sweep and written back to where its points are.
#[derive(Default)]
struct Sorted {
    cells: Vec<Cell>,
    runs: Vec<(u32, u32, Run)>,
    pts: Vec<(u64, u64, u32)>,
    seen: FxHashSet<u128>,
}
const NOWHERE: u32 = u32::MAX;
impl Sorted {
    fn add(&mut self, kind: Run, c: &[Cell]) {
        let n = c.len();
        if n > 1 {
            // (A run as Area has it once: its kind and cells, which its bytes are.)
            let mut h = xxhash_rust::xxh3::Xxh3::new();
            h.update(&[kind as u8]);
            for &(x, y) in c {
                h.update(&x.to_le_bytes());
                h.update(&y.to_le_bytes());
            }
            if !self.seen.insert(h.digest128()) {
                return;
            }
        }
        let kept = kind != Run::Pins && n >= 3;
        let base = self.cells.len() as u32;
        if kept {
            self.cells.extend_from_slice(c);
            self.runs.push((base, n as u32, kind));
        }
        for i in 0..n {
            let at = if kept { base + i as u32 } else { NOWHERE };
            let ends = kind == Run::Open && (i == 0 || i == n - 1);
            if kind == Run::Pins || ends || at_edge(c[i]) {
                self.pts.push((key(c[i]), 0, at));
                continue;
            }
            let (a, b) = (key(c[(i + n - 1) % n]), key(c[(i + 1) % n]));
            let mut h = rustc_hash::FxHasher::default();
            (a.min(b), a.max(b)).hash(&mut h);
            self.pts.push((key(c[i]), h.finish() | 1, at));
        }
    }
    /// How many points (cells), and the cells whose points go, in order.
    fn dropped(mut self, m: f64) -> (usize, Vec<u64>) {
        self.pts.sort_unstable_by_key(|p| p.0);
        let mut keep = vec![false; self.cells.len()];
        let mut points = 0;
        for g in self.pts.chunk_by(|a, b| a.0 == b.0) {
            points += 1;
            let stays = g[0].1 == 0 || g.iter().any(|p| p.1 != g[0].1);
            if stays {
                g.iter().filter(|p| p.2 != NOWHERE).for_each(|p| keep[p.2 as usize] = true);
            }
        }
        drop(std::mem::take(&mut self.pts));
        let mut out = Vec::new();
        for &(at, n, kind) in &self.runs {
            let (at, n) = (at as usize, n as usize);
            run_dropped(kind, &self.cells[at..at + n], keep[at..at + n].to_vec(), m, &mut out);
        }
        out.sort_unstable();
        out.dedup();
        (points, out)
    }
}

/// A stretch between two pinned points (`at`: where its points are in c), Douglas-Peucker:
/// those it keeps, in `keep`. The same whichever way round it's read.
fn stretch(at: &[usize], c: &[Cell], m: f64, keep: &mut [bool]) {
    let n = at.len();
    keep[at[0]] = true;
    keep[at[n - 1]] = true;
    let k = |i: usize| key(c[at[i]]);
    let back = if k(0) != k(n - 1) { k(0) > k(n - 1) } else { k(1) > k(n - 2) };
    let at: Vec<usize> = if back { at.iter().rev().copied().collect() } else { at.to_vec() };
    let p = |i: usize| (c[at[i]].0 as f64, c[at[i]].1 as f64);
    // (Each cell's metres at the stretch's end nearest the pole, where they're fewest: no
    // point moves more than m.)
    let most = m / at.iter().map(|&i| cell_metres(c[i].1)).fold(0.0, f64::max);
    let away = |x: usize, i: usize, j: usize| {
        let ((ax, ay), (bx, by), (x, y)) = (p(i), p(j), p(x));
        let (dx, dy) = (bx - ax, by - ay);
        let l = dx * dx + dy * dy;
        let u = if l > 0.0 { (((x - ax) * dx + (y - ay) * dy) / l).clamp(0.0, 1.0) } else { 0.0 };
        (x - ax - u * dx).powi(2) + (y - ay - u * dy).powi(2)
    };
    let mut todo = Vec::new();
    if c[at[0]] == c[at[n - 1]] {
        // (Round to where it began: its farthest point too.)
        let far = (1..n - 1).fold(1, |b, x| if away(x, 0, 0) > away(b, 0, 0) { x } else { b });
        keep[at[far]] = true;
        todo.extend([(0, far), (far, n - 1)]);
    } else {
        todo.push((0, n - 1));
    }
    while let Some((i, j)) = todo.pop() {
        let (mut b, mut bd) = (usize::MAX, most * most);
        for x in i + 1..j {
            let d = away(x, i, j);
            if d > bd {
                (b, bd) = (x, d);
            }
        }
        if b != usize::MAX {
            keep[at[b]] = true;
            todo.extend([(i, b), (b, j)]);
        }
    }
}

/// A cell's side, metres, at a row.
fn cell_metres(y: i64) -> f64 {
    // (1 / cosh of the Mercator y: the latitude's cosine.)
    const E: f64 = 40_075_016.68;
    E / (2 * HALF) as f64 / (y as f64 * std::f64::consts::PI / HALF as f64).cosh()
}

/// A line's cells, and whether it's closed (then without its last, its first again).
/// (Read from its record's, Rec::gc or oc `have`, line `li`, where they're there.)
fn cells<'a>(pts: &[Pt], have: Option<&'a [Vec<Cell>]>, li: usize) -> (std::borrow::Cow<'a, [Cell]>, bool) {
    use std::borrow::Cow;
    let c = crate::codec::cells_of(pts, have, li);
    let closed = c.len() > 2 && c[0] == c[c.len() - 1];
    if !closed {
        return (c, false);
    }
    // (Its record's own aren't copied to leave the last off: looked at as far as it.)
    (match c { Cow::Borrowed(b) => Cow::Borrowed(&b[..b.len() - 1]), Cow::Owned(mut v) => { v.pop(); Cow::Owned(v) } }, true)
}

/// A building's points all stay.
fn is_stiff(r: &Rec) -> bool {
    ["building", "building:part"].iter().any(|k| r.tag(k).is_some_and(|v| !v.is_empty()))
}
fn is_square(r: &Rec, li: usize) -> bool {
    matches!(r.sq.as_ref().and_then(|s| s.get(li)), Some(Ring::Square(_)))
}
#[derive(Clone, Copy, PartialEq)]
enum What {
    Points,
    Line,
    Ring,
}
/// A shape's lines, numbered as codec.rs does (a record's sq).
fn each_line(g: &Geom, f: &mut dyn FnMut(usize, &Vec<Pt>, What)) {
    fn go(g: &Geom, li: &mut usize, f: &mut dyn FnMut(usize, &Vec<Pt>, What)) {
        let mut one = |l: &Vec<Pt>, w| {
            f(*li, l, w);
            *li += 1;
        };
        match g {
            Geom::Point(_) => {}
            Geom::MultiPoint(l) => one(l, What::Points),
            Geom::LineString(l) => one(l, What::Line),
            Geom::MultiLineString(ls) => ls.iter().for_each(|l| one(l, What::Line)),
            Geom::Polygon(ls) => ls.iter().for_each(|l| one(l, What::Ring)),
            Geom::MultiPolygon(ps) => ps.iter().flatten().for_each(|l| one(l, What::Ring)),
            Geom::GeometryCollection(gs) => gs.iter().for_each(|g| go(g, li, f)),
        }
    }
    go(g, &mut 0, f)
}
fn each_line_mut(g: &mut Geom, f: &mut dyn FnMut(usize, &mut Vec<Pt>, What)) {
    fn go(g: &mut Geom, li: &mut usize, f: &mut dyn FnMut(usize, &mut Vec<Pt>, What)) {
        let mut one = |l: &mut Vec<Pt>, w| {
            f(*li, l, w);
            *li += 1;
        };
        match g {
            Geom::Point(_) => {}
            Geom::MultiPoint(l) => one(l, What::Points),
            Geom::LineString(l) => one(l, What::Line),
            Geom::MultiLineString(ls) => ls.iter_mut().for_each(|l| one(l, What::Line)),
            Geom::Polygon(ls) => ls.iter_mut().for_each(|l| one(l, What::Ring)),
            Geom::MultiPolygon(ps) => ps.iter_mut().flatten().for_each(|l| one(l, What::Ring)),
            Geom::GeometryCollection(gs) => gs.iter_mut().for_each(|g| go(g, li, f)),
        }
    }
    go(g, &mut 0, f)
}
fn first_line(g: &Geom) -> Option<Vec<Pt>> {
    let mut out = None;
    each_line(g, &mut |li, l, _| if li == 0 { out = Some(l.clone()) });
    out
}

/// simplified.bin: MAGIC, SIMPLIFY (f64), then each zoom-12 tile's cells whose points go
/// (chunk), then its directory ((tile, where) u32, u64), its count and where it starts
/// (u64s).
const MAGIC: &[u8; 8] = b"GSIMPL1\n";
/// A zoom-12 tile's: how many blocks (u16), each one's number (u16) and where its cells end
/// (u32), then the cells, each a u16; all in order.
fn chunk(keys: &[u64], out: &mut Vec<u8>) {
    let mut blocks: Vec<(u16, u32)> = Vec::new();
    for (i, k) in keys.iter().enumerate() {
        let b = (k >> 16 & 4095) as u16;
        match blocks.last_mut() {
            Some(l) if l.0 == b => l.1 = i as u32 + 1,
            _ => blocks.push((b, i as u32 + 1)),
        }
    }
    out.extend((blocks.len() as u16).to_le_bytes());
    blocks.iter().for_each(|b| out.extend(b.0.to_le_bytes()));
    blocks.iter().for_each(|b| out.extend(b.1.to_le_bytes()));
    keys.iter().for_each(|k| out.extend((*k as u16).to_le_bytes()));
}
pub struct Dropped {
    bytes: memmap2::Mmap,
    at: FxHashMap<u32, u64>,
}
impl Dropped {
    fn open(path: &str, m: f64) -> Dropped {
        let f = std::fs::File::open(path).unwrap_or_else(|e| panic!("{path}: {e} (goblin-rs themed, with SIMPLIFY, writes it)"));
        // (Written whole, then renamed into place: nothing changes it while it's mapped.)
        let bytes = unsafe { memmap2::Mmap::map(&f) }.unwrap_or_else(|e| panic!("{path}: {e}"));
        let u = |at: usize| u64::from_le_bytes(bytes[at..at + 8].try_into().unwrap());
        assert!(bytes.len() >= 32 && &bytes[..8] == MAGIC, "{path}: not goblin-rs themed's");
        assert_eq!(f64::from_bits(u(8)), m, "{path}: another SIMPLIFY's");
        let (n, dir) = (u(bytes.len() - 16) as usize, u(bytes.len() - 8) as usize);
        let at = (0..n).map(|i| dir + 12 * i).map(|e| (u32::from_le_bytes(bytes[e..e + 4].try_into().unwrap()), u(e + 4))).collect();
        Dropped { bytes, at }
    }
    /// A block's cells that go (as bytes, two each), by a key in it.
    fn block(&self, k: u64) -> &[u8] {
        let Some(&at) = self.at.get(&(z12(k) as u32)) else { return &[] };
        let b = &self.bytes[at as usize..];
        let n = u16::from_le_bytes([b[0], b[1]]) as usize;
        let want = (k >> 16 & 4095) as u16;
        let Some(i) = find(&b[2..2 + 2 * n], want) else { return &[] };
        let end = |i: usize| u32::from_le_bytes(b[2 + 2 * n + 4 * i..][..4].try_into().unwrap()) as usize;
        let from = if i == 0 { 0 } else { end(i - 1) };
        &b[2 + 6 * n..][2 * from..2 * end(i)]
    }
    /// Which of a line's points go.
    fn of(&self, c: &[Cell]) -> Vec<bool> {
        let (mut last, mut block) = (u64::MAX, &[][..]);
        c.iter()
            .map(|&c| {
                let k = key(c);
                if k >> 16 != last {
                    (last, block) = (k >> 16, self.block(k));
                }
                !block.is_empty() && find(block, k as u16).is_some()
            })
            .collect()
    }
    /// A record simplified: its shapes, and its junctions' indexes.
    fn apply(&self, r: &mut Rec, m: f64) {
        let sq = r.sq.take();
        let square = |li: usize| matches!(sq.as_ref().and_then(|s| s.get(li)), Some(Ring::Square(_)));
        let mut j = r.j.take();
        let whole = is_stiff(r);
        for is_g in [true, false] {
            let Some(mut g) = (if is_g { r.g.take() } else { r.o.take() }) else { continue };
            // (Its cells, Rec::gc: a line's that loses points loses them there too.)
            let mut have = if is_g { r.gc.take() } else { r.oc.take() };
            each_line_mut(&mut g, &mut |li, pts, what| {
                let (c, closed) = cells(pts, have.as_deref(), li);
                let n = c.len();
                let gone = self.of(&c);
                BEFORE.fetch_add(n, Ordering::Relaxed);
                let left = gone.iter().filter(|g| !**g).count();
                AFTER.fetch_add(left, Ordering::Relaxed);
                if left == n {
                    return;
                }
                // (What only this record says stays, did: else its area hadn't this line.)
                let wrong = whole || is_g && square(li) || !closed && (gone[0] || gone[n - 1]) || is_g && li == 0 && j.iter().flatten().any(|(k, _)| gone[*k as usize % n]) || stays(r, &c, closed, what, m);
                if wrong || closed && left < 3 {
                    STRAY.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                if is_g && li == 0 {
                    for (k, _) in j.iter_mut().flatten() {
                        *k = gone[..*k as usize].iter().filter(|x| !**x).count() as u32;
                    }
                }
                let mut out: Vec<Pt> = pts.iter().zip(&gone).filter(|(_, g)| !**g).map(|(p, _)| *p).collect();
                if closed {
                    out.push(out[0]);
                }
                // (Its cells, if they were its record's: those left, its first again if closed.)
                let left = matches!(c, std::borrow::Cow::Borrowed(_)).then(|| {
                    let mut left: Vec<Cell> = c.iter().zip(&gone).filter(|(_, g)| !**g).map(|(c, _)| *c).collect();
                    if closed {
                        left.push(left[0]);
                    }
                    left
                });
                if let (Some(left), Some(l)) = (left, have.as_mut().and_then(|h| h.get_mut(li))) {
                    *l = left;
                }
                *pts = out;
            });
            if is_g {
                (r.g, r.gc) = (Some(g), have);
            } else {
                (r.o, r.oc) = (Some(g), have);
            }
        }
        r.sq = sq;
        r.j = j;
    }
}
/// A u16 in some in order, as bytes: which it is.
fn find(b: &[u8], v: u16) -> Option<usize> {
    let at = |i: usize| u16::from_le_bytes([b[2 * i], b[2 * i + 1]]);
    let (mut lo, mut hi) = (0, b.len() / 2);
    while lo < hi {
        let mid = (lo + hi) / 2;
        if at(mid) < v { lo = mid + 1 } else { hi = mid }
    }
    (lo < b.len() / 2 && at(lo) == v).then_some(lo)
}

static BEFORE: AtomicUsize = AtomicUsize::new(0);
static AFTER: AtomicUsize = AtomicUsize::new(0);
static STRAY: AtomicUsize = AtomicUsize::new(0);
static DROPPED: OnceLock<Dropped> = OnceLock::new();

/// f of 0..n, on every core, each taking the next as it's free.
fn each(n: usize, f: &(dyn Fn(usize) + Sync)) {
    let next = AtomicUsize::new(0);
    let jobs = std::env::var("JOBS").ok().and_then(|j| j.parse().ok()).unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get()));
    std::thread::scope(|s| {
        for _ in 0..jobs.max(1) {
            s.spawn(|| loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                if k >= n {
                    break;
                }
                f(k);
            });
        }
    });
}

/// What each area is told by other tiles: runs (zstd), appended to a scratch file as they come.
struct Spill {
    file: std::fs::File,
    end: AtomicU64,
    of: Vec<Mutex<Vec<(u64, u32)>>>,
}
impl Spill {
    fn new(path: &str, n: usize) -> Spill {
        let file = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(true).open(path).unwrap_or_else(|e| panic!("{path}: {e}"));
        // (Gone with the process, however it ends.)
        std::fs::remove_file(path).unwrap();
        Spill { file, end: AtomicU64::new(0), of: (0..n).map(|_| Mutex::new(Vec::new())).collect() }
    }
    /// A tile's, all in one write.
    fn put(&self, runs: FxHashMap<u32, Vec<u8>>) {
        let mut all = Vec::new();
        let mut parts = Vec::new();
        for (a, b) in runs {
            let b = zstd::encode_all(&b[..], 1).unwrap();
            parts.push((a, all.len() as u64, u32::try_from(b.len()).expect("simplify: 4 GB of one tile's lines in one area")));
            all.extend(b);
        }
        let at = self.end.fetch_add(all.len() as u64, Ordering::Relaxed);
        self.file.write_all_at(&all, at).unwrap();
        for (a, o, n) in parts {
            self.of[a as usize].lock().unwrap().push((at + o, n));
        }
    }
    fn each(&self, a: usize, f: &mut dyn FnMut(Run, &[Cell])) {
        for &(at, n) in self.of[a].lock().unwrap().iter() {
            let mut b = vec![0; n as usize];
            self.file.read_exact_at(&mut b, at).unwrap();
            read_runs(&zstd::decode_all(&b[..]).unwrap(), f);
        }
    }
}

/// With SIMPLIFY, the sidecar's simplified.bin written, for simplified() after. tiles: its
/// index's (tip, zoom, column, row).
pub fn prepare(src: &str, ext: &str, guid: &str, tiles: &[(String, u32, i64, i64)]) {
    let Some(m) = metres() else { return };
    let gob = std::env::var("SIMPLIFY_GOB").ok().filter(|v| !v.is_empty()).expect("SIMPLIFY needs SIMPLIFY_GOB, the GOB the sidecar was built from: the nodes to keep are in it alone");
    let gob = crate::archive::Archive::open(&gob).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(gob.header.guid, guid, "SIMPLIFY_GOB isn't the GOB the sidecar was built from");
    let started = std::time::Instant::now();
    let areas = Areas::new(&tiles.iter().map(|t| (t.1, t.2, t.3)).collect::<Vec<_>>());
    let spill = Spill::new(&format!("{src}/simplified.tmp"), tiles.len());
    let n = tiles.len();
    let records = |k: usize, f: &mut dyn FnMut(u32, Run, &[Cell])| crate::themed::raw_records_cells(src, ext, &tiles[k].0).iter().filter(|r| !crate::themed::shape_only(r)).for_each(|r| runs(r, m, &areas, f));

    // 1. From each tile, what it has in others' areas; and the GOB's nodes.
    let nodes = AtomicU64::new(0);
    each(n, &|k| {
        let mut out: FxHashMap<u32, Vec<u8>> = FxHashMap::default();
        // (A run once, however many of the tile's lines have it: a road's routes.)
        let mut seen: FxHashSet<(u32, u128)> = FxHashSet::default();
        // (A record wholly in this tile's area has nothing for others': not made into runs.)
        let mine = |r: &Rec| r.b.is_some_and(|b| areas.holds(&b, k as u32));
        let records = |k: usize, f: &mut dyn FnMut(u32, Run, &[Cell])| crate::themed::raw_records_cells(src, ext, &tiles[k].0).iter().filter(|r| !crate::themed::shape_only(r) && !mine(r)).for_each(|r| runs(r, m, &areas, f));
        records(k, &mut |a, kind, c| if a != k as u32 && a != NONE {
            let b = out.entry(a).or_default();
            let from = b.len();
            write_run(b, kind, c);
            if !seen.insert((a, xxhash_rust::xxh3::xxh3_128(&b[from..]))) {
                b.truncate(from);
            }
        });
        spill.put(out);
    });
    let lines = (spill.end.load(Ordering::Relaxed), started.elapsed().as_secs_f64());
    let tips = gob.all_tips();
    each(tips.len(), &|k| {
        let mut out: FxHashMap<u32, Vec<u8>> = FxHashMap::default();
        let got = feature_nodes(&gob, tips[k], &mut |p| near(p, 0.05, &mut |c| { let a = areas.of(c); if a != NONE { write_run(out.entry(a).or_default(), Run::Pins, &[c]) } }));
        nodes.fetch_add(got, Ordering::Relaxed);
        spill.put(out);
    });
    let mb = |v: u64| v as f64 / 1e6;
    eprintln!("simplify: {m} m; lines out of their tiles {:.0} MB, {:.1} s; {} of the GOB's nodes to keep, {:.0} MB, {:.1} s", mb(lines.0), lines.1, nodes.load(Ordering::Relaxed), mb(spill.end.load(Ordering::Relaxed) - lines.0), started.elapsed().as_secs_f64() - lines.1);

    // 2. Each area's points that go.
    let (path, tmp) = (format!("{src}/simplified.bin"), format!("{src}/simplified.bin.part"));
    let mut file = std::fs::File::create(&tmp).unwrap_or_else(|e| panic!("{tmp}: {e}"));
    file.write_all(MAGIC).unwrap();
    file.write_all(&m.to_bits().to_le_bytes()).unwrap();
    // (Written in the areas' order, whichever core finishes first: the same file every run.
    // An area done early waits, in `ready`, for those before it.)
    struct Out { w: std::io::BufWriter<std::fs::File>, at: u64, dir: Vec<(u32, u64)>, next: usize, ready: std::collections::BTreeMap<usize, (Vec<u8>, Vec<(u32, u64)>)> }
    let out = Mutex::new(Out { w: std::io::BufWriter::new(file), at: 16, dir: Vec::new(), next: 0, ready: Default::default() });
    let (points, gone, most) = (AtomicUsize::new(0), AtomicUsize::new(0), AtomicUsize::new(0));
    each(n, &|k| {
        let mut a = Sorted::default();
        records(k, &mut |to, kind, c| if to == k as u32 { a.add(kind, c) });
        spill.each(k, &mut |kind, c| a.add(kind, c));
        let (seen, d) = a.dropped(m);
        points.fetch_add(seen, Ordering::Relaxed);
        most.fetch_max(seen, Ordering::Relaxed);
        gone.fetch_add(d.len(), Ordering::Relaxed);
        let (mut bytes, mut dir) = (Vec::new(), Vec::new());
        for t in d.chunk_by(|a, b| z12(*a) == z12(*b)) {
            dir.push((z12(t[0]) as u32, bytes.len() as u64));
            chunk(t, &mut bytes);
        }
        let mut o = out.lock().unwrap();
        o.ready.insert(k, (bytes, dir));
        loop {
            let next = o.next;
            let Some((bytes, dir)) = o.ready.remove(&next) else { break };
            o.w.write_all(&bytes).unwrap();
            let at = o.at;
            o.at += bytes.len() as u64;
            o.dir.extend(dir.into_iter().map(|(t, i)| (t, at + i)));
            o.next += 1;
        }
    });
    let Out { mut w, at: end, mut dir, ready, .. } = out.into_inner().unwrap();
    assert!(ready.is_empty());
    dir.sort_unstable();
    for (t, at) in &dir {
        w.write_all(&t.to_le_bytes()).unwrap();
        w.write_all(&at.to_le_bytes()).unwrap();
    }
    w.write_all(&(dir.len() as u64).to_le_bytes()).unwrap();
    w.write_all(&end.to_le_bytes()).unwrap();
    w.flush().unwrap();
    drop(w);
    std::fs::rename(&tmp, &path).unwrap();
    let (points, gone) = (points.into_inner(), gone.into_inner());
    eprintln!("simplify: {points} points in {n} areas (the most in one {}), {gone} of them go ({:.1}%), in {:.1} MB; {:.1} s in all", most.into_inner(), 100.0 * gone as f64 / points.max(1) as f64, mb(std::fs::metadata(&path).unwrap().len()), started.elapsed().as_secs_f64());
    open(src);
    if std::env::var("SIMPLIFY_CHECK").is_ok_and(|v| v == "1") {
        check(n, &areas, &spill, &records, points);
    }
}

/// Reads simplified.bin, as themed wrote it: for kinds.
pub fn open(src: &str) {
    if let Some(m) = metres() {
        let _ = DROPPED.set(Dropped::open(&format!("{src}/simplified.bin"), m));
    }
}

/// SIMPLIFY_CHECK=1 (a region's: every point in memory): all lines and nodes seen as one
/// area, that no point that goes is one that should stay.
fn check(n: usize, areas: &Areas, spill: &Spill, records: &(dyn Fn(usize, &mut dyn FnMut(u32, Run, &[Cell])) + Sync), points: usize) {
    let d = DROPPED.get().unwrap();
    let shards: Vec<Mutex<Area>> = (0..256).map(|_| Mutex::new(Area::default())).collect();
    let bad: Mutex<FxHashSet<u64>> = Mutex::new(FxHashSet::default());
    each(n, &|k| {
        // (Every tile's every run, whichever area it's in, kept by its cells' shards.)
        let mut one = Area::default();
        let mut merge = |kind, c: &[Cell]| {
            one.at.clear();
            one.see(kind, c);
            for (k, v) in one.at.drain() {
                shards[(k >> 28 & 255) as usize].lock().unwrap().at.entry(k).and_modify(|x| if *x != v { *x = 0 }).or_insert(v);
            }
        };
        records(k, &mut |_, kind, c| merge(kind, c));
        spill.each(k, &mut |kind, c| merge(kind, c));
    });
    let (mut all, mut stay) = (0, 0);
    for s in shards {
        let s = s.into_inner().unwrap();
        all += s.at.len();
        for (k, _) in s.at.iter().filter(|(_, v)| **v == 0) {
            stay += 1;
            if find(d.block(*k), *k as u16).is_some() {
                bad.lock().unwrap().insert(*k);
            }
        }
    }
    let _ = areas;
    let bad = bad.into_inner().unwrap().len();
    eprintln!("simplify: checked: {all} points ({points} by area), {stay} that stay, {bad} of those gone");
    assert_eq!(bad, 0, "simplify: points gone that should stay");
}

/// Each node of a GOB's tile that's a feature (tagged, a relation's member, or at another's
/// place, as GeoDesk marks: geodesk:duplicate), where it is; how many.
pub fn feature_nodes(gob: &crate::archive::Archive, tip: u32, f: &mut dyn FnMut(&Pt)) -> u64 {
    let Some(info) = gob.info.get(&tip) else { return 0 };
    if gob.tiles.get(&tip).is_none_or(|t| t.size == 0) {
        return 0;
    }
    let bytes = gob.tile_bytes(tip).unwrap_or_else(|e| panic!("{e}"));
    let t = crate::tile::decode_tile(bytes, &info.bounds).unwrap_or_else(|e| panic!("tile {tip}: {e}"));
    let mut n = 0;
    for i in 0..t.node_count as usize {
        if let Some(p) = t.node_point(i) {
            f(&p);
            n += 1;
        }
    }
    n
}
/// A record as the packs have it: simplified, once prepared or opened.
pub fn simplified(mut r: Rec) -> Rec {
    if let (Some(d), Some(m)) = (DROPPED.get(), metres()) {
        d.apply(&mut r, m);
    }
    r
}
/// What was done, for the log.
pub fn report() {
    if DROPPED.get().is_some() {
        let (b, a) = (BEFORE.load(Ordering::Relaxed), AFTER.load(Ordering::Relaxed));
        eprintln!("simplify: {b} points of lines, {a} kept ({:.1}% gone)", 100.0 * (b - a) as f64 / b.max(1) as f64);
        // (Kept whole, its neighbours would have lost points it has.)
        let s = STRAY.load(Ordering::Relaxed);
        assert_eq!(s, 0, "simplify: {s} lines with a point gone that they say stays: an area wasn't told of them");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::from_cell;

    /// (Off the zoom-12 tiles' edges, whose points stay.)
    const AT: i64 = 5000;
    fn pts(c: &[Cell]) -> Vec<Pt> {
        c.iter().map(|&(x, y)| from_cell(x + AT, y + AT)).collect()
    }
    fn way(id: i64, g: Geom, tags: &[(&str, &str)]) -> Rec {
        Rec { t: 1, id, tags: tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(g), o: None, m: None, sq: None, pa: None, j: None, gc: None, oc: None }
    }
    fn done(recs: &[Rec], pins: &[Cell]) -> Vec<Vec<Cell>> {
        let d = dropped(recs, pins, &[(0, 0, 0)]);
        recs.iter().map(|r| { let mut r = r.clone(); d.apply(&mut r, 0.6); first_line(r.g.as_ref().unwrap()).unwrap().iter().map(|p| { let c = cell(p); (c.0 - AT, c.1 - AT) }).collect() }).collect()
    }
    /// What prepare writes, each area told every tile's runs in it.
    fn dropped(recs: &[Rec], pins: &[Cell], tiles: &[(u32, i64, i64)]) -> Dropped {
        let areas = Areas::new(tiles);
        let mut all: Vec<Sorted> = tiles.iter().map(|_| Sorted::default()).collect();
        recs.iter().for_each(|r| runs(r, 0.6, &areas, &mut |a, k, c| all[a as usize].add(k, c)));
        pins.iter().map(|c| (c.0 + AT, c.1 + AT)).for_each(|c| all[areas.of(c) as usize].add(Run::Pins, &[c]));
        let mut b = MAGIC.to_vec();
        b.extend(0.6f64.to_bits().to_le_bytes());
        let mut dir = Vec::new();
        for t in all.into_iter().map(|a| a.dropped(0.6).1).collect::<Vec<_>>().iter().flat_map(|d| d.chunk_by(|a, b| z12(*a) == z12(*b))) {
            dir.push((z12(t[0]) as u32, b.len() as u64));
            chunk(t, &mut b);
        }
        let end = b.len() as u64;
        dir.iter().for_each(|(t, at)| { b.extend(t.to_le_bytes()); b.extend(at.to_le_bytes()) });
        b.extend((dir.len() as u64).to_le_bytes());
        b.extend(end.to_le_bytes());
        let path = std::env::temp_dir().join(format!("gsimpl-{}-{:?}", std::process::id(), std::thread::current().id()));
        std::fs::write(&path, &b).unwrap();
        let d = Dropped::open(path.to_str().unwrap(), 0.6);
        std::fs::remove_file(&path).unwrap();
        d
    }
    // (Cells are 0.6 m at the equator. An edge along y = 1000 with a point at x = 300 that
    // the test moves onto the line to the real bend at x = 600.)
    const EDGE: [Cell; 5] = [(0, 1000), (300, 1000), (600, 1040), (800, 1000), (1000, 1000)];

    fn two() -> (Rec, Rec) {
        let mut a = EDGE.to_vec();
        a.extend([(1000, 5000), (0, 5000), (0, 1000)]);
        // (The other the other way round, and begun mid-edge.)
        let b = vec![(600, 1040), (300, 1000), (0, 1000), (0, -4000), (1000, -4000), (1000, 1000), (800, 1000), (600, 1040)];
        (way(1, Geom::Polygon(vec![pts(&a)]), &[("landuse", "farmland")]), way(2, Geom::Polygon(vec![pts(&b)]), &[("landuse", "forest")]))
    }

    #[test]
    fn neighbours_keep_the_same_points() {
        let mut edge = two();
        // A point on the line between two others: gone from both.
        let near = |r: &mut Rec| if let Some(Geom::Polygon(rs)) = &mut r.g { let at = rs[0].iter().position(|p| cell(p) == (300 + AT, 1000 + AT)).unwrap(); rs[0][at] = from_cell(300 + AT, 1020 + AT); };
        near(&mut edge.0);
        near(&mut edge.1);
        let got = done(&[edge.0.clone(), edge.1.clone()], &[]);
        for g in &got {
            assert!(!g.contains(&(300, 1020)) && g.contains(&(600, 1040)) && g.contains(&(0, 1000)) && g.contains(&(1000, 1000)));
            assert_eq!(g[0], g[g.len() - 1]);
        }
        // A tagged node there, or a road that ends at it: it stays, in both.
        for g in done(&[edge.0.clone(), edge.1.clone()], &[(300, 1020)]) {
            assert!(g.contains(&(300, 1020)));
        }
        let road = way(3, Geom::LineString(pts(&[(300, 1020), (300, 3000)])), &[("highway", "track")]);
        for g in &done(&[edge.0, edge.1, road], &[])[..2] {
            assert!(g.contains(&(300, 1020)));
        }
    }

    #[test]
    fn a_buildings_points_stay_and_what_shares_them() {
        let line = [(0, 0), (500, 0), (1000, 0), (1000, 900), (0, 900), (0, 0)];
        let b = way(1, Geom::Polygon(vec![pts(&line)]), &[("building", "yes")]);
        let l = way(2, Geom::Polygon(vec![pts(&line)]), &[("landuse", "retail")]);
        assert!(!done(&[l.clone()], &[])[0].contains(&(500, 0)));
        for g in done(&[b, l], &[]) {
            assert_eq!(g, line);
        }
    }

    #[test]
    fn junctions_are_renumbered() {
        let mut r = way(1, Geom::LineString(pts(&[(0, 0), (100, 0), (200, 0), (300, 0), (400, 0)])), &[("highway", "service")]);
        r.j = Some(vec![(0, 7), (2, 8), (4, 9)]);
        dropped(&[r.clone()], &[], &[(0, 0, 0)]).apply(&mut r, 0.6);
        assert_eq!(r.j, Some(vec![(0, 7), (1, 8), (2, 9)]));
        assert_eq!(first_line(r.g.as_ref().unwrap()).unwrap().iter().map(|p| { let c = cell(p); (c.0 - AT, c.1 - AT) }).collect::<Vec<_>>(), [(0, 0), (200, 0), (400, 0)]);
    }

    #[test]
    fn cut_at_an_areas_edge_the_same_for_every_line() {
        // A straight road, and a wood along it the other way round, over the edge between two
        // zoom-12 tiles (x = 16384 - AT): their points either side of it stay, the rest go.
        let e = (1 << Z12) - AT;
        let line: Vec<Cell> = (-5..5).map(|i| (e + 50 + 100 * i, 0)).collect();
        let mut wood: Vec<Cell> = line.iter().rev().copied().collect();
        wood.extend([(e - 450, 4000), (e + 450, 4000), wood[0]]);
        let road = way(1, Geom::LineString(pts(&line)), &[("highway", "track")]);
        let wood = way(2, Geom::Polygon(vec![pts(&wood)]), &[("natural", "wood")]);
        // (The zoom-12 tile east of (0, 0), and all else.)
        let tiles = [(0, 0, 0), (12, 2049, 2047)];
        let areas = Areas::new(&tiles);
        assert_eq!((areas.of((e + AT + 50, AT)), areas.of((e + AT - 50, AT))), (1, 0));
        let d = dropped(&[road.clone(), wood.clone()], &[], &tiles);
        let want: Vec<Cell> = vec![(e - 450, 0), (e - 50, 0), (e + 50, 0), (e + 450, 0)];
        for r in [road, wood] {
            let mut r = r;
            d.apply(&mut r, 0.6);
            let mut got: Vec<Cell> = first_line(r.g.as_ref().unwrap()).unwrap().iter().map(cell).map(|c| (c.0 - AT, c.1 - AT)).filter(|c| c.1 == 0).collect();
            got.sort();
            got.dedup();
            assert_eq!(got, want);
        }
    }

    #[test]
    fn small_and_thin_rings_stay_whole() {
        let ring = |w: i64, h: i64| vec![(0, 0), (w / 2, 0), (w, 0), (w, h), (0, h), (0, 0)];
        let n = |c: Vec<Cell>| done(&[way(1, Geom::Polygon(vec![pts(&c)]), &[("landuse", "grass")])], &[])[0].len();
        assert_eq!((n(ring(40, 40)), n(ring(4000, 8)), n(ring(100, 100))), (6, 6, 5));
    }

    #[test]
    fn runs_as_bytes() {
        let mut b = Vec::new();
        write_run(&mut b, Run::Open, &[(-HALF, HALF - 1), (5, -7), (5, -7)]);
        write_run(&mut b, Run::Pins, &[(1, 2)]);
        let mut got = Vec::new();
        read_runs(&b, &mut |k, c| got.push((k as u8, c.to_vec())));
        assert_eq!(got, vec![(1, vec![(-HALF, HALF - 1), (5, -7), (5, -7)]), (0, vec![(1, 2)])]);
    }
}
