// SPDX-License-Identifier: AGPL-3.0-only
// A by-kind copy of a goblin sidecar's poi, land and routes (#333), for queries over big
// boxes: the records grouped by kind (kindsOf), each kind's in spatial order, in blocks
// read by byte range, so "hospitals in Ontario" reads the hospitals, not every tile's poi.
// And the roads, buildings and small points with a kind's key too rare in their theme
// to read its tiles for (covers, #752), filed under those keys' kinds alone. Needs
// themed's index.json kindKeys; COVER_MAX: how rare (0.02 of the theme's weight).
// Huge shapes aren't copied: a block points at the tile pack's. (The other themes a query
// reads from the tiles, as ever: their heads or columns say which.)
// QRANK: its records' "@pop", as themed's (qrank.rs, #869).
// SIDECAR_DIR: the tiles GOBLIN_DIR was made from (goblin-rs themed), read again here the
// same way, so a block's records are the tiles' own. Writes into GOBLIN_DIR kinds.N.pack
// and kinds.json, and lists them in its index.json ("kinds"). In two passes: the tiles'
// records, split by where they are (a cell of SPLIT_BITS a side) into TMP_DIR
// (GOBLIN_DIR/kinds.tmp by default), then cell by cell, in Hilbert order (#529), each kind's in
// order, in blocks (where one ends: past 3/4 of BLOCK_KB, where a record's hash says, #432).
// kinds.json: { version: 3, parts: [{ file, start }] (as written, the starts alone:
// js/goblin/parts.js), kinds: their names, in order, keys: COPY_KEYS, refs }: the top of a tree over the
// kinds' trees (TOP refs at most), in the kinds' order.
// A ref: [bbox, at, length, summary, level, big(, base, dirBase(, names))]. names, in
// kinds.json's tree: the kinds under it, [first, last] (version 3, #442). at: from base (a
// block's) or dirBase (a directory piece's), its own if it has them (a kind's top refs:
// where its blocks and its directory start), else its list's (kinds.json's: 0). Level 0:
// a block, packed records (big: their huge shapes, [type, id, "g"|"o", start in the tile
// pack, bytes(, its list's end if it's in runs, runs.rs, or null, its coarse outline's bytes)]: the outline, #905, written right
// after the shape, its bytes on the shape's entry, not an entry of its own (fold_coarse); "c"
// (start, bytes) where it isn't); else a piece of a directory, a packed list of neighbouring refs a
// level down: in binary since goblin-16 (LIST_BIN, #1414), JSON before. (kinds.json's are
// JSON. A piece is cut where its refs' JSON would fill DIR_KB, so a tree is as it was.)
// summary: of the records under it, as head columns (js/goblin/columns.js),
// [types, themes, { key: entries }], of at most CAP_BLOCK (a block's) or CAP (a
// directory's) values a key: past that, "some value"; written with the keys of the same
// entries together. A kind's tree: up to ROOT refs. After names, in every list: the most of its
// pois' sizes, popularities, its coarse twin and its longest line (Ref's most, pop, coarse, long).
//   goblin-rs kinds SIDECAR_DIR GOBLIN_DIR   [JOBS, PART_MAX,
//   SPLIT_BITS, CELL_MAX, TMP_DIR; BLOCK_KB, CELL_BITS, DIR_KB, ROOT, TOP, CAP, CAP_BLOCK]
// Blocks and directory pieces are compressed as the pack is (zstd, pack.rs pack). A cell is
// split in four past CELL_MAX bytes (1e9) of its records as written
// here: it bounds memory only, as each kind's records come in the same order either way. Cells
// are blocked a few at once, on all cores (AHEAD of their records), each one's blocks
// encoded on all cores. (So SPLIT_BITS is 8 by default: the planet's cells under CELL_MAX,
// its biggest 4.3 GB at 6.)
// GOBLIN_DIR's tiles must be listed in its index.json (goblin-rs themed's), not tiles.bin.

use crate::codec::{encode, Rec};
use crate::geometry::Geom;
use crate::pack::pack;
use crate::json;
use crate::jsmath;
use crate::keys::query_keys;
use crate::themed::{is_big, js_json, js_json_list, size_tag, tile_records_some};
use crate::themes::{head_of, js_cmp, theme_of, theme_of_tags};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Map, Value};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufWriter, Read, Write};
use std::os::unix::fs::FileExt;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};

/// With EDITS, the GOB's timestamp less meta::RECENT (meta.rs, #1171): each block's records'
/// last edits and versions, in files parallel to the blocks (kmeta, write_kmeta). Set by run.
static META_FROM: std::sync::OnceLock<Option<i64>> = std::sync::OnceLock::new();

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
    /// Areas smaller than this, in m2, in blocks of their own (#1242; 0: not).
    split_m2: f64,
    dir: f64,
    root: usize,
    top: usize,
    cap: usize,
    cap_block: usize,
}
fn options() -> Opts {
    Opts {
        // (Of records in recbin.rs, about a fifth of their JSON: Ontario's blocks as many as
        // at 128 KB of JSON, before.)
        block: env_or("BLOCK_KB", 20.0) * 1024.0,
        cell_bits: env_num("CELL_BITS").map_or(8, |v| v as u32),
        split_m2: env_num("SPLIT_M2").unwrap_or(0.0),
        dir: env_or("DIR_KB", 256.0) * 1024.0,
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
/// The themes it holds whole: poi, land and routes.
fn whole_theme(th: usize) -> bool {
    matches!(th, 0 | 4 | 6)
}
/// Of the themes it holds some of (themed.rs COVERABLE: buildings, points, roads), the
/// kinds' keys whose records it holds too, every one of the theme's with the key (#752):
/// those at most COVER_MAX (0.02) of the theme's weight (themed's index.json kindKeys).
/// A query whose kinds are all of these reads none of that theme's tiles: the seamarks
/// on bridges, buildings and beacons, not every road, building and small point in the
/// box.
/// And whatever their weight, COVER_ALWAYS's keys; and of COVER_BUT's, too common to hold, every
/// value but the common ones ("highway!residential" in the list, #993): a query for the
/// others, highway=cycleway, reads none of the theme's tiles either (js/goblin/kinds.js
/// coveredBy).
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
/// themes it holds whole (themed's keycounts.json.zst: at most WIDEN_MAX, 0.05, of those
/// in them), so has_tag() of one, anywhere, finds them all. (A road, building or point of
/// one is filed under "~", its covered kinds' if any: so no kind's query reads it twice,
/// from here and its tiles.)
fn widen_of(dir: &str, widen_max: f64) -> FxHashSet<String> {
    let Ok(z) = std::fs::read(format!("{dir}/keycounts.json.zst")) else { return FxHashSet::default() };
    let text = crate::pack::unpack(&z);
    let counts: Value = serde_json::from_slice(&text).unwrap();
    widen_in(&counts, widen_max)
}
fn widen_in(counts: &Value, widen_max: f64) -> FxHashSet<String> {
    let f = |v: &Value| v.as_f64().unwrap_or(0.0);
    counts.as_object().unwrap().iter().filter(|(_, n)| f(&n[1]) <= widen_max * f(&n[0])).map(|(k, _)| k.clone()).collect()
}
/// Which values of a key a theme's covers hold.
enum Held {
    None,
    All,
    /// All but these.
    But(Vec<String>),
}
/// The covers (covers_of), by theme, then by a key's place in COPY_KEYS. Set once, in run; none
/// before, or from a themed before #752.
static HELD: std::sync::OnceLock<Holds> = std::sync::OnceLock::new();
type Holds = [Vec<Held>; 7];
/// Which records the copy has, as covers_of and widen_of choose them.
struct Pick {
    held: Holds,
    widen: FxHashSet<String>,
}
/// Where every waterway way ends (themed.rs waterway_ends, #1232): a waterway's twin keeps its
/// points there, so that a tributary, or a side channel, that ends on it still meets it.
static WATER_ENDS: std::sync::RwLock<Option<std::sync::Arc<crate::lossy::Ends>>> = std::sync::RwLock::new(None);
fn held_of(covers: &[Vec<String>; 7]) -> Holds {
    std::array::from_fn(|th| {
        COPY_KEYS.iter().map(|k| {
            let but: Vec<String> = covers[th].iter().filter_map(|c| c.strip_prefix(k)?.strip_prefix('!')).map(String::from).collect();
            if covers[th].iter().any(|c| c == k) { Held::All } else if but.is_empty() { Held::None } else { Held::But(but) }
        }).collect()
    })
}
/// Whether a theme's covers hold a tag, its key COPY_KEYS' i-th: the key's in them, or some
/// of its "key!value"s are, and not this one.
fn holds(h: &Holds, th: usize, i: usize, v: &str) -> bool {
    match &h[th][i] {
        Held::None => false,
        Held::All => true,
        Held::But(but) => !but.iter().any(|b| b == v),
    }
}
/// A key's place in COPY_KEYS.
pub(crate) fn copy_key(k: &str) -> Option<usize> {
    static AT: LazyLock<FxHashMap<&str, usize>> = LazyLock::new(|| COPY_KEYS.iter().enumerate().map(|(i, k)| (*k, i)).collect());
    AT.get(k).copied()
}
/// Whether the copy has a record, by its type and tags.
fn in_kinds(p: &Pick, t: u8, tags: &[(&str, &str)]) -> bool {
    let th = crate::themes::theme_of_tags(t, tags.iter().copied());
    whole_theme(th)
        || !p.widen.is_empty() && tags.iter().any(|(k, _)| p.widen.contains(*k))
        || tags.iter().any(|(k, v)| copy_key(k).is_some_and(|i| holds(&p.held, th, i, v)))
}
/// The kinds it's filed under: each of its kinds (each of COPY_KEYS it has, #442, in their
/// order); one of a theme held in part (covers), those of the theme's covered keys alone (a
/// road that's a bridge too, under seamark:type=bridge, not highway=primary: highway's are
/// the tiles'). Each as its key's place in COPY_KEYS, and its tag's in the record's. None: "~".
fn filed(h: Option<&Holds>, r: &Rec) -> Vec<(usize, usize)> {
    filed_at(h, theme_of(r), r.tags.iter().map(|(k, v)| (k.as_str(), v.as_str())))
}
/// The same, by its theme and tags.
fn filed_at<'a>(h: Option<&Holds>, th: usize, tags: impl Iterator<Item = (&'a str, &'a str)>) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = tags.enumerate().filter_map(|(at, (k, v))| copy_key(k).filter(|&i| whole_theme(th) || h.is_some_and(|h| holds(h, th, i, v))).map(|i| (i, at))).collect();
    out.sort_unstable();
    out
}
/// Of each tag's key and kind, how many of the kind's records have the key (#1476), but where
/// it's one: a record of several kinds is in the tag index under, for each of its tags, the kind
/// with most of the tag's key. By their names' hash (two with the same one: a worse choice of
/// kind, no wrong answer).
type Homes = FxHashMap<u64, u32>;
/// The build's, set once pass 1 is done. (None, in a region's cut: the first kind, then.)
static HOMES: std::sync::RwLock<Option<Homes>> = std::sync::RwLock::new(None);
fn home_of(key: &str, kind: usize, value: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = rustc_hash::FxHasher::default();
    (key, kind, value).hash(&mut h);
    h.finish()
}
/// A record's tags' keys, counted for each of the kinds it's filed under.
fn count_homes(homes: &mut Homes, tags: &[(String, String)], kinds: &[(usize, usize)]) {
    for &(i, at) in kinds {
        for (own, (k, _)) in tags.iter().enumerate() {
            // (Not a kind's own tag, always in its own kind; nor the build's own.)
            if !k.starts_with('@') && !kinds.iter().any(|f| f.1 == own) {
                *homes.entry(home_of(k, i, &tags[at].1)).or_default() += 1;
            }
        }
    }
}
/// Their names.
pub fn filed_kinds(r: &Rec) -> Vec<String> {
    let out: Vec<String> = filed(HELD.get(), r).into_iter().map(|(i, at)| format!("{}={}", COPY_KEYS[i], r.tags[at].1)).collect();
    if out.is_empty() { vec!["~".into()] } else { out }
}

// ---------- kinds.mjs ----------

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
mod lines_tests {
    use super::*;
    // Lines as they were, after a file: a box on the grid, a node's (its record's point), and
    // one that's neither; with sizes and without; over two frames.
    #[test]
    fn lines_there_and_back() {
        let p = crate::geometry::from_cell(123_456_789, 98_765_432);
        let node = |b: Option<[f64; 4]>| {
            let mut rec = Vec::new();
            crate::recbin::write(&mut rec, &Rec { t: 0, id: 5, tags: vec![("name".into(), "Café".into())], p: Some(p), b, tl: 1, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None });
            rec
        };
        let at = [p[0], p[1], p[0], p[1]];
        let line = |n: u32, bx: [f64; 4], rec: Vec<u8>, big: Vec<Value>, most: f64| Line { kind: format!("shop=é{n}"), m: curve_of(&bx), tile: 70_000 - n, n, bx, big, weight: rec.len() as u32, most, pop: n as f64, long: most / 3.0, rec };
        let all = [
            line(0, at, node(None), Vec::new(), 1.0),
            line(9, [-80.12345, -43.1, -80.0, -43.00001], node(Some([1.0, 2.0, 3.0, 4.0])), vec![LATER], 12.345678901),
            line(2, [0.1 + 0.2, 1.0 / 3.0, 5.0, 6.0], vec![1, 7, 0, 0, 0], Vec::new(), 0.0),
            line(3, [179.99999, 85.0, 180.0, 85.05], vec![1, 8, 0, 0, 0], vec![LATER], 0.0),
        ];
        let mut file = Vec::new();
        let mut size = 0;
        for some in all.chunks(3) {
            let mut held = Lines::default();
            for l in some {
                size += held.add(l, [&l.kind, "", ""], &l.big_json());
            }
            assert_eq!(held.parts[1].len() % 8, 0);
            held.write(&mut file, 1);
        }
        Lines::default().write(&mut file, 1);
        let (mut got, mut sizes, mut r) = (Vec::new(), 0, &file[..]);
        while Lines::read(&mut r, &mut |l, n| {
            got.push(l);
            sizes += n;
        }) {}
        assert_eq!(sizes, size);
        assert_eq!(got.len(), all.len());
        for (a, b) in got.iter().zip(&all) {
            assert_eq!(a.bx.map(f64::to_bits), b.bx.map(f64::to_bits));
            assert_eq!((&a.kind, a.m, a.tile, a.n, &a.big, a.weight, a.most, a.pop, a.long, &a.rec), (&b.kind, b.m, b.tile, b.n, &b.big, b.weight, b.most, b.pop, b.long, &b.rec));
        }
    }
}
#[cfg(test)]
mod blocker_tests {
    use super::*;
    // A record from two tiles (a way across their edge) in its kind's blocks once; another
    // kind's copy of it, another record, and one in the next cell (a new list), kept.
    #[test]
    fn a_record_from_two_tiles_once() {
        let o = Opts { block: 20.0 * 1024.0, cell_bits: 8, split_m2: 0.0, dir: 0.0, root: 0, top: 0, cap: 0, cap_block: 0 };
        let mut b = Blocker { o: &o, keys: None, tags: false, cur: FxHashMap::default(), lists: Vec::new(), seen: FxHashMap::default() };
        let line = |kind: &str, id: u64, tile: u32| {
            let mut rec = vec![1];
            crate::recbin::uv(&mut rec, id);
            rec.extend_from_slice(&[0, 0, 0]);
            Line { kind: kind.into(), m: 77, tile, n: 0, bx: [0.0; 4], big: Vec::new(), weight: rec.len() as u32, most: 0.0, pop: 0.0, long: 0.0, rec }
        };
        let mut far = line("park", 7, 2);
        far.m = 77 + 4u64.pow(16 - 8);
        for l in [line("park", 5, 0), line("park", 5, 1), line("park", 6, 1), line("garden", 5, 1), far] {
            b.add(l);
        }
        let lists = b.cur.values().chain(b.lists.iter().map(|(l, _)| l));
        let mut got: Vec<(String, u32)> = lists.flat_map(|l| l.iter().map(|x| (x.kind.clone(), x.tile * 100 + crate::recbin::type_and_id(&x.rec).1 as u32))).collect();
        got.sort();
        assert_eq!(got, vec![("garden".to_string(), 105), ("park".to_string(), 5), ("park".to_string(), 106), ("park".to_string(), 207)]);
    }
    // A kind that's mostly small areas in a cell (#1242): those in blocks of their own, every
    // record once; not one that's mostly points.
    #[test]
    fn small_areas_apart() {
        let o = Opts { block: 100.0, cell_bits: 8, split_m2: 10000.0, dir: 0.0, root: 0, top: 0, cap: 0, cap_block: 0 };
        let lists = |small_most: f64| {
            let mut b = Blocker { o: &o, keys: None, tags: false, cur: FxHashMap::default(), lists: Vec::new(), seen: FxHashMap::default() };
            for id in 0..500u64 {
                let mut rec = vec![1];
                crate::recbin::uv(&mut rec, id);
                rec.extend_from_slice(&[0, 0, 0]);
                let most = if id % 5 == 0 { 50001.0 } else { small_most };
                b.add(Line { kind: "water".into(), m: 77 + id, tile: 0, n: 0, bx: [0.0; 4], big: Vec::new(), weight: rec.len() as u32, most, pop: 0.0, long: 0.0, rec });
            }
            for l in std::mem::take(&mut b.cur).into_values() {
                b.cut(l);
            }
            assert!(b.lists.iter().all(|(l, small)| !small || l.iter().all(|x| x.most == small_most)));
            b.lists.into_iter().map(|(l, _)| l).collect::<Vec<_>>()
        };
        let mixed = |ls: &[Vec<Line>]| ls.iter().filter(|l| l.iter().any(|x| x.most > 2e4) && l.iter().any(|x| x.most < 2e4)).count();
        let (ponds, points) = (lists(500.0), lists(1.0));
        assert_eq!(ponds.iter().map(Vec::len).sum::<usize>(), 500);
        assert_eq!(mixed(&ponds), 0);
        assert_eq!(points.iter().map(Vec::len).sum::<usize>(), 500);
        assert!(mixed(&points) > 0);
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
/// The most a record's pois' size (tools/sql-rs/src/tiles.rs) can be, as the reader has it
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
/// The most line_length() of a record can be, as the reader has it (#1267): along its lines, or
/// round its areas; for each step, a point's move to its cell at both ends (0.42 m each at most),
/// for the reader's points are its cells'.
fn most_length(r: &Rec) -> f64 {
    fn of(g: &Geom) -> f64 {
        let along = |l: &Vec<crate::geometry::Pt>| crate::geometry::geometry_length(&Geom::LineString(l.clone())) + 0.9 * l.len() as f64;
        match g {
            Geom::LineString(l) => along(l),
            Geom::MultiLineString(ls) | Geom::Polygon(ls) => ls.iter().map(along).sum(),
            Geom::MultiPolygon(ps) => ps.iter().flatten().map(along).sum(),
            Geom::GeometryCollection(gs) => gs.iter().map(of).sum(),
            Geom::Point(_) | Geom::MultiPoint(_) => 0.0,
        }
    }
    let m = r.g.iter().chain(&r.o).map(of).fold(0.0, f64::max);
    if m > 0.0 { m * 1.001 + 1.0 } else { 0.0 }
}
fn codec_box(g: &Geom) -> Option<[f64; 4]> {
    let b = crate::geometry::raw_box(g);
    (b[0] <= b[2]).then(|| b.map(|v| jsmath::round(v * 1e5) / 1e5))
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
    /// The most its pois' size can be (most_size).
    most: f64,
    /// Its popularity: its "@pop" (qrank.rs, #869), 0 none.
    pop: f64,
    /// The most its line_length() can be (most_length), 0 a point's.
    long: f64,
    rec: Vec<u8>,
}
impl Line {
    /// Its big as JSON ("", none).
    fn big_json(&self) -> String {
        let mut big = String::new();
        if !self.big.is_empty() {
            js_json_list(&mut big, &self.big);
        }
        big
    }
}

/// Lines as pass 1 leaves them, a zstd frame's: their numbers, their sizes, their kinds and
/// bigs, and their records, each kind of thing together. Small (they're the build's most
/// disk): a number is its difference from the line's before; a box is on the 1e5 grid, or a
/// node's own point, read from its record; m and weight are worked out again.
#[derive(Default)]
struct Lines {
    parts: [Vec<u8>; 4],
    last: [i64; 4],
}
/// What a line counts for, where a cell's too big to do at once.
fn line_size(kind: usize, big: usize, rec: usize) -> usize {
    88 + kind + big + rec
}
fn curve_of(bx: &[f64; 4]) -> u64 {
    curve((bx[0] + bx[2]) / 2.0, (bx[1] + bx[3]) / 2.0)
}
const BOX_GRID: u8 = 0;
const BOX_POINT: u8 = 1;
const BOX_RAW: u8 = 2;
impl Lines {
    fn len(&self) -> usize {
        self.parts.iter().map(Vec::len).sum()
    }
    /// (Its kind and its big given: a record's lines, one a kind, are the same but for that.)
    fn add(&mut self, l: &Line, kind: [&str; 3], big: &str) -> usize {
        use crate::recbin::{sv, uv};
        debug_assert!(l.m == curve_of(&l.bx) && l.weight as usize == l.rec.len());
        let kind_len = kind.iter().map(|k| k.len()).sum::<usize>();
        let [nums, sizes, text, recs] = &mut self.parts;
        let bits = |b: [f64; 4]| b.map(f64::to_bits);
        let grid = l.bx.map(|v| jsmath::round(v * 1e5));
        let how = if bits(grid.map(|v| v / 1e5)) == bits(l.bx) {
            BOX_GRID
        } else if crate::recbin::point(&l.rec).is_some_and(|p| bits([p[0], p[1], p[0], p[1]]) == bits(l.bx)) {
            BOX_POINT
        } else {
            BOX_RAW
        };
        let have = [l.most, l.pop, l.long].map(|v| v.to_bits() != 0);
        nums.push(how | (have[0] as u8) << 2 | (have[1] as u8) << 3 | (have[2] as u8) << 4);
        for n in [kind_len, big.len(), l.rec.len()] {
            uv(nums, n as u64);
        }
        let mut diff = |i: usize, v: i64| sv(nums, v - std::mem::replace(&mut self.last[i], v));
        diff(0, l.tile as i64);
        diff(1, l.n as i64);
        if how == BOX_GRID {
            let g = grid.map(|v| v as i64);
            diff(2, g[0]);
            diff(3, g[1]);
            sv(nums, g[2] - g[0]);
            sv(nums, g[3] - g[1]);
        } else if how == BOX_RAW {
            l.bx.iter().for_each(|v| sizes.extend_from_slice(&v.to_le_bytes()));
        }
        for (v, _) in [l.most, l.pop, l.long].iter().zip(have).filter(|(_, h)| *h) {
            sizes.extend_from_slice(&v.to_le_bytes());
        }
        for s in kind.iter().chain([&big]) {
            text.extend_from_slice(s.as_bytes());
        }
        recs.extend_from_slice(&l.rec);
        line_size(kind_len, big.len(), l.rec.len())
    }
    /// Its frame onto a file, after its length and its parts'.
    fn write(&self, f: &mut impl Write, level: i32) {
        if self.len() == 0 {
            return;
        }
        let frame = zstd::bulk::compress(&self.parts.concat(), level).unwrap();
        for n in [frame.len()].into_iter().chain(self.parts.iter().map(Vec::len)) {
            f.write_all(&(n as u64).to_le_bytes()).unwrap();
        }
        f.write_all(&frame).unwrap();
    }
    /// Each line of a file's next frame, and its line_size; false at its end.
    fn read(r: &mut impl Read, each: &mut impl FnMut(Line, usize)) -> bool {
        use crate::recbin::Reader;
        let mut head = [0u8; 40];
        match r.read_exact(&mut head) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return false,
            Err(e) => panic!("kinds: {e}"),
        }
        let n: Vec<usize> = head.chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap()) as usize).collect();
        let mut frame = vec![0u8; n[0]];
        r.read_exact(&mut frame).unwrap();
        let raw = zstd::bulk::decompress(&frame, n[1..].iter().sum()).unwrap();
        drop(frame);
        let (nums, rest) = raw.split_at(n[1]);
        let (sizes, rest) = rest.split_at(n[2]);
        let (mut text, mut recs) = rest.split_at(n[3]);
        let (mut nums, mut sizes) = (Reader::new(nums), Reader::new(sizes));
        fn take<'a>(from: &mut &'a [u8], n: usize) -> &'a [u8] {
            let (a, b) = from.split_at(n);
            *from = b;
            a
        }
        let mut last = [0i64; 4];
        while !nums.at_end() {
            let flags = nums.byte();
            let [k, g, j] = [(); 3].map(|_| nums.uv() as usize);
            let mut diff = |i: usize, r: &mut Reader| {
                last[i] += r.sv();
                last[i]
            };
            let (tile, n) = (diff(0, &mut nums) as u32, diff(1, &mut nums) as u32);
            let (kind, big, rec) = (take(&mut text, k), take(&mut text, g), take(&mut recs, j).to_vec());
            let bx = match flags & 3 {
                BOX_GRID => {
                    let (x, y) = (diff(2, &mut nums), diff(3, &mut nums));
                    [x, y, x + nums.sv(), y + nums.sv()].map(|v| v as f64 / 1e5)
                }
                BOX_POINT => crate::recbin::point(&rec).map(|p| [p[0], p[1], p[0], p[1]]).unwrap(),
                _ => [(); 4].map(|_| sizes.f64()),
            };
            let [most, pop, long] = [2, 3, 4].map(|b| if flags >> b & 1 == 1 { sizes.f64() } else { 0.0 });
            let big = if g > 0 { serde_json::from_slice::<Value>(big).unwrap().as_array().unwrap().clone() } else { Vec::new() };
            let kind = String::from_utf8(kind.to_vec()).unwrap();
            each(Line { kind, m: curve_of(&bx), tile, n, bx, big, weight: j as u32, most, pop, long, rec }, line_size(k, g, j));
        }
        true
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
    split_bits: u32,
    tips: Vec<String>,
    tiles: Vec<Value>,
    /// (Opened for each read: the planet's pack has thousands, past the open files allowed.)
    parts: crate::packparts::PackParts,
}
/// A tile's huge shapes, by their records: each as the copy's lists have it, but its place in
/// the pack in full.
type Bigs = FxHashMap<(u8, i64), Vec<Vec<Value>>>;
fn bigs_of(c: &Ctx, k: usize) -> Bigs {
    let t = &c.tiles[k];
    let num = |v: &Value| v.as_f64().unwrap_or(0.0) as u64;
    let offset = num(&t["offset"]);
    let head_len = num(&t["head"]) as usize;
    // (A read may span parts: a tile too big for one is cut across several, #534.)
    let buf = c.parts.read(offset, head_len as u64);
    let head = crate::themed::read_head_big(&buf);
    let end = offset + head_len as u64 + num(&t["wayNames"]) + t["chunks"].as_array().unwrap().iter().map(num).sum::<u64>();
    let mut bigs = Bigs::default();
    for b in head["big"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let b = b.as_array().unwrap();
        let key = (match b[0].as_str() { Some("n") => 0, Some("w") => 1, _ => 2 }, b[1].as_i64().unwrap());
        bigs.entry(key).or_default().push(vec![b[0].clone(), b[1].clone(), b[2].clone(), if b[2].as_str() == Some("c") { b[3].clone() } else { Value::from(crate::themed::big_start(offset, end, &b[3])) }, b[4].clone()]);
        if let Some(list) = b.get(7) {
            bigs.get_mut(&key).unwrap().last_mut().unwrap().push(list.clone());
        }
    }
    bigs
}
/// A thread's records, by cell: in its own files (zstd frames, appended), held till FILING.
struct Filing<'a> {
    pick: &'a Pick,
    tmp: &'a str,
    me: usize,
    split_bits: u32,
    all: &'a Filed,
    out: HashMap<u64, Lines>,
    sizes: HashMap<u64, usize>,
    outside: FxHashMap<String, u64>,
    homes: Homes,
}
const FILING: usize = 64 << 20;
/// And a too-big cell's quarter's, held till this.
const QUARTER: usize = 4 << 20;
/// Every thread's cells' bytes, and its keys' records the copy doesn't hold.
#[derive(Default)]
struct Filed {
    sizes: Mutex<HashMap<u64, usize>>,
    outside: Mutex<FxHashMap<String, u64>>,
    homes: Mutex<Homes>,
}
impl Filed {
    fn done(self) -> (HashMap<u64, usize>, FxHashMap<String, u64>, Homes) {
        let mut homes = self.homes.into_inner().unwrap();
        let all = homes.len();
        homes.retain(|_, n| *n > 1);
        println!("kinds: {all} keys' kinds, {} with two records or more", homes.len());
        homes.shrink_to_fit();
        (self.sizes.into_inner().unwrap(), self.outside.into_inner().unwrap(), homes)
    }
}
impl<'a> Filing<'a> {
    fn new(pick: &'a Pick, tmp: &'a str, me: usize, split_bits: u32, all: &'a Filed) -> Filing<'a> {
        Filing { pick, tmp, me, split_bits, all, out: HashMap::new(), sizes: HashMap::new(), outside: FxHashMap::default(), homes: Homes::default() }
    }
    fn flush(&mut self) {
        // (Smaller by 8% on a small disk, for 7% more of themed's time.)
        let level = if crate::themed::drop_tiles() { 3 } else { 1 };
        for (c, b) in self.out.drain() {
            let mut f = std::fs::OpenOptions::new().create(true).append(true).open(format!("{}/{c}.{}", self.tmp, self.me)).unwrap();
            b.write(&mut f, level);
        }
    }
    fn flush_full(&mut self) {
        if self.out.values().map(Lines::len).sum::<usize>() > FILING {
            self.flush();
        }
        // (Not every thread with nearly all of them.)
        if self.homes.len() > 1 << 18 {
            self.homes_in();
        }
    }
    fn homes_in(&mut self) {
        let mut all = self.all.homes.lock().unwrap();
        self.homes.drain().for_each(|(k, n)| *all.entry(k).or_default() += n);
    }
    fn done(mut self) {
        self.flush();
        self.homes_in();
        let mut all = self.all.sizes.lock().unwrap();
        self.sizes.into_iter().for_each(|(c, n)| *all.entry(c).or_default() += n);
        let mut all = self.all.outside.lock().unwrap();
        self.outside.into_iter().for_each(|(k, n)| *all.entry(k).or_default() += n);
    }
}

/// Pass 1: a tile's records, by cell.
fn split(c: &Ctx, ext: &str, k: usize, f: &mut Filing) {
    let (pick, outside) = (f.pick, &mut f.outside);
    // (Those it has, by their tags: the rest, most of a tile, read past, not decoded nor simplified.)
    let all = tile_records_some(&c.src, ext, &c.tips[k], |t, tags| {
        let has = in_kinds(pick, t, tags);
        if !has {
            left_outside(outside, tags);
        }
        has
    });
    let bigs = bigs_of(c, k);
    for (n, mut r) in all {
        f.file(k, n, &mut r, Some(&bigs));
    }
}
/// Its keys' records it doesn't hold, #789: tags.bin's, so has_tag() of a key
/// with any, anywhere, isn't answered by it alone. (A record in two tiles counted
/// twice: a count, not 0, all the same.)
fn left_outside(outside: &mut FxHashMap<String, u64>, tags: &[(&str, &str)]) {
    for (k, _) in tags {
        match outside.get_mut(*k) {
            Some(n) => *n += 1,
            None => {
                outside.insert(k.to_string(), 1);
            }
        }
    }
}
impl Filing<'_> {
    /// Tile k's n-th record, simplified, into its cell. Without `bigs`, where its huge shapes are
    /// is still to say: LATER. (The record as it was, after.)
    fn file(&mut self, k: usize, n: usize, r: &mut Rec, bigs: Option<&Bigs>) {
        // (Before its huge shapes are taken off: what they say of it.)
        let (most, long) = (most_size(r), most_length(r));
        // (Its huge shapes taken off. Its area first, as the packs' records have it (themed.rs size_tag): the reader reads the shape apart.)
        let own_tags = r.tags.len();
        let huge = r.g.as_ref().is_some_and(is_big) || r.o.as_ref().is_some_and(is_big);
        if huge {
            size_tag(&mut r.tags, r.g.as_ref().or(r.o.as_ref()));
        }
        // (Its popularity, as the packs' records have it: themed.rs, #869.)
        if let Some(q) = crate::qrank::table() {
            crate::qrank::pop_tag(&mut r.tags, q);
        }
        let pop = r.tags.iter().find(|(k, _)| k == "@pop").and_then(|(_, v)| v.parse::<f64>().ok()).unwrap_or(0.0);
        let g = r.g.take_if(|g| is_big(g)).map(|g| (g, r.sq.take()));
        let o = r.o.take_if(|o| is_big(o));
        let bx = match &r.g {
            Some(g) => codec_box(g),
            None => r.b,
        }
        .or(r.p.map(|p| [p[0], p[1], p[0], p[1]]));
        if let Some(bx) = bx {
            self.line(k, n, r, bigs, huge, bx, (most, pop, long));
        }
        r.tags.truncate(own_tags);
        if let Some((g, sq)) = g {
            (r.g, r.sq) = (Some(g), sq);
        }
        if o.is_some() {
            r.o = o;
        }
    }
    /// A record's lines, one a kind, its huge shapes off it.
    #[allow(clippy::too_many_arguments)]
    fn line(&mut self, k: usize, n: usize, r: &Rec, bigs: Option<&Bigs>, huge: bool, bx: [f64; 4], (most, pop, long): (f64, f64, f64)) {
        let m = curve_of(&bx);
        let cell = m / 4u64.pow(16 - self.split_bits);
        let mut rec = Vec::new();
        crate::recbin::write(&mut rec, r);
        let weight = rec.len() as u32;
        let big: Vec<Value> = match bigs {
            Some(bigs) => bigs.get(&(r.t, r.id)).map_or(Vec::new(), |h| fold_coarse(h.clone()).into_iter().map(Value::Array).collect()),
            None if huge => vec![LATER],
            None => Vec::new(),
        };
        // (Filed under each of its kinds, #442.)
        let line = Line { kind: String::new(), m, tile: k as u32, n: n as u32, bx, big, weight, most, pop, long, rec };
        let big = line.big_json();
        let o = self.out.entry(cell).or_default();
        let mut size = 0;
        let kinds = filed(Some(&self.pick.held), r);
        count_homes(&mut self.homes, &r.tags, &kinds);
        for &(i, at) in &kinds {
            size += o.add(&line, [COPY_KEYS[i], "=", &r.tags[at].1], &big);
        }
        if kinds.is_empty() {
            size += o.add(&line, ["~", "", ""], &big);
        }
        *self.sizes.entry(cell).or_default() += size;
    }
}

/// Pass 1 done by themed, as it reads each tile (KINDS_TOO=1): the copy's records, by what the
/// sidecar says it'll choose (themed.rs Counted), before the packs say (their weights are of simplified
/// shapes). Left in kinds.tmp with EARLY, written last; `kinds` uses them if it chooses the same,
/// else makes them again. Where a huge shape is isn't known till the packs are written: LATER, then
/// found (LATER_BIGS).
pub struct Early {
    tmp: String,
    pick: Pick,
    split_bits: u32,
    made: Value,
    filed: Filed,
}
const EARLY: &str = "early.json";
/// Its Homes: each hash and count, 12 bytes.
const EARLY_HOMES: &str = "homes.bin";
const LATER: Value = Value::Null;
/// By tile and record: its huge shapes, as JSON.
/// Let go once the blocks are made.
static LATER_BIGS: std::sync::RwLock<Option<FxHashMap<(u32, u8, i64), Box<str>>>> = std::sync::RwLock::new(None);
fn tmp_of(dir: &str) -> String {
    std::env::var("TMP_DIR").unwrap_or_else(|_| format!("{dir}/kinds.tmp"))
}
fn split_bits() -> u32 {
    env_num("SPLIT_BITS").map_or(8, |v| v as u32)
}
fn widen_max() -> f64 {
    env_num("WIDEN_MAX").filter(|v| !v.is_nan()).unwrap_or(0.05)
}
/// What the records are by: the same for `kinds` to use them.
fn made_by(covers: &[Vec<String>; 7], widen: &FxHashSet<String>, tips: &[String]) -> Value {
    // (Not the build's own keys, "@size": no sidecar's record has one.)
    let mut widen: Vec<&String> = widen.iter().filter(|k| !k.starts_with('@')).collect();
    widen.sort();
    // (A record says its tile by its place in the list.)
    let tips = format!("{} {:08x}", tips.len(), xxhash_rust::xxh32::xxh32(tips.join(" ").as_bytes(), 0));
    serde_json::json!({ "lines": 2, "tips": tips, "covers": covers, "widen": widen, "splitBits": split_bits(), "simplified": crate::shared::metres(), "qrank": std::env::var("QRANK").unwrap_or_default() })
}
impl Early {
    /// (counted: { kindKeys, keys }.)
    pub fn new(dir: &str, counted: &Value, tips: &[String]) -> Early {
        let covers = covers_of(counted, COVER_MAX);
        let widen = if widen_max() <= 0.0 { FxHashSet::default() } else { widen_in(&counted["keys"], widen_max()) };
        let tmp = tmp_of(dir);
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        Early { tmp, made: made_by(&covers, &widen, tips), pick: Pick { held: held_of(&covers), widen }, split_bits: split_bits(), filed: Filed::default() }
    }
    pub fn filing(&self, me: usize) -> EarlyFiling<'_> {
        EarlyFiling(Filing::new(&self.pick, &self.tmp, me, self.split_bits, &self.filed))
    }
    pub fn finish(self) {
        let (sizes, outside, homes) = self.filed.done();
        let mut out = BufWriter::new(File::create(format!("{}/{EARLY_HOMES}", self.tmp)).unwrap());
        for (k, n) in homes {
            out.write_all(&k.to_le_bytes()).and_then(|_| out.write_all(&n.to_le_bytes())).unwrap();
        }
        out.flush().unwrap();
        println!("kinds' records, filed as the tiles were read: {:.0} MB in {} cells", sizes.values().sum::<usize>() as f64 / 1e6, sizes.len());
        let all = serde_json::json!({ "made": self.made, "sizes": sizes.into_iter().collect::<Vec<_>>(), "outside": outside.into_iter().collect::<Vec<_>>() });
        std::fs::write(format!("{}/{EARLY}", self.tmp), all.to_string()).unwrap();
    }
    /// What themed chose, the copy's covers and widen.
    fn chosen(tmp: &str) -> Option<([Vec<String>; 7], FxHashSet<String>)> {
        let all: Value = serde_json::from_slice(&std::fs::read(format!("{tmp}/{EARLY}")).ok()?).unwrap();
        let covers = serde_json::from_value(all["made"]["covers"].clone()).unwrap();
        Some((covers, serde_json::from_value::<Vec<String>>(all["made"]["widen"].clone()).unwrap().into_iter().collect()))
    }
    /// Those themed left, if they're by this: their cells' sizes, the keys' records outside, and Homes.
    /// (Used once: they go as they're read.)
    fn take(tmp: &str, made: &Value) -> Option<(HashMap<u64, usize>, FxHashMap<String, u64>, Homes)> {
        let path = format!("{tmp}/{EARLY}");
        let all: Value = serde_json::from_slice(&std::fs::read(&path).ok()?).unwrap();
        std::fs::remove_file(&path).unwrap();
        if all["made"] != *made {
            eprintln!("split: themed's were by other covers, keys or tiles than the packs say: made again");
            return None;
        }
        let path = format!("{tmp}/{EARLY_HOMES}");
        let homes = std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
        std::fs::remove_file(&path).unwrap();
        let homes = homes.chunks_exact(12).map(|b| (u64::from_le_bytes(b[..8].try_into().unwrap()), u32::from_le_bytes(b[8..].try_into().unwrap()))).collect();
        Some((serde_json::from_value::<Vec<_>>(all["sizes"].clone()).unwrap().into_iter().collect(), serde_json::from_value::<Vec<_>>(all["outside"].clone()).unwrap().into_iter().collect(), homes))
    }
}
pub struct EarlyFiling<'a>(Filing<'a>);
impl EarlyFiling<'_> {
    /// Tile k's records, simplified, all of them in the sidecar's order.
    pub fn tile(&mut self, k: usize, recs: &mut [Rec]) {
        let f = &mut self.0;
        for (n, r) in recs.iter_mut().enumerate() {
            let has = {
                let kvs: Vec<(&str, &str)> = r.tags.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
                let has = in_kinds(f.pick, r.t, &kvs);
                if !has {
                    left_outside(&mut f.outside, &kvs);
                }
                has
            };
            if has {
                f.file(k, n, r, None);
            }
        }
        f.flush_full();
    }
    pub fn done(self) {
        self.0.done();
    }
}

// ---------- kindtree.mjs ----------

/// (Its strings borrowed, from sums.tmp mapped or what it's made of: a summary decoded or
/// merged copies none.)
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum V<'a> {
    S(&'a str),
    T,
    N,
}
/// A summary's entry: [value, types, themes, named types, named themes].
#[derive(Clone, Copy)]
struct E<'a>(V<'a>, [u32; 4]);
/// [types, themes, { key: entries }], its keys in a JS object's order.
#[derive(Clone)]
struct Summary<'a>(u32, u32, Vec<(&'a str, Vec<E<'a>>)>);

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
            out.push(',');
            json::int(out, *x as u64);
        }
        out.push(']');
    }
    out.push(']');
}
/// Its types and themes, and the brace its keys follow.
fn summary_start(out: &mut String, s: &Summary) {
    out.push('[');
    json::int(out, s.0 as u64);
    out.push(',');
    json::int(out, s.1 as u64);
    out.push_str(",{");
}
fn summary_json(out: &mut String, s: &Summary) {
    summary_start(out, s);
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
            if !s.2.iter().any(|(x, _)| *x == k) {
                with.2.push((k, vec![E(V::N, [s.0, s.1, s.0, s.1])]));
            }
        }
        &with
    } else {
        s
    };
    // (rest: the keys of no value but "some value", not written: their bits, after.)
    // (But the kinds' keys, COPY_KEYS: a ref without one is passed over.)
    let unlisted = |k: &str, es: &[E]| rest && !COPY_KEYS.contains(&k) && es.iter().all(|e| !matches!(e.0, V::S(_)));
    let mut some = [0u32; 4];
    let mut any = false;
    // Each key's entries' JSON, one after another; the keys of one JSON, a group: where its is,
    // and how many they are. Each key's group (none: unlisted).
    let mut js = String::new();
    let mut same: Vec<(std::ops::Range<usize>, usize)> = Vec::new();
    let mut of: Vec<Option<usize>> = Vec::with_capacity(s.2.len());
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
            of.push(None);
            continue;
        }
        let at = js.len();
        entries_json(&mut js, es);
        let g = match same.iter().position(|(r, _)| js[r.clone()] == js[at..]) {
            Some(g) => {
                js.truncate(at);
                g
            }
            None => {
                same.push((at..js.len(), 0));
                same.len() - 1
            }
        };
        same[g].1 += 1;
        of.push(Some(g));
    }
    summary_start(out, s);
    let mut first = true;
    for ((k, _), g) in s.2.iter().zip(&of) {
        let Some(g) = *g else { continue };
        if same[g].1 == 1 {
            if !first {
                out.push(',');
            }
            first = false;
            json::string(out, k);
            out.push(':');
            out.push_str(&js[same[g].0.clone()]);
        }
    }
    out.push_str("},[");
    let mut first = true;
    for (g, (j, n)) in same.iter().enumerate() {
        if *n > 1 {
            if !first {
                out.push(',');
            }
            first = false;
            out.push_str("[[");
            for (i, ((k, _), _)) in s.2.iter().zip(&of).filter(|(_, o)| **o == Some(g)).enumerate() {
                if i > 0 {
                    out.push(',');
                }
                json::string(out, k);
            }
            out.push_str("],");
            out.push_str(&js[j.clone()]);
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

/// A head's columns, each its key and its entries.
fn head_columns(head: &Value) -> Vec<(String, Value)> {
    crate::columns::columns_of(head).into_iter().map(|(k, j)| (k, serde_json::from_str(&j).unwrap())).collect()
}
/// summaryOf(headOf(records).probes): cols, head_columns'.
fn summary_of<'a>(head: &Value, cols: &'a [(String, Value)]) -> Summary<'a> {
    let (mut types, mut themes) = (0u32, 0u32);
    for p in head["probes"].as_array().unwrap() {
        types |= p[2].as_u64().unwrap() as u32;
        themes |= p[3].as_u64().unwrap() as u32;
    }
    Summary(types, themes, cols.iter().map(|(k, es)| (k.as_str(), entries_of(es))).collect())
}
/// A key's entries, from their JSON (entries_json).
fn entries_of(es: &Value) -> Vec<E<'_>> {
    es.as_array().unwrap().iter().map(|e| {
        let e = e.as_array().unwrap();
        let v = match &e[0] {
            Value::String(s) => V::S(s),
            Value::Bool(true) => V::T,
            _ => V::N,
        };
        let n = |i: usize| e[i].as_u64().unwrap() as u32;
        E(v, if e.len() > 3 { [n(1), n(2), n(3), n(4)] } else { [n(1), n(2), n(1), n(2)] })
    }).collect()
}

/// kindtree.mjs merged.
fn merged<'a>(list: &[&Summary<'a>], cap: usize) -> Summary<'a> {
    let (mut types, mut themes) = (0, 0);
    let mut keys: Vec<&'a str> = Vec::new();
    let mut seen: FxHashSet<&str> = FxHashSet::default();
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
    let mut cols: Vec<(&'a str, Vec<E<'a>>)> = Vec::new();
    // (Each one's keys are mostly in the order asked for: where its next is, looked at first.)
    let mut next = vec![0usize; list.len()];
    let mut at: FxHashMap<V, usize> = FxHashMap::default();
    for k in json::key_order(keys.iter().copied()) {
        let mut m: Vec<E> = Vec::new();
        at.clear();
        let mut add = |v: &V<'a>, a: [u32; 4]| {
            // (Looked for among them, or past a few, in their places.)
            let found = if m.len() <= 8 { m.iter().position(|e| &e.0 == v) } else { at.get(v).copied() };
            let e = match found {
                Some(i) => &mut m[i],
                None => {
                    m.push(E(*v, [0; 4]));
                    if m.len() == 9 {
                        at.extend(m.iter().enumerate().map(|(i, e)| (e.0, i)));
                    } else if m.len() > 9 {
                        at.insert(*v, m.len() - 1);
                    }
                    m.last_mut().unwrap()
                }
            };
            for i in 0..4 {
                e.1[i] |= a[i];
            }
        };
        for (s, next) in list.iter().zip(&mut next) {
            let at = if s.2.get(*next).is_some_and(|c| c.0 == k) { Some(*next) } else { s.2.iter().position(|c| c.0 == k) };
            match at.map(|i| { *next = i + 1; &s.2[i] }) {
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
        cols.push((k, m));
    }
    Summary(types, themes, cols)
}

/// A record's huge shapes' entries, each coarse outline's ("c") folded into the entry of the
/// shape it's listed right after, as its 7th field (its 6th its list's end, if it's in runs, runs.rs, else null): a
/// by-kind directory lists thousands of them, ~33 bytes of JSON each on their own (#916). And
/// its 8th where it is, in the outlines' files (#989); in a block's list, from the end of the
/// outline before (outline_steps): 0, mostly.
fn fold_coarse(h: Vec<Vec<Value>>) -> Vec<Vec<Value>> {
    let mut out: Vec<Vec<Value>> = Vec::with_capacity(h.len());
    for e in h {
        if e[2].as_str() == Some("c") {
            let p = out.last_mut().expect("an outline after its shape");
            p.resize(6, Value::Null);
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

/// A list of huge shapes as JSON, or "" if there are none.
fn big_text(big: &[Value]) -> Box<str> {
    let mut s = String::new();
    if !big.is_empty() {
        js_json_list(&mut s, big);
    }
    s.into()
}
/// A ref: [bbox, at, length, summary, level, big(, base, dirBase(, names))].
#[derive(Clone)]
struct Ref<'a> {
    bx: [f64; 4],
    at: u64,
    len: u64,
    sum: Summary<'a>,
    level: u32,
    /// As JSON; "", none. (Parsed, the planet's were most of a GB, held till the end.)
    big: &'a str,
    base: Option<(u64, u64)>,
    /// (kinds.json's tree, version 3: its kinds, [first, last].)
    names: Option<(u32, u32)>,
    /// The most its pois' size can be (#856): codec.rs area_code's, written at [9].
    most: u32,
    /// The most its pois' popularity is (#869), written at [10] with QRANK: its "@pop"s'.
    pop: u32,
    /// The longest line_length() of its pois can be (#1267), as area_code has it, written at [12].
    /// None: a cut of a build that doesn't say.
    long: Option<u32>,
    /// Whether all it has are small areas (SPLIT_M2, #1242), written as 1 at [13].
    small: bool,
    /// A block's coarse twin (#1197): where (from the same base as at) and its bytes, written
    /// at [11] as [at, bytes]; bytes 0, none. (A kind's twins are after all its blocks, so a
    /// query reading them reads no block between, as a run of reads at most GAP apart would.)
    coarse: (u64, u64),
}
fn ref_json(out: &mut String, r: &Ref, written: bool, rest: bool) {
    out.push_str("[[");
    for (i, v) in r.bx.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        json::num(out, *v);
    }
    out.push_str("],");
    json::int(out, r.at);
    out.push(',');
    json::int(out, r.len);
    out.push(',');
    if written {
        compact_json(out, &r.sum, rest);
    } else {
        summary_json(out, &r.sum);
    }
    out.push(',');
    json::int(out, r.level as u64);
    out.push(',');
    out.push_str(if r.big.is_empty() { "[]" } else { r.big });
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
        let pop = crate::qrank::given() || CUT_POP.load(Ordering::Relaxed);
        if pop {
            out.push_str(&format!(",{}", r.pop));
        } else if r.coarse.1 > 0 {
            out.push_str(",null");
        }
        if r.coarse.1 > 0 {
            out.push_str(&format!(",[{},{}]", r.coarse.0, r.coarse.1));
        }
        // (In its place, after a popularity and a twin, or nulls.)
        if let Some(l) = r.long {
            if r.coarse.1 == 0 {
                out.push_str(if pop { ",null" } else { ",null,null" });
            }
            out.push_str(&format!(",{l}"));
            if r.small {
                out.push_str(",1");
            }
        }
    }
    out.push(']');
}
/// A directory piece's list in binary (#1414; goblin-16): LIST_BIN, then how many refs, and
/// each as ref_json writes it (written, not rest), but its box on OSM's grid, rounded out
/// (grid): its west and south from the ref before's (the first's from 0), its east and north
/// from them, then at, from where the ref before ends (zigzag, as the box's), length,
/// level, what it says of the rest (bits: 1 base and dirBase, 2 names, 4 pop, 8 a coarse twin,
/// 16 long, 32 small), them (most always), its summary (compact_json's, in binary: compact_bin)
/// and its huge shapes (their JSON; none, ""), each after its length. Every number a varint.
/// (JSON's, to a reader, each a ref's summary scanned through to find where the next starts:
/// most of a big tag's query's time on the planet, but the blocks', #1414.)
pub const LIST_BIN: u8 = 1;
fn put(out: &mut Vec<u8>, mut n: u64) {
    while n >= 128 {
        out.push(n as u8 | 128);
        n >>= 7;
    }
    out.push(n as u8);
}
fn put_str(out: &mut Vec<u8>, s: &str) {
    put(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}
/// A key's entries: how many, then each: what it is (0 null, 1 true, 2 a string, then it; + 4
/// if its named types and themes aren't its types and themes), and them.
fn entries_bin(out: &mut Vec<u8>, es: &[E]) {
    put(out, es.len() as u64);
    for E(v, a) in es {
        let full = !(a[2] == a[0] && a[3] == a[1]);
        let kind = match v { V::N => 0, V::T => 1, V::S(_) => 2 } + if full { 4 } else { 0 };
        out.push(kind);
        if let V::S(t) = v {
            put_str(out, t);
        }
        for x in &a[..if full { 4 } else { 2 }] {
            put(out, *x as u64);
        }
    }
}
/// compact_json's, not rest, in binary: types, themes, its keys of their own entries (how
/// many, then each: its name, its entries), then its groups of keys of the same entries (how
/// many, then each: how many keys, them, their entries).
fn compact_bin(out: &mut Vec<u8>, s: &Summary) {
    let same = |a: &[E], b: &[E]| a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.0 == y.0 && x.1 == y.1);
    // (Each key's group: the first key's of the same entries.)
    let mut groups: Vec<(usize, usize)> = Vec::new();
    let of: Vec<usize> = s.2.iter().enumerate().map(|(i, (_, es))| match groups.iter().position(|&(f, _)| same(&s.2[f].1, es)) {
        Some(g) => { groups[g].1 += 1; g }
        None => { groups.push((i, 1)); groups.len() - 1 }
    }).collect();
    put(out, s.0 as u64);
    put(out, s.1 as u64);
    put(out, groups.iter().filter(|g| g.1 == 1).count() as u64);
    for ((k, es), g) in s.2.iter().zip(&of) {
        if groups[*g].1 == 1 {
            put_str(out, k);
            entries_bin(out, es);
        }
    }
    put(out, groups.iter().filter(|g| g.1 > 1).count() as u64);
    for (g, &(first, n)) in groups.iter().enumerate() {
        if n > 1 {
            put(out, n as u64);
            for ((k, _), _) in s.2.iter().zip(&of).filter(|(_, o)| **o == g) {
                put_str(out, k);
            }
            entries_bin(out, &s.2[first].1);
        }
    }
}
/// A ref in a list, in binary (LIST_BIN).
fn zig(n: i64) -> u64 {
    if n < 0 { (-2 * n - 1) as u64 } else { 2 * n as u64 }
}
/// A box's side on OSM's grid (1e-7°), rounded out: down (west, south) or up (east, north),
/// so that it read back (as n / 1e7) is never inside where it was.
fn grid(v: f64, up: bool) -> i64 {
    let mut n = if up { (v * 1e7).ceil() } else { (v * 1e7).floor() } as i64;
    while up && (n as f64) / 1e7 < v {
        n += 1;
    }
    while !up && (n as f64) / 1e7 > v {
        n -= 1;
    }
    n
}
/// (last: the box before's, on the grid.)
fn ref_bin(out: &mut Vec<u8>, r: &Ref, end: &mut u64, last: &mut [i64; 4]) {
    // (Its box on the grid, rounded out: west and south from the box before's, east and north
    // from them.)
    let o = [grid(r.bx[0], false), grid(r.bx[1], false), grid(r.bx[2], true), grid(r.bx[3], true)];
    for (v, from) in [(o[0], last[0]), (o[1], last[1]), (o[2], o[0]), (o[3], o[1])] {
        put(out, zig(v - from));
    }
    *last = o;
    // (Its place from where the one before ends, mostly where it starts: zigzag.)
    let gap = r.at as i64 - *end as i64;
    put(out, zig(gap));
    *end = r.at + r.len;
    put(out, r.len);
    put(out, r.level as u64);
    let pop = crate::qrank::given() || CUT_POP.load(Ordering::Relaxed);
    let bits = r.base.is_some() as u64 | (r.names.is_some() as u64) << 1 | (pop as u64) << 2 | ((r.coarse.1 > 0) as u64) << 3 | (r.long.is_some() as u64) << 4 | ((r.long.is_some() && r.small) as u64) << 5;
    put(out, bits);
    if let Some((a, b)) = r.base {
        put(out, a);
        put(out, b);
    }
    if let Some((a, b)) = r.names {
        put(out, a as u64);
        put(out, b as u64);
    }
    put(out, r.most as u64);
    if pop {
        put(out, r.pop as u64);
    }
    if r.coarse.1 > 0 {
        put(out, r.coarse.0);
        put(out, r.coarse.1);
    }
    if let Some(l) = r.long {
        put(out, l as u64);
    }
    let mut sum = Vec::new();
    compact_bin(&mut sum, &r.sum);
    put(out, sum.len() as u64);
    out.extend_from_slice(&sum);
    put_str(out, r.big);
}
/// A directory piece's refs (unpacked; in binary, LIST_BIN, or JSON), as much of each as a walk
/// of its tree needs: at, length, level, and its base and dirBase if it says.
pub fn list_places(b: &[u8]) -> Vec<(u64, u64, u64, Option<(u64, u64)>)> {
    if b.first() != Some(&LIST_BIN) {
        let refs: Vec<Value> = serde_json::from_slice(b).unwrap();
        let n = |r: &Value, i: usize| r.get(i).and_then(Value::as_u64);
        return refs.iter().map(|r| (n(r, 1).unwrap(), n(r, 2).unwrap(), n(r, 4).unwrap_or(0), n(r, 6).zip(n(r, 7)))).collect();
    }
    fn u(b: &[u8], i: &mut usize) -> u64 {
        let (mut n, mut shift) = (0u64, 0);
        loop {
            let c = b[*i];
            *i += 1;
            n |= ((c & 127) as u64) << shift;
            if c < 128 {
                return n;
            }
            shift += 7;
        }
    }
    let unzig = |n: u64| if n & 1 != 0 { -((n >> 1) as i64) - 1 } else { (n >> 1) as i64 };
    let (mut i, mut end) = (1, 0i64);
    (0..u(b, &mut i))
        .map(|_| {
            (0..4).for_each(|_| _ = u(b, &mut i));
            let at = (end + unzig(u(b, &mut i))) as u64;
            let (len, level, bits) = (u(b, &mut i), u(b, &mut i), u(b, &mut i));
            end = (at + len) as i64;
            let base = (bits & 1 != 0).then(|| (u(b, &mut i), u(b, &mut i)));
            // (Its names, most, pop, coarse twin and long; then its summary and huge shapes.)
            let rest = 2 * (bits >> 1 & 1) + 1 + (bits >> 2 & 1) + 2 * (bits >> 3 & 1) + (bits >> 4 & 1);
            (0..rest).for_each(|_| _ = u(b, &mut i));
            for _ in 0..2 {
                i += u(b, &mut i) as usize;
            }
            (at, len, level, base)
        })
        .collect()
}
/// kinds.json's refs, the last it says: each as the root has it (js/goblin/kindsroot.js), with
/// no coarse twin (#1197).
fn tops_json(kj: &mut String, top: &[Ref]) {
    kj.push_str("\"refs\":[");
    for (i, r) in top.iter().enumerate() {
        if i > 0 {
            kj.push(',');
        }
        ref_json(kj, &Ref { coarse: (0, 0), small: false, ..r.clone() }, true, true);
    }
    kj.push_str("]}");
}
fn box_of<'a>(boxes: impl Iterator<Item = &'a [f64; 4]>) -> [f64; 4] {
    boxes.fold([180.0, 90.0, -180.0, -90.0], |b, x| [b[0].min(x[0]), b[1].min(x[1]), b[2].max(x[2]), b[3].max(x[3])])
}

#[derive(Default)]
struct Stats {
    blocks: u64,
    /// (Their bytes, with their coarse twins' (#1197): twins, of them.)
    block_bytes: u64,
    twins: u64,
    twin_bytes: u64,
    dir_bytes: u64,
}

struct Level<'a> {
    refs: Vec<Ref<'a>>,
    sizes: Vec<usize>,
    grouped: bool,
}
/// kindtree.mjs treeWriter.
struct Tree<'a, 'r, W: FnMut(&[u8]) -> u64> {
    levels: Vec<Level<'r>>,
    root: usize,
    o: &'a Opts,
    write: W,
}
/// A directory piece, as made (Piece::of), before it is written: its bytes, and its ref but
/// for where it is (at).
struct Piece<'a> {
    bytes: Vec<u8>,
    r: Ref<'a>,
}
impl<'a> Piece<'a> {
    /// A piece of these refs: what it is doesn't hang on where it goes, so a tree's lowest
    /// pieces are made on every core (tree_of), then written in order.
    fn of(list: &[Ref<'a>], o: &Opts) -> Piece<'a> {
        let mut b = vec![LIST_BIN];
        put(&mut b, list.len() as u64);
        let (mut end, mut last) = (0, [0; 4]);
        for r in list {
            ref_bin(&mut b, r, &mut end, &mut last);
        }
        let bytes = pack(&b);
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
        let long = list.iter().map(|r| r.long).collect::<Option<Vec<_>>>().and_then(|l| l.into_iter().max());
        Piece { bytes, r: Ref { bx: box_of(list.iter().map(|r| &r.bx)), at: 0, len, sum, level, big: "", base, names, most, pop, long, small: list.iter().all(|r| r.small), coarse: (0, 0) } }
    }
}
impl<'r, W: FnMut(&[u8]) -> u64> Tree<'_, 'r, W> {
    fn piece(&mut self, n: usize, list: Vec<Ref<'r>>, stats: &mut Stats) {
        let p = Piece::of(&list, self.o);
        self.place(n, p, stats);
    }
    /// A level-n piece written, and its ref pushed on the level above.
    fn place(&mut self, n: usize, p: Piece<'r>, stats: &mut Stats) {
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
    fn take(&mut self, n: usize, k: usize) -> Vec<Ref<'r>> {
        let lv = &mut self.levels[n];
        lv.sizes.drain(..k);
        lv.refs.drain(..k).collect()
    }
    fn push(&mut self, n: usize, r: Ref<'r>, stats: &mut Stats) {
        if self.levels.len() <= n {
            self.levels.push(Level { refs: Vec::new(), sizes: Vec::new(), grouped: false });
        }
        let size = ref_size(&mut String::new(), &r);
        let lv = &mut self.levels[n];
        lv.refs.push(r);
        lv.sizes.push(size);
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
    fn finish(mut self, stats: &mut Stats) -> Vec<Ref<'r>> {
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
/// A ref's length in its tree, as JSON (kindtree.mjs's), in UTF-16 units. (buf: to write it in.)
fn ref_size(buf: &mut String, r: &Ref) -> usize {
    buf.clear();
    ref_json(buf, r, false, false);
    utf16_len(buf)
}
/// A tree over n refs, each made when asked for: Tree's, its lowest pieces (most of its work: a
/// big kind's, one core's for minutes on the planet) made on every core, some thousands of refs
/// at a time (a big kind's all at once were gigabytes). They're cut where Tree::push and
/// finish would cut them, then written in order and pushed on the level above as Tree would
/// have, so the same bytes at the same places.
fn tree_of<'r, W: FnMut(&[u8]) -> u64>(n: usize, get: impl Fn(usize) -> Ref<'r> + Sync, o: &Opts, root: usize, write: W, stats: &mut Stats) -> Vec<Ref<'r>> {
    if n <= root {
        return (0..n).map(get).collect();
    }
    const AT_ONCE: usize = 4096;
    let mut t = Tree { levels: vec![Level { refs: Vec::new(), sizes: Vec::new(), grouped: true }], root, o, write };
    // (The refs not yet in a piece, and their sizes.)
    let mut held: Vec<(Ref, usize)> = Vec::new();
    for from in (0..n).step_by(AT_ONCE) {
        let to = n.min(from + AT_ONCE);
        held.par_extend((from..to).into_par_iter().map_init(String::new, |buf, i| {
            let r = get(i);
            let size = ref_size(buf, &r);
            (r, size)
        }));
        // (Level 0's pieces, as push and finish cut them: Tree::full's; what's left, the last.)
        let (mut cuts, mut start, mut size) = (Vec::new(), 0usize, 0.0);
        for (i, (_, n)) in held.iter().enumerate() {
            size += *n as f64;
            if size >= o.dir && i > start {
                cuts.push(start..i + 1);
                (start, size) = (i + 1, 0.0);
            }
        }
        if to == n && start < held.len() {
            cuts.push(start..held.len());
            start = held.len();
        }
        let mut rest = held.split_off(start);
        std::mem::swap(&mut held, &mut rest);
        let refs: Vec<Ref> = rest.into_iter().map(|(r, _)| r).collect();
        let pieces: Vec<Piece> = cuts.into_par_iter().map(|c| Piece::of(&refs[c], o)).collect();
        for p in pieces {
            t.place(0, p, stats);
        }
    }
    t.finish(stats)
}

// ---------- pass 2 ----------

/// A kind's blocks as they're made: the records of the one being filled.
struct Kind {
    /// Its blocks: (box, big), in order (done: where each is in blocks.tmp, and its summary).
    blocks: Vec<([f64; 4], Box<str>)>,
}
/// (Its summary, capped as its ref has it, in sums.tmp: every block's, held till the end,
/// was most of the planet's 15 GB. enc_summary.)
struct Done {
    at: u64,
    len: u64,
    /// Its coarse twin's bytes (#1197), right after it in blocks.tmp (in the pack, after its kind's
    /// blocks); 0, none.
    coarse: u64,
    most: u32,
    pop: u32,
    long: u32,
    small: bool,
    sum_at: u64,
    sum_len: u32,
    /// Its metadata's frame in metas.tmp (with EDITS), its records, and their newest and oldest
    /// edit's day + 1 (meta.rs).
    meta_at: u64,
    meta_len: u32,
    count: u32,
    newest: u32,
    oldest: u32,
}
/// A summary's bytes in sums.tmp, and back.
fn enc_summary(out: &mut Vec<u8>, s: &Summary) {
    use crate::recbin::{str as text, uv};
    let int = |out: &mut Vec<u8>, x: u32| uv(out, x as u64);
    int(out, s.0);
    int(out, s.1);
    uv(out, s.2.len() as u64);
    for (k, es) in &s.2 {
        text(out, k);
        uv(out, es.len() as u64);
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
fn dec_summary(b: &[u8]) -> Summary<'_> {
    let mut r = crate::bytes::ByteReader::new(b, 0);
    fn text<'a>(r: &mut crate::bytes::ByteReader, b: &'a [u8]) -> &'a str {
        let n = r.varint() as usize;
        r.p += n;
        std::str::from_utf8(&b[r.p - n..r.p]).unwrap()
    }
    let (types, themes) = (r.varint() as u32, r.varint() as u32);
    let cols = (0..r.varint())
        .map(|_| {
            let k = text(&mut r, b);
            let es = (0..r.varint())
                .map(|_| {
                    let v = match r.u8() {
                        0 => V::S(text(&mut r, b)),
                        1 => V::T,
                        _ => V::N,
                    };
                    E(v, std::array::from_fn(|_| r.varint() as u32))
                })
                .collect();
            (k, es)
        })
        .collect();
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
    /// once, in order, WINDOW of it at a time, and each block of that written straight to its
    /// place in its part, a part a thread; then that stretch is let go (the disk's space too). A
    /// kind's blocks are in the same order in both, so those of a window mostly go side by side,
    /// as one write.
    fn write(self, blocks: &File) -> Vec<(String, u64)> {
        use std::os::unix::fs::FileExt;
        let path = |p: usize| format!("{}/{}", self.dir, self.parts[p].0);
        // (Each piece's part, and its place there.)
        let mut at = 0u64;
        let (mut moves, mut held): (Vec<Move>, Vec<(u32, u64, usize)>) = (Vec::new(), Vec::new());
        for (p, src) in &self.writes {
            let to = at - self.parts[*p].1;
            match src {
                Src::Blocks(from, len) => {
                    moves.push(Move { from: *from, len: *len as u32, part: *p as u32, to: to as u32 });
                    at += len;
                }
                Src::Mem(m) => {
                    held.push((*p as u32, to, *m));
                    at += self.mem[*m].len() as u64;
                }
            }
        }
        (0..self.parts.len()).into_par_iter().for_each(|p| {
            let end = self.parts.get(p + 1).map_or(at, |n| n.1);
            File::create(path(p)).and_then(|f| f.set_len(end - self.parts[p].1)).unwrap_or_else(|e| panic!("{}: {e}", path(p)));
        });
        let open = |p: u32| std::fs::OpenOptions::new().write(true).open(path(p as usize)).unwrap();
        held.par_chunk_by(|a, b| a.0 == b.0).for_each(|some| {
            let f = open(some[0].0);
            some.iter().for_each(|&(_, to, m)| f.write_all_at(&self.mem[m], to).unwrap());
        });
        moves.par_sort_unstable_by_key(|m| m.from);
        let (mut buf, mut freed) = (Vec::new(), 0u64);
        let mut left = &mut moves[..];
        while let Some(first) = left.first() {
            let start = first.from;
            let n = left.partition_point(|m| m.from + m.len as u64 <= start + WINDOW).max(1);
            let (some, rest) = left.split_at_mut(n);
            left = rest;
            let end = some[n - 1].from + some[n - 1].len as u64;
            buf.resize((end - start) as usize, 0);
            buf.par_chunks_mut(8 << 20).enumerate().for_each(|(i, b)| blocks.read_exact_at(b, start + (i as u64 * (8 << 20))).unwrap());
            some.par_sort_unstable_by_key(|m| (m.part, m.to));
            some.par_chunk_by(|a, b| a.part == b.part).for_each_init(Vec::new, |run, some| {
                let f = open(some[0].part);
                for side_by_side in some.chunk_by(|a, b| a.to + a.len == b.to) {
                    run.clear();
                    side_by_side.iter().for_each(|m| run.extend_from_slice(&buf[(m.from - start) as usize..][..m.len as usize]));
                    f.write_all_at(run, side_by_side[0].to as u64).unwrap();
                }
            });
            punch(blocks, freed, end - freed);
            freed = end;
        }
        self.parts
    }
}
/// A block on its way from blocks.tmp to its part. (A part is at most part_max, or one block: u32.)
struct Move {
    from: u64,
    len: u32,
    part: u32,
    to: u32,
}
/// The disk's space under a file's bytes given back (they read as zeros after), if it can.
/// (Linux's alone: elsewhere, a macOS build for region cuts, kept.)
#[cfg(not(target_os = "linux"))]
pub fn punch(_f: &File, _at: u64, _len: u64) {}
#[cfg(target_os = "linux")]
pub fn punch(f: &File, at: u64, len: u64) {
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
    big: Box<str>,
    bytes: Vec<u8>,
    /// Its coarse twin (#1197, coarse_twin), packed, or empty.
    coarse: Vec<u8>,
    sum: Vec<u8>,
    /// The most its pois' size can be, as an area code.
    most: u32,
    /// The most its pois' popularity is ("@pop", #869).
    pop: u32,
    /// The longest any's line_length() can be, as an area code (#1267).
    long: u32,
    /// Small areas alone (Blocker cut).
    small: bool,
    /// Its records' tags, (key, value, records), of those whose first kind is its own (the
    /// tag index's, #730: tagindex.rs).
    tags: Vec<(String, u32, u32)>,
    /// Its records' metadata (meta.rs, with EDITS), and how many records.
    meta: Option<crate::meta::Block>,
    count: u32,
    meta_counts: crate::meta::Counts,
}
/// One unit's records (pass 2), in order, into each kind's blocks, encoded as they're made.
struct Blocker<'a> {
    o: &'a Opts,
    keys: Option<&'a HashSet<String>>,
    tags: bool,
    cur: FxHashMap<String, Vec<Line>>,
    /// Its blocks' records, and whether they're small areas alone.
    lists: Vec<(Vec<Line>, bool)>,
    /// Each kind's records so far in its cell (CELL_BITS), by type and ID: a record in
    /// several tiles comes from each (its copies whole, the same box: the same cell), and is
    /// kept once. (Before: 1.2% of Ontario's records twice or more, 3.4% of their bytes,
    /// each counted again by the tag index.)
    seen: FxHashMap<String, (u64, FxHashSet<(u8, u64)>)>,
}
impl Blocker<'_> {
    fn add(&mut self, mut x: Line) {
        if x.big.first() == Some(&LATER) {
            let (t, id) = crate::recbin::type_and_id(&x.rec);
            let bigs = LATER_BIGS.read().unwrap();
            let big = bigs.as_ref().and_then(|b| b.get(&(x.tile, t, id as i64))).unwrap_or_else(|| panic!("kinds: tile {}: no huge shape of {t} {id}", x.tile));
            x.big = serde_json::from_str(big).unwrap();
        }
        let bits = self.o.cell_bits;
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
        if !k.is_empty() && cell_of(x.m) != cell_of(k[0].m) {
            let list = std::mem::take(k);
            self.cut(list);
            self.cur.get_mut(&x.kind).unwrap().push(x);
            return;
        }
        k.push(x);
    }
    /// A kind's records in one cell, in blocks: where it's mostly small areas (SPLIT_M2, #1242),
    /// those apart from the rest, so that a map zoomed out, or area(shape) > n, reads past them
    /// by their blocks' most.
    fn cut(&mut self, list: Vec<Line>) {
        let block = self.o.block;
        // (most: 0.1% and 1 m2 over the area; 0 to 1, a point's.)
        let small = |x: &Line| x.most > 1.5 && x.most <= self.o.split_m2 * 1.001 + 1.0;
        let (mut few, mut all) = (0.0, 0.0);
        if self.o.split_m2 > 0.0 {
            for x in &list {
                all += x.weight as f64;
                few += if small(x) { x.weight as f64 } else { 0.0 };
            }
        }
        if few >= 2.0 * block && few >= all / 2.0 {
            let (a, b): (Vec<Line>, Vec<Line>) = list.into_iter().partition(|x| !small(x));
            self.blocks_of(a, false);
            self.blocks_of(b, true);
        } else {
            self.blocks_of(list, false);
        }
    }
    fn blocks_of(&mut self, all: Vec<Line>, small: bool) {
        let block = self.o.block;
        let (mut list, mut w) = (Vec::new(), 0.0);
        for x in all {
            w += x.weight as f64;
            // (Where the records say, past 3/4 of a block, at 2 at most: a record added
            // changes its block and the next, not every one after it in the cell, #432.)
            let ends = w >= 0.75 * block && (xxhash_rust::xxh32::xxh32(&x.rec, 0) as u64) * ((block / 4.0) as u64) < (x.rec.len() as u64) << 32;
            list.push(x);
            if w >= 2.0 * block || ends {
                self.lists.push((std::mem::take(&mut list), small));
                w = 0.0;
            }
        }
        if !list.is_empty() {
            self.lists.push((list, small));
        }
    }
    /// Its blocks, encoded on all cores (a big cell's too).
    fn finish(mut self) -> Vec<Made> {
        for list in std::mem::take(&mut self.cur).into_values().filter(|l| !l.is_empty()) {
            self.cut(list);
        }
        let (keys, cap, tags) = (self.keys, self.o.cap_block, self.tags);
        // (Every line's ends, of its cell's blocks, any kind's: a coarse twin keeps a point that's
        // one, #1197, so a line that ends on another, in another block, still meets it. By cell,
        // CELL_BITS, as blocks are: a unit is one or several, as SPLIT_BITS says.)
        let bits = self.o.cell_bits;
        let cell_of = |list: &Vec<Line>| list[0].m / 4u64.pow(16 - bits);
        let mut ends: FxHashMap<u64, FxHashSet<(u64, u64)>> = FxHashMap::default();
        for (c, e) in self.lists.par_iter().map(|(list, _)| (cell_of(list), line_ends(list.iter().filter_map(|x| crate::recbin::lines(&x.rec))))).collect::<Vec<_>>() {
            ends.entry(c).or_default().extend(e);
        }
        let water = &*WATER_ENDS.read().unwrap().clone().unwrap_or_default();
        let edits = Found::of(&self.lists);
        self.lists.into_par_iter().map(|(list, small)| { let e = &ends[&cell_of(&list)]; made(list, small, keys, cap, tags, e, water, &edits) }).collect()
    }
}
/// A unit's records' last edits (EDITS), by type and id: looked up all at once, so a block of the
/// edits table is read once a unit, not once for each of the copy's blocks with a record in it
/// (nearly once a record: a kind's in one place have ids from all over).
struct Found(Vec<crate::edits::Entry>);
impl Found {
    fn of(lists: &[(Vec<Line>, bool)]) -> Found {
        let (Some(e), Some(_)) = (crate::edits::edits(), META_FROM.get().copied().flatten()) else { return Found(Vec::new()) };
        let mut keys: Vec<(u8, u64)> = lists.par_iter().flat_map_iter(|(l, _)| l.iter().map(|x| crate::recbin::type_and_id(&x.rec))).collect();
        keys.par_sort_unstable();
        keys.dedup();
        Found(keys.par_chunks(1 << 14).flat_map_iter(|k| e.get_sorted(k).unwrap_or_else(|x| panic!("edits: {x}")).into_iter().flatten()).collect())
    }
    fn get(&self, k: &(u8, u64)) -> Option<crate::edits::Entry> {
        self.0.binary_search_by_key(k, |e| (e.t, e.id)).ok().map(|i| self.0[i])
    }
}
/// A block's tags for the tag index: (key, value's hash, records) each. Of its records'
/// (type and) tags.
fn counted<'a>(recs: impl Iterator<Item = (u8, Vec<(&'a str, Cow<'a, str>)>)>, kind: &str) -> Vec<(String, u32, u32)> {
    // (Each record's tags in one block of its: a kind's key's tag, leisure=park, in its own
    // kind's, so a tag's blocks are of its kind, in a run in the pack, #758; any other in
    // the one of its kinds with most of the tag's key, #1476 (Homes), so museum=* is in
    // tourism=museum's; the first in the pack's order, if they've as many.)
    // (A value as its hash, tagindex.rs's: values with one are one there.)
    let mut counted: FxHashMap<(&'a str, u32), u32> = FxHashMap::default();
    // (Its kind's key, by its place in COPY_KEYS, and its value; "~", none.)
    let own = kind.split_once('=').map(|(k, v)| (copy_key(k).unwrap(), v));
    // (Each key's place in the kinds' order, JS's of "key=value"s.)
    static PLACE: LazyLock<Vec<usize>> = LazyLock::new(|| {
        let mut at: Vec<usize> = (0..COPY_KEYS.len()).collect();
        at.sort_by(|&a, &b| js_cmp(&format!("{}=", COPY_KEYS[a]), &format!("{}=", COPY_KEYS[b])));
        let mut place = vec![0; at.len()];
        at.iter().enumerate().for_each(|(p, &i)| place[i] = p);
        place
    });
    let homes = HOMES.read().unwrap();
    let many = |k: &str, i: usize, v: &str| homes.as_ref().and_then(|h| h.get(&home_of(k, i, v))).copied().unwrap_or(1);
    for (t, tags) in recs {
        let of = || tags.iter().map(|(k, v)| (*k, &**v));
        let filed = filed_at(HELD.get(), theme_of_tags(t, of()), of());
        let home = |k: &str| match &filed[..] {
            [] => None,
            [one] => Some(one),
            more => more.iter().min_by_key(|f| (std::cmp::Reverse(many(k, f.0, &tags[f.1].1)), PLACE[f.0])),
        }.map(|&(i, at)| (i, &*tags[at].1));
        for (at, (k, v)) in tags.iter().enumerate() {
            // (Not the build's own, "@route", "@size": not in pois' tags, so not has_tag()'s.)
            if k.starts_with('@') {
                continue;
            }
            let here = match filed.iter().find(|f| f.1 == at) {
                Some(&(i, _)) => Some((i, &**v)) == own,
                None => home(k) == own,
            };
            if here {
                // (Its value folded, as the complete tag index's (tagix.rs fold): lower(), upper()
                // and like find it too.)
                *counted.entry((*k, crate::tagindex::murmur3(crate::tagix::fold(v).as_bytes(), 0))).or_default() += 1;
                // (A list key's each part too, under its "key~" (#874): has_tag(tags,
                // 'vending~cheese') reads the blocks of vending=cheese and of milk;cheese.)
                if let Some(&(_, parts_key)) = crate::tagindex::LIST_KEYS.iter().find(|(lk, _)| lk == k) {
                    for part in crate::tagindex::parts(v) {
                        *counted.entry((parts_key, crate::tagindex::murmur3(crate::tagix::fold(part).as_bytes(), 0))).or_default() += 1;
                    }
                }
            }
        }
    }
    counted.into_iter().map(|((k, h), n)| (k.to_string(), h, n)).collect()
}
/// A block's records, encoded (whole tag sets) and packed, and its summary.
/// A block's records, as its lines hold them.
fn records_of(list: &[Line]) -> Vec<Rec> {
    let mut bin = crate::recbin::MAGIC.to_vec();
    crate::recbin::uv(&mut bin, list.len() as u64);
    for x in list {
        bin.extend_from_slice(&x.rec);
    }
    crate::recbin::decode(&bin)
}
/// Where its records' lines end (each part's first and last point), as point_key has them.
fn line_ends(shapes: impl Iterator<Item = Geom>) -> FxHashSet<(u64, u64)> {
    let mut out = FxHashSet::default();
    for g in shapes {
        for l in twin_lines(&g) {
            if let (Some(a), Some(b)) = (l.first(), l.last()) {
                out.insert(point_key(a));
                out.insert(point_key(b));
            }
        }
    }
    out
}
fn point_key(p: &crate::geometry::Pt) -> (u64, u64) {
    (p[0].to_bits(), p[1].to_bits())
}
fn twin_lines(g: &Geom) -> Vec<&Vec<crate::geometry::Pt>> {
    match g {
        Geom::LineString(l) => vec![l],
        Geom::MultiLineString(ls) => ls.iter().collect(),
        _ => Vec::new(),
    }
}
fn made(list: Vec<Line>, small: bool, keys: Option<&HashSet<String>>, cap_block: usize, tags: bool, ends: &FxHashSet<(u64, u64)>, water: &crate::lossy::Ends, edits: &Found) -> Made {
    let bx = box_of(list.iter().map(|x| &x.bx));
    let mut big: Vec<Value> = list.iter().flat_map(|x| x.big.iter().cloned()).collect();
    outline_steps(&mut big);
    let big = big_text(&big);
    let kind = list[0].kind.clone();
    let most = crate::codec::area_code(list.iter().map(|x| x.most).fold(0.0, f64::max));
    let pop = list.iter().map(|x| x.pop).fold(0.0, f64::max) as u32;
    let long = crate::codec::area_code(list.iter().map(|x| x.long).fold(0.0, f64::max));
    let recs = records_of(&list);
    drop(list);
    let refs: Vec<&Rec> = recs.iter().collect();
    let tags = if tags { counted(recs.iter().map(|r| (r.t, r.tags.iter().map(|(k, v)| (k.as_str(), Cow::Borrowed(v.as_str()))).collect())), &kind) } else { Vec::new() };
    // (Whole tag sets, #738: key sets were smaller for a quarter of the blocks, by little.)
    let bytes = crate::pack::pack_with(&encode(&refs), crate::dicts::of("kinds"));
    // (Its twin with coarse lines, where that's worth reading in its place: a quarter smaller.)
    // (Not one of small areas alone: a map reads those zoomed in, whole.)
    let coarse = (!small).then(|| coarse_twin(&recs, crate::themed::coarse_tol(), ends, water)).flatten()
        .map(|c| crate::pack::pack_with(&encode(&c.iter().collect::<Vec<_>>()), crate::dicts::of("kinds")))
        .filter(|c| c.len() * 4 <= bytes.len() * 3)
        .unwrap_or_default();
    let mut head = head_of(&recs, keys, None);
    head.push('}');
    let mut sum = Vec::new();
    let head: Value = serde_json::from_str(&head).unwrap();
    enc_summary(&mut sum, &merged(&[&summary_of(&head, &head_columns(&head))], cap_block));
    // (Its records' last edits and versions, in their order: a coarse twin's are the same.)
    let mut meta_counts = crate::meta::Counts::default();
    let meta = match (crate::edits::edits(), META_FROM.get().copied().flatten()) {
        (Some(_), Some(from)) => {
            let found: Vec<Option<crate::edits::Entry>> = recs.iter().map(|r| edits.get(&(r.t, r.id as u64))).collect();
            Some(crate::meta::block(&found, from, &mut meta_counts))
        }
        _ => None,
    };
    Made { kind, bx, big, bytes, coarse, sum, most, pop, long, small, tags, meta, count: recs.len() as u32, meta_counts }
}

/// A block's records with coarse lines (#1197), for a map zoomed out to read in its place, as
/// a huge shape's coarse outline (themed.rs, #905): each line simplified within tol degrees,
/// keeping its ends, its junctions, the points it shares with another of the block's lines,
/// and where any line of its cell ends (`ends`, Blocker finish), so lines that met still meet
/// (js/map/core/joined.js). One made simpler gets "@length", its whole length (themed.rs
/// size_tag, #948). None: no line made simpler.
/// (water: where waterway ways end, kept on a waterway's lines, a way's or a relation's.)
/// An area's coarse outline: its rings within tol, those that come to nothing dropped; where
/// all of them do (a lake a few hundred metres across), its longest ring as coarse as it can
/// be and still be a ring, so not whole, as lossy::overview keeps a huge shape's.
fn area_outline(g: &Geom, tol: f64) -> Option<Geom> {
    type Ring = Vec<crate::geometry::Pt>;
    let ring = |l: &Ring, tol: f64| -> Option<Ring> {
        let keep = crate::lossy::kept(l, tol, |_| false);
        let out: Ring = l.iter().zip(&keep).filter(|(_, &k)| k).map(|(p, _)| *p).collect();
        (out.len() >= 4).then_some(out)
    };
    let one = |rs: &Vec<Ring>| -> Option<Vec<Ring>> {
        let outer = ring(rs.first()?, tol)?;
        Some(std::iter::once(outer).chain(rs[1..].iter().filter_map(|l| ring(l, tol))).collect())
    };
    let ps: Vec<&Vec<Ring>> = match g {
        Geom::Polygon(rs) => vec![rs],
        Geom::MultiPolygon(ps) => ps.iter().collect(),
        _ => return None,
    };
    let mut kept: Vec<Vec<Ring>> = ps.iter().filter_map(|p| one(p)).collect();
    if kept.is_empty() {
        let l = ps.iter().filter_map(|p| p.first()).max_by_key(|l| l.len())?;
        kept.push(vec![(1..12).find_map(|k| ring(l, tol / f64::from(1 << k)))?]);
    }
    Some(if matches!(g, Geom::Polygon(_)) { Geom::Polygon(kept.swap_remove(0)) } else { Geom::MultiPolygon(kept) })
}
static AREA_TWINS: LazyLock<bool> = LazyLock::new(|| std::env::var("AREA_TWINS").is_ok_and(|v| v == "1"));
fn coarse_twin(recs: &[Rec], tol: f64, ends: &FxHashSet<(u64, u64)>, water: &crate::lossy::Ends) -> Option<Vec<Rec>> {
    let lines = twin_lines;
    let bits = point_key;
    // (Points on two or more records' lines, the block's: its own once.)
    let mut seen: FxHashMap<(u64, u64), usize> = FxHashMap::default();
    let mut shared: FxHashSet<(u64, u64)> = FxHashSet::default();
    for (i, r) in recs.iter().enumerate() {
        for l in r.g.as_ref().map(|g| lines(g)).unwrap_or_default() {
            for p in l {
                let k = bits(p);
                match seen.get(&k) {
                    Some(&j) if j != i => {
                        shared.insert(k);
                    }
                    Some(_) => {}
                    None => {
                        seen.insert(k, i);
                    }
                }
            }
        }
    }
    let mut out = recs.to_vec();
    let mut simpler = false;
    for r in &mut out {
        let Some(g) = r.g.as_ref() else { continue };
        if *AREA_TWINS && matches!(g, Geom::Polygon(_) | Geom::MultiPolygon(_)) {
            // (An area's coarse outline, as a huge one's, #905, and its "@size".)
            let n = |g: &Geom| match g {
                Geom::Polygon(ls) => ls.iter().map(Vec::len).sum::<usize>(),
                Geom::MultiPolygon(ps) => ps.iter().flatten().map(Vec::len).sum(),
                _ => 0,
            };
            if let Some(new) = area_outline(g, tol).filter(|x| n(x) < n(g)) {
                let mut tags = std::mem::take(&mut r.tags);
                size_tag(&mut tags, Some(g));
                r.tags = tags;
                (r.g, r.sq, r.j) = (Some(new), None, None);
                simpler = true;
            }
            continue;
        }
        let (one, many) = match g {
            Geom::LineString(l) => (Some(l), None),
            Geom::MultiLineString(ls) => (None, Some(ls)),
            _ => continue,
        };
        // (A junction's index is its point's in the first line: kept.)
        let junction: FxHashSet<u32> = r.j.iter().flatten().copied().collect();
        let waterway = r.tags.iter().any(|(k, v)| k == "waterway" || (k == "type" && v == "waterway"));
        let keep_of = |l: &Vec<crate::geometry::Pt>, first: bool| crate::lossy::kept(l, tol, |k| shared.contains(&bits(&l[k])) || ends.contains(&bits(&l[k])) || (first && junction.contains(&(k as u32))) || (waterway && water.contains(&l[k])));
        let pick = |l: &Vec<crate::geometry::Pt>, keep: &[bool]| -> Vec<crate::geometry::Pt> { l.iter().zip(keep).filter(|(_, &k)| k).map(|(p, _)| *p).collect() };
        let new = match (one, many) {
            (Some(l), _) => Geom::LineString(pick(l, &keep_of(l, true))),
            (_, Some(ls)) => Geom::MultiLineString(ls.iter().enumerate().map(|(i, l)| pick(l, &keep_of(l, i == 0))).collect()),
            _ => unreachable!(),
        };
        let before: usize = lines(g).iter().map(|l| l.len()).sum();
        let after: usize = lines(&new).iter().map(|l| l.len()).sum();
        if after == before {
            continue;
        }
        simpler = true;
        let mut tags = std::mem::take(&mut r.tags);
        size_tag(&mut tags, Some(g));
        r.tags = tags;
        // (Its junctions' indexes were for that.)
        r.j = None;
        r.g = Some(new);
    }
    simpler.then_some(out)
}

/// A file's records, as pass 1 wrote them.
fn lines_of(f: &str, mut each: impl FnMut(Line, usize)) {
    let mut r = File::open(f).unwrap();
    while Lines::read(&mut r, &mut each) {}
}
/// A cell's records (its files'), sorted: or past cell_max, its quarters', in the curve's
/// order, each split again as it needs (their files named from `q`).
fn cell(list: Vec<String>, size: usize, bits: u32, cell_max: usize, q: &str, subs: &AtomicUsize, each: &mut dyn FnMut(Line)) {
    if bits < 16 && size > cell_max {
        let mut quarters: Vec<(String, File, Lines, usize)> = (0..4)
            .map(|i| {
                let f = format!("{q}.{i}");
                subs.fetch_add(1, Ordering::Relaxed);
                let file = File::create(&f).unwrap();
                (f, file, Lines::default(), 0)
            })
            .collect();
        for f in &list {
            lines_of(f, |l, n| {
                let q = &mut quarters[((l.m / 4u64.pow(16 - bits - 1)) % 4) as usize];
                q.2.add(&l, [&l.kind, "", ""], &l.big_json());
                q.3 += n;
                if q.2.len() > QUARTER {
                    std::mem::take(&mut q.2).write(&mut q.1, 1);
                }
            });
            std::fs::remove_file(f).unwrap();
        }
        for (f, mut file, held, n) in quarters {
            held.write(&mut file, 1);
            drop((file, held));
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
// 2.2 GB but 236 s at 512 MB; how much of blocks.tmp is held as
// the pack's written, as its buckets were; the rare keys' share of a theme, #752.)
const AHEAD: usize = 1536 << 20;
const WINDOW: u64 = 512 << 20;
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
    /// What's held on disk too, and the memory it was in let go: once there's no more to add.
    fn flush_all(&mut self) {
        for b in 0..BUCKETS as usize {
            self.flush(b);
            self.held[b] = Vec::new();
        }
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
        self.flush_all();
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
                let name = key_names[g[0].0 as usize].clone();
                // (A list key's parts, "key~": its key's records outside, #874.)
                let own = name.strip_suffix('~').unwrap_or(&name);
                keys.push(crate::tagindex::Key { outside: outside.get(own).copied().unwrap_or(0), name, rows: g.iter().map(|r| (r.1, r.2, r.3)).collect() });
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
    // (Progress in its log, as the build's: each pass's share done, and the time.)
    let started = std::time::Instant::now();
    let tmp = tmp_of(dir);
    let split_bits = split_bits();
    let jobs = (env_or("JOBS", std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64) as usize).max(1);
    let part_max = env_or("PART_MAX", 4e6) as u64;
    let keys = Some(query_keys(&crate::keys::checkout()));
    let cover_max = COVER_MAX;
    let read_index = |d: &str| -> Value { serde_json::from_str(&std::fs::read_to_string(format!("{d}/index.json")).unwrap_or_else(|e| panic!("{d}/index.json: {e}"))).unwrap() };
    let mut index = read_index(dir);
    if !matches!(index["format"].as_str(), Some("goblin-14" | "goblin-15" | "goblin-16" | "goblin-17")) {
        panic!("kinds: {dir}: format {}: goblin-14 to 16 only (#785)", index["format"]);
    }
    let Some(tiles) = index["tiles"].as_array().cloned() else { panic!("kinds: {dir}: its tiles in tiles.bin: list them in index.json") };
    META_FROM.get_or_init(|| crate::meta::from_index(&index));
    // (Which of the roads', buildings' and small points' kinds it holds too, #752.)
    let p = crate::Phase::start("covers and widen");
    let mut covers = covers_of(&index, cover_max);
    let mut widen = if widen_max() <= 0.0 { FxHashSet::default() } else { widen_of(dir, widen_max()) };
    // (The sidecar's tiles gone, DROP_TILES: what themed filed is all there is, so the copy holds what it
    // chose. It's as good: a key by the line is in or out, and the copy says which.)
    if crate::themed::dropped(src) {
        (covers, widen) = Early::chosen(&tmp).unwrap_or_else(|| panic!("kinds: {src}: its tiles are gone (DROP_TILES), and themed's records for the copy with them: build it again"));
    }
    for th in crate::themed::COVERABLE {
        let t = &index["kindKeys"][crate::themes::THEMES[th]];
        let total = t["total"].as_f64().unwrap_or(0.0);
        let held: f64 = covers[th].iter().map(|k| t["keys"][k.as_str()].as_f64().unwrap_or(0.0)).sum();
        if total > 0.0 {
            eprintln!("covers: {}: {} keys, at most {:.1}% of its weight ({}), {:.1}% in all", crate::themes::THEMES[th], covers[th].len(), 100.0 * cover_max, covers[th].join(" "), 100.0 * held / total);
        }
    }
    let _ = HELD.set(held_of(&covers));
    eprintln!("widen: {} keys, at most {:.0}% of their records outside the whole themes", widen.len(), 100.0 * widen_max());
    let pick = Pick { held: held_of(&covers), widen };
    p.done();
    let src_index = read_index(src);
    let ext = src_index["tileExt"].as_str().unwrap_or("json.zst").to_string();
    *WATER_ENDS.write().unwrap() = Some(std::sync::Arc::new(crate::themed::waterway_ends_of(src)));
    // (Its parts, as written or listed: js/goblin/parts.js.)
    let parts: Vec<(String, u64)> = match (index["parts"].as_array(), index["pack"].as_str()) {
        (Some(ps), _) => ps.iter().enumerate().map(|(i, p)| match p.as_u64() {
            Some(start) => (format!("tiles.{i}.pack"), start),
            None => (p["file"].as_str().unwrap().to_string(), p["start"].as_u64().unwrap()),
        }).collect(),
        (None, Some(pack)) => vec![(pack.to_string(), 0)],
        _ => panic!("kinds: a packed sidecar only"),
    };
    let tips: Vec<String> = tiles.iter().map(|t| { let mut s = String::new(); js_json(&mut s, &t["tip"]); s }).collect();
    let early = Early::take(&tmp, &made_by(&covers, &pick.widen, &tips));
    if early.is_none() {
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
    }
    let ctx = Ctx {
        src: src.into(),
        split_bits,
        tips,
        tiles,
        parts: crate::packparts::PackParts { list: parts.iter().map(|(f, s)| (format!("{dir}/{f}"), *s)).collect() },
    };

    // (Its records simplified as the packs' are.)
    assert_eq!(index["simplified"].as_f64(), crate::shared::metres(), "kinds: SIMPLIFY isn't what the packs were built with");
    // (The points shapes share too, which blocks' coarser twins keep.)
    crate::shared::open(src);
    let (cell_sizes, outside, homes) = early.map_or_else(|| {
        // Pass 1: each worker's records by cell.
        let next = AtomicUsize::new(0);
        let all = Filed::default();
        std::thread::scope(|scope| {
            for me in 0..jobs {
                let (ctx, next, ext, pick, tmp, all) = (&ctx, &next, &ext, &pick, &tmp, &all);
                scope.spawn(move || {
                    let mut f = Filing::new(pick, tmp, me, split_bits, all);
                    loop {
                        let k = next.fetch_add(1, Ordering::Relaxed);
                        if k >= ctx.tips.len() {
                            break;
                        }
                        split(ctx, ext, k, &mut f);
                        f.flush_full();
                        if k % 100 == 99 {
                            println!("split: {}/{} tiles; {}", k + 1, ctx.tips.len(), crate::clock(started.elapsed().as_secs_f64()));
                        }
                    }
                    f.done();
                });
            }
        });
        crate::shared::let_go();
        all.done()
    }, |got| {
        // (Done, by themed: but where the huge shapes are.)
        let p = crate::Phase::start("split: themed's; where its huge shapes are");
        let bigs = (0..ctx.tiles.len()).into_par_iter().flat_map_iter(|k| {
            bigs_of(&ctx, k).into_iter().map(move |((t, id), h)| {
                let mut json = String::new();
                js_json_list(&mut json, &fold_coarse(h).into_iter().map(Value::Array).collect::<Vec<_>>());
                ((k as u32, t, id), json.into_boxed_str())
            })
        }).collect();
        *LATER_BIGS.write().unwrap() = Some(bigs);
        p.done();
        got
    });
    *HOMES.write().unwrap() = Some(homes);
    let mut files: Vec<String> = std::fs::read_dir(&tmp).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    files.sort();
    eprintln!("split: {:.0} MB in {} cells, the most {:.0} MB", cell_sizes.values().sum::<usize>() as f64 / 1e6, cell_sizes.len(), cell_sizes.values().max().copied().unwrap_or(0) as f64 / 1e6);
    let f = Finish { tmp: &tmp, dir, split_bits, jobs, part_max, keys: &keys, covers: &covers, started };
    finish(&f, &mut index, cell_sizes, &outside, files);
}

/// As run() had them, for finish.
struct Finish<'a> {
    tmp: &'a str,
    dir: &'a str,
    split_bits: u32,
    jobs: usize,
    part_max: u64,
    keys: &'a Option<std::collections::HashSet<String>>,
    covers: &'a [Vec<String>; 7],
    started: std::time::Instant,
}

/// Pass 2 and the pack, of the copy: its kinds.json and its entry in
/// index.json, written.
fn finish(f: &Finish, index: &mut Value, cell_sizes: HashMap<u64, usize>, outside: &FxHashMap<String, u64>, files: Vec<String>) {
    let Finish { tmp, dir, split_bits, jobs, part_max, keys, covers, started } = *f;
    let o = options();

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
    let mut meta_counts = crate::meta::Counts::default();
    // The tag index's (#730): its tags, and each block's place, (unit, its block there) ->
    // (kind, its block there): numbered once the pack is written.
    let mut tags = Tags::new(format!("{tmp}-tags"));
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
        let meta_counts = &mut meta_counts;
        let mut made: Vec<Option<Vec<(String, [f64; 4], Box<str>, Done)>>> = (0..units.len()).map(|_| None).collect();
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
                    let mut b = Blocker { o, keys: keys.as_ref(), tags: true, cur: FxHashMap::default(), lists: Vec::new(), seen: FxHashMap::default() };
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
            let mut mf = BufWriter::new(File::create(format!("{tmp}/metas.tmp")).unwrap());
            let (mut at, mut sum_at, mut meta_at) = (0u64, 0u64, 0u64);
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
                            tags.add(u as u32, j as u32, m.tags);
                            f.write_all(&m.bytes).unwrap();
                            f.write_all(&m.coarse).unwrap();
                            sf.write_all(&m.sum).unwrap();
                            let (frame, newest, oldest) = m.meta.as_ref().map_or((&[][..], 0, 0), |b| (&b.frame[..], b.newest as u32, b.oldest as u32));
                            mf.write_all(frame).unwrap();
                            let mc = &mut *meta_counts;
                            (mc.records, mc.known, mc.exact) = (mc.records + m.meta_counts.records, mc.known + m.meta_counts.known, mc.exact + m.meta_counts.exact);
                            let d = Done { at, len: m.bytes.len() as u64, coarse: m.coarse.len() as u64, most: m.most, pop: m.pop, long: m.long, small: m.small, sum_at, sum_len: m.sum.len() as u32, meta_at, meta_len: frame.len() as u32, count: m.count, newest, oldest };
                            meta_at += frame.len() as u64;
                            at += (m.bytes.len() + m.coarse.len()) as u64;
                            sum_at += m.sum.len() as u64;
                            (m.kind, m.bx, m.big, d)
                        })
                        .collect(),
                );
            }
            f.flush().unwrap();
            sf.flush().unwrap();
            mf.flush().unwrap();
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
    tags.flush_all();
    // (What only the blocks wanted, let go: the planet's memory is at its most after them.)
    *LATER_BIGS.write().unwrap() = None;
    *HOMES.write().unwrap() = None;
    *WATER_ENDS.write().unwrap() = None;
    crate::edits::let_go();
    rayon::broadcast(|_| { crate::pack::let_go(); crate::meta::let_go(); });
    crate::give_back();
    let p = crate::Phase::start("kinds: trees and directories");
    let mut pack = Pack::new(dir, "kinds", part_max);
    let blocks = std::fs::OpenOptions::new().read(true).write(true).open(format!("{tmp}/blocks.tmp")).unwrap(); // (written to: its space given back as it is read)
    // (Mapped, not read: a summary, wherever it is, with no copy of it.)
    let sums = File::open(format!("{tmp}/sums.tmp")).unwrap();
    let sums = unsafe { memmap2::Mmap::map(&sums) }.unwrap();
    let summary = |d: &Done| dec_summary(&sums[d.sum_at as usize..][..d.sum_len as usize]);
    let mut order: Vec<usize> = (0..names.len()).collect();
    order.sort_by(|&a, &b| js_cmp(&names[a], &names[b]));
    let mut all: Vec<Ref> = Vec::new();
    // (The tag index's blocks, in the pack's order, and each's number by kind: [kind][its block].)
    let mut tag_blocks: Vec<crate::tagindex::Block> = Vec::new();
    let mut numbers: Vec<Vec<u32>> = vec![Vec::new(); names.len()];
    // (Every block, where it is in the pack, for the cuts' list: write_cut, #1060.)
    let mut cut_rows: Vec<CutRow> = Vec::with_capacity(done.iter().map(|d| d.len()).sum());
    // (Every block and coarse twin, where it is in the pack: its kind and its place there, for its
    // metadata's list, write_kmeta.)
    let mut kmeta: Vec<(u64, u32, u32)> = Vec::new();
    // (Each kind's tree on all cores, 256 kinds at a time; their directories held till
    // the pack is written, ~2% of it.)
    let tree = |k: usize| {
        let kind = &kinds[&names[k]];
        let mut stats = Stats::default();
        // (Each block's place; its summary, from sums.tmp, only as its piece is made.)
        // (Its blocks, then their coarse twins, #1197: each twin's place after them all.)
        let mut ats = Vec::with_capacity(kind.blocks.len());
        let mut at = 0u64;
        for d in &done[k] {
            ats.push(at);
            stats.blocks += 1;
            stats.block_bytes += d.len + d.coarse;
            stats.twins += (d.coarse > 0) as u64;
            stats.twin_bytes += d.coarse;
            at += d.len;
        }
        let twin_ats: Vec<u64> = done[k].iter().map(|d| { let a = at; at += d.coarse; a }).collect();
        let get = |i: usize| {
            let ((bx, big), d) = (&kind.blocks[i], &done[k][i]);
            Ref { bx: *bx, at: ats[i], len: d.len, sum: summary(d), level: 0, big, base: None, names: None, most: d.most, pop: d.pop, long: Some(d.long), small: d.small, coarse: (twin_ats[i], d.coarse) }
        };
        let mut dirs: Vec<Vec<u8>> = Vec::new();
        let mut dir_at = 0u64;
        let top = tree_of(ats.len(), get, &o, o.root, |b: &[u8]| { dirs.push(b.to_vec()); let a = dir_at; dir_at += b.len() as u64; a }, &mut stats);
        (top, dirs, stats)
    };
    for (c, chunk) in order.chunks(256).enumerate() {
        let trees: Vec<_> = chunk.par_iter().map(|&k| tree(k)).collect();
        for (j, (&k, (top, dirs, st))) in chunk.iter().zip(trees).enumerate() {
            let (i, kind) = (c * 256 + j, &kinds[&names[k]]);
            stats.blocks += st.blocks;
            stats.block_bytes += st.block_bytes;
            stats.twins += st.twins;
            stats.twin_bytes += st.twin_bytes;
            stats.dir_bytes += st.dir_bytes;
            let base = pack.offset;
            for seq in 0..kind.blocks.len() {
                let d = &done[k][seq];
                numbers[k].push(tag_blocks.len() as u32);
                let big = &kind.blocks[seq].1;
                tag_blocks.push(crate::tagindex::Block { at: pack.offset, len: d.len, big: big.to_string() });
                cut_rows.push(CutRow { at: pack.offset, twin: 0, kind: i as u32, seq: seq as u32 });
                kmeta.push((pack.offset, k as u32, seq as u32));
                pack.append_block(d.at, d.len);
            }
            // (Their coarse twins, after them, as tree placed them; each where its block's row says.)
            let rows = cut_rows.len() - kind.blocks.len();
            for seq in 0..kind.blocks.len() {
                let d = &done[k][seq];
                if d.coarse > 0 {
                    cut_rows[rows + seq].twin = pack.offset;
                    kmeta.push((pack.offset, k as u32, seq as u32));
                    pack.append_block(d.at + d.len, d.coarse);
                }
            }
            let dir_base = pack.offset;
            for b in dirs {
                pack.append(b);
            }
            for mut r in top {
                r.base = Some((base, dir_base));
                r.names = Some((i as u32, i as u32));
                all.push(r);
            }
        }
    }
    let top = tree_of(all.len(), |i| all[i].clone(), &o, o.top, |b: &[u8]| pack.append(b.to_vec()), &mut stats);
    // (Its refs' summaries: 13 KB a kind on a sample, and nothing after wants them.)
    drop(all);
    p.done();
    let p = crate::Phase::start("kinds: pack written");
    let parts = pack.write(&blocks);
    p.done();
    let cut = {
        let p = crate::Phase::start("kinds: the cuts' list");
        let block = |r: &CutRow| {
            let k = order[r.kind as usize];
            (&kinds[&names[k]].blocks[r.seq as usize], &done[k][r.seq as usize])
        };
        let full = |r: &CutRow| {
            let ((bx, big), d) = block(r);
            Ref { bx: *bx, at: r.at, len: d.len, sum: summary(d), level: 0, big, base: Some((0, 0)), names: Some((r.kind, r.kind)), most: d.most, pop: d.pop, long: Some(d.long), small: d.small, coarse: (r.twin, d.coarse) }
        };
        let m = write_cut(dir, env_or("PART_MAX", 8e6) as usize, cut_rows, |r| block(r).0.0, full);
        p.done();
        m
    };
    // (Before its temporary files go: metas.tmp.)
    let mut kmeta_entry = None;
    if let Some(from) = META_FROM.get().copied().flatten() {
        let p = crate::Phase::start("kinds: metadata");
        let metas = File::open(format!("{tmp}/metas.tmp")).unwrap();
        kmeta_entry = Some(write_kmeta(dir, &kmeta, &done, &metas, from));
        drop(metas);
        let _ = std::fs::remove_file(format!("{tmp}/metas.tmp"));
        let mc = meta_counts;
        println!("kinds meta: {} records, {} known ({:.2}%), {} to the second", mc.records, mc.known, 100.0 * mc.known as f64 / mc.records.max(1) as f64, mc.exact);
        p.done();
    }
    std::fs::remove_dir_all(&tmp).unwrap();
    let p = crate::Phase::start("kinds: kinds.json");
    // (Version 3: its kinds' names, #442.)
    let version = 3;
    let mut kj = format!("{{\"version\":{version},\"parts\":[{}],", parts.iter().map(|p| p.1.to_string()).collect::<Vec<_>>().join(","));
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
    tops_json(&mut kj, &top);
    std::fs::write(format!("{dir}/kinds.json"), &kj).unwrap();
    // index.json: as writeIndex writes it (parts named tiles.N.pack: their starts alone).
    let ix = index.as_object_mut().unwrap();
    if let Some(ps) = ix.get("parts").and_then(|p| p.as_array()) {
        if ps.iter().enumerate().all(|(i, p)| p.as_u64().is_some() || p["file"].as_str() == Some(&format!("tiles.{i}.pack"))) {
            let starts: Vec<Value> = ps.iter().map(|p| p.as_u64().map_or(p["start"].clone(), Value::from)).collect();
            ix.insert("parts".into(), Value::Array(starts));
        }
    }
    let mut entry = Map::new();
    if let Some(m) = kmeta_entry {
        entry.insert("meta".into(), m);
    }
    entry.insert("index".into(), "kinds.json".into());
    entry.insert("version".into(), version.into());
    entry.insert("cut".into(), cut);
    p.done();
    // (The blocks' lists and summaries: the tag index has its own of what it needs.)
    drop((kinds, done, sums));
    crate::give_back();
    let p = crate::Phase::start("tag index");
    let sections = tags.sections(&place, &numbers, &outside);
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
    if o.split_m2 > 0.0 {
        entry.insert("split".into(), serde_json::json!(o.split_m2));
    }
    ix.insert("kinds".into(), Value::Object(entry));
    let mut s = String::new();
    js_json(&mut s, &index);
    std::fs::write(format!("{dir}/index.json"), s).unwrap();
    let mb = |n: f64| format!("{:.2} MB", n / 1e6);
    println!("{} kinds, {} blocks, {} ({} coarse twins, {}); directories {}; kinds.json {} ({} compressed)", names.len(), stats.blocks, mb(stats.block_bytes as f64), stats.twins, mb(stats.twin_bytes as f64), mb(stats.dir_bytes as f64), mb(utf16_len(&kj) as f64), mb(crate::pack::pack(kj.as_bytes()).len() as f64));
}

/// The by-kind copy's metadata (meta.rs, #1171): each block's frame, in the pack's order, in
/// kmeta.N.bin (files of META_PART bytes or so, 128 MB; one: kmeta.bin; a coarse twin's the same
/// as its block's, not again); and a list of every block and twin, by where it is in the pack, in
/// kmeta.list.bin: pages of LIST_PAGE, each zstd of, for each, varints: its start in the pack (the
/// page's first: whole; after, from the one before), its frame's start in the files, as one
/// (whole), its frame's bytes (0: none of its records known), its records, and their newest and
/// oldest edit's day + 1 (0: none). kmeta.top.bin: zstd of varints, the pages' count, then each
/// one's first block's start and its bytes. Returns index.json's kinds.meta.
fn write_kmeta(dir: &str, blocks: &[(u64, u32, u32)], done: &[Vec<Done>], metas: &File, from: i64) -> Value {
    let part = env_or("META_PART", 128e6) as u64;
    // Each block's frame, once, in the pack's order (twins after their kind's blocks: had already),
    // and where it goes, by the block's kind and its place there.
    let mut frame_at: Vec<Vec<u64>> = done.iter().map(|d| vec![u64::MAX; d.len()]).collect();
    let (mut once, mut pos) = (Vec::with_capacity(blocks.len()), 0u64);
    for &(_, k, seq) in blocks {
        let (at, d) = (&mut frame_at[k as usize][seq as usize], &done[k as usize][seq as usize]);
        if *at == u64::MAX {
            *at = pos;
            pos += d.meta_len as u64;
            once.push(d);
        }
    }
    let (mut files, mut out, mut at, mut in_file) = (vec![("kmeta.0.bin".to_string(), 0u64)], BufWriter::new(File::create(format!("{dir}/kmeta.0.bin")).unwrap()), 0u64, 0u64);
    // (Read on every core, some at a time: the planet's millions are all over metas.tmp.)
    for some in once.chunks(1 << 18) {
        let read: Vec<Vec<u8>> = some.par_chunks(1 << 10).map(|ds| {
            let mut buf = vec![0; ds.iter().map(|d| d.meta_len as usize).sum()];
            let mut rest = &mut buf[..];
            for d in ds {
                let (b, after) = rest.split_at_mut(d.meta_len as usize);
                metas.read_exact_at(b, d.meta_at).unwrap();
                rest = after;
            }
            buf
        }).collect();
        for (ds, buf) in some.chunks(1 << 10).zip(read) {
            let mut b = &buf[..];
            for d in ds {
                let n = d.meta_len as u64;
                if in_file > 0 && in_file + n > part {
                    out.flush().unwrap();
                    let name = format!("kmeta.{}.bin", files.len());
                    out = BufWriter::new(File::create(format!("{dir}/{name}")).unwrap());
                    files.push((name, at));
                    in_file = 0;
                }
                let (frame, after) = b.split_at(n as usize);
                out.write_all(frame).unwrap();
                b = after;
                at += n;
                in_file += n;
            }
        }
    }
    out.flush().unwrap();
    drop(out);
    if files.len() == 1 {
        std::fs::rename(format!("{dir}/kmeta.0.bin"), format!("{dir}/kmeta.bin")).unwrap();
        files[0].0 = "kmeta.bin".into();
    }
    let list = blocks.iter().map(|&(start, k, seq)| {
        let d = &done[k as usize][seq as usize];
        crate::meta::Listed { start, at: frame_at[k as usize][seq as usize], len: d.meta_len as u64, count: d.count as usize, newest: d.newest as u64, oldest: d.oldest as u64 }
    }).collect();
    kmeta_list(dir, list, files, pos, &crate::edits::format_time(from))
}
/// Its list and top, of these blocks and twins (its frames in `files`, `bytes` in all): index.json's kinds.meta.
fn kmeta_list(dir: &str, mut list: Vec<crate::meta::Listed>, files: Vec<(String, u64)>, bytes: u64, from: &str) -> Value {
    const LIST_PAGE: usize = 4096;
    let put = crate::meta::put;
    list.sort_unstable_by_key(|b| b.start);
    let (mut pages, mut top) = (Vec::new(), Vec::new());
    let chunks: Vec<&[crate::meta::Listed]> = list.chunks(LIST_PAGE).collect();
    put(&mut top, chunks.len() as u64);
    let packed: Vec<Vec<u8>> = chunks.par_iter().map(|c| {
        let mut raw = Vec::new();
        let mut last = 0;
        for (i, d) in c.iter().enumerate() {
            for v in [if i == 0 { d.start } else { d.start - last }, d.at, d.len, d.count as u64, d.newest, d.oldest] {
                put(&mut raw, v);
            }
            last = d.start;
        }
        zstd::bulk::compress(&raw, 19).unwrap()
    }).collect();
    for (c, z) in chunks.iter().zip(packed) {
        put(&mut top, c[0].start);
        put(&mut top, z.len() as u64);
        pages.extend(z);
    }
    std::fs::write(format!("{dir}/kmeta.list.bin"), &pages).unwrap();
    std::fs::write(format!("{dir}/kmeta.top.bin"), zstd::bulk::compress(&top, 19).unwrap()).unwrap();
    println!("kinds meta: {:.2} MB of frames in {} files, a list of {} blocks {:.2} MB", bytes as f64 / 1e6, files.len(), list.len(), pages.len() as f64 / 1e6);
    serde_json::json!({
        "format": "kmeta-1",
        "from": from,
        "files": files.into_iter().map(|(file, start)| serde_json::json!({ "file": file, "start": start })).collect::<Vec<_>>(),
        "list": "kmeta.list.bin",
        "top": "kmeta.top.bin",
    })
}

// ---------- the cuts' list (#1060) ----------
// kinds.cut.N.bin: every block of the by-kind copy, for a region's cut (tools/furfle)
// to find the ones that meet it without walking each kind's tree (whose pieces' boxes are
// big: a city met 3,863 of its bottom pieces, 92 MB, and kept 0.2% of what they said). Its
// blocks' refs, as a bottom piece has them but each whole: at from 0, base [0, 0], names
// [kind, kind] (kinds.json's kinds). In order of size class (z, as a tile as wide as the
// block's box: the widest first), then place (curve, of its box's centre), in pieces of
// CUT_KB (64) of JSON, compressed as the pack's. The live site never reads it.
//   "GKC1", u32 n, then n of [f32 w, s, e, n (rounded out), u32 bytes], then the pieces.
// (u32s little-endian. A piece starts where the one before ends, the first after the list.)
// In parts, as relations.bin's (relindex.rs Parts), of at most PART_MAX (8 MB), the list in the
// first: index.json's kinds.cut.parts, each one's start. (Before, one file, kinds.cut.bin: the
// planet's, 714 MB, was once sent whole for a range, being over Cloudflare's 512 MB.)
struct CutRow {
    at: u64,
    /// (Its block's coarse twin's place, #1197, if it has one.)
    twin: u64,
    /// (Its kind's place in kinds.json, and its place among the kind's blocks.)
    kind: u32,
    seq: u32,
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
/// (bx: a row's block's box; full: its ref.)
fn write_cut<'a>(dir: &str, part_max: usize, mut rows: Vec<CutRow>, bx: impl Fn(&CutRow) -> [f64; 4] + Sync, full: impl Fn(&CutRow) -> Ref<'a> + Sync) -> Value {
    let cut_kb = env_or("CUT_KB", 64.0) * 1024.0;
    rows.par_sort_by_cached_key(|r| { let b = bx(r); (cut_class(&b), curve((b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0), r.at) });
    // (At 65,536 rows' JSON at a time, not 8,192, the planet's took 2 to 3 GB more here.)
    const CUT_ROWS: usize = 1 << 13;
    // (Cut by their JSON's size: some thousands of rows' made on every core, then the pieces
    // they fill; what's left, before the next.)
    let mut pieces: Vec<([f64; 4], Vec<u8>)> = Vec::new();
    let mut held: Vec<String> = Vec::new();
    let mut from = 0usize; // (the first held's row)
    for some in rows.chunks(CUT_ROWS) {
        held.par_extend(some.par_iter().map(|r| {
            let mut s = String::with_capacity(512);
            ref_json(&mut s, &full(r), true, false);
            s
        }));
        let (mut cuts, mut start, mut size) = (Vec::new(), 0usize, 0.0);
        for (i, j) in held.iter().enumerate() {
            size += (j.len() + 1) as f64;
            if size >= cut_kb {
                cuts.push(start..i + 1);
                (start, size) = (i + 1, 0.0);
            }
        }
        if from + held.len() == rows.len() && start < held.len() {
            cuts.push(start..held.len());
            start = held.len();
        }
        pieces.par_extend(cuts.into_par_iter().map(|c| {
            let boxes: Vec<[f64; 4]> = rows[from + c.start..from + c.end].iter().map(&bx).collect();
            (box_of(boxes.iter()), pack(format!("[{}]", held[c].join(",")).as_bytes()))
        }));
        held.drain(..start);
        from += start;
    }
    let mut list = b"GKC1".to_vec();
    list.extend((pieces.len() as u32).to_le_bytes());
    for (bx, bytes) in &pieces {
        for v in box32(bx) {
            list.extend(v.to_le_bytes());
        }
        list.extend((bytes.len() as u32).to_le_bytes());
    }
    let mut out = crate::relindex::Parts::new(dir, "kinds.cut", part_max);
    out.add(&list);
    for (_, bytes) in &pieces {
        out.add(bytes);
    }
    let (parts, total) = out.finish();
    println!("cuts' list: {} blocks in {} pieces, {} parts, {:.2} MB", rows.len(), pieces.len(), parts.len(), total as f64 / 1e6);
    serde_json::json!({ "parts": parts, "version": 2, "pieces": pieces.len(), "bytes": total })
}

// ---------- a region's cut's trees (#1060) ----------
// `goblin-rs kindscut CUT`: the by-kind copy's trees for a region's cut (tools/furfle),
// from the blocks of the build's it kept (kinds.cut.N.bin's entries: CUT/kinds.cut.in.json, { start, dictionaries,
// parts, kinds, keys, covers, entries }, their names [k, k] in its own kinds), made as the
// build's are (tree_of), their directories in one more part of the pack (CUT/kinds.N.pack, from
// start: past the build's), and CUT/kinds.json over them. The blocks stay where the build has
// them, so a query reads the same blocks the live site does.
// And their tag index (tagindex.rs), CUT/tags.N.bin, of those blocks alone, numbered in their
// order: every tag's, from the blocks read. What a key has outside the copy is the build's to say:
// its own index's root, CUT/tags.root.in; without it, no index. kinds.json's `tags`: as index.json's.
static CUT_POP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn summary_from(v: &Value) -> Summary<'_> {
    let a = v.as_array().expect("a summary");
    assert!(a.len() == 4, "kindscut: a block's summary, as compact_json writes it without rest");
    let mut cols: Vec<(&str, Vec<E>)> = a[2].as_object().unwrap().iter().map(|(k, es)| (k.as_str(), entries_of(es))).collect();
    for g in a[3].as_array().unwrap() {
        let es = entries_of(&g[1]);
        for k in g[0].as_array().unwrap() {
            cols.push((k.as_str().unwrap(), es.clone()));
        }
    }
    Summary(a[0].as_u64().unwrap() as u32, a[1].as_u64().unwrap() as u32, cols)
}
pub fn cut_run(dir: &str) {
    let o = options();
    let input: Value = serde_json::from_slice(&std::fs::read(format!("{dir}/kinds.cut.in.json")).unwrap()).unwrap();
    crate::dicts::of_cut(&input, dir);
    let start = input["start"].as_u64().unwrap();
    let names = input["kinds"].as_array().unwrap();
    let mut by_kind: Vec<Vec<Ref>> = vec![Vec::new(); names.len()];
    let num = |v: &Value| v.as_f64().unwrap();
    let entries = input["entries"].as_array().unwrap();
    let bigs: Vec<Box<str>> = entries.iter().map(|e| big_text(e[5].as_array().unwrap())).collect();
    for (e, big) in entries.iter().zip(&bigs) {
        let e = e.as_array().unwrap();
        if e.get(10).is_some_and(|v| v.is_number()) {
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
            big,
            base: None,
            names: None,
            most: e.get(9).and_then(|v| v.as_u64()).unwrap_or(0) as u32,
            pop: e.get(10).and_then(|v| v.as_u64()).unwrap_or(0) as u32,
            long: e.get(12).and_then(|v| v.as_u64()).map(|l| l as u32),
            small: e.get(13).and_then(|v| v.as_u64()) == Some(1),
            // (Its coarse twin, #1197: [at, bytes], where the cut copied it, as the build had it.)
            coarse: e.get(11).and_then(|v| Some((v[0].as_u64()?, v[1].as_u64()?))).unwrap_or((0, 0)),
        });
    }
    let build_root = std::fs::read(format!("{dir}/tags.root.in")).ok();
    let (tags, meta) = build_root.map(|b| cut_tags(dir, &input, &by_kind, &crate::tagindex::outside(&crate::pack::unpack(&b)))).unzip();
    // (Each kind's blocks in the build's order: where they are in its pack.)
    let mut part: Vec<u8> = Vec::new();
    let mut stats = Stats::default();
    let mut all: Vec<Ref> = Vec::new();
    for (k, mut refs) in by_kind.into_iter().enumerate() {
        if refs.is_empty() {
            continue;
        }
        refs.sort_by_key(|r| r.at);
        let top = tree_of(refs.len(), |i| refs[i].clone(), &o, o.root, |b: &[u8]| { let a = start + part.len() as u64; part.extend_from_slice(b); a }, &mut stats);
        for mut r in top {
            r.base = Some((0, 0));
            r.names = Some((k as u32, k as u32));
            all.push(r);
        }
    }
    let top = tree_of(all.len(), |i| all[i].clone(), &o, o.top, |b: &[u8]| { let a = start + part.len() as u64; part.extend_from_slice(b); a }, &mut stats);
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
    if let Some(m) = tags {
        kj.push_str(",\"tags\":");
        js_json(&mut kj, &Value::Object(m));
    }
    if let Some(m) = meta.flatten() {
        kj.push_str(",\"meta\":");
        js_json(&mut kj, &m);
    }
    kj.push(',');
    tops_json(&mut kj, &top);
    std::fs::write(format!("{dir}/kinds.json"), &kj).unwrap();
    println!("kindscut: {} kinds, their directories {:.2} MB, kinds.json {:.2} MB", names.len(), part.len() as f64 / 1e6, kj.len() as f64 / 1e6);
}

/// A cut's tag index, and its copy's metadata if its tiles have any (cutmeta.rs), as both are of
/// every record: their files written, and what index.json says of each.
fn cut_tags(dir: &str, input: &Value, by_kind: &[Vec<Ref>], outside: &FxHashMap<String, u64>) -> (Map<String, Value>, Option<Value>) {
    // (What the build's copy holds of each theme, as run says it: a record's kinds are by it.)
    let mut covers: [Vec<String>; 7] = Default::default();
    for (th, c) in covers.iter_mut().enumerate() {
        *c = input["covers"][crate::themes::THEMES[th]].as_array().map_or(Vec::new(), |l| l.iter().map(|k| k.as_str().unwrap().into()).collect());
    }
    let _ = HELD.set(held_of(&covers));
    let names = input["kinds"].as_array().unwrap();
    let mut blocks: Vec<(&Ref, &str)> = by_kind.iter().zip(names).flat_map(|(refs, n)| refs.iter().map(|r| (r, n.as_str().unwrap()))).collect();
    blocks.sort_unstable_by_key(|b| b.0.at);
    let starts: Vec<u64> = input["parts"].as_array().unwrap().iter().map(|p| p.as_u64().unwrap()).collect();
    let mut tags = Tags::new(format!("{dir}/tags.tmp"));
    let known = crate::cutmeta::Known::open(dir);
    let mut frames = known.as_ref().map(|_| (BufWriter::new(File::create(format!("{dir}/kmeta.bin")).unwrap()), 0u64, Vec::new()));
    let read = |at: u64, len: u64| {
        let i = starts.partition_point(|&s| s <= at) - 1;
        let (f, mut b) = (format!("{dir}/kinds.{i}.pack"), vec![0u8; len as usize]);
        File::open(&f).and_then(|h| h.read_exact_at(&mut b, at - starts[i])).unwrap_or_else(|e| panic!("{f}: {e}"));
        b
    };
    let ids = |t: &crate::tiledec::Tile| t.recs.iter().map(|r| (r.t, r.id)).collect::<Vec<_>>();
    // (Some at a time, each on every core: a block's bytes, unpacked, its records' tags.)
    for (c, some) in blocks.chunks(CUT_TAGS_AT_ONCE).enumerate() {
        let made: Vec<_> = some.par_iter().map(|(r, kind)| {
            let b = read(r.at, r.len);
            let tile = crate::tiledec::decode_as(&crate::pack::unpack(&b), &|_, _| true, false);
            let metas = known.as_ref().map(|known| {
                let (mine, (at, n)) = (ids(&tile), r.coarse);
                // (Its coarse twin has the same records in the same order, but trimmed each by its own shapes.)
                let twins = || {
                    let t = read(at, n);
                    let whole = [&b, &t].iter().all(|b| crate::trim::kept(b) == crate::trim::Kept::All);
                    (!whole).then(|| ids(&crate::tiledec::decode_as(&crate::pack::unpack(&t), &|_, _| true, false))).filter(|t| *t != mine)
                };
                let twin = if n > 0 { twins() } else { None };
                (known.block(&mine), mine.len(), twin.map(|t| (known.block(&t), t.len())))
            });
            (counted(tile.recs.iter().map(|r| (r.t, tile.tags(r).map(|(k, v)| (&tile.strings[k as usize], tile.text(v))).collect())), kind), metas)
        }).collect();
        for (i, (t, metas)) in made.into_iter().enumerate() {
            if let (Some((out, pos, list)), Some((m, count, twin))) = (&mut frames, metas) {
                let mut put = |m: crate::meta::Block, count: usize| {
                    out.write_all(&m.frame).unwrap();
                    *pos += m.frame.len() as u64;
                    crate::meta::Listed { start: 0, at: *pos - m.frame.len() as u64, len: m.frame.len() as u64, count, newest: m.newest, oldest: m.oldest }
                };
                let (r, mine) = (some[i].0, put(m, count));
                list.push(crate::meta::Listed { start: r.at, ..mine });
                if r.coarse.1 > 0 {
                    list.push(crate::meta::Listed { start: r.coarse.0, ..twin.map_or(mine, |(m, count)| put(m, count)) });
                }
            }
            tags.add(0, (c * CUT_TAGS_AT_ONCE + i) as u32, t);
        }
    }
    let n = blocks.len() as u32;
    let sections = tags.sections(&[(0..n).map(|i| (0, i)).collect()], &[(0..n).collect()], outside);
    let list: Vec<crate::tagindex::Block> = blocks.iter().map(|(r, _)| crate::tagindex::Block { at: r.at, len: r.len, big: r.big.to_string() }).collect();
    let keys = sections.len();
    let (parts, m) = crate::tagindex::encode(&list, sections, env_or("PART_MAX", 4e6) as usize);
    for (i, p) in parts.iter().enumerate() {
        std::fs::write(format!("{dir}/tags.{i}.bin"), p).unwrap();
    }
    println!("kindscut: tag index: {keys} keys, {n} blocks, {:.2} MB", parts.iter().map(|p| p.len()).sum::<usize>() as f64 / 1e6);
    let meta = frames.map(|(mut out, bytes, list)| {
        out.flush().unwrap();
        kmeta_list(dir, list, vec![("kmeta.bin".into(), 0)], bytes, &crate::edits::format_time(known.unwrap().from))
    });
    (m, meta)
}
const CUT_TAGS_AT_ONCE: usize = 4096;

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
        // (After a shape and its "o": the "o"'s.)
        let h = rows(json!([["r", 9, "g", 0, 10], ["r", 9, "o", 10, 20], ["r", 9, "c", 30, 5]]));
        assert_eq!(fold_coarse(h), rows(json!([["r", 9, "g", 0, 10], ["r", 9, "o", 10, 20, null, 5, 30]])));
        let mut list = vec![json!(["w", 5, "g", 100, 40, null, 7, 700]), json!(["w", 6, "g", 0, 40]), json!(["w", 7, "g", 9, 40, null, 5, 707]), json!(["w", 8, "g", 9, 40, null, 5, 20])];
        super::outline_steps(&mut list);
        assert_eq!(list, vec![json!(["w", 5, "g", 100, 40, null, 7, 700]), json!(["w", 6, "g", 0, 40]), json!(["w", 7, "g", 9, 40, null, 5, 0]), json!(["w", 8, "g", 9, 40, null, 5, -692])]);
    }
}

#[cfg(test)]
mod twin_tests {
    use super::{coarse_twin, most_length};
    use crate::codec::Rec;
    use crate::geometry::{geometry_length, Geom, Pt};
    fn way(id: i64, pts: Vec<Pt>, j: Option<Vec<u32>>) -> Rec {
        Rec { t: 1, id, tags: vec![("waterway".into(), "river".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(Geom::LineString(pts)), o: None, m: None, sq: None, pa: None, j }
    }
    fn line(r: &Rec) -> &Vec<Pt> {
        match r.g.as_ref() { Some(Geom::LineString(l)) => l, _ => panic!("a line") }
    }
    // (A river that wiggles within ~10 m of a straight line, 101 points, ~11 km.)
    fn wiggly() -> Vec<Pt> {
        (0..=100).map(|i| [i as f64 * 1e-3, if i % 2 == 0 { 0.0 } else { 1e-4 }]).collect()
    }
    #[test]
    fn a_records_longest_is_no_less_than_the_readers() {
        // (Steps of 0.1 to 30 m, which its cells make longer or shorter.)
        for k in 1..60 {
            let d = k as f64 * 1e-6 + (k % 7) as f64 * 1e-5;
            let l: Vec<Pt> = (0..200).map(|i| [-80.5 + i as f64 * d, 43.4 + ((i * 7919) % 13) as f64 * d * 0.7]).collect();
            let cells = |l: &[Pt]| -> Vec<Pt> { l.iter().map(|p| { let c = crate::geometry::cell(p); crate::geometry::from_cell(c.0, c.1) }).collect() };
            let along = |l: Vec<Pt>| geometry_length(&Geom::LineString(l));
            let mut r = way(1, l.clone(), None);
            assert!(most_length(&r) >= along(cells(&l)).max(along(l.clone())), "{k}");
            r.g = Some(Geom::MultiPolygon(vec![vec![l.clone(), l.clone()], vec![l.clone()]]));
            assert!(most_length(&r) >= 3.0 * along(cells(&l)), "{k}, round areas");
            r.g = Some(Geom::Point(l[0]));
            assert_eq!(most_length(&r), 0.0);
        }
    }
    #[test]
    fn a_wiggly_line_keeps_its_ends_and_says_its_whole_length() {
        let a = way(1, wiggly(), None);
        let whole = geometry_length(a.g.as_ref().unwrap());
        let twin = coarse_twin(&[a], 2.6e-3, &Default::default(), &Default::default()).expect("made simpler");
        let l = line(&twin[0]);
        assert!(l.len() < 5, "{} points", l.len());
        assert_eq!((l[0], l[l.len() - 1]), ([0.0, 0.0], [0.1, 0.0]));
        let length: f64 = twin[0].tags.iter().find(|(k, _)| k == "@length").unwrap().1.parse().unwrap();
        assert_eq!(length, whole.round());
    }
    #[test]
    fn a_point_another_line_shares_and_a_junction_stay() {
        let pts = wiggly();
        // (A tributary from the river's 51st point; the river's junction at its 31st.)
        let a = way(1, pts.clone(), Some(vec![0, 30, 100]));
        let b = way(2, vec![pts[50], [0.05, 0.05]], None);
        let twin = coarse_twin(&[a, b], 2.6e-3, &Default::default(), &Default::default()).unwrap();
        let l = line(&twin[0]);
        assert!(l.contains(&pts[50]) && l.contains(&pts[30]));
        // (The tributary, two points: as it was, no "@length".)
        assert_eq!(line(&twin[1]), &vec![pts[50], [0.05, 0.05]]);
        assert!(!twin[1].tags.iter().any(|(k, _)| k == "@length"));
    }
    #[test]
    fn a_block_with_nothing_to_simplify_has_no_twin() {
        assert!(coarse_twin(&[way(1, vec![[0.0, 0.0], [1.0, 1.0]], None)], 2.6e-3, &Default::default(), &Default::default()).is_none());
    }
    #[test]
    fn a_point_where_a_line_of_another_block_ends_stays() {
        let pts = wiggly();
        let ends = super::line_ends(way(2, vec![[0.05, 0.05], pts[70]], None).g.into_iter());
        let l = line(&coarse_twin(&[way(1, pts.clone(), None)], 2.6e-3, &ends, &Default::default()).unwrap()[0]).clone();
        assert!(l.contains(&pts[70]));
        assert!(l.len() < 6, "{} points", l.len());
    }
    #[test]
    fn a_waterways_point_where_any_waterway_ends_stays() {
        // (#1232: a tributary in another cell, its end on the river's 40th point.)
        let pts = wiggly();
        let water = crate::lossy::Ends::new(vec![crate::lossy::end_key(&pts[40])]);
        let l = line(&coarse_twin(&[way(1, pts.clone(), None)], 2.6e-3, &Default::default(), &water).unwrap()[0]).clone();
        assert!(l.contains(&pts[40]) && l.len() < 6, "{} points", l.len());
        // (A road's line: not.)
        let mut road = way(1, pts.clone(), None);
        road.tags = vec![("highway".into(), "residential".into())];
        assert!(!line(&coarse_twin(&[road], 2.6e-3, &Default::default(), &water).unwrap()[0]).contains(&pts[40]));
    }
}

#[cfg(test)]
mod pack_tests {
    use super::*;
    use std::os::unix::fs::FileExt;
    /// Blocks of some kinds, as blocks.tmp has them (cells in turn, each with some of the kinds) and
    /// as the pack does (kinds in turn, each then a held piece): every byte is where offset said.
    pub fn lay(dir: &str, kinds: usize, cells: usize, len: impl Fn(usize) -> usize, part_max: u64) -> (Pack, File, Vec<(u64, Vec<u8>)>) {
        let _ = std::fs::remove_dir_all(dir);
        std::fs::create_dir_all(dir).unwrap();
        let mut f = BufWriter::new(File::create(format!("{dir}/blocks.tmp")).unwrap());
        let mut at = 0u64;
        let mut by_kind: Vec<Vec<(u64, usize)>> = vec![Vec::new(); kinds];
        for i in 0..kinds * cells {
            if i % 3 != 1 {
                let n = len(i);
                f.write_all(&vec![i as u8; n]).unwrap();
                by_kind[i % kinds].push((at, n));
                at += n as u64;
            }
        }
        f.flush().unwrap();
        let (mut pack, mut want) = (Pack::new(dir, "k", part_max), Vec::new());
        let read = File::open(format!("{dir}/blocks.tmp")).unwrap();
        for (k, l) in by_kind.iter().enumerate() {
            for &(from, n) in l {
                let to = pack.append_block(from, n as u64);
                if kinds * cells < 10_000 {
                    let mut b = vec![0; n];
                    read.read_exact_at(&mut b, from).unwrap();
                    want.push((to, b));
                }
            }
            let dir = vec![k as u8 ^ 0x55; k % 90];
            want.push((pack.append(dir.clone()), dir));
        }
        let f = std::fs::OpenOptions::new().read(true).write(true).open(format!("{dir}/blocks.tmp")).unwrap();
        (pack, f, want)
    }
    #[test]
    fn each_block_goes_to_its_place() {
        let dir = std::env::temp_dir().join(format!("pack-{}", std::process::id()));
        let dir = dir.to_str().unwrap();
        // (Parts of a few blocks, some of one bigger than a part.)
        let (pack, f, want) = lay(dir, 40, 60, |i| if i % 97 == 0 { 5000 } else { i * 31 % 700 }, 3000);
        let end = pack.offset;
        let parts = pack.write(&f);
        let read: Vec<(u64, Vec<u8>)> = parts.iter().map(|(n, at)| (*at, std::fs::read(format!("{dir}/{n}")).unwrap())).collect();
        assert!(parts.len() > 100);
        assert_eq!(read.iter().map(|r| r.1.len() as u64).sum::<u64>(), end);
        for (at, b) in want.into_iter().filter(|w| !w.1.is_empty()) {
            let (start, part) = &read[read.partition_point(|r| r.0 <= at) - 1];
            assert_eq!(part[(at - start) as usize..][..b.len()], b);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod area_outlines {
    use super::{area_outline, Geom};
    fn ring(x: f64, r: f64, n: usize) -> Vec<[f64; 2]> {
        (0..=n).map(|i| { let a = (i % n) as f64 / n as f64 * std::f64::consts::TAU; [x + r * a.cos(), r * a.sin()] }).collect()
    }
    #[test]
    fn small_areas_keep_a_few_points() {
        let n = |g: &Geom| match g { Geom::Polygon(rs) => rs.iter().map(Vec::len).collect::<Vec<_>>(), Geom::MultiPolygon(ps) => ps.iter().flatten().map(Vec::len).collect(), _ => panic!() };
        // (200 m across, the error 290 m: a few points, not its 200.)
        let pond = area_outline(&Geom::Polygon(vec![ring(0.0, 0.001, 200)]), 0.0026).unwrap();
        assert!((4..12).contains(&n(&pond)[0]), "{:?}", n(&pond));
        // A lake 20 km across, a pond's island in it and an islet beside: the lake's ring alone.
        let lake = area_outline(&Geom::MultiPolygon(vec![vec![ring(0.0, 0.1, 400), ring(0.0, 0.0005, 20)], vec![ring(0.3, 0.0005, 20)]]), 0.0026).unwrap();
        assert_eq!(n(&lake).len(), 1);
        assert!(n(&lake)[0] < 60);
    }
}
