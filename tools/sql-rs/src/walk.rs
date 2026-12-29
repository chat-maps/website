// SPDX-License-Identifier: AGPL-3.0-only
//! walk_distance(a, b): metres from a point to another along streets and paths, on foot (#1402).
//! The streets are read a square at a time, as they're asked for, and kept as one network. A way
//! of so many metres can't leave the ellipse it makes round its two ends: what isn't read of that
//! is read, and the way found again, so it's the shortest there is, not only of what was read.
use crate::geometry::Pt;
use crate::shapes::{metres, R, RAD};
use crate::table::{point_at, Engine};
use crate::tiledec::Geom;
use crate::tiles::{Area, Row, Tag, Want, ANYWHERE};
use crate::vtab::{caught, result_error, Ctx, Value};
use crate::Res;
use rusqlite::ffi;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::ffi::c_int;
use std::sync::Arc;

/// Metres: two points further apart aren't looked at, as all the streets between them would be read.
const MOST: f64 = 5000.0;
/// Metres to look for a street in, from a point.
const NEAR: f64 = 300.0;
/// Metres round both points to look for a way in, where there's none nearer.
const ROUND: f64 = 2000.0;
/// What the streets are read by, in degrees.
const CELL: f64 = 0.005;
/// Points of streets kept, and distances.
const POINTS_KEPT: usize = 3_000_000;
const FAR_KEPT: usize = 20_000_000;

/// Not walked along, whatever foot says.
const NOT: [&str; 7] = ["motorway", "motorway_link", "trunk", "trunk_link", "construction", "proposed", "raceway"];
fn walkable(r: &Row) -> bool {
    let of = |k: &str| r.tile.get(r.rec(), k).map(|v| v.into_owned()).unwrap_or_default();
    let (foot, access) = (of("foot"), of("access"));
    !NOT.contains(&of("highway").as_str())
        && !matches!(foot.as_str(), "no" | "private")
        && (!matches!(access.as_str(), "no" | "private") || matches!(foot.as_str(), "yes" | "designated" | "permissive"))
}

/// Where a point joins the streets: which street (a junction to the next), how far along it, and where that is.
#[derive(Clone, Copy, Debug)]
struct On {
    street: u32,
    along: f64,
    at: Pt,
}
/// A piece of a street, bend to bend: its points and its length; and once joined, its street, how
/// far along that its first point is, and whether it goes on from there (1) or back (-1).
struct Seg {
    a: u32,
    b: u32,
    m: f64,
    street: u32,
    from: f64,
    way: f64,
}
/// A street from a junction (or an end) to the next, its length, and the joined-up network it's of.
struct Street {
    a: u32,
    b: u32,
    m: f64,
    net: u32,
}
type Key = [u64; 2];
fn key(p: Pt) -> Key {
    p.map(f64::to_bits)
}
/// A point asked for.
#[derive(Default)]
struct Asked {
    /// The nearest piece of street of each network near it, and how far along that. (All there'll
    /// be: what's read of a place is all its streets.)
    near: Option<Vec<(u32, f64, f64, Pt)>>,
    on: Option<Option<On>>,
    far: Option<Arc<Vec<f64>>>,
}
#[derive(Default)]
pub struct Walks {
    cells: FxHashSet<(i64, i64)>,
    ways: FxHashSet<(u8, i64)>,
    /// The streets' points, by where they are (1e-7 degrees): one at the same place is the same.
    ids: FxHashMap<(i64, i64), u32>,
    points: Vec<Pt>,
    segs: Vec<Seg>,
    streets: Vec<Street>,
    /// Each junction's streets: where they start in `to`, and [the other end, metres].
    starts: Vec<u32>,
    to: Vec<(u32, f64)>,
    /// How many pieces of street each network has.
    size: Vec<u32>,
    /// Pieces of street by square.
    grid: FxHashMap<(i64, i64), Vec<u32>>,
    asked: FxHashMap<Key, Asked>,
    /// How many distances are kept.
    kept: usize,
}
fn cell(p: Pt) -> (i64, i64) {
    ((p[0] / CELL).floor() as i64, (p[1] / CELL).floor() as i64)
}
fn cells(b: &[f64; 4]) -> impl Iterator<Item = (i64, i64)> {
    let ((x0, y0), (x1, y1)) = (cell([b[0], b[1]]), cell([b[2], b[3]]));
    (x0..=x1).flat_map(move |x| (y0..=y1).map(move |y| (x, y)))
}
/// Degrees of so many metres, by a latitude.
fn degrees(m: f64, lat: f64) -> [f64; 2] {
    let y = m / (R * RAD);
    [y / (lat * RAD).cos().max(0.01), y]
}
fn grown(a: Pt, b: Pt, m: f64) -> [f64; 4] {
    let d = degrees(m, if a[1].abs() > b[1].abs() { a[1] } else { b[1] });
    [a[0].min(b[0]) - d[0], a[1].min(b[1]) - d[1], a[0].max(b[0]) + d[0], a[1].max(b[1]) + d[1]]
}
/// The box of everywhere that's on some way of so many metres from a to b.
fn ellipse(a: Pt, b: Pt, m: f64) -> [f64; 4] {
    let d = degrees(1.0, a[1]);
    let (x, y) = ((b[0] - a[0]) / d[0], (b[1] - a[1]) / d[1]);
    let c2 = x * x + y * y;
    // (A metre over: rounding.)
    let long = (m + 1.0) / 2.0;
    let short2 = (long * long - c2 / 4.0).max(0.0);
    let half = |v: f64| if c2 == 0.0 { long } else { (long * long * v * v / c2 + short2 * (1.0 - v * v / c2)).sqrt() };
    let (w, h) = (half(x) * d[0], half(y) * d[1]);
    let mid = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
    [mid[0] - w, mid[1] - h, mid[0] + w, mid[1] + h]
}

impl Walks {
    fn has(&self, b: &[f64; 4]) -> bool {
        cells(b).all(|c| self.cells.contains(&c))
    }
    fn point(&mut self, p: Pt) -> u32 {
        let at = p.map(|v| (v * 1e7).round() as i64);
        *self.ids.entry((at[0], at[1])).or_insert_with(|| {
            self.points.push(p);
            self.points.len() as u32 - 1
        })
    }
    fn line(&mut self, l: &[Pt]) {
        let ids: Vec<u32> = l.iter().map(|&p| self.point(p)).collect();
        for (i, w) in ids.windows(2).enumerate() {
            if w[0] != w[1] {
                let b = [l[i][0].min(l[i + 1][0]), l[i][1].min(l[i + 1][1]), l[i][0].max(l[i + 1][0]), l[i][1].max(l[i + 1][1])];
                for c in cells(&b) {
                    self.grid.entry(c).or_default().push(self.segs.len() as u32);
                }
                self.segs.push(Seg { a: w[0], b: w[1], m: metres(&l[i], &l[i + 1]), street: u32::MAX, from: 0.0, way: 1.0 });
            }
        }
    }
    /// The network of the streets there are now.
    fn join(&mut self) {
        // (What each point, then each junction, has: where it starts in a list of them.)
        fn listed(n: usize, of: impl Iterator<Item = [u32; 2]>) -> Vec<u32> {
            let mut starts = vec![0u32; n + 1];
            of.flatten().for_each(|p| starts[p as usize + 1] += 1);
            (0..n).for_each(|i| starts[i + 1] += starts[i]);
            starts
        }
        fn fill<T: Copy + Default>(starts: &[u32], each: impl Iterator<Item = (u32, T)>) -> Vec<T> {
            let mut next = starts.to_vec();
            let mut to = vec![T::default(); *starts.last().unwrap() as usize];
            each.for_each(|(p, t)| { to[next[p as usize] as usize] = t; next[p as usize] += 1; });
            to
        }
        let n = self.points.len();
        let starts = listed(n, self.segs.iter().map(|s| [s.a, s.b]));
        let at = fill(&starts, self.segs.iter().enumerate().flat_map(|(i, s)| [(s.a, i as u32), (s.b, i as u32)]));
        let of = |p: u32| &at[starts[p as usize] as usize..starts[p as usize + 1] as usize];
        self.segs.iter_mut().for_each(|s| s.street = u32::MAX);
        self.streets.clear();
        let mut junctions = vec![u32::MAX; n];
        let mut many = 0u32;
        // From each junction along each piece not gone along yet, to the next; then the rings that have none.
        for ring in [false, true] {
            for p in 0..n as u32 {
                if of(p).len() == 2 && !ring {
                    continue;
                }
                for &first in of(p) {
                    if self.segs[first as usize].street != u32::MAX {
                        continue;
                    }
                    let (mut q, mut seg, mut m) = (p, first, 0.0);
                    loop {
                        let s = &mut self.segs[seg as usize];
                        s.street = self.streets.len() as u32;
                        (s.from, s.way) = if s.a == q { (m, 1.0) } else { (m + s.m, -1.0) };
                        m += s.m;
                        q = if s.a == q { s.b } else { s.a };
                        if q == p || of(q).len() != 2 {
                            break;
                        }
                        seg = if of(q)[0] == seg { of(q)[1] } else { of(q)[0] };
                    }
                    for j in [p, q] {
                        if junctions[j as usize] == u32::MAX {
                            junctions[j as usize] = many;
                            many += 1;
                        }
                    }
                    self.streets.push(Street { a: junctions[p as usize], b: junctions[q as usize], m, net: 0 });
                }
            }
        }
        self.starts = listed(many as usize, self.streets.iter().map(|s| [s.a, s.b]));
        self.to = fill(&self.starts, self.streets.iter().flat_map(|s| [(s.a, (s.b, s.m)), (s.b, (s.a, s.m))]));
        let mut net = vec![u32::MAX; many as usize];
        let (mut nets, mut left) = (0, Vec::new());
        for i in 0..many as usize {
            if net[i] == u32::MAX {
                net[i] = nets;
                left.push(i);
                while let Some(p) = left.pop() {
                    for &(q, _) in &self.to[self.starts[p] as usize..self.starts[p + 1] as usize] {
                        if net[q as usize] == u32::MAX {
                            net[q as usize] = nets;
                            left.push(q as usize);
                        }
                    }
                }
                nets += 1;
            }
        }
        self.streets.iter_mut().for_each(|s| s.net = net[s.a as usize]);
        self.size = vec![0; nets as usize];
        self.segs.iter().for_each(|s| self.size[self.streets[s.street as usize].net as usize] += 1);
        self.asked.values_mut().for_each(|a| (a.on, a.far) = (None, None));
        self.kept = 0;
    }
    /// The nearest place on a street to a point: of the biggest network near it, so not of a path
    /// that leads nowhere.
    fn on(&mut self, p: Pt) -> Option<On> {
        let asked = self.asked.entry(key(p)).or_default();
        if let Some(on) = asked.on {
            return on;
        }
        let near = asked.near.get_or_insert_with(|| {
            let d = degrees(1.0, p[1]);
            let to = |q: Pt| [(q[0] - p[0]) / d[0], (q[1] - p[1]) / d[1]];
            let mut near: FxHashMap<u32, (u32, f64, f64, Pt)> = FxHashMap::default();
            for c in cells(&grown(p, p, NEAR)) {
                for &seg in self.grid.get(&c).into_iter().flatten() {
                    let s = &self.segs[seg as usize];
                    let (a, b) = (to(self.points[s.a as usize]), to(self.points[s.b as usize]));
                    let v = [b[0] - a[0], b[1] - a[1]];
                    let along = (-(a[0] * v[0] + a[1] * v[1]) / (v[0] * v[0] + v[1] * v[1]).max(1e-12)).clamp(0.0, 1.0);
                    let at = [a[0] + along * v[0], a[1] + along * v[1]];
                    let off = at[0] * at[0] + at[1] * at[1];
                    if off <= NEAR * NEAR {
                        let one = near.entry(self.streets[s.street as usize].net).or_insert((seg, f64::INFINITY, 0.0, p));
                        if off < one.1 {
                            *one = (seg, off, along * s.m, [p[0] + at[0] * d[0], p[1] + at[1] * d[1]]);
                        }
                    }
                }
            }
            near.into_values().collect()
        });
        // (Networks may have been joined since: the nearest of the biggest there is now.)
        let size = |seg: u32| self.size[self.streets[self.segs[seg as usize].street as usize].net as usize];
        let best = near.iter().min_by(|x, y| size(y.0).cmp(&size(x.0)).then(x.1.total_cmp(&y.1)).then(x.0.cmp(&y.0)));
        let on = best.map(|&(seg, _, m, at)| { let s = &self.segs[seg as usize]; On { street: s.street, along: s.from + s.way * m, at } });
        asked.on = Some(on);
        on
    }
    /// Metres from a place on a street to each junction there's a way to.
    fn far(&mut self, p: Pt, on: On) -> Arc<Vec<f64>> {
        if let Some(f) = self.asked.get(&key(p)).and_then(|a| a.far.as_ref()) {
            return f.clone();
        }
        #[derive(PartialEq)]
        struct M(f64);
        impl Eq for M {}
        impl PartialOrd for M {
            fn partial_cmp(&self, o: &M) -> Option<std::cmp::Ordering> { Some(self.cmp(o)) }
        }
        impl Ord for M {
            fn cmp(&self, o: &M) -> std::cmp::Ordering { self.0.total_cmp(&o.0) }
        }
        let mut far = vec![f64::INFINITY; self.starts.len() - 1];
        let mut left = BinaryHeap::new();
        let s = &self.streets[on.street as usize];
        for (q, d) in [(s.a, on.along), (s.b, s.m - on.along)] {
            if d < far[q as usize] {
                far[q as usize] = d;
                left.push(Reverse((M(d), q)));
            }
        }
        while let Some(Reverse((M(d), p))) = left.pop() {
            if d > far[p as usize] {
                continue;
            }
            for &(q, m) in &self.to[self.starts[p as usize] as usize..self.starts[p as usize + 1] as usize] {
                if d + m < far[q as usize] {
                    far[q as usize] = d + m;
                    left.push(Reverse((M(d + m), q)));
                }
            }
        }
        if self.kept + far.len() > FAR_KEPT {
            self.asked.values_mut().for_each(|a| a.far = None);
            self.kept = 0;
        }
        self.kept += far.len();
        let far = Arc::new(far);
        self.asked.entry(key(p)).or_default().far = Some(far.clone());
        far
    }
    /// Metres between two points by the streets there are, and where on them those are. None: there's no way.
    fn between(&mut self, a: Pt, b: Pt) -> Option<(f64, Pt, Pt)> {
        let (x, y) = (self.on(a)?, self.on(b)?);
        // (From either end, the same: whichever's been asked for.)
        let had = |w: &Walks, p: Pt| w.asked.get(&key(p)).is_some_and(|a| a.far.is_some());
        let (from, on, to) = if !had(self, a) && had(self, b) { (b, y, x) } else { (a, x, y) };
        let far = self.far(from, on);
        let s = &self.streets[to.street as usize];
        let same = if on.street == to.street { (on.along - to.along).abs() } else { f64::INFINITY };
        let d = same.min(far[s.a as usize] + to.along).min(far[s.b as usize] + s.m - to.along);
        d.is_finite().then_some((d, x.at, y.at))
    }
    fn read(&mut self, e: &Engine, b: &[f64; 4]) -> Res<()> {
        if self.has(b) {
            return Ok(());
        }
        let need: Vec<(i64, i64)> = cells(b).filter(|c| !self.cells.contains(c)).collect();
        if self.points.len() > POINTS_KEPT {
            *self = Walks::default();
            return self.read(e, b);
        }
        let of = |f: fn(&(i64, i64)) -> i64| { let v = need.iter().map(f); (v.clone().min().unwrap(), v.max().unwrap()) };
        let ((x0, x1), (y0, y1)) = (of(|c| c.0), of(|c| c.1));
        let bbox = [x0 as f64 * CELL, y0 as f64 * CELL, (x1 + 1) as f64 * CELL, (y1 + 1) as f64 * CELL];
        let tag = Tag { key: "highway".into(), want: Want::Any };
        for r in e.data()?.query(&[tag], Area { bbox: Area::round(bbox), outline: None, ring: true }, ANYWHERE, &None)? {
            let id = (r.rec().t, r.rec().id);
            if id.0 == 0 || self.ways.contains(&id) || !walkable(&r) {
                continue;
            }
            let Some(g) = e.shape(&r)? else { continue };
            match g.geom() {
                Geom::Line(_, l) => self.line(l),
                Geom::Lines(_, ls) => ls.iter().for_each(|l| self.line(l)),
                Geom::Polygons(ps) => ps.iter().flatten().for_each(|l| self.line(l)),
                _ => {}
            }
            self.ways.insert(id);
        }
        self.cells.extend((x0..=x1).flat_map(|x| (y0..=y1).map(move |y| (x, y))));
        self.join();
        Ok(())
    }
}

impl Engine {
    /// Metres on foot from a point to another. None: there's no street near one, or no way between them.
    fn walk_distance(&self, a: Pt, b: Pt) -> Res<Option<f64>> {
        let crow = metres(&a, &b);
        if crow > MOST {
            return Err(format!("walk_distance: points {:.1} km apart: at most {} km, as every street between them is read", crow / 1000.0, MOST / 1000.0));
        }
        let mut w = self.walks.lock().unwrap();
        let mut round = NEAR;
        loop {
            w.read(self, &grown(a, b, round))?;
            match w.between(a, b) {
                Some((d, x, y)) => {
                    let all = ellipse(x, y, d);
                    if w.has(&all) {
                        return Ok(Some(d));
                    }
                    w.read(self, &all)?;
                }
                None if round >= ROUND => return Ok(None),
                None => round = (round * 2.5).min(ROUND),
            }
        }
    }
}

/// # Safety
/// SQLite's xFunc's, its data the engine.
pub unsafe extern "C" fn walk_distance_fn(ctx: Ctx, _: c_int, argv: *mut Value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let null = |v: Value| ffi::sqlite3_value_type(v) == ffi::SQLITE_NULL;
    if null(*argv) || null(*argv.add(1)) {
        return ffi::sqlite3_result_null(ctx);
    }
    let (Some(a), Some(b)) = (point_at(*argv), point_at(*argv.add(1))) else { return result_error(ctx, "walk_distance: wants two points, as geom is") };
    match caught(|| e.walk_distance(a, b)) {
        Ok(Some(d)) => ffi::sqlite3_result_double(ctx, d),
        Ok(None) => ffi::sqlite3_result_null(ctx),
        Err(e) => result_error(ctx, &e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn at(x: f64, y: f64) -> Pt {
        let d = degrees(1.0, 43.0);
        [-80.0 + x * d[0], 43.0 + y * d[1]]
    }
    #[test]
    fn the_shortest_way_by_the_streets_that_join() {
        let mut w = Walks::default();
        // A square of streets, one a dead end off it; and a path by itself, nearer the point.
        for l in [vec![at(0.0, 0.0), at(400.0, 0.0), at(400.0, 100.0)], vec![at(400.0, 100.0), at(0.0, 100.0), at(0.0, 0.0)], vec![at(400.0, 0.0), at(600.0, 0.0)], vec![at(100.0, 30.0), at(140.0, 30.0)]] {
            w.line(&l);
        }
        w.join();
        let mut m = |a: Pt, b: Pt| w.between(a, b).map(|d| d.0);
        let is = |d: Option<f64>, m: f64| assert!((d.unwrap() - m).abs() < 0.1, "{d:?} {m}");
        // Round the nearer end; along one piece; from the end of the dead end.
        is(m(at(100.0, 30.0), at(100.0, 90.0)), 300.0);
        is(m(at(100.0, -5.0), at(250.0, -5.0)), 150.0);
        is(m(at(610.0, 0.0), at(200.0, 90.0)), 500.0);
        is(m(at(200.0, 90.0), at(610.0, 0.0)), 500.0);
        is(m(at(100.0, 5.0), at(100.0, 5.0)), 0.0);
        // Too far from any street.
        assert!(m(at(0.0, 0.0), at(0.0, 900.0)).is_none());
    }
    #[test]
    fn a_way_no_longer_than_that_is_in_the_box() {
        let (a, b, m) = (at(0.0, 0.0), at(300.0, 200.0), 500.0);
        let e = ellipse(a, b, m);
        for i in 0..200 {
            for j in 0..200 {
                let p = at(i as f64 * 5.0 - 350.0, j as f64 * 5.0 - 400.0);
                if metres(&a, &p) + metres(&p, &b) <= m {
                    assert!(p[0] >= e[0] && p[0] <= e[2] && p[1] >= e[1] && p[1] <= e[3], "{p:?}");
                }
            }
        }
        let wide = (e[2] - e[0]) / degrees(1.0, 43.0)[0];
        assert!(wide < 502.0, "{wide}");
    }
}
