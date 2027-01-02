// SPDX-License-Identifier: AGPL-3.0-only
// A goblin sidecar (goblin-rs's tiles: binary records, recbin.rs, or JSON) as "goblin-17": a
// pack of tiles read by byte range, in parts of at most PART_MAX bytes, each tile a head
// (js/goblin/themes.js), its records theme by theme (poi in pieces,
// by where: t.pieces their sizes, #1390), then its huge shapes one by one, each part packed on
// its own (js/goblin/codec.js, version 11). Its square and mostly-square rings (a building's,
// r.sq) are kept as such; the rest are written as they are, on the tile grid (the build put
// them there). Tiles in quadtree order (#432, js/goblin/tilesbin.js inTileOrder). goblin-15:
// with BLOCK (bytes, 16 kB unless set; 0, none; #724), a theme of more than two blocks' bytes in blocks along a Hilbert curve, each
// packed on its own, t.blocks their sizes and boxes: a small box reads the blocks it meets. One of
// less is one block, and poi's pieces have boxes too, t.pieceBoxes (#1364).
// goblin-16: the same tiles; its by-kind copy's tag index's values folded, and the complete tag
// index, tagix.rs (#877). goblin-17: poi's pieces blocks too, of up to MAX_AREAS areas of the tile
// (t.pieceAreas: which each is of), not of kinds (#1390).
//   goblin-rs themed SIDECAR_DIR OUTDIR   [JOBS, PART_MAX, ROOT, BLOCK, QRANK]
// TOL_C, a huge shape's coarse outline's error, in degrees (0.0026): each is written apart
// beside it, kind "c" (#905), for a map zoomed out and a region's cut.
// QRANK (as goblin-rs names takes it, qrank.rs): each record with a wikidata item its rank as
// "@pop" (#869), and index.json's popularity "@pop", so pois' popularity is the record's own.
// (CI reads the packs back with the browser's decoder, tools/goblin/roundtrip.mjs, #491.)

use crate::codec::{encode, Rec};
use crate::geometry::Geom;
use crate::json;
use crate::keys::query_keys;
use crate::records::Parser;
use crate::tiledec::{write_huge, HugeAt, HUGE, PLACE};
use crate::themes::{head_of_themes, tags_weight, theme_of, weight_of, AREA_WEIGHT, MAX_AREAS, PIECE, THEMES};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Condvar, LazyLock, Mutex};
use std::io::Write;

const BIG: usize = 20000;
const ROUTES: usize = 6;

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
/// whole m², so pois' area(shape) needs no shape. Only an area's: a
/// line's size is its box's, as ever.
/// Each address's town and region, as the name index finds them (names.rs AddressTowns), as
/// @town and @region tags: pois' address (words.rs address_text), "35 Dekay Street,
/// Kitchener, Ontario", whatever its addr:city says.
fn address_towns(t: &crate::names::AddressTowns, recs: &mut [Rec]) {
    for r in recs.iter_mut() {
        let has = |k: &str| r.tags.iter().any(|(a, v)| a == k && !v.trim().is_empty());
        if !has("addr:housenumber") || !(has("addr:street") || has("addr:place")) {
            continue;
        }
        let Some(p) = r.p.or_else(|| r.b.map(|b| [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0])) else { continue };
        if let Some((town, region)) = t.at(p[0], p[1]) {
            if !town.is_empty() {
                r.tags.push(("@town".to_string(), town.to_string()));
            }
            if !region.is_empty() {
                r.tags.push(("@region".to_string(), region.to_string()));
            }
        }
    }
}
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
/// A huge shape's coarse outline's error (#905): TOL_C degrees (~290 m); index.json says it in
/// metres ("coarse").
pub const TOL_C: f64 = 2.6e-3;
pub fn coarse_tol() -> f64 {
    TOL_C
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
    pub chunks: [usize; 7],
    pub pieces: Vec<usize>,
    /// Each piece's box (#1364), on blocks_box's scale.
    pub piece_boxes: Vec<[u8; 4]>,
    /// The area of the tile each is of (#1390): its bit in the head's.
    pub piece_areas: Vec<u8>,
    /// Each theme's blocks (#724, BLOCK): [size, box, points' box (routes')] each, on blocks_box's
    /// scale, one at least of a theme with records (#1364); empty: none, or BLOCK=0 (poi's: its
    /// pieces, never blocks).
    pub blocks: [Vec<(usize, [u8; 4], [u8; 4])>; 7],
    pub big: usize,
    /// Its admin boundaries' shapes, for names (BOUNDARIES: names.rs boundaries_bin).
    pub bounds: Vec<u8>,
    /// Their bytes, before they're packed (DROP_TILES).
    pub bounds_len: u64,
    /// Its relations' ids and themes, for relations.bin (#685: relindex.rs).
    /// Its relations: id, theme, and block (0: the theme isn't in blocks; else its place + 1).
    pub rels: Vec<(i64, u8, u32)>,
    /// And their members, for members.bin (#1316: members.rs).
    pub wants: Vec<crate::members::Want>,
    /// Its nodes' and ways' the same, for nodes.bin and ways.bin (#798: relindex.rs Spill):
    /// block, its place + 1 in a theme in blocks, or its piece's in poi; 0, neither.
    pub ids: [Vec<(i64, u8, u32)>; 2],
    /// The weight (weight_of) of the records of each theme the by-kind copy leaves out
    /// (COVERABLE) that have each of its kinds' keys (COPY_KEYS), and of them all (the
    /// last): for goblin-rs kinds, which copies those of the rare keys too (#752).
    pub kind_weights: KindWeights,
    /// Each key's records: in the themes the by-kind copy holds whole (poi, land, routes)
    /// and in the rest (#789): for goblin-rs kinds, which copies the rest's too of a key
    /// with few there (WIDEN_MAX), so has_tag() of it, anywhere, is complete.
    pub key_counts: FxHashMap<String, [u64; 2]>,
    /// Its huge shapes, as its head lists them, for the writer to keep each once (#930):
    /// a shape another tile wrote already, its head pointing at that one.
    pub bigs: Vec<BigEntry>,
    /// Where its blocks say where their huge shapes are (tiledec.rs HUGE): from its head's end,
    /// and each, its place among bigs and its coarse outline's.
    pub places: Vec<(usize, Vec<(usize, Option<usize>)>)>,
    /// Its head's first frame's bytes: its head is two zstd frames (#930), its JSON up to its
    /// "big", then its "big" alone, so the writer makes only that again, if a huge shape is
    /// another tile's (the readers read the frames one after another, as one).
    pub head_pre: usize,
    /// Its huge shapes' coarse outlines, for the writer to put with every tile's (#989).
    pub outlines: Outlines,
    /// Its records' last edits and versions, a block for each of its blocks (meta.rs, #1171):
    /// with EDITS, else empty.
    pub meta: Vec<u8>,
    pub meta_counts: crate::meta::Counts,
}

/// A huge shape of a tile's, as its head lists it: [type, id, kind, at, length, tags, bbox], and if
/// it's in runs (runs.rs), its list's end; `rest` from its tags on (",{…},[…]]"), `at` where its bytes are in the tile's.
pub struct BigEntry {
    pub t: u8,
    pub id: i64,
    pub kind: &'static str,
    pub at: usize,
    pub len: usize,
    pub list: usize,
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

/// A tile's outlines (its huge shapes' coarse ones, #989), apart from it: their bytes, side
/// by side in its "c" entries' order (their `at` from the first), and each's place in the
/// order they're written in: its kind (its first, a boundary's with its admin_level), and
/// where on the curve.
#[derive(Default)]
pub struct Outlines {
    pub bytes: Vec<u8>,
    pub order: Vec<(String, u64)>,
}

const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// zstd frames of `text` as it is, not compressed: another text of its length takes the same
/// bytes, so one can be written over it.
fn stored(text: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    for part in text.chunks(1 << 16) {
        out.extend_from_slice(&[0x28, 0xb5, 0x2f, 0xfd, 0xa0]); // (one segment, its size in four bytes)
        out.extend_from_slice(&(part.len() as u32).to_le_bytes());
        out.extend_from_slice(&((part.len() as u32) << 3 | 1).to_le_bytes()[..3]); // (the last block, raw)
        out.extend_from_slice(part);
    }
    out
}

/// What a block says of its huge shapes, stored(): its bytes, and where one of its text's is.
fn places_frame(list: &[HugeAt]) -> Vec<u8> {
    let mut s = Vec::with_capacity(list.len() * PLACE + 4);
    write_huge(list, &mut s);
    stored(&s)
}
fn places_len(n: usize) -> usize {
    let s = n * PLACE + 4;
    s + 12 * s.div_ceil(1 << 16)
}
fn in_stored(at: usize) -> usize {
    at + 12 * ((at >> 16) + 1)
}

/// A head's last frames: where its outlines are (js/goblin/heads.js), and its end.
fn outlines_frames(at: impl Iterator<Item = u64>) -> Vec<u8> {
    let mut s = b",\"outlines\":\"".to_vec();
    for a in at {
        assert!(a < 1 << 36, "outlines: past what six digits say");
        s.extend((0..6).rev().map(|i| DIGITS[(a >> (6 * i)) as usize & 63]));
    }
    s.extend_from_slice(b"\"}");
    stored(&s)
}

/// A head's bytes after its first frame: its "big", and its outlines' places, not known yet.
fn head_rest(list: &[(&BigEntry, i64)]) -> Vec<u8> {
    let n = list.iter().filter(|(b, _)| b.kind == "c").count();
    let mut out = crate::pack::pack_with(format!(",\"big\":{}{}", big_json(list), if n > 0 { "" } else { "}" }).as_bytes(), crate::dicts::of("heads"));
    if n > 0 {
        out.extend(outlines_frames(std::iter::repeat_n(0, n)));
    }
    out
}

/// A tile's head, unpacked: js/goblin/heads.js headOf.
pub fn read_head(bytes: &[u8]) -> Value {
    head_of_json(&crate::pack::unpack(bytes))
}
/// The same, but its "big" alone: its first frame, all before it (head_rest), not unpacked.
pub fn read_head_big(bytes: &[u8]) -> Value {
    match zstd::zstd_safe::find_frame_compressed_size(bytes) {
        Ok(n) if n < bytes.len() => {
            let mut json = crate::pack::unpack(&bytes[n..]);
            assert!(json.starts_with(b",\"big\":"), "a head's second frame isn't its big");
            json[0] = b'{';
            head_of_json(&json)
        }
        _ => read_head(bytes),
    }
}
fn head_of_json(json: &[u8]) -> Value {
    let mut head: Value = serde_json::from_slice(json).unwrap();
    if let Some(Value::String(s)) = head.as_object_mut().unwrap().remove("outlines") {
        let mut at = s.as_bytes().chunks(6).map(|d| d.iter().fold(0u64, |n, c| n * 64 + DIGITS.iter().position(|x| x == c).unwrap() as u64));
        for b in head["big"].as_array_mut().unwrap() {
            if b[2].as_str() == Some("c") {
                b[3] = at.next().unwrap().into();
            }
        }
    }
    head
}

/// A tile's blocks' places: where each block's are, from the tile's head's end, and each's outline.
type TilePlaces = Vec<(usize, Vec<Option<u32>>)>;
/// The outlines of every tile, as they come (outlines.tmp), each once; then sorted, written
/// in parts, and the heads told where each is (finish).
struct OutlinesFile {
    dir: String,
    tmp: std::io::BufWriter<std::fs::File>,
    bytes: u64,
    groups: FxHashMap<String, u32>,
    /// Each: its kind's number, curve place, type, id; where it is in outlines.tmp, and length.
    all: Vec<(u32, u64, u8, i64, u64, u32)>,
    seen: FxHashMap<(u8, i64), (u32, u64)>,
    /// Each tile's with any: its head's end, in the pack, and theirs in all; and its blocks'
    /// with any (Converted's places), theirs by their place in the tile's.
    tiles: Vec<(u64, Vec<u32>, TilePlaces)>,
}
impl OutlinesFile {
    fn new(dir: &str) -> OutlinesFile {
        OutlinesFile { dir: dir.into(), tmp: std::io::BufWriter::new(std::fs::File::create(format!("{dir}/outlines.tmp")).unwrap()), bytes: 0, groups: FxHashMap::default(), all: Vec::new(), seen: FxHashMap::default(), tiles: Vec::new() }
    }
    /// A tile's, its head ending at `end` in the pack.
    fn tile(&mut self, c: &Converted, end: u64) {
        let mut list = Vec::new();
        for (b, (group, m)) in c.bigs.iter().filter(|b| b.kind == "c").zip(&c.outlines.order) {
            let bytes = &c.outlines.bytes[b.at..b.at + b.len];
            let h = hash(bytes);
            let i = match self.seen.get(&(b.t, b.id)) {
                Some(&(i, was)) if was == h => i,
                _ => {
                    let n = self.groups.len() as u32;
                    let g = *self.groups.entry(group.clone()).or_insert(n);
                    self.all.push((g, *m, b.t, b.id, self.bytes, b.len as u32));
                    self.tmp.write_all(bytes).unwrap();
                    self.bytes += b.len as u64;
                    let i = self.all.len() as u32 - 1;
                    self.seen.insert((b.t, b.id), (i, h));
                    i
                }
            };
            list.push(i);
        }
        if !list.is_empty() {
            let mut of = vec![0u32; c.bigs.len()];
            c.bigs.iter().enumerate().filter(|(_, b)| b.kind == "c").zip(0..).for_each(|((i, _), n)| of[i] = n);
            let places = c.places.iter().map(|(at, l)| (*at, l.iter().map(|p| p.1.map(|i| of[i])).collect())).collect();
            self.tiles.push((end, list, places));
        }
    }
    /// outlines.N.pack, of at most part_max each, and the heads in the packs (`parts`) told.
    /// The starts of its parts.
    fn finish(self, parts: &[(String, usize)], part_max: usize) -> Vec<u64> {
        use rayon::prelude::*;
        use std::os::unix::fs::FileExt;
        drop(self.tmp.into_inner().unwrap());
        let path = format!("{}/outlines.tmp", self.dir);
        let mut names: Vec<(&String, u32)> = self.groups.iter().map(|(k, &n)| (k, n)).collect();
        names.sort();
        let mut rank = vec![0u32; names.len()];
        for (i, (_, n)) in names.iter().enumerate() {
            rank[*n as usize] = i as u32;
        }
        let all = &self.all;
        let mut order: Vec<u32> = (0..all.len() as u32).collect();
        order.par_sort_unstable_by_key(|&i| { let (g, m, t, id, at, _) = all[i as usize]; (rank[g as usize], m, t, id, at) });
        let mut at = vec![0u64; all.len()];
        let mut files: Vec<(u64, Vec<u32>)> = Vec::new();
        let mut end = 0u64;
        for &i in &order {
            let len = all[i as usize].5 as u64;
            if files.last().is_none_or(|(s, _)| end > *s && end + len - s > part_max as u64) {
                files.push((end, Vec::new()));
            }
            files.last_mut().unwrap().1.push(i);
            at[i as usize] = end;
            end += len;
        }
        let tmp = std::fs::File::open(&path).unwrap();
        files.par_iter().enumerate().for_each(|(n, (_, list))| {
            let mut out = Vec::new();
            for &i in list {
                let from = out.len();
                out.resize(from + all[i as usize].5 as usize, 0);
                tmp.read_exact_at(&mut out[from..], all[i as usize].4).unwrap();
            }
            std::fs::write(format!("{}/outlines.{n}.pack", self.dir), out).unwrap();
        });
        std::fs::remove_file(&path).unwrap();
        // (A head is whole in a part: only a tile of its own part is over part_max.)
        self.tiles.par_chunks(256).for_each(|tiles| {
            let mut open: Option<(usize, std::fs::File)> = None;
            for (head_end, list, places) in tiles {
                let frames = outlines_frames(list.iter().map(|&i| at[i as usize]));
                let from = *head_end - frames.len() as u64;
                let p = parts.partition_point(|p| p.1 as u64 <= from) - 1;
                if open.as_ref().is_none_or(|o| o.0 != p) {
                    open = Some((p, std::fs::OpenOptions::new().read(true).write(true).open(format!("{}/{}", self.dir, parts[p].0)).unwrap()));
                }
                let f = &open.as_ref().unwrap().1;
                f.write_all_at(&frames, from - parts[p].1 as u64).unwrap();
                for (from, each) in places {
                    let from = head_end + *from as u64 - parts[p].1 as u64;
                    let mut b = vec![0; places_len(each.len())];
                    f.read_exact_at(&mut b, from).unwrap();
                    for (k, o) in each.iter().enumerate().filter_map(|(k, o)| Some((k, (*o)?))) {
                        for (j, x) in at[list[o as usize] as usize].to_le_bytes()[..6].iter().enumerate() {
                            b[in_stored(k * PLACE + 17 + j)] = *x;
                        }
                    }
                    f.write_all_at(&b, from).unwrap();
                }
            }
        });
        println!("outlines: {}, {:.2} MB in {} parts", all.len(), end as f64 / 1e6, files.len());
        files.iter().map(|f| f.0).collect()
    }
}

fn hash(b: &[u8]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    b.hash(&mut h);
    h.finish()
}

/// Huge shapes written so far (#930), by type, id and kind: where each is in the pack, its
/// length and its bytes' hash.
pub type Shared = FxHashMap<(u8, i64, &'static str), (usize, usize, u64)>;

/// A converted tile, to be written at `offset`, with each huge shape that a tile before it wrote
/// already (the same bytes) not written again: its head's entry points at that one, its `at`
/// from this tile's start (negative). Its head made again only then. Its own, in `shared`.
pub fn share(c: &mut Converted, offset: usize, shared: &mut Shared) {
    let body = c.bytes.len() - c.big;
    // (Not its outlines, "c": they're apart, OutlinesFile's to keep once.)
    let own = |b: &BigEntry| b.kind != "c";
    let hashes: Vec<u64> = c.bigs.iter().map(|b| if own(b) { hash(&c.bytes[body + b.at..body + b.at + b.len]) } else { 0 }).collect();
    let theirs: Vec<Option<usize>> = c.bigs.iter().zip(&hashes).map(|(b, h)| shared.get(&(b.t, b.id, b.kind)).filter(|s| s.1 == b.len && s.2 == *h).map(|s| s.0)).collect();
    if theirs.iter().all(Option::is_none) {
        for (b, h) in c.bigs.iter().zip(&hashes).filter(|(b, _)| own(b)) {
            shared.insert((b.t, b.id, b.kind), (offset + body + b.at, b.len, *h));
        }
        let at: Vec<usize> = c.bigs.iter().map(|b| offset + body + b.at).collect();
        fill_places(c, &at);
        return;
    }
    let mut at = 0usize;
    let list: Vec<(&BigEntry, i64)> = c.bigs.iter().zip(&theirs).map(|(b, t)| match t {
        Some(abs) => (b, *abs as i64 - offset as i64),
        None if !own(b) => (b, 0),
        None => {
            let a = at;
            at += b.len;
            (b, a as i64)
        }
    }).collect();
    let mut head = c.bytes[..c.head_pre].to_vec();
    head.extend(head_rest(&list));
    let mut bytes = Vec::with_capacity(head.len() + body - c.head + at);
    bytes.extend_from_slice(&head);
    bytes.extend_from_slice(&c.bytes[c.head..body]);
    let end = offset + bytes.len();
    let at_of: Vec<usize> = list.iter().zip(&theirs).map(|((_, a), t)| t.unwrap_or(end + (*a).max(0) as usize)).collect();
    for ((b, h), t) in c.bigs.iter().zip(&hashes).zip(&theirs) {
        if t.is_none() && own(b) {
            shared.insert((b.t, b.id, b.kind), (offset + bytes.len(), b.len, *h));
            bytes.extend_from_slice(&c.bytes[body + b.at..body + b.at + b.len]);
        }
    }
    debug_assert_eq!(bytes.len(), end - offset + at);
    c.head = head.len();
    c.big = at;
    c.bytes = bytes;
    fill_places(c, &at_of);
}
/// Its blocks told where their huge shapes are (at: each of bigs', in the pack). Their coarse
/// outlines, once every tile's are written: OutlinesFile.
fn fill_places(c: &mut Converted, at: &[usize]) {
    for (from, list) in &c.places {
        let each: Vec<HugeAt> = list.iter().map(|&(i, o)| {
            let b = &c.bigs[i];
            HugeAt { t: b.t, id: b.id, outline: b.kind == "o", at: at[i] as u64, len: b.len, coarse: o.map(|o| (0, c.bigs[o].len)), list: b.list }
        }).collect();
        let b = places_frame(&each);
        c.bytes[c.head + from..][..b.len()].copy_from_slice(&b);
    }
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
pub type KindWeights = [[u64; crate::kinds::COPY_KEYS.len() + 1]; 7];
/// (themes: each record's; tags: their tags' weights.)
fn kind_weights(records: &[Rec], themes: &[u8], tags: &[usize]) -> KindWeights {
    static AT: LazyLock<FxHashMap<&str, usize>> = LazyLock::new(|| crate::kinds::COPY_KEYS.iter().enumerate().map(|(i, k)| (*k, i)).collect());
    let at = &*AT;
    let mut w: KindWeights = [[0; crate::kinds::COPY_KEYS.len() + 1]; 7];
    for ((r, &th), &tags) in records.iter().zip(themes).zip(tags) {
        let th = th as usize;
        if !COVERABLE.contains(&th) {
            continue;
        }
        let n = weight_of(r, tags) as u64;
        w[th][crate::kinds::COPY_KEYS.len()] += n;
        for (k, _) in &r.tags {
            if let Some(&i) = at.get(k.as_str()) {
                w[th][i] += n;
            }
        }
    }
    w
}
/// What the by-kind copy's choice of records is made from (kinds.rs covers_of, widen_of), counted as
/// the sidecar is built, so that themed can file the copy's records as it reads each tile
/// (kinds.rs Early): each key's records, as key_counts has them; and kind_weights' weights, but of
/// its shapes before they're simplified, so what's chosen by them is checked once themed's are known.
#[derive(Default)]
pub struct Counted {
    weights: KindWeights2,
    keys: FxHashMap<String, [u64; 2]>,
}
#[derive(Clone)]
struct KindWeights2(KindWeights);
impl Default for KindWeights2 {
    fn default() -> Self {
        KindWeights2([[0; crate::kinds::COPY_KEYS.len() + 1]; 7])
    }
}
/// In the sidecar: { kindKeys: as index.json's, keys: as keycounts.json.zst }.
const COUNTED: &str = "counted.json.zst";
impl Counted {
    /// A record: its type, tags and shape's points.
    pub fn add(&mut self, t: u8, tags: &[(&str, &str)], points: usize) {
        let th = crate::themes::theme_of_tags(t, tags.iter().copied());
        let w = &mut self.weights.0[th];
        if COVERABLE.contains(&th) {
            let n = (16 + 8 * points + tags.iter().map(|(k, v)| crate::themes::units(k) + crate::themes::units(v)).sum::<usize>()) as u64;
            w[crate::kinds::COPY_KEYS.len()] += n;
            tags.iter().filter_map(|(k, _)| crate::kinds::copy_key(k)).for_each(|i| w[i] += n);
        }
        let side = usize::from(!matches!(th, 0 | 4 | 6));
        for (k, _) in tags {
            match self.keys.get_mut(*k) {
                Some(c) => c[side] += 1,
                None => { self.keys.insert(k.to_string(), if side == 0 { [1, 0] } else { [0, 1] }); }
            }
        }
    }
    pub fn merge(&mut self, o: Counted) {
        self.weights.0.iter_mut().flatten().zip(o.weights.0.iter().flatten()).for_each(|(a, b)| *a += b);
        for (k, n) in o.keys {
            let a = self.keys.entry(k).or_default();
            *a = [a[0] + n[0], a[1] + n[1]];
        }
    }
    pub fn write(&self, sidecar: &str) {
        let all = serde_json::json!({ "kindKeys": kind_keys_json(&self.weights.0), "keys": key_counts_value(&self.keys) });
        std::fs::write(format!("{sidecar}/{COUNTED}"), crate::pack::pack(all.to_string().as_bytes())).unwrap();
    }
    /// As written, if the sidecar has it.
    fn read(sidecar: &str) -> Option<Value> {
        Some(serde_json::from_slice(&crate::pack::unpack(&std::fs::read(format!("{sidecar}/{COUNTED}")).ok()?)).unwrap())
    }
}
fn key_counts(records: &[Rec], themes: &[u8]) -> FxHashMap<String, [u64; 2]> {
    let mut out: FxHashMap<String, [u64; 2]> = FxHashMap::default();
    for (r, th) in records.iter().zip(themes) {
        let side = if matches!(th, 0 | 4 | 6) { 0 } else { 1 };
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
fn key_counts_value(c: &FxHashMap<String, [u64; 2]>) -> Value {
    let mut keys: Vec<(&String, &[u64; 2])> = c.iter().filter(|(_, n)| n[0] > 0 && n[1] > 0).collect();
    keys.sort();
    let mut o = Map::new();
    for (k, n) in keys {
        o.insert(k.clone(), serde_json::json!([n[0], n[1]]));
    }
    Value::Object(o)
}
fn key_counts_json(c: &Value) -> Vec<u8> {
    let mut s = String::new();
    js_json(&mut s, c);
    crate::pack::pack(s.as_bytes())
}
/// index.json's kindKeys: { theme: { total, keys: { key: weight } } }, the themes and
/// keys with any.
fn kind_keys_json(w: &KindWeights) -> Value {
    let mut o = Map::new();
    for th in COVERABLE {
        let total = w[th][crate::kinds::COPY_KEYS.len()];
        if total == 0 {
            continue;
        }
        let mut keys = Map::new();
        for (i, k) in crate::kinds::COPY_KEYS.iter().enumerate() {
            if w[th][i] > 0 {
                keys.insert((*k).into(), w[th][i].into());
            }
        }
        o.insert(THEMES[th].into(), serde_json::json!({ "total": total, "keys": keys }));
    }
    Value::Object(o)
}

/// Where every waterway way ends (#1232), 4 bytes each: a huge waterway's
/// outline keeps its points there, so that the tributaries and side channels that end on
/// it, in its layer, still meet it. (One pass over the sidecar, its waterways alone decoded.)
pub fn waterway_ends(src: &str, ext: &str, tips: &[String], guid: &str) -> crate::lossy::Ends {
    use rayon::prelude::*;
    let started = std::time::Instant::now();
    // (The sidecar's, as its build wrote it; else found here, once, and kept beside it for
    // the next step: a sidecar of before, or another GOB's file.)
    let path = format!("{src}/waterway-ends.bin");
    if let Some(e) = crate::lossy::Ends::read(&path, guid) {
        eprintln!("waterway ends: {}, the sidecar's, {:.1} MB", e.len(), e.bytes() as f64 / 1e6);
        return e;
    }
    let want = |t: u8, tags: &[(&str, &str)]| t == 1 && tags.iter().any(|(k, _)| *k == "waterway");
    let ends: Vec<u64> = tips
        .par_iter()
        .flat_map_iter(|tip| {
            let recs: Vec<Rec> = if ext.starts_with("rec.") {
                crate::recbin::decode_some(&read_tile(src, ext, tip), want).into_iter().map(|(_, r)| r).collect()
            } else {
                raw_records(src, ext, tip).into_iter().filter(|r| want(r.t, &r.tags.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect::<Vec<_>>())).collect()
            };
            let mut out = Vec::new();
            for r in &recs {
                let lines: Vec<&Vec<[f64; 2]>> = match &r.g {
                    Some(Geom::LineString(c)) => vec![c],
                    Some(Geom::MultiLineString(ls)) => ls.iter().collect(),
                    _ => Vec::new(),
                };
                for l in lines.into_iter().filter(|l| !l.is_empty()) {
                    out.push(crate::lossy::end_key(&l[0]));
                    out.push(crate::lossy::end_key(&l[l.len() - 1]));
                }
            }
            out
        })
        .collect();
    let ends = crate::lossy::Ends::new(ends);
    eprintln!("waterway ends: {} in {:.1} s, {:.1} MB", ends.len(), started.elapsed().as_secs_f64(), ends.bytes() as f64 / 1e6);
    if let Err(e) = ends.write(&path, guid) {
        eprintln!("waterway ends: not kept ({path}: {e})");
    }
    ends
}

/// waterway_ends of a sidecar, by its index.json (kinds.rs's twins').
pub fn waterway_ends_of(src: &str) -> crate::lossy::Ends {
    let index: Value = serde_json::from_str(&std::fs::read_to_string(format!("{src}/index.json")).unwrap_or_else(|e| panic!("{src}/index.json: {e}"))).unwrap();
    let ext = index.get("tileExt").and_then(|e| e.as_str()).unwrap_or("json.zst").to_string();
    let tips: Vec<String> = index["tiles"].as_array().map(|ts| ts.iter().map(|t| { let mut s = String::new(); js_json(&mut s, &t["tip"]); s }).collect()).unwrap_or_default();
    waterway_ends(src, &ext, &tips, index["source"]["guid"].as_str().unwrap_or(""))
}

/// ONLY=file (goblin-rs layer's OUT.gob.only, #640: type << 60 | id, u64s): the only features to publish.
/// The sidecar's others are there for what's asked of all of them: what a line shares with those beside it (shared.rs).
fn only(t: u8, id: i64) -> bool {
    static ONLY: std::sync::LazyLock<Option<FxHashSet<u64>>> = std::sync::LazyLock::new(|| {
        let p = std::env::var("ONLY").ok().filter(|p| !p.is_empty())?;
        Some(std::fs::read(&p).unwrap_or_else(|e| panic!("ONLY={p}: {e}")).chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect())
    });
    ONLY.as_ref().is_none_or(|o| o.contains(&((t as u64) << 60 | id as u64)))
}

/// A sidecar tile's records as the packs have them: simplified, with SIMPLIFY (shared.rs).
pub fn tile_records(src: &str, ext: &str, tip: &str) -> Vec<Rec> {
    raw_records(src, ext, tip).into_iter().filter(|r| only(r.t, r.id as i64)).map(crate::shared::simplified).collect()
}

/// tile_records, but only those `want` takes, by their type and tags (recbin.rs decode_some),
/// each with its place among them all.
pub fn tile_records_some(src: &str, ext: &str, tip: &str, mut want: impl FnMut(u8, &[(&str, &str)]) -> bool) -> Vec<(usize, Rec)> {
    let some = if ext.starts_with("rec.") {
        crate::recbin::decode_some(&read_tile(src, ext, tip), want)
    } else {
        raw_records(src, ext, tip).into_iter().enumerate().filter(|(_, r)| want(r.t, &r.tags.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect::<Vec<_>>())).collect()
    };
    some.into_iter().filter(|(_, r)| only(r.t, r.id as i64)).map(|(n, r)| (n, crate::shared::simplified(r))).collect()
}

/// A sidecar tile's records: binary (tileExt rec.zst, the build's: recbin.rs), or JSON.
pub fn raw_records(src: &str, ext: &str, tip: &str) -> Vec<Rec> {
    let raw = read_tile(src, ext, tip);
    if ext.starts_with("rec.") {
        return crate::recbin::decode(&raw);
    }
    Parser::new(&raw).records().unwrap_or_else(|e| panic!("{src}/tiles/{tip}.{ext}: {e}"))
}

/// DROP_TILES=1, for a small disk: each of the sidecar's tiles deleted once themed has read it, its
/// last time if kinds has its records from there; and what's kept for later in the run packed.
pub fn drop_tiles() -> bool {
    static D: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| std::env::var("DROP_TILES").is_ok_and(|v| v == "1"));
    *D
}
/// In a sidecar whose tiles are gone, or going, by DROP_TILES: for a run after that one.
const DROPPED: &str = "tiles.dropped";
/// Whether a sidecar's tiles are gone: a themed with DROP_TILES began to delete them.
pub fn dropped(src: &str) -> bool {
    std::path::Path::new(&format!("{src}/{DROPPED}")).exists()
}
pub fn read_tile(src: &str, ext: &str, tip: &str) -> Vec<u8> {
    let path = format!("{src}/tiles/{tip}.{ext}");
    let file = std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    assert!(ext.ends_with(".zst"), "{path}: a sidecar's tiles are zstd (.json.gz: from before #845)");
    // (Into one buffer of its size, which its frame says; else as it grows.)
    match zstd::zstd_safe::get_frame_content_size(&file) {
        Ok(Some(n)) if zstd::zstd_safe::find_frame_compressed_size(&file) == Ok(file.len()) => zstd::bulk::decompress(&file, n as usize).unwrap_or_else(|e| panic!("{path}: {e}")),
        _ => zstd::decode_all(&file[..]).unwrap(),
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

/// A record's row's point, as the SQL page's pois has it (tools/sql-rs/src/tiles.rs
/// point_of; js/goblin/index.js query's "@point", #773): with a huge shape (big), its outline's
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

/// These, in their order, cut into at most n of about the same weight.
fn cut_by_weight<T>(rs: Vec<T>, weight: impl Fn(&T) -> usize, n: usize) -> Vec<Vec<T>> {
    let total: usize = rs.iter().map(&weight).sum();
    let (mut out, mut cur, mut w) = (Vec::new(), Vec::new(), 0);
    for r in rs {
        w += weight(&r);
        cur.push(r);
        if w * n >= total * (out.len() + 1) && out.len() + 1 < n {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn convert(mut records: Vec<Rec>, keys: Option<&HashSet<String>>, tile: [f64; 4], block: usize, meta_from: Option<i64>, ends: &crate::lossy::Ends, count: bool) -> Converted {
    let pack = crate::pack::pack;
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
    let themes: Vec<u8> = records.iter().map(|r| theme_of(r) as u8).collect();
    let tag_weights: Vec<usize> = records.iter().map(tags_weight).collect();
    let kind_weights = kind_weights(&records, &themes, &tag_weights);
    // (Not where the sidecar has them, Counted.)
    let key_counts = if count { key_counts(&records, &themes) } else { Default::default() };
    let mut bigs: Vec<Vec<u8>> = Vec::new();
    let mut entries: Vec<BigEntry> = Vec::new();
    // (Those with a huge shape: their rows' points are their own, row_point.)
    let mut had_big = vec![false; records.len()];
    // (And where they are among entries, each with its coarse outline's: the first of them.)
    let mut bigs_of: FxHashMap<usize, Vec<(usize, Option<usize>)>> = FxHashMap::default();
    let mut at = 0usize;
    // (Each huge shape's coarse outline too, apart, as "c" (#905): its points within
    // coarse_tol of it, for a map zoomed out, and a region's cut, to read it first. Not in
    // the tile: with every other tile's, #989.)
    let mut outlines = Outlines::default();
    // (A waterway's member ways' ends kept, #1232: they're in its layer too, rivers of its
    // name, joined to it where they meet; and its points where a waterway ends: a way's, or a
    // relation's of type=waterway or tagged waterway, as a type=site one. A route's ways, paths
    // and roads, aren't.)
    let ov = |r: &Rec| crate::lossy::Overview { tol: coarse_tol(), min: 0.0, joints: r.tags.iter().any(|(k, v)| k == "waterway" || (k == "type" && v == "waterway")), ends };
    for (i, r) in records.iter_mut().enumerate() {
        let ov = ov(r);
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
        for (kind, g, sq) in parts {
            let mut one = Rec { t: r.t, id: r.id, tags: Vec::new(), p: r.p, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(g), o: None, m: None, sq, pa: None, j: None };
            // (In runs if it can be, its rings that are nearly square as any others: runs are of points.)
            let sq = one.sq.take();
            let runs = if kind == "c" { None } else { crate::runs::cut(&encode(&[&one])) };
            let (b, list) = runs.unwrap_or_else(|| { one.sq = sq; (pack(&encode(&[&one])), 0) });
            had_big[i] = true;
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
            if list > 0 {
                rest.push_str(&format!(",{list}"));
            }
            rest.push(']');
            if kind == "c" {
                let [x, y] = r.b.map(|b| [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0]).or(r.p).unwrap_or([0.0, 0.0]);
                let mut group = crate::kinds::filed_kinds(r).swap_remove(0);
                if group == "boundary=administrative" {
                    group = format!("{group} {}", r.tag("admin_level").unwrap_or(""));
                }
                bigs_of.get_mut(&i).unwrap()[0].1 = Some(entries.len());
                entries.push(BigEntry { t: r.t, id: r.id, kind, at: outlines.bytes.len(), len: b.len(), list, rest });
                outlines.order.push((group, crate::kinds::curve(x, y)));
                outlines.bytes.extend(b);
                continue;
            }
            bigs_of.entry(i).or_default().push((entries.len(), None));
            entries.push(BigEntry { t: r.t, id: r.id, kind, at, len: b.len(), list, rest });
            at += b.len();
            bigs.push(b);
        }
    }
    // (Each theme's records, by their places.)
    let weights: Vec<usize> = records.iter().zip(&tag_weights).map(|(r, &w)| weight_of(r, w)).collect();
    let mut parts: Vec<Vec<usize>> = THEMES.iter().map(|_| Vec::new()).collect();
    for (i, &th) in themes.iter().enumerate() {
        parts[th as usize].push(i);
    }
    // A theme's records along a Hilbert curve over the tile, by their boxes' middles.
    let in_order = |i: usize| {
        let by_point = i == ROUTES;
        let key = |r: usize, b: Option<[f64; 4]>| {
            let b = b.unwrap_or([tile[0], tile[1], tile[0], tile[1]]);
            let c = match by_point.then(|| row_point(&records[r], had_big[r])).flatten() {
                Some(p) => p,
                None => [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0],
            };
            let f = |v: f64, lo: f64, hi: f64| (((v - lo) / (hi - lo)).clamp(0.0, 1.0) * 65535.0) as u32;
            crate::hilbert(f(c[0], tile[0], tile[2]), f(c[1], tile[1], tile[3]))
        };
        // (Each with its box, and its place on the curve.)
        let mut rs: Vec<(u64, usize, Option<[f64; 4]>)> = parts[i].iter().map(|&r| { let b = box_of(&records[r]); (key(r, b), r, b) }).collect();
        rs.sort_by_key(|r| r.0);
        rs
    };
    // The poi in areas of the tile (themes.rs MAX_AREAS), stretches of the curve about as big, and
    // each record's theme bits, its area's with poi's: a head says which areas have a tag.
    let areas: Vec<Vec<usize>> = if parts[0].is_empty() { Vec::new() } else {
        let total: usize = parts[0].iter().map(|&r| weights[r]).sum();
        let n = (total / AREA_WEIGHT.max(4 * block)).clamp(1, MAX_AREAS);
        cut_by_weight(in_order(0).into_iter().map(|r| r.1).collect(), |&r| weights[r], n)
    };
    let mut bits: Vec<u32> = themes.iter().map(|&th| 1 << th).collect();
    for (j, a) in areas.iter().enumerate() {
        a.iter().for_each(|&i| bits[i] = 1 | (1 << (PIECE + j)));
    }
    let head_json = head_of_themes(&records, &themes, keys, Some(&bits));
    let own: Vec<(&BigEntry, i64)> = entries.iter().map(|b| (b, if b.kind == "c" { 0 } else { b.at as i64 })).collect();
    let in_heads = crate::dicts::of("heads");
    let mut head = crate::pack::pack_with(head_json.as_bytes(), in_heads);
    let head_pre = head.len();
    head.extend(head_rest(&own));
    let places_of = |rs: &[usize]| -> Vec<(usize, Option<usize>)> { rs.iter().filter_map(|r| bigs_of.get(r)).flatten().copied().collect() };
    let encode_rs = |i: usize, rs: &[usize]| {
        if rs.is_empty() {
            return Vec::new();
        }
        let n = places_of(rs).len();
        let rs: Vec<&Rec> = rs.iter().map(|&i| &records[i]).collect();
        // (Whole tag sets: not key sets, nor the smaller of the two, #738.)
        let mut b = encode(&rs);
        if n == 0 {
            return crate::pack::pack_with(&b, crate::dicts::of(THEMES[i]));
        }
        // (Where its huge shapes are, not known yet: as many bytes, fill_places'.)
        b[0] |= HUGE;
        let mut b = crate::pack::pack_with(&b, crate::dicts::of(THEMES[i]));
        b.resize(b.len() + places_len(n), 0);
        b
    };
    // Its pieces: each area whole, or in blocks if it's more than two blocks' bytes, as the other
    // themes' are (#1390), and which area each is of.
    // (How big, by its weight and what one of them is packed: packing each whole to find out, and
    // then its blocks, was a tenth of themed's CPU.)
    let weigh = |a: &[usize]| a.iter().map(|&r| weights[r]).sum::<usize>();
    let packs_to = areas.get(areas.len() / 2).map_or(0.0, |a| encode_rs(0, a).len() as f64 / weigh(a).max(1) as f64);
    let (mut pieces, mut piece_areas) = (Vec::new(), Vec::new());
    for (j, a) in areas.into_iter().enumerate() {
        let bytes = (weigh(&a) as f64 * packs_to) as usize;
        if block == 0 || bytes <= 2 * block {
            pieces.push(a);
        } else {
            pieces.extend(cut_by_weight(a, |&r| weights[r], bytes.div_ceil(block)));
        }
        piece_areas.resize(pieces.len(), j as u8);
    }
    let piece_bytes: Vec<Vec<u8>> = pieces.iter().map(|p| encode_rs(0, p)).collect();
    // How many bytes a big theme is, whole: guessed, for how many blocks to cut it into (below),
    // from SAMPLES stretches of it along the curve, by weight, each of SAMPLE blocks' weight
    // (about a block's bytes, or less). Compressing it all to find out, and then its blocks,
    // was a tenth of themed's CPU. A stretch by itself compresses less well than in its
    // theme: SAMPLE_LESS makes up for it (about as many blocks as there were, on 17 places). Not of
    // its weight alone: bytes to a weight are several times as many in one place as another.
    // (0: not guessed, small or near it: compressed whole.)
    const SAMPLES: usize = 2;
    const SAMPLE: usize = 4;
    const SAMPLE_LESS: f64 = 0.9;
    let guess = |i: usize, rs: &[(u64, usize, Option<[f64; 4]>)], total: usize| -> usize {
        let (mut at, mut w, mut bytes, mut of) = (0, 0, 0, 0);
        for k in 0..SAMPLES {
            // (About the middle of each of SAMPLES equal parts.)
            let from = total * (2 * k + 1) / (2 * SAMPLES) - SAMPLE * block / 2;
            let mut upto = |w: &mut usize, to: usize| {
                while *w < to && at < rs.len() {
                    *w += weights[rs[at].1];
                    at += 1;
                }
                at
            };
            let first = upto(&mut w, from);
            let was = w;
            let last = upto(&mut w, was + SAMPLE * block);
            bytes += encode_rs(i, &rs[first..last].iter().map(|r| r.1).collect::<Vec<_>>()).len();
            of += w - was;
        }
        let g = (SAMPLE_LESS * total as f64 * bytes as f64 / of.max(1) as f64) as usize;
        if g > 3 * block { g } else { 0 }
    };
    // Each theme's size whole, and its bytes, or if that's a guess, none yet, but its records in
    // order.
    let mut whole = [0usize; 7];
    let mut ordered: [Vec<(u64, usize, Option<[f64; 4]>)>; 7] = Default::default();
    let mut chunks: Vec<Vec<u8>> = Vec::with_capacity(parts.len());
    for (i, rs) in parts.iter().enumerate() {
        let total: usize = rs.iter().map(|&r| weights[r]).sum();
        if i > 0 && block > 0 && total > 24 * block {
            ordered[i] = in_order(i);
            whole[i] = guess(i, &ordered[i], total);
        }
        chunks.push(if whole[i] > 0 { Vec::new() } else if i == 0 { piece_bytes.concat() } else { encode_rs(i, rs) });
        whole[i] = whole[i].max(chunks[i].len());
    }
    // A block's box, of its records' boxes, and (points: a routes block's, #724) its rows' points'
    // (row_point), for a query of rows by their points (the SQL page's pois), which reads a
    // block only if both meet its box.
    let boxes = |rs: &mut dyn Iterator<Item = (usize, Option<[f64; 4]>)>, points: bool| -> ([u8; 4], [u8; 4]) {
        let mut bb = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        let mut pb = bb;
        for (at, b) in rs {
            let r = &records[at];
            if let Some(b) = b {
                bb = [bb[0].min(b[0]), bb[1].min(b[1]), bb[2].max(b[2]), bb[3].max(b[3])];
            }
            if !points {
                continue;
            }
            // (Every point its row might have, row_point's and the others, so one
            // a little off isn't lost: its own, its shape's, its outline's. None:
            // anywhere.)
            // (row_point's is one of these: but for a point's shape, as it is, a label
            // point, each worked out once.)
            let mut pts = [
                r.p.or(r.b.map(|b| [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0])),
                r.g.as_ref().map(crate::geometry::label_point),
                r.o.as_ref().map(crate::geometry::label_point),
                match r.g { Some(Geom::Point(p)) if !had_big[at] => Some(p), _ => None },
            ];
            if pts.iter().all(Option::is_none) {
                pts = [Some([f64::NEG_INFINITY; 2]), Some([f64::INFINITY; 2]), None, None];
            }
            debug_assert!(row_point(r, had_big[at]).is_none_or(|p| pts.contains(&Some(p))));
            const E: f64 = 1e-4;
            for [x, y] in pts.into_iter().flatten() {
                pb = [pb[0].min(x - E), pb[1].min(y - E), pb[2].max(x + E), pb[3].max(y + E)];
            }
        }
        (blocks_box(tile, bb), blocks_box(tile, pb))
    };
    // A theme of more than two blocks' bytes in blocks (#724, BLOCK): its records along a
    // Hilbert curve over the tile, by their boxes' middles, cut by weight into as many as its
    // bytes (or its guess, above) are blocks; each packed on its own, with the box of its records' boxes. A small box reads those it meets.
    // Routes along the curve by their points, not their boxes' middles: a long
    // route's box meets most boxes, its point few (a small box with no tag, in France: its
    // routes 34 MB -> 6, the map's by their boxes 34 -> 40).
    let mut blocks: [Vec<(usize, [u8; 4], [u8; 4])>; 7] = Default::default();
    // (Each record's block, its place + 1: a relation's, so relations.bin can say it: a
    // lookup by id reads that block, not its theme's every one. And each node's and way's, for
    // nodes.bin and ways.bin, #798; poi's, its piece's.)
    let mut block_of = vec![0u32; records.len()];
    // (Each theme's blocks' records, for their metadata, meta.rs: none, a theme not in blocks.)
    let mut block_recs: [Vec<Vec<usize>>; 7] = Default::default();
    for (j, p) in pieces.iter().enumerate() {
        p.iter().filter(|&&i| records[i].t < 2).for_each(|&i| block_of[i] = j as u32 + 1);
    }
    if block > 0 {
        for i in 1..parts.len() {
            if whole[i] <= 2 * block {
                continue;
            }
            let rs = std::mem::take(&mut ordered[i]);
            let rs = if rs.is_empty() { in_order(i) } else { rs };
            let n = whole[i].div_ceil(block);
            let out = cut_by_weight(rs, |r| weights[r.1], n);
            let mut bytes = Vec::new();
            for (j, rs) in out.iter().enumerate() {
                rs.iter().for_each(|r| block_of[r.1] = j as u32 + 1);
                block_recs[i].push(rs.iter().map(|r| r.1).collect());
                let packed = encode_rs(i, &rs.iter().map(|r| r.1).collect::<Vec<_>>());
                let (bb, pb) = boxes(&mut rs.iter().map(|r| (r.1, r.2)), i == ROUTES);
                blocks[i].push((packed.len(), bb, pb));
                bytes.extend_from_slice(&packed);
            }
            chunks[i] = bytes;
        }
        // (A theme of less, one block: it has a box all the same, #1364.)
        for i in 1..parts.len() {
            if blocks[i].is_empty() && !chunks[i].is_empty() {
                let (bb, pb) = boxes(&mut parts[i].iter().map(|&r| (r, box_of(&records[r]))), i == ROUTES);
                blocks[i].push((chunks[i].len(), bb, pb));
            }
        }
    }
    let piece_boxes = pieces.iter().map(|p| boxes(&mut p.iter().map(|&r| (r, box_of(&records[r]))), false).0).collect();
    let mut bytes = Vec::with_capacity(head.len() + chunks.iter().map(|c| c.len()).sum::<usize>() + at);
    bytes.extend_from_slice(&head);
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
    // Where each block says where its huge shapes are: at its end.
    let mut places = Vec::new();
    if !entries.is_empty() {
        let mut end = 0;
        let mut one = |len: usize, rs: &[usize]| {
            end += len;
            let list = places_of(rs);
            if !list.is_empty() {
                places.push((end - places_len(list.len()), list));
            }
        };
        pieces.iter().zip(&piece_bytes).for_each(|(p, b)| one(b.len(), p));
        for i in 1..7 {
            if block_recs[i].is_empty() {
                one(sizes[i], &parts[i]);
            } else {
                block_recs[i].iter().zip(&blocks[i]).for_each(|(rs, b)| one(b.0, rs));
            }
        }
    }
    // Its metadata (#1171): a block for each of its pack's, in the pack's order (meta.rs).
    let (meta, meta_counts) = match (crate::edits::edits(), meta_from) {
        (Some(e), Some(from)) => {
            let key = |&i: &usize| (records[i].t, records[i].id as u64);
            let mut units: Vec<Vec<(u8, u64)>> = pieces.iter().map(|p| p.iter().map(key).collect()).collect();
            for i in 1..7 {
                if !block_recs[i].is_empty() {
                    units.extend(block_recs[i].iter().map(|b| b.iter().map(key).collect()));
                } else if sizes[i] > 0 {
                    units.push(parts[i].iter().map(key).collect());
                }
            }
            crate::meta::tile(&e, &units, from)
        }
        _ => (Vec::new(), Default::default()),
    };
    let ids_of = |t: u8| records.iter().zip(themes.iter().zip(&block_of)).filter(|(r, _)| r.t == t).map(|(r, (&th, &b))| (r.id, th, b)).collect();
    Converted { bytes, head: head.len(), chunks: sizes, pieces: piece_bytes.iter().map(|p| p.len()).collect(), piece_boxes, piece_areas, blocks, big: at, bounds: Vec::new(), bounds_len: 0, rels: ids_of(2), wants: crate::members::wants(&records), ids: [ids_of(0), ids_of(1)], kind_weights, key_counts, bigs: entries, places, head_pre, outlines, meta, meta_counts }
}

/// js_json, of a list.
pub fn js_json_list(out: &mut String, a: &[Value]) {
    out.push('[');
    for (i, x) in a.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        js_json(out, x);
    }
    out.push(']');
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
        Value::Array(a) => js_json_list(out, a),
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

/// A sidecar tile's bytes to start it early: planet-20261225b's two pauses were for tiles of 123
/// and 150 MB; a sample's biggest ordinary one is 17.
const HEAVY: u64 = 48 << 20;
/// How many tiles early: some 30 s of the planet's.
const AHEAD: usize = 2000;
/// The tiles in the order they're started: their own, but a heavy one AHEAD tiles sooner.
/// (So whichever is to be written next is started before any that must wait for it.)
fn start_order(bytes: &[u64]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..bytes.len()).collect();
    order.sort_by_key(|&k| if bytes[k] >= HEAVY { (k.saturating_sub(AHEAD), 0) } else { (k, 1) });
    order
}

pub fn run(src: &str, out: &str) {
    let mut index: Value = serde_json::from_str(&std::fs::read_to_string(format!("{src}/index.json")).unwrap()).unwrap();
    let ext = index.get("tileExt").and_then(|e| e.as_str()).unwrap_or("json.zst").to_string();
    let root = std::env::var("ROOT").map(std::path::PathBuf::from).unwrap_or_else(|_| crate::keys::checkout());
    let keys = Some(query_keys(&root));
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
    // (SIMPLIFY_ONLY=1: simplified.bin alone, then stop: to time and check it by itself.)
    if std::env::var("SIMPLIFY_ONLY").is_ok_and(|v| v == "1") {
        return;
    }
    let ends = waterway_ends(src, &ext, &tips, index["source"]["guid"].as_str().unwrap_or(""));
    // (Each address's town and region, @town and @region: the towns first, of the sidecar's
    // place nodes and admin boundaries. ADDRESS_TOWNS=0: none.)
    let towns = (std::env::var("ADDRESS_TOWNS").as_deref() != Ok("0")).then(|| {
        let t = std::time::Instant::now();
        let a = crate::names::AddressTowns::of_sidecar(src, &ext, &tips);
        // (The boundaries no town's, gigabytes: not kept by the threads that read them.)
        crate::give_back();
        println!("address towns: {} towns in {:.1} s", a.len(), t.elapsed().as_secs_f64());
        a
    });
    let towns = towns.as_ref();
    let mut parts: Vec<(String, usize)> = vec![("tiles.0.pack".into(), 0)];
    let mut fh = std::io::BufWriter::new(std::fs::File::create(format!("{out}/tiles.0.pack")).unwrap());
    let (mut offset, mut heads, mut big_bytes) = (0usize, 0usize, 0usize);
    let mut per_theme = [0usize; 7];
    let mut kind_weights_all: KindWeights = [[0; crate::kinds::COPY_KEYS.len() + 1]; 7];
    let mut key_counts_all: FxHashMap<String, [u64; 2]> = FxHashMap::default();
    // (Its admin boundaries' shapes, BOUNDARIES (#646), for names: so it needn't read the
    // whole sidecar for them. Beside the packs too.)
    let bounds_path = std::env::var("BOUNDARIES").ok().filter(|p| !p.is_empty());
    // (Each tile's boundaries, as converted: to a scratch file beside BOUNDARIES, not held,
    // ~6 GB on the planet; where each is in it, by its place in the sidecar's index.)
    let mut bounds_tmp = bounds_path.as_ref().map(|p| {
        let path = format!("{p}.part");
        (std::io::BufWriter::new(std::fs::File::create(&path).unwrap()), path, 0u64)
    });
    let mut bounds_at: Vec<(u64, u64, u64)> = vec![(0, 0, 0); if bounds_path.is_some() { tips.len() } else { 0 }];
    // (Progress, every 50 tiles written, as the build's: of the sidecar's bytes, and the time.)
    let started = std::time::Instant::now();
    let src_bytes: Vec<u64> = index["tiles"].as_array().unwrap().iter().map(|t| t["bytes"].as_u64().unwrap_or(0)).collect();
    let src_total = src_bytes.iter().sum::<u64>().max(1);
    let mut src_done = 0u64;
    // (Each tile's code, for relations.bin: relindex.rs.)
    let codes: Vec<u64> = index["tiles"].as_array().unwrap().iter().map(tile_code).collect();
    let mut rels: Vec<(i64, u64, u32)> = Vec::new();
    // (And the relations that relations have as members.)
    let mut rel_wants: Vec<crate::members::Of> = Vec::new();
    // (Every node's and way's, #798: spilled by id beside the packs, relindex.rs.)
    let mut spills = [crate::relindex::Spill::new(&format!("{out}/nodes.tmp"), crate::relindex::NODE_BITS), crate::relindex::Spill::new(&format!("{out}/ways.tmp"), crate::relindex::WAY_BITS)];
    // (Each tile's box, for its blocks': BLOCK, bytes a block (#724), 16 kB: a small box reads
    // about 40% less on Waterloo, for a build 8% bigger; 0, none.)
    let tile_boxes: Vec<[f64; 4]> = index["tiles"].as_array().unwrap().iter().map(|t| std::array::from_fn(|i| t["bbox"][i].as_f64().unwrap())).collect();
    let block = env_or("BLOCK", 16384.0) as usize;
    // (With EDITS, each record's last edit and version, in blocks parallel to the pack's
    // (meta.rs, #1171): to the second for edits within meta::RECENT of the GOB's timestamp.)
    let meta_from = crate::meta::from_index(&index);
    let meta_part = env_or("META_PART", 128e6) as usize;
    let mut meta_out = meta_from.map(|_| (vec![("meta.0.bin".to_string(), 0usize)], std::io::BufWriter::new(std::fs::File::create(format!("{out}/meta.0.bin")).unwrap()), 0usize));
    let mut meta_all = crate::meta::Counts::default();
    // (Each tile's metadata's bytes, in the tiles' order: meta.tiles.bin, not the tile's own
    // fields, which tiles.bin keeps only those it knows.)
    let mut meta_lens: Vec<usize> = Vec::new();
    let (mut meta_bytes, meta_started) = (0usize, std::time::Instant::now());
    let tiles = index["tiles"].as_array_mut().unwrap();
    // Tiles converted by `jobs` threads, each taking the next as soon as it's free,
    // and written in the index's order. (In batches, each waited for its biggest tile:
    // a fifth of the planet's CPU idle.) At most `window` tiles ahead of the one
    // written next are converted, so those waiting their turn stay few.
    // (But a tile of HEAVY bytes or more well before its turn: a low-zoom tile's thousands of huge
    // shapes, central Europe's 20 s of work, had every other thread waiting for it, #1249.)
    let window = jobs * 16;
    let order = start_order(&src_bytes);
    // (KINDS_TOO=1: the by-kind copy's records filed as each tile is read, for `kinds` after, so it
    // needn't read the sidecar again. By what the sidecar says it'll choose: kinds checks.)
    let counted = Counted::read(src);
    let early = counted.as_ref().filter(|_| std::env::var("KINDS_TOO").is_ok_and(|v| v == "1")).map(|c| crate::kinds::Early::new(out, c, &tips));
    let drop_tiles = drop_tiles();
    if drop_tiles {
        assert!(early.is_some(), "DROP_TILES needs KINDS_TOO=1, and a sidecar that says what the by-kind copy holds: kinds would want the tiles");
        std::fs::write(format!("{src}/{DROPPED}"), "").unwrap();
    }
    let mut shared: Shared = FxHashMap::default();
    let mut outlines = OutlinesFile::new(out);
    let next = AtomicUsize::new(0);
    let written = (Mutex::new(0usize), Condvar::new());
    let (tx, rx) = std::sync::mpsc::channel::<(usize, Converted)>();
    std::thread::scope(|scope| {
        for me in 0..jobs {
            let (tx, next, written, tips, ext, keys, want_bounds, tile_boxes, order, src_bytes, ends, count) = (tx.clone(), &next, &written, &tips, &ext, &keys, bounds_path.is_some(), &tile_boxes, &order, &src_bytes, &ends, counted.is_none());
            let mut filing = early.as_ref().map(|e| e.filing(me));
            scope.spawn(move || loop {
                let Some(&k) = order.get(next.fetch_add(1, Ordering::Relaxed)) else {
                    filing.take().into_iter().for_each(|f| f.done());
                    break;
                };
                let window = if src_bytes[k] >= HEAVY { window + AHEAD } else { window };
                {
                    let mut w = written.0.lock().unwrap();
                    while k >= *w + window {
                        w = written.1.wait(w).unwrap();
                    }
                }
                let mut recs = tile_records(src, ext, &tips[k]);
                if drop_tiles {
                    std::fs::remove_file(format!("{src}/tiles/{}.{ext}", tips[k])).unwrap();
                }
                if let Some(t) = towns {
                    address_towns(t, &mut recs);
                }
                let b = if want_bounds { crate::names::boundaries_bin(&recs) } else { Vec::new() };
                if let Some(f) = filing.as_mut() {
                    f.tile(k, &mut recs);
                }
                let mut c = convert(recs, keys.as_ref(), tile_boxes[k], block, meta_from, ends, count);
                c.bounds_len = b.len() as u64;
                c.bounds = if drop_tiles { zstd::bulk::compress(&b, 1).unwrap() } else { b };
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
                outlines.tile(&c, (offset + c.head) as u64);
                if let Some((w, _, at)) = bounds_tmp.as_mut() {
                    w.write_all(&c.bounds).unwrap();
                    bounds_at[was[k]] = (*at, c.bounds.len() as u64, c.bounds_len);
                    *at += c.bounds.len() as u64;
                }
                rels.extend(c.rels.iter().map(|&(id, theme, block)| (id, codes[k] * 8 + theme as u64, block)));
                for (sp, ids) in spills.iter_mut().zip(&c.ids) {
                    sp.tile(codes[k], ids);
                }
                for some in c.wants.chunk_by(|a, b| a.0 == b.0) {
                    match some[0].0 {
                        2 => rel_wants.extend(some.iter().map(|w| (w.1, w.2, w.3))),
                        t => spills[t as usize].wants(some),
                    }
                }
                let t: &mut Map<String, Value> = tiles[k].as_object_mut().unwrap();
                if let Some((files, w, at)) = meta_out.as_mut() {
                    // (In files of META_PART bytes or so, each starting at a tile: not the pack's
                    // parts, which a later step makes again.)
                    if *at > 0 && *at + c.meta.len() > meta_part {
                        w.flush().unwrap();
                        let name = format!("meta.{}.bin", files.len());
                        *w = std::io::BufWriter::new(std::fs::File::create(format!("{out}/{name}")).unwrap());
                        files.push((name, k));
                        *at = 0;
                    }
                    w.write_all(&c.meta).unwrap();
                    meta_lens.push(c.meta.len());
                    *at += c.meta.len();
                    meta_bytes += c.meta.len();
                    let m = c.meta_counts;
                    (meta_all.records, meta_all.known, meta_all.exact) = (meta_all.records + m.records, meta_all.known + m.known, meta_all.exact + m.exact);
                }
                t.insert("offset".into(), offset.into());
                t.insert("head".into(), c.head.into());
                // (None since #983: the field stays, for the tools that skip them.)
                t.insert("wayNames".into(), 0.into());
                t.insert("chunks".into(), c.chunks.iter().map(|&n| Value::from(n)).collect());
                if !c.pieces.is_empty() {
                    t.insert("pieces".into(), c.pieces.iter().map(|&n| Value::from(n)).collect());
                    t.insert("pieceBoxes".into(), c.piece_boxes.iter().map(|b| serde_json::json!(b)).collect());
                    t.insert("pieceAreas".into(), c.piece_areas.iter().map(|&a| Value::from(a)).collect());
                }
                if c.blocks.iter().any(|b| !b.is_empty()) {
                    t.insert("blocks".into(), c.blocks.iter().enumerate().map(|(i, b)| Value::Array(b.iter().map(|(n, q, p)| if i == ROUTES { serde_json::json!([n, q[0], q[1], q[2], q[3], p[0], p[1], p[2], p[3]]) } else { serde_json::json!([n, q[0], q[1], q[2], q[3]]) }).collect())).collect());
                }
                t.insert("big".into(), c.big.into());
                t.insert("bytes".into(), c.bytes.len().into());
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
    let meta_files = meta_out.take().map(|(files, mut w, _)| {
        w.flush().unwrap();
        files
    });
    if meta_files.is_some() {
        println!(
            "meta: {} records, {} known ({:.2}%), {} to the second; {:.2} MB ({:.2} bytes a record); the tiles made and written in {:.1} s",
            meta_all.records, meta_all.known, 100.0 * meta_all.known as f64 / meta_all.records.max(1) as f64, meta_all.exact, meta_bytes as f64 / 1e6, meta_bytes as f64 / meta_all.records.max(1) as f64, meta_started.elapsed().as_secs_f64()
        );
    }
    // (The steps after the tiles, timed: #461's "towards the end".)
    let mut t_end = std::time::Instant::now();
    let mut lap = |what: &str| {
        println!("{what}: {:.1} s", t_end.elapsed().as_secs_f64());
        t_end = std::time::Instant::now();
    };
    lap("tiles written");
    crate::shared::let_go();
    if drop_tiles {
        crate::shared::drop_simplified(src);
    }
    let outlines = outlines.finish(&parts, part_max);
    lap("outlines written");
    if let Some(p) = &bounds_path {
        // (In the sidecar index's order, each tile's bbox, length and boundaries.)
        let mut order: Vec<usize> = (0..tips.len()).collect();
        order.sort_by_key(|&k| was[k]);
        let (w, tmp, _) = bounds_tmp.take().unwrap();
        drop(w.into_inner().unwrap());
        let src = std::fs::OpenOptions::new().read(true).write(true).open(&tmp).unwrap();
        // In groups of ~16 MB, each its own zstd frame, compressed on every core (names'
        // zstd::decode_all reads the frames one after another, as one stream). The groups
        // are by bytes alone, so the file is the same on any number of cores.
        let mut groups: Vec<Vec<usize>> = vec![Vec::new()];
        let mut in_group = 0u64;
        for k in order {
            in_group += 40 + bounds_at[was[k]].2;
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
                let (at, stored, len) = bounds_at[was[k]];
                raw.extend_from_slice(&len.to_le_bytes());
                let mut b = vec![0; stored as usize];
                std::os::unix::fs::FileExt::read_exact_at(&src, &mut b, at).unwrap();
                if drop_tiles {
                    crate::kinds::punch(&src, at, stored); // (Each read once: 4 GB on the planet, else there twice.)
                }
                raw.extend(if drop_tiles { zstd::bulk::decompress(&b, len as usize).unwrap() } else { b });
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
    // (In parts, #743's as tags.bin's: of at most part_max, PART_MAX.)
    crate::relindex::once(&mut rels);
    let places = crate::members::Places::new(&format!("{out}/members.tmp"));
    places.find(rel_wants, &rels);
    let (rel_index, rel_size) = crate::relindex::write(rels, crate::relindex::BLOCK, out, part_max);
    println!("relations: {} ({} in tiles), {:.2} MB in {} blocks, {} parts", rel_index["count"], in_tiles, rel_size as f64 / 1e6, rel_index["blocks"], rel_index["parts"].as_array().unwrap().len());
    lap("relations written");
    let mut by_id: Vec<(&str, Map<String, Value>)> = Vec::new();
    for (sp, name) in spills.into_iter().zip(["nodes", "ways"]) {
        let spilled = sp.bytes;
        // (IDS_BLOCK and IDS_PAGE: ids a block and blocks a page, for a test's many pages.)
        let (ix, size) = sp.encode(env_or("IDS_BLOCK", crate::relindex::IDS_BLOCK as f64) as usize, env_or("IDS_PAGE", crate::relindex::PAGE_BLOCKS as f64) as usize, out, name, part_max, Some(&places));
        println!("{name}: {}, {:.2} MB in {} blocks, {} pages, {} parts; {:.2} MB spilled", ix["count"], size as f64 / 1e6, ix["blocks"], ix["pages"], ix["parts"].as_array().unwrap().len(), spilled as f64 / 1e6);
        by_id.push((name, ix));
    }
    lap("nodes and ways written");
    let (member_index, size) = places.write(env_or("MEMBERS_BLOCK", crate::members::BLOCK as f64) as usize, out, part_max);
    println!("members: where {} relations' are, {:.2} MB in {} blocks, {} parts", member_index["count"], size as f64 / 1e6, member_index["blocks"], member_index["parts"].as_array().unwrap().len());
    lap("members written");
    let o = index.as_object_mut().unwrap();
    for (name, ix) in by_id {
        o.insert(name.into(), Value::Object(ix));
    }
    o.insert("format".into(), "goblin-17".into());
    o.insert("license".into(), crate::licence::said());
    o.insert("relations".into(), Value::Object(rel_index));
    o.insert("members".into(), Value::Object(member_index));
    if let (Some(files), Some(from)) = (meta_files, meta_from) {
        // (One part: meta.bin, as tiles.pack.)
        let mut files = files;
        if files.len() == 1 {
            std::fs::rename(format!("{out}/meta.0.bin"), format!("{out}/meta.bin")).unwrap();
            files[0].0 = "meta.bin".into();
        }
        let files: Vec<Value> = files.into_iter().map(|(file, first)| serde_json::json!({ "file": file, "tile": first })).collect();
        let src = crate::edits::edits().unwrap();
        let mut lens = Vec::new();
        for &n in &meta_lens {
            crate::meta::put(&mut lens, n as u64);
        }
        std::fs::write(format!("{out}/meta.tiles.bin"), zstd::bulk::compress(&lens, 19).unwrap()).unwrap();
        o.insert("meta".into(), serde_json::json!({ "format": "meta-1", "from": crate::edits::format_time(from), "files": files, "tiles": "meta.tiles.bin", "edits": src.base.path.rsplit('/').nth(1).unwrap_or(""), "overlay": src.overlay.is_some() }));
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
    // (Its huge shapes' coarse outlines, "c": within this many metres of the shape, #905. A
    // degree of latitude's, and the outline's ~10 m grid, lossy.rs coarse.)
    o.insert("coarse".into(), serde_json::json!({ "kind": "c", "metres": (coarse_tol() * 111195.0 + 10.0).round() }));
    if !outlines.is_empty() {
        o.insert("outlines".into(), outlines.into_iter().map(Value::from).collect());
    }
    // (Its lines simplified, by up to this many metres: shared.rs, #933.)
    if let Some(m) = crate::shared::metres() {
        o.insert("simplified".into(), m.into());
    }
    crate::shared::report();
    // (Its pieces' dictionaries' ids, by what they're for: dicts.rs, #931.)
    if let Some(d) = crate::dicts::save(out) {
        o.insert("dictionaries".into(), d);
    }
    // (Its lines' points, in its blocks' points' boxes: halfway along them, #933, not their
    // middle points, as before.)
    o.insert("midway".into(), true.into());
    // (Its records' popularity is theirs, "@pop" (#869): the reader looks up none by area.)
    if crate::qrank::given() {
        o.insert("popularity".into(), "@pop".into());
    }
    std::fs::write(format!("{out}/keycounts.json.zst"), key_counts_json(&counted.map_or_else(|| key_counts_value(&key_counts_all), |mut c| c["keys"].take()))).unwrap();
    // (Last: with it, the copy's records are all there.)
    early.into_iter().for_each(|e| e.finish());
    let mut s = String::new();
    js_json(&mut s, &index);
    std::fs::write(format!("{out}/index.json"), s).unwrap();
    lap("index.json written");
    let mb = |n: usize| format!("{:.2} MB", n as f64 / 1e6);
    let themes: Vec<String> = THEMES.iter().zip(per_theme).map(|(n, b)| format!("{n} {}", mb(b))).collect();
    println!("{} tiles, {}: heads {}, huge shapes {}; {}", tips.len(), mb(offset), mb(heads), mb(big_bytes), themes.join(", "));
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
        let with = convert(vec![route(Some(line())), rec(1, 10, &[], Some(line()))], None, [0.0, 0.0, 1.0, 1.0], 0, None, &Default::default(), true);
        let without = convert(vec![route(None)], None, [0.0, 0.0, 1.0, 1.0], 0, None, &Default::default(), true);
        assert!(with.chunks[6] > without.chunks[6], "the route keeps its shape: {} vs {}", with.chunks[6], without.chunks[6]);
        // (An untagged way's theme would be addresses', none of which are here.)
        assert_eq!(with.chunks.iter().enumerate().filter(|&(t, &n)| t != 6 && n > 0).count(), 0, "nothing but the route: {:?}", with.chunks);
    }
}

#[cfg(test)]
mod order_tests {
    use super::*;
    #[test]
    fn heavy_tiles_start_early_and_none_waits_for_ever() {
        let mut bytes = vec![1u64; 3 * AHEAD];
        for k in [5, AHEAD + 7, AHEAD + 8, 2 * AHEAD, 3 * AHEAD - 1] {
            bytes[k] = HEAVY;
        }
        let order = start_order(&bytes);
        let at = |k: usize| order.iter().position(|&x| x == k).unwrap();
        assert_eq!(order[..2], [5, 0]);
        assert!(at(AHEAD + 7) < at(7) && at(AHEAD + 7) > at(6));
        let mut all = order.clone();
        all.sort_unstable();
        assert!(all.into_iter().eq(0..bytes.len()));
        // (One started before tile k is within its window of k: it never waits for k.)
        for (p, &k) in order.iter().enumerate() {
            for &early in &order[..p] {
                assert!(early < k || (bytes[early] >= HEAVY && early <= k + AHEAD), "{early} {k}");
            }
        }
    }
}
