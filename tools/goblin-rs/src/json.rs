// SPDX-License-Identifier: AGPL-3.0-only
// Output as JSON.stringify writes it: numbers as JS prints them (ryu-js),
// strings escaped as JS escapes them, and an object's keys in JS's order
// (array-index keys first, ascending, then the rest as inserted).

use crate::geometry::{Geom, Pt};

pub fn num(out: &mut String, v: f64) {
    if !v.is_finite() {
        out.push_str("null");
        return;
    }
    if v == 0.0 {
        out.push('0'); // (-0 too)
        return;
    }
    let mut b = ryu_js::Buffer::new();
    out.push_str(b.format(v));
}

/// A whole number.
pub fn int(out: &mut String, mut v: u64) {
    let mut b = [0u8; 20];
    let mut i = b.len();
    loop {
        i -= 1;
        b[i] = b'0' + (v % 10) as u8;
        v /= 10;
        if v == 0 {
            break;
        }
    }
    out.push_str(std::str::from_utf8(&b[i..]).unwrap());
}
/// The same, maybe negative.
pub fn signed(out: &mut String, v: i64) {
    if v < 0 {
        out.push('-');
    }
    int(out, v.unsigned_abs());
}
pub fn string(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Is `k` an array index ("0" to "4294967294", no leading zeros)? JS objects
/// list those keys first, by value.
fn array_index(k: &str) -> Option<u32> {
    if k.is_empty() || k.len() > 10 || !k.bytes().all(|b| b.is_ascii_digit()) || (k.len() > 1 && k.starts_with('0')) {
        return None;
    }
    let v: u64 = k.parse().ok()?;
    if v < 4294967295 { Some(v as u32) } else { None }
}

/// Keys (insertion order, unique) in a JS object's order.
pub fn key_order<'a>(keys: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let keys: Vec<&str> = keys.collect();
    let mut idx: Vec<(u32, &str)> = keys.iter().filter_map(|k| array_index(k).map(|v| (v, *k))).collect();
    idx.sort();
    idx.into_iter().map(|(_, k)| k).chain(keys.iter().copied().filter(|k| array_index(k).is_none())).collect()
}

/// Key-value pairs (insertion order, keys unique) as a JS object's JSON.
pub fn object_of_strings(out: &mut String, kvs: &[(&str, &str)]) {
    let mut idx: Vec<(u32, usize)> = kvs.iter().enumerate().filter_map(|(i, (k, _))| array_index(k).map(|v| (v, i))).collect();
    idx.sort();
    let order: Vec<usize> = idx.iter().map(|&(_, i)| i).chain((0..kvs.len()).filter(|&i| array_index(kvs[i].0).is_none())).collect();
    out.push('{');
    for (n, &i) in order.iter().enumerate() {
        if n > 0 {
            out.push(',');
        }
        string(out, kvs[i].0);
        out.push(':');
        string(out, kvs[i].1);
    }
    out.push('}');
}

pub fn pt(out: &mut String, p: &Pt) {
    out.push('[');
    num(out, p[0]);
    out.push(',');
    num(out, p[1]);
    out.push(']');
}

fn pts(out: &mut String, ps: &[Pt]) {
    out.push('[');
    for (i, p) in ps.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        pt(out, p);
    }
    out.push(']');
}

fn list<T>(out: &mut String, xs: &[T], f: impl Fn(&mut String, &T)) {
    out.push('[');
    for (i, x) in xs.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        f(out, x);
    }
    out.push(']');
}

pub fn geom(out: &mut String, g: &Geom) {
    let (ty, body): (&str, Box<dyn Fn(&mut String)>) = match g {
        Geom::Point(p) => ("Point", Box::new(move |o: &mut String| pt(o, p))),
        Geom::MultiPoint(ps) => ("MultiPoint", Box::new(move |o: &mut String| pts(o, ps))),
        Geom::LineString(ps) => ("LineString", Box::new(move |o: &mut String| pts(o, ps))),
        Geom::MultiLineString(ls) => ("MultiLineString", Box::new(move |o: &mut String| list(o, ls, |o, l| pts(o, l)))),
        Geom::Polygon(rs) => ("Polygon", Box::new(move |o: &mut String| list(o, rs, |o, r| pts(o, r)))),
        Geom::MultiPolygon(ps) => ("MultiPolygon", Box::new(move |o: &mut String| list(o, ps, |o, p| list(o, p, |o, r| pts(o, r))))),
        Geom::GeometryCollection(gs) => {
            out.push_str("{\"type\":\"GeometryCollection\",\"geometries\":");
            list(out, gs, |o, g| geom(o, g));
            out.push('}');
            return;
        }
    };
    out.push_str("{\"type\":\"");
    out.push_str(ty);
    out.push_str("\",\"coordinates\":");
    body(out);
    out.push('}');
}
