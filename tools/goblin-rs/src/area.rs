// SPDX-License-Identifier: AGPL-3.0-only
// Is a point inside an area (js/core/area.js inArea, with its band index), and
// relations' shapes from their members (js/gob/geometry.js areaGeometry,
// collectionGeometry).

use crate::geometry::{to_lon_lat, Geom, Pt};

const BANDS: usize = 256;

pub struct AreaIndex {
    parts: Vec<Part>,
}

struct Part {
    w: f64,
    e: f64,
    s: f64,
    n: f64,
    h: f64,
    bands: Vec<Vec<f64>>,
}

impl AreaIndex {
    /// js/core/area.js areaIndex, of an area of one geometry.
    pub fn new(g: &Geom) -> AreaIndex {
        let rings: Vec<&Vec<Pt>> = match g {
            Geom::Polygon(rs) => rs.iter().collect(),
            Geom::MultiPolygon(ps) => ps.iter().flatten().collect(),
            _ => Vec::new(),
        };
        let mut parts = Vec::new();
        let (mut w, mut s, mut e, mut n) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        let mut any = false;
        for r in &rings {
            for &[x, y] in r.iter() {
                any = true;
                if x < w { w = x; }
                if x > e { e = x; }
                if y < s { s = y; }
                if y > n { n = y; }
            }
        }
        if any {
            let hh = (n - s) / BANDS as f64;
            let h = if hh == 0.0 || hh.is_nan() { 1.0 } else { hh };
            let band = |y: f64| -> usize { (BANDS - 1).min(((y - s) / h).floor() as usize) };
            let mut bands = vec![Vec::new(); BANDS];
            for ring in &rings {
                let len = ring.len();
                if len == 0 {
                    continue;
                }
                let mut j = len - 1;
                for i in 0..len {
                    let [xi, yi] = ring[i];
                    let [xj, yj] = ring[j];
                    if yi != yj {
                        for b in band(yi.min(yj))..=band(yi.max(yj)) {
                            bands[b].extend_from_slice(&[xi, yi, xj, yj]);
                        }
                    }
                    j = i;
                }
            }
            parts.push(Part { w, e, s, n, h, bands });
        }
        AreaIndex { parts }
    }

    pub fn contains(&self, x: f64, y: f64) -> bool {
        for g in &self.parts {
            if x < g.w || x > g.e || y < g.s || y > g.n {
                continue;
            }
            let b = (g.bands.len() - 1).min(((y - g.s) / g.h).floor() as usize);
            let edges = &g.bands[b];
            let mut inside = false;
            for c in edges.chunks_exact(4) {
                let (xi, yi, xj, yj) = (c[0], c[1], c[2], c[3]);
                if (yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi {
                    inside = !inside;
                }
            }
            if inside {
                return true;
            }
        }
        false
    }
}

// ---- relations' shapes (GeoDesk units in, lon/lat out) ----

fn is_closed(c: &[f64]) -> bool {
    crate::geometry::is_closed(c)
}

fn line_coords(c: &[f64]) -> Vec<Pt> {
    c.chunks_exact(2).map(|p| to_lon_lat(p[0], p[1])).collect()
}

fn reverse_pairs(a: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; a.len()];
    let n = a.len();
    let mut i = 0;
    while i < n {
        out[n - 2 - i] = a[i];
        out[n - 1 - i] = a[i + 1];
        i += 2;
    }
    out
}

fn same(a: &[f64], i: usize, b: &[f64], j: usize) -> bool {
    a[i] == b[j] && a[i + 1] == b[j + 1]
}

/// Join way segments end to end into closed rings (geometry.js assembleRings).
fn assemble_rings(ways: &[Vec<f64>]) -> (Vec<Vec<f64>>, usize) {
    let mut rings = Vec::new();
    let mut open = 0;
    let mut pending: Vec<Vec<f64>> = Vec::new();
    for c in ways {
        if c.len() < 4 {
            continue;
        }
        if is_closed(c) { rings.push(c.clone()) } else { pending.push(c.clone()) }
    }
    while let Some(mut chain) = pending.pop() {
        let mut grew = true;
        while !is_closed(&chain) && grew {
            grew = false;
            let end = chain.len() - 2;
            for i in 0..pending.len() {
                let seg = &pending[i];
                if same(seg, 0, &chain, end) {
                    chain.extend_from_slice(&seg[2..]);
                } else if same(seg, seg.len() - 2, &chain, end) {
                    chain.extend_from_slice(&reverse_pairs(seg)[2..]);
                } else {
                    continue;
                }
                pending.remove(i);
                grew = true;
                break;
            }
        }
        if is_closed(&chain) { rings.push(chain) } else { open += 1 }
    }
    (rings, open)
}

fn signed_area(c: &[f64]) -> f64 {
    let mut s = 0.0;
    let mut i = 0;
    while i + 3 < c.len() {
        s += c[i] * c[i + 3] - c[i + 2] * c[i + 1];
        i += 2;
    }
    s / 2.0
}

fn point_in_ring(x: f64, y: f64, c: &[f64]) -> bool {
    let mut inside = false;
    let mut j = c.len() - 2;
    let mut i = 0;
    while i < c.len() {
        let (xi, yi, xj, yj) = (c[i], c[i + 1], c[j], c[j + 1]);
        if (yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
        i += 2;
    }
    inside
}

/// Polygons (outer ring, then holes) in GeoDesk units from member ways, and
/// how many chains did not close.
pub fn area_rings(outer_ways: &[Vec<f64>], inner_ways: &[Vec<f64>]) -> (Vec<Vec<Vec<f64>>>, usize) {
    let (outer, oo) = assemble_rings(outer_ways);
    let (inner, io) = assemble_rings(inner_ways);
    if outer.is_empty() {
        return (Vec::new(), oo + io);
    }
    struct P {
        ring: Vec<f64>,
        area: f64,
        holes: Vec<Vec<f64>>,
    }
    let mut polys: Vec<P> = outer.into_iter().map(|ring| P { area: signed_area(&ring).abs(), ring, holes: Vec::new() }).collect();
    // Smallest containing outer gets the hole (a stable sort, as JS's).
    polys.sort_by(|a, b| a.area.partial_cmp(&b.area).unwrap_or(std::cmp::Ordering::Equal));
    for hole in inner {
        if let Some(p) = polys.iter_mut().find(|p| point_in_ring(hole[0], hole[1], &p.ring)) {
            p.holes.push(hole);
        }
    }
    let out = polys
        .into_iter()
        .map(|p| {
            let mut rs = vec![p.ring];
            rs.extend(p.holes);
            rs
        })
        .collect();
    (out, oo + io)
}

/// Outer and inner rings from member ways: (geometry, unclosed chains).
pub fn area_geometry(outer_ways: &[Vec<f64>], inner_ways: &[Vec<f64>]) -> (Option<Geom>, usize) {
    let (polys, open) = area_rings(outer_ways, inner_ways);
    if polys.is_empty() {
        return (None, open);
    }
    let coords: Vec<Vec<Vec<Pt>>> = polys
        .iter()
        .map(|p| {
            let mut rs = vec![crate::geometry::orient(line_coords(&p[0]), true)];
            rs.extend(p[1..].iter().map(|h| crate::geometry::orient(line_coords(h), false)));
            rs
        })
        .collect();
    let g = if coords.len() == 1 { Geom::Polygon(coords.into_iter().next().unwrap()) } else { Geom::MultiPolygon(coords) };
    (Some(g), open)
}

/// Lines from member ways, or points from member nodes.
pub fn collection_geometry(lines: &[Vec<f64>], points: &[[f64; 2]]) -> Option<Geom> {
    if !lines.is_empty() {
        return Some(Geom::MultiLineString(lines.iter().map(|l| line_coords(l)).collect()));
    }
    if !points.is_empty() {
        return Some(Geom::MultiPoint(points.iter().map(|p| to_lon_lat(p[0], p[1])).collect()));
    }
    None
}
