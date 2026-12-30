// SPDX-License-Identifier: AGPL-3.0-only
// tools/goblin/recbin.mjs, byte for byte: a sidecar tile's records in binary (tileExt
// "rec.zst"), written by the build (build.rs Rec::write_bin) and read by themed and kinds.
// Its comments say what each byte is.

use crate::codec::{Rec, Ring};
use crate::geometry::{cell, from_cell, Geom, Pt};
use crate::jsmath;

pub const MAGIC: &[u8; 4] = b"GR2\n";
/// Before #689: a squared ring's points written out, as any other's. Still read.
pub const MAGIC_1: &[u8; 4] = b"GR1\n";
pub const FIELDS: [&str; 12] = ["b", "p", "pt", "wz", "ca", "cl", "g", "o", "m", "sq", "pa", "j"];
const SCALES: [f64; 2] = [1e5, 1e7];

pub fn uv(out: &mut Vec<u8>, mut v: u64) {
    while v >= 128 {
        out.push((v % 128) as u8 + 128);
        v /= 128;
    }
    out.push(v as u8);
}
pub fn sv(out: &mut Vec<u8>, v: i64) {
    uv(out, if v >= 0 { v as u64 * 2 } else { (-v) as u64 * 2 - 1 });
}
pub fn str(out: &mut Vec<u8>, s: &str) {
    uv(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}
fn f64(out: &mut Vec<u8>, v: f64) {
    out.extend_from_slice(&(v + 0.0).to_le_bytes());
}

/// Which scale gives back every value exactly: 0 (1e5), 1 (1e7), 3 (lon, lat pairs on the
/// tile grid, as whole cells: geometry.rs CELL), or 2 (none: doubles).
fn scale_of<'a>(values: impl Iterator<Item = &'a f64> + Clone, cells: &mut Vec<(i64, i64)>) -> u8 {
    // (Its cells kept, `cells`, for what writes them.)
    cells.clear();
    let mut v = values.clone();
    let on_grid = loop {
        let Some(&x) = v.next() else { break !cells.is_empty() };
        let Some(&y) = v.next() else { break false };
        let c = cell(&[x, y]);
        if from_cell(c.0, c.1) != [x, y] {
            break false;
        }
        cells.push(c);
    };
    if on_grid {
        return 3;
    }
    for (s, k) in SCALES.iter().enumerate() {
        if values.clone().all(|&v| v.abs() < 1e8 && jsmath::round(v * k) / k == v) {
            return s as u8;
        }
    }
    2
}
fn q(v: f64, s: u8) -> i64 {
    jsmath::round(v * SCALES[s as usize]) as i64
}

pub fn nums(out: &mut Vec<u8>, values: &[f64]) {
    let mut cells = Vec::new();
    let s = scale_of(values.iter(), &mut cells);
    out.push(s);
    if s == 3 {
        for (x, y) in cells {
            sv(out, x);
            sv(out, y);
        }
        return;
    }
    for &v in values {
        if s == 2 { f64(out, v) } else { sv(out, q(v, s)) }
    }
}

fn lists(g: &Geom) -> Vec<&[Pt]> {
    match g {
        Geom::Point(p) => vec![std::slice::from_ref(p)],
        Geom::MultiPoint(c) | Geom::LineString(c) => vec![c],
        Geom::MultiLineString(ls) | Geom::Polygon(ls) => ls.iter().map(|l| l.as_slice()).collect(),
        Geom::MultiPolygon(ps) => ps.iter().flatten().map(|l| l.as_slice()).collect(),
        Geom::GeometryCollection(_) => Vec::new(),
    }
}

/// A squared ring's points (#689), closed, from its first corner and its record's sq numbers
/// ([angle, walls…], or a mostly-square one's [-(angle + 1), head…, numbers…]) and, for a
/// mostly-square one, its corners: as the tiles' codec makes them (tiledec.rs).
pub fn square_points(first: Pt, v: &[i64], k: usize) -> Option<Vec<Pt>> {
    if v.is_empty() {
        return None;
    }
    if v[0] < 0 {
        let nh = 1 + (*v.get(1)? >> 1) as usize;
        crate::square::mostly_corners(first, -v[0] - 1, k, v.get(1..=nh)?, v.get(1 + nh..)?)
    } else {
        Some(crate::square::square_corners(first, v[0], &v[1..], crate::square::STEP))
    }
}

pub fn geom(out: &mut Vec<u8>, g: &Geom) {
    geom_sq(out, g, None);
}

fn lists_mut(g: &mut Geom) -> Vec<&mut Vec<Pt>> {
    match g {
        Geom::MultiPoint(c) | Geom::LineString(c) => vec![c],
        Geom::MultiLineString(ls) | Geom::Polygon(ls) => ls.iter_mut().collect(),
        Geom::MultiPolygon(ps) => ps.iter_mut().flatten().collect(),
        Geom::Point(_) | Geom::GeometryCollection(_) => Vec::new(),
    }
}

/// A shape, its squared rings (sq: the record's) as their first corner alone, where its
/// numbers give its points back exactly (#689): a list's count 0, then 1 (a square ring) or
/// 2 (a mostly-square one; 0: an empty list), its first corner in eighths of a cell (from
/// 8 × the last point's cell, in scale 3; else as they are), and a mostly-square one's
/// corners.
pub fn geom_sq(out: &mut Vec<u8>, g: &Geom, sq: Option<&[Ring]>) {
    let ty = match g {
        Geom::Point(_) => 0,
        Geom::MultiPoint(_) => 1,
        Geom::LineString(_) => 2,
        Geom::MultiLineString(_) => 3,
        Geom::Polygon(_) => 4,
        Geom::MultiPolygon(_) => 5,
        Geom::GeometryCollection(_) => 6,
    };
    out.push(ty);
    if let Geom::GeometryCollection(gs) = g {
        uv(out, gs.len() as u64);
        for x in gs {
            geom(out, x);
        }
        return;
    }
    let ls = lists(g);
    // (Each list's: its first corner in eighths and its corners, if it's squared.)
    let squares: Vec<Option<(i64, i64, usize)>> = ls
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let Some(Ring::Square(v, _)) = sq.and_then(|s| s.get(i)) else { return None };
            if ty < 2 || l.len() < 2 {
                return None;
            }
            let (ex, ey) = crate::square::eighth(&l[0]);
            let k = l.len() - 1;
            (square_points(crate::square::from_eighth(ex, ey), v, k).as_deref() == Some(l)).then_some((ex, ey, k))
        })
        .collect();
    let mut cells = Vec::new();
    let s = scale_of(ls.iter().zip(&squares).filter(|(_, q)| q.is_none()).flat_map(|(l, _)| l.iter().flat_map(|p| p.iter())), &mut cells);
    let mut cells = cells.into_iter();
    out.push(s);
    let (mut px, mut py) = (0i64, 0i64);
    let mut li = 0usize;
    let mut pts = |out: &mut Vec<u8>, l: &[Pt]| {
        let square = squares[li];
        li += 1;
        if let Some((ex, ey, k)) = square {
            let mostly = matches!(sq.and_then(|q| q.get(li - 1)), Some(Ring::Square(v, _)) if v[0] < 0);
            uv(out, 0);
            out.push(if mostly { 2 } else { 1 });
            let (bx, by) = if s == 3 { (8 * px, 8 * py) } else { (0, 0) };
            sv(out, ex - bx);
            sv(out, ey - by);
            if mostly {
                uv(out, k as u64);
            }
            return;
        }
        uv(out, l.len() as u64);
        if l.is_empty() && ty >= 2 {
            out.push(0);
        }
        for p in l {
            if s == 2 {
                f64(out, p[0]);
                f64(out, p[1]);
                continue;
            }
            let (x, y) = if s == 3 { cells.next().unwrap() } else { (q(p[0], s), q(p[1], s)) };
            sv(out, x - px);
            sv(out, y - py);
            (px, py) = (x, y);
        }
    };
    match g {
        Geom::Point(p) => pts(out, std::slice::from_ref(p)),
        Geom::MultiPoint(c) | Geom::LineString(c) => pts(out, c),
        Geom::MultiLineString(ls) | Geom::Polygon(ls) => {
            uv(out, ls.len() as u64);
            for l in ls {
                pts(out, l);
            }
        }
        Geom::MultiPolygon(ps) => {
            uv(out, ps.len() as u64);
            for p in ps {
                uv(out, p.len() as u64);
                for l in p {
                    pts(out, l);
                }
            }
        }
        Geom::GeometryCollection(_) => unreachable!(),
    }
}

/// Parent relations' IDs (sorted): a count, then each one's from the one before.
pub fn parents(out: &mut Vec<u8>, pa: &[u64]) {
    uv(out, pa.len() as u64);
    let mut last = 0;
    for &id in pa {
        uv(out, id - last);
        last = id;
    }
}
/// Junctions' indexes: a count, then each one from the one before.
pub fn junctions(out: &mut Vec<u8>, j: &[u32]) {
    uv(out, j.len() as u64);
    let mut last = 0;
    for &i in j {
        uv(out, (i - last) as u64);
        last = i;
    }
}
pub fn rings(out: &mut Vec<u8>, sq: &[Ring]) {
    uv(out, sq.len() as u64);
    for x in sq {
        match x {
            Ring::Plain => out.push(0),
            Ring::Fine => out.push(1),
            // (3: its nodes after, each from the one before.)
            Ring::Square(v, nodes) => {
                out.push(if nodes.is_empty() { 2 } else { 3 });
                uv(out, v.len() as u64);
                for &n in v {
                    sv(out, n);
                }
                if !nodes.is_empty() {
                    uv(out, nodes.len() as u64);
                    let mut l = (0, 0);
                    for &(x, y) in nodes {
                        sv(out, (x - l.0) as i64);
                        sv(out, (y - l.1) as i64);
                        l = (x, y);
                    }
                }
            }
        }
    }
}

pub struct Reader<'a> {
    b: &'a [u8],
    i: usize,
    /// GR2's (#689): a squared ring may be its first corner alone.
    v2: bool,
    /// Those of the shape read last: (its list, first corner in eighths, corners), to make once sq is read.
    squares: Vec<(usize, i64, i64, usize)>,
}
impl<'a> Reader<'a> {
    pub fn new(b: &'a [u8]) -> Reader<'a> {
        Reader { b, i: 0, v2: true, squares: Vec::new() }
    }
    pub fn at_end(&self) -> bool {
        self.i >= self.b.len()
    }
    pub fn byte(&mut self) -> u8 {
        self.i += 1;
        self.b[self.i - 1]
    }
    pub fn uv(&mut self) -> u64 {
        let (mut v, mut mul) = (0u64, 1u64);
        loop {
            let c = self.byte();
            v += (c & 127) as u64 * mul;
            if c < 128 {
                return v;
            }
            mul *= 128;
        }
    }
    pub fn sv(&mut self) -> i64 {
        let v = self.uv();
        if v % 2 == 1 { -(((v + 1) / 2) as i64) } else { (v / 2) as i64 }
    }
    fn str(&mut self) -> String {
        let n = self.uv() as usize;
        self.i += n;
        String::from_utf8(self.b[self.i - n..self.i].to_vec()).expect("recbin: a string not UTF-8")
    }
    pub fn f64(&mut self) -> f64 {
        self.i += 8;
        f64::from_le_bytes(self.b[self.i - 8..self.i].try_into().unwrap())
    }
    fn num(&mut self, s: u8) -> f64 {
        if s == 2 { self.f64() } else { self.sv() as f64 / SCALES[s as usize] }
    }
    fn nums<const N: usize>(&mut self) -> [f64; N] {
        let s = self.byte();
        let mut out = [0.0; N];
        if s == 3 {
            for k in 0..N / 2 {
                let (x, y) = (self.sv(), self.sv());
                [out[2 * k], out[2 * k + 1]] = from_cell(x, y);
            }
            return out;
        }
        for v in &mut out {
            *v = self.num(s);
        }
        out
    }
    fn geom(&mut self) -> Geom {
        let ty = self.byte();
        if ty == 6 {
            let n = self.uv();
            return Geom::GeometryCollection((0..n).map(|_| self.geom()).collect());
        }
        let s = self.byte();
        let (mut px, mut py) = (0i64, 0i64);
        let mut li = 0usize;
        let lines = ty >= 2;
        let mut pts = |r: &mut Self| -> Vec<Pt> {
            let n = r.uv();
            li += 1;
            if n == 0 && r.v2 && lines {
                let kind = r.byte();
                if kind > 0 {
                    let (bx, by) = if s == 3 { (8 * px, 8 * py) } else { (0, 0) };
                    let (ex, ey) = (bx + r.sv(), by + r.sv());
                    let k = if kind == 2 { r.uv() as usize } else { 0 };
                    r.squares.push((li - 1, ex, ey, k));
                }
                return Vec::new();
            }
            (0..n)
                .map(|_| {
                    if s == 2 {
                        return [r.f64(), r.f64()];
                    }
                    px += r.sv();
                    py += r.sv();
                    if s == 3 {
                        return from_cell(px, py);
                    }
                    let k = SCALES[s as usize];
                    [px as f64 / k, py as f64 / k]
                })
                .collect()
        };
        match ty {
            0 => Geom::Point(pts(self)[0]),
            1 => Geom::MultiPoint(pts(self)),
            2 => Geom::LineString(pts(self)),
            3 | 4 => {
                let n = self.uv();
                let ls = (0..n).map(|_| pts(self)).collect();
                if ty == 3 { Geom::MultiLineString(ls) } else { Geom::Polygon(ls) }
            }
            5 => {
                let n = self.uv();
                Geom::MultiPolygon(
                    (0..n)
                        .map(|_| {
                            let k = self.uv();
                            (0..k).map(|_| pts(self)).collect()
                        })
                        .collect(),
                )
            }
            t => panic!("recbin: shape type {t}"),
        }
    }
}

/// A record (codec.rs's, as decode gives it back), as build.rs Rec::write_bin writes one:
/// for kinds' pass between its passes. Its tags in its own order; a squared ring's points
/// written out (as before #689: decode takes either).
pub fn write(out: &mut Vec<u8>, r: &Rec) {
    out.push(r.t);
    uv(out, r.id as u64);
    let on = [r.b.is_some(), r.p.is_some(), r.pt.is_some(), r.wz.is_some(), r.ca.is_some(), r.cl.is_some(), r.g.is_some(), r.o.is_some(), r.m.is_some(), r.sq.is_some(), r.pa.is_some(), r.j.is_some()];
    uv(out, on.iter().enumerate().fold(0u64, |f, (i, &o)| f | (o as u64) << i));
    out.push(r.tl);
    uv(out, r.tags.len() as u64);
    for (k, v) in &r.tags {
        str(out, k);
        str(out, v);
    }
    if let Some(b) = &r.b {
        nums(out, b);
    }
    if let Some(p) = &r.p {
        nums(out, p);
    }
    for v in [r.pt, r.wz.map(u32::from), r.ca, r.cl].into_iter().flatten() {
        uv(out, v as u64);
    }
    if let Some(g) = &r.g {
        geom(out, g);
    }
    if let Some(o) = &r.o {
        geom(out, o);
    }
    if let Some(m) = &r.m {
        uv(out, m.len() as u64);
        for (t, id, role) in m {
            out.push(*t);
            uv(out, (id + 1) as u64);
            str(out, role);
        }
    }
    if let Some(sq) = &r.sq {
        rings(out, sq);
    }
    if let Some(pa) = &r.pa {
        parents(out, pa);
    }
    if let Some(j) = &r.j {
        junctions(out, j);
    }
}

/// A record's type and ID, from write's bytes.
pub fn type_and_id(b: &[u8]) -> (u8, u64) {
    let mut r = Reader { b, i: 1, v2: true, squares: Vec::new() };
    (b[0], r.uv())
}

/// Its point, from write's bytes, if it has one: the rest read past.
pub fn point(b: &[u8]) -> Option<Pt> {
    let mut r = Reader { b, i: 1, v2: true, squares: Vec::new() };
    r.uv();
    let flags = r.uv();
    if flags & 2 == 0 {
        return None;
    }
    r.byte();
    for _ in 0..2 * r.uv() {
        let n = r.uv() as usize;
        r.i += n;
    }
    if flags & 1 != 0 {
        r.nums::<4>();
    }
    Some(r.nums::<2>())
}

/// A record's shape, from write's bytes, if it's a line or lines: the rest read past.
pub fn lines(b: &[u8]) -> Option<Geom> {
    if b[0] == 0 {
        return None; // (A node.)
    }
    let mut r = Reader { b, i: 1, v2: true, squares: Vec::new() };
    r.skip(1);
    let flags = r.uv();
    r.byte();
    for _ in 0..2 * r.uv() {
        r.raw();
    }
    let g = 1 << FIELDS.iter().position(|f| *f == "g").unwrap();
    r.past(flags & (g - 1));
    (flags & g != 0 && matches!(b[r.i], 2 | 3)).then(|| r.geom())
}

/// A record's shapes as simplify reads them (shared.rs runs): its lines as cells, and what
/// of its tags and rings says which points stay. Made again in place, record after record.
#[derive(Default)]
pub struct Shapes {
    pub t: u8,
    pub id: u64,
    pub tagged: bool,
    /// A building, or a part of one.
    pub stiff: bool,
    /// Its own point, if it has no g.
    pub p: Option<(i64, i64)>,
    pub lines: Vec<Line>,
    pub cells: Vec<(i64, i64)>,
    /// Its junctions' indexes in g's first line.
    pub j: Vec<u32>,
}
/// A line of a shape's: cells[from..to].
pub struct Line {
    /// Of g, not o.
    pub g: bool,
    /// Its number in its shape (codec.rs's: a record's sq).
    pub li: usize,
    pub what: What,
    pub from: usize,
    pub to: usize,
    pub square: bool,
    /// A squared ring's nodes.
    pub nodes: Vec<(i64, i64)>,
    /// Its points, where they aren't their cells'.
    pub pts: Option<Vec<Pt>>,
}
#[derive(Clone, Copy, PartialEq)]
pub enum What {
    Points,
    Line,
    Ring,
}
impl Shapes {
    fn clear(&mut self) {
        self.lines.clear();
        self.cells.clear();
        self.j.clear();
        self.p = None;
        self.stiff = false;
    }
    fn line(&mut self, g: bool, li: usize, what: What, pts: Vec<Pt>) {
        let from = self.cells.len();
        self.cells.extend(pts.iter().map(cell));
        self.lines.push(Line { g, li, what, from, to: self.cells.len(), square: false, nodes: Vec::new(), pts: Some(pts) });
    }
    /// A record's (a JSON sidecar's; a test's).
    pub fn of(r: &Rec) -> Shapes {
        fn go(g: &Geom, is_g: bool, li: &mut usize, out: &mut Shapes) {
            let what = match g {
                Geom::GeometryCollection(gs) => return gs.iter().for_each(|g| go(g, is_g, li, out)),
                Geom::Point(_) => return,
                Geom::MultiPoint(_) => What::Points,
                Geom::LineString(_) | Geom::MultiLineString(_) => What::Line,
                Geom::Polygon(_) | Geom::MultiPolygon(_) => What::Ring,
            };
            for l in lists(g) {
                out.line(is_g, *li, what, l.to_vec());
                *li += 1;
            }
        }
        let mut out = Shapes { t: r.t, id: r.id as u64, tagged: !r.tags.is_empty(), ..Default::default() };
        out.stiff = r.tags.iter().any(|(k, v)| is_stiff(k, v));
        out.p = r.p.filter(|_| r.g.is_none()).map(|p| cell(&p));
        for (is_g, g) in [(true, &r.g), (false, &r.o)] {
            if let Some(g) = g {
                go(g, is_g, &mut 0, &mut out);
            }
        }
        for l in out.lines.iter_mut().filter(|l| l.g) {
            if let Some(Ring::Square(_, n)) = r.sq.as_ref().and_then(|s| s.get(l.li)) {
                l.square = true;
                l.nodes = crate::nodes::cells_of(&l.pts.as_ref().unwrap()[0], n).collect();
            }
        }
        out.j.extend(r.j.iter().flatten());
        out
    }
}
fn is_stiff(k: &str, v: &str) -> bool {
    matches!(k, "building" | "building:part") && !v.is_empty()
}

impl<'a> Reader<'a> {
    /// Past n numbers (uv, sv).
    fn skip(&mut self, n: usize) {
        for _ in 0..n {
            while self.b[self.i] >= 128 {
                self.i += 1;
            }
            self.i += 1;
        }
    }
    /// Past a record's fields, those its flags say, from its box on.
    fn past(&mut self, flags: u64) {
        let has = |i: usize| flags >> i & 1 == 1; // (FIELDS' order)
        for (i, n) in [(0, 4), (1, 2)] {
            if has(i) {
                if self.byte() == 2 { self.i += 8 * n } else { self.skip(n) }
            }
        }
        self.skip((2..6).filter(|&i| has(i)).count());
        for i in [6, 7] {
            if has(i) {
                self.shape(false, &mut 0, None);
            }
        }
        if has(8) {
            for _ in 0..self.uv() {
                self.i += 1;
                self.skip(1);
                self.raw();
            }
        }
        if has(9) {
            for _ in 0..self.uv() {
                let kind = self.byte();
                for each in [1, 2].into_iter().take((kind as usize).saturating_sub(1)) {
                    let k = self.uv() as usize;
                    self.skip(each * k);
                }
            }
        }
        for i in [10, 11] {
            if has(i) {
                let n = self.uv() as usize;
                self.skip(n);
            }
        }
    }
    /// A squared ring's nodes.
    fn ring_nodes(&mut self) -> Vec<(i32, i32)> {
        let mut l = (0, 0);
        (0..self.uv()).map(|_| { l = (l.0 + self.sv() as i32, l.1 + self.sv() as i32); l }).collect()
    }
    fn raw(&mut self) -> &'a [u8] {
        let n = self.uv() as usize;
        self.i += n;
        &self.b[self.i - n..self.i]
    }
    /// A box or a point (nums), as cells.
    fn corners<const N: usize>(&mut self) -> [(i64, i64); N] {
        let s = self.byte();
        std::array::from_fn(|_| if s == 3 { (self.sv(), self.sv()) } else { cell(&[self.num(s), self.num(s)]) })
    }
    /// geom, into `out`, or (None) past it.
    fn shape(&mut self, is_g: bool, li: &mut usize, mut out: Option<&mut Shapes>) {
        let ty = self.byte();
        if ty == 6 {
            for _ in 0..self.uv() {
                self.shape(is_g, li, out.as_deref_mut());
            }
            return;
        }
        let s = self.byte();
        let what = match ty {
            0 | 1 => What::Points,
            2 | 3 => What::Line,
            4 | 5 => What::Ring,
            t => panic!("recbin: shape type {t}"),
        };
        let polys = if ty == 5 { self.uv() } else { 1 };
        let (mut px, mut py) = (0i64, 0i64);
        for _ in 0..polys {
            for _ in 0..if ty >= 3 { self.uv() } else { 1 } {
                let n = self.uv() as usize;
                let at = *li;
                if ty > 0 {
                    *li += 1;
                }
                if n == 0 && self.v2 && ty >= 2 {
                    let kind = self.byte();
                    if kind > 0 {
                        let (bx, by) = if s == 3 { (8 * px, 8 * py) } else { (0, 0) };
                        let (ex, ey) = (bx + self.sv(), by + self.sv());
                        let k = if kind == 2 { self.uv() as usize } else { 0 };
                        if let Some(o) = out.as_deref_mut() {
                            self.squares.push((o.lines.len(), ex, ey, k));
                        }
                    }
                    if let Some(o) = out.as_deref_mut() {
                        o.line(is_g, at, what, Vec::new());
                    }
                    continue;
                }
                let Some(o) = out.as_deref_mut() else {
                    if s == 2 { self.i += 16 * n } else { self.skip(2 * n) }
                    continue;
                };
                if s == 3 {
                    let from = o.cells.len();
                    o.cells.reserve(n);
                    for _ in 0..n {
                        px += self.sv();
                        py += self.sv();
                        o.cells.push((px, py));
                    }
                    if ty == 0 {
                        o.cells.truncate(from);
                    } else {
                        o.lines.push(Line { g: is_g, li: at, what, from, to: o.cells.len(), square: false, nodes: Vec::new(), pts: None });
                    }
                    continue;
                }
                let mut pts = Vec::with_capacity(n);
                for _ in 0..n {
                    if s == 2 {
                        pts.push([self.f64(), self.f64()]);
                        continue;
                    }
                    px += self.sv();
                    py += self.sv();
                    let k = SCALES[s as usize];
                    pts.push([px as f64 / k, py as f64 / k]);
                }
                if ty > 0 {
                    o.line(is_g, at, what, pts);
                }
            }
        }
    }
}

/// decode, each record's Shapes alone, given to f with whether its box is `within` (its
/// corners' cells: west and south, east and north); where `skip` says so, those within are
/// read past, and not given.
pub fn shapes(b: &[u8], within: &dyn Fn([(i64, i64); 2]) -> bool, skip: bool, f: &mut dyn FnMut(&Shapes, bool)) {
    assert!(b.starts_with(MAGIC) || b.starts_with(MAGIC_1), "recbin: not a records file");
    let mut r = Reader { b, i: MAGIC.len(), v2: b.starts_with(MAGIC), squares: Vec::new() };
    let mut s = Shapes::default();
    // (g's rings' numbers: each list's kind, and where a squared one's are in `nums`.)
    let (mut rings, mut nums): (Vec<(bool, usize, usize)>, Vec<i64>) = Default::default();
    let mut nodes: Vec<Vec<(i32, i32)>> = Vec::new();
    for _ in 0..r.uv() {
        s.clear();
        s.t = r.byte();
        s.id = r.uv();
        let flags = r.uv();
        let has = |i: usize| flags >> i & 1 == 1; // (FIELDS' order)
        r.byte();
        let tags = r.uv();
        s.tagged = tags > 0;
        for _ in 0..tags {
            let k = r.raw();
            let stiff = k == b"building" || k == b"building:part";
            let v = r.raw();
            s.stiff |= stiff && !v.is_empty();
        }
        let inside = has(0) && within(r.corners::<2>());
        if has(1) {
            let [p] = r.corners::<1>();
            s.p = (!has(6)).then_some(p);
        }
        r.skip((2..6).filter(|&i| has(i)).count());
        let keep = !(skip && inside);
        r.squares.clear();
        for i in [6, 7] {
            if has(i) {
                r.shape(i == 6, &mut 0, keep.then_some(&mut s));
            }
        }
        if has(8) {
            for _ in 0..r.uv() {
                r.byte();
                r.skip(1);
                r.raw();
            }
        }
        if has(9) {
            rings.clear();
            nums.clear();
            nodes.clear();
            for _ in 0..r.uv() {
                let (kind, from) = (r.byte(), nums.len());
                if kind > 1 {
                    let k = r.uv() as usize;
                    if keep { nums.extend((0..k).map(|_| r.sv())) } else { r.skip(k) }
                }
                rings.push((kind > 1, from, nums.len()));
                nodes.push(if kind == 3 { r.ring_nodes() } else { Vec::new() });
            }
            for l in s.lines.iter_mut().filter(|l| l.g) {
                l.square = rings.get(l.li).is_some_and(|r| r.0);
            }
        }
        for (at, ex, ey, k) in std::mem::take(&mut r.squares) {
            let l = &mut s.lines[at];
            assert!(l.g && l.square, "recbin: a squared ring, its sq not");
            let (_, from, to) = rings[l.li];
            let pts = square_points(crate::square::from_eighth(ex, ey), &nums[from..to], k).expect("recbin: a squared ring's numbers don't add up");
            l.from = s.cells.len();
            s.cells.extend(pts.iter().map(cell));
            l.to = s.cells.len();
            l.pts = Some(pts);
        }
        // (From its first corner, once it has one.)
        for l in s.lines.iter_mut().filter(|l| l.g && l.square) {
            let first = l.pts.as_ref().map_or_else(|| { let (x, y) = s.cells[l.from]; from_cell(x, y) }, |p| p[0]);
            l.nodes = crate::nodes::cells_of(&first, &nodes[l.li]).collect();
        }
        if has(10) {
            let n = r.uv() as usize;
            r.skip(n);
        }
        if has(11) {
            let mut li = 0u32;
            for _ in 0..r.uv() {
                li += r.uv() as u32;
                s.j.push(li);
            }
        }
        if keep {
            f(&s, inside);
        }
    }
    assert_eq!(r.i, b.len(), "recbin: more after the records");
}

/// Bytes (recbin.mjs encodeRecords's, or Rec::write_bin's) -> the records.
pub fn decode(b: &[u8]) -> Vec<Rec> {
    decode_some(b, |_, _| true).into_iter().map(|(_, r)| r).collect()
}
/// Those of them `want` takes, by their type and tags, each with its place among them all: the
/// rest read past.
pub fn decode_some(b: &[u8], mut want: impl FnMut(u8, &[(&str, &str)]) -> bool) -> Vec<(usize, Rec)> {
    assert!(b.starts_with(MAGIC) || b.starts_with(MAGIC_1), "recbin: not a records file");
    let mut r = Reader { b, i: MAGIC.len(), v2: b.starts_with(MAGIC), squares: Vec::new() };
    let n = r.uv() as usize;
    let mut out = Vec::new();
    let mut kvs: Vec<(&str, &str)> = Vec::new();
    for at in 0..n {
        let t = r.byte();
        let id = r.uv() as i64;
        let flags = r.uv();
        let has = |k: &str| flags >> FIELDS.iter().position(|f| *f == k).unwrap() & 1 == 1;
        let tl = r.byte();
        let k = r.uv();
        kvs.clear();
        let text = |b| std::str::from_utf8(b).expect("recbin: a string not UTF-8");
        kvs.extend((0..k).map(|_| (text(r.raw()), text(r.raw()))));
        if !want(t, &kvs) {
            r.past(flags);
            continue;
        }
        let tags = kvs.iter().map(|&(k, v)| (k.to_string(), v.to_string())).collect();
        let mut rec = Rec { t, id, tags, p: None, b: None, tl, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None };
        if has("b") {
            rec.b = Some(r.nums::<4>());
        }
        if has("p") {
            rec.p = Some(r.nums::<2>());
        }
        if has("pt") {
            rec.pt = Some(r.uv() as u32);
        }
        if has("wz") {
            rec.wz = Some(r.uv() as u8);
        }
        if has("ca") {
            rec.ca = Some(r.uv() as u32);
        }
        if has("cl") {
            rec.cl = Some(r.uv() as u32);
        }
        r.squares.clear();
        if has("g") {
            rec.g = Some(r.geom());
        }
        let squares = std::mem::take(&mut r.squares);
        if has("o") {
            rec.o = Some(r.geom());
            assert!(r.squares.is_empty(), "recbin: a squared ring in o");
        }
        if has("m") {
            let n = r.uv();
            // (A member without an ID: the JSON's null, which the JSON reader can't take either.)
            rec.m = Some((0..n).map(|_| (r.byte(), r.uv() as i64 - 1, r.str())).collect());
        }
        if has("sq") {
            let n = r.uv();
            rec.sq = Some(
                (0..n)
                    .map(|_| match r.byte() {
                        0 => Ring::Plain,
                        1 => Ring::Fine,
                        kind => {
                            let k = r.uv();
                            let v = (0..k).map(|_| r.sv()).collect();
                            Ring::Square(v, if kind == 3 { r.ring_nodes() } else { Vec::new() })
                        }
                    })
                    .collect(),
            );
        }
        // (g's squared rings, by sq's numbers: #689.)
        if !squares.is_empty() {
            let sq = rec.sq.as_ref().expect("recbin: a squared ring without sq");
            let mut ls = lists_mut(rec.g.as_mut().unwrap());
            for (li, ex, ey, k) in squares {
                let Some(Ring::Square(v, _)) = sq.get(li) else { panic!("recbin: ring {li} squared, its sq not") };
                *ls[li] = square_points(crate::square::from_eighth(ex, ey), v, if k > 0 { k } else { 0 }).expect("recbin: a squared ring's numbers don't add up");
            }
        }
        if has("pa") {
            let mut last = 0u64;
            rec.pa = Some((0..r.uv()).map(|_| { last += r.uv(); last }).collect());
        }
        if has("j") {
            let mut last = 0;
            rec.j = Some((0..r.uv()).map(|_| { last += r.uv() as u32; last }).collect());
        }
        out.push((at, rec));
    }
    assert_eq!(r.i, b.len(), "recbin: more after the records");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::square::{eighth, from_eighth};

    /// write (kinds' records between its passes): every field back as it was, numbers
    /// exactly, tags in their own order, a member with no ID.
    #[test]
    fn write_round_trips() {
        let ring = vec![[-80.123456789, 43.1], [1.0 / 3.0, 43.2], [-80.0, 2.0 / 3.0], [-80.123456789, 43.1]];
        let r = Rec {
            t: 2,
            id: 123456789012,
            tags: vec![("z".into(), "last".into()), ("10".into(), "a number".into()), ("name".into(), "Café 東京".into())],
            p: Some([-80.5, 43.25]),
            b: Some([-80.12345, 43.1, 0.1 + 0.2, 43.2]),
            tl: 2,
            pt: Some(7),
            wz: Some(14),
            ca: Some(3),
            cl: Some(90),
            g: Some(Geom::MultiPolygon(vec![vec![ring.clone(), Vec::new()]])),
            o: Some(Geom::LineString(ring.clone())),
            m: Some(vec![(0, 5, "outer".into()), (1, -1, String::new())]),
            sq: Some(vec![Ring::Plain, Ring::Square(vec![30, -60], vec![(1, -1), (3, 200)])]),
            pa: Some(vec![3, 10]),
            j: Some(vec![0, 2]),
        };
        let mut a = MAGIC.to_vec();
        uv(&mut a, 1);
        write(&mut a, &r);
        let back = decode(&a);
        assert_eq!(back.len(), 1);
        let x = &back[0];
        assert_eq!((x.t, x.id, &x.tags, x.p, x.b, x.tl), (r.t, r.id, &r.tags, r.p, r.b, r.tl));
        assert_eq!((x.pt, x.wz, x.ca, x.cl, &x.m, &x.pa, &x.j), (r.pt, r.wz, r.ca, r.cl, &r.m, &r.pa, &r.j));
        assert_eq!(format!("{:?} {:?}", x.g, x.o), format!("{:?} {:?}", r.g, r.o));
        let sq = |s: &Option<Vec<Ring>>| s.as_ref().unwrap().iter().map(|q| match q { Ring::Plain => "0".to_string(), Ring::Fine => "1".to_string(), Ring::Square(v, n) => format!("{v:?} {n:?}") }).collect::<Vec<_>>();
        assert_eq!(sq(&x.sq), sq(&r.sq));
        let mut b = MAGIC.to_vec();
        uv(&mut b, 1);
        write(&mut b, x);
        assert_eq!(a, b);
    }

    /// Records read past are read past whole: those after them as they are.
    #[test]
    fn a_line_alone_read_as_decode_has_it() {
        let l = vec![[0.1, 0.2], [0.3, 0.45], [-7.0, 1.0 / 3.0]];
        let shapes = [None, Some(Geom::Point(l[0])), Some(Geom::LineString(l.clone())), Some(Geom::MultiLineString(vec![l.clone(), l[1..].to_vec()])), Some(Geom::Polygon(vec![l.clone()]))];
        for (i, g) in shapes.into_iter().enumerate() {
            for full in [false, true] {
                let r = Rec { t: 1, id: 300, tags: vec![("highway".into(), "é".repeat(200))], p: full.then_some([0.5, 0.25]), b: full.then_some([0.1, 0.2, 0.3, 1.0 / 3.0]), tl: 0, pt: full.then_some(400), wz: full.then_some(3), ca: None, cl: full.then_some(900), g: g.clone(), o: full.then(|| Geom::LineString(l.clone())), m: None, sq: None, pa: None, j: None };
                let mut b = Vec::new();
                write(&mut b, &r);
                let mut all = MAGIC.to_vec();
                uv(&mut all, 1);
                all.extend(&b);
                let want = decode(&all).remove(0).g.filter(|_| i == 2 || i == 3);
                assert_eq!(format!("{:?}", lines(&b)), format!("{want:?}"));
            }
        }
    }
    #[test]
    fn some_as_all() {
        let (g, sq) = sample();
        let line = vec![[-80.123456789, 43.1], [1.0 / 3.0, 43.2]];
        let on = |c: &[Pt]| c.iter().map(|p| { let (x, y) = cell(p); from_cell(x, y) }).collect::<Vec<_>>();
        let full = Rec { t: 2, id: 7, tags: vec![("a".into(), "é".into()), ("b".into(), "".into())], p: Some([-80.5, 43.25]), b: Some([-80.12345, 43.1, 0.1 + 0.2, 43.2]), tl: 1, pt: Some(700), wz: Some(14), ca: Some(300), cl: Some(90), g: Some(g), o: Some(Geom::GeometryCollection(vec![Geom::Point(line[0]), Geom::MultiLineString(vec![line.clone(), on(&line)])])), m: Some(vec![(0, 5, "outer".into()), (1, -1, String::new())]), sq: Some(sq), pa: Some(vec![3, 1000]), j: Some(vec![0, 200]) };
        let bare = Rec { t: 0, id: 8, tags: Vec::new(), p: Some(on(&line)[0]), b: Some([1.0, 2.0, 3.0, 4.0]), tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None };
        let all = [full.clone(), bare.clone(), full, bare];
        let mut b = MAGIC.to_vec();
        uv(&mut b, 4);
        all.iter().for_each(|r| write(&mut b, r));
        let bytes = |r: &Rec| { let mut o = Vec::new(); write(&mut o, r); o };
        let every: Vec<Vec<u8>> = decode(&b).iter().map(bytes).collect();
        for bits in 0..16usize {
            let mut n = 0;
            let got = decode_some(&b, |t, tags| { assert_eq!((t, tags.len()), (all[n].t, all[n].tags.len())); n += 1; bits >> (n - 1) & 1 == 1 });
            assert_eq!(got.iter().map(|(i, r)| (*i, bytes(r))).collect::<Vec<_>>(), (0..4).filter(|i| bits >> i & 1 == 1).map(|i| (i, every[i].clone())).collect::<Vec<_>>());
        }
    }

    /// A building with a square ring, a mostly-square one and a plain one on the grid (and,
    /// by itself, an empty ring): test/goblin-recbin.test.mjs writes the same bytes.
    fn sample() -> (Geom, Vec<Ring>) {
        let (ex, ey) = eighth(&[-80.52, 43.47]);
        let (fx, fy) = eighth(&[-80.5195, 43.4702]);
        let sq = vec![30, 60, -100];
        let mo = vec![-31, 2, 2, 60, 40, -100, 30, 20];
        let a = square_points(from_eighth(ex, ey), &sq, 0).unwrap();
        let b = square_points(from_eighth(fx, fy), &mo, 5).unwrap();
        let c: Vec<Pt> = [[-80.519, 43.4705], [-80.5189, 43.4705], [-80.5189, 43.4706], [-80.519, 43.4705]].iter().map(|p| { let (x, y) = cell(p); from_cell(x, y) }).collect();
        (Geom::Polygon(vec![a, b, c]), vec![Ring::Square(sq, Vec::new()), Ring::Square(mo, Vec::new()), Ring::Plain])
    }
    // (The same points, exactly: a shape's bytes, written out, say each one's exactly.)
    fn same(a: &Geom, b: &Geom) -> bool {
        let (mut x, mut y) = (Vec::new(), Vec::new());
        geom(&mut x, a);
        geom(&mut y, b);
        x == y
    }
    fn record(g: &Geom, sq: &[Ring], magic: &[u8]) -> Vec<u8> {
        let mut out = magic.to_vec();
        uv(&mut out, 1);
        out.push(1);
        uv(&mut out, 7);
        uv(&mut out, (1 << 6) + (1 << 9)); // (g and sq)
        out.push(0);
        uv(&mut out, 0);
        geom_sq(&mut out, g, Some(sq));
        rings(&mut out, sq);
        out
    }

    #[test]
    fn squared_rings_their_first_corner_alone_and_back_exactly() {
        let (g, sq) = sample();
        let bytes = record(&g, &sq, MAGIC);
        let back = decode(&bytes);
        assert!(same(back[0].g.as_ref().unwrap(), &g));
        let hex: String = bytes.iter().map(|x| format!("{x:02x}")).collect();
        assert_eq!(hex, "4752320a010107c00400000403030001fd9bc272aea4e4440002ab90c272e4aae4440504c9a0a80ec6c6cc082400003423330302033c78c70102083d04047850c7013c2800");
        // (Points written out: the same shape, many more bytes.)
        let mut plain = Vec::new();
        geom(&mut plain, &g);
        assert!(plain.len() > 3 * (bytes.len() - 20), "{} vs {}", plain.len(), bytes.len());
    }

    #[test]
    fn a_ring_its_numbers_dont_give_back_keeps_its_points_and_gr1_still_reads() {
        let (mut g, sq) = sample();
        if let Geom::Polygon(ls) = &mut g {
            ls[0][1][0] += 1e-9; // (not the square's)
            ls[0][2] = ls[0][1];
            ls.push(Vec::new());
        }
        let back = decode(&record(&g, &[sq.clone(), vec![Ring::Plain]].concat(), MAGIC));
        assert!(same(back[0].g.as_ref().unwrap(), &g));
        // GR1: every ring's points, as written before #689.
        let mut old = MAGIC_1.to_vec();
        uv(&mut old, 1);
        old.push(1);
        uv(&mut old, 7);
        uv(&mut old, 1 << 6);
        old.push(0);
        uv(&mut old, 0);
        geom(&mut old, &sample().0);
        assert!(same(decode(&old)[0].g.as_ref().unwrap(), &sample().0));
    }
}
