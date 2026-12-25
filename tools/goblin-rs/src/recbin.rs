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
fn scale_of<'a>(values: impl Iterator<Item = &'a f64> + Clone) -> u8 {
    let v: Vec<f64> = values.clone().copied().collect();
    if !v.is_empty() && v.len() % 2 == 0 && v.chunks(2).all(|p| { let (x, y) = cell(&[p[0], p[1]]); from_cell(x, y) == [p[0], p[1]] }) {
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
    let s = scale_of(values.iter());
    out.push(s);
    if s == 3 {
        for p in values.chunks(2) {
            let (x, y) = cell(&[p[0], p[1]]);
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
            let Some(Ring::Square(v)) = sq.and_then(|s| s.get(i)) else { return None };
            if ty < 2 || l.len() < 2 {
                return None;
            }
            let (ex, ey) = crate::square::eighth(&l[0]);
            let k = l.len() - 1;
            (square_points(crate::square::from_eighth(ex, ey), v, k).as_deref() == Some(l)).then_some((ex, ey, k))
        })
        .collect();
    let s = scale_of(ls.iter().zip(&squares).filter(|(_, q)| q.is_none()).flat_map(|(l, _)| l.iter().flat_map(|p| p.iter())));
    out.push(s);
    let (mut px, mut py) = (0i64, 0i64);
    let mut li = 0usize;
    let mut pts = |out: &mut Vec<u8>, l: &[Pt]| {
        let square = squares[li];
        li += 1;
        if let Some((ex, ey, k)) = square {
            let mostly = matches!(sq.and_then(|q| q.get(li - 1)), Some(Ring::Square(v)) if v[0] < 0);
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
            let (x, y) = if s == 3 { cell(p) } else { (q(p[0], s), q(p[1], s)) };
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
/// Junctions (by index): a count, then each one's index from the one before, and its
/// node's ID from the one before (zigzag).
pub fn junctions(out: &mut Vec<u8>, j: &[(u32, u64)]) {
    uv(out, j.len() as u64);
    let (mut li, mut lid) = (0u32, 0i64);
    for &(i, id) in j {
        uv(out, (i - li) as u64);
        sv(out, id as i64 - lid);
        li = i;
        lid = id as i64;
    }
}
pub fn rings(out: &mut Vec<u8>, sq: &[Ring]) {
    uv(out, sq.len() as u64);
    for x in sq {
        match x {
            Ring::Plain => out.push(0),
            Ring::Fine => out.push(1),
            Ring::Square(v) => {
                out.push(2);
                uv(out, v.len() as u64);
                for &n in v {
                    sv(out, n);
                }
            }
        }
    }
}

struct Reader<'a> {
    b: &'a [u8],
    i: usize,
    /// GR2's (#689): a squared ring may be its first corner alone.
    v2: bool,
    /// Those of the shape read last: (its list, first corner in eighths, corners), to make once sq is read.
    squares: Vec<(usize, i64, i64, usize)>,
    /// The shape being read's lines' cells (Rec::gc), if they're wanted: a list a line,
    /// empty for one not written in cells (or squared).
    cells: Option<Vec<Vec<crate::codec::Cell>>>,
}
impl Reader<'_> {
    fn byte(&mut self) -> u8 {
        self.i += 1;
        self.b[self.i - 1]
    }
    fn uv(&mut self) -> u64 {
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
    fn sv(&mut self) -> i64 {
        let v = self.uv();
        if v % 2 == 1 { -(((v + 1) / 2) as i64) } else { (v / 2) as i64 }
    }
    fn str(&mut self) -> String {
        let n = self.uv() as usize;
        self.i += n;
        String::from_utf8(self.b[self.i - n..self.i].to_vec()).expect("recbin: a string not UTF-8")
    }
    fn f64(&mut self) -> f64 {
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
                if let (Some(c), true) = (&mut r.cells, ty != 0) {
                    c.push(Vec::new());
                }
                return Vec::new();
            }
            // (Its cells too, if wanted and it's in cells: a point alone isn't a line.)
            let mut cs = Vec::with_capacity(if r.cells.is_some() && s == 3 && ty != 0 { n as usize } else { 0 });
            let keep = cs.capacity() > 0;
            let v = (0..n)
                .map(|_| {
                    if s == 2 {
                        return [r.f64(), r.f64()];
                    }
                    px += r.sv();
                    py += r.sv();
                    if s == 3 {
                        if keep {
                            cs.push((px, py));
                        }
                        return from_cell(px, py);
                    }
                    let k = SCALES[s as usize];
                    [px as f64 / k, py as f64 / k]
                })
                .collect();
            if let (Some(c), true) = (&mut r.cells, ty != 0) {
                c.push(cs);
            }
            v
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
    let mut r = Reader { b, i: 1, v2: true, squares: Vec::new(), cells: None };
    (b[0], r.uv())
}

/// Bytes (recbin.mjs encodeRecords's, or Rec::write_bin's) -> the records.
pub fn decode(b: &[u8]) -> Vec<Rec> {
    decode_as(b, false)
}
/// decode's, each with its shapes' points as cells too (Rec::gc, oc), for who'd else work
/// them out again: themed. (Twice the points' memory while the records are held.)
pub fn decode_cells(b: &[u8]) -> Vec<Rec> {
    decode_as(b, true)
}
fn decode_as(b: &[u8], cells: bool) -> Vec<Rec> {
    assert!(b.starts_with(MAGIC) || b.starts_with(MAGIC_1), "recbin: not a records file");
    let mut r = Reader { b, i: MAGIC.len(), v2: b.starts_with(MAGIC), squares: Vec::new(), cells: None };
    // (A shape's cells, read: none if no line of it had any.)
    let got = |r: &mut Reader| r.cells.take().filter(|c| c.iter().any(|l| !l.is_empty()));
    let n = r.uv() as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let t = r.byte();
        let id = r.uv() as i64;
        let flags = r.uv();
        let has = |k: &str| flags >> FIELDS.iter().position(|f| *f == k).unwrap() & 1 == 1;
        let tl = r.byte();
        let k = r.uv();
        let tags = (0..k).map(|_| (r.str(), r.str())).collect();
        let mut rec = Rec { t, id, tags, p: None, b: None, tl, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None, gc: None, oc: None };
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
            r.cells = cells.then(Vec::new);
            rec.g = Some(r.geom());
            rec.gc = got(&mut r);
        }
        let squares = std::mem::take(&mut r.squares);
        if has("o") {
            r.cells = cells.then(Vec::new);
            rec.o = Some(r.geom());
            rec.oc = got(&mut r);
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
                        _ => {
                            let k = r.uv();
                            Ring::Square((0..k).map(|_| r.sv()).collect())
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
                let Some(Ring::Square(v)) = sq.get(li) else { panic!("recbin: ring {li} squared, its sq not") };
                *ls[li] = square_points(crate::square::from_eighth(ex, ey), v, if k > 0 { k } else { 0 }).expect("recbin: a squared ring's numbers don't add up");
            }
        }
        if has("pa") {
            let mut last = 0u64;
            rec.pa = Some((0..r.uv()).map(|_| { last += r.uv(); last }).collect());
        }
        if has("j") {
            let (mut li, mut lid) = (0u32, 0i64);
            rec.j = Some((0..r.uv()).map(|_| { li += r.uv() as u32; lid += r.sv(); (li, lid as u64) }).collect());
        }
        out.push(rec);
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
            sq: Some(vec![Ring::Plain, Ring::Square(vec![30, -60])]),
            pa: Some(vec![3, 10]),
            j: Some(vec![(0, 99), (2, 7)]),
            gc: None,
            oc: None,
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
        let sq = |s: &Option<Vec<Ring>>| s.as_ref().unwrap().iter().map(|q| match q { Ring::Plain => "0".to_string(), Ring::Fine => "1".to_string(), Ring::Square(v) => format!("{v:?}") }).collect::<Vec<_>>();
        assert_eq!(sq(&x.sq), sq(&r.sq));
        let mut b = MAGIC.to_vec();
        uv(&mut b, 1);
        write(&mut b, x);
        assert_eq!(a, b);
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
        (Geom::Polygon(vec![a, b, c]), vec![Ring::Square(sq), Ring::Square(mo), Ring::Plain])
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
    // decode_cells: the same records as decode, each line's cells its points' (and none for
    // a squared ring, a point, or a shape not written in cells), by sq's numbers.
    #[test]
    fn cells_as_points() {
        use crate::geometry::{cell, grid};
        let on = |ps: &[[f64; 2]]| -> Vec<Pt> { ps.iter().map(|&p| grid(p)).collect() };
        let ring = on(&[[-80.52, 43.47], [-80.51, 43.47], [-80.51, 43.48], [-80.52, 43.47]]);
        let line = on(&[[-80.5, 43.4], [-80.4, 43.5], [-80.3, 43.45]]);
        let off = vec![[-80.123456789, 43.1], [1.0 / 3.0, 43.2]];
        let rec = |g: Geom, o: Option<Geom>| Rec { t: 1, id: 1, tags: vec![("k".into(), "v".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(g), o, m: None, sq: None, pa: None, j: None, gc: None, oc: None };
        let recs = [
            rec(Geom::MultiPolygon(vec![vec![ring.clone(), ring.clone()], vec![ring.clone()]]), Some(Geom::LineString(line.clone()))),
            rec(Geom::GeometryCollection(vec![Geom::Point(line[0]), Geom::MultiPoint(line.clone()), Geom::Polygon(vec![ring.clone()])]), None),
            rec(Geom::LineString(off.clone()), Some(Geom::MultiLineString(vec![line.clone(), line.clone()]))),
        ];
        let mut b = MAGIC.to_vec();
        uv(&mut b, recs.len() as u64);
        recs.iter().for_each(|r| write(&mut b, r));
        let (plain, with) = (decode(&b), decode_cells(&b));
        let cs = |l: &[Pt]| -> Vec<crate::codec::Cell> { l.iter().map(cell).collect() };
        assert!(plain.iter().all(|r| r.gc.is_none() && r.oc.is_none()));
        assert_eq!(with[0].gc, Some(vec![cs(&ring), cs(&ring), cs(&ring)]));
        assert_eq!(with[0].oc, Some(vec![cs(&line)]));
        // (The point isn't a line: the multipoint is the first.)
        assert_eq!(with[1].gc, Some(vec![cs(&line), cs(&ring)]));
        // (Not on the grid: not written in cells, so none.)
        assert_eq!(with[2].gc, None);
        assert_eq!(with[2].oc, Some(vec![cs(&line), cs(&line)]));
        for (p, w) in plain.iter().zip(&with) {
            let (mut a, mut c) = (Vec::new(), Vec::new());
            write(&mut a, p);
            write(&mut c, w);
            assert_eq!(a, c);
        }
    }

}
