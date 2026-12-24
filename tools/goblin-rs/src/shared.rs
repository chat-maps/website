// SPDX-License-Identifier: AGPL-3.0-only
// Lines simplified, SIMPLIFY metres (0.6; unset or 0: as mapped), so that what's shared stays
// shared (#933): a point goes only if every line it's on runs through it the same way (the
// same points either side), and then from all of them. A line is cut at the points that
// stay whatever they add (pinned), and each stretch between them simplified by itself, the
// same way round whichever line it's read from: neighbours along it get the same points.
//
// Pinned:
//   - where lines meet, part or end: a point with other points either side in another line
//     (or elsewhere in the same one), and an open line's ends
//   - a junction the record names (its j)
//   - every point of a building, and of a squared ring
//   - a point record's place, or with SIMPLIFY_GOB (the build's GOB) that of every node there
//     that's a feature: tagged, or a relation's member (a gate, a stop, a crossing, a pylon,
//     a turn restriction's via)
// Points are told apart by their cells, so nodes at one place are one, and a region's GOB, with
// no way node IDs, does.
//
// What each line says of each of its points is gathered from every tile first (Table), so
// a feature in many tiles is simplified the same in each. Small areas less: a stretch is
// within SHARE of the square root of the smallest area it bounds.

use crate::codec::{Rec, Ring};
use crate::geometry::{cell, Geom, Pt, CELL};
use rustc_hash::FxHashMap;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

const SHARE: f64 = 0.02;
const SHARDS: usize = 1024;

/// SIMPLIFY, in metres (None: as mapped).
pub fn metres() -> Option<f64> {
    static M: OnceLock<Option<f64>> = OnceLock::new();
    *M.get_or_init(|| match std::env::var("SIMPLIFY") {
        Ok(v) if !v.is_empty() => Some(v.parse::<f64>().unwrap_or_else(|_| panic!("SIMPLIFY={v}: want metres"))).filter(|m| *m > 0.0),
        _ => None,
    })
}

type Cell = (i64, i64);
/// A cell as one number: it fits (each within 2^26).
fn key(c: Cell) -> u64 {
    (((c.0 + (1 << 26)) as u64) << 32) | (c.1 + (1 << 26)) as u64
}

/// A point's: its neighbours' hash (48 bits), and the most a stretch with it may move, in
/// mm (16 bits; 0: pinned).
pub struct Table {
    shards: Vec<Mutex<FxHashMap<u64, u64>>>,
}
impl Table {
    pub fn new() -> Table {
        Table { shards: (0..SHARDS).map(|_| Mutex::new(FxHashMap::default())).collect() }
    }
    fn shard(&self, k: u64) -> &Mutex<FxHashMap<u64, u64>> {
        &self.shards[(k.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 54) as usize]
    }
    fn pin(&self, c: Cell) {
        self.shard(key(c)).lock().unwrap().insert(key(c), 0);
    }
    /// Pins a point's cell, and those it's within `by` cells of being in: a node halfway
    /// between two may be in either once rounded, a square ring's corner decoded isn't quite
    /// where it was.
    fn pin_near(&self, p: &Pt, by: f64) {
        use crate::mercator::{x_from_lon, y_from_lat};
        self.pin(cell(p));
        let (x, y) = (x_from_lon(p[0]) / CELL, y_from_lat(p[1]) / CELL);
        for (dx, dy) in [(-by, -by), (-by, by), (by, -by), (by, by)] {
            self.pin(((x + dx + 0.5).floor() as i64, (y + dy + 0.5).floor() as i64));
        }
    }
    fn say(&self, c: Cell, a: Cell, b: Cell, mm: u64) {
        let mut h = rustc_hash::FxHasher::default();
        (key(a).min(key(b)), key(a).max(key(b))).hash(&mut h);
        let v = (h.finish() >> 16) << 16;
        self.shard(key(c)).lock().unwrap().entry(key(c)).and_modify(|x| *x = if *x >> 16 == v >> 16 { v | (*x & 0xffff).min(mm) } else { 0 }).or_insert(v | mm);
    }
    /// The most a point's stretch may move, mm; 0: pinned.
    fn of(&self, c: Cell) -> u64 {
        self.shard(key(c)).lock().unwrap().get(&key(c)).map_or(0, |v| v & 0xffff)
    }
    fn len(&self) -> usize {
        self.shards.iter().map(|s| s.lock().unwrap().len()).sum()
    }
    /// What a record's lines say of their points.
    pub fn add(&self, r: &Rec, m: f64) {
        if let Some(p) = r.p.filter(|_| r.g.is_none() && r.t == 0) {
            self.pin(cell(&p));
        }
        let stiff = is_stiff(r);
        for (is_g, g) in [(true, &r.g), (false, &r.o)] {
            let Some(g) = g else { continue };
            let mm = (tolerance(g, m) * 1000.0) as u64;
            each_line(g, &mut |li, pts, what| {
                if is_g && is_square(r, li) {
                    return pts.iter().for_each(|p| self.pin_near(p, 0.3));
                }
                if stiff || what == What::Points {
                    return pts.iter().for_each(|p| self.pin(cell(p)));
                }
                let (c, closed) = cells(pts);
                let n = c.len();
                for i in 0..n {
                    if !closed && (i == 0 || i == n - 1) || mm == 0 {
                        self.pin(c[i]);
                    } else {
                        self.say(c[i], c[(i + n - 1) % n], c[(i + 1) % n], mm);
                    }
                }
            });
        }
        if let (Some(j), Some(l)) = (&r.j, r.g.as_ref().and_then(first_line)) {
            for (k, _) in j {
                if let Some(p) = l.get(*k as usize) {
                    self.pin(cell(p));
                }
            }
        }
    }
    /// A record simplified: its shapes, and its junctions' indexes.
    pub fn apply(&self, r: &mut Rec) {
        if is_stiff(r) {
            return;
        }
        let sq = r.sq.take();
        let square = |li: usize| matches!(sq.as_ref().and_then(|s| s.get(li)), Some(Ring::Square(_)));
        let mut j = r.j.take();
        for (is_g, g) in [(true, &mut r.g), (false, &mut r.o)] {
            let Some(g) = g else { continue };
            each_line_mut(g, &mut |li, pts, what| {
                if what == What::Points || is_g && square(li) {
                    return;
                }
                let Some(keep) = self.keep(pts, what == What::Ring) else { return };
                if is_g && li == 0 {
                    for (k, _) in j.iter_mut().flatten() {
                        // (Each kept: pinned.)
                        debug_assert!(keep[*k as usize]);
                        *k = keep[..*k as usize].iter().filter(|x| **x).count() as u32;
                    }
                }
                let mut out: Vec<Pt> = pts.iter().zip(&keep).filter(|(_, k)| **k).map(|(p, _)| *p).collect();
                if keep.len() < pts.len() {
                    out.push(out[0]);
                }
                *pts = out;
            });
        }
        r.sq = sq;
        r.j = j;
    }
    /// Which of a line's points stay (a closed one's but its last, its first again); None: all.
    fn keep(&self, pts: &[Pt], ring: bool) -> Option<Vec<bool>> {
        let (c, closed) = cells(pts);
        let n = c.len();
        BEFORE.fetch_add(n, Ordering::Relaxed);
        AFTER.fetch_add(n, Ordering::Relaxed);
        if n < 3 || closed && n < 4 {
            return None;
        }
        let tol: Vec<u64> = c.iter().map(|&c| self.of(c)).collect();
        let mut keep: Vec<bool> = tol.iter().map(|&t| t == 0).collect();
        // (From a pinned point, or with none the one with the least cell: the same whichever
        // line has it.)
        let start = if closed { keep.iter().position(|&k| k).unwrap_or_else(|| (0..n).min_by_key(|&i| key(c[i])).unwrap()) } else { 0 };
        let m = if closed { n + 1 } else { n };
        let at = |i: usize| (start + i) % n;
        let mut from = 0;
        for i in 1..m {
            if keep[at(i)] || i == m - 1 {
                stretch(&(from..=i).map(at).collect::<Vec<_>>(), &c, &tol, &mut keep);
                from = i;
            }
        }
        let left = keep.iter().filter(|k| **k).count();
        if left == n {
            return None;
        }
        // (A ring gone flat: as it was. SHARE leaves none but the thinnest.)
        if closed && (left < 3 || ring && {
            let q: Vec<Cell> = (0..n).filter(|&i| keep[i]).map(|i| c[i]).collect();
            (0..q.len()).map(|i| { let (a, b) = (q[i], q[(i + 1) % q.len()]); (a.0 - q[0].0) * (b.1 - q[0].1) - (b.0 - q[0].0) * (a.1 - q[0].1) }).sum::<i64>() == 0
        }) {
            FLAT.fetch_add(1, Ordering::Relaxed);
            return None;
        }
        AFTER.fetch_sub(n - left, Ordering::Relaxed);
        Some(keep)
    }
}

static BEFORE: AtomicUsize = AtomicUsize::new(0);
static AFTER: AtomicUsize = AtomicUsize::new(0);
static FLAT: AtomicUsize = AtomicUsize::new(0);

/// A stretch between two pinned points (`at`: where its points are in c), Douglas-Peucker:
/// those it keeps, in `keep`. The same whichever way round it's read.
fn stretch(at: &[usize], c: &[Cell], tol: &[u64], keep: &mut [bool]) {
    let n = at.len();
    keep[at[0]] = true;
    keep[at[n - 1]] = true;
    if n < 3 {
        return;
    }
    let k = |i: usize| key(c[at[i]]);
    let back = if k(0) != k(n - 1) { k(0) > k(n - 1) } else { k(1) > k(n - 2) };
    let at: Vec<usize> = if back { at.iter().rev().copied().collect() } else { at.to_vec() };
    let p = |i: usize| (c[at[i]].0 as f64, c[at[i]].1 as f64);
    let lat = (crate::geometry::from_cell(0, c[at[0]].1)[1]).to_radians();
    let most = at[1..n - 1].iter().map(|&i| tol[i]).min().unwrap() as f64 / 1000.0 / (CELL_M * lat.cos());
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

/// A cell's side at the equator, metres.
const CELL_M: f64 = 40_075_016.68 / (1u64 << 26) as f64;

/// A line's cells, and whether it's closed (then without its last, its first again).
fn cells(pts: &[Pt]) -> (Vec<Cell>, bool) {
    let mut c: Vec<Cell> = pts.iter().map(cell).collect();
    let closed = c.len() > 2 && c[0] == c[c.len() - 1];
    if closed {
        c.pop();
    }
    (c, closed)
}

/// A building's points all stay.
fn is_stiff(r: &Rec) -> bool {
    ["building", "building:part"].iter().any(|k| r.tag(k).is_some_and(|v| !v.is_empty()))
}
fn is_square(r: &Rec, li: usize) -> bool {
    matches!(r.sq.as_ref().and_then(|s| s.get(li)), Some(Ring::Square(_)))
}
fn tolerance(g: &Geom, m: f64) -> f64 {
    let mut t = m.min(60.0);
    each_line(g, &mut |_, pts, what| {
        if what == What::Ring {
            t = t.min(SHARE * crate::geometry::polygons_area(std::iter::once(&vec![pts.clone()])).sqrt());
        }
    });
    t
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

static TABLE: OnceLock<Table> = OnceLock::new();

/// With SIMPLIFY, the table of the sidecar's lines, for simplified() after.
pub fn prepare(src: &str, ext: &str, tips: &[String]) {
    let Some(m) = metres() else { return };
    let started = std::time::Instant::now();
    let t = Table::new();
    let each = |n: usize, f: &(dyn Fn(usize) + Sync)| {
        let next = AtomicUsize::new(0);
        std::thread::scope(|s| {
            for _ in 0..std::thread::available_parallelism().map_or(1, |n| n.get()) {
                s.spawn(|| loop {
                    let k = next.fetch_add(1, Ordering::Relaxed);
                    if k >= n {
                        break;
                    }
                    f(k);
                });
            }
        });
    };
    each(tips.len(), &|k| crate::themed::raw_records(src, ext, &tips[k]).iter().filter(|r| !crate::themed::shape_only(r)).for_each(|r| t.add(r, m)));
    let nodes = AtomicU64::new(0);
    if let Some(gob) = std::env::var("SIMPLIFY_GOB").ok().filter(|v| !v.is_empty()) {
        let gob = crate::archive::Archive::open(&gob).unwrap_or_else(|e| panic!("{e}"));
        let tips = gob.all_tips();
        each(tips.len(), &|k| {
            nodes.fetch_add(feature_nodes(&gob, tips[k], &mut |p| t.pin_near(p, 0.05)), Ordering::Relaxed);
        });
    }
    eprintln!("simplify: {m} m, {} points, {} of the GOB's nodes pinned; {:.1} s", t.len(), nodes.load(Ordering::Relaxed), started.elapsed().as_secs_f64());
    let _ = TABLE.set(t);
}
/// Each node of a GOB's tile that's a feature (tagged, or a relation's member: GeoDesk keeps
/// no other), where it is; how many.
pub fn feature_nodes(gob: &crate::archive::Archive, tip: u32, f: &mut dyn FnMut(&Pt)) -> u64 {
    let (Some(info), Ok(bytes)) = (gob.info.get(&tip), gob.tile_bytes(tip)) else { return 0 };
    let Ok(t) = crate::tile::decode_tile(bytes, &info.bounds) else { return 0 };
    let mut n = 0;
    for i in 0..t.node_count as usize {
        if let Some(p) = t.node_point(i) {
            f(&p);
            n += 1;
        }
    }
    n
}
/// A record as the packs have it: simplified, once prepared.
pub fn simplified(mut r: Rec) -> Rec {
    if let Some(t) = TABLE.get() {
        t.apply(&mut r);
    }
    r
}
/// What was done, for the log.
pub fn report() {
    if metres().is_some() {
        let (b, a) = (BEFORE.load(Ordering::Relaxed), AFTER.load(Ordering::Relaxed));
        eprintln!("simplify: {b} points of lines, {a} kept ({:.1}% gone); {} rings too thin, as they were", 100.0 * (b - a) as f64 / b.max(1) as f64, FLAT.load(Ordering::Relaxed));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::from_cell;

    fn pts(c: &[Cell]) -> Vec<Pt> {
        c.iter().map(|&(x, y)| from_cell(x, y)).collect()
    }
    fn way(id: i64, g: Geom, tags: &[(&str, &str)]) -> Rec {
        Rec { t: 1, id, tags: tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(g), o: None, m: None, sq: None, pa: None, j: None }
    }
    fn done(recs: &[Rec], pins: &[Cell]) -> Vec<Vec<Cell>> {
        let t = Table::new();
        recs.iter().for_each(|r| t.add(r, 0.6));
        pins.iter().for_each(|&c| t.pin(c));
        recs.iter().map(|r| { let mut r = r.clone(); t.apply(&mut r); first_line(r.g.as_ref().unwrap()).unwrap().iter().map(cell).collect() }).collect()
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
        let near = |r: &mut Rec| if let Some(Geom::Polygon(rs)) = &mut r.g { let at = rs[0].iter().position(|p| cell(p) == (300, 1000)).unwrap(); rs[0][at] = from_cell(300, 1020); };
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
        let t = Table::new();
        t.add(&r, 0.6);
        t.apply(&mut r);
        assert_eq!(r.j, Some(vec![(0, 7), (1, 8), (2, 9)]));
        assert_eq!(first_line(r.g.as_ref().unwrap()).unwrap().iter().map(cell).collect::<Vec<_>>(), [(0, 0), (200, 0), (400, 0)]);
    }
}
