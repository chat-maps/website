// SPDX-License-Identifier: AGPL-3.0-only
// Kept geometry, as mapped on the tile grid (geometry.rs CELL, ~0.6 m × cos(latitude); #646:
// simplified to ~5 m before, then the ~1 m grid; buildings still squared where they fit), and
// a huge shape's coarse outline (simplified: overview, its points but its ends on a grid 16
// times coarser).

use crate::geometry::{bbox_of, cell, from_cell, grid, Geom, Pt};
use crate::jsmath::hypot;

/// A coarse outline's simplifying: within tol (degrees), and a line under min both ways
/// its ends alone. (themed.rs's huge shapes', #905.)
pub struct Overview {
    pub tol: f64,
    pub min: f64,
}

/// A point on the grid 16 cells a side (~10 m), for an overview's points but its ends.
fn coarse(p: Pt) -> Pt {
    let (x, y) = cell(&p);
    let k = |v: i64| 16 * crate::jsmath::round(v as f64 / 16.0) as i64;
    from_cell(k(x), k(y))
}

pub fn simplify(pts: &[Pt], tol: f64) -> Vec<Pt> {
    let n = pts.len();
    if n < 3 {
        return pts.to_vec();
    }
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;
    let mut stack = vec![(0usize, n - 1)];
    while let Some((a, b)) = stack.pop() {
        let [ax, ay] = pts[a];
        let dx = pts[b][0] - ax;
        let dy = pts[b][1] - ay;
        let l = hypot(dx, dy);
        let (mut best, mut bd) = (usize::MAX, tol);
        for k in a + 1..b {
            let px = pts[k][0] - ax;
            let py = pts[k][1] - ay;
            let d = if l != 0.0 { (px * dy - py * dx).abs() / l } else { hypot(px, py) };
            if d > bd {
                bd = d;
                best = k;
            }
        }
        if best != usize::MAX {
            keep[best] = true;
            stack.push((a, best));
            stack.push((best, b));
        }
    }
    (0..n).filter(|&k| keep[k]).map(|k| pts[k]).collect()
}

pub fn round(pts: &[Pt]) -> Vec<Pt> {
    let mut out: Vec<Pt> = Vec::with_capacity(pts.len());
    for &[x, y] in pts {
        let p = grid([x, y]);
        if out.last().map_or(true, |l| l[0] != p[0] || l[1] != p[1]) {
            out.push(p);
        }
    }
    out
}

/// A line or ring as kept: every point on the grid, none simplified away (#646).
pub fn lossy(pts: &[Pt], _ring: bool) -> Vec<Pt> {
    round(pts)
}

pub fn lossy_geometry(g: &Geom) -> Geom {
    match g {
        Geom::Point(p) => Geom::Point(grid(*p)),
        Geom::MultiPoint(ps) => Geom::MultiPoint(ps.iter().map(|&p| grid(p)).collect()),
        Geom::LineString(ps) => Geom::LineString(lossy(ps, false)),
        Geom::MultiLineString(ls) => Geom::MultiLineString(ls.iter().map(|l| lossy(l, false)).collect()),
        Geom::Polygon(rs) => Geom::Polygon(rs.iter().map(|r| lossy(r, true)).collect()),
        Geom::MultiPolygon(ps) => Geom::MultiPolygon(ps.iter().map(|p| p.iter().map(|r| lossy(r, true)).collect()).collect()),
        Geom::GeometryCollection(gs) => Geom::GeometryCollection(gs.iter().map(lossy_geometry).collect()),
    }
}

/// The coarse outline, or None when it would be a dot anyway.
pub fn overview(g: &Geom, o: &Overview) -> Option<Geom> {
    let [w, s, e, n] = bbox_of(g);
    if e - w < o.min && n - s < o.min {
        let Geom::LineString(c) = g else { return None };
        let (a, b) = (grid(c[0]), grid(c[c.len() - 1]));
        return if a[0] == b[0] && a[1] == b[1] { None } else { Some(Geom::LineString(vec![a, b])) };
    }
    // (small: a ring smaller than tol, a dot, kept whole: only when every ring of the shape is
    // one, so that it has an outline still. Else dropped, #950: a forest's thousand holes, a
    // country's islets, under a pixel wherever the outline is drawn.)
    let line = |pts: &[Pt], ring: bool, small: bool| -> Option<Vec<Pt>> {
        let sp = simplify(pts, o.tol);
        let mut out: Vec<Pt> = Vec::new();
        for (i, &[x, y]) in sp.iter().enumerate() {
            let end = i == 0 || i == sp.len() - 1;
            let p = if end { grid([x, y]) } else { coarse([x, y]) };
            if out.last().map_or(true, |l| l[0] != p[0] || l[1] != p[1]) {
                out.push(p);
            }
        }
        if !ring || out.len() >= 4 {
            return Some(out);
        }
        if !small {
            return None;
        }
        let full = round(pts);
        if full.len() >= 4 { Some(full) } else { None }
    };
    let rings = |rs: &Vec<Vec<Pt>>, small: bool| -> Option<Vec<Vec<Pt>>> {
        let out: Vec<Option<Vec<Pt>>> = rs.iter().map(|r| line(r, true, small)).collect();
        if out[0].is_some() { Some(out.into_iter().flatten().collect()) } else { None }
    };
    match g {
        Geom::LineString(c) => Some(Geom::LineString(line(c, false, false).unwrap())),
        Geom::MultiLineString(ls) => Some(Geom::MultiLineString(ls.iter().map(|l| line(l, false, false).unwrap()).collect())),
        Geom::Polygon(rs) => rings(rs, false).or_else(|| rings(rs, true)).map(Geom::Polygon),
        Geom::MultiPolygon(ps) => {
            let mut kept: Vec<Vec<Vec<Pt>>> = ps.iter().filter_map(|p| rings(p, false)).collect();
            if kept.is_empty() {
                kept = ps.iter().filter_map(|p| rings(p, true)).collect();
            }
            if kept.is_empty() { None } else { Some(Geom::MultiPolygon(kept)) }
        }
        Geom::GeometryCollection(gs) => {
            let gs: Vec<Geom> = gs.iter().filter_map(|g| overview(g, o)).collect();
            if gs.is_empty() { None } else { Some(Geom::GeometryCollection(gs)) }
        }
        _ => None,
    }
}

#[cfg(test)]
mod overview_tests {
    use super::{overview, Overview};
    use crate::geometry::Geom;
    // A ring round (x, y), r degrees across, of n points.
    fn ring(x: f64, y: f64, r: f64, n: usize) -> Vec<[f64; 2]> {
        (0..=n).map(|i| { let a = (i % n) as f64 / n as f64 * std::f64::consts::TAU; [x + r * a.cos(), y + r * a.sin()] }).collect()
    }
    fn rings(g: &Geom) -> Vec<usize> {
        match g {
            Geom::Polygon(rs) => vec![rs.len()],
            Geom::MultiPolygon(ps) => ps.iter().map(|p| p.len()).collect(),
            _ => vec![],
        }
    }
    #[test]
    fn rings_smaller_than_its_error_dropped_but_a_shape_keeps_one() {
        let o = Overview { tol: 0.0026, min: 0.0 };
        // A lake, 0.2° across, with a 10 m hole and a 1 km one; and a 10 m islet beside it.
        let lake = vec![ring(0.0, 0.0, 0.1, 400), ring(0.02, 0.0, 0.00005, 12), ring(-0.02, 0.0, 0.005, 40)];
        let g = Geom::MultiPolygon(vec![lake.clone(), vec![ring(0.3, 0.0, 0.00005, 12)]]);
        assert_eq!(rings(&overview(&g, &o).unwrap()), vec![2], "the small hole and the islet dropped; the big hole kept");
        // A shape every ring of which is small: its ring kept whole, as before, so it has an outline.
        let tiny = Geom::Polygon(vec![ring(0.0, 0.0, 0.00005, 12)]);
        assert_eq!(rings(&overview(&tiny, &o).unwrap()), vec![1]);
    }
}
