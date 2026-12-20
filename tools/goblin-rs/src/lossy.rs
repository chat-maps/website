// SPDX-License-Identifier: AGPL-3.0-only
// Kept geometry, as mapped on the ~1 m grid (#646: simplified to ~5 m before; buildings still squared where they fit), and the
// coarse low-zoom outline (simplified: overview).

use crate::geometry::{bbox_of, r4, r5, Geom, Pt};
use crate::jsmath::hypot;

pub struct Overview {
    pub on: bool,
    pub tol: f64,
    pub min: f64,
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
        let p = [r5(x), r5(y)];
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
        Geom::Point(p) => Geom::Point([r5(p[0]), r5(p[1])]),
        Geom::MultiPoint(ps) => Geom::MultiPoint(ps.iter().map(|p| [r5(p[0]), r5(p[1])]).collect()),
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
        let a = [r5(c[0][0]), r5(c[0][1])];
        let b = [r5(c[c.len() - 1][0]), r5(c[c.len() - 1][1])];
        return if a[0] == b[0] && a[1] == b[1] { None } else { Some(Geom::LineString(vec![a, b])) };
    }
    let line = |pts: &[Pt], ring: bool| -> Option<Vec<Pt>> {
        let sp = simplify(pts, o.tol);
        let mut out: Vec<Pt> = Vec::new();
        for (i, &[x, y]) in sp.iter().enumerate() {
            let end = i == 0 || i == sp.len() - 1;
            let p = if end { [r5(x), r5(y)] } else { [r4(x), r4(y)] };
            if out.last().map_or(true, |l| l[0] != p[0] || l[1] != p[1]) {
                out.push(p);
            }
        }
        if !ring || out.len() >= 4 {
            return Some(out);
        }
        let full = round(pts);
        if full.len() >= 4 { Some(full) } else { None }
    };
    let rings = |rs: &Vec<Vec<Pt>>| -> Option<Vec<Vec<Pt>>> {
        let out: Vec<Option<Vec<Pt>>> = rs.iter().map(|r| line(r, true)).collect();
        if out[0].is_some() { Some(out.into_iter().flatten().collect()) } else { None }
    };
    match g {
        Geom::LineString(c) => Some(Geom::LineString(line(c, false).unwrap())),
        Geom::MultiLineString(ls) => Some(Geom::MultiLineString(ls.iter().map(|l| line(l, false).unwrap()).collect())),
        Geom::Polygon(rs) => rings(rs).map(Geom::Polygon),
        Geom::MultiPolygon(ps) => {
            let ps: Vec<Vec<Vec<Pt>>> = ps.iter().filter_map(rings).collect();
            if ps.is_empty() { None } else { Some(Geom::MultiPolygon(ps)) }
        }
        Geom::GeometryCollection(gs) => {
            let gs: Vec<Geom> = gs.iter().filter_map(|g| overview(g, o)).collect();
            if gs.is_empty() { None } else { Some(Geom::GeometryCollection(gs)) }
        }
        _ => None,
    }
}
