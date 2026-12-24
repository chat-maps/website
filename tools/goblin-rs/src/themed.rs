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
//   goblin-rs themed SIDECAR_DIR OUTDIR   [JOBS, PART_MAX, KEYS=all, ROOT, BLOCK, QRANK]
// TOL_C: a huge shape's coarse outline's error, in degrees (0.0026): each is written apart
// beside it, kind "c" (#905), for a map zoomed out and a region's cut.
// LINE_PIECE: a huge line's shape in pieces of up to this many points (4000; 0, whole), and
// LINE_PIECE_DEG degrees a side (0.05), #961:
// its lines by place (line_pieces), each piece its own zstd frame, one after another (read
// whole, the frames decoded and their lines put back where they were, "@at": the shape). Its coarse outline's "@pieces" tag lists them,
// "length,w,s,e,n;..." (boxes rounded out to 1e-4°), so a map zoomed in reads those in view.
// QRANK (as goblin-rs names takes it, qrank.rs): each record with a wikidata item its rank as
// "@pop" (#869), and index.json's popularity "@pop", so pois' popularity is the record's own.
// (CI reads the packs back with the browser's decoder, tools/goblin/roundtrip.mjs, #491.)

use crate::codec::{encode, Rec};
use crate::geometry::Geom;
use crate::json;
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
/// A record whose huge shape the reader reads apart (#856): its area as an "@size" tag,
/// whole m², so pois' size_m2 needs no shape (js/sql/reader.js sizeOf). Only an area's: a
/// line's size_m2 is its box's, as ever.
pub fn size_tag(tags: &mut Vec<(String, String)>, g: Option<&Geom>) {
    if let Some(g @ (Geom::Polygon(_) | Geom::MultiPolygon(_))) = g {
        if !tags.iter().any(|(k, _)| k == "@size") {
            tags.push(("@size".to_string(), format!("{}", crate::jsmath::round(crate::geometry::geometry_area(g)) as u64)));
        }
    }
    // (A huge line's length, in metres, #948: so a map can draw it from its coarse outline
    // and still say how long it is, as @size an area's size.)
    if let Some(g @ (Geom::LineString(_) | Geom::MultiLineString(_))) = g {
        if !tags.iter().any(|(k, _)| k == "@length") {
            tags.push(("@length".to_string(), format!("{}", crate::jsmath::round(crate::geometry::geometry_length(g)) as u64)));
        }
    }
}
/// A huge shape's coarse outline's error (#905): TOL_C degrees (0.0026, ~290 m);
/// index.json says it in metres ("coarse").
pub fn coarse_tol() -> f64 {
    static T: std::sync::OnceLock<f64> = std::sync::OnceLock::new();
    *T.get_or_init(|| std::env::var("TOL_C").ok().and_then(|v| v.parse().ok()).filter(|v: &f64| *v > 0.0).unwrap_or(2.6e-3))
}
/// A huge line's pieces (LINE_PIECE, #961): its lines by place, along a Hilbert curve over its
/// box by their middle points, in runs of up to LINE_PIECE points (4000) and LINE_PIECE_DEG
/// degrees a side (0.05), of LINE_PIECE_MIN points at least (200); each its lines in their
/// order, with where they were ("@at": runs of their indices, "0-120 900"), so read whole they go
/// back where they were. By place, not in order: a route's way back is on its way out's ways,
/// so in the same piece, which zstd keeps once, and the pieces' boxes smaller (France's huge
/// lines, simulated: +28% stored, a street-level view of bus routes reading a fifteenth). None if one run would hold them all (a line isn't cut).
pub fn line_pieces(g: &Geom) -> Option<Vec<(Geom, String)>> {
    static RULE: std::sync::OnceLock<(usize, f64, usize)> = std::sync::OnceLock::new();
    let &(n, d, m) = RULE.get_or_init(|| {
        let env = |k: &str| std::env::var(k).ok().and_then(|v| v.parse::<f64>().ok());
        (env("LINE_PIECE").map_or(4000, |v| v as usize), env("LINE_PIECE_DEG").unwrap_or(0.05), env("LINE_PIECE_MIN").map_or(200, |v| v as usize))
    });
    let Geom::MultiLineString(lines) = g else { return None };
    if n == 0 || lines.iter().map(Vec::len).sum::<usize>() < (n * 3 / 2).min(m * 3) {
        return None;
    }
    let bbox = |pts: &mut dyn Iterator<Item = &[f64; 2]>| pts.fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
    let union = |a: [f64; 4], b: [f64; 4]| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])];
    let b = bbox(&mut lines.iter().flatten());
    let f = |v: f64, lo: f64, hi: f64| if hi > lo { (((v - lo) / (hi - lo)).clamp(0.0, 1.0) * 65535.0) as u32 } else { 0 };
    let mut order: Vec<usize> = (0..lines.len()).filter(|&i| !lines[i].is_empty()).collect();
    order.sort_by_cached_key(|&i| { let m = lines[i][lines[i].len() / 2]; (crate::hilbert(f(m[0], b[0], b[2]), f(m[1], b[1], b[3])), i) });
    // (A piece ends, once it has m points, before a line that would take it past n points or
    // its box past d degrees a side: a coach route's 4000 points can span 300 km.)
    let (mut groups, mut cur, mut pts, mut cb): (Vec<Vec<usize>>, Vec<usize>, usize, Option<[f64; 4]>) = (Vec::new(), Vec::new(), 0, None);
    for i in order {
        let lb = bbox(&mut lines[i].iter());
        let nb = cb.map_or(lb, |c| union(c, lb));
        if !cur.is_empty() && pts >= m && (pts + lines[i].len() > n || (nb[2] - nb[0]).max(nb[3] - nb[1]) > d) {
            groups.push(std::mem::take(&mut cur));
            pts = 0;
            cb = None;
        }
        pts += lines[i].len();
        cur.push(i);
        cb = Some(cb.map_or(lb, |c| union(c, lb)));
    }
    if !cur.is_empty() {
        groups.push(cur);
    }
    // (An empty line, if any: with the first piece, where it was.)
    let empty: Vec<usize> = (0..lines.len()).filter(|&i| lines[i].is_empty()).collect();
    if let Some(first) = groups.first_mut() {
        first.extend(empty);
    }
    if groups.len() < 2 {
        return None;
    }
    Some(groups.into_iter().map(|mut g| {
        g.sort_unstable();
        let mut runs: Vec<(usize, usize)> = Vec::new();
        for &i in &g {
            match runs.last_mut() {
                Some(r) if r.1 + 1 == i => r.1 = i,
                _ => runs.push((i, i)),
            }
        }
        let at = runs.iter().map(|&(a, b)| if a == b { a.to_string() } else { format!("{a}-{b}") }).collect::<Vec<_>>().join(" ");
        (Geom::MultiLineString(g.iter().map(|&i| lines[i].clone()).collect()), at)
    }).collect())
}
/// A piece's box, rounded out to 1e-4° (as its "@pieces" says it).
fn piece_box(g: &Geom) -> [f64; 4] {
    let Geom::MultiLineString(lines) = g else { unreachable!() };
    let b = lines.iter().flatten().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
    // (Out to 1e-4°: a hair further where the division falls short, so it holds every point.)
    let lo = |v: f64| { let r = (v * 1e4).floor() / 1e4; if r > v { r - 1e-4 } else { r } };
    let hi = |v: f64| { let r = (v * 1e4).ceil() / 1e4; if r < v { r + 1e-4 } else { r } };
    [lo(b[0]), lo(b[1]), hi(b[2]), hi(b[3])]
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
    /// Its relations: id, theme, and block (0: the theme isn't in blocks; else its place + 1).
    pub rels: Vec<(i64, u8, u32)>,
    /// The weight (weight_of) of the records of each theme the by-kind copy leaves out
    /// (COVERABLE) that have each of its kinds' keys (KIND_KEYS), and of them all (the
    /// last): for goblin-rs kinds, which copies those of the rare keys too (#752).
    pub kind_weights: KindWeights,
    /// Each key's records: in the themes the by-kind copy holds whole (poi, land, routes)
    /// and in the rest (#789): for goblin-rs kinds, which copies the rest's too of a key
    /// with few there (WIDEN_MAX), so has_tag() of it, anywhere, is complete.
    pub key_counts: FxHashMap<String, [u64; 2]>,
    /// Its huge shapes, as its head lists them, for the writer to keep each once (#930):
    /// a shape another tile wrote already, its head pointing at that one.
    pub bigs: Vec<BigEntry>,
    /// Its head's first frame's bytes: its head is two zstd frames (#930), its JSON up to its
    /// "big", then its "big" alone, so the writer makes only that again, if a huge shape is
    /// another tile's (the readers read the frames one after another, as one).
    pub head_pre: usize,
}

/// A huge shape of a tile's, as its head lists it: [type, id, kind, at, length, tags, bbox],
/// `rest` its tags and box (",{…},[…]]"), `at` where its bytes are in the tile's.
pub struct BigEntry {
    pub t: u8,
    pub id: i64,
    pub kind: &'static str,
    pub at: usize,
    pub len: usize,
    pub rest: String,
}

/// Where a huge shape is in the pack, its head's entry's `at` (b[3]): after its tile's themes
/// (`end`), or, negative, from its tile's start (`offset`): another tile's, #930.
pub fn big_start(offset: u64, end: u64, at: &Value) -> u64 {
    match at.as_i64() {
        Some(a) if a < 0 => offset.checked_add_signed(a).expect("a huge shape before the pack"),
        Some(a) => end + a as u64,
        None => end + at.as_f64().unwrap_or(0.0) as u64,
    }
}

/// Huge shapes written so far (#930), by type, id and kind: where each is in the pack, its
/// length and its bytes' hash.
pub type Shared = FxHashMap<(u8, i64, &'static str), (usize, usize, u64)>;

/// A converted tile, to be written at `offset`, with each huge shape that a tile before it wrote
/// already (the same bytes) not written again: its head's entry points at that one, its `at`
/// from this tile's start (negative). Its head made again only then. Its own, in `shared`.
pub fn share(c: &mut Converted, offset: usize, shared: &mut Shared) {
    let gz = crate::gzip::pack;
    let body = c.bytes.len() - c.big;
    let hash = |b: &[u8]| {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        b.hash(&mut h);
        h.finish()
    };
    let hashes: Vec<u64> = c.bigs.iter().map(|b| hash(&c.bytes[body + b.at..body + b.at + b.len])).collect();
    let theirs: Vec<Option<usize>> = c.bigs.iter().zip(&hashes).map(|(b, h)| shared.get(&(b.t, b.id, b.kind)).filter(|s| s.1 == b.len && s.2 == *h).map(|s| s.0)).collect();
    if theirs.iter().all(Option::is_none) {
        for (b, h) in c.bigs.iter().zip(&hashes) {
            shared.insert((b.t, b.id, b.kind), (offset + body + b.at, b.len, *h));
        }
        return;
    }
    let mut at = 0usize;
    let list: Vec<(&BigEntry, i64)> = c.bigs.iter().zip(&theirs).map(|(b, t)| match t {
        Some(abs) => (b, *abs as i64 - offset as i64),
        None => {
            let a = at;
            at += b.len;
            (b, a as i64)
        }
    }).collect();
    let mut head = c.bytes[..c.head_pre].to_vec();
    head.extend_from_slice(&gz(format!(",\"big\":{}}}", big_json(&list)).as_bytes()));
    let mut bytes = Vec::with_capacity(head.len() + body - c.head + at);
    bytes.extend_from_slice(&head);
    bytes.extend_from_slice(&c.bytes[c.head..body]);
    let end = offset + bytes.len();
    for ((b, h), t) in c.bigs.iter().zip(&hashes).zip(&theirs) {
        if t.is_none() {
            shared.insert((b.t, b.id, b.kind), (offset + bytes.len(), b.len, *h));
            bytes.extend_from_slice(&c.bytes[body + b.at..body + b.at + b.len]);
        }
    }
    debug_assert_eq!(bytes.len(), end - offset + at);
    c.head = head.len();
    c.big = at;
    c.bytes = bytes;
}

/// A head's "big": its entries, each its `at` as given (#930: one from the tile's start, negative,
/// where the bytes are another tile's).
pub fn big_json(list: &[(&BigEntry, i64)]) -> String {
    let mut big = String::from("[");
    for (i, (b, at)) in list.iter().enumerate() {
        if i > 0 {
            big.push(',');
        }
        big.push('[');
        json::string(&mut big, ["n", "w", "r"][b.t as usize]);
        big.push_str(&format!(",{},", b.id));
        json::string(&mut big, b.kind);
        big.push_str(&format!(",{at},{}", b.len));
        big.push_str(&b.rest);
    }
    big.push(']');
    big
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
/// keycounts.json.zst (#789; zstd, #845): { key: [in the whole themes, in the rest] }, the keys with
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
    crate::gzip::pack(s.as_bytes())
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

/// A sidecar tile's records as the packs have them: simplified, with SIMPLIFY (shared.rs).
pub fn tile_records(src: &str, ext: &str, tip: &str) -> Vec<Rec> {
    raw_records(src, ext, tip).into_iter().map(crate::shared::simplified).collect()
}

/// A sidecar tile's records: binary (tileExt rec.zst, the build's: recbin.rs), or JSON.
pub fn raw_records(src: &str, ext: &str, tip: &str) -> Vec<Rec> {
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
fn convert(mut records: Vec<Rec>, keys: Option<&HashSet<String>>, tile: [f64; 4], block: usize) -> Converted {
    let gz = crate::gzip::pack;
    records.retain(|r| !shape_only(r));
    // (A huge shape the reader reads apart, #856: its area as a tag, of the shape it has once
    // read: g, else o. Before the tiles' keys are counted.)
    // (And its popularity, with QRANK, #869: its wikidata item's rank, as "@pop".)
    let q = crate::qrank::table();
    for r in &mut records {
        if let Some(q) = q {
            crate::qrank::pop_tag(&mut r.tags, q);
        }
        if r.g.as_ref().is_some_and(is_big) || r.o.as_ref().is_some_and(is_big) {
            size_tag(&mut r.tags, r.g.as_ref().or(r.o.as_ref()));
        }
    }
    // (Before their huge shapes are taken off: a whole record's weight.)
    let kind_weights = kind_weights(&records);
    let key_counts = key_counts(&records);
    let mut bigs: Vec<Vec<u8>> = Vec::new();
    let mut entries: Vec<BigEntry> = Vec::new();
    // (Those with a huge shape, by type and id: their rows' points are their own, row_point.)
    let mut had_big: FxHashSet<(u8, i64)> = FxHashSet::default();
    let mut at = 0usize;
    // (Each huge shape's coarse outline too, apart, as "c" (#905): its points within
    // coarse_tol of it, for a map zoomed out, and a region's cut, to read it first.)
    let ov = crate::lossy::Overview { tol: coarse_tol(), min: 0.0 };
    for r in &mut records {
        let coarse = r.g.as_ref().filter(|g| is_big(g)).or(r.o.as_ref().filter(|g| is_big(g))).and_then(|g| crate::lossy::overview(g, &ov));
        let mut parts: Vec<(&str, Geom, Option<_>)> = Vec::new();
        if r.g.as_ref().is_some_and(is_big) {
            parts.push(("g", r.g.take().unwrap(), r.sq.take()));
        }
        if r.o.as_ref().is_some_and(is_big) {
            parts.push(("o", r.o.take().unwrap(), None));
        }
        if !parts.is_empty() {
            if let Some(c) = coarse {
                parts.push(("c", c, None));
            }
        }
        // (A huge line's pieces, #961: its shape's frames, listed on its coarse outline.)
        let mut pieces_tag: Option<String> = None;
        for (kind, g, sq) in parts {
            let rec = |g: Geom, tags: Vec<(String, String)>, sq| Rec { t: r.t, id: r.id, tags, p: r.p, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(g), o: None, m: None, sq, pa: None, j: None };
            let b = match (kind, line_pieces(&g)) {
                ("g", Some(ps)) => {
                    let (mut out, mut list) = (Vec::new(), Vec::new());
                    for (p, at) in ps {
                        let bx = piece_box(&p);
                        let one = gz(&encode(&[&rec(p, vec![("@at".to_string(), at)], None)]));
                        list.push(format!("{},{},{},{},{}", one.len(), bx[0], bx[1], bx[2], bx[3]));
                        out.extend_from_slice(&one);
                    }
                    pieces_tag = Some(list.join(";"));
                    out
                }
                ("c", _) => gz(&encode(&[&rec(g, pieces_tag.take().map(|v| vec![("@pieces".to_string(), v)]).unwrap_or_default(), sq)])),
                _ => gz(&encode(&[&rec(g, Vec::new(), sq)])),
            };
            had_big.insert((r.t, r.id));
            let mut rest = String::from(",");
            let kv: Vec<(&str, &str)> = r.tags.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            json::object_of_strings(&mut rest, &kv);
            rest.push(',');
            match &r.b {
                Some(bb) => {
                    rest.push('[');
                    for (i, x) in bb.iter().enumerate() {
                        if i > 0 {
                            rest.push(',');
                        }
                        json::num(&mut rest, *x);
                    }
                    rest.push(']');
                }
                None => rest.push_str("null"),
            }
            rest.push(']');
            entries.push(BigEntry { t: r.t, id: r.id, kind, at, len: b.len(), rest });
            at += b.len();
            bigs.push(b);
        }
    }
    let mut parts: Vec<Vec<&Rec>> = THEMES.iter().map(|_| Vec::new()).collect();
    for r in &records {
        parts[theme_of(r)].push(r);
    }
    // The poi in pieces (themes.rs poi_pieces), and each record's theme bits, its piece's with poi's.
    let pieces: Vec<Vec<&Rec>> = if parts[0].is_empty() { Vec::new() } else { poi_pieces(&parts[0]).iter().map(|p| p.iter().map(|&i| parts[0][i]).collect()).collect() };
    let mut piece_of: FxHashMap<*const Rec, usize> = FxHashMap::default();
    for (j, p) in pieces.iter().enumerate() {
        for r in p {
            piece_of.insert(*r as *const Rec, j);
        }
    }
    parts[0] = pieces.iter().flatten().copied().collect();
    let bits: Vec<u32> = records.iter().map(|r| piece_of.get(&(r as *const Rec)).map_or(1 << theme_of(r), |&j| 1 | (1 << (PIECE + j)))).collect();
    let (head_json, tallies, strips) = head_and_tallies(&records, keys, Some(&bits));
    let tallies = crate::columns::encode_tallies(&tallies, |i| strips[i]);
    let own: Vec<(&BigEntry, i64)> = entries.iter().map(|b| (b, b.at as i64)).collect();
    let mut head = gz(head_json.as_bytes());
    let head_pre = head.len();
    head.extend_from_slice(&gz(format!(",\"big\":{}}}", big_json(&own)).as_bytes()));
    let encode_rs = |rs: &[&Rec]| {
        if rs.is_empty() {
            return Vec::new();
        }
        // (Whole tag sets: not key sets, nor the smaller of the two, #738.)
        gz(&encode(rs))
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
    // (Each relation's block, its place + 1, so relations.bin can say it: a lookup by id
    // reads that block, not its theme's every one.)
    let mut rel_block: FxHashMap<i64, u32> = FxHashMap::default();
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
                for r in rs.iter().filter(|r| r.t == 2) {
                    rel_block.insert(r.id, j as u32 + 1);
                }
                let gz_of = gz(&encode(rs));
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
    Converted { bytes, head: head.len(), way_names: names.len(), chunks: sizes, pieces: piece_bytes.iter().map(|p| p.len()).collect(), blocks, big: at, tallies, bounds: Vec::new(), rels: records.iter().filter(|r| r.t == 2).map(|r| (r.id, theme_of(r) as u8, rel_block.get(&r.id).copied().unwrap_or(0))).collect(), kind_weights, key_counts, bigs: entries, head_pre }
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
/// A tile's zoom, column and row, from its bbox's middle.
fn tile_at(t: &Value) -> (u32, i64, i64) {
    let zoom = t["zoom"].as_u64().unwrap() as u32;
    let b: Vec<f64> = t["bbox"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let x = crate::mercator::x_from_lon((b[0] + b[2]) / 2.0).round() as i64;
    let y = crate::mercator::y_from_lat((b[1] + b[3]) / 2.0).round() as i64;
    (zoom, crate::mercator::column_from_x(x, zoom), crate::mercator::row_from_y(y, zoom))
}
/// The same as one number (relindex.rs code).
fn tile_code(t: &Value) -> u64 {
    let (zoom, col, row) = tile_at(t);
    crate::relindex::code(zoom, col, row)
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
    crate::shared::prepare(src, &ext, index["source"]["guid"].as_str().unwrap_or(""), &index["tiles"].as_array().unwrap().iter().zip(&tips).map(|(t, tip)| { let (z, c, r) = tile_at(t); (tip.clone(), z, c, r) }).collect::<Vec<_>>());
    let mut parts: Vec<(String, usize)> = vec![("tiles.0.pack".into(), 0)];
    let mut fh = std::io::BufWriter::new(std::fs::File::create(format!("{out}/tiles.0.pack")).unwrap());
    let (mut offset, mut heads, mut big_bytes, mut way_name_bytes) = (0usize, 0usize, 0usize, 0usize);
    let mut per_theme = [0usize; 7];
    let mut kind_weights_all: KindWeights = [[0; crate::kinds::KIND_KEYS.len() + 1]; 7];
    let mut key_counts_all: FxHashMap<String, [u64; 2]> = FxHashMap::default();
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
    let mut rels: Vec<(i64, u64, u32)> = Vec::new();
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
    let mut shared: Shared = FxHashMap::default();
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
                let mut c = convert(recs, keys.as_ref(), tile_boxes[k], block);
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
            while let Some(mut c) = waiting.remove(&k) {
                // (Its huge shapes that a tile before it has, not again, #930.)
                share(&mut c, offset, &mut shared);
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
                rels.extend(c.rels.iter().map(|&(id, theme, block)| (id, codes[k] * 8 + theme as u64, block)));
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
    let in_tiles = rels.len();
    let (rel_bytes, rel_index) = crate::relindex::encode(rels, crate::relindex::BLOCK);
    std::fs::write(format!("{out}/relations.bin"), &rel_bytes).unwrap();
    println!("relations: {} ({} in tiles), {:.2} MB in {} blocks", rel_index["count"], in_tiles, rel_bytes.len() as f64 / 1e6, rel_index["blocks"]);
    lap("relations written");
    let o = index.as_object_mut().unwrap();
    o.insert("format".into(), "goblin-14".into());
    o.insert("relations".into(), Value::Object(rel_index));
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
    // (Its huge shapes' coarse outlines, "c": within this many metres of the shape, #905. A
    // degree of latitude's, and the outline's ~10 m grid, lossy.rs coarse.)
    o.insert("coarse".into(), serde_json::json!({ "kind": "c", "metres": (coarse_tol() * 111195.0 + 10.0).round() }));
    // (Its lines simplified, by up to this many metres: shared.rs, #933.)
    if let Some(m) = crate::shared::metres() {
        o.insert("simplified".into(), m.into());
    }
    crate::shared::report();
    // (Its lines' points, in its blocks' points' boxes: halfway along them, #933, not their
    // middle points, as before.)
    o.insert("midway".into(), true.into());
    // (Its records' popularity is theirs, "@pop" (#869): the reader looks up none by area.)
    if crate::qrank::table().is_some() {
        o.insert("popularity".into(), "@pop".into());
    }
    std::fs::write(format!("{out}/keycounts.json.zst"), key_counts_json(&key_counts_all)).unwrap();
    let mut s = String::new();
    js_json(&mut s, &index);
    std::fs::write(format!("{out}/index.json"), s).unwrap();
    lap("index.json written");
    let mb = |n: usize| format!("{:.2} MB", n as f64 / 1e6);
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
    fn a_huge_lines_pieces_are_runs_of_its_lines_and_each_its_own_frame() {
        // (50 lines of 100 points, 0.25° east and then back west on the same ones: by place,
        // pieces of 0.05° at most, each lines out and their way back, "@at" where they were.)
        let line = |j: usize| (0..100).map(|i| [j as f64 * 0.01 + i as f64 * 0.0001, j as f64 * 0.0001]).collect::<Vec<_>>();
        let out: Vec<_> = (0..25).map(line).collect();
        let back: Vec<_> = (0..25).rev().map(|j| line(j).into_iter().rev().collect::<Vec<_>>()).collect();
        let g = Geom::MultiLineString([out, back].concat());
        let ps = super::line_pieces(&g).unwrap();
        assert!(ps.len() >= 5, "{} pieces", ps.len());
        // (Each line where "@at" says, and each way out with its way back.)
        let Geom::MultiLineString(all) = &g else { panic!() };
        let mut piece_of = vec![usize::MAX; all.len()];
        for (k, (p, at)) in ps.iter().enumerate() {
            let Geom::MultiLineString(ls) = p else { panic!() };
            let ix: Vec<usize> = at.split(' ').flat_map(|r| { let (a, b) = r.split_once('-').unwrap_or((r, r)); a.parse::<usize>().unwrap()..=b.parse().unwrap() }).collect();
            assert_eq!(ls.len(), ix.len());
            for (l, &i) in ls.iter().zip(&ix) {
                assert_eq!(l, &all[i]);
                piece_of[i] = k;
            }
            let bx = super::piece_box(p);
            assert!(ls.iter().flatten().all(|q| q[0] >= bx[0] && q[0] <= bx[2] && q[1] >= bx[1] && q[1] <= bx[3]));
        }
        assert!(piece_of.iter().all(|&k| k != usize::MAX), "every line in a piece");
        // (Most: a cut between pieces may fall between the two, their middles a point apart.)
        assert!((0..25).filter(|&j| piece_of[j] == piece_of[49 - j]).count() >= 20, "{piece_of:?}");
        let small = |j: usize| (0..100).map(|i| [j as f64 * 0.0001 + i as f64 * 0.00001, 0.0]).collect::<Vec<_>>();
        assert!(super::line_pieces(&Geom::MultiLineString((0..25).map(small).collect())).is_none(), "under 0.05° and 6000 points: whole");
        assert!(super::line_pieces(&Geom::MultiLineString((0..5).map(line).collect())).is_none(), "under 600 points: whole");
        assert!(super::line_pieces(&Geom::LineString(line(0))).is_none(), "one line: whole");
        let (a, b) = (crate::gzip::pack(b"one"), crate::gzip::pack(b"two!"));
        let both = [a.clone(), b.clone()].concat();
        assert_eq!(crate::gzip::frames(&both), vec![&a[..], &b[..]]);
        assert_eq!(crate::gzip::unpack(&both), b"onetwo!");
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
        let with = convert(vec![route(Some(line())), rec(1, 10, &[], Some(line()))], None, [0.0, 0.0, 1.0, 1.0], 0);
        let without = convert(vec![route(None)], None, [0.0, 0.0, 1.0, 1.0], 0);
        assert!(with.chunks[6] > without.chunks[6], "the route keeps its shape: {} vs {}", with.chunks[6], without.chunks[6]);
        // (An untagged way's theme would be addresses', none of which are here.)
        assert_eq!(with.chunks.iter().enumerate().filter(|&(t, &n)| t != 6 && n > 0).count(), 0, "nothing but the route: {:?}", with.chunks);
    }
}
