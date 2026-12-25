// SPDX-License-Identifier: AGPL-3.0-only
// A by-kind copy of a goblin sidecar's poi, land and routes (#333), for queries over big
// boxes: the records grouped by kind (kindsOf), each kind's in spatial order, in blocks
// read by byte range, so "hospitals in Ontario" reads the hospitals, not every tile's poi.
// And the roads, buildings and small points with a kind's key too rare in their theme
// to read its tiles for (covers, #752), filed under those keys' kinds alone. Needs
// themed's index.json kindKeys; COVER_MAX: how rare (0.02 of the theme's weight).
// Huge shapes aren't copied: a block points at the tile pack's. (The other themes a query
// reads from the tiles, as ever: their heads or columns say which.) With COPY=areas, the
// named-areas copy (#383); with COPY=both, both, from one read of the sidecar (TMP_DIR, if
// set, a copy's with -kinds or -areas after it).
// QRANK: its records' "@pop", as themed's (qrank.rs, #869).
// SIDECAR_DIR: the tiles GOBLIN_DIR was made from (goblin-rs themed), read again here the
// same way, so a block's records are the tiles' own. Writes into GOBLIN_DIR kinds.N.pack
// and kinds.json, and lists them in its index.json ("kinds"). In two passes: the tiles'
// records, split by where they are (a cell of SPLIT_BITS a side) into TMP_DIR
// (GOBLIN_DIR/kinds.tmp by default), then cell by cell, in Hilbert order (#529), each kind's in
// order, in blocks (where one ends: past 3/4 of BLOCK_KB, where a record's hash says, #432).
// kinds.json: { version: 3, parts: [{ file, start }] (as written, the starts alone:
// js/goblin/parts.js), kinds: their names, in order, keys: COPY_KEYS, refs }: the top of a tree over the
// kinds' trees (TOP refs at most), in the kinds' order. (COPY=areas: version 2, no kinds.)
// A ref: [bbox, at, length, summary, level, big(, base, dirBase(, names))]. names, in
// kinds.json's tree: the kinds under it, [first, last] (version 3, #442). at: from base (a
// block's) or dirBase (a directory piece's), its own if it has them (a kind's top refs:
// where its blocks and its directory start), else its list's (kinds.json's: 0). Level 0:
// a block, gzipped records (big: their huge shapes, [type, id, "g"|"o", start in the tile
// pack, bytes(, tol or null, its coarse outline's bytes)]: the outline, #905, written right
// after the shape, its bytes on the shape's entry, not an entry of its own (fold_coarse); "c"
// (start, bytes) where it isn't); else a piece of a directory, a gzipped JSON list of neighbouring refs a
// level down. summary: of the records under it, as head columns (js/goblin/columns.js),
// [types, themes, { key: entries }], of at most CAP_BLOCK (a block's) or CAP (a
// directory's) values a key: past that, "some value"; written with the keys of the same
// entries together. A kind's tree: up to ROOT refs.
//   goblin-rs kinds SIDECAR_DIR GOBLIN_DIR   [COPY=areas|both, JOBS, PART_MAX,
//   SPLIT_BITS, CELL_MAX, TMP_DIR; BLOCK_KB, CELL_BITS, DIR_KB, ROOT, TOP, CAP, CAP_BLOCK]
// Blocks and directory pieces are compressed as the pack is (zstd, gzip.rs pack). A cell is
// split in four past CELL_MAX bytes (1e9) of its records as written
// here: it bounds memory only, as each kind's records come in the same order either way. Cells
// are blocked a few at once, on all cores (AHEAD of their records), each one's blocks
// encoded on all cores. (So SPLIT_BITS is 8 by default: the planet's cells under CELL_MAX,
// its biggest 4.3 GB at 6.)
// GOBLIN_DIR's tiles must be listed in its index.json (goblin-rs themed's), not tiles.bin.

use crate::codec::{encode, Rec};
use crate::geometry::{all_points, Geom};
use crate::gzip::pack;
use crate::json;
use crate::jsmath;
use crate::keys::query_keys;
use crate::simplify::simplified;
use crate::themed::{is_big, js_json, size_tag, tile_records};
use crate::themes::{head_of, js_cmp, theme_of};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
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
fn options(areas: bool) -> Opts {
    Opts {
        // (Of records in recbin.rs, about a fifth of their JSON: Ontario's blocks as many as
        // at 128 KB of JSON, before.)
        block: env_or("BLOCK_KB", 20.0) * 1024.0,
        cell_bits: env_num("CELL_BITS").map_or(8, |v| v as u32),
        // (The by-kind copy's pieces: 256 KB; the named areas', 1 MB: kinds.mjs.)
        dir: env_or("DIR_KB", if areas { 1024.0 } else { 256.0 }) * 1024.0,
        root: env_or("ROOT", 64.0) as usize,
        top: env_or("TOP", 4096.0) as usize,
        cap: env_or("CAP", 32.0) as usize,
        cap_block: env_or("CAP_BLOCK", 256.0) as usize,
    }
}

/// A string's length in UTF-16 code units (a JS string's length): a unit for each
/// character, two for each past U+FFFF (a four-byte one in UTF-8).
fn utf16_len(s: &str) -> usize {
    s.bytes().map(|b| ((b & 0xC0) != 0x80) as usize + (b >= 0xF0) as usize).sum()
}

// ---------- js/goblin/kinds.js ----------

/// js/goblin/kinds.js KEYS: OSM's primary-feature keys and a few more (#383), written in
/// kinds.json for the reader.
pub(crate) const KIND_KEYS: [&str; 65] = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse", "natural", "waterway", "boundary", "route", "aeroway", "piste:type", "golf", "power", "barrier", "aerialway", "building", "geological", "highway", "place", "railway", "telecom", "water", "site", "playground", "attraction", "traffic_calming", "education", "restriction", "indoor", "seamark:type", "advertising", "manhole", "climbing", "entrance", "industrial", "cycleway", "disc_golf", "roller_coaster", "traffic_sign", "area:highway", "cemetery", "residential", "ceremonial_gate", "pipeline", "allotments", "community_centre", "animal", "memorial", "elevator", "junction", "marker", "utility", "police", "crossing", "ford"];
/// js/goblin/kinds.js COPY_KEYS: the keys the copy's kinds are of: KIND_KEYS, which say
/// what a thing is, and a street's bike lanes by its sides, and a footway's kind (last, so
/// that highway=footway footway=sidewalk reads footway=sidewalk's kind: js coveredBy).
pub(crate) const COPY_KEYS: [&str; KIND_KEYS.len() + 4] = {
    let mut out = [""; KIND_KEYS.len() + 4];
    let mut i = 0;
    while i < KIND_KEYS.len() {
        out[i] = KIND_KEYS[i];
        i += 1;
    }
    [out[i], out[i + 1], out[i + 2], out[i + 3]] = ["cycleway:both", "cycleway:left", "cycleway:right", "footway"];
    out
};
/// A record's kinds: each of COPY_KEYS it has (#442), "~" if none.
fn kinds_of(r: &Rec) -> Vec<String> {
    let out: Vec<String> = COPY_KEYS.iter().filter_map(|k| r.tag(k).map(|v| format!("{k}={v}"))).collect();
    if out.is_empty() { vec!["~".into()] } else { out }
}
/// The themes it holds whole: poi, land and routes.
fn whole_theme(th: usize) -> bool {
    matches!(th, 0 | 4 | 6)
}
/// Of the themes it holds some of (themed.rs COVERABLE: buildings, points, roads), the
/// kinds' keys whose records it holds too, every one of the theme's with the key (#752):
/// those at most COVER_MAX (0.02) of the theme's weight (themed's index.json kindKeys).
/// A query whose kinds are all of these reads none of that theme's tiles: the seamarks
/// on bridges, buildings and beacons, not every road, building and small point in the
/// box. Set once, in run; none for the named areas' copy, or from a themed before it.
/// And whatever their weight, COVER_ALWAYS's keys; and of COVER_BUT's, too common to hold, every
/// value but the common ones ("highway!residential" in the list, #993): a query for the
/// others, highway=cycleway, reads none of the theme's tiles either (js/goblin/kinds.js
/// coveredBy).
static COVERS: std::sync::OnceLock<[Vec<String>; 7]> = std::sync::OnceLock::new();
const COVER_ALWAYS: [&str; 7] = ["railway", "public_transport", "barrier", "power", "crossing", "cycleway", "footway"];
/// (Each value left out is at least 0.5% of the planet's buildings by weight, or 2% of its
/// roads or small points, in a sample of 2026-12-24's: but the sides' "separate", which says
/// there's no lane. Fixed, not each build's own, so that a build's kinds are the last one's.
/// test/catalogcopy.test.mjs: which of the map's layers still read the tiles.)
const COVER_BUT: [(&str, &[&str]); 6] = [
    ("building", &["yes", "house", "residential", "detached", "apartments", "garage", "shed"]),
    ("highway", &["residential", "service", "unclassified", "track", "footway", "path", "tertiary", "secondary", "primary"]),
    ("natural", &["tree"]),
    ("cycleway:both", &["no", "separate"]),
    ("cycleway:left", &["no", "separate"]),
    ("cycleway:right", &["no", "separate"]),
];
fn covers_of(index: &Value, cover_max: f64) -> [Vec<String>; 7] {
    let mut out: [Vec<String>; 7] = Default::default();
    for th in crate::themed::COVERABLE {
        let t = &index["kindKeys"][crate::themes::THEMES[th]];
        let total = t["total"].as_f64().unwrap_or(0.0);
        if total <= 0.0 || cover_max <= 0.0 {
            continue;
        }
        for k in COPY_KEYS {
            let w = t["keys"][k].as_f64().unwrap_or(0.0);
            if w > 0.0 && (w <= cover_max * total || COVER_ALWAYS.contains(&k)) {
                out[th].push(k.into());
            } else if w > 0.0 {
                let but = COVER_BUT.iter().filter(|(of, _)| *of == k).flat_map(|(_, vs)| *vs);
                out[th].extend(but.map(|v| format!("{k}!{v}")));
            }
        }
    }
    out
}
/// The keys whose records it holds wherever they are (#789): those with few outside the
/// themes it holds whole (themed's keycounts.json.zst, or an older build's .gz: at most WIDEN_MAX, 0.05, of those
/// in them), so has_tag() of one, anywhere, finds them all. (A road, building or point of
/// one is filed under "~", its covered kinds' if any: so no kind's query reads it twice,
/// from here and its tiles.) Set once, in run; none for the named areas' copy.
static WIDEN: std::sync::OnceLock<FxHashSet<String>> = std::sync::OnceLock::new();
fn widen_of(dir: &str, widen_max: f64) -> FxHashSet<String> {
    let Ok(z) = std::fs::read(format!("{dir}/keycounts.json.zst")).or_else(|_| std::fs::read(format!("{dir}/keycounts.json.gz"))) else { return FxHashSet::default() };
    let text = crate::gzip::unpack(&z);
    let counts: Value = serde_json::from_slice(&text).unwrap();
    let f = |v: &Value| v.as_f64().unwrap_or(0.0);
    counts.as_object().unwrap().iter().filter(|(_, n)| f(&n[1]) <= widen_max * f(&n[0])).map(|(k, _)| k.clone()).collect()
}
fn widened(r: &Rec) -> bool {
    WIDEN.get().is_some_and(|w| !w.is_empty() && r.tags.iter().any(|(k, _)| w.contains(k.as_str())))
}
fn covered(th: usize) -> &'static [String] {
    COVERS.get().map_or(&[], |c| c[th].as_slice())
}
/// Whether a theme's covers hold a tag: its key's in them, or some of its "key!value"s are,
/// and not this one.
fn covers_tag(cov: &[String], k: &str, v: &str) -> bool {
    let mut but = false;
    for c in cov {
        match c.strip_prefix(k) {
            Some("") => return true,
            Some(rest) if rest.starts_with('!') => {
                if &rest[1..] == v {
                    return false;
                }
                but = true;
            }
            _ => {}
        }
    }
    but
}
fn in_kinds(r: &Rec) -> bool {
    let th = theme_of(r);
    whole_theme(th) || widened(r) || {
        let cov = covered(th);
        COPY_KEYS.iter().any(|k| r.tag(k).is_some_and(|v| covers_tag(cov, k, v)))
    }
}
/// The kinds it's filed under: each of its kinds (kinds_of); one of a theme held in
/// part (covers), those of the theme's covered keys alone (a road that's a bridge too,
/// under seamark:type=bridge, not highway=primary: highway's are the tiles').
pub fn filed_kinds(r: &Rec) -> Vec<String> {
    let th = theme_of(r);
    if whole_theme(th) {
        return kinds_of(r);
    }
    let cov = covered(th);
    let out: Vec<String> = COPY_KEYS.iter().filter_map(|k| r.tag(k).filter(|v| covers_tag(cov, k, v)).map(|v| format!("{k}={v}"))).collect();
    if out.is_empty() { vec!["~".into()] } else { out }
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

/// Where a point is on a Hilbert curve over the world (16 bits a side, lon and lat): a
/// cell (its first 2k bits, a cell of k bits a side) is one run of it, as on a Morton
/// curve, but a box's cells are in fewer runs (#529: parks in Ontario's box, 15 runs of
/// blocks -> 13).
pub fn curve(x: f64, y: f64) -> u64 {
    let (mut xx, mut yy) = ((((x + 180.0) / 360.0) * 65535.0).floor() as i64, (((y + 90.0) / 180.0) * 65535.0).floor() as i64);
    let mut d = 0u64;
    let mut s = 1i64 << 15;
    while s > 0 {
        let rx = ((xx & s) > 0) as i64;
        let ry = ((yy & s) > 0) as i64;
        d += (s * s) as u64 * ((3 * rx) ^ ry) as u64;
        // (The quadrant turned, so the curve goes on from where it left off.)
        if ry == 0 {
            if rx == 1 {
                xx = s - 1 - (xx & (s - 1));
                yy = s - 1 - (yy & (s - 1));
            } else {
                xx &= s - 1;
                yy &= s - 1;
            }
            std::mem::swap(&mut xx, &mut yy);
        } else {
            xx &= s - 1;
            yy &= s - 1;
        }
        s >>= 1;
    }
    d
}

#[cfg(test)]
mod blocker_tests {
    use super::*;
    // A record from two tiles (a way across their edge) in its kind's blocks once; another
    // kind's copy of it, another record, and one in the next cell (a new list), kept.
    #[test]
    fn a_record_from_two_tiles_once() {
        let o = Opts { block: 20.0 * 1024.0, cell_bits: 8, dir: 0.0, root: 0, top: 0, cap: 0, cap_block: 0 };
        let mut b = Blocker { o: &o, keys: None, tags: false, cur: FxHashMap::default(), lists: Vec::new(), seen: FxHashMap::default() };
        let line = |kind: &str, id: u64, tile: u32| {
            let mut rec = vec![1];
            crate::recbin::uv(&mut rec, id);
            rec.extend_from_slice(&[0, 0, 0]);
            Line { kind: kind.into(), m: 77, tile, n: 0, bx: [0.0; 4], big: Vec::new(), weight: rec.len() as u32, most: 0.0, pop: 0.0, rec }
        };
        let mut far = line("park", 7, 2);
        far.m = 77 + 4u64.pow(16 - 8);
        for l in [line("park", 5, 0), line("park", 5, 1), line("park", 6, 1), line("garden", 5, 1), far] {
            b.add(l);
        }
        let lists = b.cur.values().map(|(l, _)| l).chain(b.lists.iter());
        let mut got: Vec<(String, u32)> = lists.flat_map(|l| l.iter().map(|x| (x.kind.clone(), x.tile * 100 + crate::recbin::type_and_id(&x.rec).1 as u32))).collect();
        got.sort();
        assert_eq!(got, vec![("garden".to_string(), 105), ("park".to_string(), 5), ("park".to_string(), 106), ("park".to_string(), 207)]);
    }
}

#[cfg(test)]
mod curve_tests {
    use super::curve;
    // Every cell one run: the points of a cell k bits a side share their first 2k bits,
    // and neighbours on the curve are neighbours on the grid.
    #[test]
    fn cells_are_runs_and_steps_are_neighbours() {
        let at = |i: i64, j: i64, n: i64| curve(-180.0 + (i as f64 + 0.5) * 360.0 / n as f64, -90.0 + (j as f64 + 0.5) * 180.0 / n as f64);
        let n = 64;
        let mut pts: Vec<(u64, i64, i64)> = (0..n).flat_map(|i| (0..n).map(move |j| (i, j))).map(|(i, j)| (at(i, j, n), i, j)).collect();
        pts.sort();
        for w in pts.windows(2) {
            assert_eq!((w[0].1 - w[1].1).abs() + (w[0].2 - w[1].2).abs(), 1, "{:?}", w);
        }
        for (d, i, j) in &pts {
            let (ci, cj) = (i / 8, j / 8); // (cells of 3 bits a side: 6 bits of 32)
            for (e, k, l) in &pts {
                if (k / 8, l / 8) == (ci, cj) {
                    assert_eq!(d >> (32 - 6), e >> (32 - 6));
                }
            }
        }
    }
}

/// codec.js boxOf: a shape's box on the codec's grid, if it has points.
/// The most a record's pois' size_m2 (js/sql/reader.js sizeOf) can be, as the reader has it
/// or once it has read its shape (#856): a little over, for the reader's shapes are its
/// cells' and its sums are its own. Its area, an area's ("@size", else its shape's); else
/// the most of what the reader may take for it: its lake's area code's, its box's, its
/// shapes' boxes' (a relation the reader makes of its members: in its box).
fn most_size(r: &Rec) -> f64 {
    use crate::geometry::geometry_area;
    let area = |g: &Geom| matches!(g, Geom::Polygon(_) | Geom::MultiPolygon(_)).then(|| geometry_area(g));
    let exact = r.tags.iter().find(|(k, _)| k == "@size").and_then(|(_, v)| v.parse::<f64>().ok()).or_else(|| r.g.as_ref().or(r.o.as_ref()).and_then(area));
    let most = exact.unwrap_or_else(|| {
        let box_area = |b: [f64; 4]| geometry_area(&Geom::Polygon(vec![vec![[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]]));
        let boxes = r.b.into_iter().chain(r.g.as_ref().and_then(codec_box)).chain(r.o.as_ref().and_then(codec_box));
        boxes.map(box_area).chain(r.ca.map(|k| jsmath::round(crate::codec::sixteenth(k)))).fold(0.0, f64::max)
    });
    most * 1.001 + 1.0
}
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

fn read_u32(r: &mut impl Read) -> Option<u32> {
    let mut b = [0u8; 4];
    match r.read_exact(&mut b) {
        Ok(()) => Some(u32::from_le_bytes(b)),
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => None,
        Err(e) => panic!("kinds: {e}"),
    }
}

/// A record as pass 1 leaves it: its kind, where it is, where it was, and the record
/// (recbin.rs, not JSON: parsing it back was a sixth of the planet's kinds).
struct Line {
    kind: String,
    m: u64,
    tile: u32,
    n: u32,
    bx: [f64; 4],
    big: Vec<Value>,
    /// rec's length: what a block's records are weighed by.
    weight: u32,
    /// The most its pois' size_m2 can be (most_size).
    most: f64,
    /// Its popularity: its "@pop" (qrank.rs, #869), 0 none.
    pop: f64,
    rec: Vec<u8>,
}
impl Line {
    fn write(&self, out: &mut Vec<u8>) {
        let mut big = String::new();
        if !self.big.is_empty() {
            js_json(&mut big, &Value::Array(self.big.clone()));
        }
        for s in [self.kind.as_bytes(), big.as_bytes(), &self.rec] {
            out.extend_from_slice(&(s.len() as u32).to_le_bytes());
        }
        out.extend_from_slice(&self.m.to_le_bytes());
        out.extend_from_slice(&self.tile.to_le_bytes());
        out.extend_from_slice(&self.n.to_le_bytes());
        out.extend_from_slice(&self.weight.to_le_bytes());
        for v in self.bx.iter().chain([&self.most, &self.pop]) {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for s in [self.kind.as_bytes(), big.as_bytes(), &self.rec] {
            out.extend_from_slice(s);
        }
    }
    fn read(r: &mut impl Read) -> Option<(Line, usize)> {
        let k = read_u32(r)? as usize;
        let mut head = [0u8; 8 + 8 + 4 + 4 + 4 + 32 + 8 + 8];
        r.read_exact(&mut head).unwrap();
        let u32_at = |i: usize| u32::from_le_bytes(head[i..i + 4].try_into().unwrap());
        let (g, j) = (u32_at(0) as usize, u32_at(4) as usize);
        let f64_at = |i: usize| f64::from_le_bytes(head[i..i + 8].try_into().unwrap());
        let mut text = vec![0u8; k + g + j];
        r.read_exact(&mut text).unwrap();
        let rec = text.split_off(k + g);
        let big = if g > 0 { serde_json::from_slice::<Value>(&text[k..]).unwrap().as_array().unwrap().clone() } else { Vec::new() };
        text.truncate(k);
        Some((
            Line {
                kind: String::from_utf8(text).unwrap(),
                m: u64::from_le_bytes(head[8..16].try_into().unwrap()),
                tile: u32_at(16),
                n: u32_at(20),
                weight: u32_at(24),
                bx: [f64_at(28), f64_at(36), f64_at(44), f64_at(52)],
                most: f64_at(60),
                pop: f64_at(68),
                big,
                rec,
            },
            4 + head.len() + k + g + j,
        ))
    }
}

/// A cell's records by kind (in JS's string order), then where, then the tiles' order:
/// the same copy each time. (The kinds ranked once, not compared each time.)
fn sort_lines(recs: &mut [Line]) {
    let mut kinds: Vec<&str> = recs.iter().map(|l| l.kind.as_str()).collect::<HashSet<_>>().into_iter().collect();
    kinds.sort_by(|a, b| js_cmp(a, b));
    let rank: FxHashMap<String, u32> = kinds.iter().enumerate().map(|(i, k)| (k.to_string(), i as u32)).collect();
    let mut keyed: Vec<((u32, u64, u32, u32), usize)> = recs.iter().enumerate().map(|(i, l)| ((rank[&l.kind], l.m, l.tile, l.n), i)).collect();
    keyed.sort_unstable_by_key(|x| x.0);
    // (In place, by the order found: each record moved once.)
    let mut to: Vec<usize> = vec![0; recs.len()];
    for (j, (_, i)) in keyed.iter().enumerate() {
        to[*i] = j;
    }
    for i in 0..recs.len() {
        while to[i] != i {
            let j = to[i];
            recs.swap(i, j);
            to.swap(i, j);
        }
    }
}

struct Ctx {
    src: String,
    /// The copies made, each by whether it's the named areas' (COPY): their buckets apiece.
    copies: Vec<bool>,
    split_bits: u32,
    tips: Vec<String>,
    tiles: Vec<Value>,
    /// (Opened for each read: the planet's pack has thousands, past the open files allowed.)
    parts: crate::packparts::PackParts,
}

/// Pass 1: a tile's records, by cell.
/// out and sizes: a copy's each, as Ctx::copies; outside: the by-kind copy's.
fn split(c: &Ctx, ext: &str, k: usize, out: &mut [HashMap<u64, Vec<u8>>], sizes: &mut [HashMap<u64, usize>], outside: &mut FxHashMap<String, u64>) {
    let all = tile_records(&c.src, ext, &c.tips[k]);
    let t = &c.tiles[k];
    let num = |v: &Value| v.as_f64().unwrap_or(0.0) as u64;
    let offset = num(&t["offset"]);
    let head_len = num(&t["head"]) as usize;
    // (A read may span parts: a tile too big for one is cut across several, #534.)
    let buf = c.parts.read(offset, head_len as u64);
    let head = crate::themed::read_head(&buf);
    let end = offset + head_len as u64 + num(&t["wayNames"]) + t["chunks"].as_array().unwrap().iter().map(num).sum::<u64>();
    let mut bigs: FxHashMap<String, Vec<Vec<Value>>> = FxHashMap::default();
    for b in head["big"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let b = b.as_array().unwrap();
        let mut key = String::new();
        js_json(&mut key, &b[0]);
        js_json(&mut key, &b[1]);
        bigs.entry(key).or_default().push(vec![b[0].clone(), b[1].clone(), b[2].clone(), if b[2].as_str() == Some("c") { b[3].clone() } else { Value::from(crate::themed::big_start(offset, end, &b[3])) }, b[4].clone()]);
    }
    for (n, r0) in all.into_iter().enumerate() {
        let key = format!("\"{}\"{}", ["n", "w", "r"][r0.t as usize], r0.id);
        // (Whether each copy keeps it, by its tags and its shapes as they came: before it's
        // changed; each its own, if both do.)
        let kept: Vec<bool> = c.copies.iter().map(|&areas| if areas { named_area(&r0, bigs.contains_key(&key)) } else { in_kinds(&r0) }).collect();
        let last = kept.iter().rposition(|&k| k);
        let mut r0 = Some(r0);
        for (ci, &areas) in c.copies.iter().enumerate() {
            if !kept[ci] {
                // (Its keys' records it doesn't hold, #789: tags.bin's, so has_tag() of a key
                // with any, anywhere, isn't answered by it alone. A record in two tiles counted
                // twice: a count, not 0, all the same.)
                if !areas {
                    let r = r0.as_ref().unwrap();
                    for (k, _) in &r.tags {
                        match outside.get_mut(k.as_str()) {
                            Some(n) => *n += 1,
                            None => {
                                outside.insert(k.clone(), 1);
                            }
                        }
                    }
                }
                continue;
            }
            let mut r = if Some(ci) == last { r0.take().unwrap() } else { r0.as_ref().unwrap().clone() };
            // (Before its huge shapes are taken off: what they say of it.)
            let most = most_size(&r);
            // (Its huge shapes taken off, kept for the areas' outline. Its area first, as the
            // packs' records have it (themed.rs size_tag): the reader reads the shape apart.)
            if r.g.as_ref().is_some_and(is_big) || r.o.as_ref().is_some_and(is_big) {
                size_tag(&mut r.tags, r.g.as_ref().or(r.o.as_ref()));
            }
            // (Its popularity, as the packs' records have it: themed.rs, #869.)
            if let Some(q) = crate::qrank::table() {
                crate::qrank::pop_tag(&mut r.tags, q);
            }
            let pop = r.tags.iter().find(|(k, _)| k == "@pop").and_then(|(_, v)| v.parse::<f64>().ok()).unwrap_or(0.0);
            let big_g = if r.g.as_ref().is_some_and(is_big) {
                r.sq = None;
                r.g.take()
            } else {
                None
            };
            let big_o = if r.o.as_ref().is_some_and(is_big) { r.o.take() } else { None };
            let mut huge: Option<Vec<Vec<Value>>> = bigs.get(&key).cloned();
            if areas && r.o.is_none() {
                if let Some(h) = &huge {
                    let has = |k: &str| h.iter().any(|b| b[2].as_str() == Some(k));
                    let g0 = big_g.as_ref().or(r.g.as_ref());
                    let full = if has("o") { big_o.as_ref() } else if matches!(g0, Some(Geom::Polygon(_) | Geom::MultiPolygon(_))) && has("g") { g0 } else { None };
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
            let m = curve((bx[0] + bx[2]) / 2.0, (bx[1] + bx[3]) / 2.0);
            let cell = m / 4u64.pow(16 - c.split_bits);
            let mut rec = Vec::new();
            crate::recbin::write(&mut rec, &r);
            let weight = rec.len() as u32;
            let big: Vec<Value> = huge.map_or(Vec::new(), |h| fold_coarse(h).into_iter().map(Value::Array).collect());
            // (Filed under each of its kinds, #442.)
            for kind in if areas { vec![size_class(&bx)] } else { filed_kinds(&r) } {
                let line = Line { kind, m, tile: k as u32, n: n as u32, bx, big: big.clone(), weight, most, pop, rec: rec.clone() };
                let o = out[ci].entry(cell).or_default();
                let before = o.len();
                line.write(o);
                *sizes[ci].entry(cell).or_default() += o.len() - before;
            }
        }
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
/// compact's: [types, themes, own, [[keys, entries]](, rest)].
fn compact_json(out: &mut String, s: &Summary, rest: bool) {
    // (rest: the kinds' keys it has none of, written so.)
    let mut with;
    let s = if rest {
        with = s.clone();
        for k in COPY_KEYS {
            if !s.2.iter().any(|(x, _)| x == k) {
                with.2.push((k.to_string(), vec![E(V::N, [s.0, s.1, s.0, s.1])]));
            }
        }
        &with
    } else {
        s
    };
    // (rest: the keys of no value but "some value", not written: their bits, after.)
    // (But the kinds' keys, COPY_KEYS: a ref without one is passed over.)
    let unlisted = |k: &str, es: &[E]| rest && !COPY_KEYS.contains(&k) && es.iter().all(|e| !matches!(e.0, V::S(_)));
    let mut some = [0i64; 4];
    let mut any = false;
    let mut same: Vec<(String, Vec<&str>)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut js: Vec<Option<String>> = Vec::new();
    for (k, es) in &s.2 {
        if unlisted(k, es) {
            any = true;
            for E(v, a) in es {
                if *v == V::T {
                    for i in 0..4 {
                        some[i] |= a[i];
                    }
                }
            }
            js.push(None);
            continue;
        }
        let mut j = String::new();
        entries_json(&mut j, es);
        match at.get(&j) {
            Some(&i) => same[i].1.push(k),
            None => {
                at.insert(j.clone(), same.len());
                same.push((j.clone(), vec![k]));
            }
        }
        js.push(Some(j));
    }
    out.push_str(&format!("[{},{},{{", s.0, s.1));
    let mut first = true;
    for ((k, _), j) in s.2.iter().zip(&js) {
        let Some(j) = j else { continue };
        if same[at[j]].1.len() == 1 {
            if !first {
                out.push(',');
            }
            first = false;
            json::string(out, k);
            out.push(':');
            out.push_str(j);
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
    out.push(']');
    if any {
        let mut es = Vec::new();
        if some[0] != 0 {
            es.push(E(V::T, some));
        }
        es.push(E(V::N, [s.0, s.1, s.0, s.1]));
        out.push(',');
        entries_json(out, &es);
    }
    out.push(']');
}

/// summaryOf(headOf(records).probes).
fn summary_of(head: &Value) -> Summary {
    let (mut types, mut themes) = (0i64, 0i64);
    for p in head["probes"].as_array().unwrap() {
        types |= p[2].as_i64().unwrap();
        themes |= p[3].as_i64().unwrap();
    }
    let cols = crate::columns::columns_of(head, None)
        .into_iter()
        .map(|(k, j, _)| {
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

/// A record's huge shapes' entries, each coarse outline's ("c") folded into the entry of the
/// shape it's listed right after, as its 7th field (its 6th, tol, null if it has none): a
/// by-kind directory lists thousands of them, ~33 bytes of JSON each on their own (#916). And
/// its 8th where it is, in the outlines' files (#989); in a block's list, from the end of the
/// outline before (outline_steps): 0, mostly.
fn fold_coarse(h: Vec<Vec<Value>>) -> Vec<Vec<Value>> {
    let mut out: Vec<Vec<Value>> = Vec::with_capacity(h.len());
    for e in h {
        if e[2].as_str() == Some("c") {
            let p = out.last_mut().expect("an outline after its shape");
            if p.len() == 5 {
                p.push(Value::Null);
            }
            p.extend([e[4].clone(), e[3].clone()]);
        } else {
            out.push(e);
        }
    }
    out
}
/// A block's list, its outlines' places each from the end of the one before (the first's from 0).
fn outline_steps(list: &mut [Value]) {
    let mut end = 0i64;
    for e in list {
        if let Some(at) = e.get(7).and_then(Value::as_i64) {
            e[7] = (at - end).into();
            end = at + e[6].as_i64().unwrap();
        }
    }
}

/// A ref: [bbox, at, length, summary, level, big(, base, dirBase(, names))].
#[derive(Clone)]
struct Ref {
    bx: [f64; 4],
    at: u64,
    len: u64,
    sum: Summary,
    level: u32,
    big: Vec<Value>,
    base: Option<(u64, u64)>,
    /// (kinds.json's tree, version 3: its kinds, [first, last].)
    names: Option<(u32, u32)>,
    /// The most its pois' size_m2 can be (#856): codec.rs area_code's, written at [9].
    most: u32,
    /// The most its pois' popularity is (#869), written at [10] with QRANK: its "@pop"s'.
    pop: u32,
}
fn ref_json(out: &mut String, r: &Ref, written: bool, rest: bool) {
    out.push_str("[[");
    for (i, v) in r.bx.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        json::num(out, *v);
    }
    out.push_str(&format!("],{},{},", r.at, r.len));
    if written {
        compact_json(out, &r.sum, rest);
    } else {
        summary_json(out, &r.sum);
    }
    out.push_str(&format!(",{},", r.level));
    js_json(out, &Value::Array(r.big.clone()));
    // (Each in its place: as many nulls as it takes. Not in the build's own (unwritten) refs.)
    match r.base {
        Some((a, b)) => out.push_str(&format!(",{a},{b}")),
        None if written => out.push_str(",null,null"),
        None => {}
    }
    match r.names {
        Some((a, b)) => out.push_str(&format!(",[{a},{b}]")),
        None if written => out.push_str(",null"),
        None => {}
    }
    if written {
        out.push_str(&format!(",{}", r.most));
        if crate::qrank::table().is_some() || CUT_POP.load(Ordering::Relaxed) {
            out.push_str(&format!(",{}", r.pop));
        }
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
/// A directory piece, as made (Piece::of), before it is written: its bytes, and its ref but
/// for where it is (at).
struct Piece {
    bytes: Vec<u8>,
    r: Ref,
}
impl Piece {
    /// A piece of these refs: what it is doesn't hang on where it goes, so a tree's lowest
    /// pieces are made on every core (tree_of), then written in order.
    fn of(list: &[Ref], o: &Opts) -> Piece {
        let mut s = String::from("[");
        for (i, r) in list.iter().enumerate() {
            if i > 0 {
                s.push(',');
            }
            ref_json(&mut s, r, true, false);
        }
        s.push(']');
        let bytes = pack(s.as_bytes());
        let level = 1 + list.iter().map(|r| r.level).max().unwrap();
        let sum = merged(&list.iter().map(|r| &r.sum).collect::<Vec<_>>(), o.cap);
        // (A piece of refs with names: its own, from 0, and theirs, first to last.)
        let (base, names) = match (list[0].names, list.last().unwrap().names) {
            (Some((a, _)), Some((_, b))) => (Some((0, 0)), Some((a, b))),
            _ => (None, None),
        };
        let len = bytes.len() as u64;
        let most = list.iter().map(|r| r.most).max().unwrap();
        let pop = list.iter().map(|r| r.pop).max().unwrap();
        Piece { bytes, r: Ref { bx: box_of(list.iter().map(|r| &r.bx)), at: 0, len, sum, level, big: Vec::new(), base, names, most, pop } }
    }
}
impl<W: FnMut(&[u8]) -> u64> Tree<'_, W> {
    fn piece(&mut self, n: usize, list: Vec<Ref>, stats: &mut Stats) {
        let p = Piece::of(&list, self.o);
        self.place(n, p, stats);
    }
    /// A level-n piece written, and its ref pushed on the level above.
    fn place(&mut self, n: usize, p: Piece, stats: &mut Stats) {
        stats.dir_bytes += p.bytes.len() as u64;
        let at = (self.write)(&p.bytes);
        self.push(n + 1, Ref { at, ..p.r }, stats);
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
        ref_json(&mut s, &r, false, false);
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
/// A tree over refs: Tree's, its lowest pieces (most of its work: a big kind's, the areas
/// copy's z14, one core's for minutes on the planet) made on every core. They're cut where
/// Tree::push and finish would cut them, then written in order and pushed on the level
/// above as Tree would have, so the same bytes at the same places.
fn tree_of<W: FnMut(&[u8]) -> u64>(refs: Vec<Ref>, o: &Opts, root: usize, write: W, stats: &mut Stats) -> Vec<Ref> {
    let mut t = Tree { levels: Vec::new(), root, o, write };
    if refs.is_empty() {
        return Vec::new();
    }
    let sizes: Vec<usize> = refs
        .par_iter()
        .map(|r| {
            let mut s = String::new();
            ref_json(&mut s, r, false, false);
            utf16_len(&s)
        })
        .collect();
    // (Level 0's pieces, as push and finish cut them: Tree::full's, over what's pending.)
    let full = |from: usize, to: usize| -> usize {
        let mut size = 0.0;
        for (i, &n) in sizes[from..to].iter().enumerate() {
            size += n as f64;
            if size >= o.dir && i >= 1 {
                return i + 1;
            }
        }
        0
    };
    let (mut cuts, mut from, mut grouped) = (Vec::new(), 0usize, false);
    for to in 1..=refs.len() {
        if to - from > root {
            grouped = true;
        }
        while grouped {
            let k = full(from, to);
            if k == 0 {
                break;
            }
            cuts.push(from..from + k);
            from += k;
        }
    }
    if !grouped {
        return refs;
    }
    while from < refs.len() {
        let k = match full(from, refs.len()) {
            0 => refs.len() - from,
            k => k,
        };
        cuts.push(from..from + k);
        from += k;
    }
    let pieces: Vec<Piece> = cuts.into_par_iter().map(|c| Piece::of(&refs[c], o)).collect();
    drop(refs);
    t.levels.push(Level { refs: Vec::new(), sizes: Vec::new(), grouped: true });
    for p in pieces {
        t.place(0, p, stats);
    }
    t.finish(stats)
}

// ---------- pass 2 ----------

/// A kind's blocks as they're made: the records of the one being filled.
struct Kind {
    /// Its blocks: (box, big), in order (done: where each is in blocks.tmp, and its summary).
    blocks: Vec<([f64; 4], Vec<Value>)>,
}
/// (Its summary, capped as its ref has it, in sums.tmp: every block's, held till the end,
/// was most of the planet's 15 GB. enc_summary.)
struct Done {
    at: u64,
    len: u64,
    most: u32,
    pop: u32,
    sum_at: u64,
    sum_len: u32,
}
/// A summary's bytes in sums.tmp, and back.
fn enc_summary(out: &mut Vec<u8>, s: &Summary) {
    let int = |out: &mut Vec<u8>, x: i64| out.extend_from_slice(&x.to_le_bytes());
    let text = |out: &mut Vec<u8>, t: &str| {
        out.extend_from_slice(&(t.len() as u32).to_le_bytes());
        out.extend_from_slice(t.as_bytes());
    };
    int(out, s.0);
    int(out, s.1);
    out.extend_from_slice(&(s.2.len() as u32).to_le_bytes());
    for (k, es) in &s.2 {
        text(out, k);
        out.extend_from_slice(&(es.len() as u32).to_le_bytes());
        for E(v, a) in es {
            match v {
                V::S(t) => {
                    out.push(0);
                    text(out, t);
                }
                V::T => out.push(1),
                V::N => out.push(2),
            }
            for x in a {
                int(out, *x);
            }
        }
    }
}
fn dec_summary(b: &[u8]) -> Summary {
    let mut at = 0;
    let mut take = |n: usize| {
        at += n;
        &b[at - n..at]
    };
    let int = |t: &[u8]| i64::from_le_bytes(t.try_into().unwrap());
    let len = |t: &[u8]| u32::from_le_bytes(t.try_into().unwrap()) as usize;
    let (types, themes) = (int(take(8)), int(take(8)));
    let n = len(take(4));
    let mut cols = Vec::with_capacity(n);
    for _ in 0..n {
        let kl = len(take(4));
        let k = String::from_utf8(take(kl).to_vec()).unwrap();
        let m = len(take(4));
        let mut es = Vec::with_capacity(m);
        for _ in 0..m {
            let v = match take(1)[0] {
                0 => {
                    let tl = len(take(4));
                    V::S(String::from_utf8(take(tl).to_vec()).unwrap())
                }
                1 => V::T,
                _ => V::N,
            };
            let mut a = [0i64; 4];
            for x in &mut a {
                *x = int(take(8));
            }
            es.push(E(v, a));
        }
        cols.push((k, es));
    }
    Summary(types, themes, cols)
}

/// The pack being written, in parts of at most part_max (split between pieces).
/// The pack, laid out as it's appended to (its parts of at most part_max, split between
/// pieces), then written: each part by a thread of its own (write), the same bytes.
struct Pack {
    dir: String,
    stem: String,
    part_max: u64,
    parts: Vec<(String, u64)>,
    offset: u64,
    /// What goes in, in order: each piece's part, and where its bytes are.
    writes: Vec<(usize, Src)>,
    mem: Vec<Vec<u8>>,
}
/// A piece's bytes: in blocks.tmp (at, len), or held (an index in mem).
enum Src {
    Blocks(u64, u64),
    Mem(usize),
}
impl Pack {
    fn new(dir: &str, stem: &str, part_max: u64) -> Pack {
        Pack { dir: dir.into(), stem: stem.into(), part_max, parts: vec![(format!("{stem}.0.pack"), 0)], offset: 0, writes: Vec::new(), mem: Vec::new() }
    }
    fn place(&mut self, len: u64, src: Src) -> u64 {
        let last = self.parts.last().unwrap().1;
        if self.offset > last && self.offset + len - last > self.part_max {
            self.parts.push((format!("{}.{}.pack", self.stem, self.parts.len()), self.offset));
        }
        self.writes.push((self.parts.len() - 1, src));
        let at = self.offset;
        self.offset += len;
        at
    }
    fn append(&mut self, bytes: Vec<u8>) -> u64 {
        self.mem.push(bytes);
        let n = self.mem.len() - 1;
        self.place(self.mem[n].len() as u64, Src::Mem(n))
    }
    fn append_block(&mut self, at: u64, len: u64) -> u64 {
        self.place(len, Src::Blocks(at, len))
    }
    /// Its parts, from blocks.tmp and what's held. blocks.tmp is in the cells' order, the pack
    /// in the kinds': read where the pack has them, its small blocks are reads all over a file
    /// bigger than memory (the planet's, all threads waiting on the disk). So it's read through
    /// once, in order, each block to the bucket (BUCKET, 512 MB, of parts, in order) its part is in,
    /// and what's read is let go (the disk's space too); then a bucket at a time, held, its
    /// parts written on all cores.
    fn write(self, blocks: &File, tmp: &str) -> Vec<(String, u64)> {
        let bucket_max = BUCKET;
        let mut part_bucket = vec![0usize; self.parts.len()];
        let (mut b, mut start) = (0, 0u64);
        for (p, (_, at)) in self.parts.iter().enumerate() {
            if *at - start >= bucket_max {
                b += 1;
                start = *at;
            }
            part_bucket[p] = b;
        }
        let nb = b + 1;
        let mut moves: Vec<(u64, u64, usize, usize)> = self
            .writes
            .iter()
            .enumerate()
            .filter_map(|(i, (p, src))| match src {
                Src::Blocks(at, len) => Some((*at, *len, part_bucket[*p], i)),
                Src::Mem(_) => None,
            })
            .collect();
        moves.sort_unstable_by_key(|m| m.0);
        let mut outs: Vec<BufWriter<File>> = (0..nb).map(|b| BufWriter::with_capacity(1 << 20, File::create(format!("{tmp}/bucket.{b}")).unwrap())).collect();
        let mut filled = vec![0u64; nb];
        let mut in_bucket = vec![0u64; self.writes.len()];
        let mut r = std::io::BufReader::with_capacity(8 << 20, blocks);
        let (mut pos, mut freed) = (0u64, 0u64);
        let mut buf = Vec::new();
        for (at, len, b, i) in moves {
            assert!(at >= pos, "kinds: a block twice in blocks.tmp's pieces");
            std::io::copy(&mut (&mut r).take(at - pos), &mut std::io::sink()).unwrap();
            buf.resize(len as usize, 0);
            r.read_exact(&mut buf).unwrap();
            outs[b].write_all(&buf).unwrap();
            in_bucket[i] = filled[b];
            filled[b] += len;
            pos = at + len;
            if pos - freed >= 1 << 30 {
                punch(blocks, freed, pos - freed);
                freed = pos;
            }
        }
        for o in outs {
            o.into_inner().unwrap().sync_data().ok();
        }
        let mut by_part: Vec<Vec<usize>> = (0..self.parts.len()).map(|_| Vec::new()).collect();
        for (i, (p, _)) in self.writes.iter().enumerate() {
            by_part[*p].push(i);
        }
        for b in 0..nb {
            let path = format!("{tmp}/bucket.{b}");
            let data = std::fs::read(&path).unwrap();
            std::fs::remove_file(&path).unwrap();
            let ps: Vec<usize> = (0..self.parts.len()).filter(|&p| part_bucket[p] == b).collect();
            ps.par_iter().for_each(|&p| {
                let mut fh = BufWriter::new(File::create(format!("{}/{}", self.dir, self.parts[p].0)).unwrap());
                for &i in &by_part[p] {
                    match &self.writes[i].1 {
                        Src::Blocks(_, len) => fh.write_all(&data[in_bucket[i] as usize..(in_bucket[i] + len) as usize]).unwrap(),
                        Src::Mem(m) => fh.write_all(&self.mem[*m]).unwrap(),
                    }
                }
                fh.flush().unwrap();
            });
        }
        self.parts
    }
}
/// The disk's space under a file's bytes given back (they read as zeros after), if it can.
/// (Linux's alone: elsewhere, a macOS build for region cuts, kept.)
#[cfg(not(target_os = "linux"))]
fn punch(_f: &File, _at: u64, _len: u64) {}
#[cfg(target_os = "linux")]
fn punch(f: &File, at: u64, len: u64) {
    extern "C" {
        fn fallocate(fd: i32, mode: i32, offset: i64, len: i64) -> i32;
    }
    use std::os::fd::AsRawFd;
    // (FALLOC_FL_KEEP_SIZE | FALLOC_FL_PUNCH_HOLE)
    unsafe { fallocate(f.as_raw_fd(), 0x01 | 0x02, at as i64, len as i64) };
}

/// A block made: its kind, box and huge shapes, its records encoded, its summary (enc_summary).
struct Made {
    kind: String,
    bx: [f64; 4],
    big: Vec<Value>,
    bytes: Vec<u8>,
    sum: Vec<u8>,
    /// The most its pois' size_m2 can be, as an area code.
    most: u32,
    /// The most its pois' popularity is ("@pop", #869).
    pop: u32,
    /// Its records' tags, (key, value, records), of those whose first kind is its own (the
    /// tag index's, #730: tagindex.rs); none for the named areas'.
    tags: Vec<(String, u32, u32)>,
}
/// One unit's records (pass 2), in order, into each kind's blocks, encoded as they're made.
struct Blocker<'a> {
    o: &'a Opts,
    keys: Option<&'a HashSet<String>>,
    tags: bool,
    cur: FxHashMap<String, (Vec<Line>, f64)>,
    lists: Vec<Vec<Line>>,
    /// Each kind's records so far in its cell (CELL_BITS), by type and ID: a record in
    /// several tiles comes from each (its copies whole, the same box: the same cell), and is
    /// kept once. (Before: 1.2% of Ontario's records twice or more, 3.4% of their bytes,
    /// each counted again by the tag index.)
    seen: FxHashMap<String, (u64, FxHashSet<(u8, u64)>)>,
}
impl Blocker<'_> {
    fn add(&mut self, x: Line) {
        let (block, bits) = (self.o.block, self.o.cell_bits);
        let cell_of = |m: u64| m / 4u64.pow(16 - bits);
        let c = cell_of(x.m);
        let seen = match self.seen.get_mut(&x.kind) {
            Some(s) => s,
            None => self.seen.entry(x.kind.clone()).or_default(),
        };
        if seen.0 != c {
            *seen = (c, FxHashSet::default());
        }
        if !seen.1.insert(crate::recbin::type_and_id(&x.rec)) {
            return;
        }
        let k = match self.cur.get_mut(&x.kind) {
            Some(k) => k,
            None => self.cur.entry(x.kind.clone()).or_default(),
        };
        if !k.0.is_empty() && cell_of(x.m) != cell_of(k.0[0].m) {
            let list = std::mem::take(&mut k.0);
            k.1 = 0.0;
            self.lists.push(list);
        }
        k.1 += x.weight as f64;
        // (Where the records say, past 3/4 of a block, at 2 at most: a record added
        // changes its block and the next, not every one after it in the cell, #432.)
        let ends = k.1 >= 0.75 * block && (xxhash_rust::xxh32::xxh32(&x.rec, 0) as u64) * ((block / 4.0) as u64) < (x.rec.len() as u64) << 32;
        k.0.push(x);
        if k.1 >= 2.0 * block || ends {
            let list = std::mem::take(&mut k.0);
            k.1 = 0.0;
            self.lists.push(list);
        }
    }
    /// Its blocks, encoded on all cores (a big cell's too).
    fn finish(mut self) -> Vec<Made> {
        self.lists.extend(self.cur.drain().map(|(_, (list, _))| list).filter(|l| !l.is_empty()));
        let (keys, cap, tags) = (self.keys, self.o.cap_block, self.tags);
        self.lists.into_par_iter().map(|list| made(list, keys, cap, tags)).collect()
    }
}
/// A block's records, encoded (whole tag sets) and gzipped, and its summary.
fn made(list: Vec<Line>, keys: Option<&HashSet<String>>, cap_block: usize, tags: bool) -> Made {
    let bx = box_of(list.iter().map(|x| &x.bx));
    let mut big: Vec<Value> = list.iter().flat_map(|x| x.big.iter().cloned()).collect();
    outline_steps(&mut big);
    let kind = list[0].kind.clone();
    let most = crate::codec::area_code(list.iter().map(|x| x.most).fold(0.0, f64::max));
    let pop = list.iter().map(|x| x.pop).fold(0.0, f64::max) as u32;
    let mut bin = crate::recbin::MAGIC.to_vec();
    crate::recbin::uv(&mut bin, list.len() as u64);
    for x in &list {
        bin.extend_from_slice(&x.rec);
    }
    drop(list);
    let recs = crate::recbin::decode(&bin);
    let refs: Vec<&Rec> = recs.iter().collect();
    // (Each record's tags in one block of its: a kind's key's tag, leisure=park, in its own
    // kind's, so a tag's blocks are of its kind, in a run in the pack, #758; any other in
    // its first kind's, filed_kinds's in the pack's order.)
    // (A value as its hash, tagindex.rs's: values with one are one there.)
    let mut counted: FxHashMap<(&str, u32), u32> = FxHashMap::default();
    if tags {
        let mut own = String::new();
        for r in &recs {
            let filed = filed_kinds(r);
            let first = filed.iter().min_by(|a, b| js_cmp(a, b)) == Some(&kind);
            for (k, v) in &r.tags {
                // (Not the build's own, "@route", "@size": not in pois' tags, so not has_tag()'s.)
                if k.starts_with('@') {
                    continue;
                }
                let here = if COPY_KEYS.contains(&k.as_str()) && {
                    own.clear();
                    own.push_str(k);
                    own.push('=');
                    own.push_str(v);
                    filed.contains(&own)
                } {
                    own == kind
                } else {
                    first
                };
                if here {
                    *counted.entry((k.as_str(), crate::tagindex::murmur3(v.as_bytes(), 0))).or_default() += 1;
                    // (A list key's each part too, under its "key~" (#874): has_tag(tags,
                    // 'vending~cheese') reads the blocks of vending=cheese and of milk;cheese.)
                    if let Some(&(_, parts_key)) = crate::tagindex::LIST_KEYS.iter().find(|(lk, _)| lk == k) {
                        for part in crate::tagindex::parts(v) {
                            *counted.entry((parts_key, crate::tagindex::murmur3(part.as_bytes(), 0))).or_default() += 1;
                        }
                    }
                }
            }
        }
    }
    let tags = counted.into_iter().map(|((k, h), n)| (k.to_string(), h, n)).collect();
    // (Whole tag sets, #738: key sets were smaller for a quarter of the blocks, by little.)
    let bytes = crate::gzip::pack_with(&encode(&refs), crate::dicts::of("kinds"));
    let mut head = head_of(&recs, keys, None);
    head.push('}');
    let mut sum = Vec::new();
    enc_summary(&mut sum, &merged(&[&summary_of(&serde_json::from_str(&head).unwrap())], cap_block));
    Made { kind, bx, big, bytes, sum, most, pop, tags }
}

/// A file's records, as pass 1 wrote them.
fn lines_of(f: &str, mut each: impl FnMut(Line, usize)) {
    let mut r = BufReader::new(zstd::Decoder::new(File::open(f).unwrap()).unwrap());
    while let Some((l, n)) = Line::read(&mut r) {
        each(l, n);
    }
}
/// A cell's records (its files'), sorted: or past cell_max, its quarters', in the curve's
/// order, each split again as it needs (their files named from `q`).
fn cell(list: Vec<String>, size: usize, bits: u32, cell_max: usize, q: &str, subs: &AtomicUsize, each: &mut dyn FnMut(Line)) {
    if bits < 16 && size > cell_max {
        let mut quarters: Vec<(String, zstd::Encoder<'static, BufWriter<File>>, usize)> = (0..4)
            .map(|i| {
                let f = format!("{q}.{i}");
                subs.fetch_add(1, Ordering::Relaxed);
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
                let sub = f.clone();
                cell(vec![f], n, bits + 1, cell_max, &sub, subs, each);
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
    sort_lines(&mut recs);
    for r in recs {
        each(r);
    }
}

/// The tag index's tags, as blocks are made (#730): each key's name once, and for each
/// block, (key, value's hash, records, unit, its block there) for each of its tags, onto
/// disk as they come, in BUCKETS files by key (a key's all in one): the planet's are
/// hundreds of millions, more than memory holds (out of memory at 16 GB, before). Each
/// bucket's held till BUCKET_BYTES, then appended as a zstd frame, its file open only
/// then (the planet's few files open at once: the "same" check's ulimit -n 25).
struct Tags {
    dir: String,
    key_ids: FxHashMap<String, u32>,
    key_names: Vec<String>,
    held: Vec<Vec<u8>>,
}
// (Each the build's measured choice: France's by-kind copy, peak 3.9 GB in 212 s at AHEAD,
// 2.2 GB but 236 s at 512 MB; a bucket of parts; the rare keys' share of a theme, #752.)
const AHEAD: usize = 1536 << 20;
const BUCKET: u64 = 512 << 20;
const COVER_MAX: f64 = 0.02;
const BUCKETS: u32 = 64;
const BUCKET_BYTES: usize = 4 << 20;
/// The tag index's buckets read at once (their files, zstd; each row read is 36 bytes held).
const SECTIONS_BYTES: u64 = 128 << 20;
impl Tags {
    fn new(dir: String) -> Tags {
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Tags { dir, key_ids: FxHashMap::default(), key_names: Vec::new(), held: vec![Vec::new(); BUCKETS as usize] }
    }
    fn flush(&mut self, b: usize) {
        if self.held[b].is_empty() {
            return;
        }
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(format!("{}/{b}", self.dir)).unwrap();
        f.write_all(&zstd::encode_all(&self.held[b][..], 1).unwrap()).unwrap();
        self.held[b].clear();
    }
    fn add(&mut self, u: u32, j: u32, tags: Vec<(String, u32, u32)>) {
        for (k, h, n) in tags {
            let key = match self.key_ids.get(&k) {
                Some(&id) => id,
                None => {
                    let id = self.key_names.len() as u32;
                    self.key_names.push(k.clone());
                    self.key_ids.insert(k, id);
                    id
                }
            };
            let mut b = [0u8; 20];
            for (i, x) in [key, h, n, u, j].iter().enumerate() {
                b[4 * i..4 * i + 4].copy_from_slice(&x.to_le_bytes());
            }
            let at = (key % BUCKETS) as usize;
            self.held[at].extend_from_slice(&b);
            if self.held[at].len() >= BUCKET_BYTES {
                self.flush(at);
            }
        }
    }
    /// Its keys' sections, their blocks numbered: place[unit][its block] says the kind and
    /// its block there, numbers[kind][its block] the number. Buckets a few at a time, up to
    /// SECTIONS_BYTES of their files, all their keys' sections at once, the biggest first:
    /// one at a time, a bucket waited on its biggest key (the planet's name), on one core.
    fn sections(mut self, place: &[Vec<(u32, u32)>], numbers: &[Vec<u32>], outside: &FxHashMap<String, u64>) -> Vec<crate::tagindex::Section> {
        for b in 0..BUCKETS as usize {
            self.flush(b);
        }
        // (None: no key of the bucket's.)
        let files: Vec<(String, u64)> = (0..BUCKETS).filter_map(|b| {
            let f = format!("{}/{b}", self.dir);
            std::fs::metadata(&f).ok().map(|m| (f, m.len()))
        }).collect();
        let mut groups: Vec<Vec<&(String, u64)>> = vec![Vec::new()];
        let mut held = 0u64;
        for f in &files {
            if held + f.1 > SECTIONS_BYTES && !groups.last().unwrap().is_empty() {
                groups.push(Vec::new());
                held = 0;
            }
            held += f.1;
            groups.last_mut().unwrap().push(f);
        }
        let key_names = &self.key_names;
        let keys_of = |f: &str| -> Vec<crate::tagindex::Key> {
            let raw = zstd::decode_all(File::open(f).unwrap()).unwrap();
            std::fs::remove_file(f).unwrap();
            let num = |r: &[u8], i: usize| u32::from_le_bytes(r[4 * i..4 * i + 4].try_into().unwrap());
            // (key, hash, block, records)
            let mut rows: Vec<(u32, u32, u32, u32)> = raw
                .chunks_exact(20)
                .map(|r| {
                    let (k, seq) = place[num(r, 3) as usize][num(r, 4) as usize];
                    (num(r, 0), num(r, 1), numbers[k as usize][seq as usize], num(r, 2))
                })
                .collect();
            drop(raw);
            rows.par_sort_unstable();
            let mut keys: Vec<crate::tagindex::Key> = Vec::new();
            for g in rows.chunk_by(|a, b| a.0 == b.0) {
                let values = g.chunk_by(|a, b| a.1 == b.1).map(|v| (v[0].1, v.iter().map(|x| (x.2, x.3)).collect())).collect();
                let name = key_names[g[0].0 as usize].clone();
                // (A list key's parts, "key~": its key's records outside, #874.)
                let own = name.strip_suffix('~').unwrap_or(&name);
                keys.push(crate::tagindex::Key { outside: outside.get(own).copied().unwrap_or(0), name, values });
            }
            keys
        };
        println!("tag index: {} buckets, {:.0} MB, read {} at a time at most, in {} groups", files.len(), files.iter().map(|f| f.1).sum::<u64>() as f64 / 1e6, groups.iter().map(|g| g.len()).max().unwrap_or(0), groups.len());
        let mut out = Vec::new();
        for group in groups.iter().filter(|g| !g.is_empty()) {
            let mut keys: Vec<crate::tagindex::Key> = group.par_iter().flat_map_iter(|f| keys_of(&f.0)).collect();
            keys.sort_by_key(|k| std::cmp::Reverse(k.pairs()));
            out.extend(keys.into_par_iter().map(crate::tagindex::section).collect::<Vec<_>>());
        }
        let _ = std::fs::remove_dir_all(&self.dir);
        out
    }
}

pub fn run(src: &str, dir: &str) {
    // (COPY: the by-kind copy (unset), the named areas' (areas), or both from one read of the
    // sidecar (both): the tiles' records read and split once, then each copy made in turn.)
    let copies: Vec<bool> = match std::env::var("COPY").as_deref() {
        Ok("areas") => vec![true],
        Ok("both") => vec![false, true],
        _ => vec![false],
    };
    // (Progress in its log, as the build's: each pass's share done, and the time.)
    let started = std::time::Instant::now();
    let stem_of = |areas: bool| if areas { "areas" } else { "kinds" };
    let tmps: Vec<String> = copies.iter().map(|&areas| std::env::var("TMP_DIR").map(|t| if copies.len() > 1 { format!("{t}-{}", stem_of(areas)) } else { t }).unwrap_or_else(|_| format!("{dir}/{}.tmp", stem_of(areas)))).collect();
    let split_bits = env_num("SPLIT_BITS").map_or(8, |v| v as u32);
    let jobs = (env_or("JOBS", std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64) as usize).max(1);
    let part_max = env_or("PART_MAX", 4e6) as u64;
    let keys = Some(query_keys(&crate::keys::checkout()));
    let cover_max = COVER_MAX;
    let read_index = |d: &str| -> Value { serde_json::from_str(&std::fs::read_to_string(format!("{d}/index.json")).unwrap_or_else(|e| panic!("{d}/index.json: {e}"))).unwrap() };
    let mut index = read_index(dir);
    if index["format"].as_str() != Some("goblin-14") {
        panic!("kinds: {dir}: format {}: goblin-14 only (#785)", index["format"]);
    }
    let Some(tiles) = index["tiles"].as_array().cloned() else { panic!("kinds: {dir}: its tiles in tiles.bin: list them in index.json") };
    // (Which of the roads', buildings' and small points' kinds it holds too, #752.)
    let kinds_too = copies.contains(&false);
    let p = crate::Phase::start("covers and widen");
    let covers = if kinds_too { covers_of(&index, cover_max) } else { Default::default() };
    for th in crate::themed::COVERABLE.into_iter().filter(|_| kinds_too) {
        let t = &index["kindKeys"][crate::themes::THEMES[th]];
        let total = t["total"].as_f64().unwrap_or(0.0);
        let held: f64 = covers[th].iter().map(|k| t["keys"][k.as_str()].as_f64().unwrap_or(0.0)).sum();
        if total > 0.0 {
            eprintln!("covers: {}: {} keys, at most {:.1}% of its weight ({}), {:.1}% in all", crate::themes::THEMES[th], covers[th].len(), 100.0 * cover_max, covers[th].join(" "), 100.0 * held / total);
        }
    }
    let _ = COVERS.set(covers.clone());
    let widen_max = env_num("WIDEN_MAX").filter(|v| !v.is_nan()).unwrap_or(0.05);
    let widen = if !kinds_too || widen_max <= 0.0 { FxHashSet::default() } else { widen_of(dir, widen_max) };
    if kinds_too {
        eprintln!("widen: {} keys, at most {:.0}% of their records outside the whole themes", widen.len(), 100.0 * widen_max);
    }
    let _ = WIDEN.set(widen);
    p.done();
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
    for tmp in &tmps {
        let _ = std::fs::remove_dir_all(tmp);
        std::fs::create_dir_all(tmp).unwrap();
    }
    let ctx = Ctx {
        src: src.into(),
        copies: copies.clone(),
        split_bits,
        tips: tiles.iter().map(|t| { let mut s = String::new(); js_json(&mut s, &t["tip"]); s }).collect(),
        tiles,
        parts: crate::packparts::PackParts { list: parts.iter().map(|(f, s)| (format!("{dir}/{f}"), *s)).collect() },
    };

    // (Its records simplified as the packs' are.)
    assert_eq!(index["simplified"].as_f64(), crate::shared::metres(), "kinds: SIMPLIFY isn't what the packs were built with");
    crate::shared::open(src);

    // Pass 1: each worker's records by cell, in its own files (zstd frames, appended), a
    // copy's in its own TMP_DIR.
    let next = AtomicUsize::new(0);
    let cell_sizes: Vec<Mutex<HashMap<u64, usize>>> = copies.iter().map(|_| Mutex::new(HashMap::new())).collect();
    let outside_all: Mutex<FxHashMap<String, u64>> = Mutex::new(FxHashMap::default());
    std::thread::scope(|scope| {
        for me in 0..jobs {
            let (ctx, next, cell_sizes, ext, tmps, outside_all) = (&ctx, &next, &cell_sizes, &ext, &tmps, &outside_all);
            scope.spawn(move || {
                let mut out: Vec<HashMap<u64, Vec<u8>>> = tmps.iter().map(|_| HashMap::new()).collect();
                let mut sizes: Vec<HashMap<u64, usize>> = tmps.iter().map(|_| HashMap::new()).collect();
                let mut outside: FxHashMap<String, u64> = FxHashMap::default();
                let flush = |out: &mut [HashMap<u64, Vec<u8>>]| {
                    for (o, tmp) in out.iter_mut().zip(tmps) {
                        for (c, b) in o.drain() {
                            let mut f = std::fs::OpenOptions::new().create(true).append(true).open(format!("{tmp}/{c}.{me}")).unwrap();
                            f.write_all(&zstd::encode_all(&b[..], 1).unwrap()).unwrap();
                        }
                    }
                };
                loop {
                    let k = next.fetch_add(1, Ordering::Relaxed);
                    if k >= ctx.tips.len() {
                        break;
                    }
                    split(ctx, ext, k, &mut out, &mut sizes, &mut outside);
                    if out.iter().flat_map(|o| o.values()).map(Vec::len).sum::<usize>() > 64 << 20 {
                        flush(&mut out);
                    }
                    if k % 100 == 99 {
                        println!("split: {}/{} tiles; {}", k + 1, ctx.tips.len(), crate::clock(started.elapsed().as_secs_f64()));
                    }
                }
                flush(&mut out);
                for (all, sizes) in cell_sizes.iter().zip(sizes) {
                    let mut all = all.lock().unwrap();
                    for (c, n) in sizes {
                        *all.entry(c).or_default() += n;
                    }
                }
                let mut all = outside_all.lock().unwrap();
                for (k, n) in outside {
                    *all.entry(k).or_default() += n;
                }
            });
        }
    });
    let outside = outside_all.into_inner().unwrap();
    for ((&areas, tmp), cell_sizes) in copies.iter().zip(&tmps).zip(cell_sizes) {
        let cell_sizes = cell_sizes.into_inner().unwrap();
        let stem = stem_of(areas);
        let mut files: Vec<String> = std::fs::read_dir(tmp).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        files.sort();
        let label = if copies.len() > 1 { format!(" ({stem})") } else { String::new() };
        eprintln!("split{label}: {:.0} MB in {} cells, the most {:.0} MB", cell_sizes.values().sum::<usize>() as f64 / 1e6, cell_sizes.len(), cell_sizes.values().max().copied().unwrap_or(0) as f64 / 1e6);
        let f = Finish { areas, stem, tmp, dir, split_bits, jobs, part_max, keys: &keys, covers: &covers, started };
        finish(&f, &mut index, cell_sizes, &outside, files);
    }
}

/// A copy's own: as run() had them, for finish.
struct Finish<'a> {
    areas: bool,
    stem: &'a str,
    tmp: &'a str,
    dir: &'a str,
    split_bits: u32,
    jobs: usize,
    part_max: u64,
    keys: &'a Option<std::collections::HashSet<String>>,
    covers: &'a [Vec<String>; 7],
    started: std::time::Instant,
}

/// Pass 2 and the pack, of one copy: its kinds.json (or areas.json) and its entry in
/// index.json, written.
fn finish(f: &Finish, index: &mut Value, cell_sizes: HashMap<u64, usize>, outside: &FxHashMap<String, u64>, files: Vec<String>) {
    let Finish { areas, stem, tmp, dir, split_bits, jobs, part_max, keys, covers, started } = *f;
    let o = options(areas);

    // Pass 2: each kind's records in blocks, cell by cell, in Hilbert order (#529): the
    // cells on `jobs` threads at once, each one's blocks made and encoded by its thread
    // (a block is one cell's records, CELL_BITS a side: of one or more SPLIT_BITS cells),
    // written to blocks.tmp as they're done (their offsets kept), then numbered in the
    // cells' order. At most AHEAD (1.5 GB) of cells' records read at once (and one, whatever its
    // size): France's peak, at 1.5 GB, is 3.9 GB, in 212 s (at 512 MB: 2.2 GB, but 236 s,
    // its 727 MB cell read alone while the other threads wait).
    let cell_max = env_or("CELL_MAX", 1e9) as usize;
    let ahead_max = AHEAD;
    let mut kinds: FxHashMap<String, Kind> = FxHashMap::default();
    let mut names: Vec<String> = Vec::new(); // (kind ids -> names)
    let mut done: Vec<Vec<Done>> = Vec::new();
    let mut stats = Stats::default();
    // The tag index's (#730): its tags, and each block's place, (unit, its block there) ->
    // (kind, its block there): numbered once the pack is written.
    let mut tags = (!areas).then(|| Tags::new(format!("{tmp}-tags")));
    let mut place: Vec<Vec<(u32, u32)>> = Vec::new();
    {
        let mut by_cell: std::collections::BTreeMap<u64, Vec<String>> = std::collections::BTreeMap::new();
        for f in &files {
            by_cell.entry(f.split('.').next().unwrap().parse().unwrap()).or_default().push(format!("{tmp}/{f}"));
        }
        // (A unit: the SPLIT_BITS cells of one CELL_BITS cell, or one of them if finer.)
        let up = 2 * split_bits.saturating_sub(o.cell_bits);
        let mut units: Vec<Vec<(Vec<String>, usize)>> = Vec::new();
        let mut last = None;
        for (c, list) in by_cell {
            if last != Some(c >> up) {
                units.push(Vec::new());
                last = Some(c >> up);
            }
            units.last_mut().unwrap().push((list, cell_sizes[&c]));
        }
        let next = AtomicUsize::new(0);
        let subs = AtomicUsize::new(0);
        let reading = (Mutex::new(0usize), std::sync::Condvar::new());
        let (tx, rx) = std::sync::mpsc::channel::<(usize, Vec<Made>)>();
        let mut made: Vec<Option<Vec<(String, [f64; 4], Vec<Value>, Done)>>> = (0..units.len()).map(|_| None).collect();
        std::thread::scope(|scope| {
            for _ in 0..jobs {
                let (units, next, subs, reading, tx, keys, o, tmp) = (&units, &next, &subs, &reading, tx.clone(), &keys, &o, &tmp);
                scope.spawn(move || loop {
                    let u = next.fetch_add(1, Ordering::Relaxed);
                    let Some(unit) = units.get(u) else { break };
                    let size: usize = unit.iter().map(|(_, n)| (*n).min(cell_max)).sum();
                    {
                        let mut r = reading.0.lock().unwrap();
                        while *r > 0 && *r + size > ahead_max {
                            r = reading.1.wait(r).unwrap();
                        }
                        *r += size;
                    }
                    let mut b = Blocker { o, keys: keys.as_ref(), tags: !areas, cur: FxHashMap::default(), lists: Vec::new(), seen: FxHashMap::default() };
                    for (i, (list, n)) in unit.iter().enumerate() {
                        let mut each = |l: Line| b.add(l);
                        cell(list.clone(), *n, split_bits, cell_max, &format!("{tmp}/q{u}.{i}"), &subs, &mut each);
                    }
                    let out = b.finish();
                    *reading.0.lock().unwrap() -= size;
                    reading.1.notify_all();
                    tx.send((u, out)).unwrap();
                });
            }
            drop(tx);
            // This thread writes them, as they come: blocks.tmp and their summaries, capped
            // as their refs have them, in sums.tmp.
            let mut f = BufWriter::new(File::create(format!("{tmp}/blocks.tmp")).unwrap());
            let mut sf = BufWriter::new(File::create(format!("{tmp}/sums.tmp")).unwrap());
            let (mut at, mut sum_at) = (0u64, 0u64);
            let (mut got, every) = (0usize, (units.len() / 50).max(1));
            for (u, list) in rx {
                got += 1;
                if got % every == 0 {
                    println!("blocks: {got}/{} cells, {:.0} MB written; {}", units.len(), at as f64 / 1e6, crate::clock(started.elapsed().as_secs_f64()));
                }
                made[u] = Some(
                    list.into_iter()
                        .enumerate()
                        .map(|(j, m)| {
                            if let Some(t) = tags.as_mut() {
                                t.add(u as u32, j as u32, m.tags);
                            }
                            f.write_all(&m.bytes).unwrap();
                            sf.write_all(&m.sum).unwrap();
                            let d = Done { at, len: m.bytes.len() as u64, most: m.most, pop: m.pop, sum_at, sum_len: m.sum.len() as u32 };
                            at += m.bytes.len() as u64;
                            sum_at += m.sum.len() as u64;
                            (m.kind, m.bx, m.big, d)
                        })
                        .collect(),
                );
            }
            f.flush().unwrap();
            sf.flush().unwrap();
        });
        let subs = subs.into_inner();
        if subs > 0 {
            eprintln!("{} cells split again", subs / 4);
        }
        // Each kind's blocks, numbered in the cells' order.
        let mut kind_id: FxHashMap<String, usize> = FxHashMap::default();
        for m in made {
            let mut row = Vec::new();
            for (kind, bx, big, d) in m.unwrap() {
                let k = *kind_id.entry(kind.clone()).or_insert_with(|| {
                    names.push(kind.clone());
                    done.push(Vec::new());
                    names.len() - 1
                });
                kinds.entry(kind).or_insert_with(|| Kind { blocks: Vec::new() }).blocks.push((bx, big));
                done[k].push(d);
                row.push((k as u32, (done[k].len() - 1) as u32));
            }
            place.push(row);
        }
    }
    // The pack: each kind's blocks, then its directory, in parts of at most part_max
    // (split between pieces); then the tree over them all.
    let p = crate::Phase::start(format!("{stem}: trees and directories"));
    let mut pack = Pack::new(dir, stem, part_max);
    let blocks = std::fs::OpenOptions::new().read(true).write(true).open(format!("{tmp}/blocks.tmp")).unwrap(); // (written to: its space given back as it is read)
    let sums = File::open(format!("{tmp}/sums.tmp")).unwrap();
    let mut order: Vec<usize> = (0..names.len()).collect();
    order.sort_by(|&a, &b| js_cmp(&names[a], &names[b]));
    let mut all: Vec<Ref> = Vec::new();
    // (The tag index's blocks, in the pack's order, and each's number by kind: [kind][its block].)
    let mut tag_blocks: Vec<crate::tagindex::Block> = Vec::new();
    let mut numbers: Vec<Vec<u32>> = vec![Vec::new(); names.len()];
    // (Every block, where it is in the pack, for the cuts' list: write_cut, #1060.)
    let mut cut_rows: Vec<CutRow> = Vec::new();
    // (Each kind's tree on all cores, 256 kinds at a time; their directories held till
    // the pack is written, ~2% of it.)
    let tree = |k: usize| {
        let kind = &kinds[&names[k]];
        let mut stats = Stats::default();
        // (Each block's place, then its summary read back from sums.tmp: a read apiece,
        // all over a file the planet's memory doesn't hold, so on every core. One at a
        // time, a big kind's kept one core waiting on the disk while the rest sat idle.)
        let mut ats = Vec::with_capacity(kind.blocks.len());
        let mut at = 0u64;
        for d in &done[k] {
            ats.push(at);
            stats.blocks += 1;
            stats.block_bytes += d.len;
            at += d.len;
        }
        let refs: Vec<Ref> = kind.blocks.par_iter().zip(&done[k]).zip(ats).map(|(((bx, big), d), at)| {
            let mut b = vec![0u8; d.sum_len as usize];
            sums.read_exact_at(&mut b, d.sum_at).unwrap();
            Ref { bx: *bx, at, len: d.len, sum: dec_summary(&b), level: 0, big: big.clone(), base: None, names: None, most: d.most, pop: d.pop }
        }).collect();
        let mut dirs: Vec<Vec<u8>> = Vec::new();
        let mut dir_at = 0u64;
        let top = tree_of(refs, &o, o.root, |b: &[u8]| { dirs.push(b.to_vec()); let a = dir_at; dir_at += b.len() as u64; a }, &mut stats);
        (top, dirs, stats)
    };
    for (c, chunk) in order.chunks(256).enumerate() {
        let trees: Vec<_> = chunk.par_iter().map(|&k| tree(k)).collect();
        for (j, (&k, (top, dirs, st))) in chunk.iter().zip(trees).enumerate() {
            let (i, kind) = (c * 256 + j, &kinds[&names[k]]);
            stats.blocks += st.blocks;
            stats.block_bytes += st.block_bytes;
            stats.dir_bytes += st.dir_bytes;
            let base = pack.offset;
            for seq in 0..kind.blocks.len() {
                let d = &done[k][seq];
                if !areas {
                    numbers[k].push(tag_blocks.len() as u32);
                    let big = &kind.blocks[seq].1;
                    tag_blocks.push(crate::tagindex::Block { at: pack.offset, len: d.len, big: if big.is_empty() { String::new() } else { let mut s = String::new(); js_json(&mut s, &Value::Array(big.clone())); s } });
                }
                if !areas {
                    cut_rows.push(CutRow { bx: kind.blocks[seq].0, at: pack.offset, len: d.len, kind: i as u32, k: k as u32, seq: seq as u32, most: d.most, pop: d.pop, sum_at: d.sum_at, sum_len: d.sum_len });
                }
                pack.append_block(d.at, d.len);
            }
            let dir_base = pack.offset;
            for b in dirs {
                pack.append(b);
            }
            for mut r in top {
                r.base = Some((base, dir_base));
                if !areas {
                    r.names = Some((i as u32, i as u32));
                }
                all.push(r);
            }
        }
    }
    let top = tree_of(all, &o, o.top, |b: &[u8]| pack.append(b.to_vec()), &mut stats);
    p.done();
    let p = crate::Phase::start(format!("{stem}: pack written"));
    let parts = pack.write(&blocks, &tmp);
    p.done();
    let cut = (!areas).then(|| {
        let p = crate::Phase::start(format!("{stem}: the cuts' list"));
        let m = write_cut(&format!("{dir}/{stem}.cut.bin"), cut_rows, &|k, seq| &kinds[&names[k as usize]].blocks[seq as usize].1, &sums);
        p.done();
        m
    });
    std::fs::remove_dir_all(&tmp).unwrap();
    let p = crate::Phase::start(format!("{stem}: {stem}.json"));
    // (Version 3: its kinds' names, #442; the named areas', 2.)
    let version = if areas { 2 } else { 3 };
    let mut kj = format!("{{\"version\":{version},\"parts\":[{}],", parts.iter().map(|p| p.1.to_string()).collect::<Vec<_>>().join(","));
    if !areas {
        js_json(&mut kj, &Value::String("kinds".into()));
        kj.push(':');
        js_json(&mut kj, &Value::Array(order.iter().map(|&k| Value::String(names[k].clone())).collect()));
        kj.push(',');
        // (And the keys they're of, COPY_KEYS: the reader's, js/goblin/kinds.js, from here.)
        kj.push_str("\"keys\":");
        js_json(&mut kj, &Value::Array(COPY_KEYS.iter().map(|k| Value::String(k.to_string())).collect()));
        kj.push(',');
        // (And the themes it holds some of, by the keys it holds them for, #752: covers.)
        let mut cv = Map::new();
        for th in crate::themed::COVERABLE {
            if !covers[th].is_empty() {
                cv.insert(crate::themes::THEMES[th].into(), Value::Array(covers[th].iter().map(|k| Value::String(k.to_string())).collect()));
            }
        }
        if !cv.is_empty() {
            kj.push_str("\"covers\":");
            js_json(&mut kj, &Value::Object(cv));
            kj.push(',');
        }
    }
    kj.push_str("\"refs\":[");
    for (i, r) in top.iter().enumerate() {
        if i > 0 {
            kj.push(',');
        }
        ref_json(&mut kj, r, true, !areas);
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
    entry.insert("version".into(), version.into());
    if let Some(m) = cut {
        entry.insert("cut".into(), m);
    }
    p.done();
    if !areas {
        let p = crate::Phase::start("tag index");
        let sections = tags.unwrap().sections(&place, &numbers, &outside);
        let n = sections.len();
        let (parts, m) = crate::tagindex::encode(&tag_blocks, sections, part_max as usize);
        // (No tags.bin left from a build before #743, nor more parts than this one's.)
        let _ = std::fs::remove_file(format!("{dir}/tags.bin"));
        for i in parts.len().. {
            if std::fs::remove_file(format!("{dir}/tags.{i}.bin")).is_err() {
                break;
            }
        }
        for (i, p) in parts.iter().enumerate() {
            std::fs::write(format!("{dir}/tags.{i}.bin"), p).unwrap();
        }
        let size = parts.iter().map(|p| p.len()).sum::<usize>() as f64 / 1e6;
        p.done();
        println!("tags: {n} keys, {} blocks, {size:.2} MB in {} parts", tag_blocks.len(), parts.len());
        entry.insert("tags".into(), Value::Object(m));
    }
    ix.insert(stem.into(), Value::Object(entry));
    let mut s = String::new();
    js_json(&mut s, &index);
    std::fs::write(format!("{dir}/index.json"), s).unwrap();
    let mb = |n: f64| format!("{:.2} MB", n / 1e6);
    println!("{} kinds, {} blocks, {}; directories {}; {stem}.json {} ({} compressed)", names.len(), stats.blocks, mb(stats.block_bytes as f64), mb(stats.dir_bytes as f64), mb(utf16_len(&kj) as f64), mb(crate::gzip::pack(kj.as_bytes()).len() as f64));
}

// ---------- the cuts' list (#1060) ----------
// kinds.cut.bin: every block of the by-kind copy, for a region's cut (tools/goblin/region.mjs)
// to find the ones that meet it without walking each kind's tree (whose pieces' boxes are
// big: a city met 3,863 of its bottom pieces, 92 MB, and kept 0.2% of what they said). Its
// blocks' refs, as a bottom piece has them but each whole: at from 0, base [0, 0], names
// [kind, kind] (kinds.json's kinds). In order of size class (z, as a tile as wide as the
// block's box: the widest first), then place (curve, of its box's centre), in pieces of
// CUT_KB (64) of JSON, compressed as the pack's. The live site never reads it.
//   "GKC1", u32 n, then n of [f32 w, s, e, n (rounded out), u32 bytes], then the pieces.
// (u32s little-endian. A piece starts where the one before ends, the first after the list.)
struct CutRow {
    bx: [f64; 4],
    at: u64,
    len: u64,
    kind: u32,
    k: u32,
    seq: u32,
    most: u32,
    pop: u32,
    sum_at: u64,
    sum_len: u32,
}
fn cut_class(b: &[f64; 4]) -> u32 {
    let side = (b[2] - b[0]).max((b[3] - b[1]) * 2.0).max(1e-9);
    ((360.0 / side).log2().floor()).clamp(0.0, 14.0) as u32
}
/// f32s that hold the box: each side rounded out.
fn box32(b: &[f64; 4]) -> [f32; 4] {
    let out = |v: f64, up: bool| {
        let f = v as f32;
        let wrong = if up { (f as f64) < v } else { (f as f64) > v };
        if !wrong {
            f
        } else if up {
            f32::from_bits(if f >= 0.0 { f.to_bits() + 1 } else { f.to_bits() - 1 })
        } else {
            f32::from_bits(if f > 0.0 { f.to_bits() - 1 } else if f == 0.0 { 0x8000_0001 } else { f.to_bits() + 1 })
        }
    };
    [out(b[0], false), out(b[1], false), out(b[2], true), out(b[3], true)]
}
fn write_cut<'a>(file: &str, mut rows: Vec<CutRow>, big: &(dyn Fn(u32, u32) -> &'a Vec<Value> + Sync), sums: &File) -> Value {
    let cut_kb = env_or("CUT_KB", 64.0) * 1024.0;
    rows.par_sort_by_cached_key(|r| (cut_class(&r.bx), curve((r.bx[0] + r.bx[2]) / 2.0, (r.bx[1] + r.bx[3]) / 2.0), r.at));
    let json = |r: &CutRow| {
        let mut b = vec![0u8; r.sum_len as usize];
        sums.read_exact_at(&mut b, r.sum_at).unwrap();
        let rf = Ref { bx: r.bx, at: r.at, len: r.len, sum: dec_summary(&b), level: 0, big: big(r.k, r.seq).clone(), base: Some((0, 0)), names: Some((r.kind, r.kind)), most: r.most, pop: r.pop };
        let mut s = String::new();
        ref_json(&mut s, &rf, true, false);
        s
    };
    // (Where the pieces are cut: by their JSON's size, then each made on every core.)
    let sizes: Vec<usize> = rows.par_iter().map(|r| json(r).len() + 1).collect();
    let mut cuts = Vec::new();
    let (mut from, mut size) = (0usize, 0.0);
    for (i, n) in sizes.iter().enumerate() {
        size += *n as f64;
        if size >= cut_kb {
            cuts.push(from..i + 1);
            (from, size) = (i + 1, 0.0);
        }
    }
    if from < rows.len() {
        cuts.push(from..rows.len());
    }
    let pieces: Vec<([f64; 4], Vec<u8>)> = cuts
        .into_par_iter()
        .map(|c| {
            let list = &rows[c];
            let mut s = String::from("[");
            for (i, r) in list.iter().enumerate() {
                if i > 0 {
                    s.push(',');
                }
                s.push_str(&json(r));
            }
            s.push(']');
            (box_of(list.iter().map(|r| &r.bx)), pack(s.as_bytes()))
        })
        .collect();
    let mut out = BufWriter::new(File::create(file).unwrap());
    out.write_all(b"GKC1").unwrap();
    out.write_all(&(pieces.len() as u32).to_le_bytes()).unwrap();
    for (bx, bytes) in &pieces {
        for v in box32(bx) {
            out.write_all(&v.to_le_bytes()).unwrap();
        }
        out.write_all(&(bytes.len() as u32).to_le_bytes()).unwrap();
    }
    let mut total = 8 + 20 * pieces.len() as u64;
    for (_, bytes) in &pieces {
        out.write_all(bytes).unwrap();
        total += bytes.len() as u64;
    }
    out.flush().unwrap();
    println!("cuts' list: {} blocks in {} pieces, {:.2} MB", rows.len(), pieces.len(), total as f64 / 1e6);
    let name = file.rsplit('/').next().unwrap();
    serde_json::json!({ "file": name, "version": 1, "pieces": pieces.len(), "bytes": total })
}

// ---------- a region's cut's trees (#1060) ----------
// `goblin-rs kindscut CUT`: the by-kind copy's trees for a region's cut (tools/goblin/region.mjs),
// from the blocks of the build's it kept (kinds.cut.bin's entries: CUT/kinds.cut.in.json, { start,
// parts, kinds, keys, covers, entries }, their names [k, k] in its own kinds), made as the
// build's are (tree_of), their directories in one more part of the pack (CUT/kinds.N.pack, from
// start: past the build's), and CUT/kinds.json over them. The blocks stay where the build has
// them, so a query reads the same blocks the live site does.
static CUT_POP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn summary_from(v: &Value) -> Summary {
    let a = v.as_array().expect("a summary");
    assert!(a.len() == 4, "kindscut: a block's summary, as compact_json writes it without rest");
    let entries = |es: &Value| -> Vec<E> {
        es.as_array().unwrap().iter().map(|e| {
            let e = e.as_array().unwrap();
            let val = match &e[0] { Value::String(s) => V::S(s.clone()), Value::Bool(true) => V::T, _ => V::N };
            let n: Vec<i64> = e[1..].iter().map(|x| x.as_i64().unwrap()).collect();
            E(val, if n.len() == 2 { [n[0], n[1], n[0], n[1]] } else { [n[0], n[1], n[2], n[3]] })
        }).collect()
    };
    let mut cols: Vec<(String, Vec<E>)> = a[2].as_object().unwrap().iter().map(|(k, es)| (k.clone(), entries(es))).collect();
    for g in a[3].as_array().unwrap() {
        let es = entries(&g[1]);
        for k in g[0].as_array().unwrap() {
            cols.push((k.as_str().unwrap().to_string(), es.clone()));
        }
    }
    Summary(a[0].as_i64().unwrap(), a[1].as_i64().unwrap(), cols)
}
pub fn cut_run(dir: &str) {
    let o = options(false);
    let input: Value = serde_json::from_slice(&std::fs::read(format!("{dir}/kinds.cut.in.json")).unwrap()).unwrap();
    let start = input["start"].as_u64().unwrap();
    let names = input["kinds"].as_array().unwrap();
    let mut by_kind: Vec<Vec<Ref>> = vec![Vec::new(); names.len()];
    let num = |v: &Value| v.as_f64().unwrap();
    for e in input["entries"].as_array().unwrap() {
        let e = e.as_array().unwrap();
        if e.len() > 10 {
            CUT_POP.store(true, Ordering::Relaxed);
        }
        let b = e[0].as_array().unwrap();
        let k = e[8][0].as_u64().unwrap() as usize;
        by_kind[k].push(Ref {
            bx: [num(&b[0]), num(&b[1]), num(&b[2]), num(&b[3])],
            at: e[1].as_u64().unwrap(),
            len: e[2].as_u64().unwrap(),
            sum: summary_from(&e[3]),
            level: 0,
            big: e[5].as_array().unwrap().clone(),
            base: None,
            names: None,
            most: e.get(9).and_then(|v| v.as_u64()).unwrap_or(0) as u32,
            pop: e.get(10).and_then(|v| v.as_u64()).unwrap_or(0) as u32,
        });
    }
    // (Each kind's blocks in the build's order: where they are in its pack.)
    let mut part: Vec<u8> = Vec::new();
    let mut stats = Stats::default();
    let mut all: Vec<Ref> = Vec::new();
    for (k, mut refs) in by_kind.into_iter().enumerate() {
        if refs.is_empty() {
            continue;
        }
        refs.sort_by_key(|r| r.at);
        let top = tree_of(refs, &o, o.root, |b: &[u8]| { let a = start + part.len() as u64; part.extend_from_slice(b); a }, &mut stats);
        for mut r in top {
            r.base = Some((0, 0));
            r.names = Some((k as u32, k as u32));
            all.push(r);
        }
    }
    let top = tree_of(all, &o, o.top, |b: &[u8]| { let a = start + part.len() as u64; part.extend_from_slice(b); a }, &mut stats);
    let mut parts: Vec<Value> = input["parts"].as_array().unwrap().clone();
    parts.push(start.into());
    std::fs::write(format!("{dir}/kinds.{}.pack", parts.len() - 1), &part).unwrap();
    let mut kj = String::from("{\"version\":3,\"parts\":");
    js_json(&mut kj, &Value::Array(parts));
    for k in ["kinds", "keys", "covers"] {
        if !input[k].is_null() {
            kj.push_str(&format!(",\"{k}\":"));
            js_json(&mut kj, &input[k]);
        }
    }
    kj.push_str(",\"refs\":[");
    for (i, r) in top.iter().enumerate() {
        if i > 0 {
            kj.push(',');
        }
        ref_json(&mut kj, r, true, true);
    }
    kj.push_str("]}");
    std::fs::write(format!("{dir}/kinds.json"), &kj).unwrap();
    println!("kindscut: {} kinds, their directories {:.2} MB, kinds.json {:.2} MB", names.len(), part.len() as f64 / 1e6, kj.len() as f64 / 1e6);
}

#[cfg(test)]
mod cut_tests {
    use super::*;
    #[test]
    fn a_box_rounded_out_holds_the_box() {
        for b in [[-80.123456789, 43.987654321, -80.0000001, 44.1], [0.1, -0.1, 179.99999999, 85.0511287], [-0.0, 0.0, 1e-12, -1e-12]] {
            let q = box32(&b);
            assert!((q[0] as f64) <= b[0] && (q[1] as f64) <= b[1] && (q[2] as f64) >= b[2] && (q[3] as f64) >= b[3], "{b:?} {q:?}");
        }
    }
    #[test]
    fn the_widest_first() {
        assert_eq!(cut_class(&[-180.0, -90.0, 180.0, 90.0]), 0);
        assert_eq!(cut_class(&[-80.6, 43.3, -80.2, 43.6]), 9);
        assert_eq!(cut_class(&[0.0, 0.0, 0.0, 0.0]), 14);
    }
}

#[cfg(test)]
mod fold_tests {
    use super::fold_coarse;
    use serde_json::{json, Value};
    fn rows(v: Value) -> Vec<Vec<Value>> {
        v.as_array().unwrap().iter().map(|e| e.as_array().unwrap().clone()).collect()
    }
    #[test]
    fn an_outline_is_in_its_shapes_entry_from_the_one_before() {
        let h = rows(json!([["w", 5, "g", 100, 40], ["w", 5, "c", 700, 7]]));
        assert_eq!(fold_coarse(h), rows(json!([["w", 5, "g", 100, 40, null, 7, 700]])));
        // (With a tol, the areas copy's: after it. After a shape and its "o": the "o"'s.)
        let h = rows(json!([["r", 9, "g", 0, 10, 3], ["r", 9, "o", 10, 20, 3], ["r", 9, "c", 30, 5, 3]]));
        assert_eq!(fold_coarse(h), rows(json!([["r", 9, "g", 0, 10, 3], ["r", 9, "o", 10, 20, 3, 5, 30]])));
        let mut list = vec![json!(["w", 5, "g", 100, 40, null, 7, 700]), json!(["w", 6, "g", 0, 40]), json!(["w", 7, "g", 9, 40, null, 5, 707]), json!(["w", 8, "g", 9, 40, null, 5, 20])];
        super::outline_steps(&mut list);
        assert_eq!(list, vec![json!(["w", 5, "g", 100, 40, null, 7, 700]), json!(["w", 6, "g", 0, 40]), json!(["w", 7, "g", 9, 40, null, 5, 0]), json!(["w", 8, "g", 9, 40, null, 5, -692])]);
    }
}
