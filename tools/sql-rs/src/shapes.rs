// SPDX-License-Identifier: AGPL-3.0-only
//! The geometry functions, on GeoJSON as the tables give it. Their sums'
//! order is the map's JavaScript's: the same answers, to the bit.
use crate::geometry::{polygons_area, Pt};
use crate::jsmath::{self, hypot, round};
use crate::outline::{Outline, Square};
use serde::de::{Deserialize, Deserializer, SeqAccess, Visitor};
use std::collections::HashMap;
use std::f64::consts::PI;

pub const R: f64 = 6371008.8;
pub const RAD: f64 = PI / 180.0;
/// Metres in a degree of latitude.
const METRES: f64 = R * RAD;

// (jsmath's are for a lon's and lat's angles alone; past those, a circle's.)
fn sin(x: f64) -> f64 {
    if x.abs() < 2.3 { jsmath::sin(x) } else { libm::sin(x) }
}
fn cos(x: f64) -> f64 {
    if x.abs() < 2.3 { jsmath::cos(x) } else { libm::cos(x) }
}

#[derive(Clone, Debug)]
pub enum Shape {
    Point(Pt),
    Points(Vec<Pt>),
    Line(Vec<Pt>),
    Lines(Vec<Vec<Pt>>),
    Polygon(Vec<Vec<Pt>>),
    Polygons(Vec<Vec<Vec<Pt>>>),
    Many(Vec<Shape>),
    /// around()'s: its middle, and metres.
    Around(Pt, f64),
    /// around()'s of a shape that isn't a point: what's within so many metres of it (#1269).
    Near(Box<Shape>, f64),
    /// Something else with a type: none of it a shape.
    Other,
}

/// Coordinates, however deep.
enum Nest {
    N(f64),
    P(Pt),
    L(Vec<Pt>),
    M(Vec<Nest>),
}
impl<'de> Deserialize<'de> for Nest {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Nest, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Nest;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("coordinates")
            }
            fn visit_f64<E>(self, v: f64) -> Result<Nest, E> {
                Ok(Nest::N(v))
            }
            fn visit_i64<E>(self, v: i64) -> Result<Nest, E> {
                Ok(Nest::N(v as f64))
            }
            fn visit_u64<E>(self, v: u64) -> Result<Nest, E> {
                Ok(Nest::N(v as f64))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<Nest, A::Error> {
                match s.next_element()? {
                    None => Ok(Nest::M(Vec::new())),
                    Some(Nest::N(x)) => {
                        let y: f64 = s.next_element()?.ok_or_else(|| serde::de::Error::custom("a point of one number"))?;
                        while s.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                        Ok(Nest::P([x, y]))
                    }
                    Some(Nest::P(p)) => {
                        let mut l = vec![p];
                        while let Some(p) = s.next_element::<Nest>()? {
                            match p {
                                Nest::P(p) => l.push(p),
                                _ => return Err(serde::de::Error::custom("a line of more than points")),
                            }
                        }
                        Ok(Nest::L(l))
                    }
                    Some(first) => {
                        let mut l = vec![first];
                        while let Some(x) = s.next_element()? {
                            l.push(x);
                        }
                        Ok(Nest::M(l))
                    }
                }
            }
        }
        d.deserialize_any(V)
    }
}
impl Nest {
    fn point(self) -> Option<Pt> {
        if let Nest::P(p) = self { Some(p) } else { None }
    }
    fn line(self) -> Option<Vec<Pt>> {
        match self {
            Nest::L(l) => Some(l),
            Nest::M(l) if l.is_empty() => Some(Vec::new()),
            _ => None,
        }
    }
    fn each<T>(self, of: impl Fn(Nest) -> Option<T>) -> Option<Vec<T>> {
        if let Nest::M(l) = self { l.into_iter().map(of).collect() } else { None }
    }
}
#[derive(serde::Deserialize)]
struct Said {
    #[serde(rename = "type")]
    ty: String,
    coordinates: Option<Nest>,
    geometries: Option<Vec<Said>>,
    metres: Option<f64>,
}
impl Said {
    fn shape(self) -> Option<Shape> {
        let c = self.coordinates;
        Some(match self.ty.as_str() {
            "Point" => Shape::Point(c?.point()?),
            "MultiPoint" => Shape::Points(c?.line()?),
            "LineString" => Shape::Line(c?.line()?),
            "MultiLineString" => Shape::Lines(c?.each(Nest::line)?),
            "Polygon" => Shape::Polygon(c?.each(Nest::line)?),
            "MultiPolygon" => Shape::Polygons(c?.each(|p| p.each(Nest::line))?),
            "GeometryCollection" => Shape::Many(self.geometries.unwrap_or_default().into_iter().filter_map(Said::shape).collect()),
            "Around" => Shape::Around(c?.point()?, self.metres?),
            "Near" => Shape::Near(Box::new(self.geometries?.into_iter().next()?.shape()?), self.metres?),
            _ => Shape::Other,
        })
    }
}

/// What a shape's bytes start with.
const BYTES: &[u8; 4] = b"\0shp";

/// A shape's own points, lines and areas, whatever it's made of.
#[derive(Default)]
struct Parts<'a> {
    points: Vec<Pt>,
    lines: Vec<&'a Vec<Pt>>,
    polys: Vec<&'a Vec<Vec<Pt>>>,
}
type Seg = [f64; 4];
impl<'a> Parts<'a> {
    fn add(&mut self, g: &'a Shape) {
        match g {
            Shape::Point(p) => self.points.push(*p),
            Shape::Points(l) => self.points.extend(l),
            Shape::Line(l) => self.lines.push(l),
            Shape::Lines(l) => self.lines.extend(l),
            Shape::Polygon(p) => self.polys.push(p),
            Shape::Polygons(p) => self.polys.extend(p),
            Shape::Many(gs) => gs.iter().for_each(|g| self.add(g)),
            Shape::Around(..) | Shape::Near(..) | Shape::Other => {}
        }
    }
    fn of(g: &'a Shape) -> Parts<'a> {
        let mut p = Parts::default();
        p.add(g);
        p
    }
    /// Its lines, then its areas' rings.
    fn all(&self) -> impl Iterator<Item = &'a Vec<Pt>> + '_ {
        self.lines.iter().copied().chain(self.polys.iter().flat_map(|p| p.iter()))
    }
    fn bbox(&self) -> [f64; 4] {
        let mut b = NO_BOX;
        self.points.iter().chain(self.all().flatten()).for_each(|p| widen(&mut b, p));
        b
    }
    fn segs(&self) -> Vec<Seg> {
        self.all().flat_map(|l| l.windows(2).map(|w| [w[0][0], w[0][1], w[1][0], w[1][1]])).collect()
    }
    fn vertices(&self) -> impl Iterator<Item = &Pt> {
        self.points.iter().chain(self.lines.iter().copied().flatten()).chain(self.polys.iter().filter_map(|p| p.first()).flatten())
    }
}
pub const NO_BOX: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
fn widen(b: &mut [f64; 4], p: &Pt) {
    *b = [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])];
}
fn apart(a: &[f64; 4], b: &[f64; 4]) -> bool {
    a[0] > b[2] || b[0] > a[2] || a[1] > b[3] || b[1] > a[3]
}
fn degrees(d: f64) -> f64 {
    (d * PI) / 180.0
}
/// Metres between two points along a line (js/shared/measure.js lineLength's).
fn step(a: &Pt, b: &Pt) -> f64 {
    let h = sin(degrees(b[1] - a[1]) / 2.0).powi(2) + cos(degrees(a[1])) * cos(degrees(b[1])) * sin(degrees(b[0] - a[0]) / 2.0).powi(2);
    2.0 * R * libm::asin(h.sqrt().min(1.0))
}
fn line_metres(l: &[Pt]) -> f64 {
    l.windows(2).fold(0.0, |m, w| m + step(&w[0], &w[1]))
}
/// Metres between two points (js/shared's sums, in another order).
pub fn metres(a: &Pt, b: &Pt) -> f64 {
    let h = sin(((b[1] - a[1]) * RAD) / 2.0).powi(2) + cos(a[1] * RAD) * cos(b[1] * RAD) * sin(((b[0] - a[0]) * RAD) / 2.0).powi(2);
    2.0 * R * libm::asin(h.sqrt().min(1.0))
}
/// A point's place in or out of rings, even-odd.
fn in_poly([x, y]: &Pt, rings: &[Vec<Pt>]) -> bool {
    let mut odd = false;
    for r in rings {
        for i in 0..r.len() {
            let ([xi, yi], [xj, yj]) = (r[i], r[if i == 0 { r.len() - 1 } else { i - 1 }]);
            odd ^= (yi > *y) != (yj > *y) && *x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
        }
    }
    odd
}
/// Whether two segments meet (touching counts).
fn cross(s: &Seg, t: &Seg) -> bool {
    let (a, b, c, d) = ([s[0], s[1]], [s[2], s[3]], [t[0], t[1]], [t[2], t[3]]);
    let o = |p: Pt, q: Pt, r: Pt| {
        let v = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        if v > 0.0 { 1 } else if v < 0.0 { -1 } else { 0 }
    };
    let on = |p: Pt, q: Pt, r: Pt| p[0].min(q[0]) <= r[0] && r[0] <= p[0].max(q[0]) && p[1].min(q[1]) <= r[1] && r[1] <= p[1].max(q[1]);
    let (o1, o2, o3, o4) = (o(a, b, c), o(a, b, d), o(c, d, a), o(c, d, b));
    o1 != o2 && o3 != o4 || o1 == 0 && on(a, b, c) || o2 == 0 && on(a, b, d) || o3 == 0 && on(c, d, a) || o4 == 0 && on(c, d, b)
}
fn seg_box(s: &Seg) -> [f64; 4] {
    [s[0].min(s[2]), s[1].min(s[3]), s[0].max(s[2]), s[1].max(s[3])]
}

/// A shape's segments, a point (or a line of one) one of no length.
fn ends_of(p: &Parts) -> Vec<Seg> {
    let mut out: Vec<Seg> = p.points.iter().map(|p| [p[0], p[1], p[0], p[1]]).collect();
    for l in p.all() {
        match l[..] {
            [p] => out.push([p[0], p[1], p[0], p[1]]),
            _ => out.extend(l.windows(2).map(|w| [w[0][0], w[0][1], w[1][0], w[1][1]])),
        }
    }
    out
}
/// Metres between two lots of segments at their nearest, about a latitude.
fn nearest(sa: Vec<Seg>, sb: Vec<Seg>, lat0: f64) -> f64 {
    let (kx, ky) = (111320.0 * cos((lat0 * PI) / 180.0), 110540.0);
    let xy = |l: Vec<Seg>| -> Vec<Seg> { l.into_iter().map(|s| [s[0] * kx, s[1] * ky, s[2] * kx, s[3] * ky]).collect() };
    let to = |x: f64, y: f64, s: &Seg| {
        let (dx, dy) = (s[2] - s[0], s[3] - s[1]);
        let l = dx * dx + dy * dy;
        let t = if l != 0.0 { (((x - s[0]) * dx + (y - s[1]) * dy) / l).clamp(0.0, 1.0) } else { 0.0 };
        hypot(x - s[0] - t * dx, y - s[1] - t * dy)
    };
    let (pa, pb) = (xy(sa), xy(sb));
    let boxes: Vec<_> = pb.iter().map(seg_box).collect();
    let mut best = f64::INFINITY;
    for s in &pa {
        let b = seg_box(s);
        for (t, c) in pb.iter().zip(&boxes) {
            // (Further off than the best already, by a metre in case of rounding: not it.)
            let (dx, dy) = ((c[0] - b[2]).max(b[0] - c[2]), (c[1] - b[3]).max(b[1] - c[3]));
            if dx.max(dy) > best + 1.0 {
                continue;
            }
            best = best.min(to(s[0], s[1], t)).min(to(s[2], s[3], t)).min(to(t[0], t[1], s)).min(to(t[2], t[3], s));
        }
    }
    best
}

/// What's within so many metres of a shape: its segments by where they are up and down, so that
/// each thing's tested against only those near it (a river's few, of thousands).
struct Reach {
    of: Prepared,
    m: f64,
    /// Its own box, and degrees a segment may be off and as near as that.
    bbox: [f64; 4],
    by: Pt,
    segs: Vec<Seg>,
    bands: Vec<Vec<u32>>,
}
impl Reach {
    fn new(g: &Shape, m: f64) -> Reach {
        let (segs, bbox) = (ends_of(&Parts::of(g)), g.bbox());
        // (A little more than it can be, for rounding; at the latitude furthest from the equator
        // the sums may be about.)
        let dy = m / 110540.0 * 1.001 + 1e-9;
        let lat = (bbox[1].abs().max(bbox[3].abs()) + dy).min(89.9);
        let dx = m / (111320.0 * cos(lat * PI / 180.0)) * 1.001 + 1e-9;
        let mut out = Reach { of: Prepared::new(g), m, bbox, by: [dx, dy], bands: vec![Vec::new(); segs.len().clamp(1, 512)], segs };
        for k in 0..out.segs.len() {
            let b = seg_box(&out.segs[k]);
            for i in out.at(b[1])..=out.at(b[3]) {
                out.bands[i].push(k as u32);
            }
        }
        out
    }
    fn at(&self, y: f64) -> usize {
        let h = (self.bbox[3] - self.bbox[1]) / self.bands.len() as f64;
        if h > 0.0 { (((y - self.bbox[1]) / h).max(0.0) as usize).min(self.bands.len() - 1) } else { 0 }
    }
    /// Those of its segments that may be near enough to something in a box (one may be said twice).
    fn close(&self, b: &[f64; 4]) -> impl Iterator<Item = &Seg> {
        let b = [b[0] - self.by[0], b[1] - self.by[1], b[2] + self.by[0], b[3] + self.by[1]];
        self.bands[self.at(b[1])..=self.at(b[3])].iter().flatten().map(|&k| &self.segs[k as usize]).filter(move |s| !apart(&b, &seg_box(s)))
    }
    /// Whether anything in a box may be that near, or in it.
    fn may(&self, b: &[f64; 4]) -> bool {
        self.close(b).next().is_some() || self.of.has([b[0], b[1]])
    }
    /// The latitude distances from a shape in a box are told at.
    fn middle(&self, all: &[f64; 4]) -> f64 {
        (all[1].min(self.bbox[1]) + all[3].max(self.bbox[3])) / 2.0
    }
    /// A part's box, wider by as many degrees as metres are more of them there than here.
    fn widened(&self, b: &[f64; 4], all: &[f64; 4]) -> [f64; 4] {
        let more = (self.m / (111320.0 * cos(self.middle(all) * PI / 180.0)) * 1.001 + 1e-9 - self.by[0]).max(0.0);
        [b[0] - more, b[1], b[2] + more, b[3]]
    }
    /// As g.distance(shape) <= m says.
    fn meets(&self, g: &Shape) -> bool {
        self.meets_part(g, &g.bbox())
    }
    /// Of a shape in this box, a part: whether that's near enough, by the metres the whole's told by.
    fn meets_part(&self, g: &Shape, all: &[f64; 4]) -> bool {
        let sa = ends_of(&Parts::of(g));
        if sa.is_empty() {
            return false;
        }
        let sb: Vec<Seg> = self.close(&self.widened(&g.bbox(), all)).copied().collect();
        let lat0 = self.middle(all);
        !sb.is_empty() && nearest(sa, sb, lat0) <= self.m || self.of.meets(g)
    }
}

/// A shape ready to test others against: its areas in bands, its edges (and points, edges of
/// one spot) by where they are up and down.
pub struct Prepared {
    pub bbox: [f64; 4],
    polys: Vec<Outline>,
    vertices: Vec<Pt>,
    segs: Vec<Seg>,
    bands: Vec<Vec<u32>>,
    /// A point of each of its parts: an area's outer ring, a line, a point.
    starts: Vec<Pt>,
}
/// Every edge of a shape, a line's and a point too, to tell what's near none.
fn edges_of(g: &Shape) -> Outline {
    let p = Parts::of(g);
    // (A line's each a ring there and back; a point, one of itself.)
    let rings: Vec<Vec<Pt>> = p.polys.iter().flat_map(|r| r.iter().cloned()).chain(p.lines.iter().flat_map(|l| l.windows(2).map(|w| w.to_vec()))).chain(p.points.iter().map(|q| vec![*q])).collect();
    Outline::new(&rings)
}
impl Prepared {
    pub fn new(g: &Shape) -> Prepared {
        Prepared::of(g, None)
    }
    /// To test one shape, in a box, against: only what could meet it kept.
    fn of(g: &Shape, only: Option<&[f64; 4]>) -> Prepared {
        let p = Parts::of(g);
        let bbox = p.bbox();
        let mut segs = p.segs();
        segs.extend(p.points.iter().map(|q| [q[0], q[1], q[0], q[1]]));
        let mut vertices: Vec<Pt> = p.vertices().copied().collect();
        if let Some(b) = only {
            segs.retain(|s| !apart(b, &seg_box(s)));
            vertices.retain(|v| !apart(b, &[v[0], v[1], v[0], v[1]]));
        }
        let starts = p.points.iter().copied().chain(p.lines.iter().filter_map(|l| l.first().copied())).chain(p.polys.iter().filter_map(|r| r.first()?.first().copied())).collect();
        let mut out = Prepared { bbox, starts, polys: p.polys.iter().map(|r| Outline::new(r)).collect(), vertices, bands: vec![Vec::new(); (segs.len() / 4).clamp(1, 1024)], segs };
        for k in 0..out.segs.len() {
            let b = seg_box(&out.segs[k]);
            for i in out.at(b[1])..=out.at(b[3]) {
                out.bands[i].push(k as u32);
            }
        }
        out
    }
    fn at(&self, y: f64) -> usize {
        let h = (self.bbox[3] - self.bbox[1]) / self.bands.len() as f64;
        if h > 0.0 { (((y - self.bbox[1]) / h).max(0.0) as usize).min(self.bands.len() - 1) } else { 0 }
    }
    fn near<'a>(&'a self, s: &Seg) -> impl Iterator<Item = &'a Seg> {
        let b = seg_box(s);
        let bands = if b[1] > self.bbox[3] || b[3] < self.bbox[1] { &[][..] } else { &self.bands[self.at(b[1])..=self.at(b[3])] };
        bands.iter().flatten().map(|&k| &self.segs[k as usize]).filter(move |t| !apart(&b, &seg_box(t)))
    }
    fn has(&self, p: Pt) -> bool {
        self.polys.iter().any(|q| q.has(p))
    }
    /// Whether a shape meets it: shares a point, crosses, or one is (partly) in the other.
    pub fn meets(&self, g: &Shape) -> bool {
        let a = Parts::of(g);
        let b = a.bbox();
        if apart(&b, &self.bbox) {
            return false;
        }
        let inside = |b: &[f64; 4], p: &Pt| p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
        a.vertices().any(|v| self.polys.iter().any(|q| q.has(*v)))
            || !a.polys.is_empty() && self.vertices.iter().any(|v| inside(&b, v) && a.polys.iter().any(|r| in_poly(v, r)))
            || a.segs().iter().any(|s| self.near(s).any(|t| cross(s, t)))
            // (A point of one on the other's edge, or the same as one of its points.)
            || a.points.iter().any(|p| { let s = [p[0], p[1], p[0], p[1]]; self.near(&s).any(|t| cross(&s, t)) })
    }
}

impl Shape {
    pub fn parse(s: &str) -> Option<Shape> {
        serde_json::from_str::<Said>(s).ok()?.shape()
    }
    /// Whether it's one within() has a place of, or intersects() a shape.
    pub fn real(&self) -> bool {
        !matches!(self, Shape::Around(..) | Shape::Near(..) | Shape::Other)
    }
    pub fn bbox(&self) -> [f64; 4] {
        Parts::of(self).bbox()
    }
    pub fn any_point(&self, mut f: impl FnMut(&Pt) -> bool) -> bool {
        let p = Parts::of(self);
        let any = p.points.iter().chain(p.all().flatten()).any(&mut f);
        any
    }
    /// Metres along a line, or round an area's rings.
    pub fn length(&self) -> f64 {
        let p = Parts::of(self);
        p.lines.iter().fold(0.0, |m, l| m + line_metres(l)) + p.polys.iter().fold(0.0, |m, rings| m + rings.iter().fold(0.0, |k, r| k + line_metres(r)))
    }
    /// Square metres of an area, less its holes.
    pub fn area(&self) -> f64 {
        polygons_area(Parts::of(self).polys.into_iter())
    }
    /// An area's centre, else its lines' by length, else its points' mean.
    pub fn centroid(&self) -> Option<Pt> {
        let g = Parts::of(self);
        let (mut x, mut y, mut w) = (0.0, 0.0, 0.0);
        let before = |r: &[Pt], i: usize| r[if i == 0 { r.len() - 1 } else { i - 1 }];
        let sign = |r: &[Pt]| {
            let a = (0..r.len()).fold(0.0, |a, i| { let (j, i) = (before(r, i), r[i]); a + (j[0] * i[1] - i[0] * j[1]) }) / 2.0;
            if a < 0.0 { -1.0 } else { 1.0 }
        };
        let mut ring = |r: &[Pt], s: f64| {
            for i in 0..r.len() {
                let ([x0, y0], [x1, y1]) = (before(r, i), r[i]);
                let k = (x0 * y1 - x1 * y0) * s;
                x += (x0 + x1) * k;
                y += (y0 + y1) * k;
                w += 3.0 * k;
            }
        };
        for p in &g.polys {
            for (i, r) in p.iter().enumerate() {
                ring(r, if i == 0 { sign(r) } else { -sign(r) });
            }
        }
        if w == 0.0 {
            for s in g.lines.iter().flat_map(|l| l.windows(2)) {
                let k = step(&s[0], &s[1]);
                x += ((s[0][0] + s[1][0]) / 2.0) * k;
                y += ((s[0][1] + s[1][1]) / 2.0) * k;
                w += k;
            }
        }
        if w == 0.0 {
            for p in &g.points {
                x += p[0];
                y += p[1];
                w += 1.0;
            }
        }
        if w == 0.0 {
            if let Some(p) = g.lines.first().and_then(|l| l.first()) {
                ([x, y], w) = (*p, 1.0);
            }
        }
        let six = |v: f64| format!("{v:.6}").parse().unwrap_or(v);
        (w != 0.0 && !w.is_nan()).then(|| [six(x / w), six(y / w)])
    }
    pub fn meets(&self, b: &Shape) -> bool {
        !apart(&self.bbox(), &b.bbox()) && Prepared::of(b, Some(&self.bbox())).meets(self)
    }
    /// Metres between two shapes at their nearest, in local metres about their middle.
    pub fn distance(&self, b: &Shape) -> Option<f64> {
        let (p, q) = (Parts::of(self), Parts::of(b));
        let (sa, sb) = (ends_of(&p), ends_of(&q));
        if sa.is_empty() || sb.is_empty() {
            return None;
        }
        if self.meets(b) {
            return Some(0.0);
        }
        let (ba, bb) = (p.bbox(), q.bbox());
        let lat0 = (ba[1].min(bb[1]) + ba[3].max(bb[3])) / 2.0;
        Some(nearest(sa, sb, lat0))
    }
    pub fn dwithin(&self, b: &Shape, m: f64) -> Option<bool> {
        let (ba, bb) = (self.bbox(), b.bbox());
        if !ba[0].is_finite() || !bb[0].is_finite() {
            return None;
        }
        let lat = ba[1].abs().max(ba[3].abs()).max(bb[1].abs()).max(bb[3].abs());
        let (dy, dx) = (m / 110540.0, m / (111320.0 * cos((lat.min(89.9) * PI) / 180.0).max(0.01)));
        if ba[0] > bb[2] + dx || bb[0] > ba[2] + dx || ba[1] > bb[3] + dy || bb[1] > ba[3] + dy {
            return Some(false);
        }
        self.distance(b).map(|d| d <= m)
    }
    /// The smallest convex area holding all of it.
    pub fn hull(&self) -> Option<Shape> {
        let mut ps: Vec<Pt> = Parts::of(self).vertices().copied().collect();
        ps.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        ps.dedup();
        match ps[..] {
            [] => return None,
            [p] => return Some(Shape::Point(p)),
            _ => {}
        }
        let turn = |o: Pt, a: Pt, b: Pt| (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
        let half = |out: &mut Vec<Pt>, ps: &mut dyn Iterator<Item = &Pt>| {
            let from = out.len();
            for p in ps {
                while out.len() >= from + 2 && turn(out[out.len() - 2], out[out.len() - 1], *p) <= 0.0 {
                    out.pop();
                }
                out.push(*p);
            }
            out.pop();
        };
        let mut ring = Vec::new();
        half(&mut ring, &mut ps.iter());
        half(&mut ring, &mut ps.iter().rev());
        if ring.len() < 3 {
            return Some(Shape::Line(vec![ps[0], ps[ps.len() - 1]]));
        }
        ring.push(ring[0]);
        Some(Shape::Polygon(vec![ring]))
    }
    /// Metres along a road's lines, a stretch drawn twice side by side counted once:
    /// its pieces of about STEP metres, one running alongside another of its lines (near parallel,
    /// overlapping it along the road, TWIN_MAX metres across at most) a half; two, a third.
    pub fn road_length(&self) -> f64 {
        const STEP: f64 = 10.0;
        const TWIN_MAX: f64 = 40.0;
        struct Piece { x: f64, y: f64, ux: f64, uy: f64, m: f64, line: usize, len: f64 }
        let twin_cos = cos((30.0 * PI) / 180.0);
        let g = Parts::of(self);
        let Some([lon0, lat0]) = g.all().next().and_then(|l| l.first()).copied() else { return 0.0 };
        let (kx, ky) = (111320.0 * cos((lat0 * PI) / 180.0), 110540.0);
        let mut pieces = Vec::new();
        for (line, l) in g.all().enumerate() {
            for w in l.windows(2) {
                let (x0, y0, x1, y1) = ((w[0][0] - lon0) * kx, (w[0][1] - lat0) * ky, (w[1][0] - lon0) * kx, (w[1][1] - lat0) * ky);
                let d = hypot(x1 - x0, y1 - y0);
                if d == 0.0 {
                    continue;
                }
                let n = (d / STEP).ceil();
                let m = step(&w[0], &w[1]) / n;
                for k in 0..n as usize {
                    let t = (k as f64 + 0.5) / n;
                    pieces.push(Piece { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, ux: (x1 - x0) / d, uy: (y1 - y0) / d, m, line, len: d / n });
                }
            }
        }
        let cell = |p: &Piece| ((p.x / TWIN_MAX).floor() as i64, (p.y / TWIN_MAX).floor() as i64);
        let mut grid: HashMap<(i64, i64), Vec<&Piece>> = HashMap::new();
        for p in &pieces {
            grid.entry(cell(p)).or_default().push(p);
        }
        let mut twins = Vec::new();
        pieces.iter().fold(0.0, |total, p| {
            let (cx, cy) = cell(p);
            twins.clear();
            for q in (-1..=1).flat_map(|i| (-1..=1).map(move |j| (cx + i, cy + j))).filter_map(|c| grid.get(&c)).flatten() {
                if q.line == p.line || twins.contains(&q.line) || (p.ux * q.ux + p.uy * q.uy).abs() < twin_cos {
                    continue;
                }
                let (dx, dy) = (q.x - p.x, q.y - p.y);
                let (along, across) = ((dx * p.ux + dy * p.uy).abs(), (dy * p.ux - dx * p.uy).abs());
                if along < (p.len + q.len) / 2.0 - 0.5 && across <= TWIN_MAX {
                    twins.push(q.line);
                }
            }
            total + p.m / (1 + twins.len()) as f64
        })
    }
    /// Shapes as one: all of a kind, a Multi of it; else a collection.
    pub fn collect(gs: Vec<Shape>) -> Option<Shape> {
        if gs.is_empty() {
            return None;
        }
        let mut p = Parts::default();
        gs.iter().for_each(|g| p.add(g));
        let kinds = !p.points.is_empty() as u8 + !p.lines.is_empty() as u8 + !p.polys.is_empty() as u8;
        Some(if kinds > 1 {
            Shape::Many(gs)
        } else if !p.polys.is_empty() {
            Shape::Polygons(p.polys.into_iter().cloned().collect())
        } else if !p.lines.is_empty() {
            Shape::Lines(p.lines.into_iter().cloned().collect())
        } else {
            Shape::Points(p.points)
        })
    }
    /// Its type, as GeoJSON says it.
    pub fn type_name(&self) -> &'static str {
        match self {
            Shape::Point(_) => "Point",
            Shape::Points(_) => "MultiPoint",
            Shape::Line(_) => "LineString",
            Shape::Lines(_) => "MultiLineString",
            Shape::Polygon(_) => "Polygon",
            Shape::Polygons(_) => "MultiPolygon",
            Shape::Many(_) => "GeometryCollection",
            Shape::Around(..) | Shape::Near(..) | Shape::Other => "",
        }
    }
    /// A table's shape as bytes, for the shape functions: pois' _shape_bin. i32s: its type, how many it
    /// has (points, or lines, or …), and each of those the same way, a point's numbers in 1e-7 degrees.
    pub fn bytes(&self) -> Vec<u8> {
        fn n(o: &mut Vec<u8>, v: usize) {
            o.extend((v as i32).to_le_bytes());
        }
        fn point(o: &mut Vec<u8>, p: &Pt) {
            p.iter().for_each(|v| o.extend((round(v * 1e7) as i32).to_le_bytes()));
        }
        fn each<T>(o: &mut Vec<u8>, l: &[T], of: impl Fn(&mut Vec<u8>, &T)) {
            n(o, l.len());
            l.iter().for_each(|x| of(o, x));
        }
        fn line(o: &mut Vec<u8>, l: &Vec<Pt>) {
            each(o, l, point);
        }
        fn lines(o: &mut Vec<u8>, l: &Vec<Vec<Pt>>) {
            each(o, l, line);
        }
        fn put(o: &mut Vec<u8>, g: &Shape) {
            match g {
                Shape::Point(p) => { n(o, 1); point(o, p) }
                Shape::Points(l) => { n(o, 2); line(o, l) }
                Shape::Line(l) => { n(o, 3); line(o, l) }
                Shape::Lines(l) => { n(o, 4); lines(o, l) }
                Shape::Polygon(l) => { n(o, 5); lines(o, l) }
                Shape::Polygons(l) => { n(o, 6); each(o, l, lines) }
                Shape::Many(l) => { n(o, 7); each(o, l, put) }
                Shape::Around(..) | Shape::Near(..) | Shape::Other => n(o, 8),
            }
        }
        let mut out = BYTES.to_vec();
        put(&mut out, self);
        out
    }
    /// The shape that bytes() has, or None: it's something else.
    pub fn from_bytes(b: &[u8]) -> Option<Shape> {
        struct Read<'a>(&'a [u8]);
        impl Read<'_> {
            fn n(&mut self) -> Option<i32> {
                let (n, rest) = self.0.split_first_chunk::<4>()?;
                self.0 = rest;
                Some(i32::from_le_bytes(*n))
            }
            fn point(&mut self) -> Option<Pt> {
                Some([self.n()? as f64 / 1e7, self.n()? as f64 / 1e7])
            }
            // (No more than there are bytes for.)
            fn each<T>(&mut self, of: impl Fn(&mut Self) -> Option<T>) -> Option<Vec<T>> {
                let n = usize::try_from(self.n()?).ok().filter(|n| *n <= self.0.len() / 4)?;
                let mut out = Vec::with_capacity(n);
                for _ in 0..n {
                    out.push(of(self)?);
                }
                Some(out)
            }
            fn line(&mut self) -> Option<Vec<Pt>> {
                self.each(Self::point)
            }
            fn lines(&mut self) -> Option<Vec<Vec<Pt>>> {
                self.each(Self::line)
            }
            fn shape(&mut self) -> Option<Shape> {
                Some(match self.n()? {
                    1 => Shape::Point(self.point()?),
                    2 => Shape::Points(self.line()?),
                    3 => Shape::Line(self.line()?),
                    4 => Shape::Lines(self.lines()?),
                    5 => Shape::Polygon(self.lines()?),
                    6 => Shape::Polygons(self.each(Self::lines)?),
                    7 => Shape::Many(self.each(Self::shape)?),
                    _ => Shape::Other,
                })
            }
        }
        Read(b.strip_prefix(BYTES)?).shape()
    }
    /// It with fewer corners, none of those left out more than `m` metres from the line without
    /// them (Douglas and Peucker's). Of an area, parts and holes less than that across are left
    /// out, but never all of it: its biggest part stays, at least a triangle.
    pub fn simplify(self, m: f64) -> Shape {
        // (Not above 0, or no number: as it is.)
        if m.is_nan() || m <= 0.0 {
            return self;
        }
        let small = |r: &[Pt]| {
            let mut b = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
            r.iter().for_each(|p| widen(&mut b, p));
            let lat = if b[1] <= 0.0 && b[3] >= 0.0 { 0.0 } else { b[1].abs().min(b[3].abs()) };
            (b[3] - b[1]) * METRES < m && (b[2] - b[0]) * METRES * cos(lat * RAD) < m
        };
        let area = |p: Vec<Vec<Pt>>| -> Vec<Vec<Pt>> { p.into_iter().enumerate().filter(|(i, r)| *i == 0 || !small(r)).map(|(_, r)| simpler_ring(&r, m)).collect() };
        match self {
            Shape::Line(l) => Shape::Line(simpler(&l, m)),
            Shape::Lines(l) => Shape::Lines(l.iter().map(|l| simpler(l, m)).collect()),
            Shape::Polygon(p) => Shape::Polygon(area(p)),
            Shape::Polygons(ps) => {
                let mut left: Vec<_> = ps.iter().map(|p| p.first().is_some_and(|r| !small(r))).collect();
                if !left.contains(&true) {
                    let size = |p: &Vec<Vec<Pt>>| Shape::Polygon(p[..p.len().min(1)].to_vec()).area();
                    if let Some(i) = (0..ps.len()).max_by(|&a, &b| size(&ps[a]).total_cmp(&size(&ps[b])).then(b.cmp(&a))) {
                        left[i] = true;
                    }
                }
                Shape::Polygons(ps.into_iter().zip(left).filter(|p| p.1).map(|p| area(p.0)).collect())
            }
            Shape::Many(l) => Shape::Many(l.into_iter().map(|g| g.simplify(m)).collect()),
            g => g,
        }
    }
    /// As GeoJSON.
    pub fn json(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }
    fn write(&self, o: &mut String) {
        let line = |o: &mut String, l: &Vec<Pt>| list(o, l, coord);
        let lines = |o: &mut String, l: &Vec<Vec<Pt>>| list(o, l, line);
        let (ty, of) = match self {
            Shape::Point(_) => ("Point", "coordinates"),
            Shape::Points(_) => ("MultiPoint", "coordinates"),
            Shape::Line(_) => ("LineString", "coordinates"),
            Shape::Lines(_) => ("MultiLineString", "coordinates"),
            Shape::Polygon(_) => ("Polygon", "coordinates"),
            Shape::Polygons(_) => ("MultiPolygon", "coordinates"),
            Shape::Many(_) => ("GeometryCollection", "geometries"),
            Shape::Around(..) => ("Around", "coordinates"),
            Shape::Near(..) => ("Near", "geometries"),
            Shape::Other => ("Other", "coordinates"),
        };
        o.push_str(&format!("{{\"type\":\"{ty}\",\"{of}\":"));
        match self {
            Shape::Point(p) => { coord(o, p) }
            Shape::Points(l) => { line(o, l) }
            Shape::Line(l) => { line(o, l) }
            Shape::Lines(l) => { lines(o, l) }
            Shape::Polygon(l) => { lines(o, l) }
            Shape::Polygons(l) => { list(o, l, lines) }
            Shape::Many(l) => { list(o, l, |o, g| g.write(o)) }
            Shape::Around(p, m) => { coord(o, p); o.push_str(",\"metres\":"); num(o, *m) }
            Shape::Near(g, m) => { o.push('['); g.write(o); o.push_str("],\"metres\":"); num(o, *m) }
            Shape::Other => { o.push_str("[]") }
        }
        o.push('}');
    }
    /// Its numbers to 7 decimals, as the tables have them.
    pub fn neat(mut self) -> Shape {
        fn each(g: &mut Shape) {
            let p = |p: &mut Pt| *p = p.map(|v| round(v * 1e7) / 1e7);
            match g {
                Shape::Point(q) => p(q),
                Shape::Points(l) | Shape::Line(l) => l.iter_mut().for_each(p),
                Shape::Lines(l) | Shape::Polygon(l) => l.iter_mut().flatten().for_each(p),
                Shape::Polygons(l) => l.iter_mut().flatten().flatten().for_each(p),
                Shape::Many(l) => l.iter_mut().for_each(each),
                _ => {}
            }
        }
        each(&mut self);
        self
    }
}

/// The furthest of the points between two of a line from the straight one between them: how far, in
/// metres, and which. (Metres at each point's own latitude.)
fn furthest(l: &[Pt], (a, z): (usize, usize)) -> (f64, usize) {
    let (mut far, mut at) = (0.0, a);
    for i in a + 1..z {
        let [x, y] = l[i];
        let k = cos(y * RAD);
        let (ax, ay, bx, by) = ((l[a][0] - x) * k, l[a][1] - y, (l[z][0] - x) * k, l[z][1] - y);
        let (dx, dy) = (bx - ax, by - ay);
        let len = dx * dx + dy * dy;
        let t = if len > 0.0 { (-(ax * dx + ay * dy) / len).clamp(0.0, 1.0) } else { 0.0 };
        let (px, py) = (ax + t * dx, ay + t * dy);
        let d = px * px + py * py;
        if d > far {
            (far, at) = (d, i);
        }
    }
    (far.sqrt() * METRES, at)
}
/// A line's points that stay, its ends among them, and `also`.
fn stay(l: &[Pt], m: f64, also: Option<usize>) -> Vec<usize> {
    let end = l.len() - 1;
    let mut keep = vec![0, end];
    let mut left = match also {
        Some(i) => { keep.push(i); vec![(0, i), (i, end)] }
        None => vec![(0, end)],
    };
    while let Some((a, z)) = left.pop() {
        let (far, i) = furthest(l, (a, z));
        if far > m {
            keep.push(i);
            left.extend([(a, i), (i, z)]);
        }
    }
    keep.sort_unstable();
    keep
}
fn simpler(l: &[Pt], m: f64) -> Vec<Pt> {
    if l.len() < 3 {
        return l.to_vec();
    }
    stay(l, m, None).into_iter().map(|i| l[i]).collect()
}
/// An area's ring: from its first point and the furthest from that, and at least one more.
fn simpler_ring(l: &[Pt], m: f64) -> Vec<Pt> {
    if l.len() < 5 {
        return l.to_vec();
    }
    let end = l.len() - 1;
    let i = furthest(l, (0, end)).1;
    let mut keep = stay(l, m, Some(i));
    if keep.len() < 4 {
        let more = [(0, i), (i, end)].map(|s| furthest(l, s));
        let (far, j) = if more[1].0 > more[0].0 { more[1] } else { more[0] };
        // (All on one line: as it is.)
        if far == 0.0 {
            return l.to_vec();
        }
        keep.push(j);
        keep.sort_unstable();
    }
    keep.into_iter().map(|i| l[i]).collect()
}

/// A number as JS writes it (JSON.stringify: one that isn't a number, null).
pub fn num(out: &mut String, v: f64) {
    if v.is_finite() { out.push_str(ryu_js::Buffer::new().format(v)) } else { out.push_str("null") }
}
fn coord(out: &mut String, p: &Pt) {
    out.push('[');
    num(out, p[0]);
    out.push(',');
    num(out, p[1]);
    out.push(']');
}
pub fn list<T>(out: &mut String, of: &[T], one: impl Fn(&mut String, &T)) {
    out.push('[');
    for (i, x) in of.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        one(out, x);
    }
    out.push(']');
}

/// within()'s and intersects()' place, whatever it was given as.
pub struct Place {
    /// What it's called: its name, or what it is.
    pub label: String,
    pub bbox: [f64; 4],
    /// What a point has to be in, any of them.
    inside: Vec<Outline>,
    circle: Option<(Pt, f64)>,
    /// Or within so many metres of a shape (Shape::Near).
    near: Option<Reach>,
    shape: Shape,
    /// (Lines or points too, for intersects(): its areas aren't all there is of it.)
    more: bool,
    prepared: std::sync::OnceLock<Prepared>,
    edges: std::sync::OnceLock<Outline>,
}
impl Place {
    /// None: not one (Around with no metres, or something else).
    pub fn new(shape: Shape) -> Option<Place> {
        if let Shape::Near(g, m) = shape {
            if !g.real() || !m.is_finite() || m < 0.0 {
                return None;
            }
            let b = g.bbox();
            if !b[0].is_finite() {
                return None;
            }
            // (Widened as dwithin's is, by the metres its distances are in: else a point a little
            // in may be out of it.)
            let lat = b[1].abs().max(b[3].abs()).min(89.9);
            let dy = m / 110540.0 * 1.001;
            let dx = m / (111320.0 * cos(lat * PI / 180.0).max(0.01)) * 1.001;
            let bbox = [(b[0] - dx).max(-180.0), (b[1] - dy).max(-90.0), (b[2] + dx).min(180.0), (b[3] + dy).min(90.0)];
            let mut label = String::new();
            num(&mut label, m);
            return Some(Place { label: label + " m of a shape", bbox, inside: Vec::new(), circle: None, near: Some(Reach::new(&g, m)), more: true, shape: Shape::Other, prepared: Default::default(), edges: Default::default() });
        }
        let circle = match shape {
            Shape::Around(p, m) => Some((p, m)),
            Shape::Other => return None,
            _ => None,
        };
        let parts = Parts::of(&shape);
        let bbox = match circle {
            Some(([x, y], m)) => {
                let (dx, dy) = spread(y, m);
                // (Over the 180th meridian: on both sides of it.)
                if x - dx < -180.0 || x + dx > 180.0 { [-180.0, y - dy, 180.0, y + dy] } else { [x - dx, y - dy, x + dx, y + dy] }
            }
            None => parts.bbox(),
        };
        let more = !parts.points.is_empty() || !parts.lines.is_empty();
        let inside = match &shape {
            // (A shape's areas together, even-odd; a collection's each its own.)
            Shape::Polygon(r) => vec![Outline::new(r)],
            Shape::Polygons(ps) => vec![Outline::new(&ps.concat())],
            Shape::Many(gs) => gs.iter().filter_map(|g| match g { Shape::Polygon(r) => Some(Outline::new(r)), Shape::Polygons(ps) => Some(Outline::new(&ps.concat())), _ => None }).collect(),
            _ => Vec::new(),
        };
        let label = match circle {
            Some((_, m)) => {
                let mut s = String::new();
                num(&mut s, m);
                s + " m of a point"
            }
            None => "a shape".into(),
        };
        Some(Place { label, bbox, inside, circle, near: None, more, shape, prepared: Default::default(), edges: Default::default() })
    }
    /// Any of these, as one place: areas (a circle isn't). None: there are none, or one's a circle.
    pub fn any(each: &[std::sync::Arc<Place>]) -> Option<Place> {
        if each.iter().any(|p| p.circle.is_some() || p.near.is_some()) {
            return None;
        }
        let shape = Shape::Many(each.iter().flat_map(|p| match &p.shape { Shape::Many(gs) => gs.clone(), g => vec![g.clone()] }).collect());
        Some(Place { label: each.iter().map(|p| &*p.label).collect::<Vec<_>>().join(" or "), ..Place::new(shape)? }).filter(|_| !each.is_empty())
    }
    pub fn has(&self, p: Pt) -> bool {
        if let Some(r) = &self.near {
            return !apart(&[p[0], p[1], p[0], p[1]], &self.bbox) && r.meets(&Shape::Point(p));
        }
        match self.circle {
            Some((c, m)) => metres(&p, &c) <= m,
            None => self.inside.iter().any(|o| o.has(p)),
        }
    }
    /// Whether anything in a box may be in it, or touch it.
    pub fn near(&self, b: &[f64; 4]) -> bool {
        let b = &loose(b);
        if let Some(r) = &self.near {
            return !apart(b, &self.bbox) && r.may(b);
        }
        if let Some((c, m)) = &self.circle {
            // (Its lons as near the circle's as they are, over the 180th meridian too.)
            let by = |s: f64| [b[0] + s, b[1], b[2] + s, b[3]];
            let mut round = [0.0, 360.0, -360.0].map(by).into_iter().filter(|b| (b[0] - c[0]).abs().max((b[2] - c[0]).abs()) <= 180.0).peekable();
            return !apart(b, &self.bbox) && (round.peek().is_none() || round.any(|b| in_circle(c, *m, &b) != Square::None));
        }
        !apart(b, &self.bbox) && (self.more || self.inside.iter().any(|o| o.meets(b)))
    }
    /// Whether every point of a box is in it (as has() says): sure of it, or false.
    pub fn holds(&self, b: &[f64; 4]) -> bool {
        self.circle.is_none() && self.near.is_none() && self.inside.iter().any(|o| o.holds(b))
    }
    /// How much of each square of a grid is in it (Outline's squares), or None: not known.
    /// (Split in four till a part is all in or all out, as Outline's are.)
    pub fn squares(&self, xs: &[f64], ys: &[f64]) -> Option<Vec<Square>> {
        if self.near.is_some() {
            return None;
        }
        if let Some((c, m)) = &self.circle {
            let (nx, ny) = (xs.len() - 1, ys.len() - 1);
            let (mut out, mut left) = (vec![Square::Some; nx * ny], vec![[0, 0, nx, ny]]);
            while let Some([x0, y0, x1, y1]) = left.pop() {
                let of = in_circle(c, *m, &[xs[x0], ys[y0], xs[x1], ys[y1]]);
                if of != Square::Some {
                    (y0..y1).for_each(|y| out[y * nx + x0..y * nx + x1].fill(of));
                } else if x1 - x0 > 1 || y1 - y0 > 1 {
                    let (x, y) = ((x0 + x1).div_ceil(2), (y0 + y1).div_ceil(2));
                    left.extend([[x0, y0, x, y], [x, y0, x1, y], [x0, y, x, y1], [x, y, x1, y1]].into_iter().filter(|p| p[0] < p[2] && p[1] < p[3]));
                }
            }
            return Some(out);
        }
        self.inside.iter().map(|o| o.squares(xs, ys)).reduce(|mut a, b| {
            // (In any of them is in it.)
            a.iter_mut().zip(b).for_each(|(a, b)| *a = either(*a, b));
            a
        })
    }
    /// Whether any shape in a box meets it, or none does: Some, not known by the box.
    pub fn told(&self, b: &[f64; 4]) -> Square {
        let b = &loose(b);
        if self.near.is_some() {
            return if self.near(b) { Square::Some } else { Square::None };
        }
        // (All, or None: no edge of it is near.)
        let of = if self.edges().edged(b) { Square::Some } else if self.prepared().has([b[0], b[1]]) { Square::All } else { Square::None };
        self.circle.as_ref().map_or(of, |(c, m)| either(of, in_circle(c, *m, b)))
    }
    /// And of each square of a grid.
    pub fn squares_told(&self, xs: &[f64], ys: &[f64]) -> Vec<Square> {
        if self.near.is_some() {
            let (nx, ny) = (xs.len() - 1, ys.len() - 1);
            return (0..nx * ny).map(|i| self.told(&[xs[i % nx], ys[i / nx], xs[i % nx + 1], ys[i / nx + 1]])).collect();
        }
        let p = self.prepared();
        let mut out = self.edges().squares_as(xs, ys, |q| p.has(q));
        if let Some(circle) = self.circle.and_then(|_| self.squares(xs, ys)) {
            out.iter_mut().zip(circle).for_each(|(a, b)| *a = either(*a, b));
        }
        out
    }
    /// Its outline, as a shape: a circle's of 64 sides; None: nothing is in it, a point's or line's.
    pub fn outline(&self) -> Option<Shape> {
        if self.near.is_some() {
            return None;
        }
        if let Some(([x, y], m)) = self.circle {
            let (dx, dy) = spread(y, m);
            let six = |v: f64| round(v * 1e6) / 1e6;
            return Some(Shape::Polygon(vec![(0..65).map(|i| { let t = ((i % 64) as f64 / 64.0) * 2.0 * PI; [six(x + dx * cos(t)), six(y + dy * sin(t))] }).collect()]));
        }
        matches!(self.shape, Shape::Polygon(_) | Shape::Polygons(_) | Shape::Many(_)).then(|| self.shape.clone().neat())
    }
    /// Whether a shape meets it.
    pub fn meets(&self, g: &Shape) -> bool {
        if apart(&g.bbox(), &self.bbox) {
            return false;
        }
        if let Some(r) = &self.near {
            return r.meets(g);
        }
        if !matches!(g, Shape::Many(_)) && g.any_point(|p| self.has(*p)) {
            return true;
        }
        self.prepared().meets(g)
    }
    /// Whether a shape in a box may meet it: their boxes do.
    pub fn by(&self, b: &[f64; 4]) -> bool {
        !apart(b, &self.bbox)
    }
    /// As told, of a part of a shape: `all`, the whole's box.
    pub fn told_of(&self, b: &[f64; 4], all: &[f64; 4]) -> Square {
        match &self.near {
            Some(r) => if r.may(&r.widened(&loose(b), all)) { Square::Some } else { Square::None },
            None => self.told(b),
        }
    }
    /// As meets, by a part of a shape: `all`, the whole's box; many: it's a collection.
    pub fn meets_part(&self, g: &Shape, all: &[f64; 4], many: bool) -> bool {
        match &self.near {
            Some(r) => r.meets_part(g, all),
            None => !many && g.any_point(|p| self.has(*p)) || self.prepared().meets(g),
        }
    }
    /// A point of each of its parts: with no edge of a shape met, all of a part's in it, or none.
    pub fn starts(&self) -> &[Pt] {
        self.near.as_ref().map_or_else(|| &self.prepared().starts, |r| &r.of.starts)
    }
    fn prepared(&self) -> &Prepared {
        self.prepared.get_or_init(|| match self.circle {
            Some(_) => Prepared::new(&self.outline().unwrap_or(Shape::Other)),
            None => Prepared::new(&self.shape),
        })
    }
    fn edges(&self) -> &Outline {
        self.edges.get_or_init(|| match self.circle {
            Some(_) => edges_of(&self.outline().unwrap_or(Shape::Other)),
            None => edges_of(&self.shape),
        })
    }
}
/// A box and 1 cm round it: a feature's isn't rounded, and its points, and those of a shape it may
/// touch, are to 7 places.
fn loose(b: &[f64; 4]) -> [f64; 4] {
    const E: f64 = 1e-7;
    [b[0] - E, b[1] - E, b[2] + E, b[3] + E]
}
/// How much of a box is in one place or another.
fn either(a: Square, b: Square) -> Square {
    match (a, b) {
        (Square::All, _) | (_, Square::All) => Square::All,
        (Square::None, Square::None) => Square::None,
        _ => Square::Some,
    }
}
/// How much of a box is within metres of a point, as metres() says: sure of it, or Some.
fn in_circle(c: &Pt, m: f64, b: &[f64; 4]) -> Square {
    // (For the sums' rounding.)
    const NEAR: f64 = 0.01;
    let far = (b[0] - c[0]).abs().max((b[2] - c[0]).abs());
    // (Past half way round, further is nearer.)
    if far > 180.0 {
        return Square::Some;
    }
    // Along a parallel, a point's distance rises with its lon's from c's; along a meridian it
    // falls to one latitude and rises past it: the furthest of a box is a corner...
    let to = |dx: f64, y: f64| metres(c, &[c[0] + dx, y]);
    if to(far, b[1]).max(to(far, b[3])) + NEAR <= m {
        return Square::All;
    }
    // ...and the nearest is on the side (or the meridian of c, if that crosses it) nearest c.
    let near = (b[0] - c[0]).max(c[0] - b[2]).max(0.0);
    let lat = libm::atan2(libm::sin(c[1] * RAD), libm::cos(c[1] * RAD) * libm::cos(near * RAD)) / RAD;
    if to(near, lat.clamp(b[1], b[3])) - NEAR > m { Square::None } else { Square::Some }
}
/// Degrees of lon and lat that metres are, at a latitude.
fn spread(y: f64, m: f64) -> (f64, f64) {
    let dy = m / (R * RAD);
    (dy / cos(y * RAD).max(0.01), dy)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Metres from a point to the nearest of a shape's lines.
    fn off(p: &Pt, g: &Shape) -> f64 {
        Shape::Point(*p).distance(&Shape::Lines(Parts::of(g).all().cloned().collect())).unwrap()
    }
    /// What's near a shape, by its few segments near each thing: as distance() says of all of it,
    /// and no box left out that has something near.
    #[test]
    fn near_a_shape_as_its_distance_says() {
        let mut seed = 7u64;
        let mut r = || { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (seed >> 33) as f64 / (1u64 << 31) as f64 };
        let mut wander = |x: f64, y: f64, n: usize, by: f64| { let mut p = [x, y]; (0..n).map(|_| { p = [p[0] + (r() - 0.45) * by, p[1] + (r() - 0.5) * by]; p }).collect::<Vec<Pt>>() };
        let close = |mut l: Vec<Pt>| { l.push(l[0]); l };
        let mut seen = [0; 2];
        for lat in [0.0, 43.5, -71.0] {
            let square = |d: f64| vec![[d, lat + d], [1.0 - d, lat + d], [1.0 - d, lat + 1.0 - d], [d, lat + 1.0 - d], [d, lat + d]];
            let shapes = [
                Shape::Lines(vec![wander(0.0, lat, 400, 0.01), wander(0.5, lat + 0.3, 90, 0.01), vec![[0.2, lat + 0.1]]]),
                Shape::Polygon(vec![square(0.1), square(0.3)]),
                Shape::Polygon(vec![close(wander(0.3, lat, 60, 0.1))]),
                Shape::Many(vec![Shape::Points(vec![[0.1, lat], [0.9, lat + 0.5]]), Shape::Line(wander(0.4, lat + 0.5, 50, 0.02))]),
            ];
            let things: Vec<Shape> = (0..600).map(|i| { let l = wander(((i * 7) % 60) as f64 / 40.0 - 0.2, lat - 0.2 + ((i * 11) % 60) as f64 / 40.0, 1 + i % 4, 0.03); if l.len() == 1 { Shape::Point(l[0]) } else if i % 8 == 3 { Shape::Polygon(vec![close(l)]) } else { Shape::Line(l) } }).collect();
            for g in &shapes {
                for m in [0.0, 100.0, 3000.0, 60_000.0] {
                    let place = Place::new(Shape::Near(Box::new(g.clone()), m)).unwrap();
                    for t in &things {
                        let want = t.distance(g).unwrap() <= m && !apart(&t.bbox(), &place.bbox);
                        seen[want as usize] += 1;
                        assert_eq!(place.meets(t), want, "{m} {t:?}");
                        if let Shape::Point(p) = t {
                            assert_eq!(place.has(*p), want, "{m} {p:?}");
                        }
                        if want {
                            let b = t.bbox();
                            for w in [0.0, 0.01, 0.5] {
                                let b = [b[0] - w, b[1] - w / 3.0, b[2] + w / 2.0, b[3] + w];
                                assert!(place.near(&b) && place.told(&b) == Square::Some, "{m} {b:?}");
                            }
                        }
                    }
                }
            }
        }
        assert!(seen[0] > 3000 && seen[1] > 3000, "{seen:?}");
    }
    #[test]
    fn simplified_no_further_than_asked_and_never_gone() {
        // (A wobbly ring round Lake Superior's middle, a hole in it, and an islet beside it.)
        let ring = |x: f64, y: f64, r: f64, n: usize| {
            let mut l: Vec<Pt> = (0..n).map(|i| { let a = i as f64 / n as f64 * 2.0 * PI; let r = r * (1.0 + 0.1 * (a * 7.0).sin() + 0.01 * (a * 97.0).sin()); [x + r * a.cos(), y + r * a.sin()] }).collect();
            l.push(l[0]);
            l
        };
        let (lake, hole, islet) = (ring(-88.0, 47.7, 1.0, 5000), ring(-88.0, 47.7, 0.1, 500), ring(-86.0, 47.7, 0.001, 50));
        let all = Shape::Polygons(vec![vec![lake.clone(), hole.clone()], vec![islet.clone()]]);
        let mut was = usize::MAX;
        for m in [1.0, 30.0, 300.0, 3000.0, 30000.0, 3e6] {
            let Shape::Polygons(ps) = all.clone().simplify(m) else { panic!() };
            let n: usize = ps.iter().flatten().map(Vec::len).sum();
            assert!(n <= was && ps.iter().flatten().all(|r| r.len() >= 4 && r[0] == r[r.len() - 1]), "{m}: {n} points");
            was = n;
            assert_eq!((ps.len(), ps[0].len()), (if m < 200.0 { 2 } else { 1 }, if m < 20000.0 { 2 } else { 1 }), "{m}");
            let got = Shape::Polygons(ps);
            for p in &lake {
                let d = off(p, &got);
                assert!(d <= m * 1.01, "{m}: a corner {d} off");
            }
            assert!(got.area() > 0.0);
        }
        // Smaller than asked, all of it: its biggest part's triangle; a line's ends.
        let Shape::Polygons(ps) = Shape::Polygons(vec![vec![islet.clone()], vec![lake.clone()]]).simplify(1e7) else { panic!() };
        assert_eq!(ps.iter().map(|p| p[0].len()).collect::<Vec<_>>(), [4]);
        assert!(matches!(Shape::Line(lake.clone()).simplify(1e7), Shape::Line(l) if l.len() == 2));
        for m in [0.0, -5.0, f64::NAN] {
            assert!(matches!(Shape::Line(lake.clone()).simplify(m), Shape::Line(l) if l.len() == 5001));
        }
        assert!(matches!(Shape::Many(vec![Shape::Point([1.0, 2.0]), Shape::Line(lake)]).simplify(1000.0), Shape::Many(l) if matches!(&l[..], [Shape::Point(_), Shape::Line(l)] if l.len() < 200)));
    }

    #[test]
    fn a_box_told_to_meet_a_place_or_not_is_as_every_shape_in_it() {
        let sq = |x: f64, y: f64, d: f64| vec![[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
        let holed = Shape::Polygon(vec![sq(0.0, 0.0, 1.0), sq(0.3, 0.3, 0.4)]);
        let places = [
            holed.clone(),
            // (Two that overlap: a point in both is in it; within() has it as in neither.)
            Shape::Polygons(vec![vec![sq(0.0, 0.0, 0.6)], vec![sq(0.3, 0.3, 0.6)]]),
            Shape::Line(vec![[0.0, 0.0], [0.5, 0.9], [1.0, 0.2]]),
            Shape::Points(vec![[0.2, 0.2], [0.7, 0.6]]),
            Shape::Many(vec![Shape::Polygon(vec![sq(0.0, 0.0, 0.4)]), Shape::Line(vec![[0.4, 0.4], [1.0, 1.0]]), Shape::Point([0.9, 0.1])]),
            Shape::Around([0.5, 0.5], 40_000.0),
        ];
        for g in places {
            let place = Place::new(g).unwrap();
            let line: Vec<f64> = (0..=30).map(|i| -0.25 + i as f64 * 0.05 + 0.003).collect();
            let grid = place.squares_told(&line, &line);
            let mut told = [0; 3];
            for (k, of) in grid.into_iter().enumerate() {
                let [x0, y0, x1, y1] = [line[k % 30], line[k / 30], line[k % 30 + 1], line[k / 30 + 1]];
                let (mx, my) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
                let shapes = [Shape::Point([mx, my]), Shape::Line(vec![[x0, y0], [x1, y1]]), Shape::Line(vec![[x0, my], [mx, y1]]), Shape::Polygon(vec![vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]])];
                for of in [of, place.told(&[x0, y0, x1, y1])] {
                    told[of as usize] += 1;
                    assert!(of == Square::Some || shapes.iter().all(|g| place.meets(g) == (of == Square::All)), "{} {:?} {of:?}", place.label, [x0, y0, x1, y1]);
                }
            }
            assert!(told[Square::None as usize] > 100, "{told:?}");
        }
    }
    #[test]
    fn a_circle_over_the_180th_meridian_is_near_both_its_sides() {
        let c = Place::new(Shape::Around([179.999, -16.8], 500.0)).unwrap();
        assert!(c.has([-179.998, -16.8]) && !c.has([-179.99, -16.8]));
        for (b, near) in [([-180.0, -17.0, -179.9, -16.7], true), ([179.9, -17.0, 180.0, -16.7], true), ([-179.0, -17.0, -178.0, -16.7], false), ([10.0, -17.0, 11.0, -16.7], false), ([178.0, -17.0, 179.0, -16.7], false), ([-180.0, -90.0, 180.0, 90.0], true)] {
            assert_eq!(c.near(&b), near, "{b:?}");
        }
    }
    #[test]
    fn a_shape_as_bytes_is_the_shape_its_json_is() {
        for s in [
            r#"{"type":"Point","coordinates":[-80.4912345,43.4500001]}"#,
            r#"{"type":"MultiPoint","coordinates":[[1,2],[179.9999999,-85]]}"#,
            r#"{"type":"LineString","coordinates":[[-1e-7,1e-7],[0,0]]}"#,
            r#"{"type":"MultiLineString","coordinates":[[[1,2],[3,4]],[[5,6],[7,8.1234567]]]}"#,
            r#"{"type":"Polygon","coordinates":[[[0,0],[3,0],[3,3],[0,0]],[[1,1],[2,1],[2,2],[1,1]]]}"#,
            r#"{"type":"MultiPolygon","coordinates":[[[[0,0],[3,0],[3,3],[0,0]],[[1,1],[2,1],[2,2],[1,1]]],[[[7,7],[8,7],[8,8],[7,7]]]]}"#,
            r#"{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2]},{"type":"LineString","coordinates":[[1,2],[3,4]]}]}"#,
        ] {
            let g = Shape::parse(s).unwrap();
            let b = g.bytes();
            assert_eq!(Shape::from_bytes(&b).unwrap().json(), s);
            assert!(s.contains(&format!("{{\"type\":\"{}\"", g.type_name())));
            // (Cut short, it's none; nor is anything else.)
            assert!((0..b.len()).all(|n| Shape::from_bytes(&b[..n]).is_none()));
        }
        assert!(Shape::from_bytes(b"{}").is_none() && Shape::from_bytes(&[]).is_none());
    }
}
