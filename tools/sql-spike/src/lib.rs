// SPDX-License-Identifier: AGPL-3.0-only
// Issue 1056's timing test: is one query from a cut, compiled, several times faster than the
// JS engine's, natively (main.rs, the CLI's case) and as WASM (wasm.rs, the page's)? One
// query's work, not an engine: the pois with KEY=VALUE in a place, counted here (count), or
// put in SQLite and the CLI's own SQL text run over them (sql), or listed (rows).
// What a real one would do and this doesn't: work out from the SQL what to read (KEY and VALUE
// are given), look the place up by its name (its OSM id is given), read huge shapes kept apart
// from their tiles.

#[allow(dead_code)]
#[path = "../../goblin-rs/src/codec.rs"]
mod codec;
#[allow(dead_code)]
mod geometry; // (goblin-rs's, but for its table of latitudes)
#[allow(dead_code)]
#[path = "../../goblin-rs/src/jsmath.rs"]
mod jsmath;
#[allow(dead_code)]
#[path = "../../goblin-rs/src/mercator.rs"]
mod mercator;
#[allow(dead_code)]
#[path = "../../goblin-rs/src/square.rs"]
mod square;
#[allow(dead_code)]
#[path = "../../goblin-rs/src/tiledec.rs"]
mod tiledec;
#[cfg(target_arch = "wasm32")]
mod wasm;

use geometry::Pt;
#[cfg(not(target_arch = "wasm32"))]
use rayon::prelude::*;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tiledec::{Geom, Rec, Tile};

/// All the engine asks of what it runs in: a file's bytes (n: None, all of them), waited for.
/// Native: the disk. In WASM: the page's (or Node's) `read`.
pub trait Host: Sync {
    fn read(&self, file: &str, at: u64, n: Option<usize>) -> Vec<u8>;
    /// What's reached, for TIMES.
    fn lap(&self, _what: &str) {}
}
/// What's kept from one query to the next, as the JS engine keeps it: files parsed, tile lists
/// and tiles' heads. (Not the tiles' records: each query reads its own.)
struct Kept<K, V>(Mutex<Option<HashMap<K, Arc<V>>>>);
impl<K: std::hash::Hash + Eq, V> Kept<K, V> {
    const fn new() -> Self {
        Kept(Mutex::new(None))
    }
    fn get(&self, k: K, make: impl FnOnce() -> V) -> Arc<V> {
        if let Some(v) = self.0.lock().unwrap().get_or_insert_default().get(&k) {
            return v.clone();
        }
        let v = Arc::new(make());
        self.0.lock().unwrap().get_or_insert_default().insert(k, v.clone());
        v
    }
}
static FILES: Kept<String, Value> = Kept::new();
static LISTS: Kept<u64, Vec<TileAt>> = Kept::new();
static HEADS: Kept<u64, Value> = Kept::new();

fn json(h: &dyn Host, file: &str) -> Arc<Value> {
    FILES.get(file.into(), || serde_json::from_slice(&h.read(file, 0, None)).unwrap_or_else(|e| panic!("{file}: {e}")))
}

/// Gzip, or one or more zstd frames of one dictionary.
fn unpack(b: &[u8], dict: &[u8]) -> Vec<u8> {
    if b.starts_with(&[0x1f, 0x8b]) {
        let mut out = Vec::new();
        std::io::Read::read_to_end(&mut flate2::read::MultiGzDecoder::new(b), &mut out).unwrap();
        return out;
    }
    let (mut out, mut at) = (Vec::new(), 0);
    while at < b.len() {
        let f = &b[at..at + zstd::zstd_safe::find_frame_compressed_size(&b[at..]).expect("a zstd frame")];
        at += f.len();
        std::io::Read::read_to_end(&mut zstd::stream::read::Decoder::with_dictionary(f, dict).unwrap(), &mut out).unwrap();
    }
    out
}

// ---------- the place's outline (@cldellow/places boundaries.js, fgb.js) ----------

type Polygons = Vec<Vec<Vec<Pt>>>;

struct Table<'a>(&'a [u8], usize);
impl<'a> Table<'a> {
    fn u32(&self, p: usize) -> usize {
        u32::from_le_bytes(self.0[p..p + 4].try_into().unwrap()) as usize
    }
    fn field(&self, i: usize) -> Option<usize> {
        let u16_at = |p: usize| u16::from_le_bytes(self.0[p..p + 2].try_into().unwrap()) as usize;
        let vt = (self.1 as i64 - self.u32(self.1) as u32 as i32 as i64) as usize;
        let at = if 4 + 2 * i < u16_at(vt) { u16_at(vt + 4 + 2 * i) } else { 0 };
        (at > 0).then_some(self.1 + at)
    }
    /// A vector: its length and where its items start.
    fn vec(&self, i: usize) -> (usize, usize) {
        self.field(i).map_or((0, 0), |p| { let q = p + self.u32(p); (self.u32(q), q + 4) })
    }
    fn at(&self, p: usize) -> Table<'a> {
        Table(self.0, p + self.u32(p))
    }
    fn polygons(&self) -> Polygons {
        let (n, p) = self.vec(7);
        if n > 0 {
            return (0..n).flat_map(|k| self.at(p + 4 * k).polygons()).collect();
        }
        let ((n, p), (ends, e)) = (self.vec(1), self.vec(0));
        let f = |p: usize| f64::from_le_bytes(self.0[p..p + 8].try_into().unwrap());
        let pts: Vec<Pt> = (0..n / 2).map(|k| [f(p + 16 * k), f(p + 16 * k + 8)]).collect();
        if ends == 0 {
            return vec![vec![pts]];
        }
        let mut start = 0;
        vec![(0..ends).map(|k| { let end = self.u32(e + 4 * k); let r = pts[start..end].to_vec(); start = end; r }).collect()]
    }
}

fn outline(h: &dyn Host, osm: &str) -> Polygons {
    let b = json(h, "boundaries/boundaries.json");
    let pages = b["pages"].as_array().unwrap();
    let i = pages.partition_point(|p| p[0].as_str().unwrap() <= osm).max(1) - 1;
    let from = pages[i][1].as_u64().unwrap();
    let to = pages.get(i + 1).map_or(b["idxBytes"].as_u64().unwrap(), |p| p[1].as_u64().unwrap());
    let page = h.read(&format!("boundaries/{}", b["idx"].as_str().unwrap()), from, Some((to - from) as usize));
    let page = String::from_utf8_lossy(&page);
    let line: Vec<&str> = page.lines().map(|l| l.split('\t').collect::<Vec<_>>()).find(|l| l[0] == osm).unwrap_or_else(|| panic!("{osm}: no outline"));
    let f = h.read(&format!("boundaries/{}", b["fgb"].as_str().unwrap()), line[1].parse().unwrap(), Some(line[2].parse().unwrap()));
    let root = Table(&f, 0).at(0);
    let g = root.field(0).expect("a shape");
    root.at(g).polygons()
}

/// js/sql/tables.js inside: even-odd over every ring.
fn inside(p: &Pt, polys: &Polygons) -> bool {
    let mut odd = false;
    for r in polys.iter().flatten() {
        let mut b = r[r.len() - 1];
        for &a in r {
            if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0] {
                odd = !odd;
            }
            b = a;
        }
    }
    odd
}

// ---------- the tile list (js/goblin/tilesbin.js) ----------

#[derive(Clone)]
struct TileAt {
    offset: u64,
    head: u64,
    way_names: u64,
    /// Each theme's parts read apart (poi's pieces, another's blocks), their sizes.
    parts: Vec<Vec<u64>>,
    bbox: [f64; 4],
}
fn meets(a: &[f64; 4], b: &[f64; 4]) -> bool {
    a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
}

fn tiles_of(b: &[u8]) -> Vec<TileAt> {
    let mut p = 0;
    let mut get = || {
        let (mut n, mut s) = (0u64, 0);
        loop {
            let c = b[p];
            p += 1;
            n |= ((c & 127) as u64) << s;
            s += 7;
            if c < 128 {
                return n;
            }
        }
    };
    let unzig = |n: u64| if n % 2 == 1 { -((n / 2) as i64) - 1 } else { (n / 2) as i64 };
    // (Its runs of neighbours in the pack, then the packs' parts under them: read past.)
    let k = get();
    let runs: Vec<[u64; 3]> = (0..k).map(|_| [get(), get(), get()]).collect();
    for _ in &runs {
        let (_, n, _) = (get(), get(), get());
        for _ in 1..n {
            get();
        }
    }
    assert!(get() == 3, "tiles.bin: version 3 only");
    let (n, themes) = (get() as usize, get() as usize);
    for _ in 0..n {
        get(); // tips
    }
    let zooms: Vec<u32> = (0..n).map(|_| get() as u32).collect();
    let mut cells = || {
        let mut last = [0i64; 33];
        zooms.iter().map(|&z| { last[z as usize] += unzig(get()); last[z as usize] }).collect::<Vec<i64>>()
    };
    let (cols, rows) = (cells(), cells());
    let mut list = || (0..n).map(|_| get()).collect::<Vec<u64>>();
    let (_, head, way_names, big) = (list(), list(), list(), list());
    let chunks: Vec<Vec<u64>> = (0..themes).map(|_| list()).collect();
    let pieces = list();
    let mut parts: Vec<Vec<Vec<u64>>> = (0..n).map(|i| {
        let mut v = vec![Vec::new(); themes];
        v[0] = (0..pieces[i]).map(|_| get()).collect();
        v
    }).collect();
    let blocks: Vec<Vec<u64>> = (1..themes).map(|_| (0..n).map(|_| get()).collect()).collect();
    for (i, parts) in parts.iter_mut().enumerate() {
        for th in 1..themes {
            parts[th] = (0..blocks[th - 1][i]).map(|_| { let m = get(); for _ in 0..if th == 6 { 8 } else { 4 } { get(); } m }).collect();
        }
        for th in 0..themes {
            if parts[th].is_empty() {
                parts[th].push(chunks[th][i]);
            }
        }
    }
    let (mut out, mut i) = (Vec::with_capacity(n), 0);
    for [_, k, offset] in runs {
        let mut offset = offset;
        for _ in 0..k {
            let bbox = mercator::bbox_from_box(&mercator::tile_bounds(zooms[i], cols[i], rows[i]));
            let t = TileAt { offset, head: head[i], way_names: way_names[i], parts: std::mem::take(&mut parts[i]), bbox };
            offset += t.head + t.way_names + t.parts.iter().flatten().sum::<u64>() + big[i];
            out.push(t);
            i += 1;
        }
    }
    out
}

// ---------- the query ----------

/// goblin-rs names.rs label_of.
fn label_of(g: &Geom) -> Option<Pt> {
    use geometry::Geom as G;
    fn of(g: &Geom) -> Option<G> {
        Some(match g {
            Geom::Point(p) => G::Point(*p),
            Geom::Line(_, l) if !l.is_empty() => G::LineString(l.clone()),
            Geom::Lines(tiledec::POLYGON, rs) if rs.first().is_some_and(|r| !r.is_empty()) => G::Polygon(rs.clone()),
            Geom::Lines(_, ls) if ls.iter().any(|l| !l.is_empty()) => G::MultiLineString(ls.clone()),
            Geom::Polygons(ps) if !ps.is_empty() && ps.iter().all(|p| p.first().is_some_and(|r| !r.is_empty())) => G::MultiPolygon(ps.clone()),
            Geom::Collection(gs) => G::GeometryCollection(gs.iter().filter_map(of).collect()),
            _ => return None,
        })
    }
    let g = of(g)?;
    let mut pts = Vec::new();
    geometry::all_points(&g, &mut pts);
    (!pts.is_empty()).then(|| geometry::label_point(&g))
}

/// A record's point, as pois has it (js/sql/reader.js).
fn point_of(r: &Rec) -> Option<Pt> {
    r.p.or_else(|| r.g.as_ref().or(r.o.as_ref()).and_then(label_of))
}

struct Poi {
    osm: String,
    p: Pt,
    tags: String,
    /// Its shape's coordinates, for `records`.
    shape: String,
}

fn coords(g: &Geom) -> String {
    let j = |v: Result<String, _>| v.unwrap();
    match g {
        Geom::Point(p) => j(serde_json::to_string(p)),
        Geom::Line(_, l) => j(serde_json::to_string(l)),
        Geom::Lines(_, l) => j(serde_json::to_string(l)),
        Geom::Polygons(l) => j(serde_json::to_string(l)),
        Geom::Collection(l) => format!("[{}]", l.iter().map(coords).collect::<Vec<_>>().join(",")),
    }
}

fn poi(t: &Tile, r: &Rec, shape: bool) -> Option<Poi> {
    let tags: serde_json::Map<String, Value> = r.tags.iter().map(|(k, v)| {
        let v = match v {
            tiledec::Val::S(i) => t.strings[*i as usize].clone(),
            tiledec::Val::N(n) => n.to_string(),
        };
        (t.strings[*k as usize].clone(), v.into())
    }).collect();
    Some(Poi { osm: format!("{}{}", ["n", "w", "r"][r.t as usize], r.id), p: point_of(r)?, tags: serde_json::to_string(&tags).unwrap(), shape: if shape { r.g.as_ref().map_or("null".into(), coords) } else { String::new() } })
}

/// how: count, sql, rows, or records (every match in the tiles, whole, as JSON: about what a
/// map would be handed).
pub fn run(h: &dyn Host, place: &str, key: &str, value: &str, how: &str) -> String {
    let polys = outline(h, place);
    let mut bx = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    for p in polys.iter().flatten().flatten() {
        bx = [bx[0].min(p[0]), bx[1].min(p[1]), bx[2].max(p[0]), bx[3].max(p[1])];
    }
    h.lap("the outline");

    let index = json(h, "index.json");
    let dict = |name: &str| h.read(&format!("dicts/{}.zdict", index["dictionaries"][name]), 0, None);
    let starts: Vec<u64> = json(h, index["parts"]["file"].as_str().unwrap()).as_array().unwrap().iter().map(|n| n.as_u64().unwrap()).collect();
    let pieces = &index["tiles"]["pieces"];
    let zoom = pieces["zoom"].as_u64().unwrap() as u32;
    let file = pieces["file"].as_str().unwrap();
    let (mut at, mut tiles) = (0, Vec::new());
    for p in pieces["list"].as_array().unwrap() {
        let n = |i: usize| p[i].as_u64().unwrap();
        let whole = p.as_array().unwrap().len() == 1;
        let bytes = n(if whole { 0 } else { 2 });
        if whole || meets(&mercator::bbox_from_box(&mercator::tile_bounds(zoom, n(0) as i64, n(1) as i64)), &bx) {
            let list = LISTS.get(at, || tiles_of(&unpack(&h.read(file, at, Some(bytes as usize)), &[])));
            tiles.extend(list.iter().filter(|t| meets(&t.bbox, &bx)).cloned());
        }
        at += bytes;
    }
    h.lap(&format!("the tile list: {} to look at", tiles.len()));

    // (A tile's bytes, across the pack's parts if they're in more than one.)
    let pack = |at: u64, n: u64| {
        let (mut out, mut pos) = (Vec::with_capacity(n as usize), at);
        while pos < at + n {
            let i = starts.partition_point(|&s| s <= pos) - 1;
            let stop = (at + n).min(starts.get(i + 1).copied().unwrap_or(u64::MAX));
            out.append(&mut h.read(&format!("tiles.{i}.pack"), pos - starts[i], Some((stop - pos) as usize)));
            pos = stop;
        }
        out
    };
    let names = ["poi", "buildings", "addresses", "points", "land", "roads", "routes"];
    let heads = dict("heads");
    let dicts: Vec<std::sync::OnceLock<Vec<u8>>> = names.iter().map(|_| Default::default()).collect();
    // Each tile's head says which of its parts can have the tag; those, decoded.
    let find = |t: &TileAt| {
        let head = HEADS.get(t.offset, || serde_json::from_slice(&unpack(&pack(t.offset, t.head), &heads)).unwrap());
        let need = head["probes"].as_array().unwrap().iter()
            .filter(|p| p[0].get(key).map_or_else(|| p[1].as_array().unwrap().iter().any(|k| k == key), |v| v == value))
            .fold(0, |m, p| m | p[3].as_u64().unwrap());
        let (mut at, mut out) = (t.offset + t.head + t.way_names, Vec::new());
        for (th, parts) in t.parts.iter().enumerate() {
            for (j, &n) in parts.iter().enumerate() {
                let bit = if th == 0 && parts.len() > 1 { names.len() + j } else { th };
                if n > 0 && need & 1 << bit != 0 {
                    let d = dicts[th].get_or_init(|| index["dictionaries"].get(names[th]).map_or(Vec::new(), |_| dict(names[th])));
                    let raw = unpack(&pack(at, n), d);
                    let tile = tiledec::decode(&raw, &|s, tags| {
                        tags.iter().any(|(k, v)| s[*k as usize] == *key && matches!(v, tiledec::Val::S(i) if s[*i as usize] == *value))
                    });
                    out.extend(tile.recs.iter().filter_map(|r| poi(&tile, r, how == "records")));
                }
                at += n;
            }
        }
        out
    };
    #[cfg(target_arch = "wasm32")]
    let found: Vec<Vec<Poi>> = tiles.iter().map(find).collect();
    #[cfg(not(target_arch = "wasm32"))]
    let found: Vec<Vec<Poi>> = tiles.par_iter().map(find).collect();
    if how == "records" {
        return format!("[{}]", found.iter().flatten().map(|p| format!(r#"{{"osm":"{}","tags":{},"g":{}}}"#, p.osm, p.tags, p.shape)).collect::<Vec<_>>().join(","));
    }
    let mut pois: HashMap<String, Poi> = HashMap::new();
    for p in found.into_iter().flatten() {
        pois.insert(p.osm.clone(), p);
    }
    h.lap(&format!("{} records with {key}={value}", pois.len()));

    match how {
        "count" => pois.values().filter(|p| inside(&p.p, &polys)).count().to_string(),
        "rows" => {
            let mut rows: Vec<&Poi> = pois.values().filter(|p| inside(&p.p, &polys)).collect();
            rows.sort_by(|a, b| a.osm.cmp(&b.osm));
            rows.iter().map(|r| format!("{},{},{}\n", r.osm, geometry::round7(r.p[0]), geometry::round7(r.p[1]))).collect()
        }
        "sql" => {
            use rusqlite::functions::FunctionFlags;
            let db = rusqlite::Connection::open_in_memory().unwrap();
            // (within's place, a name in the CLI: the one outline this has read.)
            db.create_scalar_function("within", 2, FunctionFlags::SQLITE_DETERMINISTIC, move |c| {
                let g: Value = serde_json::from_str(c.get_raw(0).as_str()?).unwrap();
                Ok(inside(&[g["coordinates"][0].as_f64().unwrap(), g["coordinates"][1].as_f64().unwrap()], &polys))
            }).unwrap();
            db.execute_batch("create table pois (osm text, lon real, lat real, tags text, geom text); begin").unwrap();
            {
                let mut put = db.prepare("insert into pois values (?, ?, ?, ?, ?)").unwrap();
                for p in pois.values() {
                    put.execute((&p.osm, p.p[0], p.p[1], &p.tags, format!(r#"{{"type":"Point","coordinates":[{},{}]}}"#, p.p[0], p.p[1]))).unwrap();
                }
            }
            db.execute_batch("commit").unwrap();
            h.lap("in SQLite");
            let sql = format!("select count(*) from pois where tags ->> '{key}' = '{value}' and within(geom, 'the place')");
            let n = db.query_row(&sql, [], |r| r.get::<_, i64>(0)).unwrap().to_string();
            h.lap("the SQL");
            n
        }
        _ => panic!("{how}: count, sql or rows"),
    }
}
