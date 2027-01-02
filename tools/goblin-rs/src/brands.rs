// SPDX-License-Identifier: AGPL-3.0-only
// A trial of a by-brand copy (#1569): a region's features with a brand, grouped by brand:wikidata
// (by brand, if they've none), each group's by brand, then by place, in the by-kind copy's blocks;
// pages that say where each block is and what it starts with; and a table of each brand's blocks.
//   goblin-rs brands ROWS.json PACKS OUT [ASK.json]   (BLOCK_KB: 20)
// ROWS: furfle sql --format json's osm, tags, lon, lat, shape, parents. PACKS: a build or cut, for
// its dictionaries. ASK: {"brand" | "id", "box"?} a line: what each would read, and its rows, as
// JSON, found from the files alone. Not part of the build.
use crate::codec::{encode, Rec};
use crate::geometry::Geom;
use crate::pack::{pack, pack_with, unpack};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

type Box4 = [f64; 4];
struct Row {
    /// Its group, its brand, its place on the curve.
    key: (String, String, u64),
    weight: usize,
    rec: Rec,
    bx: Box4,
}
/// Reads this near are one.
const REQUEST: u64 = 32_768;
const PAGE: usize = 16 << 10;

fn geom(v: &Value) -> Geom {
    let pt = |v: &Value| [v[0].as_f64().unwrap(), v[1].as_f64().unwrap()];
    let line = |v: &Value| v.as_array().unwrap().iter().map(pt).collect::<Vec<_>>();
    let lines = |v: &Value| v.as_array().unwrap().iter().map(line).collect::<Vec<_>>();
    let c = &v["coordinates"];
    match v["type"].as_str().unwrap() {
        "Point" => Geom::Point(pt(c)),
        "MultiPoint" => Geom::MultiPoint(line(c)),
        "LineString" => Geom::LineString(line(c)),
        "MultiLineString" => Geom::MultiLineString(lines(c)),
        "Polygon" => Geom::Polygon(lines(c)),
        "MultiPolygon" => Geom::MultiPolygon(c.as_array().unwrap().iter().map(lines).collect()),
        "GeometryCollection" => Geom::GeometryCollection(v["geometries"].as_array().unwrap().iter().map(geom).collect()),
        t => panic!("brands: {t}"),
    }
}
fn walk(v: &Value, b: &mut Box4) {
    if let Some(g) = v["geometries"].as_array() {
        g.iter().for_each(|g| walk(g, b));
    }
    fn at(v: &Value, b: &mut Box4) {
        match (v[0].as_f64(), v[1].as_f64()) {
            (Some(x), Some(y)) => *b = [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)],
            _ => v.as_array().into_iter().flatten().for_each(|v| at(v, b)),
        }
    }
    at(&v["coordinates"], b);
}
const NOWHERE: Box4 = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
fn join(a: Box4, b: Box4) -> Box4 {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
}

fn row(line: &str) -> Row {
    let v: Value = serde_json::from_str(line).unwrap();
    let of = |k: &str| -> Value { v[k].as_str().map_or(Value::Null, |s| serde_json::from_str(s).unwrap()) };
    let (osm, tags, shape) = (v["osm"].as_str().unwrap(), of("tags"), of("shape"));
    let tags: Vec<(String, String)> = tags.as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().map_or_else(|| v.to_string(), String::from))).collect();
    let tag = |k: &str| tags.iter().find(|t| t.0 == k).map_or("", |t| &t.1).to_string();
    // (PLAIN: by place alone, to compare with the by-kind copy.)
    let (brand, id) = if std::env::var_os("PLAIN").is_some() { Default::default() } else { (tag("brand"), tag("brand:wikidata")) };
    let mut bx = NOWHERE;
    walk(&shape, &mut bx);
    let parents: Vec<u64> = of("parents").as_array().into_iter().flatten().filter_map(|p| p.as_u64().or_else(|| p.as_str()?.trim_start_matches('r').parse().ok())).collect();
    let t = "nwr".find(&osm[..1]).unwrap() as u8;
    let g = geom(&shape);
    let rec = Rec {
        t, id: osm[1..].parse().unwrap(),
        p: match &g { Geom::Point(p) => Some(*p), _ => None },
        g: if matches!(g, Geom::Point(_)) { None } else { Some(g) },
        tags, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, o: None, m: None, sq: None, j: None,
        pa: if parents.is_empty() { None } else { Some(parents) },
    };
    let mut bin = Vec::new();
    crate::recbin::write(&mut bin, &rec);
    let at = crate::kinds::curve(v["lon"].as_f64().unwrap(), v["lat"].as_f64().unwrap());
    // (An id's group before those without, each by its name.)
    Row { key: (if id.is_empty() { format!("~{brand}") } else { id }, brand, at), weight: bin.len(), rec, bx }
}

struct Out(Vec<u8>);
impl Out {
    fn n(&mut self, n: u64) { crate::recbin::uv(&mut self.0, n) }
    fn s(&mut self, s: &str) { self.n(s.len() as u64); self.0.extend_from_slice(s.as_bytes()) }
}
struct In<'a>(&'a [u8]);
impl In<'_> {
    fn n(&mut self) -> u64 {
        let (mut v, mut s) = (0, 0);
        loop {
            let b = self.0[0];
            self.0 = &self.0[1..];
            v |= ((b & 127) as u64) << s;
            if b < 128 { return v }
            s += 7;
        }
    }
    fn s(&mut self) -> String {
        let n = self.n() as usize;
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        String::from_utf8(a.to_vec()).unwrap()
    }
}
fn grid(v: f64, up: bool) -> u64 {
    let g = (v + 180.0) * 1e4;
    (if up { g.ceil() } else { g.floor() }) as u64
}

/// Pages of entries in order, and a root: each page's first key, its length.
fn paged(list: impl Iterator<Item = (String, Vec<u8>)>, file: &mut Vec<u8>, root: &mut Out) {
    let (mut pages, mut cur, mut n) = (Vec::new(), (String::new(), Out(Vec::new())), 0);
    for (key, e) in list {
        if n == 0 { cur.0 = key }
        cur.1.0.extend_from_slice(&e);
        n += 1;
        if cur.1.0.len() >= PAGE { pages.push((std::mem::take(&mut cur.0), pack(&std::mem::take(&mut cur.1.0)))); n = 0 }
    }
    if n > 0 { pages.push((cur.0, pack(&cur.1.0))) }
    root.n(pages.len() as u64);
    for (k, b) in pages {
        root.s(&k);
        root.n(b.len() as u64);
        file.extend_from_slice(&b);
    }
}

pub fn run(args: &[String]) {
    crate::dicts::of_packs(&args[1]);
    let block_kb: f64 = std::env::var("BLOCK_KB").ok().and_then(|v| v.parse().ok()).unwrap_or(20.0);
    let most = (block_kb * 1024.0) as usize;
    let text = std::fs::read_to_string(&args[0]).unwrap();
    let mut rows: Vec<Row> = text.par_lines().map(row).collect();
    rows.par_sort_by(|a, b| (&a.key, a.rec.t, a.rec.id).cmp(&(&b.key, b.rec.t, b.rec.id)));
    // (A block ends when it's full; or, half full, where a group does, so a big one's are its own.)
    let (mut blocks, mut from, mut w) = (Vec::<&[Row]>::new(), 0, 0);
    for i in 0..rows.len() {
        w += rows[i].weight;
        let last = rows.get(i + 1).is_none_or(|n| n.key.0 != rows[i].key.0);
        if w >= most || last && w * 2 >= most {
            blocks.push(&rows[from..=i]);
            (from, w) = (i + 1, 0);
        }
    }
    if from < rows.len() { blocks.push(&rows[from..]) }
    let packed: Vec<Vec<u8>> = blocks.par_iter().map(|b| pack_with(&encode(&b.iter().map(|r| &r.rec).collect::<Vec<_>>()), crate::dicts::of("kinds"))).collect();
    let (mut pages, mut root) = (Vec::new(), Out(Vec::new()));
    // Each block's page entry: its first and last group, its box, its length. (Its number: the page's first's, and on.)
    let per: Vec<(String, Vec<u8>)> = blocks.iter().zip(&packed).enumerate().scan(0u64, |at, (k, (b, p))| {
        let bx = b.iter().fold(NOWHERE, |a, r| join(a, r.bx));
        let mut o = Out(Vec::new());
        o.n(k as u64);
        o.s(&b[0].key.0);
        o.s(&b.last().unwrap().key.0);
        let g = [grid(bx[0], false), grid(bx[1], false), grid(bx[2], true), grid(bx[3], true)];
        for v in [g[0], g[1], g[2] - g[0], g[3] - g[1], *at, p.len() as u64] { o.n(v) }
        *at += p.len() as u64;
        Some((format!("{k}\t{}", b[0].key.0), o.0))
    }).collect();
    paged(per.into_iter(), &mut pages, &mut root);
    let blocks_bytes = pages.len();
    let mut names: BTreeMap<&str, BTreeSet<u64>> = BTreeMap::new();
    for (k, b) in blocks.iter().enumerate() {
        for r in b.iter().filter(|r| !r.key.1.is_empty()) { names.entry(&r.key.1).or_default().insert(k as u64); }
    }
    let count = names.len();
    paged(names.into_iter().map(|(n, at)| {
        let mut o = Out(Vec::new());
        o.s(n);
        o.n(at.len() as u64);
        at.iter().fold(0, |a, b| { o.n(b - a); *b });
        (n.to_string(), o.0)
    }), &mut pages, &mut root);
    let root = pack(&root.0);
    let bytes: usize = packed.iter().map(Vec::len).sum();
    std::fs::create_dir_all(&args[2]).unwrap();
    std::fs::write(format!("{}/brands.pack", args[2]), packed.concat()).unwrap();
    std::fs::write(format!("{}/brands.pages", args[2]), &pages).unwrap();
    std::fs::write(format!("{}/brands.root", args[2]), &root).unwrap();
    println!("{}", json!({ "rows": rows.len(), "blocks": packed.len(), "block_bytes": bytes, "a_row": bytes as f64 / rows.len() as f64, "blocks_pages": blocks_bytes, "names": count, "names_pages": pages.len() - blocks_bytes, "root": root.len() }));
    drop(rows);
    if let Some(ask) = args.get(3) {
        for q in std::fs::read_to_string(ask).unwrap().lines() { println!("{}", asked(&args[2], &serde_json::from_str(q).unwrap())) }
    }
}

/// The ranges, near ones joined: bytes, requests.
fn reads(mut list: Vec<(u64, u64)>) -> (u64, u64) {
    list.sort_unstable();
    list.dedup();
    let (mut bytes, mut n, mut end) = (0, 0, None);
    for (at, len) in list {
        match end {
            Some(e) if at <= e + REQUEST => bytes += at + len - e,
            _ => { bytes += len; n += 1 }
        }
        end = Some(at + len);
    }
    (bytes, n)
}

fn asked(dir: &str, q: &Value) -> Value {
    let read = |f: &str| std::fs::read(format!("{dir}/brands.{f}")).unwrap();
    let (pack, pages, root) = (read("pack"), read("pages"), read("root"));
    let raw = unpack(&root);
    let (mut r, mut at) = (In(&raw), 0u64);
    let mut table = || (0..r.n()).map(|_| { let (k, n) = (r.s(), r.n()); at += n; (k, at - n, n) }).collect::<Vec<_>>();
    let (of_blocks, of_names) = (table(), table());
    let page = |p: &(String, u64, u64)| unpack(&pages[p.1 as usize..(p.1 + p.2) as usize]);
    let (first, group) = (|p: &(String, u64, u64)| p.0.split_once('\t').unwrap().0.parse::<u64>().unwrap(), |p: &(String, u64, u64)| p.0.split_once('\t').unwrap().1.to_string());
    let (mut index, mut trips) = (vec![], 1);
    let (brand, id) = (q["brand"].as_str(), q["id"].as_str());
    // (By name: its blocks' numbers, then their pages; by id: the pages its group's may be on.)
    let mut nums = BTreeSet::new();
    let want: Vec<&(String, u64, u64)> = if let Some(b) = brand {
        let p = of_names.partition_point(|p| p.0.as_str() <= b);
        if p > 0 {
            let p = &of_names[p - 1];
            index.push((p.1, p.2));
            trips += 1;
            let raw = page(p);
            let mut r = In(&raw);
            while !r.0.is_empty() {
                let (n, mut k) = (r.s(), 0);
                for _ in 0..r.n() { k += r.n(); if n == b { nums.insert(k); } }
            }
        }
        let on: BTreeSet<usize> = nums.iter().map(|&k| of_blocks.partition_point(|p| first(p) <= k) - 1).collect();
        on.into_iter().map(|i| &of_blocks[i]).collect()
    } else {
        let g = id.unwrap();
        let (a, b) = (of_blocks.partition_point(|p| group(p).as_str() < g), of_blocks.partition_point(|p| group(p).as_str() <= g));
        of_blocks[a.saturating_sub(1)..b].iter().collect()
    };
    let bx: Option<Box4> = q["box"].as_array().map(|b| [0, 1, 2, 3].map(|i| b[i].as_f64().unwrap()));
    let mut data = Vec::new();
    for p in want {
        index.push((p.1, p.2));
        let raw = page(p);
        let mut r = In(&raw);
        while !r.0.is_empty() {
            let (k, a, b) = (r.n(), r.s(), r.s());
            let v: Vec<u64> = (0..6).map(|_| r.n()).collect();
            let deg = |n: u64| n as f64 / 1e4 - 180.0;
            let there = bx.is_none_or(|w| deg(v[0]) <= w[2] && deg(v[0] + v[2]) >= w[0] && deg(v[1]) <= w[3] && deg(v[1] + v[3]) >= w[1]);
            if there && id.map_or_else(|| nums.contains(&k), |g| a.as_str() <= g && g <= b.as_str()) { data.push((v[4], v[5])) }
        }
    }
    let mut rows = Vec::new();
    for &(at, len) in &data {
        let t = crate::tiledec::decode(&unpack(&pack[at as usize..(at + len) as usize]), &|_, _| true);
        for r in &t.recs {
            if brand.is_none_or(|b| t.get(r, "brand").as_deref() == Some(b)) && id.is_none_or(|i| t.get(r, "brand:wikidata").as_deref() == Some(i)) {
                rows.push(format!("{}{}", ["n", "w", "r"][r.t as usize], r.id));
            }
        }
    }
    rows.sort();
    let (ib, ir) = reads(index);
    let (db, dr) = reads(data.clone());
    json!({ "ask": q, "rows": rows.len(), "blocks": data.len(), "bytes": root.len() as u64 + ib + db, "index": root.len() as u64 + ib, "requests": 1 + ir + dr, "trips": trips + 2, "osm": rows })
}
