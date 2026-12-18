// SPDX-License-Identifier: AGPL-3.0-only
// tools/goblin/kinds.mjs (and kindtree.mjs), byte for byte with GZIP=node: a goblin
// sidecar's by-kind copy (#333), or with COPY=areas its named-areas copy (#383). Their
// comments say what each step is for and why.
//   goblin-rs kinds SIDECAR_JSON_DIR GOBLIN_DIR   [COPY=areas, JOBS, PART_MAX, KEYS=all,
//   GRID=1, SPLIT_BITS, CELL_MAX, TMP_DIR; BLOCK_KB, CELL_BITS, DIR_KB, ROOT, TOP, CAP, CAP_BLOCK]
// Two differences: blocks and directory pieces are gzipped as the pack is (libdeflate;
// GZIP=node for Node's level 9, as CI compares), and a cell is split in four past
// CELL_MAX (350e6, about the JS's 64e6 gzipped) bytes of its records' JSON as written here, not gzipped (as the JS's are, which
// depends on how its workers' writes fell). The round trip of each block is left to CI.
// GOBLIN_DIR's tiles must be listed in its index.json (goblin-rs themed's), not tiles.bin.

use crate::codec::{encode, Rec, Ring};
use crate::geometry::{all_points, Geom};
use crate::gzip::pack_gzip;
use crate::json;
use crate::jsmath;
use crate::keys::query_keys;
use crate::records::Parser;
use crate::simplify::simplified;
use crate::themed::{is_big, js_json, on_grid, read_tile, GridStats};
use crate::themes::{head_of, js_cmp, theme_of};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::os::unix::fs::FileExt;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

fn env_num(k: &str) -> Option<f64> {
    std::env::var(k).ok().map(|v| if v.trim().is_empty() { 0.0 } else { v.trim().parse().unwrap_or(f64::NAN) })
}
/// Number(process.env.K) || d.
fn env_or(k: &str, d: f64) -> f64 {
    env_num(k).filter(|v| *v != 0.0 && !v.is_nan()).unwrap_or(d)
}

/// kindtree.mjs OPTIONS.
struct Opts {
    block: f64,
    cell_bits: u32,
    dir: f64,
    root: usize,
    top: usize,
    cap: usize,
    cap_block: usize,
}
fn options() -> Opts {
    Opts {
        block: env_or("BLOCK_KB", 128.0) * 1024.0,
        cell_bits: env_num("CELL_BITS").map_or(8, |v| v as u32),
        dir: env_or("DIR_KB", 1024.0) * 1024.0,
        root: env_or("ROOT", 64.0) as usize,
        top: env_or("TOP", 4096.0) as usize,
        cap: env_or("CAP", 32.0) as usize,
        cap_block: env_or("CAP_BLOCK", 256.0) as usize,
    }
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

// ---------- js/goblin/kinds.js ----------

const KIND_KEYS: [&str; 25] = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse", "natural", "waterway", "boundary", "route", "type", "aeroway", "piste:type", "golf", "power", "barrier"];
fn kind_of(r: &Rec) -> String {
    for k in KIND_KEYS {
        if let Some(v) = r.tag(k) {
            return format!("{k}={v}");
        }
    }
    "~".into()
}
fn in_kinds(r: &Rec) -> bool {
    matches!(theme_of(r), 0 | 4 | 6)
}

// ---------- kinds.mjs ----------

/// JS's String.prototype.trim's white space.
fn js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}
fn polygon(g: &Option<Geom>) -> bool {
    matches!(g, Some(Geom::Polygon(_) | Geom::MultiPolygon(_)))
}
fn named_area(r: &Rec, huge: bool) -> bool {
    r.tag("name").is_some_and(|n| !n.trim_matches(js_space).is_empty()) && (polygon(&r.g) || r.o.is_some() || huge)
}
fn size_class(b: &[f64; 4]) -> String {
    let z = (360.0 / (b[2] - b[0]).max((b[3] - b[1]) * 2.0).max(1e-9)).log2().floor() as i64;
    format!("areas z{:02}", 14.min(4.max(z - (z % 2))))
}

/// kindtree.mjs morton: 16 bits a side.
fn morton(x: f64, y: f64) -> u64 {
    let (xx, yy) = ((((x + 180.0) / 360.0) * 65535.0).floor() as i64, (((y + 90.0) / 180.0) * 65535.0).floor() as i64);
    let mut m = 0u64;
    for i in (0..16).rev() {
        m = m * 4 + (((xx >> i) & 1) * 2 + ((yy >> i) & 1)) as u64;
    }
    m
}

/// codec.js boxOf: a shape's box on the codec's grid, if it has points.
fn codec_box(g: &Geom) -> Option<[f64; 4]> {
    let mut pts = Vec::new();
    all_points(g, &mut pts);
    let (mut w, mut s, mut e, mut n) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for [lon, lat] in pts {
        let (x, y) = (jsmath::round(lon * 1e5), jsmath::round(lat * 1e5));
        if x < w { w = x; }
        if x > e { e = x; }
        if y < s { s = y; }
        if y > n { n = y; }
    }
    (w <= e).then(|| [w / 1e5, s / 1e5, e / 1e5, n / 1e5])
}

/// JSON.stringify(record): what kinds.mjs weighs a record by (its length).
fn rec_json(r: &Rec) -> String {
    let mut o = String::from("{\"t\":");
    json::string(&mut o, ["n", "w", "r"][r.t as usize]);
    o.push_str(&format!(",\"id\":{},\"tags\":", r.id));
    let kv: Vec<(&str, &str)> = r.tags.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    json::object_of_strings(&mut o, &kv);
    if let Some(b) = &r.b {
        o.push_str(",\"b\":[");
        for (i, v) in b.iter().enumerate() {
            if i > 0 {
                o.push(',');
            }
            json::num(&mut o, *v);
        }
        o.push(']');
    }
    if let Some(p) = &r.p {
        o.push_str(",\"p\":");
        json::pt(&mut o, p);
    }
    match r.tl {
        1 => o.push_str(",\"tl\":true"),
        2 => o.push_str(",\"tl\":\"blob\""),
        _ => {}
    }
    for (k, v) in [("pt", r.pt), ("wz", r.wz.map(u32::from)), ("ca", r.ca), ("cl", r.cl)] {
        if let Some(v) = v {
            o.push_str(&format!(",\"{k}\":{v}"));
        }
    }
    for (k, g) in [("g", &r.g), ("o", &r.o)] {
        if let Some(g) = g {
            o.push_str(&format!(",\"{k}\":"));
            json::geom(&mut o, g);
        }
    }
    if let Some(m) = &r.m {
        o.push_str(",\"m\":[");
        for (i, (t, id, role)) in m.iter().enumerate() {
            if i > 0 {
                o.push(',');
            }
            o.push('[');
            json::string(&mut o, ["n", "w", "r"][*t as usize]);
            o.push_str(&format!(",{id},"));
            json::string(&mut o, role);
            o.push(']');
        }
        o.push(']');
    }
    if let Some(sq) = &r.sq {
        o.push_str(",\"sq\":[");
        for (i, x) in sq.iter().enumerate() {
            if i > 0 {
                o.push(',');
            }
            match x {
                Ring::Plain => o.push('0'),
                Ring::Fine => o.push('1'),
                Ring::Square(v) => o.push_str(&format!("[{}]", v.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(","))),
            }
        }
        o.push(']');
    }
    o.push('}');
    o
}

fn read_u32(r: &mut impl Read) -> Option<u32> {
    let mut b = [0u8; 4];
    match r.read_exact(&mut b) {
        Ok(()) => Some(u32::from_le_bytes(b)),
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => None,
        Err(e) => panic!("kinds: {e}"),
    }
}

/// A record as pass 1 leaves it: its kind, where it is, where it was, and its JSON.
struct Line {
    kind: String,
    m: u64,
    tile: u64,
    n: u64,
    bx: [f64; 4],
    big: Vec<Value>,
    json: String,
}
impl Line {
    fn write(&self, out: &mut Vec<u8>) {
        let mut meta = String::new();
        json::string(&mut meta, &self.kind);
        meta.push_str(&format!(",{},{},{}", self.m, self.tile, self.n));
        for v in &self.bx {
            meta.push(',');
            meta.push_str(&format!("{:?}", v.to_bits()));
        }
        meta.push(',');
        js_json(&mut meta, &Value::Array(self.big.clone()));
        out.extend_from_slice(&(meta.len() as u32).to_le_bytes());
        out.extend_from_slice(meta.as_bytes());
        out.extend_from_slice(&(self.json.len() as u32).to_le_bytes());
        out.extend_from_slice(self.json.as_bytes());
    }
    fn read(r: &mut impl Read) -> Option<(Line, usize)> {
        let n = read_u32(r)? as usize;
        let mut meta = vec![0u8; n];
        r.read_exact(&mut meta).unwrap();
        let j = read_u32(r).unwrap() as usize;
        let mut js = vec![0u8; j];
        r.read_exact(&mut js).unwrap();
        let v: Value = serde_json::from_slice(&format!("[{}]", std::str::from_utf8(&meta).unwrap()).into_bytes()).unwrap();
        let a = v.as_array().unwrap();
        let bits = |i: usize| f64::from_bits(a[i].as_u64().unwrap());
        Some((
            Line { kind: a[0].as_str().unwrap().into(), m: a[1].as_u64().unwrap(), tile: a[2].as_u64().unwrap(), n: a[3].as_u64().unwrap(), bx: [bits(4), bits(5), bits(6), bits(7)], big: a[8].as_array().unwrap().clone(), json: String::from_utf8(js).unwrap() },
            8 + n + j,
        ))
    }
}

struct Ctx {
    src: String,
    areas: bool,
    grid: bool,
    split_bits: u32,
    tips: Vec<String>,
    tiles: Vec<Value>,
    parts: Vec<(File, u64)>,
}

/// Pass 1: a tile's records, by cell.
fn split(c: &Ctx, ext: &str, k: usize, out: &mut HashMap<u64, Vec<u8>>, sizes: &mut HashMap<u64, usize>) {
    let raw = read_tile(&c.src, ext, &c.tips[k]);
    let mut all = Parser::new(&raw).records().unwrap_or_else(|e| panic!("{e}"));
    if c.grid {
        let mut st = GridStats::default();
        for r in &mut all {
            on_grid(r, &mut st);
        }
    }
    let t = &c.tiles[k];
    let num = |v: &Value| v.as_f64().unwrap_or(0.0) as u64;
    let offset = num(&t["offset"]);
    let head_len = num(&t["head"]) as usize;
    let (fd, start) = c.parts.iter().filter(|p| p.1 <= offset).last().unwrap_or(&c.parts[0]);
    let mut buf = vec![0u8; head_len];
    fd.read_exact_at(&mut buf, offset - start).unwrap();
    let mut head = Vec::new();
    flate2::read::GzDecoder::new(&buf[..]).read_to_end(&mut head).unwrap();
    let head: Value = serde_json::from_slice(&head).unwrap();
    let end = offset + head_len as u64 + num(&t["wayNames"]) + t["chunks"].as_array().unwrap().iter().map(num).sum::<u64>();
    let mut bigs: HashMap<String, Vec<Vec<Value>>> = HashMap::new();
    for b in head["big"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let b = b.as_array().unwrap();
        let mut key = String::new();
        js_json(&mut key, &b[0]);
        js_json(&mut key, &b[1]);
        bigs.entry(key).or_default().push(vec![b[0].clone(), b[1].clone(), b[2].clone(), Value::from(end + num(&b[3])), b[4].clone()]);
    }
    for (n, r0) in all.iter().enumerate() {
        let mut r = r0.clone();
        if r.g.as_ref().is_some_and(is_big) {
            r.g = None;
            r.sq = None;
        }
        if r.o.as_ref().is_some_and(is_big) {
            r.o = None;
        }
        let key = format!("\"{}\"{}", ["n", "w", "r"][r0.t as usize], r0.id);
        if if c.areas { !named_area(r0, bigs.contains_key(&key)) } else { !in_kinds(&r) } {
            continue;
        }
        let mut huge: Option<Vec<Vec<Value>>> = bigs.get(&key).cloned();
        if c.areas && r.o.is_none() {
            if let Some(h) = &huge {
                let has = |k: &str| h.iter().any(|b| b[2].as_str() == Some(k));
                let full = if has("o") { r0.o.as_ref() } else if polygon(&r0.g) && has("g") { r0.g.as_ref() } else { None };
                if let Some((g, tol)) = full.and_then(simplified) {
                    r.o = Some(g);
                    huge = Some(h.iter().map(|b| b.iter().cloned().chain([Value::from(tol)]).collect()).collect());
                }
            }
        }
        let bx = match &r.g {
            Some(g) => codec_box(g),
            None => r.b,
        }
        .or(r.p.map(|p| [p[0], p[1], p[0], p[1]]));
        let Some(bx) = bx else { continue };
        let m = morton((bx[0] + bx[2]) / 2.0, (bx[1] + bx[3]) / 2.0);
        let cell = m / 4u64.pow(16 - c.split_bits);
        let line = Line {
            kind: if c.areas { size_class(&bx) } else { kind_of(&r) },
            m,
            tile: k as u64,
            n: n as u64,
            bx,
            big: huge.map_or(Vec::new(), |h| h.into_iter().map(Value::Array).collect()),
            json: rec_json(&r),
        };
        let o = out.entry(cell).or_default();
        let before = o.len();
        line.write(o);
        *sizes.entry(cell).or_default() += o.len() - before;
    }
}

// ---------- kindtree.mjs ----------

#[derive(Clone, PartialEq)]
enum V {
    S(String),
    T,
    N,
}
/// A summary's entry: [value, types, themes, named types, named themes].
#[derive(Clone)]
struct E(V, [i64; 4]);
/// [types, themes, { key: entries }], its keys in a JS object's order.
#[derive(Clone)]
struct Summary(i64, i64, Vec<(String, Vec<E>)>);

fn entries_json(out: &mut String, es: &[E]) {
    out.push('[');
    for (i, E(v, a)) in es.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push('[');
        match v {
            V::S(s) => json::string(out, s),
            V::T => out.push_str("true"),
            V::N => out.push_str("null"),
        }
        let n = if a[2] == a[0] && a[3] == a[1] { 2 } else { 4 };
        for x in &a[..n] {
            out.push_str(&format!(",{x}"));
        }
        out.push(']');
    }
    out.push(']');
}
fn summary_json(out: &mut String, s: &Summary) {
    out.push_str(&format!("[{},{},{{", s.0, s.1));
    for (i, (k, es)) in s.2.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        json::string(out, k);
        out.push(':');
        entries_json(out, es);
    }
    out.push_str("}]");
}
/// compact's: [types, themes, own, [[keys, entries]]].
fn compact_json(out: &mut String, s: &Summary) {
    let mut same: Vec<(String, Vec<&str>)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for (k, es) in &s.2 {
        let mut j = String::new();
        entries_json(&mut j, es);
        match at.get(&j) {
            Some(&i) => same[i].1.push(k),
            None => {
                at.insert(j.clone(), same.len());
                same.push((j, vec![k]));
            }
        }
    }
    out.push_str(&format!("[{},{},{{", s.0, s.1));
    let mut first = true;
    for (k, es) in &s.2 {
        let mut j = String::new();
        entries_json(&mut j, es);
        if same[at[&j]].1.len() == 1 {
            if !first {
                out.push(',');
            }
            first = false;
            json::string(out, k);
            out.push(':');
            out.push_str(&j);
        }
    }
    out.push_str("},[");
    let mut first = true;
    for (j, keys) in &same {
        if keys.len() > 1 {
            if !first {
                out.push(',');
            }
            first = false;
            out.push_str("[[");
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                json::string(out, k);
            }
            out.push_str("],");
            out.push_str(j);
            out.push(']');
        }
    }
    out.push_str("]]");
}

/// summaryOf(headOf(records).probes).
fn summary_of(head: &Value) -> Summary {
    let (mut types, mut themes) = (0i64, 0i64);
    for p in head["probes"].as_array().unwrap() {
        types |= p[2].as_i64().unwrap();
        themes |= p[3].as_i64().unwrap();
    }
    let cols = crate::columns::columns_of(head)
        .into_iter()
        .map(|(k, j)| {
            let v: Value = serde_json::from_str(&j).unwrap();
            let es = v
                .as_array()
                .unwrap()
                .iter()
                .map(|e| {
                    let e = e.as_array().unwrap();
                    let v = match &e[0] {
                        Value::String(s) => V::S(s.clone()),
                        Value::Bool(true) => V::T,
                        _ => V::N,
                    };
                    let n = |i: usize| e[i].as_i64().unwrap();
                    E(v, if e.len() > 3 { [n(1), n(2), n(3), n(4)] } else { [n(1), n(2), n(1), n(2)] })
                })
                .collect();
            (k, es)
        })
        .collect();
    Summary(types, themes, cols)
}

/// kindtree.mjs merged.
fn merged(list: &[&Summary], cap: usize) -> Summary {
    let (mut types, mut themes) = (0, 0);
    let mut keys: Vec<&str> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for s in list {
        types |= s.0;
        themes |= s.1;
        for (k, _) in &s.2 {
            if seen.insert(k) {
                keys.push(k);
            }
        }
    }
    keys.sort_by(|a, b| js_cmp(a, b));
    let mut cols: Vec<(String, Vec<E>)> = Vec::new();
    for k in json::key_order(keys.iter().copied()) {
        let mut m: Vec<E> = Vec::new();
        let mut add = |v: &V, a: [i64; 4]| {
            let e = match m.iter_mut().position(|e| &e.0 == v) {
                Some(i) => &mut m[i],
                None => {
                    m.push(E(v.clone(), [0; 4]));
                    m.last_mut().unwrap()
                }
            };
            for i in 0..4 {
                e.1[i] |= a[i];
            }
        };
        for s in list {
            match s.2.iter().find(|(c, _)| c == k) {
                Some((_, es)) => es.iter().for_each(|e| add(&e.0, e.1)),
                None => add(&V::N, [s.0, s.1, s.0, s.1]),
            }
        }
        if m.iter().filter(|e| matches!(e.0, V::S(_))).count() > cap {
            let mut some = E(V::T, [0; 4]);
            m.retain(|e| {
                if matches!(e.0, V::N) {
                    return true;
                }
                for i in 0..4 {
                    some.1[i] |= e.1[i];
                }
                false
            });
            m.push(some);
        }
        cols.push((k.to_string(), m));
    }
    Summary(types, themes, cols)
}

/// A ref: [bbox, at, length, summary, level, big(, base, dirBase)].
#[derive(Clone)]
struct Ref {
    bx: [f64; 4],
    at: u64,
    len: u64,
    sum: Summary,
    level: u32,
    big: Vec<Value>,
    base: Option<(u64, u64)>,
}
fn ref_json(out: &mut String, r: &Ref, written: bool) {
    out.push_str("[[");
    for (i, v) in r.bx.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        json::num(out, *v);
    }
    out.push_str(&format!("],{},{},", r.at, r.len));
    if written {
        compact_json(out, &r.sum);
    } else {
        summary_json(out, &r.sum);
    }
    out.push_str(&format!(",{},", r.level));
    js_json(out, &Value::Array(r.big.clone()));
    if let Some((a, b)) = r.base {
        out.push_str(&format!(",{a},{b}"));
    }
    out.push(']');
}
fn box_of<'a>(boxes: impl Iterator<Item = &'a [f64; 4]>) -> [f64; 4] {
    boxes.fold([180.0, 90.0, -180.0, -90.0], |b, x| [b[0].min(x[0]), b[1].min(x[1]), b[2].max(x[2]), b[3].max(x[3])])
}

#[derive(Default)]
struct Stats {
    blocks: u64,
    block_bytes: u64,
    dir_bytes: u64,
}

struct Level {
    refs: Vec<Ref>,
    sizes: Vec<usize>,
    grouped: bool,
}
/// kindtree.mjs treeWriter.
struct Tree<'a, W: FnMut(&[u8]) -> u64> {
    levels: Vec<Level>,
    root: usize,
    o: &'a Opts,
    write: W,
}
impl<W: FnMut(&[u8]) -> u64> Tree<'_, W> {
    fn piece(&mut self, n: usize, list: Vec<Ref>, stats: &mut Stats) {
        let mut s = String::from("[");
        for (i, r) in list.iter().enumerate() {
            if i > 0 {
                s.push(',');
            }
            ref_json(&mut s, r, true);
        }
        s.push(']');
        let bytes = pack_gzip(s.as_bytes());
        stats.dir_bytes += bytes.len() as u64;
        let level = 1 + list.iter().map(|r| r.level).max().unwrap();
        let at = (self.write)(&bytes);
        let sum = merged(&list.iter().map(|r| &r.sum).collect::<Vec<_>>(), self.o.cap);
        self.push(n + 1, Ref { bx: box_of(list.iter().map(|r| &r.bx)), at, len: bytes.len() as u64, sum, level, big: Vec::new(), base: None }, stats);
    }
    fn full(&self, n: usize) -> usize {
        let lv = &self.levels[n];
        let mut size = 0.0;
        for i in 0..lv.refs.len() {
            size += lv.sizes[i] as f64;
            if size >= self.o.dir && i >= 1 {
                return i + 1;
            }
        }
        0
    }
    fn take(&mut self, n: usize, k: usize) -> Vec<Ref> {
        let lv = &mut self.levels[n];
        lv.sizes.drain(..k);
        lv.refs.drain(..k).collect()
    }
    fn push(&mut self, n: usize, r: Ref, stats: &mut Stats) {
        if self.levels.len() <= n {
            self.levels.push(Level { refs: Vec::new(), sizes: Vec::new(), grouped: false });
        }
        let mut s = String::new();
        ref_json(&mut s, &r, false);
        let lv = &mut self.levels[n];
        lv.refs.push(r);
        lv.sizes.push(utf16_len(&s));
        if lv.refs.len() > self.root {
            lv.grouped = true;
        }
        while self.levels[n].grouped {
            let k = self.full(n);
            if k == 0 {
                break;
            }
            let list = self.take(n, k);
            self.piece(n, list, stats);
        }
    }
    fn finish(mut self, stats: &mut Stats) -> Vec<Ref> {
        let mut n = 0;
        loop {
            if n >= self.levels.len() {
                return Vec::new();
            }
            if !self.levels[n].grouped {
                return std::mem::take(&mut self.levels[n].refs);
            }
            while !self.levels[n].refs.is_empty() {
                let k = match self.full(n) {
                    0 => self.levels[n].refs.len(),
                    k => k,
                };
                let list = self.take(n, k);
                self.piece(n, list, stats);
            }
            n += 1;
        }
    }
}
fn tree_of<W: FnMut(&[u8]) -> u64>(refs: Vec<Ref>, o: &Opts, root: usize, write: W, stats: &mut Stats) -> Vec<Ref> {
    let mut t = Tree { levels: Vec::new(), root, o, write };
    for r in refs {
        t.push(0, r, stats);
    }
    t.finish(stats)
}

// ---------- pass 2 ----------

/// A kind's blocks as they're made: the records of the one being filled.
struct Kind {
    cur: Vec<Line>,
    w: f64,
    /// Its blocks given out: (box, big), and once encoded, (offset in blocks.tmp, length, summary).
    blocks: Vec<([f64; 4], Vec<Value>)>,
}
struct Done {
    at: u64,
    len: u64,
    sum: Summary,
}

/// The pack being written, in parts of at most part_max (split between pieces).
struct Pack {
    dir: String,
    stem: String,
    part_max: u64,
    parts: Vec<(String, u64)>,
    fh: BufWriter<File>,
    offset: u64,
}
impl Pack {
    fn append(&mut self, bytes: &[u8]) -> u64 {
        let last = self.parts.last().unwrap().1;
        if self.offset > last && self.offset + bytes.len() as u64 - last > self.part_max {
            self.fh.flush().unwrap();
            let file = format!("{}.{}.pack", self.stem, self.parts.len());
            self.fh = BufWriter::new(File::create(format!("{}/{file}", self.dir)).unwrap());
            self.parts.push((file, self.offset));
        }
        self.fh.write_all(bytes).unwrap();
        let at = self.offset;
        self.offset += bytes.len() as u64;
        at
    }
}

pub fn run(src: &str, dir: &str) {
    let areas = std::env::var("COPY").is_ok_and(|v| v == "areas");
    let stem = if areas { "areas" } else { "kinds" };
    let tmp = std::env::var("TMP_DIR").unwrap_or_else(|_| format!("{dir}/{stem}.tmp"));
    let split_bits = env_num("SPLIT_BITS").map_or(6, |v| v as u32);
    let jobs = (env_or("JOBS", std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64) as usize).max(1);
    let part_max = env_or("PART_MAX", 4e6) as u64;
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let keys = if std::env::var("KEYS").is_ok_and(|v| v == "all") { None } else { Some(query_keys(std::path::Path::new(root))) };
    let o = options();
    let read_index = |d: &str| -> Value { serde_json::from_str(&std::fs::read_to_string(format!("{d}/index.json")).unwrap_or_else(|e| panic!("{d}/index.json: {e}"))).unwrap() };
    let mut index = read_index(dir);
    if index["format"].as_str() != Some("goblin-11") {
        panic!("kinds: {dir}: format {}: goblin-11 only (as goblin-rs encodes)", index["format"]);
    }
    let Some(tiles) = index["tiles"].as_array().cloned() else { panic!("kinds: {dir}: its tiles in tiles.bin: list them in index.json") };
    let src_index = read_index(src);
    let ext = src_index["tileExt"].as_str().unwrap_or("json.gz").to_string();
    // (Its parts, as written or listed: js/goblin/parts.js.)
    let parts: Vec<(String, u64)> = match (index["parts"].as_array(), index["pack"].as_str()) {
        (Some(ps), _) => ps.iter().enumerate().map(|(i, p)| match p.as_u64() {
            Some(start) => (format!("tiles.{i}.pack"), start),
            None => (p["file"].as_str().unwrap().to_string(), p["start"].as_u64().unwrap()),
        }).collect(),
        (None, Some(pack)) => vec![(pack.to_string(), 0)],
        _ => panic!("kinds: a packed sidecar only"),
    };
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    let ctx = Ctx {
        src: src.into(),
        areas,
        grid: std::env::var("GRID").map_or(true, |v| v != "1"),
        split_bits,
        tips: tiles.iter().map(|t| { let mut s = String::new(); js_json(&mut s, &t["tip"]); s }).collect(),
        tiles,
        parts: parts.iter().map(|(f, s)| (File::open(format!("{dir}/{f}")).unwrap_or_else(|e| panic!("{dir}/{f}: {e}")), *s)).collect(),
    };

    // Pass 1: each worker's records by cell, in its own files (zstd frames, appended).
    let next = AtomicUsize::new(0);
    let cell_sizes: Mutex<HashMap<u64, usize>> = Mutex::new(HashMap::new());
    std::thread::scope(|scope| {
        for me in 0..jobs {
            let (ctx, next, cell_sizes, ext, tmp) = (&ctx, &next, &cell_sizes, &ext, &tmp);
            scope.spawn(move || {
                let mut out: HashMap<u64, Vec<u8>> = HashMap::new();
                let mut sizes: HashMap<u64, usize> = HashMap::new();
                let flush = |out: &mut HashMap<u64, Vec<u8>>| {
                    for (c, b) in out.drain() {
                        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(format!("{tmp}/{c}.{me}")).unwrap();
                        f.write_all(&zstd::encode_all(&b[..], 1).unwrap()).unwrap();
                    }
                };
                loop {
                    let k = next.fetch_add(1, Ordering::Relaxed);
                    if k >= ctx.tips.len() {
                        break;
                    }
                    split(ctx, ext, k, &mut out, &mut sizes);
                    if out.values().map(Vec::len).sum::<usize>() > 64 << 20 {
                        flush(&mut out);
                    }
                    if k % 100 == 99 {
                        eprintln!("{}/{} tiles", k + 1, ctx.tips.len());
                    }
                }
                flush(&mut out);
                let mut all = cell_sizes.lock().unwrap();
                for (c, n) in sizes {
                    *all.entry(c).or_default() += n;
                }
            });
        }
    });
    let cell_sizes = cell_sizes.into_inner().unwrap();
    let mut files: Vec<String> = std::fs::read_dir(&tmp).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    files.sort();
    eprintln!("split: {:.0} MB in {} cells, the most {:.0} MB", cell_sizes.values().sum::<usize>() as f64 / 1e6, cell_sizes.len(), cell_sizes.values().max().copied().unwrap_or(0) as f64 / 1e6);

    // Pass 2: cell by cell, each kind's records in blocks, encoded by `jobs` threads,
    // written to blocks.tmp as they're done (their offsets kept).
    let cell_max = env_or("CELL_MAX", 350e6) as usize;
    let mut kinds: HashMap<String, Kind> = HashMap::new();
    let mut names: Vec<String> = Vec::new(); // (kind ids -> names)
    let mut kind_id: HashMap<String, usize> = HashMap::new();
    let mut done: Vec<Vec<Option<Done>>> = Vec::new();
    let mut stats = Stats::default();
    let blocks_path = format!("{tmp}/blocks.tmp");
    {
        let (job_tx, job_rx) = std::sync::mpsc::sync_channel::<(usize, usize, Vec<String>)>(4 * jobs);
        let job_rx = Mutex::new(job_rx);
        let (res_tx, res_rx) = std::sync::mpsc::channel::<(usize, usize, Vec<u8>, Summary)>();
        std::thread::scope(|scope| {
            for _ in 0..jobs {
                let (job_rx, res_tx, keys) = (&job_rx, res_tx.clone(), &keys);
                scope.spawn(move || loop {
                    let job = job_rx.lock().unwrap().recv();
                    let Ok((kind, seq, lines)) = job else { break };
                    let recs = Parser::new(format!("[{}]", lines.join(",")).as_bytes()).records().unwrap_or_else(|e| panic!("{e}"));
                    let refs: Vec<&Rec> = recs.iter().collect();
                    let both = encode(&refs, true);
                    let (a, b) = (pack_gzip(&both.plain), pack_gzip(&both.keysets));
                    let bytes = if b.len() < a.len() { b } else { a };
                    let mut head = head_of(&recs, keys.as_ref(), None);
                    head.push('}');
                    let sum = summary_of(&serde_json::from_str(&head).unwrap());
                    res_tx.send((kind, seq, bytes, sum)).unwrap();
                });
            }
            drop(res_tx);
            // The writer: blocks.tmp in the order they're done.
            let writer = scope.spawn(move || {
                let mut f = BufWriter::new(File::create(&blocks_path).unwrap());
                let mut at = 0u64;
                let mut got: Vec<(usize, usize, Done)> = Vec::new();
                for (kind, seq, bytes, sum) in res_rx {
                    f.write_all(&bytes).unwrap();
                    got.push((kind, seq, Done { at, len: bytes.len() as u64, sum }));
                    at += bytes.len() as u64;
                }
                f.flush().unwrap();
                got
            });
            let cell_of = |m: u64| m / 4u64.pow(16 - o.cell_bits);
            let flush = |kinds: &mut HashMap<String, Kind>, name: &str, kind_id: &HashMap<String, usize>| {
                let k = kinds.get_mut(name).unwrap();
                if k.cur.is_empty() {
                    return;
                }
                let list = std::mem::take(&mut k.cur);
                k.w = 0.0;
                k.blocks.push((box_of(list.iter().map(|x| &x.bx)), list.iter().flat_map(|x| x.big.iter().cloned()).collect()));
                job_tx.send((kind_id[name], k.blocks.len() - 1, list.into_iter().map(|x| x.json).collect())).unwrap();
            };
            let add = |kinds: &mut HashMap<String, Kind>, names: &mut Vec<String>, kind_id: &mut HashMap<String, usize>, x: Line| {
                if !kinds.contains_key(&x.kind) {
                    kind_id.insert(x.kind.clone(), names.len());
                    names.push(x.kind.clone());
                    kinds.insert(x.kind.clone(), Kind { cur: Vec::new(), w: 0.0, blocks: Vec::new() });
                }
                let name = x.kind.clone();
                let k = &kinds[&name];
                if !k.cur.is_empty() && cell_of(x.m) != cell_of(k.cur[0].m) {
                    flush(kinds, &name, kind_id);
                }
                let k = kinds.get_mut(&name).unwrap();
                k.w += utf16_len(&x.json) as f64;
                k.cur.push(x);
                if k.w >= o.block {
                    flush(kinds, &name, kind_id);
                }
            };
            // A cell's records (or its quarters', in Morton order, past cell_max).
            let mut subs = 0usize;
            fn lines_of(f: &str, mut each: impl FnMut(Line, usize)) {
                let mut r = BufReader::new(zstd::Decoder::new(File::open(f).unwrap()).unwrap());
                while let Some((l, n)) = Line::read(&mut r) {
                    each(l, n);
                }
            }
            fn cell(list: Vec<String>, size: usize, bits: u32, cell_max: usize, tmp: &str, subs: &mut usize, each: &mut dyn FnMut(Line)) {
                if bits < 16 && size > cell_max {
                    let mut quarters: Vec<(String, zstd::Encoder<'static, BufWriter<File>>, usize)> = (0..4)
                        .map(|_| {
                            let f = format!("{tmp}/q{subs}");
                            *subs += 1;
                            let e = zstd::Encoder::new(BufWriter::new(File::create(&f).unwrap()), 1).unwrap();
                            (f, e, 0)
                        })
                        .collect();
                    for f in &list {
                        lines_of(f, |l, n| {
                            let q = &mut quarters[((l.m / 4u64.pow(16 - bits - 1)) % 4) as usize];
                            let mut b = Vec::new();
                            l.write(&mut b);
                            q.1.write_all(&b).unwrap();
                            q.2 += n;
                        });
                        std::fs::remove_file(f).unwrap();
                    }
                    for (f, e, n) in quarters {
                        e.finish().unwrap().flush().unwrap();
                        if n > 0 {
                            cell(vec![f], n, bits + 1, cell_max, tmp, subs, each);
                        } else {
                            std::fs::remove_file(f).unwrap();
                        }
                    }
                    return;
                }
                let mut recs: Vec<Line> = Vec::new();
                for f in &list {
                    lines_of(f, |l, _| recs.push(l));
                    std::fs::remove_file(f).unwrap();
                }
                recs.sort_by(|a, b| js_cmp(&a.kind, &b.kind).then(a.m.cmp(&b.m)).then(a.tile.cmp(&b.tile)).then(a.n.cmp(&b.n)));
                for r in recs {
                    each(r);
                }
            }
            let mut cells: Vec<u64> = files.iter().map(|f| f.split('.').next().unwrap().parse().unwrap()).collect();
            cells.sort();
            cells.dedup();
            for c in cells {
                let list: Vec<String> = files.iter().filter(|f| f.split('.').next() == Some(&c.to_string())).map(|f| format!("{tmp}/{f}")).collect();
                cell(list, cell_sizes[&c], split_bits, cell_max, &tmp, &mut subs, &mut |l| add(&mut kinds, &mut names, &mut kind_id, l));
            }
            if subs > 0 {
                eprintln!("{} cells split again", subs / 4);
            }
            let mut sorted: Vec<String> = names.clone();
            sorted.sort_by(|a, b| js_cmp(a, b));
            for k in &sorted {
                flush(&mut kinds, k, &kind_id);
            }
            drop(job_tx);
            done = names.iter().map(|n| (0..kinds[n].blocks.len()).map(|_| None).collect()).collect();
            for (k, seq, d) in writer.join().unwrap() {
                done[k][seq] = Some(d);
            }
        });
    }

    // The pack: each kind's blocks, then its directory, in parts of at most part_max
    // (split between pieces); then the tree over them all.
    let mut pack = Pack { dir: dir.into(), stem: stem.into(), part_max, parts: vec![(format!("{stem}.0.pack"), 0)], fh: BufWriter::new(File::create(format!("{dir}/{stem}.0.pack")).unwrap()), offset: 0 };
    let blocks = File::open(format!("{tmp}/blocks.tmp")).unwrap();
    let mut order: Vec<usize> = (0..names.len()).collect();
    order.sort_by(|&a, &b| js_cmp(&names[a], &names[b]));
    let mut all: Vec<Ref> = Vec::new();
    for &k in &order {
        let kind = &kinds[&names[k]];
        let mut refs = Vec::new();
        let mut at = 0u64;
        for (seq, (bx, big)) in kind.blocks.iter().enumerate() {
            let d = done[k][seq].as_ref().unwrap();
            stats.blocks += 1;
            stats.block_bytes += d.len;
            refs.push(Ref { bx: *bx, at, len: d.len, sum: merged(&[&d.sum], o.cap_block), level: 0, big: big.clone(), base: None });
            at += d.len;
        }
        let mut dirs: Vec<Vec<u8>> = Vec::new();
        let mut dir_at = 0u64;
        let top = tree_of(refs, &o, o.root, |b: &[u8]| { dirs.push(b.to_vec()); let a = dir_at; dir_at += b.len() as u64; a }, &mut stats);
        let base = pack.offset;
        for seq in 0..kind.blocks.len() {
            let d = done[k][seq].as_ref().unwrap();
            let mut buf = vec![0u8; d.len as usize];
            blocks.read_exact_at(&mut buf, d.at).unwrap();
            pack.append(&buf);
        }
        let dir_base = pack.offset;
        for b in &dirs {
            pack.append(b);
        }
        for mut r in top {
            r.base = Some((base, dir_base));
            all.push(r);
        }
    }
    let top = tree_of(all, &o, o.top, |b: &[u8]| pack.append(b), &mut stats);
    pack.fh.flush().unwrap();
    let parts = pack.parts;
    std::fs::remove_dir_all(&tmp).unwrap();
    let mut kj = format!("{{\"version\":2,\"parts\":[{}],\"refs\":[", parts.iter().map(|p| p.1.to_string()).collect::<Vec<_>>().join(","));
    for (i, r) in top.iter().enumerate() {
        if i > 0 {
            kj.push(',');
        }
        ref_json(&mut kj, r, true);
    }
    kj.push_str("]}");
    std::fs::write(format!("{dir}/{stem}.json"), &kj).unwrap();
    // index.json: as writeIndex writes it (parts named tiles.N.pack: their starts alone).
    let ix = index.as_object_mut().unwrap();
    if let Some(ps) = ix.get("parts").and_then(|p| p.as_array()) {
        if ps.iter().enumerate().all(|(i, p)| p.as_u64().is_some() || p["file"].as_str() == Some(&format!("tiles.{i}.pack"))) {
            let starts: Vec<Value> = ps.iter().map(|p| p.as_u64().map_or(p["start"].clone(), Value::from)).collect();
            ix.insert("parts".into(), Value::Array(starts));
        }
    }
    let mut entry = Map::new();
    entry.insert("index".into(), format!("{stem}.json").into());
    entry.insert("version".into(), 2.into());
    ix.insert(stem.into(), Value::Object(entry));
    let mut s = String::new();
    js_json(&mut s, &index);
    std::fs::write(format!("{dir}/index.json"), s).unwrap();
    let mb = |n: f64| format!("{:.2} MB", n / 1e6);
    println!("{} kinds, {} blocks, {}; directories {}; {stem}.json {} ({} gzipped)", names.len(), stats.blocks, mb(stats.block_bytes as f64), mb(stats.dir_bytes as f64), mb(utf16_len(&kj) as f64), mb(pack_gzip(kj.as_bytes()).len() as f64));
}
