// SPDX-License-Identifier: AGPL-3.0-only
// A plain building's point inside it, for the map to find its outline in the basemap's
// z14 tiles (issue #227): tools/goblin/tilepoint.mjs, number for number. There's the why.

use crate::geometry::Pt;
use crate::jsmath;
use std::f64::consts::PI;

const Q: f64 = 1e5;
const METRES: f64 = 111195.0;
pub const MIN_WALL: f64 = 0.75;
const K: f64 = 16384.0; // 2^14
const AROUND: [(f64, f64); 9] = [(0.0, 0.0), (2.0, 0.0), (-2.0, 0.0), (0.0, 2.0), (0.0, -2.0), (2.0, 2.0), (-2.0, 2.0), (2.0, -2.0), (-2.0, -2.0)];

fn snap(v: f64) -> f64 {
    2.0 * jsmath::round(jsmath::round(v * Q) / 2.0)
}

fn tile_x(lon: f64) -> f64 {
    (((lon + 180.0) / 360.0) * K).floor()
}

fn edge(y: f64) -> f64 {
    let v = PI * (1.0 - (2.0 * y) / K);
    (jsmath::atan((jsmath::exp(v) - jsmath::exp(-v)) / 2.0) * 180.0) / PI
}

fn tile_y(lat: f64) -> f64 {
    // (A first guess, then the edges decide.)
    let mut y = (((1.0 - (PI / 4.0 + (lat * PI) / 360.0).tan().ln() / PI) / 2.0) * K).floor();
    while y > 0.0 && lat > edge(y) {
        y -= 1.0;
    }
    while y < K - 1.0 && lat <= edge(y + 1.0) {
        y += 1.0;
    }
    y
}

fn inside(p: Pt, ring: &[Pt]) -> bool {
    let [x, y] = p;
    let mut c = false;
    for i in 1..ring.len() {
        let ([x1, y1], [x2, y2]) = (ring[i - 1], ring[i]);
        if (y1 > y) != (y2 > y) && x < x1 + ((y - y1) * (x2 - x1)) / (y2 - y1) {
            c = !c;
        }
    }
    c
}

fn wall(p: Pt, ring: &[Pt]) -> f64 {
    let [x, y] = p;
    let kx = METRES * jsmath::cos((y * PI) / 180.0);
    let mut best = f64::INFINITY;
    for i in 1..ring.len() {
        let (ax, ay) = ((ring[i - 1][0] - x) * kx, (ring[i - 1][1] - y) * METRES);
        let (bx, by) = ((ring[i][0] - x) * kx, (ring[i][1] - y) * METRES);
        let (dx, dy) = (bx - ax, by - ay);
        let l = dx * dx + dy * dy;
        let t = if l > 0.0 { (-(ax * dx + ay * dy) / l).max(0.0).min(1.0) } else { 0.0 };
        let (px, py) = (ax + t * dx, ay + t * dy);
        let d = px * px + py * py;
        if d < best {
            best = d;
        }
    }
    best.sqrt()
}

/// The point and size (tilepoint.mjs), or None: keep the shape.
pub fn tile_point(ring: &[Pt], label: Pt) -> Option<(Pt, u32)> {
    if ring.len() < 4 {
        return None;
    }
    let (mut w, mut s, mut e, mut n) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in ring {
        if x < w {
            w = x;
        }
        if x > e {
            e = x;
        }
        if y < s {
            s = y;
        }
        if y > n {
            n = y;
        }
    }
    let (x0, y0) = (snap(label[0]), snap(label[1]));
    for (dx, dy) in AROUND {
        let p = [(x0 + dx) / Q, (y0 + dy) / Q];
        if !inside(p, ring) || wall(p, ring) < MIN_WALL {
            continue;
        }
        let (tx, ty) = (tile_x(p[0]), tile_y(p[1]));
        if tile_x(w) != tx || tile_x(e) != tx || tile_y(n) != ty || tile_y(s) != ty {
            return None;
        }
        let side = ((e - w) * METRES * jsmath::cos((p[1] * PI) / 180.0)).max((n - s) * METRES);
        let (mut size, mut m) = (0, 1.0);
        while m < side {
            m *= 2.0;
            size += 1;
        }
        return Some((p, size));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    // The same as test/goblin-tilepoint.test.mjs gets from tilepoint.mjs.
    #[test]
    fn a_house_a_sliver_and_a_tile_edge() {
        let house = [[-80.54107, 43.69623], [-80.54095, 43.69614], [-80.54083, 43.69622], [-80.54099, 43.69633], [-80.5411, 43.69625], [-80.54107, 43.69623]];
        assert_eq!(tile_point(&house, [-80.54097, 43.69623]), Some(([-80.54096, 43.69624], 5)));
        // 1.1 m wide: no point 0.75 m from both walls.
        let sliver = [[0.0, 0.0], [0.00001, 0.0], [0.00001, 0.001], [0.0, 0.001], [0.0, 0.0]];
        assert_eq!(tile_point(&sliver, [0.000005, 0.0005]), None);
        // Across x = 0, a z14 tile edge.
        let across = [[-0.0002, 0.0], [0.0002, 0.0], [0.0002, 0.0002], [-0.0002, 0.0002], [-0.0002, 0.0]];
        assert_eq!(tile_point(&across, [0.0, 0.0001]), None);
        // An L whose label point is on its bottom wall: the grid point two units north.
        let l = [[0.01, 0.01], [0.0103, 0.01], [0.0103, 0.0101], [0.0101, 0.0101], [0.0101, 0.0103], [0.01, 0.0103], [0.01, 0.01]];
        assert_eq!(tile_point(&l, [0.01015, 0.010005]), Some(([0.01016, 0.01002], 6)));
    }

    // Tile rows by their edges, as V8 has them (node: tilepoint.mjs tileY).
    #[test]
    fn rows_by_their_edges() {
        let e = edge(5917.0);
        assert_eq!(e.to_bits(), 44.63739123445585f64.to_bits());
        assert_eq!(tile_y(e), 5917.0);
        assert_eq!(tile_y(e + 1e-12), 5916.0);
        assert_eq!(tile_y(43.4723), 5990.0);
    }
}
