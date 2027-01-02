// SPDX-License-Identifier: AGPL-3.0-only
// A name index for a themed goblin sidecar (goblin-rs themed's packs), for pins
// (js/goblin/names.js reads it, #334): what's called something, or numbered something,
// and where, without reading any tile.
//   goblin-rs names SIDECAR_DIR OUTDIR
// Tables, each a file (or parts of one) of sorted keys in zstd blocks of about 8 KB (raw;
// where a block ends: block_ends), with no dictionary, and pages listing the blocks, and
// above as many pages, lists of them (OUTDIR/index.json has the top list):
//   names  each name from each of its words on ("egg fountain", "fountain"): a prefix
//          of any word of a name finds it. Japanese and Chinese, written without spaces,
//          split into words by Intl.Segmenter (only here: a query is a prefix).
//          A route (a relation's, "show the ixpress"), as a line: never a pin (#406).
//          A line's pieces of one name (a street's ways), side by side: one row. A later
//          word on so many names no search reads them all (NAMED_BLOCKS: "road",
//          "park"): not a key of this table (the local table's, still).
//   local  the names of places pins suggest, by z10 cell first: all of a town's.
//   cross  with CROSSINGS (goblin-rs crossings' file, #350), where two streets meet: both
//          names, each way round ("king street north|university avenue east", and
//          "university avenue east|king street north": #575, index.json's cross both).
//   and those below (addresses, towns, tiers, areas).
// Built area by area (AREAS: tools/goblin/areas.mjs's, #346; else one, the world): every
// key starts with its area's id ("0a~": js/goblin/names.js areaKey), a row in the area its
// point is in, an area's rows side by side, each with its own lone words.
// A row: its key, then tab-separated fields (js/goblin/names.js FIELDS); in a block,
// a key is written as the characters it shares with the one before, then the rest, and the
// fields as encode_row writes them (fewer bytes, read back the same). A block's text is
// written by columns (names-10, #1152: blockcols.rs).
// Its environment: AREAS=areas.json (tools/goblin/areas.mjs), AREAS_ONLY=3,10 (of them,
// only these, by their place in the list), BBOX=west,south,east,north (only the tiles that
// touch it; a place's cut, tools/furfle, several, by ";": those that touch
// one, of the cut's own, its index's region.tiles), CROSSINGS=crossings.tsv (or tiles: found in the tiles,
// a cut's), JOBS, PART_MAX=bytes (a table's file in parts of at
// most this, default 4e6: Cloudflare's cache, missing a range, reads its file from the start
// up to it, #339), PAGE=n (entries a list holds; fewer, to test lists of lists), QRANK.
// The browser's functions it uses (norm, nameKeys, placeScore, ...) are copied here as
// they are there, to the bit: test/goblin-probe.test.mjs holds them to the browser's (#491).
// Besides those three:
// - An addresses table: every address, under its z10 cell and its street ("10/284/373|dekay
//   street"): a row per street, as written, city and town there, with its house numbers, so
//   each is said once for all of them. Its fields: the street (if not as the key says it),
//   the city, the numbers' kinds ("building=house", as a name's, else an entrance's; "":
//   none): one if they're all alike, else each one's, \x01 between; the town's id; and the
//   numbers, each with its place from the cell's corner and its thing's id
//   ("35,120,-40,w1a2b 37,…"), as tagged ("54-56"), but a space in one is \x01 and a comma
//   \x02. (Before, three tables of a row an address: by cell and number, by street, and the
//   planet's by number, six times the bytes.)
// - A towns table: the places called city, town, village or hamlet (a node each), keyed by
//   their ids (base 36, all as wide: in that order), with name, place, point, region and
//   country (#561: the administrative boundaries of admin_level 4 and 2 its point is in, the
//   smallest of each; else the nearest within ADMIN_NEAR_M, for a town on a coast or an
//   island the outline, simplified to ADMIN_TOL_M, misses; "": none), each by its name:en, else
//   its name; and every
//   other table's row, as written, a field more: its town's id ("": none within FAR_M),
//   without the key's leading zeros ("2gq7" for the key "02gq7": a reader pads it). A
//   town's area: the smallest administrative boundary of its name round it (no bigger than
//   its place's CAP_KM2: not a province of the same name). A row's town: the smallest
//   town's area it's in; else (outside every one: a township's farms) the town it's
//   nearest as a share of how far that town's name reaches (reach: a city's 20 km, a
//   hamlet's 1.5 km), else the nearest. Its id: from its place and its OSM ID
//   (town_number, #1084), so a town added or deleted leaves the others', and their rows, as
//   they were; a town's neighbours' rows are near its own. What a suggestion says of it (in, near, how
//   far) is the reader's to work out.
// - A tiers table in place of the top table: for each map cell at TIER_ZOOMS (z2, a
//   quarter of the planet, to z12, a town) and the start of a name's key (TIER_LETTERS of
//   it: more for a bigger cell, "wien " at z2), the likeliest 8 places, at most 3 of a name,
//   by how well known (place_score and QRank); in a big cell, only those known well enough
//   (tier_rank). Keyed by the cell two zooms up, then the
//   start, then the cell ("4/1/2|wien |6/4/9|wien hauptbahnhof"... as "parent|start|cell",
//   the row's own key after a tab as ever), so that a cell's 16 children's rows for a start
//   are side by side: one read for a place's neighbours, and at z2 (under "0/0/0") the
//   planet's. Every area's as one table, its keys with no area's: each
//   area's 8 kept in a file of OUTDIR/tiers.tmp, then the planet's 8 of theirs. Of a z10 or
//   z12 cell, only the groups of a start the local table has too many of in its z10 cell to
//   read (local_overflow): the reader reads those zooms' only then (js/map/core/namesearch.js
//   like), so the rest were 70% of the table and never read.
// - An areas table, with areas (#1484): every key of the names table, without its area's start,
//   and the areas it's in, as a mask of their places in index.json's areas, in hex
//   ("tim hortons\t3f"). So a name looked up with no box, or one that touches many areas,
//   reads only the areas that have it: before, a block of every area's, even for no matches.
//   Every area's as one table: each area's keys kept in a file of OUTDIR/areas.tmp, then
//   merged. (At most 64 areas: with more, none.)
// - QRANK=qrank.db (hikeratlas/qrank's SQLite copy: a table qrank(id, qrank)), or Wikimedia's
//   "Entity,QRank" CSV, gzipped or not (needed: QRANK=none for none): a name row's flags also say how well known its place is (its own
//   wikidata's QRank, in tenths of a power of ten: flags >> 2, 0 if none): bits 1 and 2 as
//   before, so a reader that tests only those reads them as it did.
// For names in Japanese or Chinese, node: their words as Intl.Segmenter finds them (ICU4X's
// segmenter splits 7% of them otherwise), a node process per thread, each name asked for once a pass,
// in batches (a round trip each was most of node's time, #809).

use crate::jsmath;
use crate::json;
use crate::themes::{js_cmp, norm};
use crate::tiledec::{self, Geom, Rec, Tile};
use rayon::prelude::*;
use regex::Regex;
use rustc_hash::{FxHashMap, FxHashSet};
use std::borrow::Cow;
use std::cmp::Ordering;
use std::fmt::Write as _;
use std::io::{BufRead, Read, Write};
use std::io::BufReader;
use std::sync::{Arc, LazyLock, OnceLock};
use std::time::Instant;

type Pt = [f64; 2];
const PI: f64 = std::f64::consts::PI;

// js/goblin/names.js's. NAMED_BLOCKS, LOCAL_BLOCKS: in its BLOCK_UNIT's blocks (names-8's,
// about 8 KB), as the reader counts them (blocksFor): names-9's blocks, BLOCK, are 4 of them.
const NAMED_BLOCKS: usize = 256;
const BLOCK_UNIT: usize = 8000;
const BLOCK_UNIT_MIN: usize = 6000;
const BLOCK: usize = 32000;
const PAGE_DEFAULT: usize = 1024;
const TOP_ZOOMS: [u32; 3] = [8, 10, 12];
// (The top rows' groups keep a cell's x and y in 14 bits each.)
const _: () = assert!(TOP_ZOOMS[0] <= 14 && TOP_ZOOMS[1] <= 14 && TOP_ZOOMS[2] <= 14);
const LOCAL_ZOOM: u32 = 10;
// The tiers table's zooms; how much of a key starts a group at each (more for a bigger cell,
// so that one of the planet's best few for "wien " is Vienna's main station); and how well
// known a place must be to be in a group at each (its QRank, flags >> 2: 45, about 30,000
// views a year, at z2; CN Tower's 58, Parliament Hill's 49, Elora's 48; none from z8 on),
// so that a big cell's groups aren't every rare name's that nothing else starts so.
const TIER_ZOOMS: [u32; 6] = [2, 4, 6, 8, 10, 12];
const fn tier_letters(z: u32) -> usize {
    if z <= 4 { 5 } else if z <= 6 { 4 } else { 3 }
}
const fn tier_rank(z: u32) -> u32 {
    match z { 2 => 45, 4 => 40, 6 => 35, _ => 0 }
}
const TIER_KEEP: usize = 8;
// js/map/core/namesearch.js's LOCAL_BLOCKS: the most blocks the reader reads of a local cell for
// what's typed, before it turns to the tiers. A start of a cell with more of the local table's
// rows than this (characters of them as written out: as many as their blocks hold, or more) may
// be one: a few blocks short (a search's first and last are part ones, and a part's last can
// be short too), halved again to be safe.
const LOCAL_BLOCKS: usize = 24;
const TIER_LOCAL_CHARS: usize = (LOCAL_BLOCKS - 4) * BLOCK_UNIT_MIN / 2;
// (The zooms whose groups that leaves out: the local table's and the finest, two up, whose
// cells' parent is a local cell; their groups' starts as long as local_overflow's.)
const LOCAL_START: usize = 3;
const _: () = assert!(TIER_ZOOMS[4] == LOCAL_ZOOM && TIER_ZOOMS[5] == LOCAL_ZOOM + 2);
const _: () = assert!(tier_letters(LOCAL_ZOOM) == LOCAL_START && tier_letters(LOCAL_ZOOM + 2) == LOCAL_START);
const TIER_SAME_NAME: usize = 3;
/// What a name's or address's thing is, "key=value" (#906): its first tag of osm_summary's
/// keys (crate::kinds's, js/goblin/kinds.js KEYS, as the SQL page's osm_summary(tags)), else
/// a route master's route_master (a bus line's name: "show the ixpress"); "" if none.
fn kind_of(tile: &Tile, r: &Rec) -> String {
    // (Its first of the keys, by their order: its tags' looked up, not each key looked for.)
    static AT: LazyLock<FxHashMap<&str, usize>> = LazyLock::new(|| crate::kinds::KIND_KEYS.iter().chain(&["route_master"]).enumerate().map(|(i, k)| (*k, i)).collect());
    tile.tags(r).filter_map(|(k, _)| { let k = &tile.strings[k as usize]; AT.get(k).map(|&i| (i, k)) }).min().and_then(|(_, k)| tile.get(r, k).map(|v| format!("{k}={}", clean(&v)))).unwrap_or_default()
}
const NAMES: [&str; 7] = ["name", "alt_name", "loc_name", "short_name", "official_name", "old_name", "brand"];
/// An airport's codes (#1325): each a name of it too, its tag after NAMES' (names.js
/// NAME_TAGS). Only an aerodrome's, and only as a code is written ("YYZ", "CYYZ", "2OH9"):
/// pins.js nameSuggestions finds it only as all that's typed, after names.
const CODES: [&str; 3] = ["iata", "icao", "faa"];
fn is_code(v: &str) -> bool {
    (3..=4).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}
const KEYS: char = '\u{1}';
// A row's point, x and y: its cell of the map's data's grid (geometry.rs cell, ~0.6 m at
// the equator; js/goblin/codec.js toCell), as the tiles have it, not rounded again (#805).
// (NEAR, SPAN, and dedupe's squares: in 1e-5°, as the rows' points were, worked out from
// the cells.) SQL's pois by a name and a box read rows within these of it, for those they stand
// for (sql-rs named.rs STANDS_WITHIN, #1331): a change to SPAN or dedupe's 300 is one there too.
const NEAR: i64 = 200;
const SPAN: i64 = 2000;
/// A row's x and y as whole 1e-5°.
fn e5(x: i64, y: i64) -> (i64, i64) {
    (jsmath::round(lon_u(x) * 1e5) as i64, jsmath::round(lat_u(y) * 1e5) as i64)
}
/// A point's cell, as a row's x and y.
fn to_u(lon: f64, lat: f64) -> (i64, i64) {
    crate::geometry::cell(&[lon, lat])
}
/// A row's x's longitude, and y's latitude.
fn lon_u(x: i64) -> f64 {
    crate::geometry::from_cell(x, 0)[0]
}
fn lat_u(y: i64) -> f64 {
    crate::geometry::from_cell(0, y)[1]
}
const GRID: f64 = 0.002;
// (6: on names-10's blocks, 4% bigger than at 15, for a sixth of its time: at 15 names took half as
// long again, #1240. Nothing between is worth it: 9 to 13 are within 1.5% of 6, 14 as slow as 15.)
const LEVEL: i32 = 6;

// ---------- JS's string semantics ----------

/// JS's WhiteSpace and LineTerminator (trim, \s).
fn js_ws(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}
fn js_trim(s: &str) -> &str {
    s.trim_matches(js_ws)
}
/// names.mjs clean: tabs and newlines as a space, trimmed.
fn clean(v: &str) -> String {
    let mut out = String::with_capacity(v.len());
    let mut run = false;
    for c in v.chars() {
        if matches!(c, '\t' | '\n' | '\r') {
            if !run {
                out.push(' ');
            }
            run = true;
        } else {
            out.push(c);
            run = false;
        }
    }
    js_trim(&out).to_string()
}
fn utf16_len(s: &str) -> usize {
    // (A character's bytes but its continuations, and one more past U+FFFF: quick, a byte at a time.)
    s.bytes().map(|b| (b & 0xc0 != 0x80) as usize + (b >= 0xf0) as usize).sum()
}
/// JS's string order (UTF-16 code units), quickly: UTF-8's byte order but where one is in
/// U+E000–U+FFFF and the other past U+FFFF.
fn cmp16(a: &str, b: &str) -> Ordering {
    let (x, y) = (a.as_bytes(), b.as_bytes());
    let n = x.len().min(y.len());
    let mut i = 0;
    while i < n && x[i] == y[i] {
        i += 1;
    }
    if i == n {
        return x.len().cmp(&y.len());
    }
    let (c, d) = (x[i], y[i]);
    // (A difference in a continuation byte: the same lead byte, so the same kind.)
    if (c >= 0xee && d >= 0xee) && ((c >= 0xf0) != (d >= 0xf0)) && c & 0xc0 == 0xc0 && d & 0xc0 == 0xc0 {
        return if c >= 0xf0 { Ordering::Less } else { Ordering::Greater };
    }
    c.cmp(&d)
}

// ---------- js/goblin/names.js ----------

static CJK: LazyLock<Regex> = LazyLock::new(|| Regex::new("[\u{3040}-\u{30ff}\u{3400}-\u{9fff}\u{f900}-\u{faff}\u{ac00}-\u{d7af}]").unwrap());

/// nameKeys: from each word on, and from each after an apostrophe (#1438); text with CJK in it, from each word Intl.Segmenter finds.
fn name_keys(v: &str) -> Vec<String> {
    let t = norm(v);
    if t.is_empty() {
        return Vec::new();
    }
    if !t.is_ascii() && CJK.is_match(&t) {
        return segment(&t);
    }
    let mut out = by_spaces(&t);
    out.extend(crate::words::after_apostrophes(v).map(norm));
    out
}
/// From each word on, by its spaces. (Each shorter than the one before: none twice.)
fn by_spaces(t: &str) -> Vec<String> {
    std::iter::once(0).chain(t.match_indices(' ').map(|(i, _)| i + 1)).map(|i| t[i..].to_string()).collect()
}

// Intl.Segmenter("ja"), as names.js uses it: a node process per thread, a line each way. With
// no node (furfle cut's, #1307), CJK names' words are by their spaces alone, as other names':
// the name index has fewer of their keys than the live one (said once, and counted).
const SEGMENTER: &str = r#"const seg = new Intl.Segmenter("ja", { granularity: "word" });
require("readline").createInterface({ input: process.stdin }).on("line", (t) => {
  const out = new Set();
  for (const g of seg.segment(t)) if (g.isWordLike) out.add(t.slice(g.index).trim());
  process.stdout.write([...out].join("\t") + "\n");
});"#;
struct Segmenter {
    _child: std::process::Child,
    to: std::process::ChildStdin,
    from: BufReader<std::process::ChildStdout>,
}
thread_local! {
    // (None inside: no node.)
    static SEG: std::cell::RefCell<Option<Option<Segmenter>>> = const { std::cell::RefCell::new(None) };
}
/// Why there's no node, once one couldn't be run.
static NO_NODE: OnceLock<String> = OnceLock::new();
/// The CJK names whose words were by their spaces, for want of node.
static BY_SPACES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
fn segmenter() -> Option<Segmenter> {
    if NO_NODE.get().is_some() {
        return None;
    }
    let node = std::env::var("NODE").unwrap_or_else(|_| "node".into());
    match std::process::Command::new(&node).args(["-e", SEGMENTER]).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn() {
        Ok(mut child) => {
            let to = child.stdin.take().unwrap();
            let from = BufReader::new(child.stdout.take().unwrap());
            Some(Segmenter { _child: child, to, from })
        }
        // (NAMES_WITHOUT_NODE=1, furfle cut's: on, by spaces; else, as the planet build's, a
        // failure: its index must be the browser's.)
        Err(e) if std::env::var("NAMES_WITHOUT_NODE").as_deref() != Ok("1") => fail(&format!("names: needs node ({node}), for Intl.Segmenter's words of Japanese and Chinese names: {e}")),
        Err(e) => {
            let _ = NO_NODE.set(format!("{node}: {e}"));
            None
        }
    }
}
pub fn thousands(n: usize) -> String {
    let d = n.to_string();
    d.as_bytes().rchunks(3).rev().map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join(",")
}
/// How many CJK names had their words by spaces alone, for want of node; and why.
pub fn by_spaces_alone() -> Option<(usize, String)> {
    NO_NODE.get().map(|why| (BY_SPACES.load(std::sync::atomic::Ordering::Relaxed), why.clone()))
}
fn seg_line(from: &mut BufReader<std::process::ChildStdout>) -> Vec<String> {
    let mut line = String::new();
    if from.read_line(&mut line).unwrap_or(0) == 0 {
        fail("names: node's segmenter stopped");
    }
    let line = line.strip_suffix('\n').unwrap_or(&line);
    if line.is_empty() { Vec::new() } else { line.split('\t').map(String::from).collect() }
}
/// segment's words of each of ts, in one go: all of them written while the answers are read
/// (a line each way, as segment's; each a round trip to node was most of its time, #809).
fn segment_all(ts: &[String]) -> Vec<Vec<String>> {
    SEG.with(|s| {
        let mut s = s.borrow_mut();
        let Some(seg) = s.get_or_insert_with(segmenter) else {
            BY_SPACES.fetch_add(ts.len(), std::sync::atomic::Ordering::Relaxed);
            return ts.iter().map(|t| by_spaces(t)).collect();
        };
        let (to, from) = (&mut seg.to, &mut seg.from);
        std::thread::scope(|sc| {
            sc.spawn(move || {
                let mut w = std::io::BufWriter::new(to);
                for t in ts {
                    writeln!(w, "{t}").unwrap_or_else(|e| fail(&format!("names: node's segmenter: {e}")));
                }
                w.flush().unwrap_or_else(|e| fail(&format!("names: node's segmenter: {e}")));
            });
            ts.iter().map(|_| seg_line(from)).collect()
        })
    })
}
fn segment(t: &str) -> Vec<String> {
    SEG.with(|s| {
        let mut s = s.borrow_mut();
        let Some(seg) = s.get_or_insert_with(segmenter) else {
            BY_SPACES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            return by_spaces(t);
        };
        writeln!(seg.to, "{t}").and_then(|_| seg.to.flush()).unwrap_or_else(|e| fail(&format!("names: node's segmenter: {e}")));
        seg_line(&mut seg.from)
    })
}
/// (A name a line in, its words out: to hold ICU's to node's.)
pub fn words() {
    for l in std::io::stdin().lines() {
        println!("{}", segment(&l.unwrap()).join("\t"));
    }
}
/// keyStreet: each word's first letter in capitals.
fn key_street(k: &str) -> String {
    let mut out = String::with_capacity(k.len());
    let mut at_start = true;
    for c in k.chars() {
        if at_start && !js_ws(c) {
            out.extend(c.to_uppercase());
        } else {
            out.push(c);
        }
        at_start = js_ws(c);
    }
    out
}

/// Whether a street is key_street(k), without making it.
fn is_key_street(street: &str, k: &str) -> bool {
    let mut s = street.chars();
    let mut at_start = true;
    for c in k.chars() {
        let same = if at_start && !js_ws(c) { c.to_uppercase().all(|u| s.next() == Some(u)) } else { s.next() == Some(c) };
        if !same {
            return false;
        }
        at_start = js_ws(c);
    }
    s.next().is_none()
}

/// cellCorner("z/x/y"): its west and south, as a row's x and y: whole cells, a map cell
/// (z ≤ 14) being 2^(26 - z) of them a side.
fn cell_corner(cell: &str) -> (i64, i64) {
    let mut it = cell.split('/').map(|v| v.parse::<i64>().unwrap());
    let (z, x, y) = (it.next().unwrap(), it.next().unwrap(), it.next().unwrap());
    let side = 1i64 << (26 - z);
    (x * side - (1 << 25), (1 << 25) - (y + 1) * side)
}

/// cellOf([lng, lat], zoom): "x/y".
fn cell_of(lng: f64, lat: f64, zoom: u32) -> String {
    let (x, y) = cell_xy(lng, lat, zoom);
    format!("{x}/{y}")
}
fn cell_xy(lng: f64, lat: f64, zoom: u32) -> (i64, i64) {
    let n = 2f64.powi(zoom as i32);
    let r = (lat.min(85.0).max(-85.0) * PI) / 180.0;
    let x = (((lng + 180.0) / 360.0) * n).floor().max(0.0).min(n - 1.0);
    let y = (((1.0 - jsmath::log(libm::tan(r) + 1.0 / jsmath::cos(r)) / PI) / 2.0) * n).floor().max(0.0).min(n - 1.0);
    (x as i64, y as i64)
}

/// A row's area: log2 of its m², in these steps (names-8, #857; before, whole powers of two).
pub const AREA_STEPS: f64 = 8.0;

/// placeScore(nameFeature(row)), of a row's flags, kind, area and place (its cell).
fn place_score(flags: u32, kind: &str, area: i64, x: i64, y: i64) -> f64 {
    let known = if flags & 1 != 0 { 4.0 } else { 0.0 };
    let (k, v) = kind.split_once('=').unwrap_or(("", ""));
    let mut m2 = 0.0;
    if area != 0 {
        // (pins.js areaOf, of the square nameFeature makes round the point.)
        // (As the browser reads the point: whole 1e-7°, js/goblin/names.js toE7, so the same
        // score to the bit.)
        let (x, y) = (jsmath::round(lon_u(x) * 1e7) / 1e7, jsmath::round(lat_u(y) * 1e7) / 1e7);
        let half = libm::pow(2.0, area as f64 / AREA_STEPS).sqrt() / 2.0;
        let (dy, dx) = (half / 110540.0, half / (111320.0 * jsmath::cos((y * PI) / 180.0)));
        let xs = [x - dx, x + dx, x + dx, x - dx, x - dx];
        let ys = [y - dy, y - dy, y + dy, y + dy, y - dy];
        let (w, e) = (xs.iter().cloned().fold(f64::INFINITY, f64::min), xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max));
        let (s, n) = (ys.iter().cloned().fold(f64::INFINITY, f64::min), ys.iter().cloned().fold(f64::NEG_INFINITY, f64::max));
        m2 = (e - w) * 111320.0 * jsmath::cos((((s + n) / 2.0) * PI) / 180.0) * (n - s) * 110540.0;
    }
    let size = (jsmath::log10(m2.max(1.0)) - 2.0).max(0.0) * 0.75;
    known + kind_weight(k, v) + size
}

fn kind_weight(k: &str, v: &str) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    let one = |list: &[&str]| list.contains(&v);
    let w3 = match k {
        "amenity" => one(&["university", "college", "hospital", "library", "townhall", "arts_centre", "theatre", "stadium"]),
        "tourism" => one(&["museum", "attraction", "zoo", "theme_park", "gallery"]),
        "leisure" => one(&["park", "nature_reserve", "stadium", "golf_course", "marina"]),
        "railway" => one(&["station"]),
        "aeroway" => one(&["aerodrome"]),
        "historic" => true,
        "boundary" => one(&["protected_area"]),
        _ => false,
    };
    if w3 {
        return 3.0;
    }
    let w15 = match k {
        "amenity" => one(&["school", "community_centre", "place_of_worship", "cinema", "marketplace"]),
        "shop" => one(&["mall", "supermarket", "department_store"]),
        "leisure" => one(&["sports_centre", "playground", "pitch", "garden"]),
        "landuse" => one(&["retail", "education"]),
        "tourism" => one(&["hotel"]),
        "place" => true,
        _ => false,
    };
    if w15 { 1.5 } else { 0.0 }
}

fn fail(msg: &str) -> ! {
    eprintln!("{msg}");
    std::process::exit(1);
}

/// pins.js houseNumbers: "35", "12B" → ["12b"], "404,406" or "404;406", "404-408" (each, at most 50).
fn house_numbers(value: &str) -> Vec<String> {
    let low = value.to_lowercase();
    // (split(/\s*[,;]\s*/).)
    let mut parts: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut skip_ws = false;
    for c in low.chars() {
        if skip_ws && js_ws(c) {
            continue;
        }
        skip_ws = false;
        if c == ',' || c == ';' {
            let keep = cur.trim_end_matches(js_ws).len();
            cur.truncate(keep);
            parts.push(std::mem::take(&mut cur));
            skip_ws = true;
        } else {
            cur.push(c);
        }
    }
    parts.push(cur);
    let mut out = Vec::new();
    for part in parts {
        if let Some((a, b)) = range_of(&part) {
            let (a, b) = (a.parse::<f64>().unwrap(), b.parse::<f64>().unwrap());
            // (A range promises only its ends, #1019: those, and itself as tagged. Not
            // what's between: 2-16 is often one side of a street.)
            if b > a && b - a <= 50.0 {
                for n in [a, b] {
                    let mut s = String::new();
                    json::num(&mut s, n);
                    out.push(s);
                }
                out.push(part.chars().filter(|&c| !js_ws(c)).collect());
                continue;
            }
        }
        if !part.is_empty() {
            out.push(part.chars().filter(|&c| !js_ws(c)).collect());
        }
    }
    out
}
/// /^(\d+)\s*-\s*(\d+)$/
fn range_of(s: &str) -> Option<(&str, &str)> {
    let a_end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    if a_end == 0 {
        return None;
    }
    let rest = s[a_end..].trim_start_matches(js_ws).strip_prefix('-')?.trim_start_matches(js_ws);
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((&s[..a_end], rest))
}

// ---------- where a place is (names.mjs whereFinder, js/map/core/streets.js nearStreets) ----------

static STREET_HW: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(motorway|trunk|primary|secondary|tertiary)(_link)?$|^(residential|unclassified|living_street|service)$").unwrap());
static MALL_WORDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u)\b(mall|centre|center|plaza|square|shops|shoppes|market|galleria|outlets?|place|commons|crossing|town centre|marketplace|arcade)\b").unwrap());
fn mall_phrase(name: &str) -> String {
    if MALL_WORDS.is_match(name) { name.to_string() } else { format!("{name} mall") }
}

/// js/shared/area.js inArea([x, y], [g]): its box, then an odd count of crossings over all its rings.
fn in_area(x: f64, y: f64, g: &Geom, b: &[f64; 4]) -> bool {
    if x < b[0] || x > b[2] || y < b[1] || y > b[3] {
        return false;
    }
    let rings: Vec<&Vec<Pt>> = match g {
        Geom::Lines(_, rs) => rs.iter().collect(),
        Geom::Polygons(ps) => ps.iter().flatten().collect(),
        _ => return false,
    };
    let mut inside = false;
    for ring in rings {
        let n = ring.len();
        let mut j = n.wrapping_sub(1);
        for i in 0..n {
            let ([xi, yi], [xj, yj]) = (ring[i], ring[j]);
            if yi != yj && (yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi {
                inside = !inside;
            }
            j = i;
        }
    }
    inside
}

struct Street<'a> {
    name: String,
    g: &'a Geom,
}

struct Where<'a> {
    malls: Vec<(String, &'a Geom, [f64; 4])>,
    streets: Vec<Street<'a>>,
    grid: FxHashMap<(i64, i64), Vec<usize>>,
}

fn box_of_geom(g: &Geom) -> [f64; 4] {
    let (mut w, mut s, mut e, mut n) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    g.walk(&mut |p| {
        w = w.min(p[0]);
        e = e.max(p[0]);
        s = s.min(p[1]);
        n = n.max(p[1]);
    });
    [w, s, e, n]
}

/// A shape's label point, as the build gives a record that keeps no shape (#582,
/// geometry::label_point: inside an area, on a line), for one that keeps its shape and so
/// no point. None: no points.
fn label_of(g: &Geom) -> Option<Pt> {
    use crate::geometry::Geom as G;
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
    crate::geometry::all_points(&g, &mut pts);
    (!pts.is_empty()).then(|| crate::geometry::label_point(&g))
}

/// names.mjs alongOf: a line's places (as rows' x and y) along it, every SPAN/2 at most, the first in each SPAN square.
fn along_of(g: &Geom) -> Vec<(i64, i64)> {
    let mut seen: Vec<((i64, i64), (i64, i64))> = Vec::new();
    let mut cells: FxHashMap<(i64, i64), ()> = FxHashMap::default();
    for line in lines_of(g) {
        for i in 0..line.len() {
            let (a, b) = (line[i], line[(i + 1).min(line.len() - 1)]);
            let (ax, ay) = (a[0] * 1e5, a[1] * 1e5);
            let (dx, dy) = (b[0] * 1e5 - ax, b[1] * 1e5 - ay);
            let n = 1f64.max((dx.abs().max(dy.abs()) / (SPAN as f64 / 2.0)).ceil());
            for k in 0..=(n as i64) {
                let x = jsmath::round(ax + (dx * k as f64) / n) as i64;
                let y = jsmath::round(ay + (dy * k as f64) / n) as i64;
                let c = (x.div_euclid(SPAN), y.div_euclid(SPAN));
                if cells.insert(c, ()).is_none() {
                    seen.push((c, to_u(x as f64 / 1e5, y as f64 / 1e5)));
                }
            }
        }
    }
    seen.into_iter().map(|(_, p)| p).collect()
}

fn lines_of(g: &Geom) -> Vec<&Vec<Pt>> {
    match g {
        Geom::Line(_, l) => vec![l],
        Geom::Lines(_, ls) => ls.iter().collect(),
        _ => vec![],
    }
}

impl<'a> Where<'a> {
    fn new(chunks: &'a [Tile]) -> Self {
        let mut wh = Where { malls: Vec::new(), streets: Vec::new(), grid: FxHashMap::default() };
        for (tile, r) in chunks.iter().flat_map(|t| t.recs.iter().map(move |r| (t, r))) {
            let Some(g) = &r.g else { continue };
            let Some(name) = tile.get(r, "name").filter(|v| !v.is_empty()) else { continue };
            if tile.get(r, "shop").is_some_and(|v| v == "mall") && g.is_polygon() {
                wh.malls.push((mall_phrase(&clean(&name)), g, box_of_geom(g)));
            }
            if !STREET_HW.is_match(&tile.get(r, "highway").unwrap_or_default()) || !g.is_line() {
                continue;
            }
            let k = wh.streets.len();
            wh.streets.push(Street { name: clean(&name), g });
            let mut cells: Vec<(i64, i64)> = Vec::new();
            let mut seen: FxHashSet<(i64, i64)> = FxHashSet::default();
            for line in lines_of(g) {
                for i in 0..line.len() {
                    let (a, b) = (line[i], line[(i + 1).min(line.len() - 1)]);
                    let n = (jsmath::hypot(b[0] - a[0], b[1] - a[1]) / (GRID / 2.0)).ceil().max(1.0) as i64;
                    for kk in 0..=n {
                        let x = a[0] + ((b[0] - a[0]) * kk as f64) / n as f64;
                        let y = a[1] + ((b[1] - a[1]) * kk as f64) / n as f64;
                        let c = ((x / GRID).floor() as i64, (y / GRID).floor() as i64);
                        if seen.insert(c) {
                            cells.push(c);
                        }
                    }
                }
            }
            for c in cells {
                wh.grid.entry(c).or_default().push(k);
            }
        }
        wh
    }
    fn of(&self, x: f64, y: f64) -> String {
        if let Some((phrase, _, _)) = self.malls.iter().find(|(_, g, b)| in_area(x, y, g, b)) {
            return format!("in {phrase}");
        }
        let (cx, cy) = ((x / GRID).floor() as i64, (y / GRID).floor() as i64);
        let mut near: Vec<usize> = Vec::new();
        for i in -1..=1 {
            for j in -1..=1 {
                for &k in self.grid.get(&(cx + i, cy + j)).map(|v| v.as_slice()).unwrap_or(&[]) {
                    if !near.contains(&k) {
                        near.push(k);
                    }
                }
            }
        }
        if near.is_empty() { String::new() } else { near_streets(x, y, near.iter().map(|&k| &self.streets[k])) }
    }
}

const R: f64 = 6371008.8;
const NEAR_M: f64 = 150.0;
const MEET_M: f64 = 20.0;

/// js/map/core/distance.js distanceTo, for a line's geometry.
fn distance_to(o: Pt, g: &Geom) -> f64 {
    let kx = (PI / 180.0) * R * jsmath::cos((o[1] * PI) / 180.0);
    let ky = (PI / 180.0) * R;
    let to_line = |cs: &[Pt]| -> f64 {
        let pts: Vec<Pt> = cs.iter().map(|p| [(p[0] - o[0]) * kx, (p[1] - o[1]) * ky]).collect();
        if pts.len() == 1 {
            return jsmath::hypot(pts[0][0], pts[0][1]);
        }
        let mut m = f64::INFINITY;
        for i in 1..pts.len() {
            let (a, b) = (pts[i - 1], pts[i]);
            let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
            let len = dx * dx + dy * dy;
            let t = if len != 0.0 { 0f64.max(1f64.min(-(a[0] * dx + a[1] * dy) / len)) } else { 0.0 };
            m = js_min(m, jsmath::hypot(a[0] + t * dx, a[1] + t * dy));
        }
        m
    };
    match g {
        Geom::Line(_, l) => to_line(l),
        Geom::Lines(_, ls) => ls.iter().map(|l| to_line(l)).fold(f64::INFINITY, js_min),
        _ => f64::INFINITY,
    }
}
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }
}

// streets.js segToPoint and segsMeet.
fn seg_to_point(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let l2 = dx * dx + dy * dy;
    let t = if l2 != 0.0 { 0f64.max(1f64.min(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) } else { 0.0 };
    jsmath::hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}
fn sign(v: f64) -> f64 {
    if v > 0.0 { 1.0 } else if v < 0.0 { -1.0 } else { v }
}
fn segs_meet(a: Pt, b: Pt, c: Pt, d: Pt, m: f64) -> bool {
    let side = |p: Pt, q: Pt, r: Pt| sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    if side(a, b, c) * side(a, b, d) < 0.0 && side(c, d, a) * side(c, d, b) < 0.0 {
        return true;
    }
    [seg_to_point(a, c, d), seg_to_point(b, c, d), seg_to_point(c, a, b), seg_to_point(d, a, b)].into_iter().fold(f64::INFINITY, js_min) <= m
}

/// nearStreets(point, streets): "near A", "near A & B", or "".
fn near_streets<'a>(x: f64, y: f64, streets: impl Iterator<Item = &'a Street<'a>>) -> String {
    let point = [x, y];
    let mut by_name: Vec<(&str, f64, Vec<&Geom>)> = Vec::new();
    for f in streets {
        let m = distance_to(point, f.g);
        if m > NEAR_M {
            continue;
        }
        match by_name.iter_mut().find(|(n, _, _)| *n == f.name) {
            Some(s) => {
                s.1 = js_min(s.1, m);
                s.2.push(f.g);
            }
            None => by_name.push((&f.name, m, vec![f.g])),
        }
    }
    by_name.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal));
    if by_name.is_empty() {
        return String::new();
    }
    let lower = |s: &str| s.to_lowercase();
    let first0 = lower(by_name[0].0);
    let plain = by_name.iter().find(|(name, _, _)| *name != by_name[0].0 && first0.contains(&lower(name)));
    let (first, _, lines) = plain.unwrap_or(&by_name[0]);
    let k = 111320.0;
    let kx = k * jsmath::cos((point[1] * PI) / 180.0);
    let xy = |p: &Pt| [(p[0] - point[0]) * kx, (p[1] - point[1]) * k];
    // (A MultiLineString's: none. streets.js maps its lines as points, NaN.)
    let segs = |gs: &[&Geom]| -> Vec<(Pt, Pt)> {
        let mut out = Vec::new();
        for g in gs {
            if let Geom::Line(_, l) = g {
                let ps: Vec<Pt> = l.iter().map(xy).collect();
                for i in 1..ps.len() {
                    if seg_to_point([0.0, 0.0], ps[i - 1], ps[i]) <= 2.0 * NEAR_M {
                        out.push((ps[i - 1], ps[i]));
                    }
                }
            }
        }
        out
    };
    let mine = segs(lines);
    let same = |a: &str, b: &str| {
        let (a, b) = (lower(a), lower(b));
        a.contains(&b) || b.contains(&a)
    };
    let cross = by_name[1..].iter().find(|(name, _, ls)| !same(name, first) && segs(ls).iter().any(|&(a, b)| mine.iter().any(|&(c, d)| segs_meet(a, b, c, d, MEET_M))));
    match cross {
        Some((c, _, _)) => format!("near {first} & {c}"),
        None => format!("near {first}"),
    }
}

// ---------- a tile's rows (names.mjs rowsOf) ----------

/// Rows of a tile: [names, addresses, lines], as names.mjs's.
#[derive(Default)]
struct Rows {
    names: Vec<String>,
    addrs: Vec<String>,
    lines: Vec<String>,
    /// Each named thing's wikidata with a QRank: (its z10 cell's key, its Q, its rank), for
    /// qrank.bin (#596).
    qranks: Vec<(u32, u32, u8)>,
}

fn keep_rec(strings: &tiledec::Strings, tags: &[(u32, tiledec::Val)]) -> bool {
    tags.iter().any(|(k, _)| {
        let k = &strings[*k as usize];
        NAMES.contains(&k) || CODES.contains(&k) || k == "addr:housenumber"
    })
}

/// pins.js's "named" filter (js/shared/filters.js): a place pins suggest.
fn suggestable(tile: &Tile, r: &Rec) -> bool {
    let get = |k: &str| tile.get(r, k);
    let truthy = |k: &str| get(k).is_some_and(|v| !v.is_empty());
    let ty = get("type");
    let ty = ty.as_deref();
    let boundary = get("boundary");
    (get("name").is_some() || get("brand").is_some())
        && !truthy("highway")
        && !(boundary.as_deref().is_some_and(|b| !b.is_empty()) && !matches!(boundary.as_deref(), Some("protected_area" | "national_park")))
        && !matches!(get("public_transport").as_deref(), Some("platform" | "stop_position"))
        && !(r.t != 0 && (truthy("waterway") || truthy("railway")))
        && !(r.t == 2 && matches!(ty, Some("network" | "route_master" | "superroute" | "site" | "group" | "timezone_master" | "collection" | "watershed" | "land_area" | "defaults" | "treaty")))
        && !(r.t == 2 && matches!(ty, Some("route" | "boundary")))
}

/// A record's names: each value of its NAMES tags (split at ';', cleaned, each once), and
/// each one's tag (its place in NAMES).
fn values_of<'a>(get: &dyn Fn(&str) -> Option<Cow<'a, str>>) -> (Vec<String>, Vec<usize>) {
    let mut values: Vec<String> = Vec::new();
    let mut tags_of: Vec<usize> = Vec::new();
    for (ti, k) in NAMES.iter().enumerate() {
        if let Some(v) = get(k) {
            for s in v.split(';') {
                let s = clean(s);
                if !s.is_empty() && !values.contains(&s) {
                    values.push(s);
                    tags_of.push(ti);
                }
            }
        }
    }
    if get("aeroway").as_deref() == Some("aerodrome") {
        for (ti, k) in CODES.iter().enumerate() {
            if let Some(v) = get(k) {
                for s in v.split(';') {
                    let s = clean(s);
                    if is_code(&s) && !values.contains(&s) {
                        values.push(s);
                        tags_of.push(NAMES.len() + ti);
                    }
                }
            }
        }
    }
    (values, tags_of)
}

/// A names row of a key, with room for its town's mark (with_towns), no more.
fn keyed(key: &str, row: &str) -> String {
    let mut s = String::with_capacity(key.len() + 1 + row.len() + TOWN_MARK.len_utf8() + TOWN_DIGITS);
    s.push_str(key);
    s.push('\t');
    s.push_str(row);
    s
}

/// (at: each chunk's block's place, decode_at's.)
fn rows_of(chunks: &[Tile], at: &[String]) -> Rows {
    let wh = Where::new(chunks);
    let mut out = Rows::default();
    // (The CJK names' words first, all of them from node in one go: one at a time, a round
    // trip each was most of what node cost, #809.)
    let mut cjk: Vec<String> = Vec::new();
    {
        let mut seen: FxHashSet<String> = FxHashSet::default();
        for (tile, r) in chunks.iter().flat_map(|t| t.recs.iter().map(move |r| (t, r))) {
            // (None of ASCII alone has any.)
            let is_name = |k: u32| NAMES.contains(&&tile.strings[k as usize]);
            if !tile.tags(r).any(|(k, v)| matches!(v, tiledec::Val::S(i) if !tile.strings[i as usize].is_ascii()) && is_name(k)) {
                continue;
            }
            for v in values_of(&|k: &str| tile.get(r, k)).0 {
                if v.is_ascii() {
                    continue;
                }
                let t = norm(&v);
                if !t.is_empty() && CJK.is_match(&t) && seen.insert(t.clone()) {
                    cjk.push(t);
                }
            }
        }
    }
    let words: FxHashMap<String, Vec<String>> = {
        let got = segment_all(&cjk);
        cjk.into_iter().zip(got).collect()
    };
    let name_keys = |v: &str| {
        if v.is_ascii() || words.is_empty() {
            return name_keys(v);
        }
        match words.get(&norm(v)) {
            Some(ks) => ks.clone(),
            None => name_keys(v),
        }
    };
    for (tile, block, r) in chunks.iter().zip(at).flat_map(|(t, b)| t.recs.iter().map(move |r| (t, b, r))) {
        let get = |k: &str| tile.get(r, k);
        let truthy = |k: &str| get(k).filter(|v| !v.is_empty());
        // placeOf: its own point, else its shape's label point (#582: inside an area, on a
        // line, as the build's; once its box's middle, outside an L or a ring).
        let g = r.g.as_ref().or(r.o.as_deref());
        let p = match g {
            None => match r.p {
                Some(p) => p,
                None => continue,
            },
            Some(g) => {
                let [w, s, e, n] = box_of_geom(g);
                r.p.or_else(|| label_of(g)).unwrap_or([(w + e) / 2.0, (s + n) / 2.0])
            }
        };
        // An area's m², pois' size (tiledec size_of, #857): its outline's, or the build's
        // for a huge shape ("@size", read apart) or a lake it keeps no outline of (ca). Not
        // its box's: a long thin lake isn't its box. A line's, a point's: 0.
        let m2 = if g.is_some_and(|g| g.is_polygon()) || r.ca.is_some() || get("@size").is_some() { tiledec::size_of(tile, r) } else { 0.0 };
        let (x, y) = to_u(p[0], p[1]);
        let (values, tags_of) = values_of(&get);
        if !values.is_empty() {
            let primary = clean(&truthy("name").or_else(|| truthy("brand")).map(|v| v.into_owned()).unwrap_or_else(|| values[0].clone()));
            let kind = kind_of(tile, r);
            let known = (truthy("wikidata").is_some() || truthy("wikipedia").is_some() || truthy("brand:wikidata").is_some()) as u32;
            // (Its own "@pop" where its tiles say it, so pois' popularity and this agree, in a cut
            // too: its qrank.csv has only the ranks of what's in its cells, #1483.)
            let rank = truthy("@pop").and_then(|v| v.parse::<u32>().ok()).unwrap_or_else(|| QRANK.get().map_or(0, |q| truthy("wikidata").map_or(0, |w| crate::qrank::qrank_of(q, &w))));
            if rank > 0 {
                if let Some(q) = truthy("wikidata").and_then(|w| w.trim().strip_prefix('Q').and_then(|v| v.parse::<u32>().ok())) {
                    let (cx, cy) = cell_xy(p[0], p[1], QRANK_ZOOM);
                    out.qranks.push(((cx as u32) << QRANK_ZOOM | cy as u32, q, rank as u8));
                }
            }
            let ok = suggestable(tile, r);
            // (In eighths of a power of two, names-8: a step of 9%, not 2×.)
            let area = if m2 > 1.0 { (jsmath::round(libm::log2(m2) * AREA_STEPS) as i64).max(1) } else { 0 };
            // (Its street, or for want of one its place: a village's, with no street names. In
            // its country's order, #713: its town's.)
            let addr = match (truthy("addr:housenumber"), truthy("addr:street").or_else(|| truthy("addr:place"))) {
                (Some(h), Some(s)) => address_of(&h, &s, TOWNS.get().and_then(|t| t.of(x, y).map(|i| t.street_first[i as usize])).unwrap_or(false)),
                _ => String::new(),
            };
            let where_ = if ok && addr.is_empty() { clean(&wh.of(p[0], p[1])) } else { String::new() };
            // (Its box, for merge_lines: in 1e-5°.)
            let lbox = g.filter(|g| g.is_line()).map(|g| box_of_geom(g).map(|v| jsmath::round(v * 1e5) as i64));
            // (A route's piece: a place in each SPAN square it passes through: names.mjs.)
            let at = match g {
                Some(g) if lbox.is_some() && r.t == 2 && get("type").as_deref() == Some("route") => along_of(g),
                _ => vec![(x, y)],
            };
            let osm = format!("{}{}", ["n", "w", "r"][r.t as usize], base36(r.id as usize));
            // (Before its block: whether its name tag is the row's name as it's written, "=", or
            // not, "!"; none: it has none. SQL's names and ids from the index alone, #1331.)
            let said = match get("name") {
                Some(n) if *n == *primary => "=",
                Some(_) => "!",
                None => "",
            };
            // (Its other names' words, for the word index's: words_of.)
            // (To check for a count only if one of them has a word its row's name hasn't, or that
            // name is a list: else the words of each name it has are some of that one's.)
            let others: Vec<String> = values.iter().filter(|v| **v != primary).flat_map(|v| name_words(v)).collect();
            if !others.is_empty() {
                let mine = name_words(&primary);
                let many = others.iter().any(|w| !mine.contains(w));
                ALIAS_WORDS.lock().unwrap().insert((r.t, r.id as i64), (others.join("\u{1}").into(), many, primary.contains(';')));
            }
            for (vi, v) in values.iter().enumerate() {
                let also = if *v == primary { "" } else { v.as_str() };
                let keys = name_keys(v);
                for &(px, py) in &at {
                    let row = format!("{primary}\t{also}\t{kind}\t{}\t{area}\t{addr}\t{where_}\t{px}\t{py}{ID_MARK}{}{osm}{REF_MARK}{said}{block}", known | (if ok { 2 } else { 0 }) | (rank << 2), tags_of[vi]);
                    if let Some(b) = lbox {
                        if !keys.is_empty() {
                            let ks: Vec<&str> = keys.iter().map(|k| k.as_str()).collect();
                            out.lines.push(format!("{}\t{row}\t{}\t{}\t{}\t{}", ks.join(&KEYS.to_string()), b[0], b[1], b[2], b[3]));
                        }
                    } else {
                        for (ki, key) in keys.iter().enumerate() {
                            out.names.push(keyed(key, if ki == 0 && has_refs(&primary, also) { &row } else { unref(&row) }));
                        }
                    }
                }
            }
        }
        let hn = truthy("addr:housenumber");
        let street = truthy("addr:street").or_else(|| truthy("addr:place"));
        // (Its address's words, pois' `address match`: sure ones, of its own tags. A named
        // feature's go with its name's, words_of; another's are its own, of its block.)
        // (Its town's and region's too, themed's @town and @region: "35 dekay st kitchener".)
        if let (Some(text), Some(spill)) = (crate::words::address_text(&|k| get(k).map(|v| v.into_owned())), WORDS.get()) {
            let ws = crate::words::address_words_in(&text, norm);
            if !values.is_empty() {
                ADDR_WORDS.lock().unwrap().insert((r.t, r.id as i64), ws.join("\u{1}").into());
            } else {
                let mut it = block.split('.').map(|v| u64::from_str_radix(v, 36).ok());
                if let (Some(Some(a)), Some(Some(b)), Some(Some(c))) = (it.next(), it.next(), it.next()) {
                    let n = ws.len();
                    spill.add(((r.t, r.id as i64, [a, b, c]), &ws, 0, n)).unwrap_or_else(|e| fail(&format!("names: the word index's spill: {e}")));
                }
            }
        }
        if let (Some(hn), Some(street)) = (hn, street) {
            let (number, st, city) = (clean(&hn), clean(&street), clean(&get("addr:city").filter(|v| !v.is_empty()).unwrap_or_default()));
            let plain = norm(&street);
            let osm = format!("{}{}", ["n", "w", "r"][r.t as usize], base36(r.id as usize));
            let kind = kind_of(tile, r);
            // (";" is no number.)
            if !house_numbers(&hn).is_empty() {
                out.addrs.push(format!("{plain}\t{number}\t{st}\t{city}\t{osm}\t{kind}\t{x}\t{y}"));
            }
        }
    }
    out
}

// ---------- an area's rows ----------

// An area's rows carry their town's id (as encode_row writes it), worked out once: after this, at
// their end ("…\ty\x1f2gq7"), so that every table made of them, and the planet's merges of their
// spilled copies, read it instead of finding it again (most of the merges' time).
const TOWN_MARK: char = '\x1f';
// A name row's tag and thing (#564), after its y and before its town's id, carried with it
// till written: "…\ty\x1e5w1a2b" (old_name, way 1a2b in base 36). Only the names table
// writes them (encode_row): its last two fields, tag and osm, index.json's names ids says.
// (The SQL page's names table reads that table alone; pins' tables are as they were.)
const ID_MARK: char = '\x1e';
// After its id, where its block is in the map's packs (#1331): "start.length.src" (base 36,
// decode_at's), then each feature it stands for too, ";w1a2b@start.length.src" (merge_lines'
// pieces of a line, dedupe's left out). Only a name's row under its whole name (its first key,
// and no alias: what an = finds); every other row of it, none (unref).
const REF_MARK: char = '\x1d';
/// Whether a name's row has where its blocks are (#1331): under its whole name, not an alias's;
/// or, of a list ("A;B", which isn't a key), under its first value's (the reader's way to it).
fn has_refs(primary: &str, also: &str) -> bool {
    also.is_empty() || primary.split(';').map(clean).find(|v| !v.is_empty()).is_some_and(|v| v == also)
}
/// A row without where its block is: (not a name's row under its whole name).
fn unref(r: &str) -> &str {
    r.rfind(REF_MARK).map_or(r, |i| &r[..i])
}
/// A row's id and where its block is (and those of what it stands for), as one of those it
/// stands for, for another's: ";w1a2b@start.length.src;…". None: it has none (unref).
fn stands_for(r: &str) -> Option<String> {
    let (_, ids) = split_ids(unref_town(r));
    let ids = ids?;
    let (osm, at) = ids[1..].split_once(REF_MARK)?;
    Some(format!(";{osm}@{at}"))
}
/// (Before its town is said: a row's ids are its end.)
fn unref_town(r: &str) -> &str {
    r.rfind(TOWN_MARK).map_or(r, |i| &r[..i])
}
/// A row without its town's id, and the id if it has one.
fn split_town(r: &str) -> (&str, Option<&str>) {
    match r.rfind(TOWN_MARK) {
        Some(i) => (&r[..i], Some(&r[i + 1..])),
        None => (r, None),
    }
}
fn body(r: &str) -> &str {
    match r.bytes().position(|b| b == TOWN_MARK as u8 || b == ID_MARK as u8) {
        Some(i) => &r[..i],
        None => r,
    }
}
/// A row without its tag and thing (as rows_of marks them), and them if it has them.
fn split_ids(r: &str) -> (&str, Option<&str>) {
    match r.rfind(ID_MARK) {
        Some(i) => (&r[..i], Some(&r[i + 1..])),
        None => (r, None),
    }
}
/// The features each names row with blocks says (#1331): for the word index (words.rs), by
/// the words of all their names (pois' names): its row's, and its others' (ALIAS_WORDS).
/// (On disk till the end: a planet's are too many to hold.)
static WORDS: std::sync::OnceLock<crate::words::Spill> = std::sync::OnceLock::new();
/// Each feature's names' words but its row's (by type and id, joined by U+0001), for
/// words_of: an area's, let go of once its tables are written.
/// (And whether they make it one to check for a count: words.rs MANY.)
/// (And whether its row's name is a list, words.rs LIST.)
static ALIAS_WORDS: std::sync::LazyLock<std::sync::Mutex<rustc_hash::FxHashMap<(u8, i64), (Box<str>, bool, bool)>>> = std::sync::LazyLock::new(Default::default);
/// Each named feature's address's words (by type and id, joined by U+0001), as ALIAS_WORDS.
static ADDR_WORDS: std::sync::LazyLock<std::sync::Mutex<rustc_hash::FxHashMap<(u8, i64), Box<str>>>> = std::sync::LazyLock::new(Default::default);
fn name_words(v: &str) -> Vec<String> {
    crate::words::name_words(v, norm)
}
fn words_of(r: &str, osm: &str, each: &[&str]) {
    let ws = name_words(r.split('\t').nth(1).unwrap_or(""));
    let id = |o: &str| Some(("nwr".find(o.get(..1)?)? as u8, i64::from_str_radix(o.get(1..)?, 36).ok()?));
    let block = |b: &str| -> Option<(bool, [u64; 3])> {
        let (named, b) = match b.as_bytes().first() { Some(b'=' | b'!') => (true, &b[1..]), _ => (false, b) };
        let mut it = b.split('.').map(|v| u64::from_str_radix(v, 36).ok());
        Some((named, [it.next()??, it.next()??, it.next()??]))
    };
    let Some(spill) = WORDS.get() else { return };
    for (k, one) in each.iter().enumerate() {
        let (o, b) = if k == 0 { (osm, *one) } else { one.split_once('@').unwrap_or((one, "")) };
        if let (Some((t, i)), Some((named, blk))) = (id(o), block(b)) {
            let (mut w, mut f) = (ws.clone(), if named { 0 } else { crate::words::UNNAMED });
            // (Its address's, sure as its name's are.)
            if let Some(a) = ADDR_WORDS.lock().unwrap().get(&(t, i)) {
                w.extend(a.split('\u{1}').map(String::from));
            }
            let mine = w.len();
            if let Some((more, many, list)) = ALIAS_WORDS.lock().unwrap().get(&(t, i)) {
                w.extend(more.split('\u{1}').map(String::from));
                if *many {
                    f |= crate::words::MANY;
                }
                if *list {
                    f |= crate::words::LIST;
                }
            }
            if !w.is_empty() {
                spill.add(((t, i, blk), &w, f, mine)).unwrap_or_else(|e| fail(&format!("names: the word index's spill: {e}")));
            }
        }
    }
}
/// A row's town's id, as encode_row writes it ("": none), from its point.
fn town_id(r: &str) -> String {
    let t = TOWNS.get().unwrap();
    let r = body(r);
    let (x, y) = last_two_tabs(r);
    t.of(int(&r[x + 1..y]), int(&r[y + 1..])).map(|i| t.code(i)).unwrap_or_default()
}
/// Rows with their towns' ids put on (with a towns table), each found for itself: for rows
/// at points of their own (addresses), with nothing more held.
fn with_towns_each(mut rows: Vec<String>) -> Vec<String> {
    if TOWNS.get().is_some() {
        rows.par_iter_mut().for_each(|r| {
            let id = town_id(r);
            r.reserve_exact(TOWN_MARK.len_utf8() + id.len());
            r.push(TOWN_MARK);
            r.push_str(&id);
        });
    }
    rows
}
/// Rows with their towns' ids put on (with a towns table): each point's found once (a
/// place's rows, one for each word of its name, are at one).
fn with_towns(mut rows: Vec<String>) -> Vec<String> {
    let Some(t) = TOWNS.get() else { return rows };
    let point = |r: &str| {
        let (x, y) = last_two_tabs(r);
        (int(&r[x + 1..y]), int(&r[y + 1..]))
    };
    let mut points: Vec<(i64, i64)> = rows.par_iter().map(|r| point(r)).collect();
    points.par_sort_unstable();
    points.dedup();
    let ids: Vec<String> = points.par_iter().map(|&(x, y)| t.of(x, y).map(|i| t.code(i)).unwrap_or_default()).collect();
    rows.par_iter_mut().for_each(|r| {
        let id = &ids[points.binary_search(&point(r)).unwrap()];
        r.reserve_exact(TOWN_MARK.len_utf8() + id.len());
        r.push(TOWN_MARK);
        r.push_str(id);
    });
    rows
}

/// A row up to its first tab: its key. (A byte at a time: str's find starts slowly, for what's a
/// few bytes off.)
fn key_of(r: &str) -> &str {
    &r[..r.bytes().position(|b| b == b'\t').expect("names: a row without a tab")]
}
/// A row's first N tab-separated fields.
fn fields<const N: usize>(r: &str) -> [&str; N] {
    let mut f = [""; N];
    let (mut n, mut from) = (0, 0);
    for (i, b) in r.bytes().enumerate() {
        if b == b'\t' {
            f[n] = &r[from..i];
            n += 1;
            from = i + 1;
            if n == N {
                return f;
            }
        }
    }
    assert!(n + 1 == N, "names: {} of a row's {N} fields: {r:?}", n + 1);
    f[n] = &r[from..];
    f
}
/// A names row's fields: key, name, also, kind, flags, area, addr, where, x, y (its marks with it).
fn name_fields(r: &str) -> [&str; 10] {
    fields(r)
}
/// Rows let go of, on every core.
fn drop_rows(rows: Vec<String>) {
    rows.into_par_iter().for_each(drop);
}
/// The rows of each z10 cell side by side, not made: the cells' heads ("10/x/y|"), sorted, and
/// each row's (its cell's place in them, its own), sorted. A row's head and the row, sorted, are
/// its cell's head sorted, then the row: as rows are. (cell: a row's, or none: left out.)
fn by_cell(n: usize, cell: impl Fn(usize) -> Option<(i64, i64)> + Sync) -> (Vec<String>, Vec<(u32, u32)>) {
    let cells: Vec<(u32, u32, u32)> = (0..n).into_par_iter().filter_map(|i| cell(i).map(|(x, y)| (x as u32, y as u32, i as u32))).collect();
    let set = cells.par_iter().fold(FxHashSet::default, |mut m, c| { m.insert((c.0, c.1)); m }).reduce(FxHashSet::default, |a, b| {
        let (mut a, b) = if a.len() < b.len() { (b, a) } else { (a, b) };
        a.extend(b);
        a
    });
    let mut heads: Vec<(String, (u32, u32))> = set.into_iter().map(|(x, y)| (format!("{LOCAL_ZOOM}/{x}/{y}|"), (x, y))).collect();
    heads.par_sort_unstable();
    let rank: FxHashMap<(u32, u32), u32> = heads.iter().enumerate().map(|(i, h)| (h.1, i as u32)).collect();
    let mut order: Vec<(u32, u32)> = cells.par_iter().map(|&(x, y, i)| (rank[&(x, y)], i)).collect();
    drop(cells);
    order.par_sort_unstable();
    (heads.into_iter().map(|h| h.0).collect(), order)
}
/// A names or address row's z10 cell.
fn row_cell(r: &str) -> (i64, i64) {
    let (x, y) = last_two_tabs(r);
    cell_xy(lon_u(int(&r[x + 1..y])), lat_u(int(&r[y + 1..])), LOCAL_ZOOM)
}

/// The last two tab-separated fields' starts: (x's tab, y's tab).
fn last_two_tabs(r: &str) -> (usize, usize) {
    let y = r.rfind('\t').unwrap();
    let x = r[..y].rfind('\t').unwrap();
    (x, y)
}
fn int(s: &str) -> i64 {
    let b = s.as_bytes();
    let from = (b.first() == Some(&b'-')) as usize;
    let mut n = 0i64;
    let mut i = from;
    while i < b.len() && b[i].is_ascii_digit() {
        n = n * 10 + (b[i] - b'0') as i64;
        i += 1;
    }
    // (Its row's marks may follow it.)
    assert!((from + 1..=from + 18).contains(&i) && b.get(i).is_none_or(|&c| c == TOWN_MARK as u8 || c == ID_MARK as u8), "names: not a whole number: {s:?}");
    if from == 1 { -n } else { n }
}

/// names.mjs dedupe: of sorted rows, those alike but for their place within ~300 m, once.
/// (A row kept says where those it stands for are: their ids and blocks, #1331.)
fn dedupe(rows: Vec<String>) -> Vec<String> {
    // (In pieces cut where the head changes, on every core: each piece as the whole would.)
    fn head(r: &str) -> &str {
        &r[..last_two_tabs(r).0]
    }
    let want = rows.len() / (rayon::current_num_threads() * 8).max(1) + 1;
    let mut cuts = vec![0];
    let mut at = want;
    while at < rows.len() {
        while at < rows.len() && head(&rows[at]) == head(&rows[at - 1]) {
            at += 1;
        }
        if at < rows.len() {
            cuts.push(at);
        }
        at += want;
    }
    cuts.push(rows.len());
    // (Each row kept, with what it stands for of those left out, #1331: rows with blocks, and
    // only those, are left out for one with them, alike to their key.)
    let kept: Vec<Vec<String>> = cuts
        .par_windows(2)
        .map(|w| {
            let (mut seen, mut out): (FxHashMap<(i64, i64), usize>, Vec<String>) = (FxHashMap::default(), Vec::new());
            let mut last: &str = "";
            for (i, r) in rows[w[0]..w[1]].iter().enumerate() {
                let (x, y) = last_two_tabs(r);
                let (px, py) = e5(int(&r[x + 1..y]), int(&r[y + 1..]));
                let k = (jsmath::round(px as f64 / 300.0) as i64, jsmath::round(py as f64 / 300.0) as i64);
                if i == 0 || last != &r[..x] {
                    last = &r[..x];
                    seen.clear();
                }
                match seen.get(&k) {
                    None => {
                        seen.insert(k, out.len());
                        out.push(r.clone());
                    }
                    Some(&at) => {
                        if let Some(o) = stands_for(r).filter(|_| out[at].contains(REF_MARK)) {
                            out[at].push_str(&o);
                        }
                    }
                }
            }
            out
        })
        .collect();
    drop_rows(rows);
    kept.into_iter().flatten().collect()
}

/// An area's address rows (sorted, deduped), written to the addresses table.
fn write_addrs(addrs: Vec<String>, pre: &str, cfg: &Cfg, kinds: &Kinds, table: &mut Table) {
    // (Their towns found here, beside the names' work, as add did.)
    let addrs = with_towns_each(addrs);
    let rows = street_rows(&addrs, kinds);
    drop_rows(addrs);
    table.add(pre, &rows, kinds, cfg);
}

/// An area's sorted rows on disk, for a table of them all, later: in frames of SPILL_ROWS, each
/// a line a row, zstd-compressed; of each, its first row, and where it is.
struct Spill {
    path: String,
    frames: Vec<(String, u64, usize)>,
}
const SPILL_ROWS: usize = 4096;
fn spill_rows(path: &str, rows: &[String]) -> Spill {
    let bad = |e: std::io::Error| -> ! { fail(&format!("names: {path}: {e}")) };
    let frame = |rows: &[String]| -> Vec<u8> {
        let mut text = Vec::with_capacity(rows.iter().map(|r| r.len() + 1).sum());
        for r in rows {
            debug_assert!(!r.contains('\n'));
            text.extend_from_slice(r.as_bytes());
            text.push(b'\n');
        }
        // (Level 1: read back once, then deleted.)
        zstd::bulk::compress(&text, 1).unwrap()
    };
    let mut w = std::io::BufWriter::new(std::fs::File::create(path).unwrap_or_else(|e| bad(e)));
    let (mut frames, mut at) = (Vec::new(), 0u64);
    for some in rows.chunks(SPILL_ROWS * 256) {
        let made: Vec<Vec<u8>> = some.par_chunks(SPILL_ROWS).map(frame).collect();
        for (f, rows) in made.iter().zip(some.chunks(SPILL_ROWS)) {
            w.write_all(f).unwrap_or_else(|e| bad(e));
            frames.push((rows[0].clone(), at, f.len()));
            at += f.len() as u64;
        }
    }
    w.flush().unwrap_or_else(|e| bad(e));
    Spill { path: path.to_string(), frames }
}

/// The spilled areas' rows as one sorted list (as sort16 would sort them all), some at a time
/// to `take`: those not taken yet and more, and whether they're the last. It says how many it
/// took; the rest are given again.
///
/// The frames are read in the order of their first rows, MERGE_FRAMES at a time: every row
/// before the first of the next frame is then held, and those are merged, on every core, a
/// stretch of the order each. (One thread merging lines was most of the planet's merges.)
///
/// Rows alike in their first four fields are never cut between, and a file's rows are merged as
/// one run, in its order: as one thread merging the files would.
fn merge_spilled(spills: &[Spill], mut take: impl FnMut(&[&str], bool) -> usize) {
    const MERGE_FRAMES: usize = 256;
    use std::os::unix::fs::FileExt;
    /// A frame's text, and each of its rows: where it starts, and the last one's end.
    struct Frame {
        text: String,
        at: Vec<u32>,
    }
    impl Frame {
        fn row(&self, i: usize) -> &str {
            &self.text[self.at[i] as usize..self.at[i + 1] as usize - 1]
        }
        /// How many of its rows are before this one.
        fn before(&self, row: &str) -> usize {
            let (mut lo, mut hi) = (0, self.at.len() - 1);
            while lo < hi {
                let mid = (lo + hi) / 2;
                if cmp16(self.row(mid), row) == Ordering::Less { lo = mid + 1 } else { hi = mid }
            }
            lo
        }
    }
    /// Where a row's like it (above) begin: its first four fields, and the tab after them.
    fn mark(row: &str) -> &str {
        &row[..row.bytes().enumerate().filter(|(_, b)| *b == b'\t').nth(3).expect("names: a spilled row's fields").0 + 1]
    }
    let files: Vec<std::fs::File> = spills.iter().map(|s| std::fs::File::open(&s.path).unwrap_or_else(|e| fail(&format!("names: {}: {e}", s.path)))).collect();
    let mut order: Vec<(&str, usize, u64, usize)> = spills.iter().enumerate().flat_map(|(i, s)| s.frames.iter().map(move |(first, at, len)| (first.as_str(), i, *at, *len))).collect();
    order.par_sort_unstable_by(|a, b| cmp16(mark(a.0), mark(b.0)).then((a.1, a.2).cmp(&(b.1, b.2))));
    let read = |&(_, i, at, len): &(&str, usize, u64, usize)| -> Frame {
        let bad = |e: std::io::Error| -> ! { fail(&format!("names: {}: {e}", spills[i].path)) };
        let mut z = vec![0u8; len];
        files[i].read_exact_at(&mut z, at).unwrap_or_else(|e| bad(e));
        let text = String::from_utf8(zstd::stream::decode_all(&z[..]).unwrap_or_else(|e| bad(e))).expect("names: a spilled row not UTF-8");
        let mut at = Vec::with_capacity(SPILL_ROWS + 1);
        at.push(0);
        at.extend(text.bytes().enumerate().filter(|(_, b)| *b == b'\n').map(|(i, _)| i as u32 + 1));
        Frame { text, at }
    };
    // The frames with rows not merged yet, and each one's first; and rows merged, not taken
    // yet: (their frame, by its number, and their place there), in the frames kept for them.
    let mut open: Vec<(u32, usize)> = Vec::new();
    let mut kept: FxHashMap<u32, Frame> = FxHashMap::default();
    let mut rows: Vec<(u32, u32)> = Vec::new();
    for from in (0..order.len()).step_by(MERGE_FRAMES) {
        let to = order.len().min(from + MERGE_FRAMES);
        let got: Vec<Frame> = order[from..to].par_iter().map(read).collect();
        for (i, f) in (from..).zip(got) {
            kept.insert(i as u32, f);
            open.push((i as u32, 0));
        }
        let last = to == order.len();
        // (Each open frame's rows before the next frame's first.)
        let ends: Vec<usize> = open.par_iter().map(|(f, _)| { let f = &kept[f]; if last { f.at.len() - 1 } else { f.before(mark(order[to].0)) } }).collect();
        // (Those, by file, in its order: file, frame, its number, from, to.)
        let mut runs: Vec<(usize, &Frame, u32, usize, usize)> = open.iter().zip(&ends).filter(|((_, a), b)| a < b).map(|((f, a), b)| (order[*f as usize].1, &kept[f], *f, *a, *b)).collect();
        runs.sort_unstable_by_key(|r| (r.0, r.2));
        // (The stretches, cut at rows of the frames', evenly: a few a core.)
        let mut some: Vec<&str> = runs.iter().flat_map(|(_, f, _, a, b)| (*a..*b).step_by(SPILL_ROWS / 4).map(|i| mark(f.row(i)))).collect();
        some.par_sort_unstable_by(|a, b| cmp16(a, b));
        let n = (rayon::current_num_threads() * 4).min(some.len()).max(1);
        let marks: Vec<&str> = (1..n).map(|i| some[i * some.len() / n]).collect();
        let merged: Vec<Vec<(u32, u32)>> = (0..n).into_par_iter().map(|k| {
            // (Its part of each run: from its mark to the next. The least first: a heap of them.)
            struct Head<'a>(&'a str, usize);
            impl PartialEq for Head<'_> {
                fn eq(&self, o: &Self) -> bool {
                    self.cmp(o) == Ordering::Equal
                }
            }
            impl Eq for Head<'_> {}
            impl PartialOrd for Head<'_> {
                fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
                    Some(self.cmp(o))
                }
            }
            // (Reversed: BinaryHeap has the greatest first, and the least is wanted.)
            impl Ord for Head<'_> {
                fn cmp(&self, o: &Self) -> Ordering {
                    cmp16(o.0, self.0).then(o.1.cmp(&self.1))
                }
            }
            // (Each file's: its frames' in order, the one it's at first.)
            let at = |f: &Frame, mark: &str, a: usize, b: usize| f.before(mark).clamp(a, b);
            let mut files: Vec<std::collections::VecDeque<(&Frame, u32, usize, usize)>> = runs.chunk_by(|a, b| a.0 == b.0).map(|frames| {
                frames.iter().map(|&(_, f, id, a, b)| {
                    (f, id, if k > 0 { at(f, marks[k - 1], a, b) } else { a }, marks.get(k).map_or(b, |m| at(f, m, a, b)))
                }).filter(|p| p.2 < p.3).collect()
            }).collect();
            let mut out = Vec::with_capacity(files.iter().flatten().map(|p| p.3 - p.2).sum());
            let mut heap: std::collections::BinaryHeap<Head> = files.iter().enumerate().filter_map(|(i, f)| f.front().map(|p| Head(p.0.row(p.2), i))).collect();
            while let Some(mut top) = heap.peek_mut() {
                let file = &mut files[top.1];
                let p = file.front_mut().unwrap();
                out.push((p.1, p.2 as u32));
                p.2 += 1;
                if p.2 == p.3 {
                    file.pop_front();
                }
                match file.front() {
                    Some(p) => top.0 = p.0.row(p.2),
                    None => { std::collections::binary_heap::PeekMut::pop(top); }
                }
            }
            out
        }).collect();
        drop((runs, some, marks));
        for m in merged {
            rows.extend(m);
        }
        for ((_, a), b) in open.iter_mut().zip(ends) {
            *a = b.max(*a);
        }
        let texts: Vec<&str> = rows.par_iter().map(|&(f, i)| kept[&f].row(i as usize)).collect();
        let took = take(&texts, last);
        drop(texts);
        rows.drain(..took);
        // (The frames let go of whose rows are all merged and taken.)
        open.retain(|(f, a)| *a < kept[f].at.len() - 1);
        let used: FxHashSet<u32> = rows.iter().map(|r| r.0).chain(open.iter().map(|o| o.0)).collect();
        kept.retain(|f, _| used.contains(f));
    }
}
/// names.mjs mergeLines: a line's pieces near each other as one row per SPAN square. (lines:
/// sorted, so a line's pieces, alike as far as their addr, are side by side.)
fn merge_lines(lines: &[String]) -> Vec<String> {
    struct Piece<'a> {
        row: &'a str,
        x: i64,
        y: i64,
        b: [i64; 4],
    }
    let piece = |r: &str| -> (usize, [i64; 6]) {
        // (Its row's end, and its last six fields: x, y, its box.)
        let mut ends = [r.len(); 7];
        for i in 1..7 {
            ends[i] = r[..ends[i - 1]].rfind('\t').unwrap();
        }
        (ends[4], std::array::from_fn(|i| int(&r[ends[6 - i] + 1..ends[5 - i]])))
    };
    // (Alike through their 7th tab.)
    let same = |a: &String, b: &String| {
        let mut tabs = 0;
        a.bytes().zip(b.bytes()).take_while(|(x, y)| x == y).any(|(x, _)| {
            tabs += (x == b'\t') as u32;
            tabs == 7
        })
    };
    lines.par_chunk_by(same).flat_map_iter(|ls| {
        let mut ps: Vec<Piece> = ls.iter().map(|r| {
            let (end, n) = piece(r);
            Piece { row: &r[..end], x: n[0], y: n[1], b: [n[2], n[3], n[4], n[5]] }
        }).collect();
        let mut out = Vec::new();
        ps.sort_by_key(|p| p.b[0]);
        let mut up: Vec<usize> = (0..ps.len()).collect();
        fn root(up: &mut [usize], i: usize) -> usize {
            if up[i] == i {
                return i;
            }
            let r = root(up, up[i]);
            up[i] = r;
            r
        }
        for i in 0..ps.len() {
            let mut j = i + 1;
            while j < ps.len() && ps[j].b[0] <= ps[i].b[2] + NEAR {
                let (a, b) = (ps[i].b, ps[j].b);
                if b[1] <= a[3] + NEAR && a[1] <= b[3] + NEAR {
                    let (rj, ri) = (root(&mut up, j), root(&mut up, i));
                    up[rj] = ri;
                }
                j += 1;
            }
        }
        // Chains in the order of their first piece; in each, its pieces by square, in order.
        let mut chains: Vec<(usize, Vec<usize>)> = Vec::new();
        let mut at: FxHashMap<usize, usize> = FxHashMap::default();
        for i in 0..ps.len() {
            let r = root(&mut up, i);
            let c = *at.entry(r).or_insert_with(|| {
                chains.push((r, Vec::new()));
                chains.len() - 1
            });
            chains[c].1.push(i);
        }
        for (_, chain) in chains {
            let mut cells: Vec<((i64, i64), Vec<usize>)> = Vec::new();
            for &i in &chain {
                let (x, y) = e5(ps[i].x, ps[i].y);
                let c = (x.div_euclid(SPAN), y.div_euclid(SPAN));
                match cells.iter_mut().find(|(k, _)| *k == c) {
                    Some(e) => e.1.push(i),
                    None => cells.push((c, vec![i])),
                }
            }
            for (_, c) in cells {
                let w = c.iter().map(|&i| ps[i].b[0]).min().unwrap();
                let s = c.iter().map(|&i| ps[i].b[1]).min().unwrap();
                let e = c.iter().map(|&i| ps[i].b[2]).max().unwrap();
                let n = c.iter().map(|&i| ps[i].b[3]).max().unwrap();
                let (mx, my) = ((w + e) as f64 / 2.0, (s + n) as f64 / 2.0);
                let d = |i: usize| jsmath::hypot(ps[i].x as f64 - mx, ps[i].y as f64 - my);
                // (A relation's piece first, the nearest of them, then any way's: a river's
                // relation is the whole river, and its ways, alike to the last flag (its
                // wikidata's too), had taken its one square from it, #1296.)
                let rel = |i: usize| ps[i].row.rsplit(ID_MARK).next().is_some_and(|o| o.as_bytes().get(1) == Some(&b'r'));
                let mut best = c[0];
                for &i in &c[1..] {
                    if (rel(i), -d(i)) > (rel(best), -d(best)) {
                        best = i;
                    }
                }
                // (With the rest's ids and blocks: it stands for them, #1331.)
                let mut row = ps[best].row.to_string();
                if row.contains(REF_MARK) {
                    c.iter().filter(|&&i| i != best).filter_map(|&i| stands_for(ps[i].row)).for_each(|o| row.push_str(&o));
                }
                out.push(row);
            }
        }
        out
    }).collect()
}

/// In cmp16's order. (By their first 8 bytes, held beside each, then the rest: most rows told
/// apart without being read.)
fn sort16(v: &mut Vec<String>) {
    // (cmp16 is bytes' order but that U+E000–U+FFFF's first, ee and ef, come after f0–f4.)
    let head = |s: &str| -> u64 {
        let b = s.as_bytes();
        let mut h = [0u8; 8];
        let n = b.len().min(8);
        h[..n].copy_from_slice(&b[..n]);
        for c in &mut h {
            *c = match *c { 0xee | 0xef => *c + 0x10, 0xf0..=0xf4 => *c - 2, c => c };
        }
        u64::from_be_bytes(h)
    };
    let mut keyed: Vec<(u64, String)> = std::mem::take(v).into_par_iter().map(|s| (head(&s), s)).collect();
    keyed.par_sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| cmp16(&a.1, &b.1)));
    *v = keyed.into_par_iter().map(|(_, s)| s).collect();
}

/// Kinds written as numbers (base 36), each its place in a list that's the same for every
/// build (#1072): not counted from the build's own rows, commonest first, as before, when an
/// edit that had two kinds swap places changed every block with either.
struct Kinds {
    list: Vec<String>,
    code: FxHashMap<String, String>,
}
/// The names' kinds and the address rows' (index.json's kinds, addrkinds). A kind on neither
/// is written in full, which reads back the same: a new one needn't be added, and costs a
/// few bytes a block. To add some, put them at the end: a line moved or taken out changes
/// every block with that kind, or one after it. (Made from the planet builds' own lists of
/// December 2026, commonest first. Without a list at all, Ontario's name index is 4.1%
/// bigger; with its own counts, 0.1%.)
const NAME_KINDS: &str = include_str!("namekinds.txt");
const ADDR_KINDS: &str = include_str!("addrkinds.txt");
impl Kinds {
    fn of(list: &str) -> Kinds {
        let list: Vec<String> = list.lines().map(String::from).collect();
        Kinds { code: list.iter().enumerate().map(|(i, k)| (k.clone(), base36(i))).collect(), list }
    }
}
fn base36(mut n: usize) -> String {
    let d = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut s = Vec::new();
    loop {
        s.push(d[n % 36]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    s.reverse();
    String::from_utf8(s).unwrap()
}
// ---------- towns and QRank (Rust only) ----------

/// Whether a boundary's tags are an area's (#583): not a border line, a relation of a type
/// but boundary's or multipolygon's (France–Germany's multilinestring). (Not border_type:
/// about half the planet's countries' own relations carry border_type=nation.)
fn an_area(ty: Option<&str>) -> bool {
    ty.is_none_or(|t| t == "boundary" || t == "multipolygon")
}

/// A place node a row may be said to be in.
struct Town {
    /// Its node's ID in OSM.
    id: i64,
    name: String,
    place: &'static str,
    x: i64,
    y: i64,
}
const TOWN_PLACES: [&str; 4] = ["city", "town", "village", "hamlet"];
/// How far (m) a town's name reaches.
fn reach(place: &str) -> f64 {
    match place {
        "city" => 20000.0,
        "town" => 8000.0,
        "village" => 3000.0,
        _ => 1500.0,
    }
}
/// No town further than this (m).
const FAR_M: f64 = 30000.0;
/// The admin_levels of a town's region and country (#561), and their outlines' simplifying
/// (m: plenty to place a town, and a planet's countries and provinces stay small); a town
/// outside every outline of a level: the nearest within ADMIN_NEAR_M.
const ADMIN_LEVELS: [&str; 2] = ["4", "2"];
const ADMIN_TOL_M: f64 = 1000.0;
const ADMIN_NEAR_M: f64 = 50000.0;
const ADMIN_GRID: f64 = 1.0; // degrees
/// A region or country (#561): its level (ADMIN_LEVELS' index), its outline, simplified.
struct Admin {
    level: usize,
    bnd: Bnd,
    /// A country's ISO 3166-1 code (its ISO3166-1:alpha2 or ISO3166-1 tag), "" none (#713).
    code: String,
}
/// A boundary's ISO 3166-1 code, from its tags: two letters, else "".
fn iso_code(get: &dyn Fn(&str) -> Option<String>) -> String {
    let v = get("ISO3166-1:alpha2").or_else(|| get("ISO3166-1")).unwrap_or_default();
    let v = v.trim().to_ascii_uppercase();
    if v.len() == 2 && v.bytes().all(|b| b.is_ascii_uppercase()) { v } else { String::new() }
}
/// The countries whose addresses put the street before the house number ("Marzahner
/// Chaussee 189", #713), by ISO 3166-1 code: those whose template in OpenCage's
/// address-formatting (conf/countries/worldwide.yaml) has {{{road}}} before
/// {{{house_number}}}. That list: MIT License, Copyright (c) 2020 OpenCage GmbH.
/// Any other country, or none: the number first.
const STREET_FIRST: [&str; 121] = ["AF", "AI", "AL", "AO", "AR", "AT", "AW", "AX", "BA", "BE", "BG", "BI", "BO", "BQ", "BR", "BS", "BT", "BV", "BW", "BY", "CF", "CH", "CL", "CM", "CN", "CO", "CR", "CU", "CV", "CW", "CY", "CZ", "DE", "DK", "DO", "EC", "EE", "EH", "ER", "ES", "ET", "FI", "FO", "GD", "GE", "GL", "GQ", "GR", "GT", "GW", "HN", "HR", "HT", "HU", "ID", "IL", "IS", "IT", "JO", "KG", "KI", "KM", "KP", "KR", "KZ", "LC", "LI", "LR", "LT", "LV", "LY", "MD", "ME", "MK", "ML", "MO", "MX", "MZ", "NI", "NL", "NO", "NP", "PA", "PE", "PL", "PS", "PT", "PW", "PY", "QA", "RO", "RS", "RU", "SB", "SD", "SE", "SI", "SJ", "SK", "SM", "SO", "SR", "SS", "ST", "SV", "SX", "SY", "SZ", "TD", "TJ", "TL", "TR", "TW", "UA", "UY", "UZ", "VA", "VC", "VE", "VU", "WS"];
/// A row's address (NAME_FIELDS' addr): its house number (spaces taken out) and its street,
/// in its country's order.
fn address_of(number: &str, street: &str, street_first: bool) -> String {
    let (n, st) = (clean(number).replace(' ', ""), clean(street));
    if street_first { format!("{st} {n}") } else { format!("{n} {st}") }
}
const TOWN_GRID: f64 = 0.1; // degrees
/// A town as a point's is looked for: its place in the list, its point, its reach.
struct Near {
    n: u32,
    lon: f64,
    lat: f64,
    reach: f64,
}
struct Towns {
    list: Vec<Town>,
    /// Each one's number (numbered), in order.
    numbers: Vec<u64>,
    /// Each town's region and country (#561): their names, "" none.
    admins: Vec<[String; 2]>,
    /// Whether each town's country puts the street first in an address (#713).
    street_first: Vec<bool>,
    /// The cities, the towns, and the rest, each by cell (town_cell): apart, as a city's name
    /// reaches further.
    grids: [FxHashMap<(i32, i32), Vec<Near>>; 3],
    shapes: Vec<Shape>,
    shape_grid: FxHashMap<(i32, i32), Vec<u32>>,
}
/// An administrative boundary: its name (as norm makes it; a region's or country's: as
/// written), its rings, its m².
struct Bnd {
    name: String,
    rings: Rings,
    bbox: [f64; 4],
    m2: f64,
}
/// A town's area: its boundary's edges, and for each band of latitude the edges that reach
/// into it (by number), for a point's test to look at those of its band only. (Each edge
/// once, its numbers in each band it crosses: a planet's areas, their edges copied into
/// every band they crossed, were most of a 16 GB box.)
/// (Its rings' points one after another, each once: an edge is a point and the next, of
/// the same ring, numbered by its first.)
struct Shape {
    town: u32,
    bbox: [f64; 4],
    m2: f64,
    band: f64,
    pts: Pts,
    /// Band k's edges: of[at[k]..at[k + 1]].
    at: Vec<u32>,
    of: Vec<u32>,
}
/// A boundary's rings: their points one after another, and where each ends.
#[derive(Default)]
struct Rings {
    pts: Pts,
    ends: Vec<u32>,
}
impl Rings {
    fn of(rings: &[&Vec<Pt>]) -> Self {
        let mut n = 0;
        Rings { pts: Pts::of(rings.iter().copied().flatten()), ends: rings.iter().map(|r| { n += r.len() as u32; n }).collect() }
    }
    fn len(&self) -> usize {
        self.ends.last().map_or(0, |&n| n as usize)
    }
}
/// Points, as the tiles' cells (geometry.rs cell) where all of them are some: half the
/// bytes, and the same f64s again when read. (A planet's boundaries are gigabytes.)
#[derive(Clone)]
enum Pts {
    Cells(Vec<[i32; 2]>),
    Exact(Vec<Pt>),
}
impl Default for Pts {
    fn default() -> Self {
        Pts::Cells(Vec::new())
    }
}
impl Pts {
    fn of<'a>(pts: impl Iterator<Item = &'a Pt> + Clone) -> Self {
        let cell = |p: &Pt| {
            let (x, y) = crate::geometry::cell(p);
            let same = crate::geometry::from_cell(x, y).map(f64::to_bits) == p.map(f64::to_bits);
            same.then(|| Some([i32::try_from(x).ok()?, i32::try_from(y).ok()?])).flatten()
        };
        match pts.clone().map(cell).collect::<Option<Vec<_>>>() {
            Some(mut v) => {
                v.shrink_to_fit();
                Pts::Cells(v)
            }
            None => Pts::Exact(pts.copied().collect()),
        }
    }
    fn get(&self, i: usize) -> Pt {
        match self {
            Pts::Cells(v) => crate::geometry::from_cell(v[i][0] as i64, v[i][1] as i64),
            Pts::Exact(v) => v[i],
        }
    }
}
/// The last row of cells whose latitude isn't past y.
fn row_to(y: f64) -> i64 {
    let lat = |r: i64| crate::geometry::from_cell(0, r)[1];
    let mut r = crate::geometry::cell(&[0.0, y]).1;
    while lat(r) > y {
        r -= 1;
    }
    while lat(r + 1) <= y {
        r += 1;
    }
    r
}
/// The most bands a shape's cut into; fewer for a small one (about EDGES_PER_BAND each).
const BANDS: usize = 256;
const EDGES_PER_BAND: usize = 8;
/// The biggest a town's area may be (km²), by its place.
fn cap_km2(place: &str) -> f64 {
    match place {
        "city" => 15000.0,
        "town" => 3000.0,
        "village" => 1000.0,
        _ => 300.0,
    }
}
impl Shape {
    fn new(town: u32, b: &Bnd) -> Self {
        Shape::with(town, b, b.rings.pts.clone())
    }
    /// (pts: b's, taken from it or not.)
    fn with(town: u32, b: &Bnd, pts: Pts) -> Self {
        // (Each edge's number: its first point's.)
        let mut starts = Vec::new();
        let mut k = 0u32;
        for &end in &b.rings.ends {
            starts.extend(k..end.saturating_sub(1).max(k));
            k = end;
        }
        let edge = |k: u32| (pts.get(k as usize), pts.get(k as usize + 1));
        let n = (starts.len() / EDGES_PER_BAND).clamp(1, BANDS);
        let band = ((b.bbox[3] - b.bbox[1]) / n as f64).max(1e-9);
        let span = |e: &(Pt, Pt)| {
            let (lo, hi) = (e.0[1].min(e.1[1]), e.0[1].max(e.1[1]));
            let (i, j) = (((lo - b.bbox[1]) / band) as usize, (((hi - b.bbox[1]) / band) as usize).min(n - 1));
            i.min(n - 1)..=j
        };
        let mut at = vec![0u32; n + 1];
        for &e in &starts {
            for k in span(&edge(e)) {
                at[k + 1] += 1;
            }
        }
        for k in 0..n {
            at[k + 1] += at[k];
        }
        let mut fill = at.clone();
        let mut of = vec![0u32; at[n] as usize];
        for &e in &starts {
            for k in span(&edge(e)) {
                of[fill[k] as usize] = e;
                fill[k] += 1;
            }
        }
        Shape { town, bbox: b.bbox, m2: b.m2, band, pts, at, of }
    }
    /// Its edges that may be within d degrees of latitude y (some twice, some not), to `each`.
    fn edges_near(&self, y: f64, d: f64, mut each: impl FnMut(Pt, Pt)) {
        if y + d < self.bbox[1] || y - d > self.bbox[3] {
            return;
        }
        let n = self.at.len() - 1;
        let band = |y: f64| (((y - self.bbox[1]) / self.band) as usize).min(n - 1);
        for &e in &self.of[self.at[band(y - d)] as usize..self.at[band(y + d) + 1] as usize] {
            each(self.pts.get(e as usize), self.pts.get(e as usize + 1));
        }
    }
    /// Is (x, y) (degrees) inside: even-odd, of its band's edges.
    fn contains(&self, x: f64, y: f64) -> bool {
        if x < self.bbox[0] || x > self.bbox[2] || y < self.bbox[1] || y > self.bbox[3] {
            return false;
        }
        let n = self.at.len() - 1;
        let k = (((y - self.bbox[1]) / self.band) as usize).min(n - 1);
        let mut inside = false;
        let mut cross = |ei: u32| {
            let (a, b) = (self.pts.get(ei as usize), self.pts.get(ei as usize + 1));
            if (a[1] > y) != (b[1] > y) && x < a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]) {
                inside = !inside;
            }
        };
        let edges = &self.of[self.at[k] as usize..self.at[k + 1] as usize];
        match &self.pts {
            // (By their rows: only those that cross y made into degrees, a few.)
            Pts::Cells(v) => {
                let row = row_to(y);
                let past = |i: usize| v[i][1] as i64 > row;
                edges.iter().filter(|&&e| past(e as usize) != past(e as usize + 1)).for_each(|&e| cross(e));
            }
            Pts::Exact(_) => edges.iter().for_each(|&e| cross(e)),
        }
        inside
    }
}
/// A boundary's name as a town's is compared with it: norm's, with no "city of".
fn bnd_name(v: &str) -> String {
    let n = norm(v);
    for p in ["city of ", "town of ", "village of ", "municipality of ", "ville de ", "municipalite de ", "cite de "] {
        if let Some(r) = n.strip_prefix(p) {
            return r.to_string();
        }
    }
    n
}
fn ring_m2(r: &[Pt]) -> f64 {
    let lat = r.iter().map(|p| p[1]).sum::<f64>() / r.len().max(1) as f64;
    let k = libm::cos(lat * PI / 180.0) * 111320.0 * 110540.0;
    (r.windows(2).map(|w| w[0][0] * w[1][1] - w[1][0] * w[0][1]).sum::<f64>() / 2.0).abs() * k
}
static TOWNS: OnceLock<Towns> = OnceLock::new();
static QRANK: OnceLock<crate::qrank::Ranks> = OnceLock::new();
fn town_cell(x: i64, y: i64) -> (i32, i32) {
    (libm::floor(lon_u(x) / TOWN_GRID) as i32, libm::floor(lat_u(y) / TOWN_GRID) as i32)
}
/// The same of a point in degrees (a boundary's box's corner).
fn town_cell_of(lon: f64, lat: f64) -> (i32, i32) {
    (libm::floor(lon / TOWN_GRID) as i32, libm::floor(lat / TOWN_GRID) as i32)
}
/// A town's number (#1084), which its rows have and the towns table is keyed by: its z15
/// cell's place on the curve (its column's and row's bits interleaved), so that neighbours'
/// are near, times TOWN_IDS, plus its node's ID, less whole TOWN_IDSs. So it's the town's
/// own: another added or deleted doesn't change it. (Its place among them all, as before,
/// was every later town's, and so nearly every row's, to change.) One whose number an
/// earlier ID has takes the next free (0.4% of the planet's, up to 7 on: only those can
/// change with another). (TOWN_IDS: as many as TOWN_DIGITS digits of base 36
/// have room for. Against five digits, the planet's before, seven are 1.5% of the index.)
const TOWN_ZOOM: u32 = 15;
const TOWN_IDS: u64 = 72;
const TOWN_DIGITS: usize = 7;
fn town_number(t: &Town) -> u64 {
    let (cx, cy) = cell_xy(lon_u(t.x), lat_u(t.y), TOWN_ZOOM);
    let spread = |v: u64| (0..TOWN_ZOOM).fold(0u64, |a, i| a | ((v >> i) & 1) << (2 * i));
    (spread(cy as u64) << 1 | spread(cx as u64)) * TOWN_IDS + t.id.rem_euclid(TOWN_IDS as i64) as u64
}
/// The towns in their numbers' order, and the numbers.
fn numbered(mut list: Vec<Town>) -> (Vec<Town>, Vec<u64>) {
    // (One in two tiles, or mapped twice at a point: once.)
    let same = |t: &Town| (t.x, t.y, t.name.clone(), t.place);
    list.par_sort_by_cached_key(|t| (same(t), t.id));
    list.dedup_by(|a, b| same(a) == same(b));
    // (By ID: one mapped later doesn't take an older one's.)
    list.par_sort_by_key(|t| t.id);
    let mut taken = FxHashSet::default();
    let mut with: Vec<(u64, Town)> = list.into_iter().map(|t| {
        let mut n = town_number(&t);
        while !taken.insert(n) {
            n += 1;
        }
        (n, t)
    }).collect();
    with.par_sort_unstable_by_key(|t| t.0);
    with.into_iter().map(|(n, t)| (t, n)).unzip()
}
/// The towns, of a sidecar's place nodes and admin boundaries (as the name index finds them
/// in its packs): for goblin-rs themed's addresses' @town and @region.
pub struct AddressTowns(Towns);
impl AddressTowns {
    pub fn of_sidecar(src: &str, ext: &str, tips: &[String]) -> AddressTowns {
        let seen = std::sync::Mutex::new(FxHashSet::default());
        let got: Vec<(Vec<Town>, Vec<Bnd>, Vec<Admin>)> = tips
            .par_iter()
            .map(|tip| {
                let recs: Vec<crate::codec::Rec> = crate::themed::tile_records_some(src, ext, tip, |t, tags| {
                    tags.iter().any(|&(k, v)| (t == 0 && k == "place" && TOWN_PLACES.contains(&v)) || (k == "boundary" && v == "administrative"))
                })
                .into_iter()
                .map(|r| r.1)
                .collect();
                let mut towns = Vec::new();
                for r in recs.iter().filter(|r| r.t == 0) {
                    let get = |k: &str| r.tags.iter().find(|(a, _)| a == k).map(|(_, v)| v.as_str());
                    let (Some(p), Some(place)) = (r.p, get("place").and_then(|v| TOWN_PLACES.iter().find(|&&t| t == v).copied())) else { continue };
                    let name = clean(get("name").unwrap_or(""));
                    if !name.is_empty() {
                        let (x, y) = to_u(p[0], p[1]);
                        towns.push(Town { id: r.id, name, place, x, y });
                    }
                }
                let (b, a) = boundaries_of(&boundaries_bin(&recs), &seen);
                (towns, b, a)
            })
            .collect();
        let (mut list, mut bnds, mut admins) = (Vec::new(), Vec::new(), Vec::new());
        for (a, b, c) in got {
            list.extend(a);
            bnds.extend(b);
            admins.extend(c);
        }
        AddressTowns(Towns::new(list, bnds, admins))
    }
    /// A point's town and region (their names, "" none), as the name index finds them.
    pub fn at(&self, lon: f64, lat: f64) -> Option<(&str, &str)> {
        let (x, y) = to_u(lon, lat);
        let i = self.0.of(x, y)? as usize;
        Some((self.0.list[i].name.as_str(), self.0.admins[i][0].as_str()))
    }
    pub fn len(&self) -> usize {
        self.0.list.len()
    }
}
impl Towns {
    fn new(list: Vec<Town>, mut bnds: Vec<Bnd>, admins: Vec<Admin>) -> Self {
        let (list, numbers) = numbered(list);
        let mut grid: FxHashMap<(i32, i32), Vec<u32>> = FxHashMap::default();
        for (i, t) in list.iter().enumerate() {
            grid.entry(town_cell(t.x, t.y)).or_default().push(i as u32);
        }
        // Each town's area: of the boundaries of its name round it, the smallest (no bigger
        // than its CAP_KM2); a boundary, the area of one town (the first, by place, then id).
        bnds.par_sort_unstable_by(|a, b| a.name.cmp(&b.name).then(a.m2.total_cmp(&b.m2)).then_with(|| a.bbox.iter().zip(&b.bbox).fold(Ordering::Equal, |o, (p, q)| o.then(p.total_cmp(q)))));
        bnds.dedup_by(|a, b| a.name == b.name && a.bbox == b.bbox);
        let max_m2 = cap_km2("city") * 1e6;
        let found: Vec<(u32, usize)> = bnds.par_iter().enumerate().filter(|(_, b)| b.m2 <= max_m2).flat_map_iter(|(bi, b)| {
            let shape = Shape::new(0, b);
            let (c0, c1) = (town_cell_of(b.bbox[0], b.bbox[1]), town_cell_of(b.bbox[2], b.bbox[3]));
            let mut v = Vec::new();
            for i in c0.0..=c1.0 {
                for j in c0.1..=c1.1 {
                    for &n in grid.get(&(i, j)).map(|v| v.as_slice()).unwrap_or(&[]) {
                        let t = &list[n as usize];
                        if b.m2 <= cap_km2(t.place) * 1e6 && bnd_name(&t.name) == b.name && shape.contains(lon_u(t.x), lat_u(t.y)) {
                            v.push((n, bi));
                        }
                    }
                }
            }
            v
        }).collect();
        let rank = |p: &str| TOWN_PLACES.iter().position(|&q| q == p).unwrap();
        let mut of_town: FxHashMap<u32, usize> = FxHashMap::default();
        for &(n, bi) in &found {
            let e = of_town.entry(n).or_insert(bi);
            if bnds[bi].m2 < bnds[*e].m2 {
                *e = bi;
            }
        }
        let mut of_bnd: FxHashMap<usize, u32> = FxHashMap::default();
        for (&n, &bi) in &of_town {
            let e = of_bnd.entry(bi).or_insert(n);
            let (a, b) = (&list[n as usize], &list[*e as usize]);
            if (rank(a.place), n) < (rank(b.place), *e) {
                *e = n;
            }
        }
        let mut chosen: Vec<(usize, u32)> = of_bnd.into_iter().collect();
        chosen.sort_unstable();
        // (Those no town's let go, before.)
        let mut town_of = chosen.into_iter().peekable();
        let picked: Vec<(u32, Bnd)> = bnds.into_iter().enumerate().filter_map(|(bi, b)| town_of.next_if(|c| c.0 == bi).map(|c| (c.1, b))).collect();
        let shapes: Vec<Shape> = picked.into_par_iter().map(|(n, mut b)| {
            let pts = std::mem::take(&mut b.rings.pts);
            Shape::with(n, &b, pts)
        }).collect();
        let mut shape_grid: FxHashMap<(i32, i32), Vec<u32>> = FxHashMap::default();
        for (si, s) in shapes.iter().enumerate() {
            let (c0, c1) = (town_cell_of(s.bbox[0], s.bbox[1]), town_cell_of(s.bbox[2], s.bbox[3]));
            for i in c0.0..=c1.0 {
                for j in c0.1..=c1.1 {
                    shape_grid.entry((i, j)).or_default().push(si as u32);
                }
            }
        }
        let (admins, street_first) = admins_of(&list, &admins).into_iter().unzip();
        let mut grids: [FxHashMap<(i32, i32), Vec<Near>>; 3] = Default::default();
        for (i, t) in list.iter().enumerate() {
            grids[rank(t.place).min(2)].entry(town_cell(t.x, t.y)).or_default().push(Near { n: i as u32, lon: lon_u(t.x), lat: lat_u(t.y), reach: reach(t.place) });
        }
        Towns { list, numbers, admins, street_first, grids, shapes, shape_grid }
    }
    /// A point's town: of those whose name reaches it, the nearest as a share of its reach;
    /// else the nearest within FAR_M; else none.
    fn of(&self, x: i64, y: i64) -> Option<u32> {
        let mut best: Option<&Shape> = None;
        for &si in self.shape_grid.get(&town_cell(x, y)).map(|v| v.as_slice()).unwrap_or(&[]) {
            let s = &self.shapes[si as usize];
            if best.is_none_or(|b| s.m2 < b.m2) && s.contains(lon_u(x), lat_u(y)) {
                best = Some(s);
            }
        }
        if let Some(s) = best {
            return Some(s.town);
        }
        let (lon, lat) = (lon_u(x), lat_u(y));
        let k = libm::cos(lat * PI / 180.0).max(0.05);
        let (cx, cy) = town_cell(x, y);
        // (The cells either side a town nearer than m may be in.)
        let look = |m: f64| -> (i32, i32) { (((m / (111320.0 * k)) / TOWN_GRID + 1e-9).ceil().min(60.0) as i32, ((m / 110540.0) / TOWN_GRID + 1e-9).ceil() as i32) };
        // The nearest of a grid's towns within m, as a share of its reach or of m.
        let near = |best: &mut Option<(f64, u32)>, grid: &FxHashMap<(i32, i32), Vec<Near>>, m: f64, share: bool| {
            let (dx, dy) = look(m);
            for i in -dx..=dx {
                for j in -dy..=dy {
                    for t in grid.get(&(cx + i, cy + j)).map(|v| v.as_slice()).unwrap_or(&[]) {
                        let (a, b) = ((t.lon - lon) * 111320.0 * k, (t.lat - lat) * 110540.0);
                        let of = if share { t.reach } else { m };
                        // (As far as the longer of its sides at least: most, too far by that.)
                        if a.abs().max(b.abs()) / of > best.map_or(1.0, |(b, _)| b) * (1.0 + 1e-12) {
                            continue;
                        }
                        let v = a.hypot(b) / of;
                        if v < 1.0 && best.is_none_or(|(b, bn)| v < b || (v == b && t.n < bn)) {
                            *best = Some((v, t.n));
                        }
                    }
                }
            }
        };
        let mut best = None;
        for (g, m) in self.grids.iter().zip(["city", "town", "village"].map(reach)).rev() {
            near(&mut best, g, m, true);
        }
        if best.is_none() {
            for g in &self.grids {
                near(&mut best, g, FAR_M, false);
            }
        }
        best.map(|b| b.1)
    }
    /// A town's number, as a row has it.
    fn code(&self, i: u32) -> String {
        base36(self.numbers[i as usize] as usize)
    }
    /// The towns table's rows: number (base 36, TOWN_DIGITS wide), name, place, point (its cell), region,
    /// country.
    fn rows(&self) -> Vec<String> {
        self.list.iter().zip(&self.admins).enumerate().map(|(i, (t, [r, c]))| format!("{:0>w$}\t{}\t{}\t{}\t{}\t{r}\t{c}", self.code(i as u32), t.name, t.place, t.x, t.y, w = TOWN_DIGITS)).collect()
    }
}
/// Each town's region and country (#561): of each level's outlines, the smallest its point
/// is in; else the one whose edge is nearest, within ADMIN_NEAR_M; else "". And whether its
/// country puts the street first (#713: STREET_FIRST, by the country's code; its name's,
/// where this outline of it hasn't one).
fn admins_of(list: &[Town], admins: &[Admin]) -> Vec<([String; 2], bool)> {
    let codes: FxHashMap<&str, &str> = admins.iter().filter(|a| a.level == 1 && !a.code.is_empty()).map(|a| (a.bnd.name.as_str(), a.code.as_str())).collect();
    let shapes: Vec<Shape> = admins.par_iter().enumerate().map(|(i, a)| Shape::new(i as u32, &a.bnd)).collect();
    let cell = |x: f64, y: f64| ((x / ADMIN_GRID).floor() as i32, (y / ADMIN_GRID).floor() as i32);
    let mut grid: FxHashMap<(i32, i32), Vec<u32>> = FxHashMap::default();
    for (i, a) in admins.iter().enumerate() {
        let (c0, c1) = (cell(a.bnd.bbox[0], a.bnd.bbox[1]), cell(a.bnd.bbox[2], a.bnd.bbox[3]));
        for x in c0.0..=c1.0 {
            for y in c0.1..=c1.1 {
                grid.entry((x, y)).or_default().push(i as u32);
            }
        }
    }
    // Each region's country (#940): the one most of its outline's vertices (up to 32 of
    // them, spread round it) are in; None, in none. A town outside every region takes the
    // nearest only if it's of the town's own country: Budapest's, outside every region
    // (Hungary has none at level 4), was Slovakia's Nitra.
    let country_of: Vec<Option<u32>> = admins.par_iter().map(|a| {
        if a.level != 0 {
            return None;
        }
        let n = a.bnd.rings.len();
        let step = n.div_ceil(32).max(1);
        let mut votes: FxHashMap<u32, usize> = FxHashMap::default();
        for p in (0..n).step_by(step).map(|i| a.bnd.rings.pts.get(i)) {
            for &n in grid.get(&cell(p[0], p[1])).map(|v| v.as_slice()).unwrap_or(&[]) {
                if admins[n as usize].level == 1 && shapes[n as usize].contains(p[0], p[1]) {
                    *votes.entry(n).or_default() += 1;
                }
            }
        }
        votes.into_iter().max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(&a.0))).map(|v| v.0)
    }).collect();
    list.par_iter().map(|t| {
        let (x, y) = (lon_u(t.x), lat_u(t.y));
        let (cx, cy) = cell(x, y);
        let k = libm::cos(y * PI / 180.0).max(0.05);
        // (How far its outline is, if within m: of the edges in the bands of latitude that near
        // alone. Looking at each of a country's was minutes for the planet's towns in none.)
        let near = |n: u32, m: f64| -> f64 {
            let s = &shapes[n as usize];
            let within = m / 111320.0 * (1.0 + 1e-9);
            let mut best = f64::INFINITY;
            s.edges_near(y, within, |a, b| {
                let (ax, ay, bx, by) = ((a[0] - x) * k, a[1] - y, (b[0] - x) * k, b[1] - y);
                if ax.min(bx) > within || ax.max(bx) < -within {
                    return;
                }
                let (dx, dy) = (bx - ax, by - ay);
                let len = dx * dx + dy * dy;
                let s = if len > 0.0 { (-(ax * dx + ay * dy) / len).clamp(0.0, 1.0) } else { 0.0 };
                best = best.min((ax + s * dx).hypot(ay + s * dy) * 111320.0);
            });
            best
        };
        let mut out: [String; 2] = Default::default();
        let mut street_first = false;
        // (The country first: a region found by nearness must be of it.)
        let mut country: Option<u32> = None;
        for level in [1, 0] {
            let o = &mut out[level];
            let here = |n: &u32| admins[*n as usize].level == level;
            let name = |c: Option<u32>| c.map(|c| admins[c as usize].bnd.name.as_str());
            let ours = |n: u32| level == 1 || country.is_none() || name(country_of[n as usize]) == name(country);
            let own = grid.get(&(cx, cy)).map(|v| v.as_slice()).unwrap_or(&[]);
            let inside = own.iter().filter(|n| here(n) && shapes[**n as usize].contains(x, y)).min_by(|a, b| admins[**a as usize].bnd.m2.total_cmp(&admins[**b as usize].bnd.m2).then(a.cmp(b)));
            let found = inside.copied().or_else(|| {
                let mut seen = FxHashSet::default();
                let mut best: Option<(f64, u32)> = None;
                for i in -1..=1 {
                    for j in -1..=1 {
                        for &n in grid.get(&(cx + i, cy + j)).map(|v| v.as_slice()).unwrap_or(&[]) {
                            if here(&n) && seen.insert(n) && ours(n) {
                                let d = near(n, best.map_or(ADMIN_NEAR_M, |b| b.0));
                                if d <= ADMIN_NEAR_M && best.is_none_or(|(b, bn)| d < b || (d == b && n < bn)) {
                                    best = Some((d, n));
                                }
                            }
                        }
                    }
                }
                best.map(|b| b.1)
            });
            if let Some(n) = found {
                let a = &admins[n as usize];
                *o = a.bnd.name.clone();
                if level == 1 {
                    country = Some(n);
                    let code = if a.code.is_empty() { codes.get(a.bnd.name.as_str()).copied().unwrap_or("") } else { a.code.as_str() };
                    street_first = STREET_FIRST.contains(&code);
                }
            }
        }
        (out, street_first)
    }).collect()
}
/// A tile's towns: its place nodes of TOWN_PLACES, named; and its administrative
/// boundaries (their whole shapes: the overview's, if it has one), those not already in
/// `seen` (a boundary's whole shape is in each of its tiles: kept once).
/// An administrative boundary (towns_of's, or the sidecar's, #646): a region's or country's
/// outline (#561), and a town's area if it's no bigger than a city's. get: its tags.
fn boundary_of(get: &dyn Fn(&str) -> Option<String>, refs: Vec<&Vec<Pt>>, seen: &std::sync::Mutex<FxHashSet<(String, [u64; 4], u64, usize)>>, bnds: &mut Vec<Bnd>, admins: &mut Vec<Admin>) {
    let name = get("name").map(|v| bnd_name(&v)).unwrap_or_default();
    // (Only those no bigger than a city's area may be a town's: Towns::new keeps no
    // other. Left here, not copied: a planet's countries, states and provinces, their
    // whole shapes in each of their tiles, were most of 15 GB.)
    let m2: f64 = refs.iter().map(|r| ring_m2(r)).sum::<f64>().max(0.0);
    // (A region or country, #561: its outline simplified, kept once.)
    let level = get("admin_level").and_then(|v| ADMIN_LEVELS.iter().position(|&l| l == v.as_str()));
    let shown = get("name:en").or_else(|| get("name")).map(|v| v.trim().to_string()).unwrap_or_default();
    if let (Some(level), false, false) = (level, shown.is_empty(), refs.is_empty()) {
        let bbox = refs.iter().copied().flatten().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
        let points = refs.iter().map(|r| r.len()).sum::<usize>();
        if seen.lock().unwrap().insert((format!("\u{0}{level}\u{0}{shown}"), bbox.map(f64::to_bits), m2.to_bits(), points)) {
            let rings: Vec<Vec<Pt>> = refs.iter().filter(|r| r.len() >= 4).map(|r| crate::simplify::ring(r, ADMIN_TOL_M).0).filter(|r| r.len() >= 4).collect();
            if !rings.is_empty() {
                let bbox = rings.iter().flatten().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
                admins.push(Admin { level, bnd: Bnd { name: shown, rings: Rings::of(&rings.iter().collect::<Vec<_>>()), bbox, m2 }, code: iso_code(get) });
            }
        }
    }
    if !name.is_empty() && !refs.is_empty() && m2 <= cap_km2("city") * 1e6 {
        let mut bbox = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        for p in refs.iter().copied().flatten() {
            bbox = [bbox[0].min(p[0]), bbox[1].min(p[1]), bbox[2].max(p[0]), bbox[3].max(p[1])];
        }
        let points = refs.iter().map(|r| r.len()).sum::<usize>();
        if !seen.lock().unwrap().insert((name.clone(), bbox.map(f64::to_bits), m2.to_bits(), points)) {
            return;
        }
        bnds.push(Bnd { name, rings: Rings::of(&refs), bbox, m2 });
    }
}

/// The administrative boundaries of a sidecar tile's records (#646: the packs keep no
/// relation's shape), as towns_of finds them in the packs'.
/// A sidecar tile's admin boundaries, as names reads them (#646: the packs keep no
/// relation's shape): each one's tags and rings (its o, or g, if a polygon), in order.
/// goblin-rs themed writes a planet's in one file (BOUNDARIES), so names needn't read the
/// whole sidecar. Its bytes: the count, then each one's tags (k, v) and rings (points as
/// little-endian f64 pairs).
pub fn boundaries_bin(recs: &[crate::codec::Rec]) -> Vec<u8> {
    use crate::geometry::Geom as G;
    use crate::recbin::{str, uv};
    let polygon = |g: &&G| matches!(g, G::Polygon(_) | G::MultiPolygon(_));
    let list: Vec<&crate::codec::Rec> = recs.iter().filter(|r| r.tag("boundary") == Some("administrative") && an_area(r.tag("type"))).collect();
    let mut out = Vec::new();
    uv(&mut out, list.len() as u64);
    for r in list {
        uv(&mut out, r.tags.len() as u64);
        for (k, v) in &r.tags {
            str(&mut out, k);
            str(&mut out, v);
        }
        let rings: Vec<&Vec<Pt>> = match r.o.as_ref().filter(polygon).or(r.g.as_ref().filter(polygon)) {
            Some(G::Polygon(rs)) => rs.iter().collect(),
            Some(G::MultiPolygon(ps)) => ps.iter().flatten().collect(),
            _ => Vec::new(),
        };
        uv(&mut out, rings.len() as u64);
        for ring in rings {
            uv(&mut out, ring.len() as u64);
            for p in ring {
                out.extend_from_slice(&p[0].to_le_bytes());
                out.extend_from_slice(&p[1].to_le_bytes());
            }
        }
    }
    out
}

/// boundaries_bin's, read back: their towns' areas and regions' and countries' shapes.
fn boundaries_of(b: &[u8], seen: &std::sync::Mutex<FxHashSet<(String, [u64; 4], u64, usize)>>) -> (Vec<Bnd>, Vec<Admin>) {
    let mut at = 0usize;
    let uv = |at: &mut usize| -> u64 {
        let (mut v, mut m) = (0u64, 1u64);
        loop {
            let c = b[*at];
            *at += 1;
            v += (c as u64 & 127) * m;
            if c < 128 {
                return v;
            }
            m *= 128;
        }
    };
    let text = |at: &mut usize| -> String {
        let n = uv(at) as usize;
        let s = std::str::from_utf8(&b[*at..*at + n]).unwrap().to_string();
        *at += n;
        s
    };
    let f = |at: &mut usize| -> f64 {
        let v = f64::from_le_bytes(b[*at..*at + 8].try_into().unwrap());
        *at += 8;
        v
    };
    let (mut bnds, mut admins) = (Vec::new(), Vec::new());
    for _ in 0..uv(&mut at) {
        let tags: Vec<(String, String)> = (0..uv(&mut at)).map(|_| (text(&mut at), text(&mut at))).collect();
        let rings: Vec<Vec<Pt>> = (0..uv(&mut at)).map(|_| (0..uv(&mut at)).map(|_| [f(&mut at), f(&mut at)]).collect()).collect();
        let get = |k: &str| tags.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
        boundary_of(&get, rings.iter().collect(), seen, &mut bnds, &mut admins);
    }
    (bnds, admins)
}

/// boundaries_bin's file (goblin-rs themed BOUNDARIES), zstd: this, then each sidecar tile's
/// bbox (4 f64), length (u64) and boundaries_bin, in the sidecar index's order.
pub const BOUNDARIES_MAGIC: &[u8; 4] = b"GB1\n";

/// A file of zstd frames, one after another: each one's place and length, from its header
/// and its blocks' (RFC 8878 3.1.1), read past, not decompressed.
fn zstd_frames(f: &std::fs::File, size: u64) -> std::io::Result<Vec<(u64, u64)>> {
    use std::os::unix::fs::FileExt;
    let bad = |m: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, m.to_string());
    let mut out = Vec::new();
    let mut at = 0u64;
    while at < size {
        let mut h = [0u8; 5];
        f.read_exact_at(&mut h, at)?;
        let magic = u32::from_le_bytes(h[..4].try_into().unwrap());
        if magic & 0xFFFF_FFF0 == 0x184D_2A50 {
            // (A skippable frame: its length after.)
            let mut n = [0u8; 4];
            f.read_exact_at(&mut n, at + 4)?;
            at += 8 + u32::from_le_bytes(n) as u64;
            continue;
        }
        if magic != 0xFD2F_B528 {
            return Err(bad("not zstd frames"));
        }
        let fhd = h[4];
        let single = fhd & 0x20 != 0;
        let fcs = [if single { 1 } else { 0 }, 2, 4, 8][(fhd >> 6) as usize];
        let did = [0, 1, 2, 4][(fhd & 3) as usize];
        let mut p = at + 5 + if single { 0 } else { 1 } + did + fcs;
        loop {
            let mut b = [0u8; 3];
            f.read_exact_at(&mut b, p)?;
            let v = b[0] as u32 | (b[1] as u32) << 8 | (b[2] as u32) << 16;
            let (last, kind, n) = (v & 1 == 1, (v >> 1) & 3, (v >> 3) as u64);
            p += 3 + match kind {
                1 => 1,
                3 => return Err(bad("a reserved zstd block")),
                _ => n,
            };
            if last {
                break;
            }
        }
        if fhd & 4 != 0 {
            p += 4;
        }
        out.push((at, p - at));
        at = p;
    }
    Ok(out)
}

fn towns_of(chunks: &[Tile], seen: &std::sync::Mutex<FxHashSet<(String, [u64; 4], u64, usize)>>) -> (Vec<Town>, Vec<Bnd>, Vec<Admin>) {
    let mut out = Vec::new();
    let mut bnds = Vec::new();
    let mut admins = Vec::new();
    for (tile, r) in chunks.iter().flat_map(|t| t.recs.iter().map(move |r| (t, r))) {
        if tile.get(r, "boundary").as_deref() == Some("administrative") && an_area(tile.get(r, "type").as_deref()) {
            let geom = r.o.as_deref().filter(|g| g.is_polygon()).or(r.g.as_ref().filter(|g| g.is_polygon()));
            let refs: Vec<&Vec<Pt>> = match geom {
                Some(Geom::Lines(_, rs)) => rs.iter().collect(),
                Some(Geom::Polygons(ps)) => ps.iter().flatten().collect(),
                _ => Vec::new(),
            };
            let get = |k: &str| tile.get(r, k).map(|v| v.into_owned());
            boundary_of(&get, refs, seen, &mut bnds, &mut admins);
        }
        let (Some(p), 0) = (r.p, r.t) else { continue };
        let Some(place) = tile.get(r, "place").and_then(|v| TOWN_PLACES.iter().find(|&&t| t == v.as_ref()).copied()) else { continue };
        let name = clean(&tile.get(r, "name").map(|v| v.into_owned()).unwrap_or_default());
        if name.is_empty() {
            continue;
        }
        let (x, y) = to_u(p[0], p[1]);
        out.push(Town { id: r.id, name, place, x, y });
    }
    (out, bnds, admins)
}
// ---------- qrank.bin (#596) ----------

// The ranks this build gave its named things' wikidata (flags >> 2: QRank as tenths of a
// power of ten), by where they are, so that a region's cut (tools/furfle) reads
// its own few kB instead of QRank's 350 MB, and ranks as the build did. Entries (cell, Q,
// rank), the cell a z10 one (its x << 10 | y), sorted by cell then Q, one per cell and Q,
// in blocks of QRANK_BLOCK, each packed on its own: in each, unsigned LEB128 varints, per
// entry its cell from the one before (the first from 0), its Q from the one before in the
// same cell (else from 0), then its rank, a byte. index.json's qrank: { file, zoom,
// entries, blocks: [[first cell, last cell, offset, bytes, entries], …] }.
const QRANK_ZOOM: u32 = 10;
const QRANK_BLOCK: usize = 16384;
fn write_qrank_cells(out: &str, mut list: Vec<(u32, u32, u8)>) -> String {
    list.par_sort_unstable();
    list.dedup_by(|a, b| a.0 == b.0 && a.1 == b.1);
    let put = |b: &mut Vec<u8>, mut v: u32| {
        while v >= 0x80 {
            b.push((v as u8 & 0x7f) | 0x80);
            v >>= 7;
        }
        b.push(v as u8);
    };
    let blocks: Vec<(u32, u32, Vec<u8>, usize)> = list.par_chunks(QRANK_BLOCK).map(|c| {
        let mut b = Vec::with_capacity(c.len() * 5);
        let (mut cell, mut q) = (0u32, 0u32);
        for &(k, id, rank) in c {
            if k != cell {
                q = 0;
            }
            put(&mut b, k - cell);
            put(&mut b, id - q);
            b.push(rank);
            (cell, q) = (k, id);
        }
        (c[0].0, c[c.len() - 1].0, crate::pack::pack(&b), c.len())
    }).collect();
    let mut file = Vec::new();
    let mut j = format!("{{\"file\":\"qrank.bin\",\"zoom\":{QRANK_ZOOM},\"entries\":{},\"blocks\":[", list.len());
    for (i, (first, last, bytes, n)) in blocks.iter().enumerate() {
        let _ = write!(j, "{}[{first},{last},{},{},{n}]", if i > 0 { "," } else { "" }, file.len(), bytes.len());
        file.extend_from_slice(bytes);
    }
    j.push_str("]}");
    std::fs::write(format!("{out}/qrank.bin"), &file).unwrap_or_else(|e| fail(&format!("names: {out}/qrank.bin: {e}")));
    println!("qrank.bin: {} entries in {} blocks, {:.1} MB", list.len(), blocks.len(), file.len() as f64 / 1e6);
    j
}


/// The addresses table's rows of an area's address rows (sorted, deduped, their towns on): see
/// the top of this file.
fn street_rows(addrs: &[String], kinds: &Kinds) -> Vec<String> {
    // (What a row's numbers share: the street's key, the street, the city and the town.)
    let of = |i: u32| {
        let (r, town) = split_town(&addrs[i as usize]);
        // (key, number, street, city, id, kind, x, y)
        (fields::<8>(r), town.unwrap_or(""))
    };
    let same = |i: u32| { let (f, town) = of(i); (f[0], f[2], f[3], town) };
    let mut order: Vec<((i64, i64), u64, u32)> = (0..addrs.len() as u32).into_par_iter().map(|i| {
        use std::hash::BuildHasher;
        (row_cell(body(&addrs[i as usize])), rustc_hash::FxBuildHasher.hash_one(same(i)), i)
    }).collect();
    order.par_sort_unstable_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)).then_with(|| same(a.2).cmp(&same(b.2))).then(a.2.cmp(&b.2)));
    let lead = |n: &str| n[..n.find(|c: char| !c.is_ascii_digit()).unwrap_or(n.len())].parse::<u64>().unwrap_or(u64::MAX);
    let mut rows: Vec<String> = order.par_chunk_by(|a, b| (a.0, a.1) == (b.0, b.1) && same(a.2) == same(b.2)).map(|group| {
        let (plain, street, city, town) = same(group[0].2);
        let mut nums: Vec<(&str, i64, i64, &str, &str)> = group.iter().map(|e| { let f = of(e.2).0; (f[1], int(f[6]), int(f[7]), f[4], f[5]) }).collect();
        nums.sort_unstable_by(|a, b| lead(a.0).cmp(&lead(b.0)).then_with(|| a.cmp(b)));
        let (x, y) = group[0].0;
        let cell = format!("{LOCAL_ZOOM}/{x}/{y}");
        let (cx, cy) = cell_corner(&cell);
        let mut row = format!("{cell}|{plain}\t{}\t{city}\t", if is_key_street(street, plain) { "" } else { street });
        let each = if nums.iter().all(|n| n.4 == nums[0].4) { &nums[..1] } else { &nums[..] };
        for (i, n) in each.iter().enumerate() {
            let _ = write!(row, "{}{}", if i > 0 { "\x01" } else { "" }, kinds.code.get(n.4).map_or(n.4, |c| c.as_str()));
        }
        let _ = write!(row, "\t{town}\t");
        for (i, (n, x, y, id, _)) in nums.iter().enumerate() {
            let _ = write!(row, "{}{},{},{},{id}", if i > 0 { " " } else { "" }, n.replace(' ', "\x01").replace(',', "\x02"), x - cx, y - cy);
        }
        row.shrink_to_fit();
        row
    }).collect();
    sort16(&mut rows);
    rows
}

/// The tiers table's rows of an area's name rows (sorted), each with its score after its
/// key ("key\tscore\trow…"): each group's TIER_KEEP likeliest (tier_pick).
fn tier_rows(all: &[String]) -> Vec<String> {
    const LETTERS: [usize; 3] = [3, 4, 5];
    const { assert!(TIER_ZOOMS[5] == 12 && tier_letters(2) == 5 && tier_letters(6) == 4 && tier_letters(12) == 3) };
    fn start(r: &str, letters: usize) -> &str {
        let key = key_of(r);
        key.char_indices().nth(letters).map_or(key, |(i, _)| &key[..i])
    }
    // (Rows are sorted, so a start's are side by side: each row's start of each length by its
    // number among them, not its letters.)
    let starts: [Vec<u32>; 3] = LETTERS.map(|l| {
        let new: Vec<bool> = (0..all.len()).into_par_iter().map(|i| i > 0 && start(&all[i], l) != start(&all[i - 1], l)).collect();
        new.iter().scan(0u32, |n, &b| { *n += b as u32; Some(*n) }).collect()
    });
    let score = |f: &[&str; 10]| tier_score(f[4].parse().unwrap_or(0), f[3], int(f[5]), int(f[8]), int(f[9]));
    // (An entry: its zoom's place in TIER_ZOOMS, its cell, its start, its row.)
    let mut entries: Vec<u128> = all.par_iter().enumerate().flat_map_iter(|(i, r)| {
        let f = name_fields(r);
        let flags = f[4].parse::<u32>().unwrap_or(0);
        let some = !(flags & 2 == 0 || f[0].contains('|') || f[0].chars().count() < 3);
        // (A cell's parents' x and y: its own, less their last bits.)
        let (cx, cy) = if some { cell_xy(lon_u(int(f[8])), lat_u(int(f[9])), 12) } else { (0, 0) };
        let starts = &starts;
        TIER_ZOOMS.iter().enumerate().filter(move |(_, z)| some && flags >> 2 >= tier_rank(**z)).map(move |(zi, &z)| {
            let s = starts[LETTERS.iter().position(|&l| l == tier_letters(z)).unwrap()][i];
            (zi as u128) << 88 | ((cx >> (12 - z)) as u128) << 76 | ((cy >> (12 - z)) as u128) << 64 | (s as u128) << 32 | i as u128
        })
    }).collect();
    entries.par_sort_unstable();
    drop(starts);
    let mut rows: Vec<String> = entries.par_chunk_by(|a, b| a >> 32 == b >> 32).flat_map_iter(|group| {
        let c = group[0] >> 64;
        let z = TIER_ZOOMS[(c >> 24) as usize];
        let (cx, cy) = ((c >> 12 & 0xfff) as i64, (c & 0xfff) as i64);
        let g = format!("{}/{}/{}|{}|{z}/{cx}/{cy}", z - 2, cx >> 2, cy >> 2, start(&all[group[0] as u32 as usize], tier_letters(z)));
        let list: Vec<(f64, &str)> = group.iter().map(|&e| { let r = all[e as u32 as usize].as_str(); (score(&name_fields(r)), r) }).collect();
        tier_pick(list).into_iter().map(move |(score, r)| {
            let rest = &r[r.find('\t').unwrap()..];
            let mut s = String::with_capacity(g.len() + 24 + rest.len());
            let _ = write!(s, "{g}\t{score}{rest}");
            s
        })
    }).collect();
    sort16(&mut rows);
    rows
}

/// The starts ("10/284/373|kin") of the local table's rows (an area's, as by_cell has them:
/// all's, sorted, under their cells' heads) whose rows in their cell are more than
/// TIER_LOCAL_CHARS: those the reader may find too many of to read in the local table, and
/// look for in the tiers.
fn local_overflow(heads: &[String], order: &[(u32, u32)], all: &[String]) -> Vec<String> {
    order.par_chunk_by(|a, b| a.0 == b.0).flat_map_iter(|cell| {
        let head = heads[cell[0].0 as usize].as_str();
        let mut out = Vec::new();
        let mut cur: (&str, usize) = ("", 0);
        let mut done = |(start, n): (&str, usize)| {
            if n > TIER_LOCAL_CHARS {
                out.push(format!("{head}{start}"));
            }
        };
        for &(_, i) in cell {
            let r = all[i as usize].as_str();
            let key = key_of(r);
            let Some(len) = key.char_indices().nth(LOCAL_START - 1).map(|(i, c)| i + c.len_utf8()) else { continue };
            // (A start's rows are side by side: they're sorted.)
            if cur.0 != &key[..len] {
                done(std::mem::replace(&mut cur, (&key[..len], 0)));
            }
            cur.1 += head.len() + body(r).len() + 1;
        }
        done(cur);
        out
    }).collect()
}

/// Whether the tiers table keeps a group ("parent|start|cell"): every one but a z10 or z12
/// cell's, and those only if their local cell's start is one of `full` (local_overflow's).
fn tier_kept(group: &str, full: &FxHashSet<String>) -> bool {
    let mut p = group.split('|');
    let (parent, start, cell) = (p.next().unwrap(), p.next().unwrap(), p.next().unwrap());
    let z: u32 = cell[..cell.find('/').unwrap()].parse().unwrap();
    let local = if z == LOCAL_ZOOM { cell } else if z == LOCAL_ZOOM + 2 { parent } else { return true };
    full.contains(&format!("{local}|{start}"))
}

/// How likely a place is the one meant, for the tiers: placeScore, and its QRank (flags >> 2:
/// tenths of a power of ten of its views; 40, 10,000 views a year, as much as it's known).
fn tier_score(flags: u32, kind: &str, area: i64, x: i64, y: i64) -> f64 {
    place_score(flags, kind, area, x, y) + (flags >> 2) as f64 / 10.0
}

/// A group's likeliest (score, row: its key, a tab, the rest): TIER_KEEP at most, and
/// TIER_SAME_NAME of a name (its also, else its name), the likeliest first, then the
/// shortest name, then by name.
fn tier_pick(list: Vec<(f64, &str)>) -> Vec<(f64, &str)> {
    if list.len() == 1 {
        return list;
    }
    fn name(r: &str) -> &str {
        let mut f = r.split('\t').skip(1);
        let (name, also) = (f.next().unwrap(), f.next().unwrap());
        if also.is_empty() { name } else { also }
    }
    let mut named: Vec<(f64, &str, &str)> = list.into_iter().map(|(s, r)| (s, name(r), r)).collect();
    named.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal).then_with(|| utf16_len(a.1).cmp(&utf16_len(b.1))).then_with(|| js_cmp(a.1, b.1)).then_with(|| cmp16(a.2, b.2)));
    let mut kept: Vec<(f64, &str, &str)> = Vec::with_capacity(TIER_KEEP);
    for e in named {
        if kept.iter().filter(|k| k.1 == e.1).count() < TIER_SAME_NAME {
            kept.push(e);
            if kept.len() == TIER_KEEP {
                break;
            }
        }
    }
    kept.into_iter().map(|(s, _, r)| (s, r)).collect()
}

/// The tiers table's rows, from every area's (spilled by tier_rows, sorted): each group's
/// TIER_KEEP likeliest of all, without their scores, in order, `chunk` rows at a time to `add`.
fn tier_merge(spills: &[Spill], full: &FxHashSet<String>, chunk: usize, mut add: impl FnMut(&[String])) {
    let kept = |group: &[&str]| -> Vec<String> {
        if !tier_kept(key_of(group[0]), full) {
            return Vec::new();
        }
        // (A row as "key\tscore\trest": as tier_pick takes it, its score cut out.)
        let (scores, rows): (Vec<f64>, Vec<String>) = group.iter().map(|r| {
            let t = key_of(r).len();
            let t2 = key_of(&r[t + 1..]).len() + t + 1;
            (r[t + 1..t2].parse::<f64>().unwrap(), format!("{}{}", &r[..t], &r[t2..]))
        }).unzip();
        let mut kept: Vec<String> = tier_pick(scores.into_iter().zip(rows.iter().map(|r| r.as_str())).collect()).into_iter().map(|(_, r)| r.to_string()).collect();
        kept.sort_unstable_by(|a, b| cmp16(a, b));
        kept
    };
    let mut out: Vec<String> = Vec::new();
    merge_spilled(spills, |rows, last| {
        // (Whole groups' picked, on every core; the last, which may go on, left for the next.)
        let n = if last { rows.len() } else { rows.iter().rposition(|r| key_of(r) != key_of(rows[rows.len() - 1])).map_or(0, |i| i + 1) };
        for rows in rows[..n].par_chunk_by(|a, b| key_of(a) == key_of(b)).map(kept).collect::<Vec<_>>() {
            out.extend(rows);
            if out.len() >= chunk {
                add(&out);
                out.clear();
            }
        }
        n
    });
    if !out.is_empty() {
        add(&out);
    }
}

/// The areas table's rows, from every area's keys (spilled, sorted, "key\t\t\t\tits place"): each
/// key once, with the areas it's in as a mask, in hex, in order, `chunk` rows at a time to `add`.
fn area_merge(spills: &[Spill], chunk: usize, mut add: impl FnMut(&[String])) {
    let mut out: Vec<String> = Vec::new();
    merge_spilled(spills, |rows, last| {
        // (Whole keys'; the last, which may go on, left for the next.)
        let n = if last { rows.len() } else { rows.iter().rposition(|r| key_of(r) != key_of(rows[rows.len() - 1])).map_or(0, |i| i + 1) };
        for group in rows[..n].chunk_by(|a, b| key_of(a) == key_of(b)) {
            let k = key_of(group[0]);
            let mask = group.iter().fold(0u64, |m, r| m | 1 << r[r.rfind('\t').unwrap() + 1..].parse::<u32>().unwrap());
            out.push(format!("{k}\t{mask:x}"));
        }
        if out.len() >= chunk {
            add(&out);
            out.clear();
        }
        n
    });
    if !out.is_empty() {
        add(&out);
    }
}

// ---------- writing ----------

struct Table {
    name: &'static str,
    out: String,
    parts: Vec<(String, u64)>,
    blocks: Vec<(String, u64, u64)>,
    file: Option<std::fs::File>,
    at: u64,
    rows: usize,
}

struct Cfg {
    part_max: u64,
    page: usize,
}

impl Table {
    fn new(name: &'static str, out: &str) -> Self {
        Table { name, out: out.to_string(), parts: Vec::new(), blocks: Vec::new(), file: None, at: 0, rows: 0 }
    }
    fn new_part(&mut self) {
        let file = if self.parts.is_empty() { format!("{}.bin", self.name) } else { format!("{}.{}.bin", self.name, self.parts.len()) };
        self.file = Some(std::fs::File::create(format!("{}/{file}", self.out)).unwrap_or_else(|e| fail(&format!("names: {}/{file}: {e}", self.out))));
        self.parts.push((file, self.at));
    }
    fn put(&mut self, buf: &[u8], cfg: &Cfg) -> (u64, u64) {
        let start = self.parts.last().map(|p| p.1).unwrap_or(0);
        if self.file.is_none() || (self.at > start && self.at + buf.len() as u64 - start > cfg.part_max) {
            self.new_part();
        }
        self.file.as_mut().unwrap().write_all(buf).unwrap_or_else(|e| fail(&format!("names: writing {}: {e}", self.name)));
        let o = self.at;
        self.at += buf.len() as u64;
        (o, buf.len() as u64)
    }
    /// An area's rows, in parts of their own: its blocks compressed side by side, written in order. (No
    /// dictionary: a part's, ~15 kB and a read of its own, saved ~450 bytes a block, and a
    /// search reads a few of a part's blocks.)
    fn add(&mut self, pre: &str, rows: &[impl AsRef<str> + Sync], kinds: &Kinds, cfg: &Cfg) {
        self.add_with(pre, rows.len(), |i| ("", rows[i].as_ref()), kinds, cfg);
    }
    /// As add, of n rows, each in two: a head its key starts with (its cell's), and the rest.
    fn add_with<'a>(&mut self, pre: &str, n: usize, rows: impl Fn(usize) -> (&'a str, &'a str) + Sync, kinds: &Kinds, cfg: &Cfg) {
        self.rows += n;
        if n == 0 {
            return;
        }
        self.new_part(); // (an area's blocks in parts of their own)
        let name = self.name;
        blocks_of(name, n, rows, pre, kinds, LEVEL, |first, buf| {
            let (o, n) = self.put(&buf, cfg);
            self.blocks.push((first, o, n));
        });
    }
    /// Pages of blocks (list_json), and lists of them while more than PAGE / 8: index.json has the top one.
    fn finish(mut self, cfg: &Cfg) -> String {
        let mut list = std::mem::take(&mut self.blocks);
        let n_blocks = list.len();
        let mut levels = 0;
        loop {
            let mut up = Vec::new();
            for chunk in list.chunks(cfg.page) {
                let (o, n) = self.put(&crate::pack::pack(list_json(chunk).as_bytes()), cfg);
                up.push((chunk[0].0.clone(), o, n));
            }
            list = up;
            levels += 1;
            if list.len() <= (cfg.page / 8).max(1) {
                break;
            }
        }
        println!("{}: {} rows, {} blocks, {:.1} MB", self.name, self.rows, n_blocks, self.at as f64 / 1e6);
        let mut j = String::from("{\"starts\":[");
        let mut before = 0;
        for (i, (_, start)) in self.parts.iter().enumerate() {
            if i > 0 {
                j.push(',');
            }
            let _ = write!(j, "{}", start - before);
            before = *start;
        }
        let both = if self.name == "cross" { ",\"both\":true" } else if self.name == "names" { ",\"ids\":true" } else { "" };
        let _ = write!(j, "],\"rows\":{},\"levels\":{levels}{both},\"pages\":{}}}", self.rows, list_json(&list));
        j
    }
}

/// A list (a page of blocks, or of pages): its first's offset, then each one's first key
/// and length, side by side as written ([offset, [key, length], …]; [] for none).
fn list_json(list: &[(String, u64, u64)]) -> String {
    let mut j = String::from("[");
    let mut at = list.first().map(|e| e.1).unwrap_or(0);
    if !list.is_empty() {
        let _ = write!(j, "{at}");
    }
    for (k, o, n) in list {
        if *o != at {
            fail("names: a list's entries not side by side");
        }
        j.push_str(",[");
        json::string(&mut j, k);
        let _ = write!(j, ",{n}]");
        at += n;
    }
    j.push(']');
    j
}

/// encodeRow: a row (its head and the rest) as written, put on out (its kind's code; a local
/// row's place from its cell's corner). Its key's length, as written.
fn encode_row(out: &mut String, table: &str, head: &str, r: &str, kinds: &Kinds) -> usize {
    let key = head.len() + key_of(r).len();
    out.push_str(head);
    if table == "towns" || table == "addresses" || table == "areas" {
        out.push_str(r); // (as made: its kinds and town in it)
        return key;
    }
    let (r, known) = split_town(r);
    let (r, ids) = split_ids(r);
    encode_fields(out, table, head, r, kinds);
    if TOWNS.get().is_some() {
        out.push('\t');
        match known {
            Some(id) => out.push_str(id),
            // (Its town from its own point, before the cell's corner is taken from it.)
            None => out.push_str(&town_id(r)),
        }
    }
    if let Some(ids) = ids.filter(|_| table == "names") {
        // (Its tag, its id, and where its blocks are: none but under its whole name, #1331.)
        let (osm, at) = ids[1..].split_once(REF_MARK).unwrap_or((&ids[1..], ""));
        // (Those it stands for in order, not as its tiles were read.)
        let mut each: Vec<&str> = at.split(';').collect();
        each[1..].sort_unstable();
        let at = each.join(";");
        for s in ["\t", &ids[..1], "\t", osm, "\t", &at] {
            out.push_str(s);
        }
        if !at.is_empty() {
            words_of(r, osm, &each);
        }
    }
    key
}
fn encode_fields(out: &mut String, table: &str, head: &str, r: &str, kinds: &Kinds) {
    // (Its table's rows' fields.)
    let mut f = [""; 10];
    let n = match table {
        "cross" => { f[..5].copy_from_slice(&fields::<5>(r)); 5 }
        _ => { f = name_fields(r); 10 }
    };
    let key = f[0];
    let kind = |v| kinds.code.get(v).map_or(v, |c| c.as_str());
    // (Where its x is, if from its cell's corner, and the corner.)
    let mut from: Option<(usize, (i64, i64))> = None;
    let cell = || cell_corner(&head[..head.len() - 1]);
    match table {
        "cross" => {
            let (a, b) = key.split_once('|').unwrap();
            if is_key_street(f[1], a) {
                f[1] = "";
            }
            if is_key_street(f[2], b) {
                f[2] = "";
            }
        }
        _ => {
            f[3] = kind(f[3]);
            match table {
                "tiers" => from = Some((8, cell_corner(&key[key.rfind('|').unwrap() + 1..]))),
                "local" => from = Some((8, cell())),
                _ => {}
            }
        }
    }
    for (i, v) in f[..n].iter().enumerate() {
        if i > 0 {
            out.push('\t');
        }
        match from {
            Some((at, (cx, _))) if i == at => json::signed(out, int(v) - cx),
            Some((at, (_, cy))) if i == at + 1 => json::signed(out, int(v) - cy),
            _ => out.push_str(v),
        }
    }
}

/// A table's blocks of an area's rows, in order, to put: each one's first key, and its text compressed. A
/// key as the characters it shares with the one before (in UTF-16 units, as JS counts:
/// a split pair's low half is written as U+FFFD, as Buffer.from writes it), then the rest.
/// Where a block ends (#432): after a row, once it has BLOCK_MIN characters, where the row's
/// hash says (ends_after: a chance of its length in BLOCK - BLOCK_MIN), and at BLOCK_MAX at
/// the latest. By the rows, not by where the block began: so a row added or changed changes
/// its block, and the next one or two, not every block after it. (About BLOCK on average:
/// names-9's 32 KB, 7% less than names-8's 8 KB, its searches reading a few kB more.)
const BLOCK_MIN: usize = 24000;
const BLOCK_MAX: usize = 64000;
/// Whether a block may end after this text, one in about `every` UTF-16 units' worth
/// (xxHash32, seed 0, of its UTF-8). The kinds copy's blocks' too.
pub fn ends_after(text: &str, every: u64) -> bool {
    (xxhash_rust::xxh32::xxh32(text.as_bytes(), 0) as u64) * every < (utf16_len(text) as u64) << 32
}

/// (rows: the i-th of n, its head and the rest: #461.)
fn blocks_of<'a>(name: &str, n: usize, rows: impl Fn(usize) -> (&'a str, &'a str) + Sync, pre: &str, kinds: &Kinds, level: i32, mut put: impl FnMut(String, Vec<u8>)) {
    // Some rows' lines, each after a newline and as it follows the row before, and of each: where
    // it ends, its length, its length as a block's first (it follows nothing), and whether a
    // block may end after it, where the rows say, not every BLOCK (#432).
    struct Lines {
        text: String,
        rows: Vec<(u32, u32, u32, bool)>,
    }
    const LINES: usize = 4096;
    // (So many at a time worked out on every core, then their blocks: the rows' text not all
    // held twice.)
    const AT_ONCE: usize = LINES * 256;
    let lines = |from: usize| -> Lines {
        let mut out = Lines { text: String::new(), rows: Vec::with_capacity(LINES) };
        let (mut full, mut prev, mut prev_key) = (String::new(), String::new(), 0);
        if from > 0 {
            prev.push_str(pre);
            let (head, r) = rows(from - 1);
            prev.push_str(head);
            prev.push_str(key_of(r));
            prev_key = prev.len();
        }
        for i in from..n.min(from + LINES) {
            full.clear();
            full.push_str(pre);
            let (head, r) = rows(i);
            let key = pre.len() + encode_row(&mut full, name, head, r, kinds);
            out.text.push('\n');
            let at = out.text.len();
            line_of(&mut out.text, &full[..key], &prev[..prev_key], &full);
            out.rows.push((out.text.len() as u32, utf16_len(&out.text[at..]) as u32, 2 + utf16_len(&full) as u32, ends_after(&full, (BLOCK - BLOCK_MIN) as u64)));
            std::mem::swap(&mut full, &mut prev);
            prev_key = key;
        }
        out
    };
    // (The lines held: those of blocks not yet made, from the row held_from on.)
    let mut held: std::collections::VecDeque<Lines> = Default::default();
    let mut held_from = 0usize;
    let (mut raw, mut from) = (0usize, 0usize);
    for start in (0..n).step_by(AT_ONCE) {
        let end = n.min(start + AT_ONCE);
        let made: Vec<Lines> = (start..end).into_par_iter().step_by(LINES).map(lines).collect();
        let mut cuts: Vec<(usize, usize)> = Vec::new(); // [from, to)
        for (i, &(_, len, first, ends)) in (start..).zip(made.iter().flat_map(|l| &l.rows)) {
            if raw == 0 {
                from = i;
            }
            raw += if raw == 0 { first } else { len } as usize + 1;
            if raw >= BLOCK_MAX || (raw >= BLOCK_MIN && ends) {
                cuts.push((from, i + 1));
                raw = 0;
            }
        }
        held.extend(made);
        if end == n && raw > 0 {
            cuts.push((from, n));
        }
        let blocks: Vec<(String, Vec<u8>)> = cuts
            .par_iter()
            .map_init(|| zstd::bulk::Compressor::new(level).unwrap(), |c, &(a, b)| {
                let mut text = format!("0\t{pre}");
                let (head, r) = rows(a);
                let key = pre.len() + encode_row(&mut text, name, head, r, kinds);
                let first = text[2..2 + key].to_string();
                let mut at = a + 1;
                while at < b {
                    let (l, i) = (&held[(at - held_from) / LINES], (at - held_from) % LINES);
                    let to = (i + b - at).min(l.rows.len());
                    text.push_str(&l.text[if i == 0 { 0 } else { l.rows[i - 1].0 as usize }..l.rows[to - 1].0 as usize]);
                    at += to - i;
                }
                (first, c.compress(&crate::blockcols::encode(name, &text)).unwrap())
            })
            .collect();
        for (first, buf) in blocks {
            put(first, buf);
        }
        let keep = if raw > 0 { from } else { end };
        while held_from + LINES <= keep && !held.is_empty() {
            held.pop_front();
            held_from += LINES;
        }
    }
}

/// A row's line in a block, put on out: the UTF-16 units its key shares with the one before, and
/// the rest (inside a pair: from its char on, the pair's first half as U+FFFD).
fn line_of(out: &mut String, key: &str, prev: &str, full: &str) {
    let mut byte = key.bytes().zip(prev.bytes()).take_while(|(a, b)| a == b).count();
    while !key.is_char_boundary(byte) || !prev.is_char_boundary(byte) {
        byte -= 1;
    }
    let mut n = utf16_len(&key[..byte]);
    if let (Some(c), Some(d)) = (key[byte..].chars().next(), prev[byte..].chars().next()) {
        if c.len_utf16() == 2 && d.len_utf16() == 2 && (c as u32 - 0x10000) >> 10 == (d as u32 - 0x10000) >> 10 {
            n += 1;
            byte += c.len_utf8();
            json::signed(out, n as i64);
            out.push_str("\t\u{fffd}");
            out.push_str(&full[byte..]);
            return;
        }
    }
    json::signed(out, n as i64);
    out.push('\t');
    out.push_str(&full[byte..]);
}

// ---------- the sidecar ----------

pub struct TileAt {
    pub offset: u64,
    pub head: u64,
    pub way_names: u64,
    pub chunks: Vec<u64>,
    pub pieces: Option<Vec<u64>>,
    /// Each theme's blocks' sizes (#724; empty: in one), as js/goblin/tilesbin.js says them.
    pub blocks: Vec<Vec<u64>>,
    /// Each piece's box, and each block's, as there (four bytes); none, or shorter: not said.
    pub boxes: Vec<Vec<[u8; 4]>>,
    pub zoom: u32,
    pub bbox: [f64; 4],
    /// Its huge shapes' bytes (after its chunks; listed in its head's "big").
    pub big: u64,
}
impl TileAt {
    /// Its parts, its chunks' pieces and blocks (else the chunk), in order: each one's start, its
    /// bytes, and its box, if it's said.
    pub fn parts(&self) -> Vec<(u64, u64, Option<[u8; 4]>)> {
        let (mut at, mut out) = (self.offset + self.head + self.way_names, Vec::new());
        for (i, &n) in self.chunks.iter().enumerate() {
            let sizes = if i == 0 { self.pieces.as_ref() } else { self.blocks.get(i).filter(|b| !b.is_empty()) };
            for (j, &m) in sizes.map_or(std::slice::from_ref(&n), |s| s).iter().enumerate() {
                out.push((at, m, self.boxes.get(i).and_then(|b| b.get(j)).copied().filter(|_| sizes.is_some())));
                at += m;
            }
        }
        out
    }
}

fn num_of(v: &serde_json::Value, what: &str) -> f64 {
    v.as_f64().unwrap_or_else(|| fail(&format!("names: {what}: not a number")))
}

/// js/goblin/tilesbin.js decodeTiles.
fn tiles_bin(bytes: &[u8]) -> Vec<TileAt> {
    let mut at = 0;
    let mut get = || {
        let (mut n, mut m) = (0u64, 1u64);
        loop {
            let b = bytes[at];
            at += 1;
            n += (b & 127) as u64 * m;
            m *= 128;
            if b & 128 == 0 {
                return n;
            }
        }
    };
    let unzig = |n: u64| if n % 2 == 1 { -(((n + 1) / 2) as i64) } else { (n / 2) as i64 };
    let version = get();
    if !(3..=5).contains(&version) {
        fail("names: tiles.bin: not version 3 to 5 (#785)");
    }
    let (n, themes) = (get() as usize, get() as usize);
    for _ in 0..n {
        get(); // (tips)
    }
    let zooms: Vec<u32> = (0..n).map(|_| get() as u32).collect();
    let mut cols = vec![0i64; n];
    let mut rows = vec![0i64; n];
    for list in [&mut cols, &mut rows] {
        let mut last: FxHashMap<u32, i64> = FxHashMap::default();
        for i in 0..n {
            let v = last.get(&zooms[i]).copied().unwrap_or(0) + unzig(get());
            last.insert(zooms[i], v);
            list[i] = v;
        }
    }
    let mut cols4 = [vec![0u64; n], vec![0u64; n], vec![0u64; n], vec![0u64; n]];
    for c in cols4.iter_mut() {
        for v in c.iter_mut() {
            *v = get();
        }
    }
    let mut chunks = vec![Vec::with_capacity(themes); n];
    for _ in 0..themes {
        for c in chunks.iter_mut() {
            c.push(get());
        }
    }
    let counts: Vec<usize> = (0..n).map(|_| get() as usize).collect();
    let mut pieces: Vec<Option<Vec<u64>>> = vec![None; n];
    for i in 0..n {
        if counts[i] > 0 {
            let p: Vec<u64> = (0..counts[i]).map(|_| get()).collect();
            chunks[i][0] = p.iter().sum();
            pieces[i] = Some(p);
        }
    }
    // (#724: each other theme's blocks, how many by theme then tile, then each's size and
    // box, tile by tile, a routes block's points' box too.)
    let mut blocks: Vec<Vec<Vec<u64>>> = vec![Vec::new(); n];
    let mut boxes: Vec<Vec<Vec<[u8; 4]>>> = vec![vec![Vec::new(); themes]; n];
    let mut counts = vec![vec![0usize; themes]; n];
    for th in 1..themes {
        for c in counts.iter_mut() {
            c[th] = get() as usize;
        }
    }
    for i in 0..n {
        if counts[i].iter().all(|&c| c == 0) {
            continue;
        }
        blocks[i] = (0..themes).map(|th| (0..counts[i][th]).map(|_| {
            let m = get();
            boxes[i][th].push(std::array::from_fn(|_| get() as u8));
            for _ in 0..if th == 6 { 4 } else { 0 } {
                get();
            }
            m
        }).collect()).collect();
    }
    // (4: then its poi pieces' boxes, a byte each, #1364; 5: each with its area, a byte, #1390.)
    if version > 3 {
        for (p, b) in pieces.iter().zip(&mut boxes) {
            for _ in p.iter().flatten() {
                b[0].push(bytes[at..at + 4].try_into().unwrap());
                at += if version > 4 { 5 } else { 4 };
            }
        }
    }
    let mut offset = 0;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let b = crate::mercator::bbox_from_box(&crate::mercator::tile_bounds(zooms[i], cols[i], rows[i]));
        let (head, way_names, big) = (cols4[1][i], cols4[2][i], cols4[3][i]);
        let bytes = head + way_names + chunks[i].iter().sum::<u64>() + big;
        out.push(TileAt { offset, head, way_names, chunks: std::mem::take(&mut chunks[i]), pieces: pieces[i].take(), blocks: std::mem::take(&mut blocks[i]), boxes: std::mem::take(&mut boxes[i]), zoom: zooms[i], bbox: b.map(crate::geometry::r5), big });
        offset += bytes;
    }
    out
}

/// A build's tiles, from its index.json: listed in it, or in tiles.bin.
pub fn tile_list(dir: &str, index: &serde_json::Value) -> Vec<TileAt> {
    let four = |v: &[serde_json::Value]| std::array::from_fn(|i| v.get(i).and_then(|v| v.as_u64()).unwrap_or(if i < 2 { 0 } else { 255 }) as u8);
    let list = |v: &serde_json::Value| v.as_array().cloned().unwrap_or_default();
    match &index["tiles"] {
        serde_json::Value::Array(ts) => ts.iter().map(|t| {
            let blocks: Vec<Vec<Vec<serde_json::Value>>> = list(&t["blocks"]).iter().map(|b| list(b).iter().map(list).collect()).collect();
            let mut boxes: Vec<Vec<[u8; 4]>> = blocks.iter().map(|b| b.iter().map(|b| four(&b[1..])).collect()).collect();
            if let Some(b) = t["pieceBoxes"].as_array() {
                boxes.resize(boxes.len().max(1), Vec::new());
                boxes[0] = b.iter().map(|b| four(&list(b))).collect();
            }
            TileAt {
                offset: t["offset"].as_u64().unwrap(),
                head: t["head"].as_u64().unwrap_or(0),
                way_names: t["wayNames"].as_u64().unwrap_or(0),
                chunks: t["chunks"].as_array().unwrap().iter().map(|c| c.as_u64().unwrap()).collect(),
                pieces: t["pieces"].as_array().map(|p| p.iter().map(|c| c.as_u64().unwrap()).collect()),
                blocks: blocks.iter().map(|b| b.iter().map(|b| b[0].as_u64().unwrap()).collect()).collect(),
                boxes,
                zoom: t["zoom"].as_u64().unwrap_or(0) as u32,
                bbox: std::array::from_fn(|i| num_of(&t["bbox"][i], "a tile's bbox")),
                big: t["big"].as_u64().unwrap_or(0),
            }
        }).collect(),
        serde_json::Value::Object(e) => {
            let file = e["file"].as_str().unwrap();
            let packed = std::fs::read(format!("{dir}/{file}")).unwrap_or_else(|e| fail(&format!("{dir}/{file}: {e}")));
            tiles_bin(&crate::pack::unpack(&packed))
        }
        _ => fail(&format!("{dir}: no tiles")),
    }
}

struct Area {
    id: String,
    bx: [f64; 4],
    tiles: Vec<usize>,
}

/// areas.mjs areaOf([{ box }], [x, y]) === 0.
fn in_box(b: &[f64; 4], x: f64, y: f64) -> bool {
    x >= b[0] && y >= b[1] && (x < b[2] || b[2] == 180.0) && (y < b[3] || b[3] == 90.0)
}
fn row_in(b: &[f64; 4], r: &str, at: usize) -> bool {
    let mut f = r.split('\t').skip(at);
    let x = lon_u(int(f.next().unwrap()));
    let y = lat_u(int(f.next().unwrap()));
    in_box(b, x, y)
}

/// The cross table's rows (names.mjs's crossings), kept small (the planet's are many): each
/// name once, (key, as written), and a pair of them at a point (its cell), the first's key first.
/// A crossings file's text (zstd-compressed if it ends .zst), a stretch of whole lines at a
/// time to `f`.
fn crossing_lines(path: &str, mut f: impl FnMut(&str)) {
    let bad = |e: &dyn std::fmt::Display| -> ! { fail(&format!("CROSSINGS={path}: {e}")) };
    let file = std::fs::File::open(path).unwrap_or_else(|e| bad(&e));
    let mut r: Box<dyn Read> = if path.ends_with(".zst") { Box::new(zstd::stream::read::Decoder::new(file).unwrap()) } else { Box::new(file) };
    let mut text = Vec::new();
    loop {
        let got = r.by_ref().take(64 << 20).read_to_end(&mut text).unwrap_or_else(|e| bad(&e));
        let end = if got == 0 { text.len() } else { text.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1) };
        f(std::str::from_utf8(&text[..end]).unwrap_or_else(|e| bad(&e)));
        if got == 0 {
            break;
        }
        text.drain(..end);
    }
}
/// A crossing's line's point (its cell), and its names; None for one outside bbox.
fn crossing_at<'a>(path: &str, line: &'a str, bbox: Option<[f64; 4]>) -> Option<(i64, i64, std::str::Split<'a, char>)> {
    let mut f = line.split('\t');
    let num = |v: Option<&str>| v.and_then(|v| v.parse::<f64>().ok()).unwrap_or_else(|| fail(&format!("CROSSINGS={path}: not a crossings file")));
    let (gx, gy) = (num(f.next()), num(f.next()));
    let (x, y) = to_u(crate::mercator::lon_from_x(gx), crate::mercator::lat_from_y(gy));
    let (lng, lat) = (lon_u(x), lat_u(y));
    if bbox.is_some_and(|b| !(lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3])) {
        return None;
    }
    Some((x, y, f))
}
/// The crossings file's lines, each in the files of the areas it's in (in_box), zstd-
/// compressed: an area's crossings read then, not the planet's held through every area
/// (#461). The files' names, an area's each.
fn split_crossings(path: &str, bbox: Option<[f64; 4]>, areas: &[Area], dir: &str) -> Vec<String> {
    std::fs::create_dir_all(dir).unwrap_or_else(|e| fail(&format!("names: {dir}: {e}")));
    let files: Vec<String> = areas.iter().map(|a| format!("{dir}/{}.zst", a.id)).collect();
    let mut ws: Vec<_> = files.iter().map(|f| std::fs::File::create(f).unwrap_or_else(|e| fail(&format!("names: {f}: {e}")))).collect();
    crossing_lines(path, |text| {
        let lines: Vec<&str> = text.lines().filter(|l| !l.is_empty()).collect();
        let at: Vec<Option<(f64, f64)>> = lines.par_iter().map(|l| crossing_at(path, l, bbox).map(|(x, y, _)| (lon_u(x), lat_u(y)))).collect();
        // (A frame each: one zstd stream reads them all as one. No lines: a frame all the same,
        // an empty file being no zstd stream.)
        areas.par_iter().zip(&mut ws).for_each(|(a, w)| {
            let mut some = String::new();
            for (l, _) in lines.iter().zip(&at).filter(|(_, p)| p.is_some_and(|(lng, lat)| in_box(&a.bx, lng, lat))) {
                some.push_str(l);
                some.push('\n');
            }
            w.write_all(&zstd::bulk::compress(some.as_bytes(), 1).unwrap()).unwrap_or_else(|e| fail(&format!("names: {dir}: {e}")));
        });
    });
    files
}

/// The streets of a cut's tiles meeting, as goblin-rs crossings has a GOB's: each point of
/// two or more names, and them, in the order the streets came. (streets: each one's name and
/// line, maybe twice. Their points are the cells its crossings are put in, below.)
fn crossings_of(streets: &[(String, Vec<Pt>)]) -> Vec<(i64, i64, Vec<&str>)> {
    let mut points: Vec<(i64, i64, u32)> = streets.par_iter().enumerate().flat_map_iter(|(i, (_, l))| l.iter().map(move |p| {
        let (x, y) = to_u(p[0], p[1]);
        (x, y, i as u32)
    })).collect();
    points.par_sort_unstable();
    points.chunk_by(|a, b| (a.0, a.1) == (b.0, b.1)).filter(|c| c.len() > 1).filter_map(|c| {
        let mut names: Vec<&str> = Vec::new();
        for p in c {
            let n = streets[p.2 as usize].0.as_str();
            if !names.contains(&n) {
                names.push(n);
            }
        }
        (names.len() > 1).then_some((c[0].0, c[0].1, names))
    }).collect()
}

/// A crossing's rows, at its cell, of its names. (seen: each name's key and the name, cleaned.)
fn cross_pairs<'a>(x: i64, y: i64, names: impl Iterator<Item = &'a str>, seen: &mut FxHashMap<&'a str, (String, String)>, rows: &mut Vec<String>) {
    let names: Vec<&str> = names.collect();
    for v in &names {
        seen.entry(v).or_insert_with(|| (norm(v), clean(v)));
    }
    let mut at: Vec<&(String, String)> = Vec::new();
    for v in names {
        let e = &seen[v];
        if !e.0.is_empty() && !e.0.contains('|') && !at.iter().any(|o| o.0 == e.0) {
            at.push(e);
        }
    }
    at.sort_by(|a, b| cmp16(&a.0, &b.0));
    // (Both ways round, #575: a pair under each street's first word, so one street
    // finds every crossing it has; index.json's cross says so, both.)
    for (i, &(ka, da)) in at.iter().enumerate() {
        for &(kb, db) in &at[i + 1..] {
            rows.push(format!("{ka}|{kb}\t{da}\t{db}\t{x}\t{y}"));
            rows.push(format!("{kb}|{ka}\t{db}\t{da}\t{x}\t{y}"));
        }
    }
}

/// The cross table's rows of a crossings file (an area's box's, if one is given), not sorted.
fn cross_rows(path: &str, bbox: Option<[f64; 4]>, area: Option<&[f64; 4]>) -> Vec<String> {
    let mut out = Vec::new();
    crossing_lines(path, |text| {
        let lines: Vec<&str> = text.lines().filter(|l| !l.is_empty()).collect();
        out.par_extend(lines.par_chunks(4096).flat_map_iter(|lines| {
            let mut rows = Vec::new();
            let mut names: FxHashMap<&str, (String, String)> = FxHashMap::default();
            for line in lines {
                let Some((x, y, f)) = crossing_at(path, line, bbox) else { continue };
                if area.is_some_and(|a| !in_box(a, lon_u(x), lat_u(y))) {
                    continue;
                }
                cross_pairs(x, y, f, &mut names, &mut rows);
            }
            rows
        }));
    });
    out
}

fn env_usize(k: &str) -> Option<f64> {
    std::env::var(k).ok().filter(|v| !v.is_empty()).map(|v| v.parse::<f64>().unwrap_or_else(|_| fail(&format!("{k}={v}: want a number"))))
}

pub fn run(src: &str, out: &str) {
    let t0 = Instant::now();
    let index: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(format!("{src}/index.json")).unwrap_or_else(|e| fail(&format!("{src}/index.json: {e}")))).unwrap_or_else(|e| fail(&format!("{src}/index.json: {e}")));
    let format = index["format"].as_str().unwrap_or("").to_string();
    if !["goblin-14", "goblin-15", "goblin-16", "goblin-17"].contains(&format.as_str()) {
        fail(&format!("{src}: format {format}: goblin-14 to 16 only (#785)"));
    }
    let parts: Vec<(String, u64)> = match (&crate::packparts::parts_value(src, &index), &index["pack"]) {
        (serde_json::Value::Array(ps), _) => ps.iter().enumerate().map(|(i, p)| match p {
            serde_json::Value::Number(n) => (format!("tiles.{i}.pack"), n.as_u64().unwrap()),
            p => (p["file"].as_str().unwrap().to_string(), p["start"].as_u64().unwrap()),
        }).collect(),
        (_, serde_json::Value::String(f)) => vec![(f.clone(), 0)],
        _ => fail(&format!("{src}: no packed tiles")),
    };
    let tiles = tile_list(src, &index);
    // What packs these are (#1331): their tiles and the tiles' bytes, a reader's to match (sql-rs
    // tiles.rs packs: index.json's tiles count and pieces bytes). Not their parts: where a block
    // is counts across them.
    let packs = format!("{}/{}", tiles.len(), tiles.iter().map(|t| t.head + t.way_names + t.chunks.iter().sum::<u64>() + t.big).sum::<u64>());
    // (The word index's features, on disk till the end, by where their blocks are.)
    let end = tiles.iter().map(|t| t.offset + t.head + t.way_names + t.chunks.iter().sum::<u64>() + t.big + 1).max().unwrap_or(1);
    let _ = std::fs::create_dir_all(out);
    let _ = WORDS.set(crate::words::Spill::new(out, end).unwrap_or_else(|e| fail(&format!("names: {out}/words.tmp: {e}"))));
    // (A part opened for each read: the planet's pack has thousands, past the open files allowed.)
    // (A read may span parts: a tile too big for one is cut across several, #534.)
    let pack = crate::packparts::PackParts { list: parts.iter().map(|(f, s)| (format!("{src}/{f}"), *s)).collect() };
    let read = |off: u64, n: u64| -> Vec<u8> { pack.read(off, n) };
    // A tile's records, of every chunk (poi's in pieces: each apart), those with a name or a
    // house number (none other is read for anything).
    // (want: whether a chunk's worth decoding, from its bytes.)
    // (With each, where its block is (#1331): its start in the pack, its length, and its place
    // among its tile's blocks as the edits table counts them, sql-rs tiles.rs src_of.)
    let decode_at = |k: usize, want: &dyn Fn(&[u8]) -> bool, keep: &dyn Fn(&tiledec::Strings, &[(u32, tiledec::Val)]) -> bool| -> Vec<(Tile, String)> {
        let t = &tiles[k];
        let mut at = t.offset + t.head + t.way_names;
        let (mut out, mut nth) = (Vec::new(), 0u64);
        for (i, &n) in t.chunks.iter().enumerate() {
            // (poi's pieces, another theme's blocks (#724): each packed on its own.)
            let sizes = if i == 0 { t.pieces.clone().unwrap_or_else(|| vec![n]) } else { t.blocks.get(i).filter(|b| !b.is_empty()).cloned().unwrap_or_else(|| vec![n]) };
            for m in sizes {
                let start = at;
                at += m;
                let counted = if i == 0 { t.pieces.is_some() } else { m > 0 };
                let src = if counted && m > 0 { 1 + ((k as u64) << 20 | nth) } else { 0 };
                nth += counted as u64;
                if m == 0 {
                    continue;
                }
                let raw = crate::pack::unpack(&read(start, m));
                if want(&raw) {
                    out.push((tiledec::decode(&raw, keep), format!("{}.{}.{}", base36(start as usize), base36(m as usize), base36(src as usize))));
                }
            }
        }
        out
    };
    let decode_tile = |k: usize, want: &dyn Fn(&[u8]) -> bool, keep: &dyn Fn(&tiledec::Strings, &[(u32, tiledec::Val)]) -> bool| -> Vec<Tile> {
        decode_at(k, want, keep).into_iter().map(|t| t.0).collect()
    };

    let boxes: Option<Vec<[f64; 4]>> = std::env::var("BBOX").ok().filter(|v| !v.is_empty()).map(|v| {
        v.split(';').map(|one| {
            let b: Vec<f64> = one.split(',').map(|x| x.trim().parse::<f64>().unwrap_or(f64::NAN)).collect();
            if b.len() != 4 || b.iter().any(|x| !x.is_finite()) {
                fail(&format!("BBOX={v}: want west,south,east,north (or several, by ;)"));
            }
            [b[0], b[1], b[2], b[3]]
        }).collect()
    });
    // (All of them's box: for what's tested against one, the crossings and boundaries.)
    let bbox: Option<[f64; 4]> = boxes.as_ref().map(|bs| bs.iter().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]));
    let meets_boxes = |o: &[f64; 4]| boxes.as_ref().is_none_or(|bs| bs.iter().any(|b| o[0] <= b[2] && o[2] >= b[0] && o[1] <= b[3] && o[3] >= b[1]));
    // (A place's cut has only the tiles its outline meets: where each starts in the pack.)
    let kept: Option<FxHashSet<u64>> = index["region"]["tiles"].as_array().map(|a| a.iter().filter_map(|v| v.as_u64()).collect());
    let wanted_tile = |k: usize| meets_boxes(&tiles[k].bbox) && kept.as_ref().is_none_or(|s| s.contains(&tiles[k].offset));
    // (A region's cut's huge shapes it has only the coarse outline of, missing its box (#905,
    // tools/furfle): "w123", none of its towns in them.)
    let left: FxHashSet<String> = index["region"]["left"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    // The named streets of the tiles (CROSSINGS=tiles, a cut's), as goblin-rs crossings has a
    // GOB's: each one's name and line. (One whose shape is apart, huge, by its tile's head.)
    let streets = || -> Vec<(String, Vec<Pt>)> {
        // (A name of digits alone is a number there: 11.)
        let of_key = |s: &tiledec::Strings, tags: &[(u32, tiledec::Val)], key: &str| tags.iter().find(|(k, _)| s[*k as usize] == *key).map(|(_, v)| match v { tiledec::Val::S(i) => s[*i as usize].to_string(), tiledec::Val::N(n) => n.to_string() });
        let street = |s: &tiledec::Strings, tags: &[(u32, tiledec::Val)]| of_key(s, tags, "highway").is_some_and(|h| crate::crossings::ROADS.contains(&h.as_str())) && of_key(s, tags, "name").is_some_and(|n| !n.is_empty());
        let has = |raw: &[u8]| raw.windows(7).any(|w| w == b"highway");
        let line = |g: Option<Geom>| match g { Some(Geom::Line(tiledec::LINESTRING, l)) => Some(l), _ => None };
        (0..tiles.len()).filter(|&k| wanted_tile(k)).collect::<Vec<_>>().into_par_iter().flat_map_iter(|k| {
            let (mut out, mut apart) = (Vec::new(), FxHashMap::default());
            for mut tile in decode_tile(k, &has, &street) {
                for r in std::mem::take(&mut tile.recs).into_iter().filter(|r| r.t == 1) {
                    let name = tile.get(&r, "name").unwrap().into_owned();
                    if r.g.is_none() {
                        apart.insert(r.id as u64, name);
                    } else if let Some(l) = line(r.g) {
                        out.push((name, l));
                    }
                }
            }
            let t = &tiles[k];
            if !apart.is_empty() && t.big > 0 && t.head > 0 {
                let head: serde_json::Value = serde_json::from_slice(&crate::pack::unpack(&read(t.offset, t.head))).unwrap_or_else(|e| fail(&format!("names: tile {k}'s head: {e}")));
                let end = t.offset + t.head + t.way_names + t.chunks.iter().sum::<u64>();
                for b in head["big"].as_array().map_or(&[][..], |v| v) {
                    let (Some("w"), Some(id), Some("g"), Some(len)) = (b[0].as_str(), b[1].as_u64(), b[2].as_str(), b[4].as_u64()) else { continue };
                    let Some(name) = apart.get(&id).filter(|_| !left.contains(&format!("w{id}"))) else { continue };
                    let shape = tiledec::decode(&crate::pack::unpack(&read(crate::themed::big_start(t.offset, end, &b[3]), len)), &|_, _| true);
                    if let Some(l) = line(shape.recs.into_iter().next().and_then(|r| r.g)) {
                        out.push((name.clone(), l));
                    }
                }
            }
            out
        }).collect()
    };
    // A tile's regions and countries among its huge shapes (#561; read apart from its records,
    // so decode_tile has none): those its head lists as admin_level 4 or 2, each read once
    // (its overview if it has one), simplified.
    let huge_seen: std::sync::Mutex<FxHashSet<(String, u64)>> = std::sync::Mutex::new(FxHashSet::default());
    let huge_admins = |k: usize| -> Vec<Admin> {
        let t = &tiles[k];
        if t.big == 0 || t.head == 0 {
            return Vec::new();
        }
        let unpack = crate::pack::unpack;
        let head: serde_json::Value = serde_json::from_slice(&unpack(&read(t.offset, t.head))).unwrap_or_else(|e| fail(&format!("names: tile {k}'s head: {e}")));
        let end = t.offset + t.head + t.way_names + t.chunks.iter().sum::<u64>();
        // ((type, id) -> [kind, at, length, level, name], an overview over its whole shape.)
        let mut want: FxHashMap<(String, u64), (String, u64, u64, usize, String, String)> = FxHashMap::default();
        for b in head["big"].as_array().map(|v| v.as_slice()).unwrap_or(&[]) {
            let tags = &b[5];
            let level = tags["admin_level"].as_str().and_then(|v| ADMIN_LEVELS.iter().position(|&l| l == v));
            let shown = tags["name:en"].as_str().or(tags["name"].as_str()).map(|v| v.trim().to_string()).unwrap_or_default();
            let (Some(level), false, Some("administrative"), true) = (level, shown.is_empty(), tags["boundary"].as_str(), an_area(tags["type"].as_str())) else { continue };
            // (With BBOX, not one that misses it: no town in the box is in it, and a region's
            // cut, tools/furfle, hasn't its shape.)
            let meets = |o: &[f64; 4]| b[6].as_array().map(|v| v.iter().filter_map(|x| x.as_f64()).collect::<Vec<_>>()).filter(|v| v.len() == 4).is_none_or(|v| v[0] <= o[2] && v[2] >= o[0] && v[1] <= o[3] && v[3] >= o[1]);
            if boxes.as_ref().is_some_and(|bs| !bs.iter().any(|o| meets(o))) {
                continue;
            }
            let (Some(ty), Some(id), Some(kind), Some(_), Some(len)) = (b[0].as_str(), b[1].as_u64(), b[2].as_str(), b[3].as_i64(), b[4].as_u64()) else { continue };
            // (Where in the pack: another tile's, #930, where the head says so.)
            let at = crate::themed::big_start(t.offset, end, &b[3]);
            if kind == "c" || left.contains(&format!("{ty}{id}")) {
                continue;
            }
            let code = iso_code(&|k: &str| tags[k].as_str().map(str::to_string));
            let e = want.entry((ty.to_string(), id)).or_insert_with(|| (kind.to_string(), at, len, level, shown.clone(), code.clone()));
            if kind == "o" {
                *e = (kind.to_string(), at, len, level, shown, code);
            }
        }
        let mut out = Vec::new();
        for (key, (_, at, len, level, name, code)) in want {
            if !huge_seen.lock().unwrap().insert(key) {
                continue;
            }
            let shape = tiledec::decode(&unpack(&read(at, len)), &|_, _| true);
            let refs: Vec<&Vec<Pt>> = match shape.recs.first().and_then(|r| r.g.as_ref()) {
                Some(Geom::Lines(_, rs)) => rs.iter().collect(),
                Some(Geom::Polygons(ps)) => ps.iter().flatten().collect(),
                _ => Vec::new(),
            };
            let m2: f64 = refs.iter().map(|r| ring_m2(r)).sum::<f64>().max(0.0);
            let rings: Vec<Vec<Pt>> = refs.iter().filter(|r| r.len() >= 4).map(|r| crate::simplify::ring(r, ADMIN_TOL_M).0).filter(|r| r.len() >= 4).collect();
            if !rings.is_empty() {
                let bbox = rings.iter().flatten().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
                out.push(Admin { level, bnd: Bnd { name, rings: Rings::of(&rings.iter().collect::<Vec<_>>()), bbox, m2 }, code });
            }
        }
        out
    };

    let jobs = env_usize("JOBS").map(|v| v as usize).filter(|&v| v > 0).unwrap_or_else(|| std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1));
    rayon::ThreadPoolBuilder::new().num_threads(jobs).build_global().unwrap();
    let areas_env = std::env::var("AREAS").ok().filter(|v| !v.is_empty());
    let multi = areas_env.is_some();
    let mut areas: Vec<Area> = match &areas_env {
        None => vec![Area { id: String::new(), bx: [-180.0, -90.0, 180.0, 90.0], tiles: vec![] }],
        Some(p) => {
            let bad = || -> ! { fail(&format!("AREAS={p}: want a list of at most {} areas, each {{ box: [w, s, e, n] }}", 36 * 36)) };
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap_or_else(|_| bad())).unwrap_or_else(|_| bad());
            let list = v.as_array().filter(|l| !l.is_empty() && l.len() <= 36 * 36).unwrap_or_else(|| bad());
            list.iter().map(|a| {
                let b = a["box"].as_array().filter(|b| b.len() == 4 && b.iter().all(|x| x.as_f64().is_some_and(f64::is_finite))).unwrap_or_else(|| bad());
                Area { id: String::new(), bx: std::array::from_fn(|i| b[i].as_f64().unwrap()), tiles: vec![] }
            }).collect()
        }
    };
    for (i, a) in areas.iter_mut().enumerate() {
        a.id = format!("{:0>2}", base36(i));
    }
    if let Some(only) = std::env::var("AREAS_ONLY").ok().filter(|v| !v.is_empty()) {
        let want: Vec<usize> = only.split(',').map(|x| x.trim().parse::<f64>().ok().filter(|v| v.fract() == 0.0 && *v >= 0.0 && (*v as usize) < areas.len()).map(|v| v as usize).unwrap_or_else(|| fail(&format!("AREAS_ONLY={only}: want places in the list of AREAS")))).collect();
        if !multi {
            fail(&format!("AREAS_ONLY={only}: want places in the list of AREAS"));
        }
        areas = areas.into_iter().enumerate().filter(|(i, _)| want.contains(i)).map(|(_, a)| a).collect();
    }
    let touches = |b: &[f64; 4], c: &[f64; 4]| b[0] <= c[2] && b[2] >= c[0] && b[1] <= c[3] && b[3] >= c[1];
    for a in areas.iter_mut() {
        a.tiles = (0..tiles.len()).filter(|&k| touches(&tiles[k].bbox, &a.bx) && wanted_tile(k)).collect();
    }
    if !areas.iter().any(|a| !a.tiles.is_empty()) {
        fail(&format!("{src}: no tiles in {}", if bbox.is_some() { format!("BBOX={}", std::env::var("BBOX").unwrap()) } else { "the areas".into() }));
    }
    let cfg = Cfg {
        part_max: env_usize("PART_MAX").unwrap_or(4e6) as u64,
        page: env_usize("PAGE").map(|v| v as usize).unwrap_or(PAGE_DEFAULT),
    };
    if cfg.part_max == 0 || cfg.page == 0 {
        fail("PART_MAX, PAGE: want numbers");
    }
    println!("{} tiles, {jobs} threads", tiles.len());
    let qrank = std::env::var("QRANK").ok().filter(|v| !v.is_empty());
    if qrank.is_none() {
        fail("names: QRANK=qrank.db (github.com/hikeratlas/qrank/releases/download/latest/qrank.db: how well known each place is), or QRANK=none");
    }
    if let Some(p) = qrank.filter(|p| p != "none") {
        let t = Instant::now();
        let q = crate::qrank::read_qrank(&p);
        println!("qrank: {} ids in {:.0} s", crate::qrank::told(&q), t.elapsed().as_secs_f64());
        let _ = QRANK.set(q);
    }
    {
        let t = Instant::now();
        let touches = |b: &[f64; 4], c: &[f64; 4]| b[0] <= c[2] && b[2] >= c[0] && b[1] <= c[3] && b[3] >= c[1];
        let seen = std::sync::Mutex::new(FxHashSet::default());
        let got: Vec<(Vec<Town>, Vec<Bnd>, Vec<Admin>)> = (0..tiles.len()).into_par_iter().filter(|&k| wanted_tile(k)).map(|k| {
            // (Those of them that are a place or a boundary, towns_of's; and most chunks have none:
            // no such tag among their strings.)
            let want = |raw: &[u8]| {
                let mut has = [false; 4];
                tiledec::strings(raw).any(|s| {
                    match s {
                        b"place" => has[0] = true,
                        b"city" | b"town" | b"village" | b"hamlet" => has[1] = true,
                        b"boundary" => has[2] = true,
                        b"administrative" => has[3] = true,
                        _ => return false,
                    }
                    has[0] && has[1] || has[2] && has[3]
                })
            };
            let keep = |strings: &tiledec::Strings, tags: &[(u32, tiledec::Val)]| tags.iter().any(|(k, _)| matches!(&strings[*k as usize], "place" | "boundary")) && keep_rec(strings, tags);
            let (a, b, mut c) = towns_of(&decode_tile(k, &want, &keep), &seen);
            c.extend(huge_admins(k));
            (a, b, c)
        }).collect();
        let read_s = t.elapsed().as_secs_f64();
        // (#646: the boundaries' shapes, the packs keeping none: from goblin-rs themed's
        // BOUNDARIES file, or from the sidecar itself, SIDECAR=dir.)
        let bounds_file = std::env::var("BOUNDARIES").ok().filter(|v| !v.is_empty());
        let side: Vec<(Vec<Bnd>, Vec<Admin>)> = match (bounds_file, std::env::var("SIDECAR").ok().filter(|v| !v.is_empty())) {
            (Some(path), _) => {
                // (Its zstd frames, ~16 MB of tiles' groups each, whole groups: found by their
                // blocks' headers, then each read, decompressed and its groups' boundaries
                // made on all cores at once: the planet's, whole, was more than the memory
                // it had, and one thread decompressing it kept the others waiting.)
                use std::os::unix::fs::FileExt;
                let bad = |e: std::io::Error| -> ! { fail(&format!("BOUNDARIES={path}: {e}")) };
                let f = std::fs::File::open(&path).unwrap_or_else(|e| bad(e));
                let size = f.metadata().unwrap_or_else(|e| bad(e)).len();
                let frames = zstd_frames(&f, size).unwrap_or_else(|e| bad(e));
                let per: Vec<Vec<(Vec<Bnd>, Vec<Admin>)>> = frames
                    .par_iter()
                    .enumerate()
                    .map(|(i, &(at, len))| {
                        let mut z = vec![0u8; len as usize];
                        f.read_exact_at(&mut z, at).unwrap_or_else(|e| bad(e));
                        let b = zstd::decode_all(&z[..]).unwrap_or_else(|e| bad(e));
                        let mut at = 0usize;
                        if i == 0 {
                            if !b.starts_with(BOUNDARIES_MAGIC) {
                                fail(&format!("BOUNDARIES={path}: not goblin-rs themed's boundaries"));
                            }
                            at = 4;
                        }
                        // (Each tile's: its bbox, its length, then its bytes.)
                        let mut out = Vec::new();
                        while at < b.len() {
                            let tb: [f64; 4] = std::array::from_fn(|i| f64::from_le_bytes(b[at + 8 * i..at + 8 * i + 8].try_into().unwrap()));
                            let n = u64::from_le_bytes(b[at + 32..at + 40].try_into().unwrap()) as usize;
                            if bbox.is_none_or(|o| touches(&tb, &o)) {
                                out.push(boundaries_of(&b[at + 40..at + 40 + n], &seen));
                            }
                            at += 40 + n;
                        }
                        out
                    })
                    .collect();
                per.into_iter().flatten().collect()
            }
            (None, None) => Vec::new(),
            (None, Some(dir)) => {
                let si: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(format!("{dir}/index.json")).unwrap_or_else(|e| fail(&format!("SIDECAR={dir}: {e}")))).unwrap_or_else(|e| fail(&format!("SIDECAR={dir}: {e}")));
                let ext = si["tileExt"].as_str().unwrap_or("json.zst").to_string();
                let list: Vec<(String, [f64; 4])> = si["tiles"].as_array().map(|ts| ts.iter().map(|t| (t["tip"].to_string(), std::array::from_fn(|i| num_of(&t["bbox"][i], "a sidecar tile's bbox")))).collect()).unwrap_or_default();
                list.into_par_iter().filter(|(_, b)| bbox.is_none_or(|o| touches(b, &o))).map(|(tip, _)| boundaries_of(&boundaries_bin(&crate::themed::tile_records(&dir, &ext, &tip)), &seen)).collect()
            }
        };
        let got: Vec<(Vec<Town>, Vec<Bnd>, Vec<Admin>)> = got.into_iter().chain(side.into_iter().map(|(b, a)| (Vec::new(), b, a))).collect();
        let (mut list, mut bnds, mut admins) = (Vec::new(), Vec::new(), Vec::new());
        for (a, b, c) in got {
            list.extend(a);
            bnds.extend(b);
            admins.extend(c);
        }
        let n_bnds = bnds.len();
        let n_admins = [0, 1].map(|l| admins.iter().filter(|a| a.level == l).count());
        let admin_points: usize = admins.iter().map(|a| a.bnd.rings.len()).sum();
        let bounds_s = t.elapsed().as_secs_f64();
        let towns = Towns::new(list, bnds, admins);
        let with = [0, 1].map(|l| towns.admins.iter().filter(|a| !a[l].is_empty()).count());
        println!("towns: {}, {} with their areas (of {n_bnds} boundaries), {} with a region (of {}), {} with a country (of {}; {admin_points} points), in {:.0} s (tiles {read_s:.1} s, boundaries {:.1} s, matched {:.1} s)", towns.list.len(), towns.shapes.len(), with[0], n_admins[0], with[1], n_admins[1], t.elapsed().as_secs_f64(), bounds_s - read_s, t.elapsed().as_secs_f64() - bounds_s);
        let _ = TOWNS.set(towns);
        // (The boundaries no town's, gigabytes.)
        crate::give_back();
    }

    let kinds = Kinds::of(NAME_KINDS);
    // (And the address rows' kinds, a list of their own: index.json's addrkinds, #906.)
    let addr_kinds = Kinds::of(ADDR_KINDS);

    let cross_path = std::env::var("CROSSINGS").ok().filter(|v| !v.is_empty());
    std::fs::create_dir_all(out).unwrap_or_else(|e| fail(&format!("names: {out}: {e}")));
    // (With areas, each one's crossings in a file of its own: #461.)
    let cross_dir = format!("{out}/cross.tmp");
    let of_tiles = cross_path.as_deref() == Some("tiles");
    let streets = if of_tiles { streets() } else { Vec::new() };
    let cross_files = cross_path.as_ref().filter(|_| multi && !of_tiles).map(|p| split_crossings(p, bbox, &areas, &cross_dir));
    let mut cross_t = cross_path.as_ref().map(|_| Table::new("cross", out));
    let mut addresses_t = Table::new("addresses", out);
    let tier_dir = format!("{out}/tiers.tmp");
    std::fs::create_dir_all(&tier_dir).unwrap_or_else(|e| fail(&format!("names: {tier_dir}: {e}")));
    // (Each area's keys, for the areas table: with areas, and no more than a mask has bits.)
    let masked = multi && areas.iter().filter(|a| !a.tiles.is_empty()).count() <= 64;
    let areas_dir = format!("{out}/areas.tmp");
    if masked {
        std::fs::create_dir_all(&areas_dir).unwrap_or_else(|e| fail(&format!("names: {areas_dir}: {e}")));
    }
    let mut area_spills: Vec<Spill> = Vec::new();
    let mut tables = [Table::new("names", out), Table::new("local", out)];
    let (names_t, local_t) = tables.split_at_mut(1);
    let (names_t, local_t) = (&mut names_t[0], &mut local_t[0]);
    let mut built: Vec<(String, [f64; 4])> = Vec::new();
    let mut qranks: Vec<(u32, u32, u8)> = Vec::new();
    // (Each area's rows spilled for the planet's table.)
    let mut tier_spills: Vec<Spill> = Vec::new();
    // (Every area's starts of local cells with too many rows to read: the tiers' groups kept.)
    let mut local_full: FxHashSet<String> = FxHashSet::default();
    let no_kinds = Kinds::of("");
    for (ai, area) in areas.iter().enumerate() {
        if area.tiles.is_empty() {
            println!("area {}: no tiles", area.id);
            continue;
        }
        let pre = format!("{}~", area.id);
        let t1 = Instant::now();
        // (The biggest tiles first, each worker taking the next: a big one last, still being
        // read while the rest wait, was most of a city's stall. Kept in the tiles' order.)
        let mut by_size: Vec<usize> = (0..area.tiles.len()).collect();
        by_size.sort_by_key(|&i| std::cmp::Reverse(tiles[area.tiles[i]].chunks.iter().sum::<u64>()));
        let next = std::sync::atomic::AtomicUsize::new(0);
        let slots: Vec<std::sync::Mutex<Option<Rows>>> = (0..area.tiles.len()).map(|_| std::sync::Mutex::new(None)).collect();
        rayon::scope(|s| {
            for _ in 0..jobs {
                s.spawn(|_| loop {
                    let j = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(&i) = by_size.get(j) else { break };
                    let (chunks, at): (Vec<Tile>, Vec<String>) = decode_at(area.tiles[i], &|_| true, &keep_rec).into_iter().unzip();
                    let mut r = rows_of(&chunks, &at);
                    if multi {
                        r.names.retain(|x| row_in(&area.bx, x, 8));
                        r.addrs.retain(|x| row_in(&area.bx, x, 6));
                        r.lines.retain(|x| row_in(&area.bx, x, 8));
                    }
                    *slots[i].lock().unwrap() = Some(r);
                });
            }
        });
        let got: Vec<Rows> = slots.into_iter().map(|m| m.into_inner().unwrap().unwrap()).collect();
        let (mut names, mut addrs, mut lines) = (Vec::new(), Vec::new(), Vec::new());
        for r in got {
            names.extend(r.names);
            addrs.extend(r.addrs);
            lines.extend(r.lines);
            qranks.extend(r.qranks);
        }
        println!("area {}: read {} tiles in {:.0} s", area.id, area.tiles.len(), t1.elapsed().as_secs_f64());
        let step = |what: &str, t: &mut Instant| { println!("  {what}: {:.1} s", t.elapsed().as_secs_f64()); *t = Instant::now(); };
        let mut ts = Instant::now();
        if let (Some(p), Some(t)) = (&cross_path, cross_t.as_mut()) {
            let mut rows = match &cross_files {
                None if of_tiles => {
                    let (mut seen, mut rows) = (FxHashMap::default(), Vec::new());
                    for (x, y, names) in crossings_of(&streets).iter().filter(|c| {
                        let (lng, lat) = (lon_u(c.0), lat_u(c.1));
                        bbox.is_none_or(|b| lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3]) && (!multi || in_box(&area.bx, lng, lat))
                    }) {
                        cross_pairs(*x, *y, names.iter().copied(), &mut seen, &mut rows);
                    }
                    rows
                }
                Some(files) => cross_rows(&files[ai], None, Some(&area.bx)),
                None => cross_rows(p, bbox, multi.then_some(&area.bx)),
            };
            sort16(&mut rows);
            t.add(&pre, &dedupe(rows), &no_kinds, &cfg);
            step("cross rows", &mut ts);
        }
        // Each table written (its blocks compressed) while the next
        // one's rows are worked out: four files, the same bytes as one after another.
        let (local_t, names_t) = (&mut *local_t, &mut *names_t);
        let addresses_t = &mut addresses_t;
        let n = std::thread::scope(|scope| {
        let (pre, cfg, addr_kinds) = (&pre, &cfg, &addr_kinds);
        sort16(&mut addrs);
        // (A thing in two tiles, once.)
        addrs.dedup();
        step("addr rows", &mut ts);
        scope.spawn(move || write_addrs(addrs, pre, cfg, addr_kinds, addresses_t));
        sort16(&mut lines);
        names.par_extend(merge_lines(&lines).into_par_iter().flat_map_iter(|r| {
            let t = r.find('\t').unwrap();
            // (Where its blocks are under its whole name alone, and not an alias's: unref.)
            let mut fs = r[t + 1..].split('\t');
            let (primary, also) = (fs.next().unwrap_or(""), fs.next().unwrap_or(""));
            let refs = has_refs(primary, also);
            r[..t].split(KEYS).enumerate().map(|(i, k)| keyed(k, if i == 0 && refs { &r[t + 1..] } else { unref(&r[t + 1..]) })).collect::<Vec<_>>()
        }));
        drop_rows(lines);
        step("lines merged", &mut ts);
        sort16(&mut names);
        let all = Arc::new(with_towns(dedupe(names)));
        // (Let go of by the last of the tables written from it, on every core.)
        let done = |all: Arc<Vec<String>>| if let Ok(rows) = Arc::try_unwrap(all) { drop_rows(rows) };
        step("names sorted", &mut ts);
        let lone: FxHashMap<&str, usize> = all
            .par_iter()
            .fold(FxHashMap::default, |mut m: FxHashMap<&str, usize>, r| {
                let k = key_of(r);
                if !k.contains(' ') {
                    *m.entry(k).or_default() += utf16_len(body(r)) + 1;
                }
                m
            })
            .reduce(FxHashMap::default, |mut a, b| {
                for (k, n) in b {
                    *a.entry(k).or_default() += n;
                }
                a
            });
        let mut unread: Vec<&str> = lone.iter().filter(|(_, &n)| n > NAMED_BLOCKS * BLOCK_UNIT).map(|(k, _)| *k).collect();
        // (In the order names.mjs lists them: as first met.)
        // (Theirs only: rows of a key are side by side, sorted, so where its first is.)
        let first_at: FxHashMap<&str, usize> = unread.iter().map(|&k| (k, all.partition_point(|r| cmp16(key_of(r), k) == Ordering::Less))).collect();
        unread.sort_by_key(|k| first_at[k]);
        let unread_set: FxHashSet<&str> = unread.iter().copied().collect();
        // (Not copies of them, each with its cell, but their order: by_cell.)
        let (heads, order) = by_cell(all.len(), |i| (name_fields(&all[i])[4].parse::<u32>().unwrap_or(0) & 2 != 0).then(|| row_cell(&all[i])));
        local_full.extend(local_overflow(&heads, &order, &all));
        step("local rows", &mut ts);
        let kinds = &kinds;
        let rows = all.clone();
        scope.spawn(move || {
            local_t.add_with(pre, order.len(), |i| (heads[order[i].0 as usize].as_str(), rows[order[i].1 as usize].as_str()), kinds, cfg);
            done(rows);
        });
        {
            tier_spills.push(spill_rows(&format!("{tier_dir}/{}.zst", area.id), &tier_rows(&all)));
            step("tier rows", &mut ts);
        }
        // top: per cell and first 3 letters, the 8 likeliest, at most 3 of a name.
        let later = |r: &str| {
            let f: Vec<&str> = r.split('\t').collect();
            let v = if f[2].is_empty() { f[1] } else { f[2] };
            name_keys(v).first().map(|k| k.as_str()) != Some(f[0])
        };
        // (On every core: each with a segmenter of its own, for later words in CJK.)
        // (Their places in `all`, not copies: the area's biggest rows held once, #461.)
        let all_n = all.len();
        let name_rows: Vec<u32> = (0..all_n as u32).into_par_iter().filter(|&i| {
            let r = all[i as usize].as_str();
            !unread_set.contains(key_of(r)) || !later(r)
        }).collect();
        if !unread.is_empty() {
            println!("names {}: {} rows of later words left out: {}", area.id, all_n - name_rows.len(), unread.iter().take(30).copied().collect::<Vec<_>>().join(", "));
        }
        let n = name_rows.len();
        drop((unread_set, unread, lone, first_at));
        // (Its keys, once each, and its place among the areas built: the areas table's.)
        let keys = masked.then(|| {
            let mut keys: Vec<String> = Vec::new();
            for &i in &name_rows {
                let k = key_of(&all[i as usize]);
                if keys.last().is_none_or(|l| key_of(l) != k) {
                    // (Three fields empty: merge_spilled keeps rows alike in their first four together.)
                    keys.push(format!("{k}\t\t\t\t{}", built.len()));
                }
            }
            spill_rows(&format!("{areas_dir}/{}.zst", area.id), &keys)
        });
        step("area keys", &mut ts);
        step("names rows", &mut ts);
        names_t.add_with(pre, n, |i| ("", all[name_rows[i] as usize].as_str()), kinds, cfg);
        done(all);
        (n, keys)
        });
        let (n, keys) = n;
        area_spills.extend(keys);
        step("written", &mut ts);
        // (Of this area's tiles: the next reads its own. Kept, the planet's were gigabytes.)
        *ALIAS_WORDS.lock().unwrap() = Default::default();
        *ADDR_WORDS.lock().unwrap() = Default::default();
        built.push((area.id.clone(), area.bx));
        println!("area {}: {} tiles, {n} names rows, {:.0} s", area.id, area.tiles.len(), t1.elapsed().as_secs_f64());
    }
    if cross_files.is_some() {
        std::fs::remove_dir_all(&cross_dir).unwrap_or_else(|e| fail(&format!("names: {cross_dir}: {e}")));
    }
    let tiers_t = {
        let t = Instant::now();
        let mut table = Table::new("tiers", out);
        let chunk = env_usize("MERGE_CHUNK").map(|v| v as usize).unwrap_or(2_000_000).max(1);
        tier_merge(&tier_spills, &local_full, chunk, |rows| table.add("", rows, &kinds, &cfg));
        std::fs::remove_dir_all(&tier_dir).unwrap_or_else(|e| fail(&format!("names: {tier_dir}: {e}")));
        println!("tiers: {} rows, from {} areas in {:.0} s", table.rows, tier_spills.len(), t.elapsed().as_secs_f64());
        table
    };
    let areas_t = masked.then(|| {
        let t = Instant::now();
        let mut table = Table::new("areas", out);
        let chunk = env_usize("MERGE_CHUNK").map(|v| v as usize).unwrap_or(2_000_000).max(1);
        area_merge(&area_spills, chunk, |rows| table.add("", rows, &no_kinds, &cfg));
        std::fs::remove_dir_all(&areas_dir).unwrap_or_else(|e| fail(&format!("names: {areas_dir}: {e}")));
        println!("areas: {} rows, from {} areas in {:.0} s", table.rows, area_spills.len(), t.elapsed().as_secs_f64());
        table
    });
    // (cells: its rows' points are cells of the map data's grid, #805; before, 1e-5°.)
    let mut j = format!("{{\"format\":\"names-11\",\"block\":{BLOCK},\"cells\":true,\"source\":");
    j.push_str(&serde_json::to_string(if index["source"].is_null() { &serde_json::Value::Null } else { &index["source"] }).unwrap());
    j.push_str(",\"sidecar\":");
    json::string(&mut j, &format);
    // (The packs its rows' blocks are in, #1331: a reader takes them as where those are only from
    // these. Their tiles, their bytes, their parts: another packing's, not all the same.)
    j.push_str(",\"packs\":");
    json::string(&mut j, &packs);
    j.push_str(",\"marks\":true");
    j.push_str(",\"kinds\":");
    j.push_str(&serde_json::to_string(&kinds.list).unwrap());
    // (Its address rows with ids, #777: addrids.)
    // (And each a thing's, with its kind, #906: addrkinds.)
    j.push_str(",\"addrids\":true,\"addrkinds\":");
    j.push_str(&serde_json::to_string(&addr_kinds.list).unwrap());
    j.push_str(",\"areas\":[");
    for (i, (id, b)) in built.iter().enumerate() {
        if i > 0 {
            j.push(',');
        }
        j.push_str("{\"id\":");
        json::string(&mut j, id);
        j.push_str(",\"box\":[");
        for (n, v) in b.iter().enumerate() {
            if n > 0 {
                j.push(',');
            }
            json::num(&mut j, *v);
        }
        j.push_str("]}");
    }
    j.push(']');
    // (Where QRank was read: each wikidata's rank, by cell, for a region's cut: #596.)
    if QRANK.get().is_some() {
        j.push_str(",\"qrank\":");
        j.push_str(&write_qrank_cells(out, qranks));
    }
    j.push_str(",\"license\":");
    j.push_str(&crate::licence::said().to_string());
    j.push_str(",\"tables\":{");
    let towns_t = TOWNS.get().map(|towns| {
        let mut t = Table::new("towns", out);
        t.add("", &towns.rows(), &no_kinds, &cfg);
        t
    });
    let [names_t, local_t] = tables;
    for (i, t) in [names_t, local_t].into_iter().chain([tiers_t]).chain(cross_t).chain([addresses_t]).chain(towns_t).chain(areas_t).enumerate() {
        if i > 0 {
            j.push(',');
        }
        let _ = write!(j, "\"{}\":", t.name);
        j.push_str(&t.finish(&cfg));
    }
    j.push_str("}}");
    std::fs::write(format!("{out}/index.json"), j).unwrap_or_else(|e| fail(&format!("names: {out}/index.json: {e}")));
    // (The word index, #1331.)
    if let Some(spill) = WORDS.get() {
        println!("{}", spill.finish().unwrap_or_else(|e| fail(&format!("names: {out}/words: {e}"))));
    }
    if let Some((n, why)) = by_spaces_alone() {
        // (stderr: furfle cut shows only that of its steps, over its progress's line.)
        let over = if std::io::IsTerminal::is_terminal(&std::io::stderr()) { "\r\x1b[K" } else { "" };
        eprintln!("{over}names: {} CJK names found, and no node to find their words ({why}): the name index will be inaccurate for these entries", thousands(n));
    }
    println!("done in {:.0} s", t0.elapsed().as_secs_f64());
}

#[cfg(test)]
mod tests {
    // An airport's codes as its names, after NAMES' (#1325): an aerodrome's, written as codes.
    #[test]
    fn an_airports_codes_are_its_names() {
        let of = |tags: &[(&str, &str)]| {
            let tags: Vec<(String, String)> = tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            values_of(&|k: &str| tags.iter().find(|(t, _)| t == k).map(|(_, v)| Cow::Owned(v.clone())))
        };
        let (v, t) = of(&[("aeroway", "aerodrome"), ("name", "Toronto Pearson"), ("iata", "YYZ"), ("icao", "CYYZ"), ("faa", "YYZ")]);
        assert_eq!((v, t), (vec!["Toronto Pearson".to_string(), "YYZ".into(), "CYYZ".into()], vec![0, 7, 8]));
        assert_eq!(of(&[("aeroway", "aerodrome"), ("name", "Small Field"), ("faa", "2OH9")]).0, ["Small Field", "2OH9"]);
        // (Not written as one: not a name.)
        assert_eq!(of(&[("aeroway", "aerodrome"), ("name", "X"), ("iata", "none"), ("icao", "TC LID: CNR4")]).0, ["X"]);
        // (Not an aerodrome's.)
        assert_eq!(of(&[("place", "city"), ("name", "Toronto"), ("iata", "YTO")]).0, ["Toronto"]);
    }

    #[test]
    fn a_rivers_relation_keeps_its_square_from_its_ways() {
        // (Rows as names writes lines: keys, the row (its last field its point, then its id),
        // its box in 1e-5°. One square's three pieces of one river, alike to the last flag.)
        let row = |x: f64, osm: &str| {
            let (px, py) = to_u(x, 43.0);
            format!("moon river\tMoon River\t\twaterway=river\t5\t0\t\t\t{px}\t{py}{ID_MARK}0{osm}\t{}\t4300000\t{}\t4300100", (x * 1e5) as i64 - 50, (x * 1e5) as i64 + 50)
        };
        let ways = [row(-79.931, "w1"), row(-79.930, "w2")];
        let got = |rows: &[String]| { let mut r = rows.to_vec(); r.sort(); merge_lines(&r) };
        // (The way nearest the square's middle, of ways alone; the relation, with it, though further.)
        assert!(got(&ways).iter().all(|r| !r.ends_with("0r1")), "{:?}", got(&ways));
        let all = [ways[0].clone(), ways[1].clone(), row(-79.9315, "r1")];
        let out = got(&all);
        assert_eq!(out.len(), 1, "{out:?}");
        assert!(out[0].contains(&format!("{ID_MARK}0r1")), "{out:?}");
    }
    use super::*;
    use crate::qrank::{qrank_of, read_qrank};

    #[test]
    fn a_street_s_numbers_in_a_row_a_thing_each_with_its_kind() {
        // (#906: a building, its entrance and a node 50 m off are a number each, with their ids
        // and kinds.) (In cells, ~0.44 m at 43.46°: 113 of them ~50 m.)
        let (x, y) = to_u(-80.52, 43.46);
        let cell = format!("{LOCAL_ZOOM}/{}", cell_of(-80.52, 43.46, LOCAL_ZOOM));
        let (cx, cy) = cell_corner(&cell);
        let r = |number: &str, street: &str, city: &str, id: &str, kind: &str, x: i64, town: &str| format!("{}\t{number}\t{street}\t{city}\t{id}\t{kind}\t{x}\t{y}{TOWN_MARK}{town}", norm(street));
        let kinds = Kinds { list: Vec::new(), code: [("building=house".to_string(), "1a".to_string())].into_iter().collect() };
        let got = |rows: &[String]| { let mut v = rows.to_vec(); sort16(&mut v); street_rows(&v, &kinds) };
        let n = |n: &str, x: i64, id: &str| format!("{n},{},{},{id}", x - cx, y - cy);
        let rows = [r("35", "King Street", "Waterloo", "w2", "building=house", x, "z"), r("35", "King Street", "Waterloo", "n9", "entrance=main", x, "z"), r("9", "King Street", "Waterloo", "n1a", "", x - 113, "z")];
        assert_eq!(got(&rows), [format!("{cell}|king street\t\tWaterloo\t\x01entrance=main\x011a\tz\t{} {} {}", n("9", x - 113, "n1a"), n("35", x, "n9"), n("35", x, "w2"))]);
        // (One kind for all of them, once. As tagged, so 54-56 is one; its space and comma kept.)
        let rows = [r("54-56", "King Street", "", "w2", "building=house", x, ""), r("7 b, 8", "King Street", "", "w3", "building=house", x, "")];
        assert_eq!(got(&rows), [format!("{cell}|king street\t\t\t1a\t\t{} {}", n("7\x01b\x02\x018", x, "w3"), n("54-56", x, "w2"))]);
        // (Another spelling, city or town: a row of its own.)
        let rows = [r("1", "King Street", "", "w1", "", x, "z"), r("2", "KING STREET", "", "w2", "", x, "z"), r("3", "King Street", "Waterloo", "w3", "", x, "z"), r("4", "King Street", "", "w4", "", x, "y")];
        let rows = got(&rows);
        assert_eq!(rows.len(), 4);
        assert!(rows.iter().all(|r| key_of(r) == format!("{cell}|king street")) && rows.iter().any(|r| r.contains("\tKING STREET\t")), "{rows:?}");
    }

    /// The nearest town as a share of its reach, else within FAR_M: as looking at every one says.
    #[test]
    fn a_point_s_town_as_every_town_says() {
        let mut seed = 7u64;
        let mut rnd = move || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as f64 / (1u64 << 31) as f64
        };
        // (Round the equator, far north, and the grid's edges; some far apart, some a few m.)
        for (lon, lat, wide) in [(-80.5, 43.4, 0.8), (25.0, 70.0, 3.0), (0.0, 0.0, 0.3), (10.05, 50.05, 6.0)] {
            let list: Vec<Town> = (0..600).map(|i| {
                let place = TOWN_PLACES[[0, 1, 1, 2, 2, 2, 3, 3, 3, 3][(rnd() * 10.0) as usize]];
                let mut t = town(&format!("T{i}"), place, lon + (rnd() - 0.5) * wide, lat + (rnd() - 0.5) * wide / 2.0);
                t.id = i;
                t
            }).collect();
            let towns = Towns::new(list, Vec::new(), Vec::new());
            for _ in 0..3000 {
                let (x, y) = to_u(lon + (rnd() - 0.5) * wide * 1.5, lat + (rnd() - 0.5) * wide * 0.75);
                let k = libm::cos(lat_u(y) * PI / 180.0).max(0.05);
                let near = |share: bool| towns.list.iter().enumerate().map(|(i, t)| {
                    let d = ((lon_u(t.x) - lon_u(x)) * 111320.0 * k).hypot((lat_u(t.y) - lat_u(y)) * 110540.0);
                    (d / if share { reach(t.place) } else { FAR_M }, i as u32)
                }).filter(|v| v.0 < 1.0).min_by(|a, b| a.partial_cmp(b).unwrap()).map(|v| v.1);
                assert_eq!(towns.of(x, y), near(true).or_else(|| near(false)));
            }
        }
    }

    #[test]
    fn rows_sorted_and_written_as_js_would() {
        let mut v: Vec<String> = ["b", "a", "", "a\u{ffff}", "a\u{10000}", "a\u{e000}b", "\u{1f600}", "\u{ff21}", "\u{fb01}x", "aaaaaaaab", "aaaaaaaa", "aaaaaaaa\u{ff21}", "aaaaaaaa\u{1f600}", "aaaaaaa\u{ff21}", "aaaaaaa\u{1f600}", "é", "日本"].map(String::from).to_vec();
        let mut want = v.clone();
        want.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        sort16(&mut v);
        assert_eq!(v, want);
        for k in ["king street", "élan  way", "ßa ŉb", "日本 x", "", " a"] {
            let s = key_street(k);
            assert!(is_key_street(&s, k), "{k}");
            for other in [format!("{s}x"), s.to_lowercase() + "!", format!("x{s}")] {
                assert!(!is_key_street(&other, k), "{other}");
            }
        }
        let line = |key: &str, prev: &str| { let mut o = String::new(); line_of(&mut o, key, prev, &format!("{key}\trest")); o };
        assert_eq!(line("abc", "abd"), "2\tc\trest");
        assert_eq!(line("abc", "ab"), "2\tc\trest");
        assert_eq!(line("é", "è"), "0\té\trest"); // (alike but in their second byte)
        assert_eq!(line("a\u{1f600}b", "a\u{1f601}"), "2\t\u{fffd}b\trest"); // (half a pair)
        assert_eq!(line("a\u{1f600}b", "a\u{1f600}c"), "3\tb\trest");
        assert_eq!((utf16_len("aé日\u{1f600}"), int("-12\u{1e}w5"), int("305"), int("0\u{1f}")), (5, -12, 305, 0));
    }

    fn bnd(name: &str, w: f64, s: f64, e: f64, n: f64) -> Bnd {
        let rings = vec![vec![[w, s], [e, s], [e, n], [w, n], [w, s]]];
        let m2 = ring_m2(&rings[0]);
        Bnd { name: bnd_name(name), rings: Rings::of(&rings.iter().collect::<Vec<_>>()), bbox: [w, s, e, n], m2 }
    }
    fn with_hole(b: &mut Bnd) {
        let own: Vec<Pt> = (0..b.rings.len()).map(|i| b.rings.pts.get(i)).collect();
        b.rings = Rings::of(&[&own, &vec![[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6], [0.4, 0.4]]]);
    }
    fn all_of(rings: &[Vec<Pt>], x: f64, y: f64) -> bool {
        let mut inside = false;
        for w in rings.iter().flat_map(|r| r.windows(2)) {
            let (a, b) = (w[0], w[1]);
            if (a[1] > y) != (b[1] > y) && x < a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]) {
                inside = !inside;
            }
        }
        inside
    }
    #[test]
    fn shape_contains_as_even_odd_over_all_its_edges() {
        // (A star of long edges, each across many bands, and a hole: its bands' edges must
        // answer as all its edges do.)
        let star: Vec<Pt> = (0..=40).map(|i| {
            let a = i as f64 * std::f64::consts::PI / 20.0;
            let r = if i % 2 == 0 { 1.0 } else { 0.35 };
            [r * libm::cos(a), r * libm::sin(a)]
        }).collect();
        let hole = vec![[-0.1, -0.1], [0.1, -0.1], [0.1, 0.1], [-0.1, 0.1], [-0.1, -0.1]];
        // (As they are, and as cells, whose rows are compared: at a cell's own latitude too.)
        let to_cells = |r: &Vec<Pt>| r.iter().map(|p| { let c = crate::geometry::cell(p); crate::geometry::from_cell(c.0, c.1) }).collect::<Vec<Pt>>();
        let rings = [star, hole];
        for (rings, cells) in [(rings.clone(), false), (rings.each_ref().map(to_cells), true)] {
            let bbox = rings.iter().flatten().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
            let b = Bnd { name: "x".into(), rings: Rings::of(&rings.iter().collect::<Vec<_>>()), bbox, m2: 1.0 };
            let shape = Shape::new(0, &b);
            assert_eq!(matches!(shape.pts, Pts::Cells(_)), cells);
            for p in rings.iter().flatten() {
                assert_eq!(shape.contains(0.2, p[1]), all_of(&rings, 0.2, p[1]));
            }
            let all = |x: f64, y: f64| all_of(&rings, x, y);
            let (mut n, mut ins) = (0, 0);
            for i in 0..200 {
                for j in 0..200 {
                    let (x, y) = (-1.0 + i as f64 / 100.0 + 0.0013, -1.0 + j as f64 / 100.0 + 0.0007);
                    assert_eq!(shape.contains(x, y), all(x, y), "({x}, {y})");
                    n += 1;
                    ins += all(x, y) as usize;
                }
            }
            assert!(ins > n / 10 && ins < n / 2, "{ins} of {n}");
            // (Each edge once.)
            assert_eq!(shape.of.iter().collect::<FxHashSet<_>>().len(), 44);
        }
    }
    fn town(name: &str, place: &'static str, x: f64, y: f64) -> Town {
        let (x, y) = to_u(x, y);
        // (An ID of its own: from its name.)
        let id = name.bytes().fold(7i64, |a, b| (a * 31 + b as i64) % 1_000_003);
        Town { id, name: name.into(), place, x, y }
    }
    fn name_of(t: &Towns, x: f64, y: f64) -> Option<String> {
        let (x, y) = to_u(x, y);
        t.of(x, y).map(|i| t.list[i as usize].name.clone())
    }

    #[test]
    fn inside_a_ring_with_a_hole() {
        let mut b = bnd("A", 0.0, 0.0, 1.0, 1.0);
        with_hole(&mut b);
        let s = Shape::new(0, &b);
        assert!(s.contains(0.2, 0.2) && s.contains(0.9, 0.5));
        assert!(!s.contains(0.5, 0.5) && !s.contains(1.2, 0.5) && !s.contains(0.5, -0.1));
    }

    /// (#1084.)
    #[test]
    fn a_town_s_number_is_its_own() {
        let at = |id, name: &str, x: f64| Town { id, ..town(name, "hamlet", x, 43.45) };
        let codes = |list: Vec<Town>| -> FxHashMap<String, String> {
            let t = Towns::new(list, Vec::new(), Vec::new());
            assert!(t.numbers.windows(2).all(|w| w[0] < w[1]));
            assert!(t.rows().iter().all(|r| r.find('\t') == Some(TOWN_DIGITS)));
            (0..t.list.len()).map(|i| (t.list[i].name.clone(), t.code(i as u32))).collect()
        };
        let old = || vec![at(5, "A", -80.5), at(6, "B", -80.4), at(7, "C", 151.2), at(8, "D", -80.5)];
        let before = codes(old());
        assert_eq!(before.len(), 4);
        // One more, before most of them on the curve; and one of A's cell whose ID would give
        // it A's number: the later ID's the next free, A's as it was.
        let mut list = old();
        list.insert(0, at(900, "E", -120.0));
        list.insert(0, at(5 + TOWN_IDS as i64, "F", -80.5));
        let after = codes(list);
        assert_eq!(after.len(), 6);
        assert!(before.iter().all(|(n, c)| after[n] == *c));
        // One in two tiles: once.
        let mut twice = old();
        twice.extend(old());
        assert_eq!(codes(twice), before);
        // The last cell's last number: no wider than the rest.
        assert!(base36(((1u64 << (2 * TOWN_ZOOM)) * TOWN_IDS + 100) as usize).len() <= TOWN_DIGITS);
    }

    #[test]
    fn a_town_is_its_boundary_not_its_nearest_node() {
        // A city whose node is far down its long boundary, a town just outside it: a point
        // in the city's boundary but nearer the town's node is the city's; past it, the town's.
        let towns = Towns::new(
            vec![town("Bigcity", "city", 0.05, 0.05), town("Smallton", "town", 0.05, 0.27)],
            vec![bnd("City of Bigcity", 0.0, 0.0, 0.1, 0.25), bnd("Smallton", 0.0, 0.25, 0.1, 0.3)],
            Vec::new(),
        );
        assert_eq!(towns.shapes.len(), 2);
        assert_eq!(name_of(&towns, 0.05, 0.24).as_deref(), Some("Bigcity"));
        assert_eq!(name_of(&towns, 0.05, 0.26).as_deref(), Some("Smallton"));
        // Outside both: the nearest as a share of its reach; past FAR_M, none.
        assert_eq!(name_of(&towns, 0.05, 0.32).as_deref(), Some("Smallton"));
        assert_eq!(name_of(&towns, 0.05, 1.0), None);
    }

    #[test]
    fn a_town_s_region_and_country() {
        // Two provinces of one country, a lake in one (a hole), and a town on an island the
        // outline misses, near the coast; one far out at sea.
        let admin = |level, name: &str, w, s, e, n| {
            let mut b = bnd(name, w, s, e, n);
            b.name = name.into();
            Admin { level, bnd: b, code: String::new() }
        };
        let mut west = admin(0, "Westland", 0.0, 0.0, 1.0, 1.0);
        with_hole(&mut west.bnd);
        let towns = Towns::new(
            vec![town("A", "town", 0.2, 0.2), town("B", "town", 1.5, 0.5), town("C", "village", 0.5, 0.5), town("D", "hamlet", 2.1, 0.5), town("E", "hamlet", 5.0, 5.0), town("F", "town", 1.0, 1.05)],
            Vec::new(),
            vec![west, admin(0, "Eastland", 1.0, 0.0, 2.0, 1.0), admin(1, "Bothland", 0.0, 0.0, 2.0, 1.0), admin(1, "Plainland", 0.0, 1.0, 2.0, 2.0)],
        );
        let of = |name: &str| {
            let i = towns.list.iter().position(|t| t.name == name).unwrap();
            towns.admins[i].clone()
        };
        assert_eq!(of("A"), ["Westland".to_string(), "Bothland".into()]);
        assert_eq!(of("B"), ["Eastland".to_string(), "Bothland".into()]);
        // (In the lake: Westland's edge is nearest.)
        assert_eq!(of("C"), ["Westland".to_string(), "Bothland".into()]);
        // (About 11 km off the coast: the nearest; 450 km out: none.)
        assert_eq!(of("D"), ["Eastland".to_string(), "Bothland".into()]);
        assert_eq!(of("E"), [String::new(), String::new()]);
        // (In a country with no regions, 5 km from another's: none, not the other's, #940.)
        assert_eq!(of("F"), [String::new(), "Plainland".into()]);
        let (ax, ay) = to_u(0.2, 0.2);
        assert!(towns.rows().iter().any(|r| r.ends_with(&format!("\tA\ttown\t{ax}\t{ay}\tWestland\tBothland"))));
    }

    #[test]
    fn a_town_s_country_says_its_address_order() {
        // (#713) Germany's ISO code says street first; Canada's, number first. A second
        // outline of Germany without a code takes the code of the one with it.
        let admin = |name: &str, code: &str, w, s, e, n| {
            let mut b = bnd(name, w, s, e, n);
            b.name = name.into();
            Admin { level: 1, bnd: b, code: code.into() }
        };
        let towns = Towns::new(
            vec![town("Berlin", "city", 0.5, 0.5), town("Rügen", "town", 2.5, 0.5), town("Ottawa", "city", 4.5, 0.5), town("Nowhere", "hamlet", 9.0, 9.0)],
            Vec::new(),
            vec![admin("Deutschland", "DE", 0.0, 0.0, 1.0, 1.0), admin("Deutschland", "", 2.0, 0.0, 3.0, 1.0), admin("Canada", "CA", 4.0, 0.0, 5.0, 1.0)],
        );
        let first = |name: &str| towns.street_first[towns.list.iter().position(|t| t.name == name).unwrap()];
        assert!(first("Berlin") && first("Rügen"));
        assert!(!first("Ottawa") && !first("Nowhere"));
        assert_eq!(address_of("189", "Marzahner Chaussee", true), "Marzahner Chaussee 189");
        assert_eq!(address_of("12 A", "King Street", false), "12A King Street");
    }

    #[test]
    fn a_boundary_too_big_for_its_town_is_not_its_area() {
        // A hamlet named as its province: the province isn't the hamlet's.
        let towns = Towns::new(vec![town("Ontario", "hamlet", 1.0, 1.0)], vec![bnd("Ontario", 0.0, 0.0, 5.0, 5.0)], Vec::new());
        assert!(towns.shapes.is_empty());
        assert_eq!(name_of(&towns, 3.0, 3.0), None);
    }

    // A name row as tier_rows takes it: key, name, also, kind, flags, area, addr, where, x, y.
    fn name_row(key: &str, name: &str, kind: &str, rank: u32, x: i64, y: i64) -> String {
        format!("{key}\t{name}\t\t{kind}\t{}\t0\t\t\t{x}\t{y}", 2 | rank << 2)
    }

    #[test]
    fn tiers_keep_a_cell_s_likeliest_8_of_a_start_3_of_a_name() {
        // Twelve cafes called Tim Hortons and one well known tower, in one z12 cell.
        let (x0, y0) = to_u(-80.5, 43.45);
        let mut rows: Vec<String> = (0..12).map(|i| name_row("tim hortons", "Tim Hortons", "amenity=cafe", 0, x0 + 2 * i, y0)).collect();
        rows.push(name_row("tim tower", "Tim Tower", "tourism=attraction", 50, x0, y0));
        rows.push(name_row("hortons", "Tim Hortons", "amenity=cafe", 0, x0, y0));
        sort16(&mut rows);
        let out = tier_rows(&rows);
        let (x, y) = cell_xy(-80.5, 43.45, 12);
        let g = format!("10/{}/{}|tim|12/{x}/{y}", x >> 2, y >> 2);
        let kept: Vec<&String> = out.iter().filter(|r| r.starts_with(&format!("{g}\t"))).collect();
        // (The tower, then 3 of the cafes: 3 of a name.)
        assert_eq!(kept.len(), 4);
        assert!(kept.iter().filter(|r| r.contains("\tTim Tower\t")).count() == 1);
        // A start of a name's later word too ("hortons": under "hor").
        assert!(out.iter().any(|r| r.starts_with(&format!("10/{}/{}|hor|12/{x}/{y}\t", x >> 2, y >> 2))));
        // At z2, only the well known (the tower's QRank, 50); its start there five letters.
        let (x2, y2) = cell_xy(-80.5, 43.45, 2);
        let z2: Vec<&String> = out.iter().filter(|r| r.starts_with("0/0/0|")).collect();
        assert_eq!(z2.len(), 1);
        assert!(z2[0].starts_with(&format!("0/0/0|tim t|2/{x2}/{y2}\t")));
        // Each row with its score after its key, then the row as it was.
        let f: Vec<&str> = z2[0].split('\t').collect();
        assert!(f[1].parse::<f64>().unwrap() > 5.0);
        assert_eq!(f[2], "Tim Tower");
        // Past 8, the likeliest: eleven more towers, each its own name.
        let mut more = rows.clone();
        for i in 0..11 {
            more.push(name_row(&format!("tim t{i}"), &format!("Tim T{i}"), "tourism=attraction", 10 + i, x0, y0));
        }
        sort16(&mut more);
        let kept: Vec<String> = tier_rows(&more).into_iter().filter(|r| r.starts_with(&format!("{g}\t"))).collect();
        assert_eq!(kept.len(), 8);
        assert!(!kept.iter().any(|r| r.contains("\tTim Hortons\t") || r.contains("\tTim T0\t")));
    }

    #[test]
    fn tiers_keep_z10_and_z12_cells_only_where_local_has_too_many_to_read() {
        // (A local cell's rows, sorted: "kin" more than TIER_LOCAL_CHARS of them, "que" few.)
        let row = |k: &str, i: usize| format!("{k}\tPlace {i}\t\t2\t2\t0\t\t\t100\t200");
        let mut local: Vec<String> = (0..TIER_LOCAL_CHARS / 30).map(|i| row(&format!("king {i:05}"), i)).collect();
        local.extend((0..5).map(|i| row(&format!("queen {i}"), i)));
        local.push(row("q", 0));
        sort16(&mut local);
        let full: FxHashSet<String> = local_overflow(&["10/284/373|".to_string()], &(0..local.len() as u32).map(|i| (0, i)).collect::<Vec<_>>(), &local).into_iter().collect();
        assert_eq!(full, ["10/284/373|kin".to_string()].into_iter().collect());
        // A z12 cell of it (its parent), the z10 cell itself; another start; a coarser zoom.
        assert!(tier_kept("10/284/373|kin|12/1137/1493", &full));
        assert!(tier_kept("8/71/93|kin|10/284/373", &full));
        assert!(!tier_kept("10/284/373|que|12/1137/1493", &full));
        assert!(!tier_kept("8/71/93|que|10/284/373", &full));
        assert!(!tier_kept("10/285/373|kin|12/1141/1493", &full));
        assert!(tier_kept("6/17/23|que|8/71/93", &full));
        assert!(tier_kept("0/0/0|queen|2/1/1", &full));
    }

    /// merge_spilled's rows, `chunk` at a time to `add`.
    fn merge_chunks(spills: &[Spill], chunk: usize, mut add: impl FnMut(&[&str])) {
        merge_spilled(spills, |rows, last| {
            let n = if last { rows.len() } else { rows.len() - rows.len() % chunk };
            rows[..n].chunks(chunk).for_each(&mut add);
            n
        });
    }
    /// A made-up area's spilled rows: sorted, but those alike in their first four fields in any
    /// order.
    fn made_up_rows(seed: u64, n: usize, keys: usize) -> Vec<String> {
        let mut s = seed;
        let mut rnd = move |n: usize| { s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); ((s >> 33) as usize) % n };
        let mut rows: Vec<String> = (0..n).map(|_| {
            // (Some keys past U+FFFF: UTF-16's order isn't UTF-8's.)
            let c = ["a", "é", "\u{ff21}", "\u{1f600}"][rnd(4)];
            format!("{} {c}street\t{}\tStreet\tTown\t{}\t{}", rnd(keys), rnd(3), rnd(1000), rnd(1000))
        }).collect();
        sort16(&mut rows);
        let like = |r: &str| r.match_indices('\t').nth(3).unwrap().0;
        rows.chunk_by_mut(|a, b| a[..like(a)] == b[..like(b)]).for_each(|g| { let n = g.len(); g.rotate_left(rnd(n)) });
        rows
    }
    #[test]
    fn spilled_rows_merge_as_one_thread_would() {
        let dir = std::env::temp_dir().join(format!("goblin-merge-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // (None; an empty area's; one's; many small ones'; few keys, so long runs alike, over
        // frames' ends; and more frames than are read at once.)
        for (t, areas) in [vec![], vec![(0, 5)], vec![(9000, 50)], vec![(300, 40); 40], vec![(20000, 1), (15000, 2), (0, 1), (9000, 3)], vec![(150_000, 90_000); 9]].into_iter().enumerate() {
            let all: Vec<Vec<String>> = areas.iter().enumerate().map(|(i, &(n, keys))| made_up_rows((t * 100 + i) as u64 + 1, n, keys)).collect();
            let spills: Vec<Spill> = all.iter().enumerate().map(|(i, rows)| spill_rows(dir.join(format!("{t}-{i}")).to_str().unwrap(), rows)).collect();
            // (The least of the areas' next rows, the first area's of two the same.)
            let mut want: Vec<&str> = Vec::new();
            let mut at = vec![0; all.len()];
            while let Some(i) = (0..all.len()).filter(|&i| at[i] < all[i].len()).min_by(|&a, &b| cmp16(&all[a][at[a]], &all[b][at[b]])) {
                want.push(&all[i][at[i]]);
                at[i] += 1;
            }
            for chunk in [7, 5000, 10_000_000] {
                let (mut n, mut short) = (0, false);
                merge_chunks(&spills, chunk, |rows| {
                    assert!(!short && rows.len() <= chunk, "only the last chunk is short");
                    short = rows.len() < chunk;
                    assert!(rows == &want[n..n + rows.len()], "case {t}, chunk {chunk}, from row {n}");
                    n += rows.len();
                });
                assert_eq!(n, want.len());
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn the_edges_near_a_latitude_have_the_nearest() {
        let mut s = 7u64;
        let mut rnd = move || { s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (s >> 33) as f64 / (1u64 << 31) as f64 };
        let mut found = 0;
        for _ in 0..200 {
            let n = 4 + (rnd() * 3000.0) as usize;
            let r = 0.05 + rnd() * 3.0;
            let mut ring: Vec<Pt> = (0..n).map(|i| { let a = i as f64 / n as f64 * 2.0 * PI; let r = r * (0.7 + 0.3 * rnd()); [10.0 + r * a.cos(), 50.0 + r * a.sin()] }).collect();
            ring.push(ring[0]);
            let far = |y: f64, x: f64, a: Pt, b: Pt| {
                let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
                let len = dx * dx + dy * dy;
                let t = if len > 0.0 { (((x - a[0]) * dx + (y - a[1]) * dy) / len).clamp(0.0, 1.0) } else { 0.0 };
                (a[0] + t * dx - x).hypot(a[1] + t * dy - y)
            };
            let bbox = ring.iter().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
            let shape = Shape::new(0, &Bnd { name: String::new(), rings: Rings::of(&[&ring]), bbox, m2: 0.0 });
            for _ in 0..50 {
                let (x, y) = (10.0 + (rnd() - 0.5) * 8.0, 50.0 + (rnd() - 0.5) * 8.0);
                let all = ring.windows(2).map(|w| far(y, x, w[0], w[1])).fold(f64::INFINITY, f64::min);
                let mut near = f64::INFINITY;
                shape.edges_near(y, 0.45, |a, b| near = near.min(far(y, x, a, b)));
                if all <= 0.45 {
                    found += 1;
                    assert_eq!(near, all);
                } else {
                    assert!(near > 0.45);
                }
            }
        }
        assert!(found > 500);
    }
    #[test]
    fn tiers_of_two_areas_are_the_likeliest_of_both() {
        let dir = std::env::temp_dir().join(format!("tiers-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Five places called the same in each of two areas, all in one z2 cell: the planet's
        // 8 of them, by their QRank, 3 of a name.
        let area = |names: &[(&str, u32)]| {
            let mut rows: Vec<String> = names.iter().map(|(n, r)| name_row(&n.to_lowercase(), n, "tourism=attraction", *r, to_u(-80.5, 43.45).0, to_u(-80.5, 43.45).1)).collect();
            sort16(&mut rows);
            tier_rows(&rows)
        };
        let a = area(&[("Union A", 60), ("Union B", 59), ("Union C", 50), ("Union D", 49), ("Union E", 48)]);
        let b = area(&[("Union F", 58), ("Union G", 57), ("Union H", 47), ("Union I", 46), ("Union J", 45)]);
        let files: Vec<String> = ["a", "b"].iter().map(|n| dir.join(format!("{n}.zst")).to_str().unwrap().to_string()).collect();
        let files = [spill_rows(&files[0], &a), spill_rows(&files[1], &b)];
        let mut out = Vec::new();
        tier_merge(&files, &FxHashSet::default(), 3, |rows| out.extend(rows.iter().cloned()));
        std::fs::remove_dir_all(&dir).unwrap();
        let z2: Vec<&String> = out.iter().filter(|r| r.starts_with("0/0/0|union|")).collect();
        let names: Vec<&str> = z2.iter().map(|r| r.split('\t').nth(1).unwrap()).collect();
        assert_eq!(names.len(), 8);
        for gone in ["Union I", "Union J"] {
            assert!(!names.contains(&gone), "{gone} kept");
        }
        // (Scores taken out; in order.)
        assert!(z2.iter().all(|r| r.split('\t').nth(1).unwrap().starts_with("Union")));
        let mut sorted = out.clone();
        sort16(&mut sorted);
        assert_eq!(out, sorted);
    }

    #[test]
    fn qrank_as_tenths_of_a_power_of_ten() {
        let dir = std::env::temp_dir().join(format!("qrank-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("q.csv.gz");
        let csv = b"Entity,QRank\nQ64,1000000\nQ3,10\n";
        std::fs::write(&path, crate::pack::gzip(csv)).unwrap();
        let q = read_qrank(path.to_str().unwrap());
        // (Or not gzipped: the same; or hikeratlas/qrank's SQLite copy.)
        let plain = dir.join("q.csv");
        std::fs::write(&plain, csv).unwrap();
        assert_eq!(read_qrank(plain.to_str().unwrap()), q);
        let db = dir.join("q.db");
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute_batch("CREATE TABLE qrank(id integer not null primary key, qrank integer not null); INSERT INTO qrank VALUES (64, 1000000), (3, 10);").unwrap();
        drop(c);
        assert_eq!(read_qrank(db.to_str().unwrap()), q);
        let flat = db.with_extension("bin");
        crate::qrank::flat(db.to_str().unwrap(), flat.to_str().unwrap());
        assert_eq!(read_qrank(flat.to_str().unwrap()), q);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!((qrank_of(&q, "Q64"), qrank_of(&q, "Q3"), qrank_of(&q, "Q5"), qrank_of(&q, "Q999"), qrank_of(&q, "x")), (60, 10, 0, 0, 0));
    }
}

/// `goblin-rs probe`: this file's copies of the browser's functions, on what's asked, so
/// test/goblin-probe.test.mjs can hold them to the browser's own (#491). A JSON array a line
/// in (the function's name, its arguments), its result as JSON a line out.
pub fn probe() {
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in stdin.lock().lines() {
        let line = line.unwrap();
        let a: Vec<serde_json::Value> = serde_json::from_str(&line).unwrap_or_else(|e| fail(&format!("probe: {e}: {line}")));
        let s = |i: usize| a[i].as_str().unwrap_or_else(|| fail(&format!("probe: want a string at {i}: {line}"))).to_string();
        let n = |i: usize| a[i].as_f64().unwrap_or_else(|| fail(&format!("probe: want a number at {i}: {line}")));
        let r = match a[0].as_str().unwrap_or("") {
            "norm" => serde_json::json!(norm(&s(1))),
            "nameKeys" => serde_json::json!(name_keys(&s(1))),
            "keyStreet" => serde_json::json!(key_street(&s(1))),
            "houseNumbers" => serde_json::json!(house_numbers(&s(1))),
            "mallPhrase" => serde_json::json!(mall_phrase(&s(1))),
            "cellOf" => serde_json::json!(cell_of(n(1), n(2), n(3) as u32)),
            "placeScore" => serde_json::json!(place_score(n(1) as u32, &s(2), n(3) as i64, n(4) as i64, n(5) as i64)),
            "log10" => serde_json::json!(jsmath::log10(n(1))),
            // (A GeoJSON geometry's, #582: js/shared/measure.js labelPoint.)
            "labelPoint" => {
                use crate::geometry::Geom as G;
                fn pt(v: &serde_json::Value) -> [f64; 2] {
                    [v[0].as_f64().unwrap(), v[1].as_f64().unwrap()]
                }
                fn line(v: &serde_json::Value) -> Vec<[f64; 2]> {
                    v.as_array().unwrap().iter().map(pt).collect()
                }
                fn lines(v: &serde_json::Value) -> Vec<Vec<[f64; 2]>> {
                    v.as_array().unwrap().iter().map(line).collect()
                }
                fn geom(g: &serde_json::Value) -> G {
                    let c = &g["coordinates"];
                    match g["type"].as_str().unwrap() {
                        "Point" => G::Point(pt(c)),
                        "MultiPoint" => G::MultiPoint(line(c)),
                        "LineString" => G::LineString(line(c)),
                        "MultiLineString" => G::MultiLineString(lines(c)),
                        "Polygon" => G::Polygon(lines(c)),
                        "MultiPolygon" => G::MultiPolygon(c.as_array().unwrap().iter().map(lines).collect()),
                        _ => G::GeometryCollection(g["geometries"].as_array().unwrap().iter().map(geom).collect()),
                    }
                }
                serde_json::json!(crate::geometry::label_point(&geom(&a[1])))
            }
            "cos" => serde_json::json!(jsmath::cos(n(1))),
            "log" => serde_json::json!(jsmath::log(n(1))),
            "sort" => {
                let mut v: Vec<String> = a[1].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
                v.sort_by(|x, y| cmp16(x, y));
                serde_json::json!(v)
            }
            // (headOf's records: [type "n", "w" or "r", tags], as the browser's { t, tags }.)
            "headOf" => {
                let recs: Vec<crate::codec::Rec> = a[1]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|r| crate::codec::Rec {
                        t: match r[0].as_str() {
                            Some("n") => 0,
                            Some("w") => 1,
                            _ => 2,
                        },
                        id: 0,
                        tags: r[1].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect(),
                        p: None,
                        b: None,
                        tl: 0,
                        pt: None,
                        wz: None,
                        ca: None,
                        cl: None,
                        g: None,
                        o: None,
                        m: None,
                        sq: None,
                        pa: None,
                        j: None,
                    })
                    .collect();
                serde_json::from_str(&(crate::themes::head_of(&recs, None, None) + "}")).unwrap()
            }
            // (As columnsOf's Map: [key, entries] each.)
            "columnsOf" => serde_json::Value::Array(
                crate::columns::columns_of(&a[1])
                    .into_iter()
                    .map(|(k, e)| serde_json::json!([k, serde_json::from_str::<serde_json::Value>(&e).unwrap()]))
                    .collect(),
            ),
            f => fail(&format!("probe: no function {f}")),
        };
        writeln!(out, "{r}").unwrap();
    }
}
