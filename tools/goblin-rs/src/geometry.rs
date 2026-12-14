// SPDX-License-Identifier: AGPL-3.0-only
// GeoDesk coordinates to lon/lat geometry (js/gob/geometry.js), and the build's
// label points and boxes (tools/goblin/build.mjs). Float steps in the JS's order.

use crate::jsmath;
use crate::mercator::{lat_from_y, lon_from_x};

pub type Pt = [f64; 2];

#[derive(Clone, Debug)]
pub enum Geom {
    Point(Pt),
    MultiPoint(Vec<Pt>),
    LineString(Vec<Pt>),
    MultiLineString(Vec<Vec<Pt>>),
    Polygon(Vec<Vec<Pt>>),
    MultiPolygon(Vec<Vec<Vec<Pt>>>),
    GeometryCollection(Vec<Geom>),
}

pub fn round7(v: f64) -> f64 {
    jsmath::round(v * 1e7) / 1e7
}
pub fn r5(v: f64) -> f64 {
    jsmath::round(v * 1e5) / 1e5
}
pub fn r4(v: f64) -> f64 {
    jsmath::round(v * 1e4) / 1e4
}

pub fn to_lon_lat(x: f64, y: f64) -> Pt {
    [round7(lon_from_x(x)), round7(lat_from_y(y))]
}

pub fn point_geometry(x: f64, y: f64) -> Geom {
    Geom::Point(to_lon_lat(x, y))
}

fn line_coords(c: &[f64]) -> Vec<Pt> {
    c.chunks_exact(2).map(|p| to_lon_lat(p[0], p[1])).collect()
}

pub fn is_closed(c: &[f64]) -> bool {
    c.len() >= 8 && c[0] == c[c.len() - 2] && c[1] == c[c.len() - 1]
}

/// GeoDesk stores area ways without the repeated closing vertex.
pub fn way_coords(c: Vec<f64>, area: bool) -> Vec<f64> {
    if !area || c.len() < 6 || is_closed(&c) {
        return c;
    }
    let mut out = c;
    out.push(out[0]);
    out.push(out[1]);
    out
}

pub fn way_geometry(coords: Vec<f64>, area: bool) -> Geom {
    let c = way_coords(coords, area);
    if area && is_closed(&c) {
        return Geom::Polygon(vec![orient(line_coords(&c), true)]);
    }
    Geom::LineString(line_coords(&c))
}

/// RFC 7946: exterior rings counterclockwise, holes clockwise.
pub fn orient(mut ring: Vec<Pt>, ccw: bool) -> Vec<Pt> {
    let mut s = 0.0;
    for i in 0..ring.len().saturating_sub(1) {
        s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    if (s > 0.0) != ccw {
        ring.reverse();
    }
    ring
}

/// Every point, in the order of build.mjs allPoints.
pub fn all_points(g: &Geom, out: &mut Vec<Pt>) {
    match g {
        Geom::Point(p) => out.push(*p),
        Geom::MultiPoint(ps) | Geom::LineString(ps) => out.extend_from_slice(ps),
        Geom::MultiLineString(ls) | Geom::Polygon(ls) => ls.iter().for_each(|l| out.extend_from_slice(l)),
        Geom::MultiPolygon(ps) => ps.iter().flatten().for_each(|r| out.extend_from_slice(r)),
        Geom::GeometryCollection(gs) => gs.iter().for_each(|g| all_points(g, out)),
    }
}

fn bbox_of_points(pts: &[Pt]) -> [f64; 4] {
    let (mut w, mut s, mut e, mut n) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in pts {
        if x < w { w = x; }
        if x > e { e = x; }
        if y < s { s = y; }
        if y > n { n = y; }
    }
    [r5(w), r5(s), r5(e), r5(n)]
}

pub fn bbox_of(g: &Geom) -> [f64; 4] {
    let mut pts = Vec::new();
    all_points(g, &mut pts);
    bbox_of_points(&pts)
}

/// A label point: inside an area (the middle of the widest span of the
/// scanline through its middle), on a line.
pub fn label_point(g: &Geom) -> Pt {
    if let Geom::Point(p) = g {
        return [r5(p[0]), r5(p[1])];
    }
    let polys: Option<Vec<&Vec<Vec<Pt>>>> = match g {
        Geom::Polygon(rings) => Some(vec![rings]),
        Geom::MultiPolygon(ps) => Some(ps.iter().collect()),
        _ => None,
    };
    if let Some(polys) = polys {
        // (reduce: the first of the longest outer rings.)
        let mut outer = polys[0];
        for p in &polys[1..] {
            if p[0].len() > outer[0].len() {
                outer = p;
            }
        }
        let [_, s, _, n] = bbox_of_points(&outer.iter().flatten().copied().collect::<Vec<_>>());
        let y = (s + n) / 2.0;
        let mut xs = Vec::new();
        for ring in outer {
            for i in 1..ring.len() {
                let [x1, y1] = ring[i - 1];
                let [x2, y2] = ring[i];
                if (y1 > y) != (y2 > y) {
                    xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let mut best: Option<(f64, f64)> = None;
        let mut i = 0;
        while i + 1 < xs.len() {
            if best.map_or(true, |b| xs[i + 1] - xs[i] > b.1 - b.0) {
                best = Some((xs[i], xs[i + 1]));
            }
            i += 2;
        }
        if let Some((a, b)) = best {
            return [r5((a + b) / 2.0), r5(y)];
        }
    }
    let mut pts = Vec::new();
    all_points(g, &mut pts);
    let p = pts[pts.len() / 2];
    [r5(p[0]), r5(p[1])]
}
