// SPDX-License-Identifier: AGPL-3.0-only
// A building's ring as a "square" one (tools/goblin/square.mjs, to the bit; its
// comments say why), and its corners from its numbers (js/goblin/codec.js squareRing).

use crate::geometry::Pt;
use crate::jsmath;
use std::f64::consts::PI;

pub const METRES: f64 = 111195.0;
pub const STEP: f64 = 0.5;
pub const LIMIT: f64 = 1.0;
const SAMPLE: f64 = 0.1;
/// Version 9's square rings' first corners: 1e-6° (before, 1e-5°).
pub const FINE: f64 = 1e6;

/// A square ring's corners, closed: from its first corner (in 1/unit degrees), its angle and its walls' numbers.
pub fn square_ring(x0: i64, y0: i64, angle: i64, d: &[i64], unit: f64) -> Vec<Pt> {
    let (mut h, mut v) = (vec![0i64], vec![0i64]);
    for (i, &x) in d.iter().enumerate() {
        let a = if i % 2 == 1 { &mut v } else { &mut h };
        a.push(a[a.len() - 1] + x);
    }
    let m = h.len();
    let t = (angle as f64 * PI) / 180.0;
    let (c, s) = (jsmath::cos(t), jsmath::sin(t));
    let kx = METRES * jsmath::cos(y0 as f64 / unit * PI / 180.0);
    let (lon, lat) = (x0 as f64 / unit, y0 as f64 / unit);
    let mut out: Vec<Pt> = Vec::with_capacity(2 * m + 1);
    let mut corner = |x: f64, y: f64| out.push([lon + (x * c - y * s) / kx, lat + (x * s + y * c) / METRES]);
    for j in 0..m {
        corner(v[j] as f64 * STEP, h[j] as f64 * STEP);
        corner(v[j] as f64 * STEP, h[(j + 1) % m] as f64 * STEP);
    }
    out.push(out[0]);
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

/// Is every point of a's outline within `limit` of b's, as `directed` samples it?
/// The same answer, sooner: a wall of a whose two ends are both within `limit`
/// of one edge of b is so all along (the distance to a segment is convex along
/// a line), and so are its samples; it is not sampled. (A hair inside `limit`,
/// so that rounding never decides it.)
fn covered(a: &[Pt], b: &[Pt], limit: f64) -> bool {
    let lim2 = limit * limit;
    let safe = limit - 1e-9;
    let safe2 = safe * safe;
    let (mut worst, mut near) = (0.0f64, 0usize);
    for i in 0..a.len().saturating_sub(1) {
        let ([x0, y0], [x1, y1]) = (a[i], a[i + 1]);
        if safe > 0.0 {
            let both = |j: usize| edge_d2(b, j, x0, y0) <= safe2 && edge_d2(b, j, x1, y1) <= safe2;
            if both(nearest_edge(b, x0, y0)) || both(nearest_edge(b, x1, y1)) {
                continue;
            }
        }
        let (dx, dy) = (x1 - x0, y1 - y0);
        let steps = ((dx * dx + dy * dy).sqrt() / SAMPLE).ceil() as i64;
        for s in 0..steps {
            nearest(b, x0 + (dx * s as f64) / steps as f64, y0 + (dy * s as f64) / steps as f64, &mut worst, &mut near);
            if worst > lim2 {
                return false;
            }
        }
    }
    true
}

pub struct Fit {
    /// [angle, numbers…]
    pub sq: Vec<i64>,
    pub ring: Vec<Pt>,
}

struct Run {
    h: bool,
    w: f64,
    sum: f64,
}

/// A closed ring ([lon, lat], first point again last) as a square one, or None.
pub fn fit_ring(ring: &[Pt], limit: f64) -> Option<Fit> {
    let n = ring.len().checked_sub(1)?;
    if n < 4 {
        return None;
    }
    let [lon0, lat0] = ring[0];
    let kx = METRES * jsmath::cos(lat0 * PI / 180.0);
    let m: Vec<Pt> = ring.iter().map(|p| [(p[0] - lon0) * kx, (p[1] - lat0) * METRES]).collect();
    let (mut sx, mut sy) = (0.0f64, 0.0f64);
    for i in 0..n {
        let (dx, dy) = (m[i + 1][0] - m[i][0], m[i + 1][1] - m[i][1]);
        let l2 = dx * dx + dy * dy;
        if l2 == 0.0 {
            continue;
        }
        let (c2, s2, l3) = (dx * dx - dy * dy, 2.0 * dx * dy, l2 * l2.sqrt());
        sx += (c2 * c2 - s2 * s2) / l3;
        sy += (2.0 * c2 * s2) / l3;
    }
    let angle = (jsmath::round(jsmath::atan2(sy, sx) / 4.0 * 180.0 / PI) as i64).rem_euclid(90);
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
    let k = runs.len();
    if k < 4 || k % 2 == 1 {
        return None;
    }
    if !runs[0].h {
        runs.rotate_left(1);
    }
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
    let (x, y) = (pos[1], pos[0]);
    let x0 = jsmath::round((lon0 + (x * c - y * s) / kx) * FINE) as i64;
    let y0 = jsmath::round((lat0 + (x * s + y * c) / METRES) * FINE) as i64;
    let out = square_ring(x0, y0, angle, &sq[1..], FINE);
    let om: Vec<Pt> = out.iter().map(|p| [(p[0] - lon0) * kx, (p[1] - lat0) * METRES]).collect();
    // (hausdorff(m, om, limit) <= limit, the JS's test, answered sooner.)
    if covered(&m, &om, limit) && covered(&om, &m, limit) { Some(Fit { sq, ring: out }) } else { None }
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

    #[test]
    fn fits_a_turned_house() {
        let f = fit_ring(&house(), LIMIT).expect("square");
        assert_eq!(f.sq, vec![30, 12, -20]);
        assert_eq!(f.ring.len(), 5);
        let kx = METRES * jsmath::cos(43.47 * PI / 180.0);
        let to_m = |r: &[Pt]| r.iter().map(|p| [(p[0] - house()[0][0]) * kx, (p[1] - house()[0][1]) * METRES]).collect::<Vec<Pt>>();
        let err = hausdorff(&to_m(&house()), &to_m(&f.ring), LIMIT);
        assert!(err < 0.7, "{err}"); // (its first corner moved to the 1e-6° grid)
        let x0 = jsmath::round(f.ring[0][0] * FINE) as i64;
        let y0 = jsmath::round(f.ring[0][1] * FINE) as i64;
        let back = square_ring(x0, y0, 30, &f.sq[1..], FINE);
        assert_eq!(back.iter().map(|p| (p[0].to_bits(), p[1].to_bits())).collect::<Vec<_>>(), f.ring.iter().map(|p| (p[0].to_bits(), p[1].to_bits())).collect::<Vec<_>>());
    }

    #[test]
    fn not_a_triangle_nor_far() {
        let tri: Vec<Pt> = vec![[0.0, 0.0], [0.0001, 0.0], [0.0, 0.0001], [0.0, 0.0]];
        assert!(fit_ring(&tri, LIMIT).is_none());
        // An L whose bend is cut off by 3 m: square, but over 1 m from it.
        let mut h = house();
        h[3] = [(h[2][0] + h[3][0]) / 2.0, (h[2][1] + h[3][1]) / 2.0];
        assert!(fit_ring(&h, LIMIT).is_none());
    }

    #[test]
    fn hausdorff_between_corners() {
        let a: Vec<Pt> = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]];
        let b: Vec<Pt> = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [5.0, 12.0], [0.0, 10.0], [0.0, 0.0]];
        assert!((hausdorff(&a, &b, f64::INFINITY) - 2.0).abs() < 1e-9);
        assert_eq!(hausdorff(&a, &b, 1.0), f64::INFINITY);
    }

    // w1450023731, 0.6 m off square: every edge tried for the nearest (test/goblin-square.test.mjs).
    #[test]
    fn every_edge_tried_for_the_nearest() {
        let ring: Vec<Pt> = vec![[-80.54107, 43.69623], [-80.54095, 43.69614], [-80.54083, 43.69622], [-80.54099, 43.69633], [-80.5411, 43.69625], [-80.54107, 43.69623]];
        assert_eq!(fit_ring(&ring, LIMIT).expect("square").sq, vec![45, 35, -25]);
    }

    // covered's answer is hausdorff's, near the limit too: rings and the same
    // rings moved by up to 1 m each way, at random.
    #[test]
    fn covered_as_hausdorff() {
        let mut seed = 12345u64;
        let mut rnd = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / (1u64 << 53) as f64
        };
        let (mut yes, mut no) = (0, 0);
        for _ in 0..20000 {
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
            let want = hausdorff(&a, &b, LIMIT) <= LIMIT;
            let got = covered(&a, &b, LIMIT) && covered(&b, &a, LIMIT);
            if got != want {
                panic!("a {a:?}\nb {b:?}\nab {} ba {} cov {} {}", directed(&a, &b, LIMIT), directed(&b, &a, LIMIT), covered(&a, &b, LIMIT), covered(&b, &a, LIMIT));
            }
            if want { yes += 1 } else { no += 1 }
        }
        assert!(yes > 1000 && no > 1000, "{yes} {no}");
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

    // test/goblin-square.test.mjs has the same numbers: the reader's corners, and the writer's bytes.
    #[test]
    fn corners_as_js() {
        let bits: Vec<String> = square_ring(-8052000, 4347000, 30, &[12, -20], 1e5).iter().flatten().map(|v| format!("{:x}", v.to_bits())).collect();
        assert_eq!(bits, ["c0542147ae147ae1", "4045bc28f5c28f5c", "c05421484a017cec", "4045bc2a7dc2aa58", "c054214a0c1ff6e7", "4045bc29048ece95", "c05421497032f4dc", "4045bc277c8eb399", "c0542147ae147ae1", "4045bc28f5c28f5c"]);
    }

    #[test]
    fn a_square_ring_written_as_js() {
        let ring = square_ring(-8052000, 4347000, 30, &[12, -20], 1e5);
        let shed = vec![[-80.52, 43.47], [-80.51998, 43.47], [-80.51998, 43.47002], [-80.52, 43.47]];
        let r = Rec { t: 1, id: 1, tags: vec![("building".into(), "yes".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(Geom::Polygon(vec![ring, shed])), o: None, m: None, sq: Some(vec![Ring::Square(vec![30, 12, -20]), Ring::Plain]), pa: None, j: None };
        let hex: String = encode(&[&r], false).plain.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "0202086275696c64696e670379657301010002010101010000000512002102000202251e1bbff4d607f0d1920400001827000002000002");
    }

    #[test]
    fn a_fine_ring_written_as_any() {
        let shed = vec![[-80.52, 43.47], [-80.51998, 43.47], [-80.51998, 43.47003], [-80.52, 43.47]];
        let rec = |sq| Rec { t: 1, id: 1, tags: vec![("building".into(), "yes".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(Geom::Polygon(vec![shed.clone()])), o: None, m: None, sq, pa: None, j: None };
        assert_eq!(encode(&[&rec(Some(vec![Ring::Fine]))], false).plain, encode(&[&rec(None)], false).plain);
    }
}
