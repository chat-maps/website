// SPDX-License-Identifier: AGPL-3.0-only
// A building's ring as a "square" one, every corner a right angle, or a mostly-square one
// (some walls free), and its corners from its numbers (js/goblin/codec.js squareCorners,
// mostlyRing). Most buildings are square, and a square ring is a few numbers: its angle,
// then where each wall is from the one two before. Fitted to the GOB's ring as it is,
// before any simplifying, and kept only if every point of either outline is within LIMIT
// of the other's (Local::near): so kept, a building is nearer its outline than simplified
// (~5 m) or on a coarser grid, and smaller. Its first corner is to an eighth of a cell:
// on a coarser grid, a small ring is visibly off (issue #330, a 3 m fountain half a metre
// off). Its angle: the mean of its walls', each at four times its own (a right angle a
// whole turn), by length (turn); turned back by it, its walls are along or across,
// in runs, and each run's line is where its walls' middles are, by length.

use crate::geometry::Pt;
use crate::jsmath;
use std::f64::consts::PI;

pub const METRES: f64 = 111195.0;
/// Walls in 0.1 m steps, kept only if within 0.3 m of the ring as mapped (before codec 11,
/// 0.5 m and 1 m).
pub const STEP: f64 = 0.1;
pub const LIMIT: f64 = 0.3;
#[cfg(test)]
const SAMPLE: f64 = 0.1;
/// Version 11's: to an eighth of a cell (geometry.rs CELL), 8 GeoDesk units.
pub const EIGHTH: f64 = 8.0;
/// A mostly-square ring's walls that aren't square, at most (version 11).
pub const MOST_FREE: usize = 4;

/// A point to the nearest eighth of a cell, in eighths.
pub fn eighth(p: &Pt) -> (i64, i64) {
    (jsmath::round(crate::mercator::x_from_lon(p[0]) / EIGHTH) as i64, jsmath::round(crate::mercator::y_from_lat(p[1]) / EIGHTH) as i64)
}
pub fn from_eighth(x: i64, y: i64) -> Pt {
    [crate::mercator::lon_from_x(x as f64 * EIGHTH), crate::mercator::lat_from_y(y as f64 * EIGHTH)]
}

/// Metres along and across a ring's angle from its first corner, as a point: the same sums
/// as js/goblin/codec.js's.
struct Frame {
    lon: f64,
    lat: f64,
    c: f64,
    s: f64,
    kx: f64,
}
impl Frame {
    fn new([lon, lat]: Pt, angle: i64) -> Frame {
        let t = (angle as f64 * PI) / 180.0;
        Frame { lon, lat, c: jsmath::cos(t), s: jsmath::sin(t), kx: METRES * jsmath::cos(lat * PI / 180.0) }
    }
    fn at(&self, x: f64, y: f64) -> Pt {
        [self.lon + (x * self.c - y * self.s) / self.kx, self.lat + (x * self.s + y * self.c) / METRES]
    }
}

/// A square ring's corners, closed: from its first corner, its angle and its walls' numbers
/// (in `step` metres).
pub fn square_corners(first: Pt, angle: i64, d: &[i64], step: f64) -> Vec<Pt> {
    let (mut h, mut v) = (vec![0i64], vec![0i64]);
    for (i, &x) in d.iter().enumerate() {
        let a = if i % 2 == 1 { &mut v } else { &mut h };
        a.push(a[a.len() - 1] + x);
    }
    let m = h.len();
    let f = Frame::new(first, angle);
    let mut out: Vec<Pt> = Vec::with_capacity(2 * m + 1);
    for j in 0..m {
        out.push(f.at(v[j] as f64 * step, h[j] as f64 * step));
        out.push(f.at(v[j] as f64 * step, h[(j + 1) % m] as f64 * step));
    }
    out.push(out[0]);
    out
}

/// A mostly-square ring's corners (version 11), closed: k of them, from its first corner, its
/// angle, its head ([free walls * 2 + the first square wall's way, then for each free wall
/// but the last: walls since the last free one * 2 + the next square wall's way]) and its
/// numbers (each wall's but the last, which goes back to the first corner and is free: a
/// square one's one number, along (way 1) or across (0) the angle, a free one's two), in
/// STEP. Some(ring) if they add up.
pub fn mostly_corners(first: Pt, angle: i64, k: usize, head: &[i64], nums: &[i64]) -> Option<Vec<Pt>> {
    let (mut free, mut way) = (Vec::new(), head.first().copied()? & 1);
    let mut last: i64 = -1;
    let mut ways = Vec::new();
    for &h in head.get(1..)? {
        last += 1 + (h >> 1);
        free.push(last as usize);
        ways.push(h & 1);
    }
    if free.len() as i64 != head[0] >> 1 {
        return None;
    }
    let f = Frame::new(first, angle);
    let (mut x, mut y, mut n, mut fi) = (0i64, 0i64, 0usize, 0usize);
    let mut out = vec![f.at(0.0, 0.0)];
    let mut num = || { let v = nums.get(n).copied(); n += 1; v };
    for e in 0..k.checked_sub(1)? {
        if fi < free.len() && free[fi] == e {
            x += num()?;
            y += num()?;
            way = ways[fi];
            fi += 1;
        } else {
            if way == 1 { x += num()?; } else { y += num()?; }
            way ^= 1;
        }
        out.push(f.at(x as f64 * STEP, y as f64 * STEP));
    }
    if n != nums.len() || fi != free.len() {
        return None;
    }
    out.push(out[0]);
    Some(out)
}

type Cell = (i64, i64);
/// Which way a corner's node is, from the cell the corner rounds to.
pub const NUDGES: [Cell; 8] = [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)];
/// The cell a squared ring's corner rounds to. (Its first is to an eighth of a cell, so often
/// halfway between two: TIE says which, not the last bit of a sine, so all who read it agree.)
pub fn corner_cell(p: &Pt) -> Cell {
    const TIE: f64 = 0.5 + 1e-4;
    let at = |v: f64| (v / crate::geometry::CELL + TIE).floor() as i64;
    (at(crate::mercator::x_from_lon(p[0])), at(crate::mercator::y_from_lat(p[1])))
}
/// A wall's cell `t` from its start, along its longer way (and whether that's x).
pub fn along(a: Cell, b: Cell, t: i64) -> (Cell, bool) {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let at = |n: i64, d: i64| if d == 0 { 0 } else { let (n, d) = if d < 0 { (-n, -d) } else { (n, d) }; (2 * n + d).div_euclid(2 * d) };
    if dx.abs() >= dy.abs() { ((a.0 + t, a.1 + at(dy * t, dx)), true) } else { ((a.0 + at(dx * t, dy), a.1 + t), false) }
}
/// How many of a ring's numbers are nodes along walls.
pub fn walls(nums: &[u64]) -> usize {
    let mut k = nums.iter().take_while(|v| **v % 2 == 0).count();
    let mut n = 0;
    while k < nums.len() {
        k += if nums[k] / 2 % 4 == 3 { 3 } else { 2 };
        n += 1;
    }
    n
}
/// The cells a squared ring's shared nodes are in, among others (#1283), in order: from its corners (not closed) and
/// its numbers in the nodes stream. Each: even, a corner's, (corners since the last × 8 + which
/// way) × 2; or odd, a node along a wall, (walls since the last × 4 + across: 0, 1, -1, or 3, said
/// after) × 2 + 1, then how far along (zigzag), the way the wall goes. Corners first. A corner
/// that isn't named is where it rounds to.
pub fn ring_nodes(corners: &[Pt], nums: &[u64]) -> Vec<Cell> {
    let mut c: Vec<Cell> = corners.iter().map(corner_cell).collect();
    if nums.is_empty() {
        return c;
    }
    let zag = |v: u64| (v >> 1) as i64 ^ -((v & 1) as i64);
    let (mut i, mut k) = (0, 0);
    while let Some(v) = nums.get(k).filter(|v| **v % 2 == 0) {
        i += (v / 16) as usize;
        let d = NUDGES[(v / 2 % 8) as usize];
        c[i] = (c[i].0 + d.0, c[i].1 + d.1);
        i += 1;
        k += 1;
    }
    let mut walls: Vec<(usize, i64, Cell)> = Vec::new();
    i = 0;
    while k < nums.len() {
        let v = nums[k] / 2;
        i += (v / 4) as usize;
        let t = zag(nums[k + 1]);
        k += 2;
        let e = match v % 4 { 2 => -1, 3 => { k += 1; zag(nums[k - 1]) } e => e as i64 };
        let (a, b) = (c[i], c[(i + 1) % c.len()]);
        let back = if (b.0 - a.0).abs() >= (b.1 - a.1).abs() { b.0 < a.0 } else { b.1 < a.1 };
        let (p, wide) = along(a, b, if back { -t } else { t });
        walls.push((i, t, if wide { (p.0, p.1 + e) } else { (p.0 + e, p.1) }));
    }
    walls.sort_unstable();
    let mut out = Vec::with_capacity(c.len() + walls.len());
    let mut w = walls.iter().peekable();
    for i in 0..c.len() {
        out.push(c[i]);
        while let Some(x) = w.next_if(|x| x.0 == i) { out.push(x.2); }
    }
    out
}

/// The Hausdorff distance between two closed rings' outlines, in metres; past `limit`, infinity.
#[cfg(test)]
pub fn hausdorff(a: &[Pt], b: &[Pt], limit: f64) -> f64 {
    let d = directed(a, b, limit).max(directed(b, a, limit));
    if d > limit { f64::INFINITY } else { d }
}

#[cfg(test)]
fn directed(a: &[Pt], b: &[Pt], limit: f64) -> f64 {
    let lim2 = limit * limit;
    let (mut worst, mut near) = (0.0f64, 0usize);
    for i in 0..a.len().saturating_sub(1) {
        let [x0, y0] = a[i];
        let (dx, dy) = (a[i + 1][0] - x0, a[i + 1][1] - y0);
        let steps = ((dx * dx + dy * dy).sqrt() / SAMPLE).ceil() as i64;
        for s in 0..steps {
            nearest(b, x0 + (dx * s as f64) / steps as f64, y0 + (dy * s as f64) / steps as f64, &mut worst, &mut near);
            if worst > lim2 {
                return f64::INFINITY;
            }
        }
    }
    worst.sqrt()
}

/// The squared distance from (x, y) to b's edge j.
fn edge_d2(b: &[Pt], j: usize, x: f64, y: f64) -> f64 {
    let [ax, ay] = b[j];
    let (dx, dy) = (b[j + 1][0] - ax, b[j + 1][1] - ay);
    let l2 = dx * dx + dy * dy;
    let mut t = if l2 > 0.0 { ((x - ax) * dx + (y - ay) * dy) / l2 } else { 0.0 };
    if t < 0.0 {
        t = 0.0;
    } else if t > 1.0 {
        t = 1.0;
    }
    let (ex, ey) = (ax + t * dx - x, ay + t * dy - y);
    ex * ex + ey * ey
}

/// The nearest edge of b to (x, y), or (as soon as one is) any as near as the worst so far.
#[cfg(test)]
fn nearest(b: &[Pt], x: f64, y: f64, worst: &mut f64, near: &mut usize) {
    let (nb, start) = (b.len() - 1, *near);
    let mut best = f64::INFINITY;
    for n in 0..nb {
        let j = (start + n) % nb;
        let d2 = edge_d2(b, j, x, y);
        if d2 < best {
            best = d2;
            *near = j;
            if best <= *worst {
                return;
            }
        }
    }
    *worst = best;
}

/// b's edge nearest (x, y).
fn nearest_edge(b: &[Pt], x: f64, y: f64) -> usize {
    (0..b.len() - 1).map(|j| (edge_d2(b, j, x, y), j)).fold((f64::INFINITY, 0), |m, e| if e.0 < m.0 { e } else { m }).1
}

/// Is every point of a's outline within `limit` of b's? Exactly, not by samples: along each
/// wall of a, the stretch within `limit` of each edge of b (the wall's line through the
/// edge's capsule, its band and the discs at its ends: one interval, the capsule being
/// convex), and whether those stretches cover the wall end to end. (Before, a point every
/// SAMPLE m along it was tried: as much as SAMPLE / 2 between them went untried, and it was
/// a quarter of the build.) A wall whose two ends are both within `limit` of one edge of b
/// is so all along (the distance to a segment is convex along a line): not looked at again.
fn covered(a: &[Pt], b: &[Pt], limit: f64) -> bool {
    let lim2 = limit * limit;
    // (Most walls lie along the edge after the one the wall before did: that one tried first,
    // then its neighbours, before every edge is looked at for the nearest. Only if clear of
    // the limit by more than rounding, so the answer is always the one the rest would give.)
    let sure = lim2 * (1.0 - 1e-6);
    let nb = b.len().saturating_sub(1);
    let mut next = 0;
    let mut spans: Vec<(f64, f64)> = Vec::new();
    for i in 0..a.len().saturating_sub(1) {
        let ([x0, y0], [x1, y1]) = (a[i], a[i + 1]);
        let along = |j: usize, lim2: f64| edge_d2(b, j, x0, y0) <= lim2 && edge_d2(b, j, x1, y1) <= lim2;
        if nb > 0 {
            if let Some(j) = [next, next + nb - 1, next + 1].into_iter().map(|j| j % nb).find(|&j| along(j, sure)) {
                next = j + 1;
                continue;
            }
        }
        let near = nearest_edge(b, x0, y0);
        next = near + 1;
        if along(near, lim2) || along(nearest_edge(b, x1, y1), lim2) {
            continue;
        }
        spans.clear();
        for j in 0..b.len().saturating_sub(1) {
            if let Some(s) = within(a[i], a[i + 1], b[j], b[j + 1], limit) {
                spans.push(s);
            }
        }
        spans.sort_by(|p, q| p.0.total_cmp(&q.0));
        let mut reach = 0.0f64;
        for &(lo, hi) in &spans {
            if lo > reach {
                return false;
            }
            reach = reach.max(hi);
        }
        if reach < 1.0 {
            return false;
        }
    }
    true
}

/// The stretch of the wall p0 to p1 (as t, 0 to 1 along it) within r of the edge q0 to q1:
/// in its band (alongside it, within r of its line) or within r of either end.
fn within(p0: Pt, p1: Pt, q0: Pt, q1: Pt, r: f64) -> Option<(f64, f64)> {
    let (dx, dy) = (p1[0] - p0[0], p1[1] - p0[1]);
    let mut best: Option<(f64, f64)> = None;
    let mut take = |lo: f64, hi: f64| {
        let (lo, hi) = (lo.max(0.0), hi.min(1.0));
        if lo <= hi {
            best = Some(best.map_or((lo, hi), |(a, b)| (a.min(lo), b.max(hi))));
        }
    };
    // Within r of a point q: |p0 + t d - q|² <= r², a quadratic in t.
    let mut disc = |q: Pt| {
        let (ox, oy) = (p0[0] - q[0], p0[1] - q[1]);
        let (aa, bb, cc) = (dx * dx + dy * dy, ox * dx + oy * dy, ox * ox + oy * oy - r * r);
        if aa == 0.0 {
            if cc <= 0.0 {
                take(0.0, 1.0);
            }
            return;
        }
        let disc = bb * bb - aa * cc;
        if disc >= 0.0 {
            let root = disc.sqrt();
            take((-bb - root) / aa, (-bb + root) / aa);
        }
    };
    disc(q0);
    disc(q1);
    // The band: along the edge (its share u from 0 to 1) and within r of its line (across).
    let (ex, ey) = (q1[0] - q0[0], q1[1] - q0[1]);
    let len2 = ex * ex + ey * ey;
    if len2 > 0.0 {
        let len = len2.sqrt();
        let (ox, oy) = (p0[0] - q0[0], p0[1] - q0[1]);
        // u = u0 + t du, c = c0 + t dc (c: across, in metres).
        let (u0, du) = ((ox * ex + oy * ey) / len2, (dx * ex + dy * ey) / len2);
        let (c0, dc) = ((ex * oy - ey * ox) / len, (ex * dy - ey * dx) / len);
        let (mut lo, mut hi) = (0.0f64, 1.0f64);
        let mut clip = |v0: f64, dv: f64, min: f64, max: f64| {
            if dv == 0.0 {
                if v0 < min || v0 > max {
                    lo = f64::INFINITY;
                }
            } else {
                let (t0, t1) = ((min - v0) / dv, (max - v0) / dv);
                lo = lo.max(t0.min(t1));
                hi = hi.min(t0.max(t1));
            }
        };
        clip(u0, du, 0.0, 1.0);
        clip(c0, dc, -r, r);
        if lo <= hi {
            take(lo, hi);
        }
    }
    best
}

pub struct Fit {
    /// [angle, numbers…]; a mostly-square ring's, [-(angle + 1), head…, numbers…]
    pub sq: Vec<i64>,
    pub ring: Vec<Pt>,
}

struct Run {
    h: bool,
    w: f64,
    sum: f64,
}

/// A ring in metres from its first point, and the turn of its walls (whole degrees).
struct Local {
    lon0: f64,
    lat0: f64,
    kx: f64,
    m: Vec<Pt>,
}
impl Local {
    fn new(ring: &[Pt]) -> Local {
        let [lon0, lat0] = ring[0];
        let kx = METRES * jsmath::cos(lat0 * PI / 180.0);
        Local { lon0, lat0, kx, m: ring.iter().map(|p| [(p[0] - lon0) * kx, (p[1] - lat0) * METRES]).collect() }
    }
    fn to_m(&self, p: &Pt) -> Pt {
        [(p[0] - self.lon0) * self.kx, (p[1] - self.lat0) * METRES]
    }
    /// A point turned by `angle` back, to the nearest eighth of a cell.
    fn first(&self, x: f64, y: f64, c: f64, s: f64) -> Pt {
        let p = [self.lon0 + (x * c - y * s) / self.kx, self.lat0 + (x * s + y * c) / METRES];
        let (ex, ey) = eighth(&p);
        from_eighth(ex, ey)
    }
    /// Whether `out` is within `limit` of the ring, both ways.
    fn near(&self, out: &[Pt], limit: f64) -> bool {
        let om: Vec<Pt> = out.iter().map(|p| self.to_m(p)).collect();
        covered(&self.m, &om, limit) && covered(&om, &self.m, limit)
    }
}

/// The turn of a ring's walls, from those `keep` says (radians, -π/4 to π/4).
fn turn(m: &[Pt], keep: &dyn Fn(usize) -> bool) -> f64 {
    let (mut sx, mut sy) = (0.0f64, 0.0f64);
    for i in 0..m.len() - 1 {
        let (dx, dy) = (m[i + 1][0] - m[i][0], m[i + 1][1] - m[i][1]);
        let l2 = dx * dx + dy * dy;
        if l2 == 0.0 || !keep(i) {
            continue;
        }
        let (c2, s2, l3) = (dx * dx - dy * dy, 2.0 * dx * dy, l2 * l2.sqrt());
        sx += (c2 * c2 - s2 * s2) / l3;
        sy += (2.0 * c2 * s2) / l3;
    }
    jsmath::atan2(sy, sx) / 4.0
}
fn whole(t: f64) -> i64 {
    (jsmath::round(t * 180.0 / PI) as i64).rem_euclid(90)
}

/// A closed ring as a square one, if within `limit` (metres) of it; else, as a mostly-square
/// one (fit_mostly), if so.
pub fn fit_ring(ring: &[Pt], limit: f64) -> Option<Fit> {
    fit_square(ring, limit).or_else(|| fit_mostly(ring, limit))
}

/// Every wall square: along the angle and across it by turns. A wall under half a step
/// joins those either side of it.
pub fn fit_square(ring: &[Pt], limit: f64) -> Option<Fit> {
    let n = ring.len().checked_sub(1)?;
    if n < 4 {
        return None;
    }
    let l = Local::new(ring);
    let m = &l.m;
    let angle = whole(turn(m, &|_| true));
    let t = (angle as f64 * PI) / 180.0;
    let (c, s) = (jsmath::cos(t), jsmath::sin(t));
    let r: Vec<Pt> = m.iter().map(|&[x, y]| [x * c + y * s, y * c - x * s]).collect();
    let mut edges: Vec<(bool, usize, f64)> = Vec::new();
    for i in 0..n {
        let (dx, dy) = (r[i + 1][0] - r[i][0], r[i + 1][1] - r[i][1]);
        if dx == 0.0 && dy == 0.0 {
            continue;
        }
        edges.push((dx.abs() >= dy.abs(), i, (dx * dx + dy * dy).sqrt()));
    }
    let ne = edges.len();
    if ne < 4 {
        return None;
    }
    let start = (0..ne).find(|&j| edges[j].0 != edges[(j + ne - 1) % ne].0)?;
    let mut runs: Vec<Run> = Vec::new();
    for j in 0..ne {
        let (h, i, l) = edges[(start + j) % ne];
        if runs.last().map_or(true, |run| run.h != h) {
            runs.push(Run { h, w: 0.0, sum: 0.0 });
        }
        let run = runs.last_mut().unwrap();
        let (a, b) = (r[i], r[i + 1]);
        run.w += l;
        run.sum += l * if h { (a[1] + b[1]) / 2.0 } else { (a[0] + b[0]) / 2.0 };
    }
    if runs.len() < 4 || runs.len() % 2 == 1 {
        return None;
    }
    if !runs[0].h {
        runs.rotate_left(1);
    }
    // (A wall under half a step: the two either side of it, one.)
    while runs.len() >= 6 {
        let k = runs.len();
        let pos: Vec<f64> = runs.iter().map(|run| run.sum / run.w).collect();
        let st = |j: usize| jsmath::round((pos[j] - pos[j % 2]) / STEP) as i64;
        let Some(j) = (0..k).find(|&j| st(j) == st((j + k - 2) % k)) else { break };
        let (a, mid) = ((j + k - 2) % k, (j + k - 1) % k);
        let (w, sum) = (runs[j].w, runs[j].sum);
        runs[a].w += w;
        runs[a].sum += sum;
        let mut i = 0;
        runs.retain(|_| { i += 1; i - 1 != j && i - 1 != mid });
        if !runs[0].h {
            runs.rotate_left(1);
        }
    }
    let k = runs.len();
    let pos: Vec<f64> = runs.iter().map(|run| run.sum / run.w).collect();
    let steps: Vec<i64> = (0..k).map(|j| jsmath::round((pos[j] - pos[j % 2]) / STEP) as i64).collect();
    let mut sq = vec![angle];
    for j in 2..k {
        let d = steps[j] - steps[j - 2];
        if d == 0 {
            return None;
        }
        sq.push(d);
    }
    if steps[k - 2] == 0 || steps[k - 1] == 0 {
        return None;
    }
    let first = l.first(pos[1], pos[0], c, s);
    let out = square_corners(first, angle, &sq[1..], STEP);
    if l.near(&out, limit) { Some(Fit { sq, ring: out }) } else { None }
}

/// Square but for up to MOST_FREE walls (those that stray over `limit` across the angle): each
/// a straight line from the end of the square wall before it to the start of the one after,
/// its ends on their lines, all in STEP. Its first corner is the end of a free wall.
pub fn fit_mostly(ring: &[Pt], limit: f64) -> Option<Fit> {
    let n = ring.len().checked_sub(1)?;
    if n < 4 {
        return None;
    }
    let l = Local::new(ring);
    let m = &l.m;
    let edges: Vec<usize> = (0..n).filter(|&i| m[i + 1] != m[i]).collect();
    if edges.len() < 4 {
        return None;
    }
    // (how far a wall strays across the grid at angle t, in metres: a free wall's over `limit`)
    // (t as its cosine and sine)
    let drift = |i: usize, (c, s): (f64, f64)| {
        let (dx, dy) = (m[i + 1][0] - m[i][0], m[i + 1][1] - m[i][1]);
        let (u, v) = (dx * c + dy * s, dy * c - dx * s);
        u.abs().min(v.abs())
    };
    let mut t = turn(m, &|_| true);
    for _ in 0..3 {
        let t0 = (jsmath::cos(t), jsmath::sin(t));
        t = turn(m, &|i| drift(i, t0) <= limit);
    }
    let angle = whole(t);
    let t = (angle as f64 * PI) / 180.0;
    let (c, s) = (jsmath::cos(t), jsmath::sin(t));
    let r: Vec<Pt> = m.iter().map(|&[x, y]| [x * c + y * s, y * c - x * s]).collect();
    let free: Vec<bool> = edges.iter().map(|&i| drift(i, (c, s)) > limit).collect();
    let nf = free.iter().filter(|&&f| f).count();
    if nf == 0 || nf > MOST_FREE {
        return None;
    }
    // Walls (along or across, their length and length × where) and free ones (from, to).
    enum El {
        Run { h: bool, w: f64, sum: f64 },
        Free(usize, usize),
    }
    let ne = edges.len();
    let start = (0..ne).find(|&j| free[(j + ne - 1) % ne])?;
    let mut els: Vec<El> = Vec::new();
    for k in 0..ne {
        let j = (start + k) % ne;
        let i = edges[j];
        if free[j] {
            els.push(El::Free(i, i + 1));
            continue;
        }
        let (a, b) = (r[i], r[i + 1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let h = dx.abs() >= dy.abs();
        let w = (dx * dx + dy * dy).sqrt();
        let p = w * if h { (a[1] + b[1]) / 2.0 } else { (a[0] + b[0]) / 2.0 };
        match els.last_mut() {
            Some(El::Run { h: h0, w: w0, sum }) if *h0 == h => {
                *w0 += w;
                *sum += p;
            }
            _ => els.push(El::Run { h, w, sum: p }),
        }
    }
    // Corners, in steps along and across: each wall's ends, each free wall's on its neighbours.
    let q = |v: f64| jsmath::round(v / STEP) as i64;
    let at = |e: &El| match e { El::Run { w, sum, .. } => q(sum / w), El::Free(..) => 0 };
    let ne = els.len();
    let mut v: Vec<(i64, i64)> = Vec::new();
    for j in 0..ne {
        let (prev, next) = (&els[(j + ne - 1) % ne], &els[(j + 1) % ne]);
        match &els[j] {
            El::Run { h, .. } => {
                let p = at(&els[j]);
                let on = |pt: Pt| if *h { (q(pt[0]), p) } else { (p, q(pt[1])) };
                if let El::Free(_, b) = prev {
                    v.push(on(r[*b]));
                }
                match next {
                    El::Run { .. } => {
                        let o = at(next);
                        v.push(if *h { (o, p) } else { (p, o) });
                    }
                    El::Free(a, _) => v.push(on(r[*a])),
                }
            }
            El::Free(a, _) => {
                if let El::Free(..) = prev {
                    v.push((q(r[*a][0]), q(r[*a][1])));
                }
            }
        }
    }
    // (No wall of no length, nor two square ones in a line.)
    loop {
        let k = v.len();
        if k < 3 {
            return None;
        }
        let same = (0..k).find(|&i| v[i] == v[(i + 1) % k]);
        let line = (0..k).find(|&i| {
            let (a, b, c) = (v[(i + k - 1) % k], v[i], v[(i + 1) % k]);
            (a.0 == b.0 && b.0 == c.0) || (a.1 == b.1 && b.1 == c.1)
        });
        match same.or(line) {
            Some(i) => {
                v.remove(i);
            }
            None => break,
        }
    }
    // From the end of a free wall: its numbers.
    let k = v.len();
    let kind_of = |v: &[(i64, i64)], i: usize| {
        let (a, b) = (v[i], v[(i + 1) % k]);
        if a.1 == b.1 { 1 } else if a.0 == b.0 { 0 } else { 2 }
    };
    let s0 = (0..k).find(|&i| kind_of(&v, (i + k - 1) % k) == 2)?;
    v.rotate_left(s0);
    let kind = |i: usize| kind_of(&v, i);
    let frees: Vec<usize> = (0..k - 1).filter(|&i| kind(i) == 2).collect();
    if frees.len() + 1 > MOST_FREE {
        return None;
    }
    let way_after = |e: usize| (e..k - 1).map(kind).find(|&w| w != 2).unwrap_or(0) as i64;
    let mut head = vec![frees.len() as i64 * 2 + way_after(0)];
    let mut last: i64 = -1;
    for &f in &frees {
        head.push((f as i64 - last - 1) * 2 + way_after(f + 1));
        last = f as i64;
    }
    let mut nums = Vec::new();
    for i in 0..k - 1 {
        let (a, b) = (v[i], v[i + 1]);
        match kind(i) {
            1 => nums.push(b.0 - a.0),
            0 => nums.push(b.1 - a.1),
            _ => {
                nums.push(b.0 - a.0);
                nums.push(b.1 - a.1);
            }
        }
    }
    let first = l.first(v[0].0 as f64 * STEP, v[0].1 as f64 * STEP, c, s);
    let out = mostly_corners(first, angle, k, &head, &nums)?;
    if !l.near(&out, limit) {
        return None;
    }
    let mut sq = vec![-(angle + 1)];
    sq.extend(head);
    sq.extend(nums);
    Some(Fit { sq, ring: out })
}

#[cfg(test)]
mod tests {
    use super::*;

    // A 10 x 6 m house turned 30°, near Waterloo, with a point on one wall.
    fn house() -> Vec<Pt> {
        let (lon0, lat0) = (-80.52, 43.47);
        let kx = METRES * jsmath::cos(lat0 * PI / 180.0);
        let t = 30.0 * PI / 180.0;
        let pts = [[0.0, 0.0], [5.0, 0.0], [10.0, 0.0], [10.0, 6.0], [0.0, 6.0], [0.0, 0.0]];
        pts.iter().map(|&[x, y]| [lon0 + (x * t.cos() - y * t.sin()) / kx, lat0 + (x * t.sin() + y * t.cos()) / METRES]).collect()
    }

    // A squared ring's nodes (#1283): corners nudged, and nodes along walls.
    #[test]
    fn nodes_from_corners_and_numbers() {
        let at = |x, y| crate::geometry::from_cell(x, y);
        let ring = [at(100, 200), at(120, 200), at(120, 180), at(100, 180)];
        assert_eq!(ring_nodes(&ring, &[]), [(100, 200), (120, 200), (120, 180), (100, 180)]);
        // Corner 1 one east (way 1); corner 3, one after the next, one south (way 2).
        let nudge = [(8 + 1) * 2, (8 + 2) * 2];
        assert_eq!(ring_nodes(&ring, &nudge), [(100, 200), (121, 200), (120, 180), (100, 179)]);
        // On wall 0, 5 along; on wall 2 (which goes west), 4 along and 1 down.
        let walls = [1, 5 << 1, (2 * 4 + 2) * 2 + 1, 4 << 1];
        assert_eq!(super::walls(&walls), 2);
        assert_eq!(ring_nodes(&ring, &walls), [(100, 200), (105, 200), (120, 200), (120, 180), (116, 179), (100, 180)]);
        // (Halfway between two cells: the one after, whichever way its sine rounds.)
        let half = from_eighth(8 * 100 + 4, 8 * 200 + 4);
        assert_eq!(corner_cell(&half), (101, 201));
    }
    #[test]
    fn fits_a_turned_house() {
        let f = fit_ring(&house(), LIMIT).expect("square");
        assert_eq!(f.sq, vec![30, 60, -100]); // (6 and 10 m, in 0.1 m steps)
        assert_eq!(f.ring.len(), 5);
        let kx = METRES * jsmath::cos(43.47 * PI / 180.0);
        let to_m = |r: &[Pt]| r.iter().map(|p| [(p[0] - house()[0][0]) * kx, (p[1] - house()[0][1]) * METRES]).collect::<Vec<Pt>>();
        let err = hausdorff(&to_m(&house()), &to_m(&f.ring), LIMIT);
        assert!(err <= LIMIT, "{err}");
        // As the reader makes it: from its first corner's eighth of a cell.
        let (ex, ey) = eighth(&f.ring[0]);
        let back = square_corners(from_eighth(ex, ey), 30, &f.sq[1..], STEP);
        assert_eq!(back.iter().map(|p| (p[0].to_bits(), p[1].to_bits())).collect::<Vec<_>>(), f.ring.iter().map(|p| (p[0].to_bits(), p[1].to_bits())).collect::<Vec<_>>());
    }

    #[test]
    fn not_a_triangle_nor_far() {
        let tri: Vec<Pt> = vec![[0.0, 0.0], [0.0001, 0.0], [0.0, 0.0001], [0.0, 0.0]];
        assert!(fit_ring(&tri, LIMIT).is_none());
        // A house with a corner cut off by 3 m: not square, but mostly (one free wall).
        let mut h = house();
        h[3] = [(h[2][0] + h[3][0]) / 2.0, (h[2][1] + h[3][1]) / 2.0];
        assert!(fit_square(&h, LIMIT).is_none());
        let f = fit_ring(&h, LIMIT).expect("mostly square");
        assert_eq!(f.sq, vec![-31, 0, -60, 100, 30]);
        assert_eq!(f.ring.len(), 5);
        let (ex, ey) = eighth(&f.ring[0]);
        let back = mostly_corners(from_eighth(ex, ey), 30, 4, &f.sq[1..2], &f.sq[2..]).expect("adds up");
        assert_eq!(back.iter().map(|p| (p[0].to_bits(), p[1].to_bits())).collect::<Vec<_>>(), f.ring.iter().map(|p| (p[0].to_bits(), p[1].to_bits())).collect::<Vec<_>>());
        // Round, 12 walls (8 of them free): neither.
        let (lon0, lat0) = (-80.52, 43.47);
        let kx = METRES * jsmath::cos(lat0 * PI / 180.0);
        let mut round: Vec<Pt> = (0..12).map(|i| { let t = i as f64 * PI / 6.0; [lon0 + 10.0 * t.cos() / kx, lat0 + 10.0 * t.sin() / METRES] }).collect();
        round.push(round[0]);
        assert!(fit_ring(&round, LIMIT).is_none());
    }

    #[test]
    fn hausdorff_between_corners() {
        let a: Vec<Pt> = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]];
        let b: Vec<Pt> = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [5.0, 12.0], [0.0, 10.0], [0.0, 0.0]];
        assert!((hausdorff(&a, &b, f64::INFINITY) - 2.0).abs() < 1e-9);
        assert_eq!(hausdorff(&a, &b, 1.0), f64::INFINITY);
    }

    // w1450023731, 0.6 m off square: every edge tried for the nearest (test/goblin-square.test.mjs),
    // within 1 m; within LIMIT, mostly square (two free walls).
    #[test]
    fn every_edge_tried_for_the_nearest() {
        let ring: Vec<Pt> = vec![[-80.54107, 43.69623], [-80.54095, 43.69614], [-80.54083, 43.69622], [-80.54099, 43.69633], [-80.5411, 43.69625], [-80.54107, 43.69623]];
        assert_eq!(fit_square(&ring, 1.0).expect("square").sq, vec![45, 175, -127]);
        assert!(fit_square(&ring, LIMIT).is_none());
        assert_eq!(fit_ring(&ring, LIMIT).expect("mostly square").sq, vec![-46, 3, 1, -5, 177, -125, -172]);
    }

    // covered's answer is the outlines' own, near the limit too: rings and the same rings moved
    // by up to 1 m each way, at random (against a 1 m limit), each way measured by a point
    // every 5 mm (so up to 2.5 mm under: within that of the limit, either answer will do).
    #[test]
    fn covered_as_the_outlines() {
        const LIMIT: f64 = 1.0;
        const FINE: f64 = 0.005;
        let mut seed = 12345u64;
        let mut rnd = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / (1u64 << 53) as f64
        };
        let far = |a: &[Pt], b: &[Pt]| {
            let mut worst = 0.0f64;
            for i in 0..a.len() - 1 {
                let [x0, y0] = a[i];
                let (dx, dy) = (a[i + 1][0] - x0, a[i + 1][1] - y0);
                let steps = ((dx * dx + dy * dy).sqrt() / FINE).ceil().max(1.0) as i64;
                for s in 0..=steps {
                    let (x, y) = (x0 + dx * s as f64 / steps as f64, y0 + dy * s as f64 / steps as f64);
                    worst = worst.max((0..b.len() - 1).map(|j| edge_d2(b, j, x, y)).fold(f64::INFINITY, f64::min));
                }
            }
            worst.sqrt()
        };
        let (mut yes, mut no) = (0, 0);
        for _ in 0..3000 {
            let n = 4 + (rnd() * 8.0) as usize;
            let mut a: Vec<Pt> = (0..n)
                .map(|i| {
                    let t = i as f64 / n as f64 * 2.0 * PI;
                    let r = 3.0 + rnd() * 20.0;
                    [r * t.cos(), r * t.sin()]
                })
                .collect();
            a.push(a[0]);
            let mut b: Vec<Pt> = a[..n].iter().map(|p| [p[0] + (rnd() - 0.5) * 2.0, p[1] + (rnd() - 0.5) * 2.0]).collect();
            if rnd() < 0.5 {
                let k = (rnd() * n as f64) as usize;
                b.insert(k + 1, [(b[k][0] + b[(k + 1) % n][0]) / 2.0, (b[k][1] + b[(k + 1) % n][1]) / 2.0]);
            }
            b.push(b[0]);
            for (p, q) in [(&a, &b), (&b, &a)] {
                let d = far(p, q);
                let got = covered(p, q, LIMIT);
                if d > LIMIT {
                    assert!(!got, "{d} m off, yet covered: a {p:?}\nb {q:?}");
                    no += 1;
                } else if d < LIMIT - FINE {
                    assert!(got, "{d} m off, yet not covered: a {p:?}\nb {q:?}");
                    yes += 1;
                }
            }
        }
        assert!(yes > 500 && no > 500, "{yes} {no}");
    }

    // A wall's stretches: a gap between two edges' capsules is found, however short.
    #[test]
    fn covered_finds_a_short_gap() {
        // b's two edges meet at a corner 1.02 m from a's wall: a gap of a few cm along it.
        let a: Vec<Pt> = vec![[0.0, 0.0], [10.0, 0.0]];
        let b: Vec<Pt> = vec![[0.0, 0.5], [5.0, 1.02], [10.0, 0.5]];
        assert!(!covered(&a, &b, 1.0));
        let b: Vec<Pt> = vec![[0.0, 0.5], [5.0, 0.98], [10.0, 0.5]];
        assert!(covered(&a, &b, 1.0));
    }

    // The trig the reader uses, against V8's (node -p "Math.cos(…)").
    #[test]
    fn trig_as_js() {
        assert_eq!(jsmath::cos(43.47 * PI / 180.0).to_bits(), 0.7257346931760809f64.to_bits());
        assert_eq!(jsmath::sin(30.0 * PI / 180.0).to_bits(), 0.49999999999999994f64.to_bits());
        assert_eq!(jsmath::cos(89.0 * PI / 180.0).to_bits(), 0.017452406437283376f64.to_bits());
    }
}

#[cfg(test)]
mod codec_tests {
    use super::*;
    use crate::codec::{encode, Rec, Ring};
    use crate::geometry::Geom;

    // A square ring and a mostly-square one (version 11), from a first corner in eighths of
    // a cell: corners and bytes as test/goblin-grid.test.mjs has them.
    #[test]
    fn square_rings_written_as_js() {
        let first = from_eighth(-120000000, 64875000);
        let square = square_corners(first, 30, &[60, -100], STEP);
        let mostly = mostly_corners(first, 30, 5, &[2, 2], &[60, 40, -100, 30, 20]).expect("adds up");
        assert_eq!(mostly, vec![[-80.46627046551423, 39.839382171806875], [-80.46630560240757, 39.83942890189746], [-80.46620646832899, 39.8393690048334], [-80.46622403677567, 39.839392369878695], [-80.46620375048083, 39.839401363088825], [-80.46627046551423, 39.839382171806875]]);
        // (Numbers that don't add up: none.)
        assert!(mostly_corners(first, 30, 5, &[2, 2], &[60, 40, -100, 30]).is_none());
        let rec = |id, g: Vec<Pt>, sq| Rec { t: 1, id, tags: vec![("building".into(), "yes".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(Geom::Polygon(vec![g])), o: None, m: None, sq: Some(vec![Ring::Square(sq, Vec::new())]), pa: None, j: None };
        let (a, b) = (rec(1, square, vec![30, 60, -100]), rec(2, mostly, vec![-31, 2, 2, 60, 40, -100, 30, 20]));
        let hex: String = encode(&[&a, &b]).iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "0002086275696c64696e670379657301010002020202020000000a17002121020200000201251e02012f1e0202ff86a70efef4dd07000078c701000000007850c7013c28");
    }

    #[test]
    fn a_fine_ring_written_as_any() {
        let shed = vec![[-80.52, 43.47], [-80.51998, 43.47], [-80.51998, 43.47003], [-80.52, 43.47]];
        let rec = |sq| Rec { t: 1, id: 1, tags: vec![("building".into(), "yes".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(Geom::Polygon(vec![shed.clone()])), o: None, m: None, sq, pa: None, j: None };
        assert_eq!(encode(&[&rec(Some(vec![Ring::Fine]))]), encode(&[&rec(None)]));
    }
}

