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

/// js/core/measure.js geometryArea: square metres (spherical excess), outer rings less holes.
pub fn geometry_area(g: &Geom) -> f64 {
    const R: f64 = 6371008.8;
    let rad = |d: f64| (d * std::f64::consts::PI) / 180.0;
    // (Each point's sine once: the same values, added in the same order.)
    let ring = |r: &Vec<Pt>| -> f64 {
        let mut s = 0.0;
        let mut sin1 = r.first().map_or(0.0, |p| crate::jsmath::sin(rad(p[1])));
        for i in 0..r.len().saturating_sub(1) {
            let ([lon1, _], [lon2, lat2]) = (r[i], r[i + 1]);
            let sin2 = crate::jsmath::sin(rad(lat2));
            s += rad(lon2 - lon1) * (2.0 + sin1 + sin2);
            sin1 = sin2;
        }
        ((s * R * R) / 2.0).abs()
    };
    // ((m + outer) - holes, as the JS adds them.)
    let poly = |m: f64, p: &Vec<Vec<Pt>>| -> f64 {
        let Some((outer, holes)) = p.split_first() else { return m };
        m + ring(outer) - holes.iter().fold(0.0, |h, r| h + ring(r))
    };
    match g {
        Geom::Polygon(p) => poly(0.0, p),
        Geom::MultiPolygon(ps) => ps.iter().fold(0.0, poly),
        _ => 0.0,
    }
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

/// label_point(&way_geometry(coords, area)), without making a line's whole shape: a
/// line's label point is its middle point, so only that one is converted.
pub fn way_label_point(coords: Vec<f64>, area: bool) -> Pt {
    let c = way_coords(coords, area);
    if area && is_closed(&c) {
        return label_point(&Geom::Polygon(vec![orient(line_coords(&c), true)]));
    }
    let m = (c.len() / 2) / 2;
    let p = to_lon_lat(c[2 * m], c[2 * m + 1]);
    [r5(p[0]), r5(p[1])]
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

#[cfg(test)]
mod tests {
    use super::*;

    // js/core/measure.js geometryArea, to the bit (test/goblin-lakes.test.mjs: the same).
    #[test]
    fn areas_as_the_js() {
        let outer = vec![[-80.5411, 43.4512], [-80.5302, 43.4498], [-80.5287, 43.4583], [-80.5399, 43.4601], [-80.5411, 43.4512]];
        let hole = vec![[-80.536, 43.453], [-80.533, 43.453], [-80.533, 43.456], [-80.536, 43.453]];
        let lake = vec![outer, hole];
        let other = vec![vec![[-80.6, 43.6], [-80.59, 43.6], [-80.59, 43.61], [-80.6, 43.6]]];
        assert_eq!(geometry_area(&Geom::Polygon(lake.clone())), 841854.8193471681);
        assert_eq!(geometry_area(&Geom::MultiPolygon(vec![lake, other])), 1289513.1804895035);
        assert_eq!(crate::codec::area_code(841854.8193471681), 315);
        assert_eq!(geometry_area(&Geom::LineString(vec![[0.0, 0.0], [1.0, 1.0]])), 0.0);
    }
}
