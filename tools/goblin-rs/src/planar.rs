// SPDX-License-Identifier: AGPL-3.0-only
// Planar geometry in z14 tile units (x east, y south; tile (x, y) is the unit
// square at x, y): which tiles a feature is in, with Planetiler's buffer, how
// much of it is inside each, and the label points the OpenMapTiles layers use
// (GEOS's centroid and interior point, as shapely has them).

use rustc_hash::FxHashMap;

pub type P = [f64; 2];
/// Rings, closed (first point repeated), the outer one first.
pub type Poly = Vec<Vec<P>>;

#[derive(Clone, Debug)]
pub enum Shape {
    Point(P),
    Line(Vec<P>),
    Area(Vec<Poly>),
}

/// The tiles allowed (a box of tile columns and rows, inclusive), and a test
/// for each (the coverage boxes).
pub struct Window<'a> {
    pub x0: i64,
    pub y0: i64,
    pub x1: i64,
    pub y1: i64,
    pub keep: &'a dyn Fn(i64, i64) -> bool,
}

impl Window<'_> {
    fn range(&self, lo: f64, hi: f64, b: f64, x: bool) -> (i64, i64) {
        let (a0, a1) = if x { (self.x0, self.x1) } else { (self.y0, self.y1) };
        (((lo - b).floor() as i64).max(a0), ((hi + b).floor() as i64).min(a1))
    }
}

pub fn bounds(s: &Shape) -> [f64; 4] {
    let mut b = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    let mut add = |p: &P| {
        b[0] = b[0].min(p[0]);
        b[1] = b[1].min(p[1]);
        b[2] = b[2].max(p[0]);
        b[3] = b[3].max(p[1]);
    };
    match s {
        Shape::Point(p) => add(p),
        Shape::Line(l) => l.iter().for_each(&mut add),
        Shape::Area(ps) => ps.iter().flatten().flatten().for_each(&mut add),
    }
    b
}

/// Does segment p-q meet the closed box [x0, x1] x [y0, y1]? (Liang-Barsky)
/// With the length of it inside.
fn clip_segment(p: P, q: P, x0: f64, y0: f64, x1: f64, y1: f64) -> Option<f64> {
    let (dx, dy) = (q[0] - p[0], q[1] - p[1]);
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    for (pp, qq) in [(-dx, p[0] - x0), (dx, x1 - p[0]), (-dy, p[1] - y0), (dy, y1 - p[1])] {
        if pp == 0.0 {
            if qq < 0.0 {
                return None;
            }
        } else {
            let r = qq / pp;
            if pp < 0.0 {
                if r > t1 {
                    return None;
                }
                t0 = t0.max(r);
            } else {
                if r < t0 {
                    return None;
                }
                t1 = t1.min(r);
            }
        }
    }
    Some((t1 - t0) * (dx * dx + dy * dy).sqrt())
}

/// A tile a feature is in: how much of it (length or area, in tile units) is
/// inside the tile itself, not counting the buffer.
pub type Cover = FxHashMap<(i64, i64), f64>;

fn cover_segments(rings: &[&[P]], b: f64, w: &Window, out: &mut Cover, length: bool) {
    for ring in rings {
        for s in ring.windows(2) {
            let (p, q) = (s[0], s[1]);
            let (tx0, tx1) = w.range(p[0].min(q[0]), p[0].max(q[0]), b, true);
            let (ty0, ty1) = w.range(p[1].min(q[1]), p[1].max(q[1]), b, false);
            for ty in ty0..=ty1 {
                for tx in tx0..=tx1 {
                    let (fx, fy) = (tx as f64, ty as f64);
                    if clip_segment(p, q, fx - b, fy - b, fx + 1.0 + b, fy + 1.0 + b).is_none() || !(w.keep)(tx, ty) {
                        continue;
                    }
                    let inside = if length { clip_segment(p, q, fx, fy, fx + 1.0, fy + 1.0).unwrap_or(0.0) } else { 0.0 };
                    *out.entry((tx, ty)).or_insert(0.0) += inside;
                }
            }
        }
    }
}

/// Signed area (positive: clockwise on screen, y down).
pub fn ring_area(r: &[P]) -> f64 {
    let mut s = 0.0;
    for w in r.windows(2) {
        s += w[0][0] * w[1][1] - w[1][0] * w[0][1];
    }
    s / 2.0
}

/// A ring cut to the box (Sutherland-Hodgman): its area inside.
fn clipped_area(ring: &[P], x0: f64, y0: f64, x1: f64, y1: f64) -> f64 {
    let mut pts: Vec<P> = ring[..ring.len().saturating_sub(1)].to_vec();
    for edge in 0..4 {
        if pts.is_empty() {
            return 0.0;
        }
        let inside = |p: &P| match edge {
            0 => p[0] >= x0,
            1 => p[0] <= x1,
            2 => p[1] >= y0,
            _ => p[1] <= y1,
        };
        let cut = |a: &P, b: &P| -> P {
            match edge {
                0 | 1 => {
                    let x = if edge == 0 { x0 } else { x1 };
                    [x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])]
                }
                _ => {
                    let y = if edge == 2 { y0 } else { y1 };
                    [a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]), y]
                }
            }
        };
        let mut out = Vec::with_capacity(pts.len() + 4);
        for i in 0..pts.len() {
            let (a, b) = (pts[(i + pts.len() - 1) % pts.len()], pts[i]);
            match (inside(&a), inside(&b)) {
                (true, true) => out.push(b),
                (true, false) => out.push(cut(&a, &b)),
                (false, true) => {
                    out.push(cut(&a, &b));
                    out.push(b);
                }
                (false, false) => {}
            }
        }
        pts = out;
    }
    if pts.len() < 3 {
        return 0.0;
    }
    pts.push(pts[0]);
    ring_area(&pts).abs()
}

fn point_in_rings(p: P, rings: &[Vec<P>]) -> bool {
    let mut inside = false;
    for r in rings {
        for w in r.windows(2) {
            let (a, b) = (w[0], w[1]);
            if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
                inside = !inside;
            }
        }
    }
    inside
}

/// The tiles of the window a shape meets, its buffer b (tile units) around
/// each; with how much of it is inside each tile (length, area, or for a point
/// 1 in the tile it's in). area: measure areas (else 0).
pub fn cover(s: &Shape, b: f64, w: &Window, area: bool) -> Cover {
    let mut out = Cover::default();
    match s {
        Shape::Point(p) => {
            let (tx0, tx1) = w.range(p[0], p[0], b, true);
            let (ty0, ty1) = w.range(p[1], p[1], b, false);
            for ty in ty0..=ty1 {
                for tx in tx0..=tx1 {
                    if (w.keep)(tx, ty) {
                        let home = tx == p[0].floor() as i64 && ty == p[1].floor() as i64;
                        out.insert((tx, ty), if home { 1.0 } else { 0.0 });
                    }
                }
            }
        }
        Shape::Line(l) => cover_segments(&[l.as_slice()], b, w, &mut out, true),
        Shape::Area(polys) => {
            for poly in polys {
                let rings: Vec<&[P]> = poly.iter().map(|r| r.as_slice()).collect();
                let mut edges = Cover::default();
                cover_segments(&rings, b, w, &mut edges, false);
                // Tiles no edge comes near are all in or all out: test their middles.
                let bb = bounds(&Shape::Area(vec![poly.clone()]));
                let (tx0, tx1) = w.range(bb[0], bb[2], 0.0, true);
                let (ty0, ty1) = w.range(bb[1], bb[3], 0.0, false);
                for ty in ty0..=ty1 {
                    let y = ty as f64 + 0.5;
                    let mut xs: Vec<f64> = Vec::new();
                    for r in poly {
                        for s in r.windows(2) {
                            let (a, c) = (s[0], s[1]);
                            if (a[1] > y) != (c[1] > y) {
                                xs.push(a[0] + (y - a[1]) * (c[0] - a[0]) / (c[1] - a[1]));
                            }
                        }
                    }
                    xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
                    for pair in xs.chunks_exact(2) {
                        let (a0, a1) = (((pair[0] - 0.5).ceil() as i64).max(tx0), ((pair[1] - 0.5).floor() as i64).min(tx1));
                        for tx in a0..=a1 {
                            if !edges.contains_key(&(tx, ty)) && (w.keep)(tx, ty) {
                                *out.entry((tx, ty)).or_insert(0.0) += 1.0;
                            }
                        }
                    }
                }
                for (&(tx, ty), _) in &edges {
                    let (fx, fy) = (tx as f64, ty as f64);
                    let a = if area {
                        let mut a = clipped_area(&poly[0], fx, fy, fx + 1.0, fy + 1.0);
                        for h in &poly[1..] {
                            a -= clipped_area(h, fx, fy, fx + 1.0, fy + 1.0);
                        }
                        a.max(0.0)
                    } else {
                        0.0
                    };
                    *out.entry((tx, ty)).or_insert(0.0) += a;
                }
            }
        }
    }
    out
}

/// GEOS's centroid: of the areas, else of the lines, else the point.
pub fn centroid(s: &Shape) -> Option<P> {
    match s {
        Shape::Point(p) => Some(*p),
        Shape::Line(l) => {
            let (mut sx, mut sy, mut len) = (0.0, 0.0, 0.0);
            for w in l.windows(2) {
                let d = ((w[1][0] - w[0][0]).powi(2) + (w[1][1] - w[0][1]).powi(2)).sqrt();
                sx += d * (w[0][0] + w[1][0]) / 2.0;
                sy += d * (w[0][1] + w[1][1]) / 2.0;
                len += d;
            }
            if len > 0.0 { Some([sx / len, sy / len]) } else { l.first().copied() }
        }
        Shape::Area(polys) => {
            let base = *polys.first()?.first()?.first()?;
            let (mut cx, mut cy, mut total) = (0.0, 0.0, 0.0);
            for poly in polys {
                for (n, r) in poly.iter().enumerate() {
                    let sign = if n == 0 { 1.0 } else { -1.0 };
                    let a = ring_area(r);
                    let orient = if a < 0.0 { -1.0 } else { 1.0 };
                    for w in r.windows(2) {
                        let (p, q) = (w[0], w[1]);
                        let t = ((p[0] - base[0]) * (q[1] - base[1]) - (q[0] - base[0]) * (p[1] - base[1])) / 2.0 * orient * sign;
                        cx += t * (base[0] + p[0] + q[0]) / 3.0;
                        cy += t * (base[1] + p[1] + q[1]) / 3.0;
                        total += t;
                    }
                }
            }
            if total != 0.0 { Some([cx / total, cy / total]) } else { Some(base) }
        }
    }
}

fn hull_area(pts: &[P]) -> f64 {
    let mut p: Vec<P> = pts.to_vec();
    p.sort_by(|a, b| a.partial_cmp(b).unwrap());
    p.dedup();
    if p.len() < 3 {
        return 0.0;
    }
    let cross = |o: P, a: P, b: P| (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    let mut h: Vec<P> = Vec::with_capacity(2 * p.len());
    for pass in 0..2 {
        let start = h.len();
        let it: Box<dyn Iterator<Item = &P>> = if pass == 0 { Box::new(p.iter()) } else { Box::new(p.iter().rev()) };
        for &q in it {
            while h.len() >= start + 2 && cross(h[h.len() - 2], h[h.len() - 1], q) <= 0.0 {
                h.pop();
            }
            h.push(q);
        }
        h.pop();
    }
    h.push(h[0]);
    ring_area(&h).abs()
}

/// GEOS InteriorPointArea: the middle of the widest stretch inside, on a scan
/// line between vertex rows near the middle of each polygon.
pub fn interior_point(polys: &[Poly]) -> Option<P> {
    let mut best: Option<P> = None;
    let mut max_width = -1.0;
    for poly in polys {
        let Some(first) = poly.first().and_then(|r| r.first()) else { continue };
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in &poly[0] {
            lo = lo.min(p[1]);
            hi = hi.max(p[1]);
        }
        let centre = (lo + hi) / 2.0;
        for r in poly {
            for p in r {
                let y = p[1];
                if y <= centre {
                    if y > lo {
                        lo = y;
                    }
                } else if y < hi {
                    hi = y;
                }
            }
        }
        let scan = (lo + hi) / 2.0;
        let mut xs: Vec<f64> = Vec::new();
        for r in poly {
            for w in r.windows(2) {
                let (p0, p1) = (w[0], w[1]);
                if (p0[1] > scan && p1[1] > scan) || (p0[1] < scan && p1[1] < scan) {
                    continue;
                }
                if p0[1] == p1[1] || (p0[1] == scan && p1[1] < scan) || (p1[1] == scan && p0[1] < scan) {
                    continue;
                }
                let x = if p0[0] == p1[0] { p0[0] } else { p0[0] + (scan - p0[1]) / ((p1[1] - p0[1]) / (p1[0] - p0[0])) };
                xs.push(x);
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let (mut pt, mut width) = (*first, 0.0);
        for pair in xs.chunks_exact(2) {
            if pair[1] - pair[0] > width {
                width = pair[1] - pair[0];
                pt = [(pair[0] + pair[1]) / 2.0, scan];
            }
        }
        if width > max_width {
            max_width = width;
            best = Some(pt);
        }
    }
    best
}

/// shapely's point_on_surface.
pub fn point_on_surface(s: &Shape) -> Option<P> {
    match s {
        Shape::Point(p) => Some(*p),
        Shape::Area(polys) => interior_point(polys),
        Shape::Line(l) => l.get(l.len() / 2).copied(),
    }
}

/// The centroid of a convex polygon without holes, else a point on the surface.
/// single: one polygon from a way (a relation's is a multipolygon).
pub fn centroid_if_convex(s: &Shape, single: bool) -> Option<P> {
    if let Shape::Area(polys) = s {
        if single && polys.len() == 1 && polys[0].len() == 1 {
            let h = hull_area(&polys[0][0]);
            if h > 0.0 && (h - ring_area(&polys[0][0]).abs()).abs() <= 1e-9 * h {
                return centroid(s);
            }
        }
    }
    point_on_surface(s)
}

fn segments_cross(a: P, b: P, c: P, d: P) -> bool {
    let o = |p: P, q: P, r: P| {
        let v = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        if v > 0.0 { 1 } else if v < 0.0 { -1 } else { 0 }
    };
    let on = |p: P, q: P, r: P| r[0] >= p[0].min(q[0]) && r[0] <= p[0].max(q[0]) && r[1] >= p[1].min(q[1]) && r[1] <= p[1].max(q[1]);
    let (o1, o2, o3, o4) = (o(a, b, c), o(a, b, d), o(c, d, a), o(c, d, b));
    (o1 != o2 && o3 != o4) || (o1 == 0 && on(a, b, c)) || (o2 == 0 && on(a, b, d)) || (o3 == 0 && on(c, d, a)) || (o4 == 0 && on(c, d, b))
}

/// Do two areas meet (touching counts)?
pub fn areas_intersect(a: &[Poly], b: &[Poly]) -> bool {
    let (ba, bb) = (bounds(&Shape::Area(a.to_vec())), bounds(&Shape::Area(b.to_vec())));
    if ba[0] > bb[2] || bb[0] > ba[2] || ba[1] > bb[3] || bb[1] > ba[3] {
        return false;
    }
    for pa in a {
        for pb in b {
            for ra in pa {
                for rb in pb {
                    for e in ra.windows(2) {
                        for f in rb.windows(2) {
                            if segments_cross(e[0], e[1], f[0], f[1]) {
                                return true;
                            }
                        }
                    }
                }
            }
            if point_in_rings(pb[0][0], pa) || point_in_rings(pa[0][0], pb) {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all() -> Window<'static> {
        Window { x0: -100, y0: -100, x1: 100, y1: 100, keep: &|_, _| true }
    }
    fn square(x: f64, y: f64, s: f64) -> Poly {
        vec![vec![[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]]
    }

    #[test]
    fn line_tiles_and_lengths() {
        let c = cover(&Shape::Line(vec![[0.5, 0.5], [2.5, 0.5]]), 4.0 / 256.0, &all(), true);
        let mut k: Vec<_> = c.keys().copied().collect();
        k.sort();
        assert_eq!(k, [(0, 0), (1, 0), (2, 0)]);
        assert!((c[&(1, 0)] - 1.0).abs() < 1e-12 && (c[&(0, 0)] - 0.5).abs() < 1e-12);
        // In the next tile's buffer only: there, with nothing inside.
        let c = cover(&Shape::Line(vec![[0.5, 0.5], [0.99, 0.5]]), 4.0 / 256.0, &all(), true);
        assert_eq!(c.get(&(1, 0)), Some(&0.0));
        let w = Window { keep: &|x, _| x != 1, ..all() };
        assert!(!cover(&Shape::Line(vec![[0.5, 0.5], [0.99, 0.5]]), 4.0 / 256.0, &w, true).contains_key(&(1, 0)));
    }

    #[test]
    fn area_tiles() {
        // A 3x3-tile square with a hole over the middle tile.
        let mut p = square(0.001, 0.001, 2.998);
        p.push(vec![[1.0, 1.0], [1.0, 2.0], [2.0, 2.0], [2.0, 1.0], [1.0, 1.0]]);
        let c = cover(&Shape::Area(vec![p]), 0.0, &all(), true);
        assert_eq!(c.len(), 9);
        assert!((c[&(0, 0)] - 0.999f64.powi(2)).abs() < 1e-9);
        assert!(c[&(1, 1)].abs() < 1e-12);
        // An interior tile far from edges is found by its middle.
        let c = cover(&Shape::Area(vec![square(0.0, 0.0, 5.0)]), 0.01, &all(), true);
        assert_eq!(c[&(2, 2)], 1.0);
        assert!(c.contains_key(&(5, 2)) && !c.contains_key(&(6, 2)));
    }

    #[test]
    fn label_points() {
        let s = Shape::Area(vec![square(0.0, 0.0, 2.0)]);
        assert_eq!(centroid_if_convex(&s, true), Some([1.0, 1.0]));
        // An L: not convex, so a point inside it on a scan line.
        let l = vec![vec![[0.0, 0.0], [3.0, 0.0], [3.0, 1.0], [1.0, 1.0], [1.0, 3.0], [0.0, 3.0], [0.0, 0.0]]];
        let p = centroid_if_convex(&Shape::Area(vec![l.clone()]), true).unwrap();
        assert!(point_in_rings(p, &l));
        assert!(areas_intersect(&[square(0.0, 0.0, 1.0)], &[square(1.0, 0.0, 1.0)]), "touching");
        assert!(!areas_intersect(&[square(0.0, 0.0, 1.0)], &[square(1.5, 0.0, 1.0)]));
        assert!(areas_intersect(&[square(0.0, 0.0, 3.0)], &[square(1.0, 1.0, 0.5)]), "inside");
    }
}
