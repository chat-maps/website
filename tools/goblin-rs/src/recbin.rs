// SPDX-License-Identifier: AGPL-3.0-only
// tools/goblin/recbin.mjs, byte for byte: a sidecar tile's records in binary (tileExt
// "rec.zst"), written by the build (build.rs Rec::write_bin) and read by themed and kinds.
// Its comments say what each byte is.

use crate::codec::{Rec, Ring};
use crate::geometry::{cell, from_cell, Geom, Pt};
use crate::jsmath;

pub const MAGIC: &[u8; 4] = b"GR1\n";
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

pub fn geom(out: &mut Vec<u8>, g: &Geom) {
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
    let s = scale_of(ls.iter().flat_map(|l| l.iter().flat_map(|p| p.iter())));
    out.push(s);
    let (mut px, mut py) = (0i64, 0i64);
    let mut pts = |out: &mut Vec<u8>, l: &[Pt]| {
        uv(out, l.len() as u64);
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
        let mut pts = |r: &mut Self| -> Vec<Pt> {
            let n = r.uv();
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

/// Bytes (recbin.mjs encodeRecords's, or Rec::write_bin's) -> the records.
pub fn decode(b: &[u8]) -> Vec<Rec> {
    assert!(b.starts_with(MAGIC), "recbin: not a records file");
    let mut r = Reader { b, i: MAGIC.len() };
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
        if has("g") {
            rec.g = Some(r.geom());
        }
        if has("o") {
            rec.o = Some(r.geom());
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
