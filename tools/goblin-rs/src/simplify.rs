// SPDX-License-Identifier: AGPL-3.0-only
// A region's or country's ring simplified (Douglas-Peucker), for the name index
// (names.rs), and how far it may be from the ring.

use crate::geometry::Pt;
use crate::jsmath;

const M: f64 = 111320.0;

/// Metres from p to the segment a-b, longitude scaled by k (cos of the latitude).
fn segment_metres(p: &Pt, a: &Pt, b: &Pt, k: f64) -> f64 {
    let (ax, ay, bx, by) = ((a[0] - p[0]) * k, a[1] - p[1], (b[0] - p[0]) * k, b[1] - p[1]);
    let (dx, dy) = (bx - ax, by - ay);
    let len = dx * dx + dy * dy;
    let s = if len != 0.0 { 0f64.max(1f64.min(-(ax * dx + ay * dy) / len)) } else { 0.0 };
    let (x, y) = (ax + s * dx, ay + s * dy);
    (x * x + y * y).sqrt() * M
}

/// A ring simplified to `tol` metres: (ring, its error in metres).
pub(crate) fn ring(r: &[Pt], tol: f64) -> (Vec<Pt>, f64) {
    let n = r.len();
    let k = jsmath::cos((r[0][1] * std::f64::consts::PI) / 180.0);
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;
    let mut stack = vec![(0usize, n - 1)];
    while let Some((i, j)) = stack.pop() {
        let (mut far, mut most) = (usize::MAX, 0.0);
        for x in i + 1..j {
            let d = segment_metres(&r[x], &r[i], &r[j], k);
            if d > most {
                most = d;
                far = x;
            }
        }
        if far != usize::MAX && (most > tol || (i == 0 && j == n - 1)) {
            keep[far] = true;
            stack.push((i, far));
            stack.push((far, j));
        }
    }
    let mut at: Vec<usize> = (0..n).filter(|&i| keep[i]).collect();
    if at.len() < 4 {
        at = Vec::new();
        for i in [0, n / 3, (2 * n) / 3, n - 1] {
            if !at.contains(&i) {
                at.push(i);
            }
        }
    }
    let mut err: f64 = 0.0;
    for a in 1..at.len() {
        for x in at[a - 1] + 1..at[a] {
            err = err.max(segment_metres(&r[x], &r[at[a - 1]], &r[at[a]], k));
        }
    }
    (at.iter().map(|&i| r[i]).collect(), err)
}
