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

/// Where a point joins the streets: a piece of one, how far along it, and its component.
#[derive(Clone, Copy, PartialEq, Debug)]
struct On {
    seg: u32,
    along: f64,
    at: Pt,
}
type Key = [u64; 2];
fn key(p: Pt) -> Key {
    p.map(f64::to_bits)
}
#[derive(Default)]
pub struct Walks {
    cells: FxHashSet<(i64, i64)>,
    ways: FxHashSet<(u8, i64)>,
    /// The streets' points, by where they are (1e-7 degrees): one at the same place is the same.
    ids: FxHashMap<(i64, i64), u32>,
    points: Vec<Pt>,
    /// From a point to a point, and metres.
    segs: Vec<(u32, u32, f64)>,
    /// Each point's pieces of street: where they start in `to`, and [the other end, metres].
    starts: Vec<u32>,
    to: Vec<(u32, f64)>,
    /// Which joined-up network each point is of, and how many points that has.
    net: Vec<u32>,
    size: Vec<u32>,
    /// Pieces of street by square.
    grid: FxHashMap<(i64, i64), Vec<u32>>,
    on: FxHashMap<Key, Option<On>>,
    far: FxHashMap<Key, Arc<Vec<f64>>>,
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
                self.segs.push((w[0], w[1], metres(&l[i], &l[i + 1])));
            }
        }
    }
    /// The network of the streets there are now.
    fn join(&mut self) {
        let n = self.points.len();
        let mut starts = vec![0u32; n + 1];
        for s in &self.segs {
            starts[s.0 as usize + 1] += 1;
            starts[s.1 as usize + 1] += 1;
        }
        for i in 0..n {
            starts[i + 1] += starts[i];
        }
        let mut next = starts.clone();
        self.to = vec![(0, 0.0); self.segs.len() * 2];
        for &(a, b, m) in &self.segs {
            for (a, b) in [(a, b), (b, a)] {
                self.to[next[a as usize] as usize] = (b, m);
                next[a as usize] += 1;
            }
        }
        self.starts = starts;
        self.net = vec![u32::MAX; n];
        self.size.clear();
        let mut left = Vec::new();
        for i in 0..n {
            if self.net[i] != u32::MAX {
                continue;
            }
            let (net, mut size) = (self.size.len() as u32, 0);
            self.net[i] = net;
            left.push(i);
            while let Some(p) = left.pop() {
                size += 1;
                for &(q, _) in &self.to[self.starts[p] as usize..self.starts[p + 1] as usize] {
                    if self.net[q as usize] == u32::MAX {
                        self.net[q as usize] = net;
                        left.push(q as usize);
                    }
                }
            }
            self.size.push(size);
        }
        self.on.clear();
        self.far.clear();
    }
    /// The nearest place on a street to a point: of the biggest network near it, so not of a path
    /// that leads nowhere.
    fn on(&mut self, p: Pt) -> Option<On> {
        if let Some(on) = self.on.get(&key(p)) {
            return *on;
        }
        let d = degrees(1.0, p[1]);
        let to = |q: Pt| [(q[0] - p[0]) / d[0], (q[1] - p[1]) / d[1]];
        let mut best: Option<(u32, f64, On)> = None;
        for c in cells(&grown(p, p, NEAR)) {
            for &seg in self.grid.get(&c).into_iter().flatten() {
                let (a, b, _) = self.segs[seg as usize];
                let (a2, b2) = (to(self.points[a as usize]), to(self.points[b as usize]));
                let v = [b2[0] - a2[0], b2[1] - a2[1]];
                let along = (-(a2[0] * v[0] + a2[1] * v[1]) / (v[0] * v[0] + v[1] * v[1]).max(1e-12)).clamp(0.0, 1.0);
                let off = (a2[0] + along * v[0]).hypot(a2[1] + along * v[1]);
                let size = self.size[self.net[a as usize] as usize];
                if off <= NEAR && best.is_none_or(|w| size > w.0 || size == w.0 && off < w.1) {
                    best = Some((size, off, On { seg, along, at: [p[0] + (a2[0] + along * v[0]) * d[0], p[1] + (a2[1] + along * v[1]) * d[1]] }));
                }
            }
        }
        let on = best.map(|b| b.2);
        self.on.insert(key(p), on);
        on
    }
    /// Metres from a place on a street to each point there's a way to.
    fn far(&mut self, p: Pt, on: On) -> Arc<Vec<f64>> {
        if let Some(f) = self.far.get(&key(p)) {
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
        let mut far = vec![f64::INFINITY; self.points.len()];
        let mut left = BinaryHeap::new();
        let (a, b, m) = self.segs[on.seg as usize];
        for (q, d) in [(a, m * on.along), (b, m * (1.0 - on.along))] {
            far[q as usize] = d;
            left.push(Reverse((M(d), q)));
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
        if (self.far.len() + 1) * far.len() > FAR_KEPT {
            self.far.clear();
        }
        let far = Arc::new(far);
        self.far.insert(key(p), far.clone());
        far
    }
    /// Metres between two points by the streets there are, and where on them those are. None: there's no way.
    fn between(&mut self, a: Pt, b: Pt) -> Option<(f64, Pt, Pt)> {
        let (x, y) = (self.on(a)?, self.on(b)?);
        let m = self.segs[y.seg as usize];
        let same = if x.seg == y.seg { (x.along - y.along).abs() * m.2 } else { f64::INFINITY };
        // (From either end, the same: whichever's been asked for.)
        let (x, y, a) = if !self.far.contains_key(&key(a)) && self.far.contains_key(&key(b)) { (y, x, b) } else { (x, y, a) };
        let far = self.far(a, x);
        let m = self.segs[y.seg as usize];
        let d = same.min(far[m.0 as usize] + m.2 * y.along).min(far[m.1 as usize] + m.2 * (1.0 - y.along));
        d.is_finite().then_some((d, x.at, y.at))
    }
    fn read(&mut self, e: &Engine, b: &[f64; 4]) -> Res<()> {
        let need: Vec<(i64, i64)> = cells(b).filter(|c| !self.cells.contains(c)).collect();
        if need.is_empty() {
            return Ok(());
        }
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
