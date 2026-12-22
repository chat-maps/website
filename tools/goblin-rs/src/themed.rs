// SPDX-License-Identifier: AGPL-3.0-only
// A goblin sidecar (goblin-rs's tiles: binary records, recbin.rs, or JSON) as "goblin-14": a
// pack of tiles read by byte range, in parts of at most PART_MAX bytes, each tile a head
// (js/goblin/themes.js), its way names, its records theme by theme (poi in pieces,
// poi_pieces: t.pieces their sizes), then its huge shapes one by one, each part gzipped on
// its own (js/goblin/codec.js, version 11). Its square and mostly-square rings (a building's,
// r.sq) are kept as such; the rest are written as they are, on the tile grid (the build put
// them there). Tiles in quadtree order (#432, js/goblin/tilesbin.js inTileOrder). goblin-14:
// with BLOCK (bytes, 32 kB unless set; 0, none; #724), a theme of more than two blocks' bytes in blocks along a Hilbert curve, each
// gzipped on its own, t.blocks their sizes and boxes: a small box reads the blocks it meets.
//   goblin-rs themed SIDECAR_DIR OUTDIR   [JOBS, PART_MAX, KEYS=all, ROOT, BLOCK]
// (CI reads the packs back with the browser's decoder, tools/goblin/roundtrip.mjs, #491.)

use crate::codec::{encode, Rec, Ring};
use crate::geometry::{Geom, Pt};
use crate::gzip::gzip;
use crate::json;
use crate::jsmath;
use crate::keys::query_keys;
use crate::records::Parser;
use crate::themes::{head_and_tallies, poi_pieces, theme_of, way_names_of, PIECE, THEMES};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};
use std::io::{Read, Write};

const BIG: usize = 20000;
const Q: f64 = 1e5;

// ---------- tools/goblin/grid.mjs ----------

#[derive(Default, Clone, Copy)]
pub struct GridStats {
    pub coarse: u64,
    pub fine: u64,
    pub square: u64,
}

fn snap(v: f64) -> f64 {
    (2.0 * jsmath::round(jsmath::round(v * Q) / 2.0)) / Q
}
fn gpt(c: &Pt) -> Pt {
    [snap(c[0]), snap(c[1])]
}
fn area(l: &[Pt]) -> f64 {
    let mut a = 0.0;
    for i in 1..l.len() {
        a += l[i - 1][0] * l[i][1] - l[i][0] * l[i - 1][1];
    }
    (a / 2.0).abs()
}
/// The record's marked rings (r.sq) and its next line's: square and fine ones are left as they are.
struct Sq<'a>(Option<&'a [Ring]>, usize);

fn gline(l: &[Pt], ring: bool, st: &mut GridStats, sq: &mut Sq) -> Vec<Pt> {
    if let Some(at) = sq.0 {
        sq.1 += 1;
        match at.get(sq.1 - 1) {
            Some(Ring::Square(_)) => {
                st.square += 1;
                return l.to_vec();
            }
            Some(Ring::Fine) => {
                st.fine += 1;
                return l.to_vec();
            }
            _ => {}
        }
    }
    let mut o: Vec<Pt> = Vec::with_capacity(l.len());
    for c in l {
        let p = gpt(c);
        if o.last().is_none_or(|q| q[0] != p[0] || q[1] != p[1]) {
            o.push(p);
        }
    }
    if if ring { o.len() < 4 || area(&o) < area(l) / 2.0 } else { o.len() < 2 } {
        st.fine += 1;
        return l.to_vec();
    }
    st.coarse += 1;
    o
}
fn ggeom(g: &Geom, st: &mut GridStats, sq: &mut Sq) -> Geom {
    match g {
        Geom::Point(c) => Geom::Point(gpt(c)),
        Geom::MultiPoint(c) => Geom::MultiPoint(c.iter().map(gpt).collect()),
        Geom::LineString(c) => Geom::LineString(gline(c, false, st, sq)),
        Geom::MultiLineString(c) => Geom::MultiLineString(c.iter().map(|l| gline(l, false, st, sq)).collect()),
        Geom::Polygon(c) => Geom::Polygon(c.iter().map(|l| gline(l, true, st, sq)).collect()),
        Geom::MultiPolygon(c) => Geom::MultiPolygon(c.iter().map(|p| p.iter().map(|l| gline(l, true, st, sq)).collect()).collect()),
        Geom::GeometryCollection(gs) => Geom::GeometryCollection(gs.iter().map(|x| ggeom(x, st, sq)).collect()),
    }
}
pub fn on_grid(r: &mut Rec, st: &mut GridStats) {
    if let Some(p) = &r.p {
        r.p = Some(gpt(p));
    }
    if let Some(g) = &r.g {
        r.g = Some(ggeom(g, st, &mut Sq(r.sq.as_deref(), 0)));
    }
    if let Some(o) = &r.o {
        r.o = Some(ggeom(o, st, &mut Sq(None, 0)));
    }
}

// ---------- themed.mjs ----------

/// Points and lines in a shape (themed.mjs's points).
fn points(g: &Geom) -> (usize, usize) {
    match g {
        Geom::Point(_) => (1, 1),
        Geom::LineString(c) | Geom::MultiPoint(c) => (c.len(), 1),
        Geom::Polygon(ls) | Geom::MultiLineString(ls) => (ls.iter().map(|l| l.len()).sum(), ls.len()),
        Geom::MultiPolygon(ps) => ps.iter().flatten().fold((0, 0), |(n, l), r| (n + r.len(), l + 1)),
        Geom::GeometryCollection(gs) => gs.iter().fold((0, 0), |(n, l), x| {
            let (a, b) = points(x);
            (n + a, l + b + 1)
        }),
    }
}
pub fn is_big(g: &Geom) -> bool {
    let (n, lines) = points(g);
    if n * 23 + lines * 4 + 80 <= BIG {
        return false;
    }
    if n * 6 > BIG {
        return true;
    }
    let mut s = String::new();
    json::geom(&mut s, g);
    s.len() > BIG
}

pub struct Converted {
    pub bytes: Vec<u8>,
    pub grid: GridStats,
    pub head: usize,
    pub way_names: usize,
    pub chunks: [usize; 7],
    pub pieces: Vec<usize>,
    /// Each theme's blocks (#724, BLOCK): [size, box, points' box] each, on blocks_box's scale;
    /// empty: the theme in one (poi's: its pieces, never blocks).
    pub blocks: [Vec<(usize, [u8; 4], [u8; 4])>; 7],
    pub big: usize,
    /// Its head's tallies (#585), as tallies.bin keeps them: columns::encode_tallies.
    pub tallies: Vec<u8>,
    /// Its admin boundaries' shapes, for names (BOUNDARIES: names.rs boundaries_bin).
    pub bounds: Vec<u8>,
    /// Its relations' ids and themes, for relations.bin (#685: relindex.rs).
    pub rels: Vec<(i64, u8)>,
    /// Its notable nodes' and ways' (#798: relindex.rs Spill), as rels, and the block of its
    /// theme each is in (0: the theme isn't in blocks; else its block's place, from 1).
    pub ids: [Vec<(i64, u8, u32)>; 2],
    /// The weight (weight_of) of the records of each theme the by-kind copy leaves out
    /// (COVERABLE) that have each of its kinds' keys (KIND_KEYS), and of them all (the
    /// last): for goblin-rs kinds, which copies those of the rare keys too (#752).
    pub kind_weights: KindWeights,
    /// Each key's records: in the themes the by-kind copy holds whole (poi, land, routes)
    /// and in the rest (#789): for goblin-rs kinds, which copies the rest's too of a key
    /// with few there (WIDEN_MAX), so has_tag() of it, anywhere, is complete.
    pub key_counts: FxHashMap<String, [u64; 2]>,
}

/// The themes the by-kind copy holds only some of (kinds.rs covers, #752): buildings,
/// points and roads. (addresses: none has a kind's key, else it's poi.)
pub const COVERABLE: [usize; 3] = [1, 3, 5];
pub type KindWeights = [[u64; crate::kinds::KIND_KEYS.len() + 1]; 7];
fn kind_weights(records: &[Rec]) -> KindWeights {
    let mut w: KindWeights = [[0; crate::kinds::KIND_KEYS.len() + 1]; 7];
    for r in records {
        let th = theme_of(r);
        if !COVERABLE.contains(&th) {
            continue;
        }
        let n = crate::themes::weight_of(r) as u64;
        w[th][crate::kinds::KIND_KEYS.len()] += n;
        for (i, k) in crate::kinds::KIND_KEYS.iter().enumerate() {
            if r.tag(k).is_some() {
                w[th][i] += n;
            }
        }
    }
    w
}
/// A way or node ways.bin or nodes.bin lists (#798): in poi, land or routes (themes.rs), or
/// a relation's member (its route's stops, a boundary's ways). Not every building and road.
fn notable(r: &Rec) -> bool {
    matches!(theme_of(r), 0 | 4 | 6) || r.pa.as_ref().is_some_and(|p| !p.is_empty())
}
fn key_counts(records: &[Rec]) -> FxHashMap<String, [u64; 2]> {
    let mut out: FxHashMap<String, [u64; 2]> = FxHashMap::default();
    for r in records {
        let side = if matches!(theme_of(r), 0 | 4 | 6) { 0 } else { 1 };
        for (k, _) in &r.tags {
            match out.get_mut(k.as_str()) {
                Some(c) => c[side] += 1,
                None => {
                    let mut c = [0; 2];
                    c[side] = 1;
                    out.insert(k.clone(), c);
                }
            }
        }
    }
    out
}
/// keycounts.json.gz (#789): { key: [in the whole themes, in the rest] }, the keys with
/// both (the others aren't for kinds to widen by).
fn key_counts_json(c: &FxHashMap<String, [u64; 2]>) -> Vec<u8> {
    let mut keys: Vec<(&String, &[u64; 2])> = c.iter().filter(|(_, n)| n[0] > 0 && n[1] > 0).collect();
    keys.sort();
    let mut o = Map::new();
    for (k, n) in keys {
        o.insert(k.clone(), serde_json::json!([n[0], n[1]]));
    }
    let mut s = String::new();
    js_json(&mut s, &Value::Object(o));
    crate::gzip::gzip(s.as_bytes())
}
/// index.json's kindKeys: { theme: { total, keys: { key: weight } } }, the themes and
/// keys with any.
fn kind_keys_json(w: &KindWeights) -> Value {
    let mut o = Map::new();
    for th in COVERABLE {
        let total = w[th][crate::kinds::KIND_KEYS.len()];
        if total == 0 {
            continue;
        }
        let mut keys = Map::new();
        for (i, k) in crate::kinds::KIND_KEYS.iter().enumerate() {
            if w[th][i] > 0 {
                keys.insert((*k).into(), w[th][i].into());
            }
        }
        o.insert(THEMES[th].into(), serde_json::json!({ "total": total, "keys": keys }));
    }
    Value::Object(o)
}

/// A sidecar tile's records: binary (tileExt rec.zst, the build's: recbin.rs), or JSON.
pub fn tile_records(src: &str, ext: &str, tip: &str) -> Vec<Rec> {
    let raw = read_tile(src, ext, tip);
    if ext.starts_with("rec.") {
        return crate::recbin::decode(&raw);
    }
    Parser::new(&raw).records().unwrap_or_else(|e| panic!("{src}/tiles/{tip}.{ext}: {e}"))
}

fn read_tile(src: &str, ext: &str, tip: &str) -> Vec<u8> {
    let path = format!("{src}/tiles/{tip}.{ext}");
    let file = std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    if ext.ends_with(".zst") {
        zstd::decode_all(&file[..]).unwrap()
    } else {
        let mut out = Vec::new();
        flate2::read::GzDecoder::new(&file[..]).read_to_end(&mut out).unwrap();
        out
    }
}

/// A record kept for its shape alone: an untagged way. Sidecars built between #654 and its
/// undo have them, for the browser to put relations' shapes together from; the packs, whose
/// relations keep their own shapes again, leave them out.
pub fn shape_only(r: &Rec) -> bool {
    r.t == 1 && r.tags.is_empty()
}

/// A record's box as the reader tests it (js/goblin/index.js query: r.b, else r.p): a shape's
/// own (js/goblin/codec.js: from its points as decoded), else the record's box, else its point.
/// A little wider, for the points' rounding (None: an empty shape).
fn box_of(r: &Rec) -> Option<[f64; 4]> {
    const E: f64 = 1e-4;
    let b = match &r.g {
        Some(g) => Some(crate::geometry::bbox_of(g)).filter(|b| b[0] <= b[2]),
        None => r.b.or(r.p.map(|p| [p[0], p[1], p[0], p[1]])),
    };
    b.map(|b| [b[0] - E, b[1] - E, b[2] + E, b[3] + E])
}

/// A block's box on its tile's scale (#724, js/goblin/tilesbin.js blockBox): each side a byte,
/// from a tile's width (or height) before it to two after it, west and south rounded down,
/// east and north up (so it holds them); 0 (west, south) and 255 (east, north): unbounded.
pub fn blocks_box(tile: [f64; 4], b: [f64; 4]) -> [u8; 4] {
    if !(b[0] <= b[2] && b[1] <= b[3]) {
        return [255, 255, 0, 0]; // (no record with a box: it meets no box)
    }
    let q = |v: f64, lo: f64, hi: f64, up: bool| {
        let x = ((v - lo) / (hi - lo) + 1.0) * 85.0;
        let x = if up { x.ceil() } else { x.floor() };
        x.clamp(0.0, 255.0) as u8
    };
    [q(b[0], tile[0], tile[2], false), q(b[1], tile[1], tile[3], false), q(b[2], tile[0], tile[2], true), q(b[3], tile[1], tile[3], true)]
}

/// A record's row's point, as the SQL page's pois has it (js/sql/reader.js poiRows, its
/// "@point" from js/goblin/index.js query, #773): with a huge shape (big), its outline's
/// label point if it has one, else its own; a relation whose shape its members make, its
/// own; else its shape's (a point's own), its outline's, or its own. Its own: p, else its
/// box's middle. None: no point at all.
pub fn row_point(r: &Rec, big: bool) -> Option<[f64; 2]> {
    use crate::geometry::label_point;
    let own = || r.p.or(r.b.map(|b| [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0]));
    if big {
        return if r.g.is_none() && r.o.is_some() { r.o.as_ref().map(label_point) } else { own() };
    }
    if r.t == 2 && r.m.is_some() && r.g.is_none() && r.o.is_none() {
        return own();
    }
    match (&r.g, &r.o) {
        (Some(Geom::Point(p)), _) => Some(*p),
        (Some(g), _) => Some(label_point(g)),
        (None, Some(o)) => Some(label_point(o)),
        (None, None) => own(),
    }
}
fn convert(mut records: Vec<Rec>, keys: Option<&HashSet<String>>, grid_on: bool, tile: [f64; 4], block: usize) -> Converted {
    let gz = gzip;
    records.retain(|r| !shape_only(r));
    let mut grid = GridStats::default();
    if grid_on {
        for r in &mut records {
            on_grid(r, &mut grid);
        }
    }
    // (Before their huge shapes are taken off: a whole record's weight.)
    let kind_weights = kind_weights(&records);
    let key_counts = key_counts(&records);
    let mut bigs: Vec<Vec<u8>> = Vec::new();
    // (Those with a huge shape, by type and id: their rows' points are their own, row_point.)
    let mut had_big: FxHashSet<(u8, i64)> = FxHashSet::default();
    let mut big = String::from("[");
    let mut at = 0usize;
    for r in &mut records {
        for kind in ["g", "o"] {
            let g = if kind == "g" { &r.g } else { &r.o };
            let Some(g) = g.as_ref().filter(|g| is_big(g)) else { continue };
            let sq = if kind == "g" { r.sq.clone() } else { None };
            let one = Rec { t: r.t, id: r.id, tags: Vec::new(), p: r.p, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(g.clone()), o: None, m: None, sq, pa: None, j: None };
            let b = gz(&encode(&[&one], false).plain);
            had_big.insert((r.t, r.id));
            if bigs.len() > 0 {
                big.push(',');
            }
            big.push('[');
            json::string(&mut big, ["n", "w", "r"][r.t as usize]);
            big.push_str(&format!(",{},", r.id));
            json::string(&mut big, kind);
            big.push_str(&format!(",{at},{},", b.len()));
            let kv: Vec<(&str, &str)> = r.tags.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            json::object_of_strings(&mut big, &kv);
            big.push(',');
            match &r.b {
                Some(bb) => {
                    big.push('[');
                    for (i, x) in bb.iter().enumerate() {
                        if i > 0 {
                            big.push(',');
                        }
                        json::num(&mut big, *x);
                    }
                    big.push(']');
                }
                None => big.push_str("null"),
            }
            big.push(']');
            at += b.len();
            bigs.push(b);
            if kind == "g" {
                r.g = None;
                r.sq = None;
            } else {
                r.o = None;
            }
        }
    }
    big.push(']');
    let mut parts: Vec<Vec<&Rec>> = THEMES.iter().map(|_| Vec::new()).collect();
    for r in &records {
        parts[theme_of(r)].push(r);
    }
    // The poi in pieces (themes.rs poi_pieces), and each record's theme bits, its piece's with poi's.
    let pieces: Vec<Vec<&Rec>> = if parts[0].is_empty() { Vec::new() } else { poi_pieces(&parts[0]).iter().map(|p| p.iter().map(|&i| parts[0][i]).collect()).collect() };
    let mut piece_of: FxHashMap<*const Rec, usize> = FxHashMap::default();
    // (The block each notable record is in, for ways.bin and nodes.bin, #798: a lookup reads
    // that block of the tile, not its theme whole. poi's: its piece.)
    let mut block_of: FxHashMap<(u8, i64), u32> = FxHashMap::default();
    for (j, p) in pieces.iter().enumerate() {
        for r in p {
            piece_of.insert(*r as *const Rec, j);
            if r.t < 2 && notable(r) {
                block_of.insert((r.t, r.id), j as u32);
            }
        }
    }
    parts[0] = pieces.iter().flatten().copied().collect();
    let bits: Vec<u32> = records.iter().map(|r| piece_of.get(&(r as *const Rec)).map_or(1 << theme_of(r), |&j| 1 | (1 << (PIECE + j)))).collect();
    let (mut head_json, tallies, strips) = head_and_tallies(&records, keys, Some(&bits));
    let tallies = crate::columns::encode_tallies(&tallies, |i| strips[i]);
    head_json.push_str(",\"big\":");
    head_json.push_str(&big);
    head_json.push('}');
    let head = gz(head_json.as_bytes());
    let encode_rs = |rs: &[&Rec]| {
        if rs.is_empty() {
            return Vec::new();
        }
        // (Whole tag sets: not key sets, nor the smaller of the two, #738.)
        gz(&encode(rs, false).plain)
    };
    let piece_bytes: Vec<Vec<u8>> = pieces.iter().map(|p| encode_rs(p)).collect();
    let mut chunks: Vec<Vec<u8>> = parts.iter().enumerate().map(|(i, rs)| if i == 0 { piece_bytes.concat() } else { encode_rs(rs) }).collect();
    // A theme of more than two blocks' bytes in blocks (#724, BLOCK): its records along a
    // Hilbert curve over the tile, by their boxes' middles, cut by weight into as many as its
    // bytes are blocks; each gzipped on its own, with the box of its records' boxes. A small box reads those it meets.
    // Each block's points' box too (#724): of its rows' points (row_point), for a query of
    // rows by their points (the SQL page's pois), which reads a block only if both meet
    // its box. Routes along the curve by their points, not their boxes' middles: a long
    // route's box meets most boxes, its point few (a small box with no tag, in France: its
    // routes 34 MB -> 6, the map's by their boxes 34 -> 40).
    let mut blocks: [Vec<(usize, [u8; 4], [u8; 4])>; 7] = Default::default();
    if block > 0 {
        for i in 1..parts.len() {
            if chunks[i].len() <= 2 * block {
                continue;
            }
            let mut rs = parts[i].clone();
            let by_point = i == 6;
            let key = |r: &Rec| {
                let b = box_of(r).unwrap_or([tile[0], tile[1], tile[0], tile[1]]);
                let c = match by_point.then(|| row_point(r, had_big.contains(&(r.t, r.id)))).flatten() {
                    Some(p) => p,
                    None => [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0],
                };
                let f = |v: f64, lo: f64, hi: f64| (((v - lo) / (hi - lo)).clamp(0.0, 1.0) * 65535.0) as u32;
                crate::hilbert(f(c[0], tile[0], tile[2]), f(c[1], tile[1], tile[3]))
            };
            rs.sort_by_cached_key(|r| key(r));
            let n = chunks[i].len().div_ceil(block);
            let total: usize = rs.iter().map(|r| crate::themes::weight_of(r)).sum();
            let (mut out, mut cur, mut w, mut done) = (Vec::new(), Vec::new(), 0usize, 0usize);
            for r in rs {
                cur.push(r);
                w += crate::themes::weight_of(r);
                if w * n >= total * (done + 1) && done + 1 < n {
                    out.push(std::mem::take(&mut cur));
                    done += 1;
                }
            }
            if !cur.is_empty() {
                out.push(cur);
            }
            let mut bytes = Vec::new();
            for (j, rs) in out.iter().enumerate() {
                for r in rs.iter().filter(|r| r.t < 2 && notable(r)) {
                    block_of.insert((r.t, r.id), j as u32);
                }
                let gz_of = gz(&encode(rs, false).plain);
                let mut bb = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
                let mut pb = bb;
                for r in rs {
                    if let Some(b) = box_of(r) {
                        bb = [bb[0].min(b[0]), bb[1].min(b[1]), bb[2].max(b[2]), bb[3].max(b[3])];
                    }
                    // (Every point its row might have, row_point's and the others, so one
                    // a little off isn't lost: its own, its shape's, its outline's. None:
                    // anywhere.)
                    let mut pts: Vec<[f64; 2]> = row_point(r, had_big.contains(&(r.t, r.id))).into_iter().collect();
                    pts.extend(r.p.or(r.b.map(|b| [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0])));
                    pts.extend(r.g.as_ref().map(crate::geometry::label_point));
                    pts.extend(r.o.as_ref().map(crate::geometry::label_point));
                    if pts.is_empty() {
                        pts = vec![[f64::NEG_INFINITY; 2], [f64::INFINITY; 2]];
                    }
                    const E: f64 = 1e-4;
                    for [x, y] in pts {
                        pb = [pb[0].min(x - E), pb[1].min(y - E), pb[2].max(x + E), pb[3].max(y + E)];
                    }
                }
                blocks[i].push((gz_of.len(), blocks_box(tile, bb), blocks_box(tile, pb)));
                bytes.extend_from_slice(&gz_of);
            }
            parts[i] = out.concat();
            chunks[i] = bytes;
        }
    }
    let names = gz(&way_names_of(&parts));
    let mut bytes = Vec::with_capacity(head.len() + names.len() + chunks.iter().map(|c| c.len()).sum::<usize>() + at);
    bytes.extend_from_slice(&head);
    bytes.extend_from_slice(&names);
    for c in &chunks {
        bytes.extend_from_slice(c);
    }
    for b in &bigs {
        bytes.extend_from_slice(b);
    }
    let mut sizes = [0usize; 7];
    for (i, c) in chunks.iter().enumerate() {
        sizes[i] = c.len();
    }
    Converted { bytes, grid, head: head.len(), way_names: names.len(), chunks: sizes, pieces: piece_bytes.iter().map(|p| p.len()).collect(), blocks, big: at, tallies, bounds: Vec::new(), rels: records.iter().filter(|r| r.t == 2).map(|r| (r.id, theme_of(r) as u8)).collect(), ids: [0u8, 1].map(|t| records.iter().filter(|r| r.t == t && notable(r)).map(|r| (r.id, theme_of(r) as u8, block_of.get(&(r.t, r.id)).map_or(0, |j| j + 1))).collect()), kind_weights, key_counts }
}

/// A JSON value as JSON.stringify writes what JSON.parse made of it.
pub fn js_json(out: &mut String, v: &Value) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => match (n.as_i64(), n.as_u64()) {
            (Some(i), _) if i.unsigned_abs() <= 1 << 53 => out.push_str(&i.to_string()),
            (_, Some(u)) if u <= 1 << 53 => out.push_str(&u.to_string()),
            _ => json::num(out, n.as_f64().unwrap()),
        },
        Value::String(s) => json::string(out, s),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                js_json(out, x);
            }
            out.push(']');
        }
        Value::Object(o) => {
            out.push('{');
            for (i, k) in json::key_order(o.keys().map(String::as_str)).into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                json::string(out, k);
                out.push(':');
                js_json(out, &o[k]);
            }
            out.push('}');
        }
    }
}

/// A tile's quadkey (js/goblin/tilesbin.js quadkey): a digit a zoom, its cell's place on a
/// Hilbert curve in the cell above (#529), from its box's middle.
/// A tile's zoom, column and row, from its bbox's middle (relindex.rs code).
fn tile_code(t: &Value) -> u64 {
    let zoom = t["zoom"].as_u64().unwrap() as u32;
    let b: Vec<f64> = t["bbox"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let x = crate::mercator::x_from_lon((b[0] + b[2]) / 2.0).round() as i64;
    let y = crate::mercator::y_from_lat((b[1] + b[3]) / 2.0).round() as i64;
    crate::relindex::code(zoom, crate::mercator::column_from_x(x, zoom), crate::mercator::row_from_y(y, zoom))
}

pub(crate) fn quadkey(t: &Value) -> String {
    let zoom = t["zoom"].as_u64().unwrap() as u32;
    if zoom == 0 {
        return String::new();
    }
    let b: Vec<f64> = t["bbox"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let x = crate::mercator::x_from_lon((b[0] + b[2]) / 2.0).round() as i64;
    let y = crate::mercator::y_from_lat((b[1] + b[3]) / 2.0).round() as i64;
    hilbert_key(crate::mercator::column_from_x(x, zoom), crate::mercator::row_from_y(y, zoom), zoom)
}

/// A grid cell's (column, row at a zoom) digits on the Hilbert curve, a zoom at a time.
pub(crate) fn hilbert_key(mut col: i64, mut row: i64, zoom: u32) -> String {
    let mut k = String::new();
    let mut s = 1i64 << zoom >> 1;
    while s > 0 {
        let (rx, ry) = (((col & s) > 0) as i64, ((row & s) > 0) as i64);
        k.push(char::from(b'0' + ((3 * rx) ^ ry) as u8));
        col &= s - 1;
        row &= s - 1;
        if ry == 0 {
            if rx == 1 {
                col = s - 1 - col;
                row = s - 1 - row;
            }
            std::mem::swap(&mut col, &mut row);
        }
        s >>= 1;
    }
    k
}

#[cfg(test)]
mod hilbert_tests {
    use super::hilbert_key;
    #[test]
    fn neighbours_and_cells() {
        // (As js/goblin/tilesbin.js quadkey, test/goblin-order.test.mjs.)
        assert_eq!(hilbert_key(1, 0, 1), "3");
        assert_eq!(hilbert_key(1, 2, 2), "13");
        let z = 5;
        let mut all: Vec<(String, i64, i64)> = (0..32).flat_map(|c| (0..32).map(move |r| (hilbert_key(c, r, z), c, r))).collect();
        all.sort();
        for w in all.windows(2) {
            assert_eq!((w[0].1 - w[1].1).abs() + (w[0].2 - w[1].2).abs(), 1, "{:?} then {:?}", w[0], w[1]);
        }
        // A zoom-3 cell's tiles: its key's, side by side.
        for (k, c, r) in &all {
            assert_eq!(&k[..3], hilbert_key(c >> 2, r >> 2, 3));
        }
    }
}

fn env_or(k: &str, d: f64) -> f64 {
    std::env::var(k).ok().filter(|v| !v.is_empty()).map(|v| v.parse().unwrap_or_else(|_| panic!("{k}={v}"))).unwrap_or(d)
}

pub fn run(src: &str, out: &str) {
    let mut index: Value = serde_json::from_str(&std::fs::read_to_string(format!("{src}/index.json")).unwrap()).unwrap();
    let ext = index.get("tileExt").and_then(|e| e.as_str()).unwrap_or("json.gz").to_string();
    let root = std::env::var("ROOT").map(std::path::PathBuf::from).unwrap_or_else(|_| crate::keys::checkout());
    let keys = if std::env::var("KEYS").is_ok_and(|v| v == "all") { None } else { Some(query_keys(&root)) };
    // (Before goblin-13, GRID=2 put shapes on a ~2 m grid: on the tile grid, there's none.)
    if std::env::var("GRID").is_ok_and(|v| v == "2") {
        panic!("themed: GRID=2: goblin-13's shapes are on the tile grid, and there's no other");
    }
    let grid_on = false;
    // (4 MB: a cold read anywhere in a part is quick, #339; js/goblin/parts.js PART_MAX.)
    let part_max = env_or("PART_MAX", 4e6) as usize;
    let jobs = (env_or("JOBS", std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64) as usize).max(1);
    std::fs::create_dir_all(out).unwrap();
    // (In the quadtree's order, not the GOB's: #432, js/goblin/tilesbin.js inTileOrder.)
    let mut keyed: Vec<(String, usize, Value)> = std::mem::take(index["tiles"].as_array_mut().unwrap()).into_iter().enumerate().map(|(i, t)| (quadkey(&t), i, t)).collect();
    keyed.sort_by(|a, b| a.0.cmp(&b.0));
    // (Each tile's place in the sidecar's index, for BOUNDARIES.)
    let was: Vec<usize> = keyed.iter().map(|k| k.1).collect();
    *index["tiles"].as_array_mut().unwrap() = keyed.into_iter().map(|(_, _, t)| t).collect();
    let tips: Vec<String> = index["tiles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| {
            let mut s = String::new();
            js_json(&mut s, &t["tip"]);
            s
        })
        .collect();
    let mut parts: Vec<(String, usize)> = vec![("tiles.0.pack".into(), 0)];
    let mut fh = std::io::BufWriter::new(std::fs::File::create(format!("{out}/tiles.0.pack")).unwrap());
    let (mut offset, mut heads, mut big_bytes, mut way_name_bytes) = (0usize, 0usize, 0usize, 0usize);
    let mut per_theme = [0usize; 7];
    let mut kind_weights_all: KindWeights = [[0; crate::kinds::KIND_KEYS.len() + 1]; 7];
    let mut key_counts_all: FxHashMap<String, [u64; 2]> = FxHashMap::default();
    let mut grid = GridStats::default();
    // (Its heads' tallies, #585: TALLIES, for goblin-rs columns' exact counts. Beside the
    // packs' folder, not in it: not uploaded.)
    let mut tally_out = std::env::var("TALLIES").ok().filter(|p| !p.is_empty()).map(|p| crate::columns::TalliesFile::write(&p));
    // (Its admin boundaries' shapes, BOUNDARIES (#646), for names: so it needn't read the
    // whole sidecar for them. Beside the packs too.)
    let bounds_path = std::env::var("BOUNDARIES").ok().filter(|p| !p.is_empty());
    // (Each tile's boundaries, as converted: to a scratch file beside BOUNDARIES, not held,
    // ~6 GB on the planet; where each is in it, by its place in the sidecar's index.)
    let mut bounds_tmp = bounds_path.as_ref().map(|p| {
        let path = format!("{p}.part");
        (std::io::BufWriter::new(std::fs::File::create(&path).unwrap()), path, 0u64)
    });
    let mut bounds_at: Vec<(u64, u64)> = vec![(0, 0); if bounds_path.is_some() { tips.len() } else { 0 }];
    // (Progress, every 50 tiles written, as the build's: of the sidecar's bytes, and the time.)
    let started = std::time::Instant::now();
    let src_bytes: Vec<u64> = index["tiles"].as_array().unwrap().iter().map(|t| t["bytes"].as_u64().unwrap_or(0)).collect();
    let src_total = src_bytes.iter().sum::<u64>().max(1);
    let mut src_done = 0u64;
    // (Each tile's code, for relations.bin: relindex.rs.)
    let codes: Vec<u64> = index["tiles"].as_array().unwrap().iter().map(tile_code).collect();
    let mut rels: Vec<(i64, u64)> = Vec::new();
    // (Notable nodes' and ways', #798: spilled by id, beside the packs' folder's.)
    let mut spills = [crate::relindex::Spill::new(&format!("{out}/nodes.tmp")), crate::relindex::Spill::new(&format!("{out}/ways.tmp"))];
    // (Each tile's box, for its blocks': BLOCK, bytes a block (#724), 32 kB: a small box reads
    // about 40% less on Waterloo, for a build 8% bigger; 0, none.)
    let tile_boxes: Vec<[f64; 4]> = index["tiles"].as_array().unwrap().iter().map(|t| std::array::from_fn(|i| t["bbox"][i].as_f64().unwrap())).collect();
    let block = env_or("BLOCK", 32768.0) as usize;
    let tiles = index["tiles"].as_array_mut().unwrap();
    // Tiles converted by `jobs` threads, each taking the next as soon as it's free,
    // and written in the index's order. (In batches, each waited for its biggest tile:
    // a fifth of the planet's CPU idle.) At most `window` tiles ahead of the one
    // written next are converted, so those waiting their turn stay few.
    let window = jobs * 16;
    let next = AtomicUsize::new(0);
    let written = (Mutex::new(0usize), Condvar::new());
    let (tx, rx) = std::sync::mpsc::channel::<(usize, Converted)>();
    std::thread::scope(|scope| {
        for _ in 0..jobs {
            let (tx, next, written, tips, ext, keys, want_bounds, tile_boxes) = (tx.clone(), &next, &written, &tips, &ext, &keys, bounds_path.is_some(), &tile_boxes);
            scope.spawn(move || loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                if k >= tips.len() {
                    break;
                }
                {
                    let mut w = written.0.lock().unwrap();
                    while k >= *w + window {
                        w = written.1.wait(w).unwrap();
                    }
                }
                let recs = tile_records(src, ext, &tips[k]);
                let b = if want_bounds { crate::names::boundaries_bin(&recs) } else { Vec::new() };
                let mut c = convert(recs, keys.as_ref(), grid_on, tile_boxes[k], block);
                c.bounds = b;
                if tx.send((k, c)).is_err() {
                    break;
                }
            });
        }
        drop(tx);
        let mut waiting: BTreeMap<usize, Converted> = BTreeMap::new();
        let mut k = 0;
        for (j, c) in rx {
            waiting.insert(j, c);
            while let Some(c) = waiting.remove(&k) {
                let last = parts.last().unwrap().1;
                if offset > last && offset + c.bytes.len() - last > part_max {
                    fh.flush().unwrap();
                    let file = format!("tiles.{}.pack", parts.len());
                    fh = std::io::BufWriter::new(std::fs::File::create(format!("{out}/{file}")).unwrap());
                    parts.push((file, offset));
                }
                fh.write_all(&c.bytes).unwrap();
                if let Some(w) = tally_out.as_mut() {
                    w.tile(&c.tallies);
                }
                if let Some((w, _, at)) = bounds_tmp.as_mut() {
                    w.write_all(&c.bounds).unwrap();
                    bounds_at[was[k]] = (*at, c.bounds.len() as u64);
                    *at += c.bounds.len() as u64;
                }
                rels.extend(c.rels.iter().map(|&(id, theme)| (id, codes[k] * 8 + theme as u64)));
                for (s, ids) in spills.iter_mut().zip(&c.ids) {
                    for &(id, theme, b) in ids {
                        s.add(id, codes[k] * 8 + theme as u64, b);
                    }
                }
                let t: &mut Map<String, Value> = tiles[k].as_object_mut().unwrap();
                t.insert("offset".into(), offset.into());
                t.insert("head".into(), c.head.into());
                t.insert("wayNames".into(), c.way_names.into());
                t.insert("chunks".into(), c.chunks.iter().map(|&n| Value::from(n)).collect());
                if !c.pieces.is_empty() {
                    t.insert("pieces".into(), c.pieces.iter().map(|&n| Value::from(n)).collect());
                }
                if c.blocks.iter().any(|b| !b.is_empty()) {
                    t.insert("blocks".into(), c.blocks.iter().enumerate().map(|(i, b)| Value::Array(b.iter().map(|(n, q, p)| if i == 6 { serde_json::json!([n, q[0], q[1], q[2], q[3], p[0], p[1], p[2], p[3]]) } else { serde_json::json!([n, q[0], q[1], q[2], q[3]]) }).collect())).collect());
                }
                t.insert("big".into(), c.big.into());
                t.insert("bytes".into(), c.bytes.len().into());
                way_name_bytes += c.way_names;
                big_bytes += c.big;
                offset += c.bytes.len();
                heads += c.head;
                for i in 0..7 {
                    per_theme[i] += c.chunks[i];
                    for (a, b) in kind_weights_all[i].iter_mut().zip(c.kind_weights[i]) {
                        *a += b;
                    }
                }
                for (k, n) in &c.key_counts {
                    let a = key_counts_all.entry(k.clone()).or_default();
                    a[0] += n[0];
                    a[1] += n[1];
                }
                grid.coarse += c.grid.coarse;
                grid.fine += c.grid.fine;
                grid.square += c.grid.square;
                src_done += src_bytes[k];
                k += 1;
                if k % 50 == 0 {
                    println!("{k}/{} tiles, {:.1}% of the sidecar, {:.0} MB written; {}", tips.len(), 100.0 * src_done as f64 / src_total as f64, offset as f64 / 1e6, crate::clock(started.elapsed().as_secs_f64()));
                }
                *written.0.lock().unwrap() = k;
                written.1.notify_all();
            }
        }
    });
    fh.flush().unwrap();
    drop(fh);
    // (The steps after the tiles, timed: #461's "towards the end".)
    let mut t_end = std::time::Instant::now();
    let mut lap = |what: &str| {
        println!("{what}: {:.1} s", t_end.elapsed().as_secs_f64());
        t_end = std::time::Instant::now();
    };
    lap("tiles written");
    if let Some(w) = tally_out {
        w.finish();
        lap("tallies");
    }
    if let Some(p) = &bounds_path {
        // (In the sidecar index's order, each tile's bbox, length and boundaries.)
        let mut order: Vec<usize> = (0..tips.len()).collect();
        order.sort_by_key(|&k| was[k]);
        let (w, tmp, _) = bounds_tmp.take().unwrap();
        drop(w.into_inner().unwrap());
        let src = std::fs::File::open(&tmp).unwrap();
        // In groups of ~16 MB, each its own zstd frame, compressed on every core (names'
        // zstd::decode_all reads the frames one after another, as one stream). The groups
        // are by bytes alone, so the file is the same on any number of cores.
        let mut groups: Vec<Vec<usize>> = vec![Vec::new()];
        let mut in_group = 0u64;
        for k in order {
            in_group += 40 + bounds_at[was[k]].1;
            groups.last_mut().unwrap().push(k);
            if in_group >= 16 << 20 {
                groups.push(Vec::new());
                in_group = 0;
            }
        }
        let frame = |gi: usize, group: &[usize]| -> (u64, Vec<u8>) {
            let mut raw: Vec<u8> = if gi == 0 { crate::names::BOUNDARIES_MAGIC.to_vec() } else { Vec::new() };
            for &k in group {
                for i in 0..4 {
                    raw.extend_from_slice(&index["tiles"][k]["bbox"][i].as_f64().unwrap().to_le_bytes());
                }
                let (at, len) = bounds_at[was[k]];
                raw.extend_from_slice(&len.to_le_bytes());
                let from = raw.len();
                raw.resize(from + len as usize, 0);
                std::os::unix::fs::FileExt::read_exact_at(&src, &mut raw[from..], at).unwrap();
            }
            (raw.len() as u64, zstd::encode_all(&raw[..], 3).unwrap())
        };
        let mut out = std::io::BufWriter::new(std::fs::File::create(p).unwrap());
        let mut raw_len = 0u64;
        // (jobs groups at a time: ~16 MB each of them held, raw and compressed.)
        for batch in groups.iter().enumerate().collect::<Vec<_>>().chunks(jobs) {
            let done: Vec<(u64, Vec<u8>)> = { use rayon::prelude::*; batch.par_iter().map(|&(gi, g)| frame(gi, g)).collect() };
            for (n, z) in done {
                raw_len += n;
                out.write_all(&z).unwrap();
            }
        }
        out.flush().unwrap();
        drop(out);
        drop(src);
        std::fs::remove_file(&tmp).unwrap();
        println!("boundaries: {:.2} MB, {:.2} MB zstd", raw_len as f64 / 1e6, std::fs::metadata(p).unwrap().len() as f64 / 1e6);
        lap("boundaries written");
    }
    let mut id_index: Vec<(&str, Map<String, Value>)> = Vec::new();
    for (s, name) in spills.into_iter().zip(["nodes", "ways"]) {
        let (bytes, ix) = s.encode(crate::relindex::IDS_BLOCK, &format!("{name}.bin"));
        std::fs::write(format!("{out}/{name}.bin"), &bytes).unwrap();
        println!("{name}: {}, {:.2} MB in {} blocks", ix["count"], bytes.len() as f64 / 1e6, ix["blocks"]);
        id_index.push((name, ix));
    }
    lap("ways and nodes written");
    let in_tiles = rels.len();
    let (rel_bytes, rel_index) = crate::relindex::encode(rels, crate::relindex::BLOCK);
    std::fs::write(format!("{out}/relations.bin"), &rel_bytes).unwrap();
    println!("relations: {} ({} in tiles), {:.2} MB in {} blocks", rel_index["count"], in_tiles, rel_bytes.len() as f64 / 1e6, rel_index["blocks"]);
    lap("relations written");
    let o = index.as_object_mut().unwrap();
    o.insert("format".into(), "goblin-14".into());
    o.insert("relations".into(), Value::Object(rel_index));
    for (name, ix) in id_index {
        o.insert(name.into(), Value::Object(ix));
    }
    if parts.len() == 1 {
        std::fs::rename(format!("{out}/tiles.0.pack"), format!("{out}/tiles.pack")).unwrap();
        o.insert("pack".into(), "tiles.pack".into());
    } else {
        let ps: Vec<Value> = parts
            .iter()
            .map(|(file, start)| {
                let mut m = Map::new();
                m.insert("file".into(), file.as_str().into());
                m.insert("start".into(), (*start).into());
                Value::Object(m)
            })
            .collect();
        o.insert("parts".into(), ps.into());
    }
    o.insert("themes".into(), THEMES.iter().map(|&t| Value::from(t)).collect());
    o.insert("kindKeys".into(), kind_keys_json(&kind_weights_all));
    std::fs::write(format!("{out}/keycounts.json.gz"), key_counts_json(&key_counts_all)).unwrap();
    let mut s = String::new();
    js_json(&mut s, &index);
    std::fs::write(format!("{out}/index.json"), s).unwrap();
    lap("index.json written");
    let mb = |n: usize| format!("{:.2} MB", n as f64 / 1e6);
    if grid.coarse + grid.fine > 0 {
        println!("grid: {} lines at ~2 m, {} kept at ~1 m, {} square", grid.coarse, grid.fine, grid.square);
    }
    let themes: Vec<String> = THEMES.iter().zip(per_theme).map(|(n, b)| format!("{n} {}", mb(b))).collect();
    println!("{} tiles, {}: heads {}, way names {}, huge shapes {}; {}", tips.len(), mb(offset), mb(heads), mb(way_name_bytes), mb(big_bytes), themes.join(", "));
}

#[cfg(test)]
mod relation_shape_tests {
    use super::*;
    fn rec(t: u8, id: i64, tags: &[(&str, &str)], g: Option<Geom>) -> Rec {
        let tags = tags.iter().map(|&(k, v)| (k.to_string(), v.to_string())).collect();
        Rec { t, id, tags, p: Some([-80.5, 43.4]), b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g, o: None, m: None, sq: None, pa: None, j: None }
    }
    #[test]
    fn a_blocks_box_holds_its_records_on_its_tiles_scale() {
        let tile = [0.0, 0.0, 1.0, 2.0];
        // (A tile's width before it to two after: 85 a tile, west and south down, east and north up.)
        assert_eq!(blocks_box(tile, [0.0, 0.0, 1.0, 2.0]), [85, 85, 170, 170]);
        assert_eq!(blocks_box(tile, [0.5, 0.01, 0.51, 0.02]), [127, 85, 129, 86]);
        // (Past a tile before or two after: unbounded.)
        assert_eq!(blocks_box(tile, [-5.0, -5.0, 9.0, 9.0]), [0, 0, 255, 255]);
        // (No box at all: one that meets none.)
        assert_eq!(blocks_box(tile, [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY]), [255, 255, 0, 0]);
    }

    #[test]
    fn a_relation_keeps_its_shape_and_an_untagged_member_is_left_out() {
        // A bus route, with its line or without, and an untagged member way (as a sidecar
        // built since #654 has).
        let line = || Geom::LineString((0..50).map(|i| [-80.5 + i as f64 * 1e-3, 43.4 + (i % 3) as f64 * 1e-3]).collect());
        let route = |g| rec(2, 1, &[("type", "route"), ("route", "bus")], g);
        let with = convert(vec![route(Some(line())), rec(1, 10, &[], Some(line()))], None, false, [0.0, 0.0, 1.0, 1.0], 0);
        let without = convert(vec![route(None)], None, false, [0.0, 0.0, 1.0, 1.0], 0);
        assert!(with.chunks[6] > without.chunks[6], "the route keeps its shape: {} vs {}", with.chunks[6], without.chunks[6]);
        // (An untagged way's theme would be addresses', none of which are here.)
        assert_eq!(with.chunks.iter().enumerate().filter(|&(t, &n)| t != 6 && n > 0).count(), 0, "nothing but the route: {:?}", with.chunks);
    }
}
