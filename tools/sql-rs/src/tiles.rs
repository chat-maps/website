// SPDX-License-Identifier: AGPL-3.0-only
//! The map's data (js/goblin/index.js): the tiles in a box, what each one's head says may have
//! the tags asked for, and those records, decoded.
use crate::lastedit;
use crate::geometry::{self, Pt};
use crate::host::{Host, Once, Want as Read};
use crate::tiledec::{self, Geom, Rec, Tile, Val};
use crate::unpack::{unpack, Dicts};
use crate::outline::Square;
use crate::shapes::Place;
use crate::{columns, ids::{self, Ids}, jsmath, kinds, memberat::Members, mercator, meta, reach, tagindex, tagix, Res};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::{value::RawValue, Value};
use std::borrow::Cow;
pub use crate::few::By;
use crate::few::Left;
use crate::latest::Hide;
use crate::runs::{Of, Runs};
use crate::inhand::{Block, Huge, InHand};
use crate::lastedit::Dates;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

/// The data's format this reads.
/// The formats read (15: every part of a tile has a box, #1364).
/// (goblin-16: its tiles as 15's; its by-kind copy's tag index's values folded, and the complete
/// tag index, #877.)
pub const FORMATS: [&str; 4] = ["goblin-14", "goblin-15", "goblin-16", "goblin-17"];
const THEMES: usize = 7;
const ROUTES: usize = 6;

/// A tag asked for: a key, and any value, one, or a part of a ;-list (has_tag's *, value, ~part).
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub struct Tag {
    pub key: String,
    pub want: Want,
}
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub enum Want {
    Any,
    Is(String),
    Part(String),
    /// A value folded (tagix.rs fold: its case, and its runs of spaces, not counted), as
    /// lower(), upper() or a like without wildcards may have it: 'key^=value'. (Folded already.)
    Folded(String),
}
impl Tag {
    /// 'key=value', 'key~part', 'key=*', 'key^=value' (folded) or 'key'.
    pub fn parse(s: &str) -> Tag {
        if let Some((k, v)) = s.split_once("^=").filter(|(k, _)| !k.is_empty() && !k.contains(['=', '~'])) {
            return Tag { key: k.into(), want: Want::Folded(tagix::fold(v)) };
        }
        let (key, want) = match s.find(['=', '~']) {
            None => (s, Want::Any),
            Some(at) if s[at..].starts_with('~') => (&s[..at], Want::Part(s[at + 1..].into())),
            Some(at) => (&s[..at], match &s[at + 1..] {
                "*" => Want::Any,
                v => v.strip_prefix('~').map_or_else(|| Want::Is(v.into()), |p| Want::Part(p.into())),
            }),
        };
        Tag { key: key.into(), want }
    }
    pub fn fits(&self, v: &str) -> bool {
        match &self.want {
            Want::Any => true,
            Want::Is(w) => w == v,
            Want::Part(w) => v.split(';').any(|p| p.trim() == w),
            Want::Folded(w) => tagix::fold(v) == *w,
        }
    }
}

#[derive(Deserialize)]
struct Index {
    format: String,
    themes: Vec<String>,
    /// Its packs' dictionaries, by what they're of: each theme's, "heads", "kinds" (goblin-rs dicts.rs).
    #[serde(default)]
    dictionaries: HashMap<String, u32>,
    #[serde(default, rename = "kindKeys")]
    kind_keys: HashMap<String, kinds::Keys>,
    #[serde(default)]
    kinds: Option<Kinds>,
    #[serde(default)]
    columns: Option<columns::Said>,
    tiles: Tiles,
    parts: Parts,
    #[serde(default)]
    region: Option<Region>,
    /// Where the files of huge shapes' coarse outlines start (none: with the tiles), and how far
    /// an outline may be from its shape.
    #[serde(default)]
    outlines: Vec<u64>,
    #[serde(default)]
    coarse: Option<Coarse>,
    #[serde(default)]
    nodes: Option<Ids>,
    #[serde(default)]
    ways: Option<Ids>,
    #[serde(default)]
    relations: Option<Ids>,
    /// Where relations' members are (#1316, memberat.rs).
    #[serde(default)]
    members: Option<Members>,
    #[serde(default)]
    source: meta::Source,
    #[serde(default)]
    built: Option<meta::Built>,
    /// Each record's last edit and version, of the tile pack's (lastedit.rs).
    #[serde(default)]
    meta: Option<lastedit::TileIx>,
    /// The complete tag index (#877, goblin-rs tagix.rs).
    #[serde(default)]
    tagix: Option<TagParts>,
    /// What reaches each smallest square (reach.rs).
    #[serde(default)]
    reach: Option<reach::Said>,
}
#[derive(Deserialize)]
struct Coarse {
    metres: f64,
}
#[derive(Deserialize)]
struct Tiles {
    pieces: Pieces,
    #[serde(default)]
    count: Option<u64>,
}
#[derive(Deserialize)]
struct Pieces {
    file: String,
    zoom: u32,
    list: Vec<Vec<u64>>,
    #[serde(default)]
    bytes: Option<u64>,
}
#[derive(Deserialize)]
struct Kinds {
    #[serde(default)]
    root: Option<String>,
    #[serde(default)]
    tags: Option<TagParts>,
    #[serde(default)]
    meta: Option<lastedit::KindsIx>,
}
/// The tag index: where its files start, and its root's length.
#[derive(Deserialize)]
struct TagParts {
    parts: Vec<u64>,
    root: u64,
    /// (The complete index's: a region's cut's own, of its blocks, furfle cut's.)
    #[serde(default)]
    region: bool,
    /// (The complete index's: how many features there are, if its counts are of features, each
    /// once, #1477. Before, one in two tiles was counted twice.)
    features: Option<u64>,
}
#[derive(Deserialize)]
struct Parts {
    file: String,
}
#[derive(Deserialize)]
struct Region {
    bbox: [f64; 4],
    #[serde(default)]
    tiles: Option<HashSet<u64>>,
    #[serde(default)]
    left: HashSet<String>,
    /// Whether it has its own metadata (#1263).
    #[serde(default)]
    edits: bool,
    /// Whether it has its own lists of what reaches each square (#1391).
    #[serde(default)]
    reach: bool,
    #[serde(flatten)]
    cut: meta::Cut,
}

// (A string of a head's JSON, borrowed where it has no escapes.)
#[derive(Deserialize, PartialEq, Eq, Hash)]
struct S<'a>(#[serde(borrow)] Cow<'a, str>);
#[derive(Deserialize)]
struct Head<'a> {
    #[serde(borrow)]
    probes: Vec<Probe<'a>>,
    #[serde(borrow, default)]
    big: Option<&'a RawValue>,
}
/// Tags kept, keys whose values it left out, its records' types, their themes, how many.
#[derive(Deserialize)]
struct Probe<'a>(#[serde(borrow)] HashMap<S<'a>, S<'a>>, #[serde(borrow)] Vec<S<'a>>, u32, u64, u64);

pub type Bigs = HashMap<(u8, i64), Arc<Vec<Big>>>;
/// A huge shape, kept apart from its tile's records: 'g' its shape, 'o' its outline, 'c' its
/// coarse one (in the outlines' files, if the build has them).
pub struct Big {
    pub kind: u8,
    at: u64,
    len: usize,
    /// Its list's end, if it's in runs (runs.rs); 0: it isn't.
    list: usize,
}

/// A part of a tile: its size, the box of a block's records, and that of a routes block's points.
#[derive(Clone, Copy, Default)]
pub struct Part {
    pub n: u64,
    records: Option<[f64; 4]>,
    points: Option<[f64; 4]>,
    /// The area of its tile a poi piece is of (goblin-17, #1390), as a head's bits have it: its
    /// own place, before.
    area: usize,
}

#[derive(Clone)]
pub struct TileAt {
    /// Its place among the pack's tiles.
    pub i: u64,
    pub offset: u64,
    pub head: u64,
    pub way_names: u64,
    /// Each theme's parts read apart (poi's pieces, another's blocks).
    pub parts: Vec<Vec<Part>>,
    pub pieces: bool,
    pub big: u64,
    pub bbox: [f64; 4],
    /// Its zoom, column and row.
    pub cell: [i64; 3],
}
impl TileAt {
    /// Its part's at `at`, for its records' metadata: its block's place among the tile's (meta.rs:
    /// poi's pieces, then each theme's blocks, or it whole if it has any). 0: none.
    pub fn src_of(&self, at: u64) -> u64 {
        let (mut pos, mut k) = (self.offset + self.head + self.way_names, 0);
        for (th, parts) in self.parts.iter().enumerate() {
            for p in parts {
                let counted = if th == 0 { self.pieces } else { p.n > 0 };
                // (Not one of no bytes, which starts where the next does.)
                if pos == at && p.n > 0 {
                    return if counted { lastedit::of_tile(self.i, k) } else { 0 };
                }
                k += counted as u32;
                pos += p.n;
            }
        }
        0
    }
    pub fn end(&self) -> u64 {
        self.offset + self.head + self.way_names + self.parts.iter().flatten().map(|p| p.n).sum::<u64>()
    }
}

impl TileAt {
    /// Where the parts in `need` are, of those that may have something in the box, with its point in `points`.
    fn wanted(&self, need: u64, area: &Area, points: &[f64; 4]) -> Vec<(u64, u64)> {
        self.wanted_of(need, area, points).0
    }
    /// And the themes they're of, as bits (a piece's, poi's).
    fn wanted_of(&self, need: u64, area: &Area, points: &[f64; 4]) -> (Vec<(u64, u64)>, u64) {
        let (mut at, mut out, mut themes) = (self.offset + self.head + self.way_names, Vec::new(), 0);
        for (th, parts) in self.parts.iter().enumerate() {
            for p in parts {
                let bit = if th == 0 && self.pieces { THEMES + p.area } else { th };
                if p.n > 0 && need >> bit & 1 != 0 && p.records.is_none_or(|b| area.meets(&b)) && (area.ring || p.points.is_none_or(|b| area.meets_in(points, &b))) {
                    out.push((at, p.n));
                    themes |= 1 << th;
                }
                at += p.n;
            }
        }
        (out, themes)
    }
}

/// The dictionaries a read of a pack's pieces needs, by its stem: the by-kind copy's (the tiles'
/// are said as they're read, Data::dicts_next).
fn stem_dicts(stem: &str) -> &'static [&'static str] {
    match stem {
        "kinds" => &["kinds"],
        _ => &[],
    }
}
/// A tile's part, read: which tile's, its huge shapes, its bytes, its metadata's block, where it starts.
type PartRead = (usize, Arc<Bigs>, Vec<u8>, u64, u64);
/// One still packed: which tile's, its metadata's block, where it starts, and its bytes.
pub struct Packed {
    pub tile: usize,
    pub src: u64,
    at: u64,
    bytes: Vec<u8>,
}
/// These in turn, as many together as take TOGETHER at most (or one that's more by itself).
fn together<T>(each: Vec<T>, bytes: impl Fn(&T) -> u64) -> Vec<Vec<T>> {
    let (mut out, mut n): (Vec<Vec<T>>, u64) = (Vec::new(), 0);
    for x in each {
        let more = bytes(&x);
        match out.last_mut() {
            Some(some) if n + more <= TOGETHER => { some.push(x); n += more }
            _ => { out.push(vec![x]); n = more }
        }
    }
    out
}
/// Each feature once.
/// Whether a block number is in these ranges (from, to before; in order).
fn in_ranges(r: &[(u32, u32)], b: u32) -> bool {
    let i = r.partition_point(|x| x.1 <= b);
    r.get(i).is_some_and(|x| x.0 <= b)
}
/// Whether any of these ranges meets [from, to).
fn meets_any(r: &[(u32, u32)], from: u32, to: u32) -> bool {
    let i = r.partition_point(|x| x.1 <= from);
    r.get(i).is_some_and(|x| x.0 < to)
}
fn once(rows: impl Iterator<Item = Row>) -> Vec<Row> {
    let mut seen = HashSet::new();
    rows.filter(|r| { let r = r.rec(); seen.insert((r.t, r.id)) }).collect()
}
/// The same, of blocks' rows: of many, sorted first to see if any is there twice. (Few reads have
/// one, and a set of a million takes longer than the rest of it.)
fn once_of(blocks: Vec<Vec<Row>>) -> Vec<Row> {
    let n = blocks.iter().map(Vec::len).sum();
    if n < 10_000 {
        return once(blocks.into_iter().flatten());
    }
    let mut ids: Vec<(i64, u8)> = Vec::with_capacity(n);
    blocks.iter().flatten().for_each(|r| { let r = r.rec(); ids.push((r.id, r.t)) });
    ids.par_sort_unstable();
    if ids.windows(2).any(|w| w[0] == w[1]) {
        return once(blocks.into_iter().flatten());
    }
    let mut out = Vec::with_capacity(n);
    blocks.into_iter().for_each(|mut b| out.append(&mut b));
    out
}
/// A by-kind block's huge shapes: [[type, id, kind, where in the tiles' pack, bytes, …], …].
/// (And of a "g", its coarse outline's: bytes, and from the end of the one before's; or, with
/// no such step, right after it.)
fn bigs_of(list: &Value, left: impl Fn(u8, i64) -> bool) -> Bigs {
    let mut out: HashMap<(u8, i64), Vec<Big>> = HashMap::new();
    let mut next = 0u64;
    for b in list.as_array().into_iter().flatten() {
        let (Some(t), Some(id), Some(kind), Some(at), Some(len)) = (b[0].as_str().and_then(type_of), b[1].as_i64(), b[2].as_str(), b[3].as_u64(), b[4].as_u64()) else { continue };
        let to = out.entry((t, id)).or_default();
        let coarse = b[6].as_u64().map(|n| {
            let from = b[7].as_i64().map_or(at + len, |step| next.wrapping_add_signed(step));
            next = from + n;
            Big { kind: b'c', at: from, len: n as usize, list: 0 }
        });
        if !left(t, id) {
            to.push(Big { kind: kind.as_bytes()[0], at, len: len as usize, list: b[5].as_u64().unwrap_or(0) as usize });
            to.extend(coarse);
        }
    }
    out.into_iter().map(|(k, v)| (k, Arc::new(v))).collect()
}
fn type_of(t: &str) -> Option<u8> {
    ["n", "w", "r"].iter().position(|x| *x == t).map(|t| t as u8)
}

/// Whether a record has the tags, by a tile's strings and its own.
pub fn has(tags: &[Tag]) -> impl Fn(&tiledec::Strings, &[(u32, Val)]) -> bool + '_ {
    |s, had| tags.iter().all(|t| had.iter().any(|(k, v)| s[*k as usize] == *t.key && match v {
        Val::S(i) => t.fits(&s[*i as usize]),
        Val::N(n) => t.fits(&n.to_string()),
    }))
}
/// The records of a tile's part with the tags, whose own box meets `bbox` and point is in `points`.
/// `src`: its block's, for its records' metadata (lastedit.rs); `at`, where it starts (Tile's).
pub fn rows_of(raw: &[u8], (src, at): (u64, u64), tags: &[Tag], bigs: &Bigs, bbox: &[f64; 4], points: &[f64; 4], bare: bool, hide: &Hide) -> Vec<Row> {
    let mut tile = tiledec::decode_as(raw, &has(tags), !bare);
    (tile.src, tile.at) = (src, at);
    let tile = Arc::new(tile);
    if bare {
        return (0..tile.recs.len()).filter(|&at| !tiledec::is_empty(&tile.recs[at]) && !hide.has(tile.recs[at].t, tile.recs[at].id)).map(|at| Row::bare(&tile, at)).collect();
    }
    // (A box none: an empty shape.)
    (0..tile.recs.len()).filter(|&at| !hide.has(tile.recs[at].t, tile.recs[at].id)).filter_map(|at| Row::of(&tile, at, bigs).filter(|r| r.fits(bbox, points))).collect()
}

/// A row of pois: a record, and where it's shown.
#[derive(Clone)]
pub struct Row {
    pub tile: Arc<Tile>,
    pub at: usize,
    /// 1e-7 degrees.
    pub x: i32,
    pub y: i32,
    /// Its huge shapes, if any: read apart. (None left in a region's cut that hasn't them.)
    pub huge: Option<Arc<Vec<Big>>>,
    /// What the squares it's asked for in say of where it is (reach.rs).
    pub parts: Option<Arc<Vec<reach::Part>>>,
}
impl Row {
    pub fn of(tile: &Arc<Tile>, at: usize, bigs: &Bigs) -> Option<Row> {
        let r = tile.recs.get(at)?;
        let (x, y, _) = Row::place(r, bigs)?;
        Some(Row { tile: tile.clone(), at, x, y, huge: bigs.get(&(r.t, r.id)).cloned(), parts: None })
    }
    /// One made without where it is: only its tags and its id are there to ask for.
    pub fn bare(tile: &Arc<Tile>, at: usize) -> Row {
        Row { tile: tile.clone(), at, x: 0, y: 0, huge: None, parts: None }
    }
    /// A record's point, as a row has it, and its box.
    pub fn place(r: &Rec, bigs: &Bigs) -> Option<(i32, i32, [f64; 4])> {
        let b = box_of(r)?;
        let [x, y] = point_of(r, bigs.get(&(r.t, r.id)).map(|h| &**h)).map(|v| jsmath::round(v * 1e7) as i32);
        Some((x, y, b))
    }
    /// Whether a place's box meets `bbox` and its point is in `points`.
    pub fn placed(&(x, y, b): &(i32, i32, [f64; 4]), bbox: &[f64; 4], p: &[f64; 4]) -> bool {
        let (x, y) = (x as f64 / 1e7, y as f64 / 1e7);
        x >= p[0] && x <= p[2] && y >= p[1] && y <= p[3] && meets(&b, bbox)
    }
    /// Whether its own box meets `bbox` and its point is in `points`.
    pub fn fits(&self, bbox: &[f64; 4], points: &[f64; 4]) -> bool {
        box_of(self.rec()).is_some_and(|b| Row::placed(&(self.x, self.y, b), bbox, points))
    }
    /// What its area is at most, its shape not read.
    pub fn size_at_most(&self) -> f64 {
        jsmath::round(tiledec::size_of(&self.tile, self.rec()))
    }
    pub fn rec(&self) -> &Rec {
        &self.tile.recs[self.at]
    }
    /// Its huge shape, or its outline: where, and its bytes.
    pub fn huge_at(&self) -> Option<(u64, u64)> {
        let h = self.huge.as_ref()?;
        h.iter().find(|b| b.kind == b'g').or(h.iter().find(|b| b.kind == b'o')).map(|b| (b.at, b.len as u64))
    }
    /// Its name, else its OSM id.
    pub fn called(&self) -> String {
        let r = self.rec();
        self.tile.get(r, "name").map_or_else(|| format!("{}{}", ["n", "w", "r"][r.t as usize % 3], r.id), |n| n.into_owned())
    }
    /// Whether its own box meets `b`, and its point is in `p`.
    pub fn in_box(&self, b: &[f64; 4], p: &[f64; 4]) -> bool {
        let (x, y) = (self.x as f64 / 1e7, self.y as f64 / 1e7);
        x >= p[0] && x <= p[2] && y >= p[1] && y <= p[3] && (*b == ANYWHERE || box_of(self.rec()).is_none_or(|r| meets(&r, b)))
    }
}

/// Where rows are wanted: a box, and maybe a place in it. ring: those that reach it, wherever
/// their points are, not those whose points are in it.
pub struct Area {
    pub bbox: [f64; 4],
    pub outline: Option<Arc<Place>>,
    pub ring: bool,
    /// Whether nothing's asked of where its rows are, and it's everywhere: they're made without that (Row::bare).
    pub bare: bool,
}
impl Area {
    /// Where features may be whose points are in a box: a little more than it (1 cm), as a point is
    /// rounded to 7 places and its feature's box isn't.
    pub fn round(b: [f64; 4]) -> [f64; 4] {
        const E: f64 = 1e-7;
        if b == ANYWHERE { b } else { [b[0] - E, b[1] - E, b[2] + E, b[3] + E] }
    }
    /// Whether what's in a box may be in it.
    pub fn meets(&self, b: &[f64; 4]) -> bool {
        self.meets_in(&self.bbox, b)
    }
    fn meets_in(&self, bbox: &[f64; 4], b: &[f64; 4]) -> bool {
        meets(bbox, b) && self.outline.as_ref().is_none_or(|o| o.near(b))
    }
    /// Whether a tile (or a cell of them) may have it: a ring's, with what's in it reaching a tile's
    /// width out (js/goblin/index.js query's ring).
    fn tile(&self, b: &[f64; 4]) -> bool {
        let (w, h) = if self.ring { (b[2] - b[0], b[3] - b[1]) } else { (0.0, 0.0) };
        self.meets(&[b[0] - w, b[1] - h, b[2] + w, b[3] + h])
    }
}
/// Lookups by id that have read this little of a cut's tiles: never worth its whole tile list.
const LOOKED_FEW: u64 = 4 << 20;
/// An area of more tiles than this is read from the by-kind copy; of more of the list's pieces
/// than this, without listing them. (Of fewer: whichever's less to read.)
const TILES_MOST: usize = 24;
const TILES: usize = 0;
const COPY: usize = 1;
const PIECES: usize = 2;
const TAGIX: usize = 3;
/// A small area's tiles to read past which the complete tag index is asked first: its root,
/// a key's page, table and chunk, and a page of blocks, about.
const TAGIX_WORTH: u64 = 6 * REQUEST;
/// A big area's tiles to read past which the indexes are asked first (the copy's index's root is
/// 1 MB); if only the tiles' heads say, a quarter of this of those.
const INDEX_WORTH: u64 = 4_000_000;
/// About what one of the tiles' blocks is, packed (#1375's: 16 kB before packing).
const TILE_BLOCK_BYTES: u64 = 12_000;
const PIECES_MOST: usize = 4;
/// More pieces of the tiles' list than this, of a read with no tag that may stop early: read as
/// they're come to (few.rs Left::Pieces).
const PIECES_LAZY: usize = 16;
/// A key of more of the by-kind copy's pieces than this has kinds all over it (amenity and shop:
/// about 90; the next, man_made and office: 33).
const PICKED_MANY: usize = 60;
/// Tiles held at once, of a region's cut: more are gone through some at a time.
const SCAN_MOST: usize = 8;
/// And of the planet, of more bytes to read than this: about what's too many rows to keep for the
/// next query (table.rs SCAN_KEPT). A smaller place's are held, so that one after another is quick.
const SCAN_BYTES: u64 = 8 << 20;
/// A request, as bytes read; and what's this near is read as one (js/goblin/index.js REQUEST, GAP).
pub const REQUEST: u64 = 32_768;
/// (The copy's root, as it's stored. The page reads it as it opens.)
const ROOT_BYTES: u64 = 47_000;
/// A join's boxes: rows held of a box this wide or more round them, in degrees, and not of one wider.
const HOLD: f64 = 0.02;
const HOLD_MOST: f64 = 1.0;
/// (A box that took no more than this to read: two requests, and little in them.)
const CHEAP: u64 = 100_000;
/// (About how many tiles a piece lists, at most.)
const PIECE_TILES: usize = 100;
const BLOCK_BYTES: u64 = 5_000;
/// (Of the copy to read, at least, before the tag index is looked at too: its root is 1 MB.)
const ASK: u64 = 1_000_000;
/// (A tile of fewer bytes than this has few rows: for a limit, not the first read.)
const SOME_ROWS: u64 = 32_768;
/// (The most bytes to read by the tag index of what the copy's kinds find too.)
const RARE: u64 = 2_000_000;

pub struct Data {
    pub host: Arc<dyn Host>,
    /// What reaches each smallest square, if it says, and what's read of it.
    pub reach: Option<reach::Said>,
    pub reach_had: reach::Lists,
    pub format: String,
    /// Whether its blocks say where their huge shapes are (goblin-15).
    placed: bool,
    dicts: Dicts,
    /// The dictionaries by what they're of, and those the next read of the packs may need: read
    /// with it, not after it (#1514).
    dict_ids: HashMap<String, u32>,
    dicts_next: Mutex<Vec<u32>>,
    /// The tags of the query being read: the columns' directory for them read with the tiles'
    /// list (#1514).
    columns_next: Mutex<Vec<Tag>>,
    zoom: u32,
    file: String,
    /// The tile list's pieces: a cell (none: the shallow tiles), where it starts, its length.
    pieces: Vec<(Option<[f64; 4]>, u64, u64)>,
    starts: Vec<u64>,
    region: Option<Region>,
    themes: Vec<String>,
    kind_keys: HashMap<String, kinds::Keys>,
    /// The by-kind copy's root: its file, and it, once read.
    kinds: Option<String>,
    root: Once<kinds::Root>,
    columns: Option<columns::Columns>,
    /// Huge shapes, and runs of them, read before they're asked for, by where they are: as they're packed.
    ahead: Mutex<HashMap<u64, Arc<Vec<u8>>>>,
    /// Where the runs are of those huge shapes looked into, by where the shapes are.
    runs: Mutex<HashMap<u64, Arc<Runs>>>,
    /// What the columns say of the tags asked for before: each tile's parts that may have them.
    needs: Mutex<Vec<(Vec<Tag>, HashMap<u64, u64>)>>,
    /// Each tile's huge shapes, once read.
    huge: Mutex<HashMap<u64, Arc<Bigs>>>,
    /// What's been read of the tiles, the copy and its pieces, by where it starts: free to read again.
    seen: [Mutex<HashSet<u64>>; 4],
    /// And what they've cost to read, in all.
    taken: AtomicU64,
    lately: Mutex<Since>,
    tags: Option<TagParts>,
    tags_root: Once<tagindex::Root>,
    tagix: Option<TagParts>,
    tagix_root: Once<tagix::Root>,
    lists: Mutex<HashMap<u64, Arc<Vec<TileAt>>>>,
    /// The tiles of lists, by where they start and end, and their cells (place_of's): made
    /// again once there are more lists than when it was.
    places: Mutex<(usize, Vec<(u64, u64, [i64; 3])>)>,
    /// The tags asked for before, and (from the second time on) each tile's rows with them: a
    /// join's inner table is asked for the same tags in a box after a box.
    asked: Mutex<Vec<Asked>>,
    /// Where each node, way and relation is, by its id; of a region's cut without such files, them all.
    ids: [Option<Ids>; 3],
    /// Where each relation's members are (none: a build from before #1316).
    members: Option<Members>,
    /// And where those read of it are, or that there's none.
    placed_at: Mutex<HashMap<(u8, i64), Option<ids::Found>>>,
    /// Blocks read already, looked in before them.
    in_hand: Mutex<InHand>,
    /// Where those looked for ahead are, or that there's none.
    said: Mutex<HashMap<(u8, i64), Option<ids::Found>>>,
    all: Once<HashMap<(u8, i64), Row>>,
    /// What the lookups by id have read of a cut's tiles, and what all there is of them takes.
    looked: AtomicU64,
    whole: Once<u64>,
    outlines: Vec<u64>,
    coarse: Option<f64>,
    source: meta::Source,
    /// What its packs are (#1331): goblin-rs names packs_of, a name index's of the same packs.
    pub packs: String,
    built: meta::Built,
    pub edits: lastedit::Edits,
    /// What a layer over it replaces (latest.rs), and that as it was: for what's counted unread.
    pub hide: Hide,
    pub old: Vec<&'static crate::table::Engine>,
}
/// Since a part of a read began: what of `seen` and `asked` is new; and `taken` as it did.
#[derive(Default)]
struct Since {
    seen: Vec<(usize, u64)>,
    asked: Vec<(Vec<Tag>, bool)>,
    taken: u64,
}
struct Asked {
    tags: Vec<Tag>,
    ring: bool,
    tiles: Arc<Mutex<HashMap<u64, Arc<Vec<Row>>>>>,
    /// (Not of a region's cut of tiles alone: rows of a box round one asked for.)
    boxes: Arc<Mutex<Held>>,
}
/// Rows by the box they're all of those in, and how wide the next box is at least, in degrees.
struct Held {
    boxes: Vec<([f64; 4], Arc<Vec<Row>>)>,
    wide: f64,
}
impl Default for Held {
    fn default() -> Held {
        Held { boxes: Vec::new(), wide: HOLD }
    }
}
const ASKED_KEPT: usize = 4;
/// (Of several values' rows read together, the most at once, as they're packed: each held till they're all gone through.)
const TOGETHER: u64 = 16 << 20;
/// A tag's values (each a list of tags to have), read from the by-kind copy together.
struct Walk<'a> {
    /// Its place among those asked for.
    i: usize,
    tags: &'a [Tag],
    by: &'a Tag,
    /// Its tiles' parts, in a small area: read, if the copy's more.
    parts: Option<Vec<(u64, u64)>>,
    kinds: Vec<u64>,
    refs: Vec<kinds::Ref>,
    blocks: Vec<kinds::Ref>,
}
const HELD_ROWS: usize = 400_000;
/// A list's lookups ahead: every 16th first, then the rest a quarter at a time.
const STEPS: [usize; 3] = [16, 4, 1];
const SAID_MOST: usize = 100_000;
const PLACED_MOST: usize = 500_000;
/// What's in all of these lists, each in order: a feature with all of some tags is in a block that has each.
fn in_all<T: Ord>(mut lists: Vec<Vec<T>>) -> Option<Vec<T>> {
    lists.sort_by_key(Vec::len);
    let mut lists = lists.into_iter();
    let mut out = lists.next()?;
    lists.for_each(|l| out.retain(|b| l.binary_search(b).is_ok()));
    Some(out)
}
/// What by_rarer found, for when it's asked again.
enum Rarer {
    /// The tiles' blocks with it.
    Blocks(Vec<u32>),
    /// By the copy's own index: once is enough.
    Asked,
}
pub const ANYWHERE: [f64; 4] = [-180.0, -90.0, 180.0, 90.0];

/// Of a tile's box: its middle, which is in no other of its zoom.
fn middle(b: &[f64; 4]) -> Area {
    let [x, y] = [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0];
    Area { bbox: [x, y, x, y], outline: None, ring: false, bare: false }
}
pub fn meets(a: &[f64; 4], b: &[f64; 4]) -> bool {
    a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
}
fn parse<'a, T: Deserialize<'a>>(what: &str, b: &'a [u8]) -> Res<T> {
    serde_json::from_slice(b).map_err(|e| format!("{what}: {e}"))
}

impl Data {
    pub fn open(host: Arc<dyn Host>) -> Res<Data> {
        let i: Index = parse("index.json", &host.read("index.json", 0, None)?)?;
        if !FORMATS.contains(&&*i.format) {
            return Err(format!("index.json: format {}: this reads {} (newer data than furfle-sql: update it)", i.format, FORMATS.join(" and ")));
        }
        let starts = parse(&i.parts.file, &host.read(&i.parts.file, 0, None)?)?;
        let zoom = i.tiles.pieces.zoom;
        let mut at = 0;
        let pieces = i.tiles.pieces.list.iter().map(|p| {
            let len = p.last().copied().unwrap_or(0);
            let cell = (p.len() == 3).then(|| mercator::bbox_from_box(&mercator::tile_bounds(zoom, p[0] as i64, p[1] as i64)));
            at += len;
            (cell, at - len, len)
        }).collect();
        let (kinds, tag_parts, kmeta) = i.kinds.map_or((None, None, None), |k| (k.root, k.tags, k.meta));
        // (A region's cut from before #1263 has none, though its index.json may have the build's meta.)
        let edits = if i.region.as_ref().is_some_and(|r| !r.edits) { lastedit::Edits::new(None, None) } else { lastedit::Edits::new(i.meta, kmeta) };
        let n = |v: Option<u64>| v.map_or_else(|| "?".to_string(), |n| n.to_string());
        let packs = format!("{}/{}", n(i.tiles.count), n(i.tiles.pieces.bytes));
        Ok(Data { hide: Hide::default(), old: Vec::new(), packs, host, reach: i.reach.filter(|_| i.region.as_ref().is_none_or(|r| r.reach)), reach_had: Default::default(), placed: i.format != "goblin-14", format: i.format, dicts: Dicts::default(), dict_ids: i.dictionaries, dicts_next: Default::default(), columns_next: Default::default(), zoom, file: i.tiles.pieces.file, pieces, starts, kinds, columns: i.columns.and_then(|c| c.columns()), in_hand: Default::default(), said: Default::default(), ahead: Default::default(), runs: Default::default(), needs: Default::default(), huge: Default::default(), seen: Default::default(), taken: AtomicU64::new(0), lately: Default::default(), tags: tag_parts, tags_root: Once::default(), tagix: i.tagix, tagix_root: Once::default(), region: i.region, themes: i.themes, kind_keys: i.kind_keys, root: Once::default(), lists: Default::default(), places: Default::default(), asked: Default::default(), ids: [i.nodes, i.ways, i.relations], members: i.members, placed_at: Default::default(), all: Once::default(), looked: AtomicU64::new(0), whole: Once::default(), outlines: i.outlines, coarse: i.coarse.map(|c| c.metres), source: i.source, built: i.built.unwrap_or_default(), edits })
    }
    /// What its index says of the data: its source, its build, and a region's cut's own, with its box.
    pub fn about(&self) -> (&meta::Source, &meta::Built, Option<&meta::Cut>, Option<[f64; 4]>) {
        (&self.source, &self.built, self.region.as_ref().map(|r| &r.cut), self.region.as_ref().map(|r| r.bbox))
    }

    /// Whether it's a region's cut without the by-kind copy (one from a build before it).
    pub fn tiles_alone(&self) -> bool {
        self.region.is_some() && self.kinds.is_none()
    }
    /// What of a box a region's cut has: what meets its box, no more. (A feature's own point may be outside it.)
    pub fn had_of(&self, b: [f64; 4]) -> [f64; 4] {
        self.region.as_ref().map_or(b, |r| [b[0].max(r.bbox[0]), b[1].max(r.bbox[1]), b[2].min(r.bbox[2]), b[3].min(r.bbox[3])])
    }
    /// An area's box for its rows' points: had_of's, but past the cut's own sides, as they may be.
    fn points_of(&self, b: &[f64; 4]) -> [f64; 4] {
        let past = |i: usize| self.region.as_ref().is_some_and(|r| b[i] == r.bbox[i]);
        [0, 1, 2, 3].map(|i| if past(i) { ANYWHERE[i] } else { b[i] })
    }
    /// Whether an area is all there is.
    fn anywhere(&self, area: &Area) -> bool {
        area.outline.is_none() && !area.ring && area.bbox == self.had_of(ANYWHERE)
    }
    /// Whether it's a region's cut, whose rows are those in its box.
    pub fn cut(&self) -> bool {
        self.region.is_some()
    }
    /// Whether a region's cut has a huge shape's coarse outline alone.
    fn left(&self, t: u8, id: i64) -> bool {
        self.region.as_ref().is_some_and(|r| r.left.contains(&format!("{}{id}", ["n", "w", "r"][t as usize % 3])))
    }
    /// These ranges of the pack ([start, bytes]), unpacked: read together, each across its parts
    /// if it's in more than one.
    fn unpacked(&self, ranges: &[(u64, u64)]) -> Res<Vec<Vec<u8>>> {
        self.unpacked_of("tiles", &self.starts, ranges)
    }
    fn unpacked_of(&self, stem: &str, starts: &[u64], ranges: &[(u64, u64)]) -> Res<Vec<Vec<u8>>> {
        self.packed_of(stem, starts, ranges)?.par_iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect()
    }
    /// Their bytes as they're packed, and their dictionaries read. (With none of it on rayon's threads.)
    fn packed_of(&self, stem: &str, starts: &[u64], ranges: &[(u64, u64)]) -> Res<Vec<Vec<u8>>> {
        Ok(self.packed_with(stem, starts, ranges, Vec::new())?.0)
    }
    /// And these other reads with them, in the same request to the host: their bytes after.
    #[allow(clippy::type_complexity)]
    fn packed_with(&self, stem: &str, starts: &[u64], ranges: &[(u64, u64)], extra: Vec<Read>) -> Res<(Vec<Vec<u8>>, Vec<Vec<u8>>)> {
        let (mut want, mut of) = (Vec::new(), Vec::new());
        for &(at, n) in ranges {
            let (mut pos, first) = (at, want.len());
            while pos < at + n {
                let i = starts.partition_point(|&s| s <= pos).max(1) - 1;
                let stop = (at + n).min(starts.get(i + 1).copied().unwrap_or(u64::MAX));
                want.push(Read { file: format!("{stem}.{i}.{}", if ["tags", "tagix", "nodes", "ways", "relations", "members"].contains(&stem) { "bin" } else { "pack" }), at: pos - starts[i], n: Some((stop - pos) as usize) });
                pos = stop;
            }
            of.push(first..want.len());
        }
        let mine = want.len();
        want.extend(extra);
        // (And the dictionaries it may need, said before it.)
        let next = std::mem::take(&mut *self.dicts_next.lock().unwrap());
        let dicts = self.dicts.missing(&[next, stem_dicts(stem).iter().filter_map(|n| self.dict_ids.get(*n).copied()).collect()].concat());
        let extra_at = want.len();
        want.extend(dicts.iter().map(|d| d.1.clone()));
        let mut got = self.host.read_all(&want)?;
        for ((id, _), b) in dicts.iter().zip(got.split_off(extra_at)) {
            self.dicts.put(*id, &b);
        }
        let other = got.split_off(mine);
        self.dicts.ready(&*self.host, of.iter().map(|r| &got[r.start][..]))?;
        Ok((of.into_iter().map(|r| if r.len() == 1 { std::mem::take(&mut got[r.start]) } else { got[r].concat() }).collect(), other))
    }

    fn tiles(&self, area: &Area) -> Res<Vec<TileAt>> {
        let region = self.region.as_ref().map(|r| &r.bbox);
        let pieces = self.pieces_of(area);
        let mut lists = self.lists.lock().unwrap();
        self.read_lists(Some(area), &mut lists, &pieces)?;
        let had = self.region.as_ref().and_then(|r| r.tiles.as_ref());
        Ok(pieces.iter().flat_map(|p| lists[&p.1].iter()).filter(|t| area.tile(&t.bbox) && had.is_none_or(|h| h.contains(&t.offset)) && region.is_none_or(|r| meets(&t.bbox, r))).cloned().collect())
    }

    /// A piece's bytes, unpacked.
    pub fn unpack_one(&self, b: &[u8]) -> Res<Vec<u8>> {
        unpack(&*self.host, &self.dicts, b)
    }

    /// The pieces of the tiles' list that may have an area's.
    fn pieces_of(&self, area: &Area) -> Vec<&(Option<[f64; 4]>, u64, u64)> {
        self.piece_places(area).into_iter().map(|i| &self.pieces[i]).collect()
    }
    /// Their places among the pieces.
    pub fn piece_places(&self, area: &Area) -> Vec<usize> {
        let region = self.region.as_ref().map(|r| &r.bbox);
        (0..self.pieces.len()).filter(|&i| self.pieces[i].0.is_none_or(|c| area.tile(&c) && region.is_none_or(|r| meets(&c, r)))).collect()
    }
    /// Those of the areas, read together, so that tiles() has them.
    fn lists_ready(&self, areas: &[Area]) -> Res<()> {
        let pieces: BTreeMap<u64, _> = areas.iter().flat_map(|a| self.pieces_of(a)).map(|p| (p.1, p)).collect();
        self.read_lists(None, &mut self.lists.lock().unwrap(), &pieces.into_values().collect::<Vec<_>>())
    }
    fn read_lists(&self, area: Option<&Area>, lists: &mut HashMap<u64, Arc<Vec<TileAt>>>, pieces: &[&(Option<[f64; 4]>, u64, u64)]) -> Res<()> {
        let mut want: Vec<Read> = pieces.iter().filter(|p| !lists.contains_key(&p.1)).map(|&&(_, at, n)| Read { file: self.file.clone(), at, n: Some(n as usize) }).collect();
        // (With them, an area's squares' pages: reach.rs. And the columns' directory of the
        // query's keys, whatever the tiles, once.)
        let (n, squares) = (want.len(), area.map(|a| self.reach_wants(a)).unwrap_or_default());
        want.extend(squares.iter().map(|s| s.1.clone()));
        let tags = std::mem::take(&mut *self.columns_next.lock().unwrap());
        let ahead = match (&self.columns, n > 0) {
            (Some(c), true) => c.ahead(&tags.iter().collect::<Vec<_>>()),
            _ => Vec::new(),
        };
        let m = want.len();
        want.extend(ahead.iter().map(|a| a.1.clone()));
        let mut got = self.host.read_all(&want)?;
        if let Some(c) = &self.columns {
            let raw = got.split_off(m);
            c.read_ahead(ahead.iter().map(|a| a.0).zip(raw.iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect::<Res<Vec<_>>>()?))?;
        }
        self.reach_paged(squares.iter().map(|s| s.0).zip(got.split_off(n)))?;
        want.truncate(n);
        let made = want.par_iter().zip(got).map(|(w, b)| {
            let l = tiles_of(&unpack(&*self.host, &self.dicts, &b)?).ok_or_else(|| format!("{} (zoom {}): a piece this can't read", self.file, self.zoom))?;
            Ok((w.at, Arc::new(l)))
        }).collect::<Res<Vec<_>>>()?;
        lists.extend(made);
        Ok(())
    }

    /// Every feature with all of these tags whose point is in `points`, of those in the area, once each.
    /// (With dates: of those edited then, and maybe others.)
    pub fn query(&self, tags: &[Tag], area: Area, points: [f64; 4], dates: &Option<Dates>) -> Res<Vec<Row>> {
        Ok(self.query_each(&[tags], area, points, dates)?.remove(0))
    }
    /// The same of each of these lists of tags (an in's values), what they read being read together (#1336).
    pub fn query_each(&self, each: &[&[Tag]], area: Area, points: [f64; 4], dates: &Option<Dates>) -> Res<Vec<Vec<Row>>> {
        *self.columns_next.lock().unwrap() = each.iter().flat_map(|t| t.iter().cloned()).collect();
        let bbox = self.had_of(area.bbox);
        if bbox[0] > bbox[2] || bbox[1] > bbox[3] {
            return Ok(vec![Vec::new(); each.len()]);
        }
        let area = Area { bbox, ..area };
        let kept: Vec<_> = {
            let mut asked = self.asked.lock().unwrap();
            each.iter().map(|&tags| {
                let had = asked.iter().find(|a| a.tags == tags && a.ring == area.ring).map(|a| (a.tiles.clone(), a.boxes.clone()));
                if had.is_none() {
                    if asked.len() >= ASKED_KEPT {
                        asked.remove(0);
                    }
                    asked.push(Asked { tags: tags.to_vec(), ring: area.ring, tiles: Default::default(), boxes: Default::default() });
                    if crate::together::part() {
                        self.lately.lock().unwrap().asked.push((tags.to_vec(), area.ring));
                    }
                }
                had
            }).collect()
        };
        let mut out: Vec<Option<Vec<Row>>> = vec![None; each.len()];
        if !self.tiles_alone() {
            let (of, had): (Vec<usize>, Vec<_>) = kept.iter().enumerate().filter_map(|(i, k)| Some((i, (each[i], &*k.as_ref()?.1)))).unzip();
            for (i, rows) in of.into_iter().zip(self.held(&had, &area, &points)?) {
                out[i] = rows;
            }
        }
        let left: Vec<usize> = (0..each.len()).filter(|&i| out[i].is_none()).collect();
        for (&i, rows) in left.iter().zip(self.by_kind(&left.iter().map(|&i| each[i]).collect::<Vec<_>>(), &area, &points, dates)?) {
            out[i] = rows;
        }
        let left: Vec<usize> = left.into_iter().filter(|&i| out[i].is_none()).collect();
        if !left.is_empty() {
            let tiles = self.tiles(&area)?;
            let (again, new): (Vec<usize>, Vec<usize>) = left.into_iter().partition(|&i| self.tiles_alone() && kept[i].is_some());
            for i in again {
                let mut kept = kept[i].as_ref().unwrap().0.lock().unwrap();
                let new: Vec<TileAt> = tiles.iter().filter(|t| !kept.contains_key(&t.offset)).cloned().collect();
                let rows = self.in_tiles(&new, &[each[i]], &Area { bbox: self.region.as_ref().map_or(ANYWHERE, |r| r.bbox), outline: None, ring: area.ring, bare: false }, &ANYWHERE)?.remove(0);
                kept.extend(new.iter().map(|t| t.offset).zip(rows.into_iter().map(Arc::new)));
                out[i] = Some(once(tiles.iter().flat_map(|t| kept[&t.offset].iter().filter(|r| r.in_box(&bbox, &points)).cloned())));
            }
            let found = self.in_tiles(&tiles, &new.iter().map(|&i| each[i]).collect::<Vec<_>>(), &area, &points)?;
            for (i, rows) in new.into_iter().zip(found) {
                out[i] = Some(once_of(rows));
            }
        }
        Ok(out.into_iter().map(Option::unwrap_or_default).collect())
    }

    /// The rows in a box, from those held of one round it, read now if none is: a join asks for a
    /// box after a box, each near the last. None: too big to.
    fn held(&self, each: &[(&[Tag], &Mutex<Held>)], area: &Area, points: &[f64; 4]) -> Res<Vec<Option<Vec<Row>>>> {
        let b = &area.bbox;
        let mut out = vec![None; each.len()];
        let wide = (b[2] - b[0]).max(b[3] - b[1]);
        // (Nor all there is, a small region's cut: its rows are those of its tiles, wherever
        // they are, not those of a box round it.)
        if wide > HOLD_MOST / 2.0 || self.anywhere(area) {
            return Ok(out);
        }
        let of = |rows: &[Row]| Some(rows.iter().filter(|r| r.in_box(b, points)).cloned().collect());
        // (Those to read, by how wide a box: of several values, mostly the same.)
        let mut left: Vec<(f64, Vec<usize>)> = Vec::new();
        for (i, (_, held)) in each.iter().enumerate() {
            let held = held.lock().unwrap();
            if let Some((_, rows)) = held.boxes.iter().find(|h| b[0] >= h.0[0] && b[1] >= h.0[1] && b[2] <= h.0[2] && b[3] <= h.0[3]) {
                out[i] = of(rows);
                continue;
            }
            let size = held.wide * 2f64.powi((wide / held.wide).log2().ceil().max(0.0) as i32);
            match left.iter_mut().find(|l| l.0 == size) {
                Some(l) => l.1.push(i),
                None => left.push((size, vec![i])),
            }
        }
        for (size, all) in left {
            let before = self.taken.load(Relaxed);
            let round = [(b[0] / size).floor() * size, (b[1] / size).floor() * size, (b[2] / size).ceil() * size, (b[3] / size).ceil() * size];
            let near = Area { bbox: round, outline: None, ring: area.ring, bare: false };
            let tags: Vec<&[Tag]> = all.iter().map(|&i| each[i].0).collect();
            let mut found = self.by_kind(&tags, &near, &ANYWHERE, &None)?;
            let rest: Vec<usize> = (0..all.len()).filter(|&k| found[k].is_none()).collect();
            if !rest.is_empty() {
                let rows = self.in_tiles(&self.tiles(&near)?, &rest.iter().map(|&k| tags[k]).collect::<Vec<_>>(), &near, &ANYWHERE)?;
                rest.into_iter().zip(rows).for_each(|(k, rows)| found[k] = Some(once_of(rows)));
            }
            let took = (self.taken.load(Relaxed) - before) / all.len() as u64;
            for (i, rows) in all.into_iter().zip(found.into_iter().flatten()) {
                let mut held = each[i].1.lock().unwrap();
                // (Little to read: the next, a bigger one, not a request for each.)
                if took <= CHEAP {
                    held.wide = (size * 2.0).min(HOLD_MOST);
                }
                if held.boxes.iter().map(|h| h.1.len()).sum::<usize>() > HELD_ROWS {
                    held.boxes.clear();
                }
                out[i] = of(&rows);
                held.boxes.push((round, Arc::new(rows)));
            }
        }
        Ok(out)
    }

    /// A node (0), way (1) or relation (2) by its id, wherever it is. None: there's none.
    pub fn by_id(&self, t: u8, id: i64) -> Res<Option<Row>> {
        let had = self.in_hand.lock().unwrap().find(t, id);
        if let Some(b) = had {
            return self.one_of(&b, t, id);
        }
        // (A region's cut without them, from before #1053: read whole, once. And one asked for so
        // many, a join's, that they've read as much as that would.)
        if self.region.is_some() && (self.ids.iter().any(|i| i.is_none()) || self.looked.load(Relaxed) > LOOKED_FEW && self.looked.load(Relaxed) > *self.whole.get(|| {
            let anywhere = Area { bbox: self.had_of(ANYWHERE), outline: None, ring: false, bare: false };
            Ok(self.tiles(&anywhere)?.iter().flat_map(|t| t.parts.iter().flatten()).map(|p| p.n).sum())
        })?) {
            let all = self.all.get(|| {
                let rows = self.query(&[], Area { bbox: ANYWHERE, outline: None, ring: false, bare: false }, ANYWHERE, &None)?;
                Ok(rows.into_iter().map(|r| ((r.rec().t, r.rec().id), r)).collect())
            });
            return Ok(all?.get(&(t, id)).cloned());
        }
        // (Said already, if it was looked for ahead: its block may have gone since, or there's none.)
        let said = self.said.lock().unwrap().get(&(t, id)).cloned();
        let f = match said {
            Some(f) => f,
            None => self.places_of(t, &[id])?.remove(0),
        };
        let Some((tile, parts)) = f.map(|f| self.parts_at(&f)).transpose()?.flatten() else { return Ok(None) };
        // (It alone: the rest of its block, thousands, read past.)
        let blocks = self.looked_up(parts.into_iter().map(|p| (tile.clone(), p)).collect())?;
        for b in &blocks {
            if let Some(r) = self.one_of(b, t, id)? {
                return Ok(Some(r));
            }
        }
        Ok(None)
    }
    /// Where each of these is, by its type's index of ids. None: there's none.
    fn places_of(&self, t: u8, ids: &[i64]) -> Res<Vec<Option<ids::Found>>> {
        let stem = ["nodes", "ways", "relations"][t as usize];
        // (Those a relation's members' places say: not looked for again.)
        let known: Vec<Option<Option<ids::Found>>> = { let had = self.placed_at.lock().unwrap(); ids.iter().map(|&id| had.get(&(t, id)).cloned()).collect() };
        let left: Vec<u64> = ids.iter().zip(&known).filter(|k| k.1.is_none()).map(|k| *k.0 as u64).collect();
        if left.is_empty() {
            return Ok(known.into_iter().flatten().collect());
        }
        let by = self.ids[t as usize].as_ref().ok_or_else(|| format!("this map's data can't find {stem} by their ids alone"))?;
        let mut found = by.find(&left, |r| self.unpacked_of(stem, &by.parts, r))?.into_iter();
        Ok(known.into_iter().map(|k| k.unwrap_or_else(|| found.next().flatten())).collect())
    }
    /// Reads where a relation's members (all of them, in its order) are, for places_of; whether
    /// it's said.
    pub fn members_ahead(&self, rel: i64, list: &[(u8, i64)]) -> Res<bool> {
        let Some(m) = self.members.as_ref().filter(|_| self.region.is_none()) else { return Ok(false) };
        let Some(at) = m.of(rel as u64, list.len(), |r| Ok(self.unpacked_of("members", &m.parts, &[r])?.remove(0)))? else { return Ok(false) };
        let mut had = self.placed_at.lock().unwrap();
        if had.len() > PLACED_MOST {
            had.clear();
        }
        // (One that's in it twice: the same place.)
        had.extend(list.iter().copied().zip(at));
        Ok(true)
    }
    /// A feature's tile, and which of its parts may have it.
    fn parts_at(&self, f: &ids::Found) -> Res<Option<(TileAt, Vec<(u64, u64)>)>> {
        let b = tile_box(f.zoom, f.col, f.row);
        let Some(tile) = self.tiles(&middle(&b))?.into_iter().find(|t| t.bbox == b) else { return Ok(None) };
        let mut at = tile.offset + tile.head + tile.way_names;
        let mut parts = Vec::new();
        for (th, ps) in tile.parts.iter().enumerate() {
            for (j, p) in ps.iter().enumerate() {
                if th == f.theme && p.n > 0 && (f.part == 0 || ps.len() < f.part || f.part == j + 1) {
                    parts.push((at, p.n));
                }
                at += p.n;
            }
        }
        Ok(Some((tile, parts)))
    }
    /// These parts of tiles, read for lookups by id, and kept in hand.
    fn looked_up(&self, parts: Vec<(TileAt, (u64, u64))>) -> Res<Vec<Block>> {
        self.looked.fetch_add(parts.iter().map(|p| p.1.1).sum(), Relaxed);
        let raws = self.unpacked(&parts.iter().map(|p| p.1).collect::<Vec<_>>())?;
        let blocks: Vec<Block> = raws.into_iter().zip(parts).map(|(raw, (tile, p))| Block { raw: Arc::new(raw), src: tile.src_of(p.0), at: p.0, huge: Huge::Tile(tile) }).collect();
        let mut had = self.in_hand.lock().unwrap();
        blocks.iter().for_each(|b| had.keep(b.clone(), true));
        Ok(blocks)
    }
    /// The features of these blocks, read where the name index says they are (#1331): each
    /// block once, and in it, each feature by its id. (One whose shape may be read apart, by its
    /// id: what its tile says of that is by_id's to read.)
    pub fn by_refs(&self, refs: &[crate::named::Ref]) -> Res<Vec<Row>> {
        let mut blocks: Vec<(u64, u64)> = refs.iter().map(|r| (r.2[0], r.2[1])).collect();
        blocks.sort_unstable();
        blocks.dedup();
        let raws = self.unpacked(&blocks)?;
        let at: HashMap<(u64, u64), usize> = blocks.iter().enumerate().map(|(i, b)| (*b, i)).collect();
        let mut out = Vec::with_capacity(refs.len());
        for &(t, id, b) in refs {
            let mut one = tiledec::one(&raws[at[&(b[0], b[1])]], t, id);
            (one.src, one.at) = (b[2], b[0]);
            if one.recs.is_empty() || self.hide.has(t, id) {
                continue;
            }
            if may_be_huge(&one) {
                out.extend(self.by_id(t, id)?);
                continue;
            }
            out.extend(Row::of(&Arc::new(one), 0, &Arc::default()).filter(|r| r.fits(&self.had_of(ANYWHERE), &ANYWHERE)));
        }
        Ok(out)
    }
    /// Where in the packs the tiles a box's read of `area` would read are: each tile's bytes,
    /// in order (#1331: name match's blocks, of those only). None: too many of the tiles' list
    /// to read for it.
    pub fn tiles_bytes(&self, area: &Area, most: usize) -> Res<Option<Vec<(u64, u64)>>> {
        if self.pieces_in(area) > most {
            return Ok(None);
        }
        let mut out: Vec<(u64, u64)> = self.tiles(area)?.iter().map(|t| (t.offset, t.offset + t.head + t.way_names + t.parts.iter().flatten().map(|p| p.n).sum::<u64>() + t.big)).collect();
        out.sort_unstable();
        Ok(Some(out))
    }
    /// The rows of these blocks' features whose name `named` says (#1331's name match): a
    /// block's whole, its others read past.
    /// (keys: the tags whose values named tests, any of them.)
    /// (hidden: those a layer replaces too, of which only their tags are there: to be counted.)
    pub fn by_named_blocks(&self, blocks: &[[u64; 3]], keys: &[&str], named: &(dyn Fn(&str) -> bool + Sync), hidden: bool) -> Res<Vec<Row>> {
        let parts: Vec<(u64, u64)> = blocks.iter().map(|b| (b[0], b[1])).collect();
        let raws = self.unpacked(&parts)?;
        let mut out = Vec::new();
        for (raw, b) in raws.iter().zip(blocks) {
            let keep = |strs: &tiledec::Strings, tags: &[(u32, tiledec::Val)]| {
// (An address's number may be one, not text: any; its address is tested after.)
                tags.iter().any(|(k, v)| strs.get(*k as usize).is_some_and(|k| keys.contains(&k)) && (keys == ["addr:housenumber"] || matches!(v, tiledec::Val::S(i) if strs.get(*i as usize).is_some_and(|s| named(s)))))
            };
            let mut tile = tiledec::decode(raw, &keep);
            (tile.src, tile.at) = (b[2], b[0]);
            let tile = Arc::new(tile);
            // (A block's huge shapes, said in it (goblin-15); else, those measured, by id below.)
            let bigs = if self.placed { Arc::new(self.bigs_in(raw)?) } else { Arc::default() };
            let hide = &self.hide;
            for (i, r) in tile.recs.iter().enumerate() {
                if hide.has(r.t, r.id) {
                    out.extend((hidden && !tiledec::is_empty(r)).then(|| Row::bare(&tile, i)));
                    continue;
                }
                // (A piece of a line, or one measured: whole, by its id.)
                let measured = ["@size", "@length"].iter().any(|k| tile.get(r, k).is_some());
                let shaped = matches!(r.g, Some(tiledec::Geom::Line(tiledec::LINESTRING, _) | tiledec::Geom::Lines(..) | tiledec::Geom::Polygons(_)));
                if r.t > 0 && (measured || !shaped) {
                    out.extend(self.by_id(r.t, r.id)?);
                    continue;
                }
                out.extend(Row::of(&tile, i, &bigs).filter(|r| r.fits(&self.had_of(ANYWHERE), &ANYWHERE)));
            }
        }
        Ok(out)
    }
    /// About what reading these parts of the packs would cost, as a box's read is weighed.
    pub fn read_cost(&self, parts: &[(u64, u64)]) -> u64 {
        self.cost(TILES, parts)
    }
    /// About what a box's read of features with these tags would cost: of its tiles, if it's a
    /// few (else none's known: the most).
    /// The same, of up to `most` tiles (#1331: name match's choice, against what reaches a place).
    pub fn box_cost_of(&self, tags: &[Tag], area: &Area, most: usize) -> Res<u64> {
        if self.pieces_in(area) > PIECES_MOST * 4 {
            return Ok(u64::MAX);
        }
        let tiles = self.tiles(area)?;
        if tiles.len() > most {
            return Ok(u64::MAX);
        }
        Ok(self.cost(TILES, &self.parts_wanted(&tiles, &[tags], area)?.remove(0).concat()))
    }
    pub fn box_cost(&self, tags: &[Tag], area: &Area) -> Res<u64> {
        if self.pieces_in(area) > PIECES_MOST {
            return Ok(u64::MAX);
        }
        let tiles = self.tiles(area)?;
        if tiles.len() > TILES_MOST {
            return Ok(u64::MAX);
        }
        Ok(self.cost(TILES, &self.parts_wanted(&tiles, &[tags], area)?.remove(0).concat()))
    }
    /// Whether by_id has only to look in what's in hand.
    pub fn at_hand(&self, t: u8, id: i64) -> bool {
        self.in_hand.lock().unwrap().has(t, id) || self.said.lock().unwrap().contains_key(&(t, id))
    }
    /// Reads what by_id will want of these, near ones together in their order (a relation's
    /// members): some spread out first, then those between, as they're often in the same blocks.
    pub fn ids_ahead(&self, want: &[(u8, i64)]) -> Res<()> {
        // (A region's cut is on a disk, or as good as.)
        if self.region.is_some() {
            return Ok(());
        }
        // (Where they are known, each block's read once however many are: all together.)
        let known = { let had = self.placed_at.lock().unwrap(); want.iter().all(|w| had.contains_key(w)) };
        for step in if known { &STEPS[2..] } else { &STEPS[..] }.iter().copied() {
            for t in 0..3 {
                let some: Vec<i64> = want.iter().enumerate().filter(|(i, w)| w.0 == t && (i % step == 0 || i + 1 == want.len()) && !self.at_hand(t, w.1)).map(|w| w.1.1).collect();
                if some.is_empty() {
                    continue;
                }
                let found = self.places_of(t, &some)?;
                {
                    let mut said = self.said.lock().unwrap();
                    if said.len() > SAID_MOST {
                        said.clear();
                    }
                    said.extend(some.iter().map(|&id| (t, id)).zip(found.iter().cloned()));
                }
                // (Each block once; the lists of their tiles read together first.)
                let of: BTreeMap<_, _> = found.iter().flatten().map(|f| ((f.zoom, f.col, f.row, f.theme, f.part), f)).collect();
                self.lists_ready(&of.values().map(|f| middle(&tile_box(f.zoom, f.col, f.row))).collect::<Vec<_>>())?;
                let mut parts = BTreeMap::new();
                for f in of.values() {
                    let Some((tile, ps)) = self.parts_at(f)? else { continue };
                    parts.extend(ps.into_iter().map(|p| (p.0, (tile.clone(), p))));
                }
                self.looked_up(parts.into_values().collect())?;
            }
        }
        // (And the lists of huge shapes of the tiles of those that may be in one, if their blocks don't say.)
        if self.placed {
            return Ok(());
        }
        let tiles: BTreeMap<u64, TileAt> = want.iter().filter_map(|&(t, id)| {
            let b = self.in_hand.lock().unwrap().find(t, id)?;
            let Huge::Tile(tile) = &b.huge else { return None };
            (tile.big > 0 && t > 0 && may_be_huge(&tiledec::one(&b.raw, t, id))).then(|| (tile.offset, tile.clone()))
        }).collect();
        self.huge_of(&tiles.into_values().collect::<Vec<_>>()).map(drop)
    }
    /// A block's record, by its type and id. None: it isn't there (or, in a region's cut, not of it).
    fn one_of(&self, b: &Block, t: u8, id: i64) -> Res<Option<Row>> {
        let mut one = tiledec::one(&b.raw, t, id);
        (one.src, one.at) = (b.src, b.at);
        if one.recs.is_empty() || self.hide.has(t, id) {
            return Ok(None);
        }
        // (Its list of huge shapes: only if it may be in it.)
        let bigs = if !may_be_huge(&one) { Arc::default() } else { match &b.huge {
            Huge::Tile(_) if self.placed => Arc::new(self.bigs_in(&b.raw)?),
            Huge::Tile(tile) => self.huge_of(std::slice::from_ref(tile))?.remove(0),
            Huge::Listed(l) => Arc::new(bigs_of(l, |t, id| self.left(t, id))),
        } };
        Ok(Row::of(&Arc::new(one), 0, &bigs).filter(|r| r.fits(&self.had_of(ANYWHERE), &ANYWHERE)))
    }

    /// Of each list of tags, the rows by the by-kind copy, if it has them all and the area's big enough; else None.
    fn by_kind(&self, each: &[&[Tag]], area: &Area, points: &[f64; 4], dates: &Option<Dates>) -> Res<Vec<Option<Vec<Row>>>> {
        self.by_kind_up_to(each, area, points, dates, u64::MAX, &std::cell::Cell::new(0))
    }
    /// The same, if the copy's blocks it'd read come to no more than `most` (#1404: else none of
    /// them, the directories alone read, to say so).
    /// (cost: what it'd read, said if it's more than most: so that it needn't be found again.)
    pub fn by_kind_up_to(&self, each: &[&[Tag]], area: &Area, points: &[f64; 4], dates: &Option<Dates>, most: u64, cost: &std::cell::Cell<u64>) -> Res<Vec<Option<Vec<Row>>>> {
        let mut out: Vec<Option<Vec<Row>>> = vec![None; each.len()];
        if self.kinds.is_none() || each.is_empty() {
            return Ok(out);
        }
        // (A small area: its tiles, unless the copy's less to read. Of what's read already, or is
        // to be for one before it, nothing.)
        let near = if self.pieces_in(area) > PIECES_MOST { None } else { Some(self.tiles(area)?).filter(|t| t.len() <= TILES_MOST) };
        let small = near.is_some();
        let mut left: Vec<(usize, Option<Vec<(u64, u64)>>)> = match near {
            None => {
                let mut left: Vec<_> = (0..each.len()).map(|i| (i, None)).collect();
                // (What reaches a small place, by a key so many kinds have that they're in more of
                // the copy than of the tiles round the place: amenity's or shop's any value.)
                let mut any = Vec::new();
                if self.is_small(area) {
                    let root = self.kinds_root()?;
                    let read = |w: &[crate::host::Want]| -> Res<Vec<Vec<u8>>> { self.host.read_all(w)?.iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect() };
                    let wide = |t: &Tag| -> Res<bool> { Ok(matches!(t.want, Want::Any) && root.has_all(t, &self.themes, &self.kind_keys) && root.picks(t, area, read)? > PICKED_MANY) };
                    for i in 0..each.len() {
                        if !each[i].is_empty() && each[i].iter().map(wide).collect::<Res<Vec<_>>>()?.into_iter().all(|b| b) {
                            any.push(i);
                        }
                    }
                }
                if !any.is_empty() {
                    let tiles = self.tiles(area)?;
                    for (&i, p) in any.iter().zip(self.parts_wanted(&tiles, &any.iter().map(|&i| each[i]).collect::<Vec<_>>(), area)?) {
                        left[i].1 = Some(p.concat());
                    }
                }
                left
            }
            Some(tiles) => self.parts_wanted(&tiles, each, area)?.into_iter().map(|p| Some(p.concat())).enumerate().collect(),
        };
        let less = if self.root.has() || cfg!(target_arch = "wasm32") { REQUEST } else { ROOT_BYTES + 2 * REQUEST };
        left.retain(|(i, parts)| parts.as_ref().is_none_or(|p| {
            let go = !each[*i].is_empty() && self.cost(TILES, p) > less;
            if !go {
                self.saw(TILES, p);
            }
            go
        }));
        // (Everywhere: what's rare is found by the index sooner than by going down the copy.)
        let anywhere = self.anywhere(area);
        if anywhere {
            let found = self.by_index(&left.iter().map(|l| each[l.0]).collect::<Vec<_>>(), area, points, RARE.min(most / 2), dates)?;
            left = left.into_iter().zip(found).filter_map(|(l, rows)| { out[l.0] = rows; out[l.0].is_none().then_some(l) }).collect();
        }
        // (No tag, nor dates: neither the copy nor an index has less than the place's own tiles.)
        if !anywhere && dates.is_none() {
            left.retain(|l| !each[l.0].is_empty());
        }
        if left.is_empty() {
            return Ok(out);
        }
        let root = self.kinds_root()?;
        // (Whether it's less by the copy than by its tiles: else those are to be read. What one
        // before it reads next, `with`, is free.)
        let by_copy = |parts: &Option<Vec<(u64, u64)>>, of: usize, list: &[(u64, u64)], with: &mut HashSet<u64>| {
            let own: Vec<_> = list.iter().filter(|r| !with.contains(&r.0)).copied().collect();
            let go = parts.as_ref().is_none_or(|p| self.cost(of, &own) < self.cost(TILES, p));
            if go { with.extend(own.iter().map(|r| r.0)) } else { self.saw(TILES, parts.as_ref().unwrap()) }
            go
        };
        let (mut walks, mut with) = (Vec::new(), HashSet::new());
        for (i, parts) in left {
            let tags = each[i];
            // (A tag with one value first: fewer kinds.)
            let has = |t: &&Tag| root.has_all(t, &self.themes, &self.kind_keys);
            match tags.iter().filter(has).find(|t| matches!(t.want, Want::Is(_))).or_else(|| tags.iter().find(has)) {
                Some(by) => if by_copy(&parts, PIECES, &root.picked(by, area), &mut with) {
                    walks.push(Walk { i, tags, by, parts, kinds: Vec::new(), refs: Vec::new(), blocks: Vec::new() });
                },
                // (Of `most`, half its blocks' bytes: each is a request too, about as much again.)
                None if anywhere => out[i] = self.by_index(&[tags], area, points, most / 2, dates)?.remove(0),
                // (A small area's tiles, unless the complete index finds the blocks with the tag
                // for less: worth its few reads.)
                None if small => if let (Some(p), true) = (&parts, self.tagix().is_some() && dates.is_none()) {
                    let most = self.cost(TILES, p);
                    // (Its blocks at most half the tiles': what it reads itself is the rest, about.)
                    if most > TAGIX_WORTH {
                        out[i] = self.by_tagix(&[tags], area, points, most / 2)?.remove(0);
                    }
                },
                None if self.tagix().is_some() && dates.is_none() => out[i] = self.by_least(tags, area, points, most)?,
                None => {
                    let most = self.cost(TILES, &self.parts_wanted(&self.tiles(area)?, &[tags], area)?.remove(0).concat());
                    // (The index's root alone may be a good part of that.)
                    if self.tags_root.has() || self.tags.as_ref().is_none_or(|ix| most >= ix.root * 4) {
                        out[i] = self.by_index(&[tags], area, points, most, dates)?.remove(0);
                    }
                }
            }
        }
        // (More than `most` by an index, or not known: then so is all of it.)
        if most < u64::MAX && (0..each.len()).any(|i| out[i].is_none() && !walks.iter().any(|w| w.i == i)) {
            return Ok(vec![None; each.len()]);
        }
        // (Down the copy a level at a time, all of theirs read together.)
        let found = self.refs(root, &walks.iter().map(|w| (w.by, w.tags)).collect::<Vec<_>>(), area, dates.is_some())?;
        for (w, (refs, kinds)) in walks.iter_mut().zip(found) {
            (w.refs, w.kinds) = (refs, kinds);
        }
        let mut rarer: Vec<Option<Rarer>> = each.iter().map(|_| None).collect();
        while walks.iter().any(|w| !w.refs.is_empty()) {
            let (mut go, mut with) = (Vec::new(), HashSet::new());
            for mut w in std::mem::take(&mut walks) {
                if !w.refs.is_empty() {
                    let (dirs, own): (Vec<_>, Vec<_>) = std::mem::take(&mut w.refs).into_iter().partition(|r| r.level > 0);
                    w.blocks.extend(own);
                    let list: Vec<_> = dirs.iter().chain(&w.blocks).map(|r| (r.at, r.len)).collect();
                    if !by_copy(&w.parts, COPY, &list, &mut with) {
                        continue;
                    }
                    // (Another of the tags may be in far fewer: a town's buses, of all a country's.)
                    if w.tags.len() > 1 && self.tags.is_some() && list.iter().map(|r| r.1).sum::<u64>() > ASK {
                        out[w.i] = self.by_rarer(&mut rarer[w.i], w.by, w.tags, area, points, dates, self.cost(COPY, &list))?;
                        if out[w.i].is_some() {
                            continue;
                        }
                    }
                    w.refs = dirs;
                }
                go.push(w);
            }
            walks = go;
            let dirs: Vec<Vec<kinds::Ref>> = walks.iter_mut().map(|w| std::mem::take(&mut w.refs)).collect();
            let under = self.refs_under(&walks.iter().zip(&dirs).map(|(w, d)| (d.iter().collect(), w.tags, &w.kinds[..])).collect::<Vec<_>>(), area)?;
            for (w, refs) in walks.iter_mut().zip(under) {
                w.refs = refs;
            }
        }
        let mut dated = self.dated(walks.iter_mut().map(|w| std::mem::take(&mut w.blocks)).collect(), dates)?.into_iter();
        for w in &mut walks {
            w.blocks = dated.next().unwrap();
        }
        if most < u64::MAX {
            let c = self.cost(COPY, &walks.iter().flat_map(|w| w.blocks.iter().map(|r| (r.at, r.len))).collect::<Vec<_>>());
            if c > most {
                cost.set(c);
                return Ok(vec![None; each.len()]);
            }
        }
        for some in together(walks, |w| w.blocks.iter().map(|b| b.len).sum()) {
            let found = self.blocks_rows_with(&some.iter().map(|w| (w.blocks.iter().map(|r| ((r.at, r.len), &r.big)).collect(), w.tags)).collect::<Vec<_>>(), area, points, dates.is_some())?;
            for (w, rows) in some.iter().zip(found) {
                out[w.i] = Some(once_of(rows));
            }
        }
        Ok(out)
    }
    /// Of the copy's refs, all but the blocks that have none edited then (#1264).
    pub fn dated(&self, each: Vec<Vec<kinds::Ref>>, dates: &Option<Dates>) -> Res<Vec<Vec<kinds::Ref>>> {
        let Some(dates) = dates else { return Ok(each) };
        let starts: Vec<u64> = each.iter().flatten().filter(|r| r.level == 0).map(|r| r.at).collect();
        let mut may = self.edits.may(&*self.host, &starts, dates)?.into_iter();
        Ok(each.into_iter().map(|refs| refs.into_iter().filter(|r| r.level > 0 || may.next().unwrap()).collect()).collect())
    }
    /// The same of the tag index's.
    pub fn dated_at(&self, at: Vec<((u64, u64), Value)>, dates: &Option<Dates>) -> Res<Vec<((u64, u64), Value)>> {
        let Some(dates) = dates else { return Ok(at) };
        let may = self.edits.may(&*self.host, &at.iter().map(|b| b.0.0).collect::<Vec<_>>(), dates)?;
        Ok(at.into_iter().zip(may).filter(|b| b.1).map(|b| b.0).collect())
    }
    /// And each with the latest (lastedit::rank) any of its rows can be: a list of more, not known.
    pub fn newest(&self, refs: Vec<kinds::Ref>, dates: &Option<Dates>) -> Res<Vec<(f64, kinds::Ref)>> {
        let refs = self.dated(vec![refs], dates)?.remove(0);
        let days = self.edits.days(&*self.host, &refs.iter().filter(|r| r.level == 0).map(|r| r.at).collect::<Vec<_>>())?;
        let mut days = days.into_iter();
        Ok(refs.into_iter().map(|r| (if r.level > 0 { f64::INFINITY } else { days.next().unwrap().map_or(f64::INFINITY, |d| d.most()) }, r)).collect())
    }
    /// Whether rows with these tags are read by the copy in the order of their edits. (Of the live
    /// planet, whatever they are: what they're in is held either way. A region's cut's tiles are gone through.)
    pub fn by_edits(&self, tags: &[Tag]) -> bool {
        self.edits.says_days() && self.kinds.is_some() && (self.region.is_none() || self.kinds_root().is_ok_and(|root| tags.iter().any(|t| root.has_all(t, &self.themes, &self.kind_keys))))
    }
    fn kinds_root(&self) -> Res<&kinds::Root> {
        let file = self.kinds.as_ref().ok_or("this map's data has no by-kind copy")?;
        self.root.get(|| kinds::Root::read(&unpack(&*self.host, &self.dicts, &self.host.read(file, 0, None)?)?))
    }
    /// The tag index's keys, and how many records and values each has. None: there's no index,
    /// or it's not been read (nor is to be: `read`).
    pub fn keys(&self, read: bool) -> Option<Vec<(&str, u64, u64)>> {
        let ix = self.tags.as_ref()?;
        let root = if read { self.index_root(ix).ok() } else { self.tags_root.had() };
        root.map(tagindex::Root::keys)
    }
    fn index_root(&self, ix: &TagParts) -> Res<&tagindex::Root> {
        self.tags_root.get(|| tagindex::Root::read(&self.unpacked_of("tags", &ix.parts, &[(0, ix.root)])?[0], ix.root))
    }
    /// (top: the edits' top too, if it isn't read yet, with the first reads.)
    fn refs(&self, root: &kinds::Root, each: &[(&Tag, &[Tag])], area: &Area, top: bool) -> Res<Vec<(Vec<kinds::Ref>, Vec<u64>)>> {
        each.iter().for_each(|(by, _)| self.saw(PIECES, &root.picked(by, area)));
        root.refs(each, area, |w| {
            let (w, had) = if top { self.edits.with_top(w.to_vec()) } else { (w.to_vec(), false) };
            let mut got = self.host.read_all(&w)?;
            if had {
                self.edits.top_got(got.pop().unwrap_or_default())?;
            }
            got.iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect()
        })
    }
    /// The copy's ranges, unpacked, read together and each once: what gives one's bytes by where it starts.
    fn copied(&self, list: impl Iterator<Item = (u64, u64)>) -> Res<HashMap<u64, Vec<u8>>> {
        Ok(self.copied_with(list, Vec::new())?.0)
    }
    /// And these other reads with them, as they are.
    #[allow(clippy::type_complexity)]
    fn copied_with(&self, list: impl Iterator<Item = (u64, u64)>, extra: Vec<Read>) -> Res<(HashMap<u64, Vec<u8>>, Vec<Vec<u8>>)> {
        let mut list: Vec<_> = list.collect();
        list.sort_unstable();
        list.dedup();
        self.saw(COPY, &list);
        let (got, other) = self.packed_with("kinds", &self.kinds_root()?.starts, &list, extra)?;
        let got = got.par_iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect::<Res<Vec<_>>>()?;
        Ok((list.into_iter().map(|r| r.0).zip(got).collect(), other))
    }
    /// Of each (refs of the copy's lists, tags, and their kinds), what's under those refs that may be wanted.
    pub fn refs_under(&self, each: &[(Vec<&kinds::Ref>, &[Tag], &[u64])], area: &Area) -> Res<Vec<Vec<kinds::Ref>>> {
        let raws = self.copied(each.iter().flat_map(|e| &e.0).map(|r| (r.at, r.len)))?;
        each.iter().map(|(dirs, tags, kinds)| Ok(dirs.par_iter().map(|r| r.under(&raws[&r.at], tags, kinds, area)).collect::<Res<Vec<_>>>()?.concat())).collect()
    }
    /// Whether the by-kind copy (and so the tag index) has every feature with a tag. (By what's
    /// been read of it: if none has, true.)
    pub fn copy_has(&self, t: &Tag) -> bool {
        self.root.had().is_none_or(|r| r.has_all(t, &self.themes, &self.kind_keys))
    }
    /// Whether a tag index says every place a tag is, anywhere (#1478): the complete one (#877), or
    /// the copy's, if it has all of its key. (By what's been read of it.)
    pub fn indexed_all(&self, t: &Tag) -> bool {
        self.tagix().is_some() || self.tags_root.had().is_some_and(|r| r.has_all(t))
    }
    /// Of each (the copy's blocks: where each is, and its huge shapes; and tags), each block's rows with those.
    pub fn blocks_rows(&self, each: &[(Vec<((u64, u64), &Value)>, &[Tag])], area: &Area, points: &[f64; 4]) -> Res<Vec<Vec<Vec<Row>>>> {
        self.blocks_rows_with(each, area, points, false)
    }
    /// The same; and, with edits, their records' edits read with them (not after them).
    #[allow(clippy::type_complexity)]
    pub fn blocks_rows_with(&self, each: &[(Vec<((u64, u64), &Value)>, &[Tag])], area: &Area, points: &[f64; 4], edits: bool) -> Res<Vec<Vec<Vec<Row>>>> {
        let frames = if edits {
            let srcs: Vec<u64> = each.iter().flat_map(|e| &e.0).map(|b| lastedit::of_copy(b.0.0)).collect();
            Some(self.edits.copy_wants(&*self.host, &srcs)?)
        } else {
            None
        };
        let (frames, extra) = match frames { Some((w, ask)) => (Some(ask), w), None => (None, Vec::new()) };
        let blocks = each.iter().flat_map(|e| &e.0).map(|b| b.0);
        let (mut raws, got) = self.copied_with(blocks, extra)?;
        if let Some(ask) = frames {
            self.edits.copy_got(ask, got)?;
        }
        let rows = each.iter().map(|(blocks, tags)| blocks.par_iter().map(|b| Ok(rows_of(&raws[&b.0.0], (lastedit::of_copy(b.0.0), lastedit::of_copy(b.0.0)), tags, &bigs_of(b.1, |t, id| self.left(t, id)), &area.bbox, points, area.bare, &self.hide))).collect()).collect::<Res<_>>()?;
        let mut had = self.in_hand.lock().unwrap();
        for b in each.iter().flat_map(|e| &e.0) {
            if let Some(raw) = raws.remove(&b.0.0) {
                had.keep(Block { raw: Arc::new(raw), src: lastedit::of_copy(b.0.0), at: lastedit::of_copy(b.0.0), huge: Huge::Listed(b.1.clone()) }, false);
            }
        }
        Ok(rows)
    }
    /// Of each list of blocks, by their numbers in the tag index, where they are, and their huge shapes.
    pub fn indexed(&self, each: &[&[u64]]) -> Res<Vec<Vec<((u64, u64), Value)>>> {
        let ix = self.tags.as_ref().ok_or("this map's data has no tag index")?;
        let root = self.index_root(ix)?;
        let of: Vec<_> = each.iter().map(|b| root.pages(b)).collect();
        let pages: BTreeMap<u64, _> = of.iter().flatten().copied().collect();
        let got = self.unpacked_of("tags", &ix.parts, &pages.values().copied().collect::<Vec<_>>())?;
        let raws: HashMap<u64, Vec<u8>> = pages.into_keys().zip(got).collect();
        each.iter().zip(of).map(|(blocks, pages)| Ok(pages.par_iter().map(|p| root.on(p.0, &raws[&p.0], blocks)).collect::<Res<Vec<_>>>()?.concat())).collect()
    }
    /// What reading these ([start, bytes]) takes, of what hasn't been read: their bytes, and each request's.
    fn cost(&self, of: usize, list: &[(u64, u64)]) -> u64 {
        let seen = self.seen[of].lock().unwrap();
        let mut list: Vec<_> = list.iter().filter(|r| !seen.contains(&r.0)).collect();
        list.sort_unstable();
        list.dedup();
        let (mut n, mut end) = (0, None);
        for &(at, len) in list {
            n += len + if end.is_none_or(|e| at > e + REQUEST) { REQUEST } else { 0 };
            end = Some(at + len);
        }
        n
    }
    fn saw(&self, of: usize, list: &[(u64, u64)]) {
        self.taken.fetch_add(self.cost(of, list), Relaxed);
        let (mut seen, mut lately) = (self.seen[of].lock().unwrap(), self.lately.lock().unwrap());
        for r in list {
            if seen.insert(r.0) && crate::together::part() {
                lately.seen.push((of, r.0));
            }
        }
    }
    /// A part of a read begins, or (again) does over: what it then had read isn't what it has (Engine::tries).
    pub fn tries(&self, again: bool) {
        let was = std::mem::take(&mut *self.lately.lock().unwrap());
        if again {
            was.seen.into_iter().for_each(|(of, at)| { self.seen[of].lock().unwrap().remove(&at); });
            // (Asked for twice is a join, whose next are read with it.)
            self.asked.lock().unwrap().retain(|a| !was.asked.iter().any(|(tags, ring)| a.tags == *tags && a.ring == *ring));
            self.taken.store(was.taken, Relaxed);
        }
        self.lately.lock().unwrap().taken = self.taken.load(Relaxed);
    }
    /// Whether it's what reaches a place that is itself in few of the list's pieces.
    fn is_small(&self, area: &Area) -> bool {
        area.ring && self.pieces_in(&Area { bbox: area.bbox, outline: area.outline.clone(), ring: false, bare: false }) <= PIECES_MOST
    }
    fn pieces_in(&self, area: &Area) -> usize {
        self.pieces.iter().filter(|(cell, ..)| cell.is_none_or(|c| area.tile(&c))).count()
    }
    /// About how many tiles an area has (counted, if they're few).
    fn tiles_in(&self, area: &Area) -> Res<usize> {
        let near = self.pieces_in(area);
        Ok(if near > PIECES_MOST { near * PIECE_TILES } else { self.tiles(area)?.len() })
    }
    /// Where a row was read from (#1461), by its tile's `at`: its tile, "zoom/column/row", if
    /// its list has been read (a box's read reads them all); else its block, "tiles@N" or
    /// "kinds@N" (the copy's), where it starts in its pack. None: not said (a record made here).
    pub fn place_of(&self, at: u64) -> Option<String> {
        if at == 0 {
            return None;
        }
        // (Rows come a block at a time: the last block's, again. Not a "tiles@N", which may be
        // its tile's once more lists are read.)
        thread_local!(static LAST: std::cell::RefCell<(u64, String)> = const { std::cell::RefCell::new((0, String::new())) });
        if let Some(p) = LAST.with_borrow(|l| (l.0 == at).then(|| l.1.clone())) {
            return Some(p);
        }
        let p = self.place_at(at);
        if !p.starts_with("tiles@") {
            LAST.with_borrow_mut(|l| *l = (at, p.clone()));
        }
        Some(p)
    }
    fn place_at(&self, at: u64) -> String {
        if at & lastedit::COPY != 0 {
            return format!("kinds@{}", at & !lastedit::COPY);
        }
        let lists = self.lists.lock().unwrap();
        let mut places = self.places.lock().unwrap();
        if places.0 != lists.len() {
            let mut all: Vec<(u64, u64, [i64; 3])> = lists.values().flat_map(|l| l.iter().map(|t| (t.offset, t.offset + t.head + t.way_names + t.parts.iter().flatten().map(|p| p.n).sum::<u64>() + t.big, t.cell))).collect();
            all.sort_unstable();
            *places = (lists.len(), all);
        }
        let i = places.1.partition_point(|p| p.0 <= at);
        match i.checked_sub(1).map(|i| places.1[i]).filter(|p| at < p.1) {
            Some((_, _, [z, x, y])) => format!("{z}/{x}/{y}"),
            None => format!("tiles@{at}"),
        }
    }
    /// Whether all of a box is sure to be in the area.
    pub fn all_in(&self, area: &Area, b: &[f64; 4]) -> bool {
        let a = &area.bbox;
        b[0] >= a[0] && b[1] >= a[1] && b[2] <= a[2] && b[3] <= a[3] && area.outline.as_ref().is_none_or(|o| o.holds(b))
    }
    /// What few.rs is to read for these tags in an area, a little at a time; None: all at once,
    /// as query does (a small area, a region's cut with no tag or no copy, or an order the build doesn't say).
    pub fn few(&self, tags: &[Tag], area: &Area, by: Option<By>, dates: &Option<Dates>) -> Res<Option<(VecDeque<Left>, Vec<u64>)>> {
        if self.region.is_some() && (tags.is_empty() || self.kinds.is_none()) || area.ring || by.is_some() && tags.is_empty() {
            return Ok(None);
        }
        let list = |l: Vec<Left>| Ok(Some((VecDeque::from(l), Vec::new())));
        if !tags.is_empty() {
            if self.kinds.is_none() || by.is_none() && self.tiles_in(area)? <= TILES_MOST {
                return Ok(None);
            }
            let root = self.kinds_root()?;
            let has = |t: &&Tag| root.has_all(t, &self.themes, &self.kind_keys);
            let one = tags.iter().filter(has).find(|t| matches!(t.want, Want::Is(_))).or_else(|| tags.iter().find(has));
            let anywhere = self.anywhere(area);
            // (The complete index: all there are of each, the fewest's blocks, and no more.)
            if self.tagix().is_some() && dates.is_none() && by.is_none() && anywhere && (tags.len() > 1 || one.is_none()) {
                let best = self.tagix_lists(&tags.iter().collect::<Vec<_>>())?.into_iter().min_by_key(Vec::len).unwrap_or_default();
                return list(vec![Left::Tix(best.into())]);
            }
            if let (Some(ix), true, None) = (&self.tags, anywhere && (tags.len() > 1 || one.is_none()), by) {
                let index = self.index_root(ix)?;
                let read = |s: &[(u64, u64)]| self.unpacked_of("tags", &ix.parts, s);
                let mut best: Option<Vec<u64>> = None;
                for b in index.blocks(&tags.iter().collect::<Vec<_>>(), false, read)?.into_iter().flatten() {
                    best = best.filter(|had| had.len() <= b.len()).or(Some(b));
                }
                if let Some(b) = best {
                    return list(vec![Left::Blocks(b.into())]);
                }
                // (Not all of any's: those there are, and only if they're too few, the rest.)
                if one.is_none() {
                    let some = index.blocks(&[&tags[0]], true, read)?.remove(0).unwrap_or_default();
                    return list(vec![Left::Blocks(some.into()), Left::Whole]);
                }
            }
            // (Everywhere's, by a tag of few kinds or none: the index's blocks, by their dates.)
            if let (Some(ix), true, None, Some(By::Edited)) = (&self.tags, anywhere && self.edits.says_days(), one, by) {
                let index = self.index_root(ix)?;
                let read = |s: &[(u64, u64)]| self.unpacked_of("tags", &ix.parts, s);
                let all = index.blocks(&tags.iter().collect::<Vec<_>>(), false, read)?;
                let Some(best) = all.into_iter().flatten().min_by_key(|b| b.len()) else { return Ok(None) };
                let at = self.dated_at(self.indexed(&[&best])?.remove(0), dates)?;
                return list(at.into_iter().map(|b| Left::Ref(kinds::Ref::block(b))).collect());
            }
            match one {
                Some(t) if by.is_none_or(|by| root.says(by) || by == By::Edited && self.edits.says_days()) => {
                    let (refs, kinds) = self.refs(root, &[(t, tags)], area, dates.is_some() || by == Some(By::Edited))?.remove(0);
                    let refs = self.dated(vec![refs], dates)?.remove(0);
                    return Ok(Some((refs.into_iter().map(Left::Ref).collect(), kinds)));
                }
                _ if by.is_some() || anywhere => return Ok(None),
                _ => {}
            }
        }
        // (No tag, and many pieces of the tiles' list: those read as they're come to, the smallest
        // cells first, not all of them first: the planet's are 16 MB, for a limit of a row.)
        if tags.is_empty() {
            let mut places = self.piece_places(area);
            if places.len() > PIECES_LAZY {
                let width = |i: &usize| self.pieces[*i].0.map_or(f64::INFINITY, |c| c[2] - c[0]);
                places.sort_by(|a, b| width(a).total_cmp(&width(b)));
                return list(vec![Left::Pieces(places.into())]);
            }
        }
        let mut tiles = self.tiles(area)?;
        if !tags.is_empty() {
            let Some(needs) = self.needs(&tiles, &[tags])?.remove(0) else { return Ok(None) };
            let mut needs = needs.into_iter();
            tiles.retain(|_| needs.next() != Some(0));
        }
        if tiles.len() < 2 {
            return Ok(None);
        }
        self.sort_tiles(area, &mut tiles);
        list(tiles.into_iter().map(|t| Left::Tile(Box::new(t))).collect())
    }
    /// (The deepest first, whose features are the everyday ones: a shallow tile's are a sea's
    /// ferries and cables. The smallest of those with some rows; the tiniest last.)
    pub fn sort_tiles(&self, area: &Area, tiles: &mut [TileAt]) {
        tiles.sort_by_cached_key(|t| {
            let n = t.end() - t.offset;
            (!self.all_in(area, &t.bbox), ((t.bbox[2] - t.bbox[0]) * 1e5) as i64, n < SOME_ROWS, n)
        });
    }
    /// The tiles of these pieces of the list (piece_places'), of an area, as tiles() has them.
    pub fn piece_tiles(&self, places: &[usize], area: &Area) -> Res<Vec<TileAt>> {
        let region = self.region.as_ref().map(|r| &r.bbox);
        let pieces: Vec<&(Option<[f64; 4]>, u64, u64)> = places.iter().map(|&i| &self.pieces[i]).collect();
        let mut lists = self.lists.lock().unwrap();
        self.read_lists(None, &mut lists, &pieces)?;
        let had = self.region.as_ref().and_then(|r| r.tiles.as_ref());
        Ok(pieces.iter().flat_map(|p| lists[&p.1].iter()).filter(|t| area.tile(&t.bbox) && had.is_none_or(|h| h.contains(&t.offset)) && region.is_none_or(|r| meets(&t.bbox, r))).cloned().collect())
    }

    /// Of each list of tags, the rows by the tag index: the by-kind copy's blocks with the tag
    /// that's in fewest, if it has all of one's and they're at most this many bytes; else None.
    fn by_index(&self, each: &[&[Tag]], area: &Area, points: &[f64; 4], most: u64, dates: &Option<Dates>) -> Res<Vec<Option<Vec<Row>>>> {
        if self.tagix().is_some() && dates.is_none() {
            // (A tag the by-kind copy has all of: its index finds it in fewer bytes, its blocks
            // being of a kind. On Ontario, cuisine=pizza: 1.6 MB, against 5.9 by the tiles'.)
            let held: Vec<bool> = match (&self.tags, self.kinds.is_some()) {
                (Some(ix), true) => {
                    let root = self.index_root(ix)?;
                    // (A folded value: if its index's hashes are of them folded.)
                    each.iter().map(|tags| tags.iter().any(|t| root.has_all(t) && (root.folded || !matches!(t.want, Want::Folded(_))))).collect()
                }
                _ => vec![false; each.len()],
            };
            let (copy, tiles): (Vec<usize>, Vec<usize>) = (0..each.len()).partition(|&i| held[i]);
            let mut out = vec![None; each.len()];
            for (list, rows) in [(&copy, self.by_copy_index(&copy.iter().map(|&i| each[i]).collect::<Vec<_>>(), area, points, most, dates)?), (&tiles, self.by_tagix(&tiles.iter().map(|&i| each[i]).collect::<Vec<_>>(), area, points, most)?)] {
                list.iter().zip(rows).for_each(|(&i, r)| out[i] = r);
            }
            return Ok(out);
        }
        self.by_copy_index(each, area, points, most, dates)
    }
    /// by_index's, by the by-kind copy's own tag index.
    fn by_copy_index(&self, each: &[&[Tag]], area: &Area, points: &[f64; 4], most: u64, dates: &Option<Dates>) -> Res<Vec<Option<Vec<Row>>>> {
        let mut out = vec![None; each.len()];
        let Some(ix) = self.tags.as_ref().filter(|_| self.kinds.is_some() && each.iter().any(|t| !t.is_empty())) else { return Ok(out) };
        if most < ix.root * 3 / 2 && !self.tags_root.has() {
            return Ok(out); // (Its root alone is most of it.)
        }
        let all: Vec<&Tag> = each.iter().copied().flatten().collect();
        let mut found = self.index_root(ix)?.blocks(&all, false, |list| self.unpacked_of("tags", &ix.parts, list))?.into_iter();
        // (Before their pages are read: about what a block is.)
        let best: Vec<(usize, Vec<u64>)> = each.iter().enumerate().filter_map(|(i, tags)| Some((i, found.by_ref().take(tags.len()).flatten().min_by_key(Vec::len)?))).filter(|(_, b)| (b.len() as u64).saturating_mul(BLOCK_BYTES) <= most).collect();
        let rows = self.by_blocks(&best.iter().map(|(i, b)| (&b[..], each[*i])).collect::<Vec<_>>(), area, points, most, dates)?;
        best.iter().zip(rows).for_each(|((i, _), rows)| out[*i] = rows);
        Ok(out)
    }
    /// By another tag than the one whose every record the copy has, if that's less than what's to
    /// be read of the copy so far (most): the index then has all there are of it, whatever else
    /// has the tag. (had: what it found when it was asked at a level above, if it was.)
    #[allow(clippy::too_many_arguments)]
    fn by_rarer(&self, had: &mut Option<Rarer>, by: &Tag, tags: &[Tag], area: &Area, points: &[f64; 4], dates: &Option<Dates>, most: u64) -> Res<Option<Vec<Row>>> {
        if self.tagix().is_some() && dates.is_none() {
            if had.is_none() {
                let best = self.tagix_lists(&tags.iter().filter(|t| *t != by).collect::<Vec<_>>())?.into_iter().min_by_key(Vec::len).unwrap_or_default();
                // (Of a big place, not where they are: its tiles' list alone may be more than the copy's.)
                *had = Some(Rarer::Blocks(self.near(&best, area)?));
            }
            let Some(Rarer::Blocks(best)) = had else { return Ok(None) };
            return if self.tix_cost(best, most)? < most { Ok(Some(self.tix_rows(best, tags, area, points)?)) } else { Ok(None) };
        }
        if had.is_some() {
            return Ok(None);
        }
        *had = Some(Rarer::Asked);
        let Some(ix) = &self.tags else { return Ok(None) };
        let root = self.index_root(ix)?;
        let others: Vec<&Tag> = tags.iter().filter(|t| *t != by).collect();
        let mut found = root.blocks(&[&[by], &others[..]].concat(), true, |list| self.unpacked_of("tags", &ix.parts, list))?.into_iter();
        let Some(all) = found.next().flatten() else { return Ok(None) };
        let best = found.flatten().min_by_key(Vec::len).filter(|b| b.len() * 4 < all.len());
        best.map_or(Ok(None), |b| Ok(self.by_blocks(&[(&b, tags)], area, points, u64::MAX, dates)?.remove(0)))
    }
    /// A big area's rows, by a tag the copy hasn't as a kind (brand=…): by whichever reads less, the
    /// tiles' blocks with it there, or the copy's anywhere (its index doesn't say where they are).
    /// None: its tiles are less (#1451), or it's more than `up_to` (#1566).
    fn by_least(&self, tags: &[Tag], area: &Area, points: &[f64; 4], up_to: u64) -> Res<Option<Vec<Row>>> {
        let tiles = self.tiles(area)?;
        // (What the tiles would take: if only their heads say, they alone are as much as a
        // country's worth of an index, so not read unless it's more than them.)
        let whole = || Ok::<u64, String>(self.cost(TILES, &self.parts_wanted(&tiles, &[tags], area)?.remove(0).concat()));
        let by_heads = self.needs(&tiles, &[tags])?[0].is_none();
        let mut most = if by_heads { self.cost(TILES, &tiles.iter().map(|t| (t.offset, t.head)).collect::<Vec<_>>()) } else { whole()? };
        // (To ask the indexes is a megabyte or two: not worth it to save less.)
        if most < if by_heads { INDEX_WORTH / 4 } else { INDEX_WORTH } {
            return Ok(None);
        }
        let of: Vec<&Tag> = tags.iter().collect();
        let within = self.tile_blocks(&tiles)?;
        let there = in_all(self.tagix_lists_in(&of, Some(&within))?).unwrap_or_default();
        let by_tiles = self.tix_cost(&there, u64::MAX)?;
        // (The copy's index too, whose root's a megabyte, if there's as much to save.)
        let had = if by_heads { by_tiles } else { by_tiles.min(most) };
        let mut copy = None;
        if let Some(ix) = self.tags.as_ref().filter(|_| self.kinds.is_some() && had > if self.tags_root.has() { INDEX_WORTH / 4 } else { INDEX_WORTH }) {
            let root = self.index_root(ix)?;
            let held: Vec<&Tag> = of.iter().copied().filter(|t| root.has_all(t) && (root.folded || !matches!(t.want, Want::Folded(_)))).collect();
            let best = root.blocks(&held, false, |list| self.unpacked_of("tags", &ix.parts, list))?;
            let best = in_all(best.into_iter().flatten().collect());
            if let Some(best) = best.filter(|b| b.len() as u64 * BLOCK_BYTES < had) {
                let at = self.indexed(&[&best])?.remove(0);
                copy = Some((self.cost(COPY, &at.iter().map(|b| b.0).collect::<Vec<_>>()), best)).filter(|c| c.0 < had);
            }
        }
        let least = copy.as_ref().map_or(by_tiles, |c| c.0);
        if by_heads && least > most {
            most = whole()?;
        }
        if least > most.min(up_to) {
            return Ok(None);
        }
        match copy {
            Some((_, best)) => Ok(self.by_blocks(&[(&best, tags)], area, points, u64::MAX, &None)?.remove(0)),
            None => Ok(Some(self.tix_rows(&there, tags, area, points)?)),
        }
    }
    /// What reading these of the tiles' blocks takes; or, if it's surely more than `most`, about
    /// that (their places in the index not read).
    fn tix_cost(&self, blocks: &[u32], most: u64) -> Res<u64> {
        let about = blocks.len() as u64 * TILE_BLOCK_BYTES;
        if about > most {
            return Ok(about);
        }
        Ok(self.cost(TILES, &self.tagix_at(blocks)?.iter().map(|b| (b.at, b.len)).collect::<Vec<_>>()))
    }
    /// The complete tag index (#877), if it's one to use: a region's cut's own (not one it
    /// has of the build's, whose blocks it hasn't all), of blocks that say where their huge
    /// shapes are (goblin-15).
    fn tagix(&self) -> Option<&TagParts> {
        self.tagix.as_ref().filter(|t| self.region.is_none() == !t.region && self.placed)
    }
    fn tagix_read(&self, spans: &[(u64, u64)]) -> Res<Vec<Vec<u8>>> {
        let ix = self.tagix().ok_or("this map's data has no complete tag index")?;
        self.saw(TAGIX, spans);
        self.unpacked_of("tagix", &ix.parts, spans)
    }
    fn tagix_root(&self) -> Res<&tagix::Root> {
        let ix = self.tagix().ok_or("this map's data has no complete tag index")?;
        self.tagix_root.get(|| tagix::Root::read(&self.tagix_read(&[(0, ix.root)])?.remove(0), ix.root))
    }
    /// How many features there are, anywhere, for each value of a key, or all as one (None), of
    /// those with a tag (None: of all, those without the key too, as a value of None): by the
    /// complete tag index alone (#1477). `any`: which values there are is all that's wanted, not
    /// how many of each. None: it can't say (a key of many values, whose hashes it has; a cut;
    /// or a build whose counts have some twice).
    pub fn counted(&self, tag: Option<&Tag>, key: Option<&str>, any: bool) -> Res<Option<Vec<(Option<String>, u64)>>> {
        let each = crate::latest::all(self.old.len() + 1, |i| if i == 0 { self.counted_all(tag, key, any) } else { self.old[i - 1].data()?.counted_all(tag, key, false) })?;
        let Some(mut gone) = each.into_iter().collect::<Option<Vec<_>>>() else { return Ok(None) };
        let mut all = gone.remove(0);
        // (Without those a layer replaces, as they were.)
        for gone in gone {
            let gone: HashMap<_, _> = gone.into_iter().collect();
            all.iter_mut().for_each(|(v, n)| *n = n.saturating_sub(gone.get(v).copied().unwrap_or(0)));
            all.retain(|v| v.1 > 0);
        }
        Ok(Some(all))
    }
    fn counted_all(&self, tag: Option<&Tag>, key: Option<&str>, any: bool) -> Res<Option<Vec<(Option<String>, u64)>>> {
        let Some(ix) = self.tagix().filter(|_| self.region.is_none()) else { return Ok(None) };
        let Some(name) = key.or(tag.map(|t| &*t.key)) else { return Ok(None) };
        let is = match tag.map(|t| &t.want) { None | Some(Want::Any) => None, Some(Want::Is(v)) => Some(v), _ => return Ok(None) };
        if tag.is_some_and(|t| t.key != name) || ix.features.is_none() && (!any || tag.is_none()) {
            return Ok(None);
        }
        let root = self.tagix_root()?;
        let page = match root.key_page_of(name) {
            Some(p) => tagix::key_page(&self.tagix_read(&[(root.key_pages[p].1, root.key_pages[p].2)])?.remove(0), ix.root)?,
            None => Vec::new(),
        };
        let had = page.iter().find(|k| k.name == name);
        if had.is_some_and(|k| !k.stored && (key.is_some() || is.is_some())) {
            return Ok(None);
        }
        let mut out = Vec::new();
        if let (Some(k), true) = (had, key.is_some() || is.is_some()) {
            let table = tagix::table(&self.tagix_read(&[k.table])?.remove(0), k)?;
            for (raw, (first, ..)) in self.tagix_read(&table.iter().map(|t| (t.1, t.2)).collect::<Vec<_>>())?.iter().zip(&table) {
                let values = tagix::chunk(raw, k, first)?.into_iter().filter(|e| is.is_none() || e.text.as_ref() == is);
                out.extend(values.map(|e| (e.text.filter(|_| key.is_some()), e.records)));
            }
        } else if let Some(k) = had {
            out.push((None, k.records));
        }
        if let (None, Some(all)) = (tag, ix.features) {
            out.push((None, all.saturating_sub(had.map_or(0, |k| k.records))));
        }
        out.retain(|v| v.1 > 0);
        Ok(Some(out))
    }
    /// Each tag's blocks of the tiles, by their numbers in the index: every one with a record
    /// that may have it, anywhere. (A value as the index has it: of a key with many, its
    /// hash's; folded, with those that fold the same, but for exact ones, which `=` is.)
    pub fn tagix_lists(&self, tags: &[&Tag]) -> Res<Vec<Vec<u32>>> {
        self.tagix_lists_in(tags, None)
    }
    /// The same, of blocks in these ranges of their numbers (None: all): a long list's runs
    /// that are all outside them not read.
    fn tagix_lists_in(&self, tags: &[&Tag], within: Option<&[(u32, u32)]>) -> Res<Vec<Vec<u32>>> {
        let root = self.tagix_root()?;
        let root_len = self.tagix().unwrap().root;
        // (Their keys' pages: a list's part's "~" key's too.)
        let parts_key = |t: &Tag| format!("{}~", t.key);
        let mut names: Vec<String> = tags.iter().map(|t| t.key.clone()).collect();
        names.extend(tags.iter().filter(|t| matches!(t.want, Want::Part(_))).map(|t| parts_key(t)));
        let pages: BTreeSet<usize> = names.iter().filter_map(|n| root.key_page_of(n)).collect();
        let spans: Vec<(u64, u64)> = pages.iter().map(|&p| (root.key_pages[p].1, root.key_pages[p].2)).collect();
        let mut keys: HashMap<String, tagix::Key> = HashMap::new();
        for raw in self.tagix_read(&spans)? {
            keys.extend(tagix::key_page(&raw, root_len)?.into_iter().filter(|k| names.contains(&k.name)).map(|k| (k.name.clone(), k)));
        }
        // (What each reads: its key's own list, or a value's. A key it hasn't: none, anywhere.)
        enum Step<'a> { Own(&'a tagix::Key), Value(&'a tagix::Key, &'a str), None }
        let steps: Vec<Step> = tags.iter().map(|t| match &t.want {
            Want::Is(v) | Want::Folded(v) => keys.get(&t.key).map_or(Step::None, |k| Step::Value(k, v)),
            Want::Part(v) => match keys.get(&parts_key(t)) {
                Some(k) => Step::Value(k, v),
                None => keys.get(&t.key).map_or(Step::None, Step::Own),
            },
            Want::Any => keys.get(&t.key).map_or(Step::None, Step::Own),
        }).collect();
        let mut out: Vec<Vec<u32>> = vec![Vec::new(); tags.len()];
        let first: Vec<(usize, (u64, u64))> = steps.iter().enumerate().filter_map(|(i, s)| match s {
            Step::Own(k) => Some((i, k.own)),
            Step::Value(k, _) => Some((i, k.table)),
            Step::None => None,
        }).collect();
        let got = self.tagix_read(&first.iter().map(|f| f.1).collect::<Vec<_>>())?;
        // (Their chunks: each a value may be in, and its table's first.)
        let mut chunks: Vec<(usize, tagix::First, (u64, u64))> = Vec::new();
        for ((i, _), raw) in first.iter().zip(got) {
            match &steps[*i] {
                Step::Own(_) => out[*i] = tagix::own_list(&raw)?,
                Step::Value(k, v) => {
                    let t = tagix::table(&raw, k)?;
                    chunks.extend(tagix::chunks_for(&t, k, v).into_iter().map(|c| (*i, t[c].0.clone(), (t[c].1, t[c].2))));
                }
                Step::None => {}
            }
        }
        let got = self.tagix_read(&chunks.iter().map(|c| c.2).collect::<Vec<_>>())?;
        let mut longs: Vec<(usize, (u64, u64))> = Vec::new();
        for ((i, first, _), raw) in chunks.iter().zip(got) {
            let Step::Value(k, v) = &steps[*i] else { continue };
            let entries = tagix::chunk(&raw, k, first)?;
            // (A value kept itself: it, exactly, as `=` asks; folded, those that fold the same.)
            let exact = !matches!(tags[*i].want, Want::Folded(_));
            for e in tagix::matching(&entries, k, v).into_iter().filter(|e| !exact || e.text.as_deref().is_none_or(|t| t == *v)) {
                match &e.list {
                    tagix::List::Blocks(b) => out[*i].extend(b),
                    tagix::List::Long(at, n) => longs.push((*i, (k.longs.0 + at, *n))),
                }
            }
        }
        if !longs.is_empty() {
            let got = self.tagix_read(&longs.iter().map(|l| l.1).collect::<Vec<_>>())?;
            let mut runs: Vec<(usize, u32, (u64, u64))> = Vec::new();
            for ((i, (at, n)), raw) in longs.iter().zip(got) {
                let all = tagix::runs(&raw, at + n)?;
                // (A run's blocks: from its first to before the next's.)
                let ends: Vec<u32> = all.iter().skip(1).map(|r| r.0).chain([u32::MAX]).collect();
                runs.extend(all.into_iter().zip(ends).filter(|((f, ..), end)| within.is_none_or(|w| meets_any(w, *f, *end))).map(|((f, a, n), _)| (*i, f, (a, n))));
            }
            let got = self.tagix_read(&runs.iter().map(|r| r.2).collect::<Vec<_>>())?;
            for ((i, f, _), raw) in runs.iter().zip(got) {
                out[*i].extend(tagix::run_blocks(&raw, *f)?);
            }
        }
        for l in &mut out {
            l.sort_unstable();
            l.dedup();
            if let Some(w) = within {
                l.retain(|&b| in_ranges(w, b));
            }
        }
        Ok(out)
    }
    /// The block numbers of the area's tiles, as ranges (from, to before), if it's one whose
    /// tiles are few to list; None: all of them may be. (Read from the block pages its tiles'
    /// places in the pack are on: the index's blocks are in the pack's order.)
    fn area_blocks(&self, area: &Area) -> Res<Option<Vec<(u32, u32)>>> {
        if self.anywhere(area) || self.pieces_in(area) > PIECES_MOST {
            return Ok(None);
        }
        Ok(Some(self.tile_blocks(&self.tiles(area)?)?))
    }
    /// The same, of these tiles.
    fn tile_blocks(&self, tiles: &[TileAt]) -> Res<Vec<(u32, u32)>> {
        let root = self.tagix_root()?;
        let mut spans: Vec<(u64, u64)> = tiles.iter().map(|t| (t.offset, t.end())).collect();
        spans.sort_unstable();
        let pages: BTreeSet<usize> = spans.iter().flat_map(|&(a, e)| root.pages_between(a, e)).collect();
        let pages: Vec<usize> = pages.into_iter().collect();
        let got = self.tagix_read(&pages.iter().map(|&p| root.block_pages[p]).collect::<Vec<_>>())?;
        let mut ranges: Vec<(u32, u32)> = Vec::new();
        for (p, raw) in pages.iter().zip(got) {
            for (j, b) in tagix::block_page(&raw)?.into_iter().enumerate() {
                if spans[..spans.partition_point(|s| s.0 <= b.at)].last().is_some_and(|s| b.at < s.1) {
                    let n = (*p as u64 * root.block_page) as u32 + j as u32;
                    match ranges.last_mut() {
                        Some(r) if r.1 == n => r.1 = n + 1,
                        _ => ranges.push((n, n + 1)),
                    }
                }
            }
        }
        Ok(ranges)
    }
    /// Of these blocks, those whose tiles may be in the area, if it's one whose tiles are few
    /// to list: else them all. (A block's place in the index doesn't say where it is.)
    fn near(&self, blocks: &[u32], area: &Area) -> Res<Vec<u32>> {
        Ok(match self.area_blocks(area)? {
            Some(w) => blocks.iter().copied().filter(|&b| in_ranges(&w, b)).collect(),
            None => blocks.to_vec(),
        })
    }
    /// Where these blocks are (by their numbers, in order), by the index's block pages.
    fn tagix_at(&self, blocks: &[u32]) -> Res<Vec<tagix::BlockAt>> {
        let root = self.tagix_root()?;
        let pages: BTreeSet<usize> = blocks.iter().map(|&b| root.block_page_of(b).0).collect();
        let pages: Vec<usize> = pages.into_iter().collect();
        let got = self.tagix_read(&pages.iter().map(|&p| root.block_pages[p]).collect::<Vec<_>>())?;
        let read: HashMap<usize, Vec<tagix::BlockAt>> = pages.iter().copied().zip(got.iter().map(|raw| tagix::block_page(raw)).collect::<Result<Vec<_>, _>>()?).collect();
        blocks.iter().map(|&b| {
            let (p, first) = root.block_page_of(b);
            read.get(&p).and_then(|l| l.get((b - first) as usize)).copied().ok_or_else(|| format!("the tag index: no block {b}"))
        }).collect()
    }
    /// The rows of these blocks of the tiles (by their numbers in the index) with the tags, once each.
    pub fn tix_rows(&self, blocks: &[u32], tags: &[Tag], area: &Area, points: &[f64; 4]) -> Res<Vec<Row>> {
        let at = self.tagix_at(blocks)?;
        let ranges: Vec<(u64, u64)> = at.iter().map(|b| (b.at, b.len)).collect();
        self.saw(TILES, &ranges);
        let mut rows = Vec::new();
        for some in together((0..at.len()).collect(), |&i| at[i].len) {
            let raws = self.unpacked(&some.iter().map(|&i| ranges[i]).collect::<Vec<_>>())?;
            let got: Vec<Vec<Row>> = some.par_iter().zip(raws).map(|(&i, raw)| {
                let b = &at[i];
                let src = if b.part == 0 { 0 } else { lastedit::of_tile(b.tile, (b.part - 1) as u32) };
                Ok(rows_of(&raw, (src, b.at), tags, &self.bigs_in(&raw)?, &area.bbox, points, area.bare, &self.hide))
            }).collect::<Res<_>>()?;
            rows.extend(got.into_iter().flatten());
        }
        Ok(once(rows.into_iter()))
    }
    /// Of each list of tags, the rows by the complete tag index: the tiles' blocks with the tag
    /// that's in fewest, if they're at most `most` bytes; else None.
    fn by_tagix(&self, each: &[&[Tag]], area: &Area, points: &[f64; 4], most: u64) -> Res<Vec<Option<Vec<Row>>>> {
        let mut out = vec![None; each.len()];
        let all: Vec<&Tag> = each.iter().copied().flatten().collect();
        if all.is_empty() {
            return Ok(out);
        }
        let within = self.area_blocks(area)?;
        let mut found = self.tagix_lists_in(&all, within.as_deref())?.into_iter();
        for (i, tags) in each.iter().enumerate() {
            let Some(best) = found.by_ref().take(tags.len()).min_by_key(Vec::len) else { continue };
            // (Before their places are read: about what a block is.)
            if (best.len() as u64).saturating_mul(TILE_BLOCK_BYTES) > most.saturating_mul(2) {
                continue;
            }
            if self.tagix_at(&best)?.iter().map(|b| b.len).sum::<u64>() <= most {
                out[i] = Some(self.tix_rows(&best, tags, area, points)?);
            }
        }
        Ok(out)
    }
    /// Of each (blocks by their numbers in the tag index, and tags), the rows. None: they're more bytes than `most`.
    fn by_blocks(&self, each: &[(&[u64], &[Tag])], area: &Area, points: &[f64; 4], most: u64, dates: &Option<Dates>) -> Res<Vec<Option<Vec<Row>>>> {
        let mut out = vec![None; each.len()];
        let at = self.indexed(&each.iter().map(|e| e.0).collect::<Vec<_>>())?;
        let mut go = Vec::new();
        for (i, at) in at.into_iter().enumerate() {
            if at.iter().map(|b| b.0.1).sum::<u64>() <= most {
                go.push((i, self.dated_at(at, dates)?));
            }
        }
        for some in together(go, |g| g.1.iter().map(|b| b.0.1).sum()) {
            let found = self.blocks_rows(&some.iter().map(|(i, at)| (at.iter().map(|b| (b.0, &b.1)).collect(), each[*i].1)).collect::<Vec<_>>(), area, points)?;
            some.iter().zip(found).for_each(|((i, _), rows)| out[*i] = Some(once_of(rows)));
        }
        Ok(out)
    }

    /// Of each list of tags, each tile's parts that may have them, as theme bits, by the head
    /// columns; None: they can't say.
    fn needs(&self, tiles: &[TileAt], each: &[&[Tag]]) -> Res<Vec<Option<Vec<u64>>>> {
        let Some(c) = &self.columns else { return Ok(vec![None; each.len()]) };
        let mut all = self.needs.lock().unwrap();
        // (Taken out, and put back as the last asked for.)
        let mut had: Vec<HashMap<u64, u64>> = each.iter().map(|&tags| all.iter().position(|n| n.0 == tags).map(|at| all.remove(at).1).unwrap_or_default()).collect();
        let of: Vec<usize> = (0..each.len()).filter(|&i| !each[i].is_empty() && tiles.iter().any(|t| !had[i].contains_key(&t.i))).collect();
        let new: Vec<u64> = tiles.iter().map(|t| t.i).filter(|t| of.iter().any(|&i| !had[i].contains_key(t))).collect();
        let mut says = vec![true; each.len()];
        if !of.is_empty() {
            let read = |w: &[Read]| self.host.read_all(w)?.iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect();
            let found = c.needs(&new, &of.iter().map(|&i| each[i]).collect::<Vec<_>>(), read, |l| self.unpacked_of("columns", &c.parts, l))?;
            for (&i, needs) in of.iter().zip(found) {
                match needs {
                    Some(needs) => had[i].extend(new.iter().copied().zip(needs)),
                    None => says[i] = false,
                }
            }
        }
        let out = (0..each.len()).map(|i| says[i].then(|| tiles.iter().map(|t| if each[i].is_empty() { u64::MAX } else { had[i][&t.i] }).collect())).collect();
        all.extend(each.iter().zip(had).filter(|h| !h.1.is_empty()).map(|(tags, had)| (tags.to_vec(), had)));
        let more = all.len().saturating_sub(ASKED_KEPT.max(each.len()));
        all.drain(..more);
        Ok(out)
    }
    /// Of each list of tags, where each tile's parts that may have what's wanted are.
    fn parts_wanted(&self, tiles: &[TileAt], each: &[&[Tag]], area: &Area) -> Res<Vec<Vec<Vec<(u64, u64)>>>> {
        Ok(self.parts_wanted_of(tiles, each, area)?.0)
    }
    /// And those to be read now: their themes' dictionaries read with them (#1514).
    fn parts_to_read(&self, tiles: &[TileAt], each: &[&[Tag]], area: &Area) -> Res<Vec<Vec<Vec<(u64, u64)>>>> {
        let (parts, themes) = self.parts_wanted_of(tiles, each, area)?;
        for (th, name) in self.themes.iter().enumerate() {
            if themes >> th & 1 != 0 {
                self.dicts_next(name);
            }
        }
        Ok(parts)
    }
    /// Which parts, and the themes they're of, as bits.
    #[allow(clippy::type_complexity)]
    fn parts_wanted_of(&self, tiles: &[TileAt], each: &[&[Tag]], area: &Area) -> Res<(Vec<Vec<Vec<(u64, u64)>>>, u64)> {
        let needs = self.needs(tiles, each)?;
        // (Those the columns can't say: by the tiles' heads.)
        let heads = if needs.iter().all(Option::is_some) { Vec::new() } else {
            self.dicts_next("heads");
            self.unpacked(&tiles.iter().map(|t| (t.offset, t.head)).collect::<Vec<_>>())?
        };
        let points = self.points_of(&area.bbox);
        needs.into_iter().zip(each).map(|(needs, tags)| {
            let needs = match needs {
                Some(needs) => needs,
                None => {
                    // (A key whose value a head left out: maybe.)
                    let may = |p: &Probe| tags.iter().all(|t| match p.0.get(&S(Cow::Borrowed(&t.key))) {
                        Some(v) => t.fits(&v.0),
                        None => p.1.iter().any(|k| k.0 == t.key),
                    });
                    heads.par_iter().map(|raw| Ok(parse::<Head>("a tile's head", raw)?.probes.iter().filter(|p| may(p)).fold(0, |m, p| m | p.3))).collect::<Res<_>>()?
                }
            };
            let (mut all, mut out) = (0u64, Vec::new());
            for (t, need) in tiles.iter().zip(needs) {
                let (w, themes) = if need == 0 { (Vec::new(), 0) } else { t.wanted_of(need, area, &points) };
                all |= themes;
                out.push(w);
            }
            Ok((out, all))
        }).collect::<Res<Vec<_>>>().map(|l| { let all = l.iter().fold(0, |a, x| a | x.1); (l.into_iter().map(|x| x.0).collect(), all) })
    }
    /// A dictionary (by what it's of) that the next read of the packs may need.
    fn dicts_next(&self, of: &str) {
        if let Some(&id) = self.dict_ids.get(of) {
            self.dicts_next.lock().unwrap().push(id);
        }
    }
    /// A block's huge shapes, as it says itself (tiledec.rs HUGE).
    fn bigs_in(&self, raw: &[u8]) -> Res<Bigs> {
        let mut out: HashMap<(u8, i64), Vec<Big>> = HashMap::new();
        for h in tiledec::huge_in(raw).ok_or("a block's huge shapes: not said as they should be")? {
            let to = out.entry((h.t, h.id)).or_default();
            // (One a region's cut hasn't: none.)
            if !self.left(h.t, h.id) {
                to.push(Big { kind: if h.outline { b'o' } else { b'g' }, at: h.at, len: h.len, list: h.list });
                to.extend(h.coarse.map(|(at, len)| Big { kind: b'c', at, len, list: 0 }));
            }
        }
        Ok(out.into_iter().map(|(k, v)| (k, Arc::new(v))).collect())
    }
    /// Each tile's huge shapes, of a build whose blocks don't say (goblin-14): by the columns, else its head.
    fn huge_of(&self, tiles: &[TileAt]) -> Res<Vec<Arc<Bigs>>> {
        let mut had = self.huge.lock().unwrap();
        let new: Vec<&TileAt> = tiles.iter().filter(|t| t.big > 0 && !had.contains_key(&t.offset)).collect();
        if !new.is_empty() {
            let lists: Vec<Vec<columns::Huge>> = match &self.columns {
                Some(c) => {
                    let of: Vec<u64> = new.iter().map(|t| t.i).collect();
                    let read = |w: &[Read]| self.host.read_all(w)?.iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect();
                    let mut all = HashMap::new();
                    for raw in self.unpacked_of("columns", &c.parts, &c.huge_blocks(&of, read)?)? {
                        columns::huge(&raw, &mut all)?;
                    }
                    of.iter().map(|i| all.remove(i).unwrap_or_default()).collect()
                }
                None => {
                    let heads = self.unpacked(&new.iter().map(|t| (t.offset, t.head)).collect::<Vec<_>>())?;
                    heads.par_iter().map(|raw| parse::<Head>("a tile's head", raw)?.big.map_or(Ok(Vec::new()), |b| columns::shapes(b.get().as_bytes()))).collect::<Res<_>>()?
                }
            };
            let made: Vec<_> = new.iter().zip(lists).map(|(t, l)| (t.offset, Arc::new(self.bigs(t, l)))).collect();
            had.extend(made);
        }
        Ok(tiles.iter().map(|t| if t.big > 0 { had[&t.offset].clone() } else { Arc::default() }).collect())
    }
    /// Of each list of tags, each tile's rows.
    fn in_tiles(&self, tiles: &[TileAt], each: &[&[Tag]], area: &Area, points: &[f64; 4]) -> Res<Vec<Vec<Vec<Row>>>> {
        let mut out = vec![vec![Vec::new(); tiles.len()]; each.len()];
        let mut parts: Vec<_> = self.parts_to_read(tiles, each, area)?.into_iter().enumerate().collect();
        // (Of tiles but the squares' own: what reaches them, no more.)
        let all: Vec<Vec<(u64, u64)>> = (0..tiles.len()).map(|i| parts.iter().flat_map(|p| &p.1[i]).copied().collect::<BTreeSet<_>>().into_iter().collect()).collect();
        let reached = self.reached(area, tiles, &all)?;
        if let Some(r) = &reached {
            parts.iter_mut().for_each(|p| p.1.iter_mut().zip(tiles).for_each(|(w, t)| w.retain(|b| r.wants(t, b.0))));
        }
        for some in together(parts, |p| p.1.iter().flatten().map(|r| r.1).sum()) {
            // (A part that more than one may be in: read once.)
            let all = (0..tiles.len()).map(|i| some.iter().flat_map(|p| &p.1[i]).copied().collect::<BTreeSet<_>>().into_iter().collect()).collect::<Vec<Vec<_>>>();
            let read = self.parts_read(tiles, &all)?;
            for (n, parts) in &some {
                let rows: Vec<(usize, Vec<Row>)> = read.par_iter().filter(|(i, _, _, _, at)| some.len() == 1 || parts[*i].iter().any(|p| p.0 == *at)).map(|(i, bigs, raw, src, at)| {
                    let mut rows = rows_of(raw, (*src, *at), each[*n], bigs, &area.bbox, points, area.bare, &self.hide);
                    if let Some(r) = &reached {
                        r.of(&tiles[*i], *at, &mut rows);
                    }
                    Ok((*i, rows))
                }).collect::<Res<_>>()?;
                rows.into_iter().for_each(|(i, r)| out[*n][i].extend(r));
            }
        }
        Ok(out)
    }
    /// Of these tiles, the parts that may have what's wanted: which tile's, its huge shapes, its
    /// bytes, its metadata's block (lastedit.rs), and where it starts.
    pub fn parts_of(&self, tiles: &[TileAt], tags: &[Tag], area: &Area) -> Res<Vec<PartRead>> {
        self.parts_read(tiles, &self.parts_to_read(tiles, &[tags], area)?.remove(0))
    }
    fn parts_read(&self, tiles: &[TileAt], parts: &[Vec<(u64, u64)>]) -> Res<Vec<PartRead>> {
        let each: Vec<(usize, (u64, u64))> = parts.iter().enumerate().flat_map(|(i, w)| w.iter().map(move |&p| (i, p))).collect();
        let of: Vec<usize> = (0..tiles.len()).filter(|&i| !parts[i].is_empty() && !self.placed).collect();
        let bigs: HashMap<usize, Arc<Bigs>> = of.iter().copied().zip(self.huge_of(&of.iter().map(|&i| tiles[i].clone()).collect::<Vec<_>>())?).collect();
        let list: Vec<(u64, u64)> = each.iter().map(|e| e.1).collect();
        self.saw(TILES, &list);
        let got = self.unpacked(&list)?;
        each.iter().zip(got).map(|(&(i, (at, _)), raw)| {
            let bigs = if self.placed { Arc::new(self.bigs_in(&raw)?) } else { bigs[&i].clone() };
            Ok((i, bigs, raw, tiles[i].src_of(at), at))
        }).collect()
    }
    /// The same parts, read together, but still packed.
    pub fn parts_packed(&self, tiles: &[TileAt], tags: &[Tag], area: &Area) -> Res<VecDeque<Packed>> {
        let parts = self.parts_to_read(tiles, &[tags], area)?.remove(0);
        let list: Vec<(u64, u64)> = parts.iter().flatten().copied().collect();
        self.saw(TILES, &list);
        let of = parts.iter().enumerate().flat_map(|(i, w)| w.iter().map(move |p| (i, p.0)));
        Ok(of.zip(self.packed_of("tiles", &self.starts, &list)?).map(|((tile, at), bytes)| Packed { tile, src: tiles[tile].src_of(at), at, bytes }).collect())
    }
    /// Some of them, unpacked: as parts_of, of the tiles from this one on.
    pub fn parts_unpacked(&self, some: Vec<Packed>, from: usize) -> Res<Vec<PartRead>> {
        some.into_par_iter().map(|p| {
            let raw = unpack(&*self.host, &self.dicts, &p.bytes)?;
            Ok((p.tile - from, Arc::new(self.bigs_in(&raw)?), raw, p.src, p.at))
        }).collect()
    }
    /// The tiles of an area, if it's one to go through some at a time (scan.rs): more than a few.
    /// (Not by a tag the by-kind copy has all of, by its kinds or the tag index: that's less to
    /// read. Of the planet, only all there is in a place: with tags, it's seldom by its tiles.)
    pub fn scanned(&self, tags: &[Tag], area: Area) -> Res<Option<(Area, Vec<TileAt>)>> {
        let area = Area { bbox: self.had_of(area.bbox), ..area };
        let b = &area.bbox;
        if b[0] > b[2] || b[1] > b[3] {
            return Ok(None);
        }
        if self.region.is_none() && (!tags.is_empty() || area.ring || !self.placed) {
            return Ok(None);
        }
        let tiles = self.tiles(&area)?;
        let few = match self.region {
            Some(_) => self.looked_in(&area, &tiles)? <= SCAN_MOST,
            None => self.parts_wanted(&tiles, &[tags], &area)?.iter().flatten().flatten().map(|p| p.1).sum::<u64>() < SCAN_BYTES,
        };
        if few {
            return Ok(None);
        }
        if self.kinds.is_some() && !tags.is_empty() {
            let root = self.kinds_root()?;
            if tags.iter().any(|t| root.has_all(t, &self.themes, &self.kind_keys)) {
                return Ok(None);
            }
            if let Some(ix) = &self.tags {
                let index = self.index_root(ix)?;
                if tags.iter().any(|t| index.has_all(t)) {
                    return Ok(None);
                }
            }
        }
        // (Nor one the complete index finds in a part of its tiles: those blocks alone.)
        if self.tagix().is_some() && !tags.is_empty() {
            let within = self.area_blocks(&area)?;
            let best = self.tagix_lists_in(&tags.iter().collect::<Vec<_>>(), within.as_deref())?.into_iter().map(|l| l.len()).min().unwrap_or(0) as u64;
            let all: u64 = tiles.iter().map(|t| t.end() - t.offset).sum();
            if best * TILE_BLOCK_BYTES * 4 < all {
                return Ok(None);
            }
        }
        Ok(Some((area, tiles)))
    }

    fn bigs(&self, t: &TileAt, list: Vec<columns::Huge>) -> Bigs {
        let mut out: HashMap<(u8, i64), Vec<Big>> = HashMap::new();
        for (ty, id, kind, at, len) in list {
            let to = out.entry((ty, id)).or_default();
            // (One a region's cut hasn't, but for its coarse outline: none.)
            if self.left(ty, id) {
                continue;
            }
            if kind == "c" && !self.outlines.is_empty() {
                to.push(Big { kind: b'c', at: at as u64, len, list: 0 });
                continue;
            }
            // (A negative at: another tile wrote it, from this tile's start.)
            let from = if at < 0 { t.offset } else { t.end() };
            to.push(Big { kind: kind.as_bytes()[0], at: from.wrapping_add_signed(at), len, list: 0 });
        }
        out.into_iter().map(|(k, v)| (k, Arc::new(v))).collect()
    }

    /// Of a row's huge shapes, its shape ('g') or outline ('o'), read now. None: it has none.
    /// (most: how many of its points are wanted, from its first.)
    pub fn big(&self, huge: &[Big], kind: u8, most: usize) -> Res<Option<Geom>> {
        let Some(b) = huge.iter().find(|b| b.kind == kind) else { return Ok(None) };
        let ahead = self.ahead.lock().unwrap().get(&b.at).cloned();
        if let Some(packed) = ahead {
            return Ok(tiledec::first_shape(&unpack(&*self.host, &self.dicts, &packed)?, most));
        }
        Ok(tiledec::first_shape(&self.unpacked(&[(b.at, b.len as u64)])?[0], most))
    }
    /// A huge shape's own record, all of it: its shape, and its squared rings' nodes.
    pub fn big_rec(&self, huge: &[Big]) -> Res<Option<tiledec::Rec>> {
        let Some(b) = huge.iter().find(|b| b.kind == b'g').or(huge.iter().find(|b| b.kind == b'o')) else { return Ok(None) };
        let ahead = self.ahead.lock().unwrap().get(&b.at).cloned();
        Ok(tiledec::first(&match ahead {
            Some(packed) => unpack(&*self.host, &self.dicts, &packed)?,
            None => self.unpacked(&[(b.at, b.len as u64)])?.swap_remove(0),
        }))
    }
    /// A huge shape's coarse outline, and how far it may be from it, in metres. None: it has none.
    pub fn coarse(&self, huge: &[Big]) -> Res<Option<(Geom, f64)>> {
        let (Some(b), Some(m)) = (huge.iter().find(|b| b.kind == b'c'), self.coarse) else { return Ok(None) };
        let (stem, starts) = if self.outlines.is_empty() { ("tiles", &self.starts) } else { ("outlines", &self.outlines) };
        Ok(first(&self.unpacked_of(stem, starts, &[(b.at, b.len as u64)])?[0])?.map(|g| (g, m)))
    }
    /// Several's shapes ('g') or coarse outlines ('c'), read together. (Each has one.)
    pub fn each_big(&self, huge: &[&[Big]], kind: u8) -> Res<Vec<Option<Geom>>> {
        let (stem, starts) = if kind != b'c' || self.outlines.is_empty() { ("tiles", &self.starts) } else { ("outlines", &self.outlines) };
        let at: Vec<(u64, u64)> = huge.iter().filter_map(|h| h.iter().find(|b| b.kind == kind)).map(|b| (b.at, b.len as u64)).collect();
        let mut want = at.clone();
        want.sort_unstable();
        want.dedup();
        let raw = self.unpacked_of(stem, starts, &want)?;
        at.iter().map(|a| first(&raw[want.binary_search(a).unwrap()])).collect()
    }
    pub fn coarse_metres(&self) -> Option<f64> {
        self.coarse
    }
    /// The rows' huge shapes, all read now, together. (Each is unpacked as it's used. The lock's held
    /// as they're read, so that none is read twice; what's on rayon's threads waits for it, so
    /// nothing here may wait for them: #1194.)
    /// Those not had before: where they are, in order, whether or not the read of them failed.
    pub fn bigs_ahead(&self, rows: &[Row]) -> (Vec<u64>, Res<()>) {
        let mut had = self.ahead.lock().unwrap();
        let mut want: Vec<(u64, u64)> = rows.iter().filter_map(Row::huge_at).filter(|b| !had.contains_key(&b.0)).collect();
        want.sort_unstable();
        want.dedup();
        let new: Vec<u64> = want.iter().map(|w| w.0).collect();
        let got = self.packed_of("tiles", &self.starts, &want).map(|got| had.extend(new.iter().copied().zip(got.into_iter().map(Arc::new))));
        (new, got)
    }
    /// Of the rows' huge shapes in runs (runs.rs), what tells whether they meet a place, read together:
    /// where each one's runs are, then those near the place; and with the first, all of those that aren't
    /// in runs. As bigs_ahead: what was read of each, by where it is, its bytes; whether it's in runs.
    pub fn runs_ahead(&self, rows: &[Row], place: &Place) -> (HashMap<u64, (u64, bool)>, Res<()>) {
        // (Their lists', else all of their bytes.)
        let mut each: Vec<(u64, u64, bool)> = Vec::new();
        for r in rows {
            let Some(b) = r.huge.as_ref().and_then(|h| shape_in(r.rec(), h)) else { continue };
            // (What its squares say, or its box, may do.)
            if r.parts.as_ref().is_some_and(|p| reach::told(p, place) != Square::Some) {
                continue;
            }
            if r.rec().b().is_some_and(|b| place.told(&b) != Square::Some) {
                continue;
            }
            each.push((b.at, if b.list > 0 { b.list } else { b.len } as u64, b.list > 0));
        }
        each.sort_unstable();
        each.dedup();
        let mut read = HashMap::new();
        let got = (|| {
            {
                let (mut runs, mut had) = (self.runs.lock().unwrap(), self.ahead.lock().unwrap());
                each.retain(|b| !had.contains_key(&b.0));
                let new: Vec<_> = each.iter().filter(|b| !runs.contains_key(&b.0)).collect();
                read.extend(new.iter().map(|b| (b.0, (b.1, b.2))));
                for (&&(at, _, list), b) in new.iter().zip(self.packed_of("tiles", &self.starts, &new.iter().map(|b| (b.0, b.1)).collect::<Vec<_>>())?) {
                    if list {
                        runs.insert(at, Arc::new(self.runs_in(&b)?));
                    } else {
                        had.insert(at, Arc::new(b));
                    }
                }
            }
            let mut want: Vec<(u64, u64)> = Vec::new();
            for &(at, list, _) in each.iter().filter(|b| b.2) {
                let runs = self.runs.lock().unwrap()[&at].clone();
                let Near::Some(near) = near(&runs, place) else { continue };
                let had = self.ahead.lock().unwrap();
                let some: Vec<(u64, u64)> = near.iter().map(|&i| (at + list + runs.runs[i].at, runs.runs[i].len)).filter(|r| !had.contains_key(&r.0)).collect();
                read.entry(at).or_insert((0, true)).0 += some.iter().map(|r| r.1).sum::<u64>();
                want.extend(some);
            }
            let mut had = self.ahead.lock().unwrap();
            want.retain(|r| !had.contains_key(&r.0));
            want.sort_unstable();
            let got = self.packed_of("tiles", &self.starts, &want)?;
            had.extend(want.iter().map(|w| w.0).zip(got.into_iter().map(Arc::new)));
            Ok(())
        })();
        read.retain(|_, n| n.0 > 0);
        (read, got)
    }
    fn runs_in(&self, b: &[u8]) -> Res<Runs> {
        let bad = || "a huge shape's runs: not said as they should be".to_string();
        let own = zstd::zstd_safe::find_frame_compressed_size(b).map_err(|_| bad())?;
        // (Past a skippable frame's own 8 bytes.)
        let list = b.get(own + 8..).ok_or_else(bad)?;
        Runs::read(&unpack(&*self.host, &self.dicts, &b[..own])?, &unpack(&*self.host, &self.dicts, list)?).ok_or_else(bad)
    }
    /// Whether a record's huge shape meets a place, by its runs near it. None: they've not been read
    /// (runs_ahead), or it isn't in runs.
    pub fn runs_meet(&self, rec: &Rec, huge: &[Big], place: &Place) -> Res<Option<bool>> {
        let Some(b) = shape_in(rec, huge) else { return Ok(None) };
        let Some(runs) = self.runs.lock().unwrap().get(&b.at).cloned() else { return Ok(None) };
        let near = match near(&runs, place) {
            Near::All => return Ok(Some(true)),
            Near::None => return Ok(Some(false)),
            Near::Some(near) => near,
        };
        let mut read = HashMap::with_capacity(near.len());
        for i in near {
            let Some(raw) = self.ahead.lock().unwrap().get(&(b.at + b.list as u64 + runs.runs[i].at)).cloned() else { return Ok(None) };
            let lines = runs.points(&runs.runs[i], &unpack(&*self.host, &self.dicts, &raw)?).ok_or("a huge shape's run: not as it should be")?;
            read.insert(i, lines.into_iter().map(|(of, l)| (of, l.into_iter().map(degrees).collect::<Vec<Pt>>())).collect::<Vec<_>>());
        }
        Ok(Some(meets_by(&runs, &read, place)))
    }
    /// Whether a huge shape was read ahead.
    pub fn had_ahead(&self, at: u64) -> bool {
        self.ahead.lock().unwrap().contains_key(&at)
    }
}
/// Of a record's huge shapes, the one it's told by: its shape; else, if its record has none, its outline.
fn shape_in<'a>(rec: &Rec, huge: &'a [Big]) -> Option<&'a Big> {
    huge.iter().find(|b| b.kind == b'g').or_else(|| huge.iter().find(|b| b.kind == b'o' && rec.g.is_none()))
}
/// A point of a run, as the shape's own are asked about (shapes.rs neat).
fn degrees(c: [i64; 2]) -> Pt {
    geometry::from_cell(c[0], c[1]).map(|v| jsmath::round(v * 1e7) / 1e7)
}
fn box_in_degrees(b: &[i64; 4]) -> [f64; 4] {
    let ([w, s], [e, n]) = (degrees([b[0], b[1]]), degrees([b[2], b[3]]));
    [w, s, e, n]
}
fn all_of(runs: &Runs) -> [f64; 4] {
    box_in_degrees(&runs.runs.iter().fold([i64::MAX, i64::MAX, i64::MIN, i64::MIN], |a, r| [a[0].min(r.bbox[0]), a[1].min(r.bbox[1]), a[2].max(r.bbox[2]), a[3].max(r.bbox[3])]))
}
/// What a huge shape's runs' boxes say of whether it meets a place.
enum Near {
    /// It does: a run of it is all in it.
    All,
    None,
    /// These would say.
    Some(Vec<usize>),
}
fn near(runs: &Runs, place: &Place) -> Near {
    let all = all_of(runs);
    if !place.by(&all) {
        return Near::None;
    }
    let mut some = Vec::new();
    for (i, r) in runs.runs.iter().enumerate() {
        match place.told_of(&box_in_degrees(&r.bbox), &all) {
            Square::All => return Near::All,
            Square::Some => some.push(i),
            Square::None => {}
        }
    }
    Near::Some(some)
}
/// Whether it does, by the runs near it: a line of theirs meets it, or part of it is in an area of the
/// shape's, no edge of it met. That's told by the edges east of a point of it: those of the runs not
/// near, by where they begin and end, as their boxes don't have the point.
fn meets_by(runs: &Runs, read: &HashMap<usize, Vec<(Of, Vec<Pt>)>>, place: &Place) -> bool {
    use crate::shapes::Shape;
    let all = all_of(runs);
    for lines in read.values() {
        let (points, lines): (Vec<_>, Vec<_>) = lines.iter().partition(|l| l.0 == Of::Points);
        let mut each = Vec::new();
        if !points.is_empty() {
            each.push(Shape::Points(points.into_iter().flat_map(|l| l.1.iter().copied()).collect()));
        }
        if !lines.is_empty() {
            each.push(Shape::Lines(lines.into_iter().map(|l| l.1.clone()).collect()));
        }
        if each.iter().any(|g| place.meets_part(g, &all, runs.many)) {
            return true;
        }
    }
    if !runs.lines.iter().any(|l| matches!(l.of, Of::Area(_))) {
        return false;
    }
    let ends: Vec<_> = (0..runs.runs.len()).filter(|i| !read.contains_key(i)).filter_map(|i| {
        let (k, a, b) = runs.ends(i)?;
        Some((k, runs.runs[i].bbox, degrees(a), degrees(b)))
    }).map(|(k, b, a, z)| (k, box_in_degrees(&b), a[1], z[1])).collect();
    place.starts().iter().filter(|p| p[0] >= all[0] && p[0] <= all[2] && p[1] >= all[1] && p[1] <= all[3]).any(|p| {
        let mut odd = HashSet::new();
        let mut turn = |k: u32| if !odd.remove(&k) { odd.insert(k); };
        for (of, l) in read.values().flatten() {
            if let Of::Area(k) = *of {
                // (As shapes.rs in_poly, of its ring's points each and the one before.)
                if l.windows(2).filter(|w| { let ([xj, yj], [xi, yi]) = (w[0], w[1]); (yi > p[1]) != (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi }).count() % 2 == 1 {
                    turn(k);
                }
            }
        }
        ends.iter().filter(|e| e.1[0] > p[0] && (e.2 > p[1]) != (e.3 > p[1])).for_each(|e| turn(e.0));
        !odd.is_empty()
    })
}
/// A huge shape's own tile, of one record: its shape.
pub fn first(raw: &[u8]) -> Res<Option<Geom>> {
    Ok(tiledec::decode(raw, &|_, _| true).recs.into_iter().next().and_then(|r| r.g))
}
/// A block's box from its four bytes (js/goblin/tilesbin.js blockBox), on its tile's scale: from a
/// tile's width before it (1 each, 85 a tile) to two after; 0 west or south and 255 east or
/// north, unbounded. It holds its records' boxes.
fn block_box(t: &[f64; 4], [w, s, e, n]: [u64; 4]) -> [f64; 4] {
    let at = |q: u64, i: usize| t[i] + (q as f64 / 85.0 - 1.0) * (t[i + 2] - t[i]);
    [
        if w == 0 { f64::NEG_INFINITY } else { at(w, 0) },
        if s == 0 { f64::NEG_INFINITY } else { at(s, 1) },
        if e == 255 { f64::INFINITY } else { at(e, 0) },
        if n == 255 { f64::INFINITY } else { at(n, 1) },
    ]
}
/// Whether a tile's one record may have a huge shape, kept apart: not a node, nor one with a
/// line's or an area's shape that the build didn't measure (goblin-rs themed.rs size_tag: it
/// does every one of those with a huge shape).
fn may_be_huge(tile: &Tile) -> bool {
    let measured = |r: &Rec| ["@size", "@length"].iter().any(|k| tile.get(r, k).is_some());
    let shaped = |r: &Rec| matches!(r.g, Some(Geom::Line(tiledec::LINESTRING, _) | Geom::Lines(..) | Geom::Polygons(_)));
    tile.recs.iter().any(|r| r.t > 0 && (measured(r) || !shaped(r)))
}
/// A record's box: its shape's, the build's, or its point.
pub fn box_of(r: &Rec) -> Option<[f64; 4]> {
    if let Some(g) = &r.g {
        let mut b = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        g.walk(&mut |p| b = [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
        return Some(b);
    }
    r.b().or(r.p.map(|p| [p[0], p[1], p[0], p[1]]))
}

/// goblin-rs names.rs label_of, a point as it is.
fn label_of(g: &Geom) -> Option<Pt> {
    if let Geom::Point(p) = g {
        return Some(*p);
    }
    let g = plain(g)?;
    let mut pts = Vec::new();
    geometry::all_points(&g, &mut pts);
    (!pts.is_empty()).then(|| geometry::label_point(&g))
}
pub fn plain(g: &Geom) -> Option<geometry::Geom> {
    use geometry::Geom as G;
    Some(match g {
        Geom::Point(p) => G::Point(*p),
        Geom::Line(tiledec::LINESTRING, l) if !l.is_empty() => G::LineString(l.clone()),
        // (A MultiPoint: points alone, no line through them.)
        Geom::Line(_, l) if !l.is_empty() => G::GeometryCollection(l.iter().map(|p| G::Point(*p)).collect()),
        Geom::Lines(tiledec::POLYGON, rs) if rs.first().is_some_and(|r| !r.is_empty()) => G::Polygon(rs.clone()),
        Geom::Lines(_, ls) if ls.iter().any(|l| !l.is_empty()) => G::MultiLineString(ls.clone()),
        Geom::Polygons(ps) if !ps.is_empty() && ps.iter().all(|p| p.first().is_some_and(|r| !r.is_empty())) => G::MultiPolygon(ps.clone()),
        Geom::Collection(gs) => G::GeometryCollection(gs.iter().filter_map(plain).collect()),
        _ => return None,
    })
}

/// A row's point (js/goblin/index.js "@point"): its shape's label
/// point; one whose shape is read apart, the build's, the same with its shape asked for or not.
fn point_of(r: &Rec, huge: Option<&Vec<Big>>) -> Pt {
    let middle = || r.b().map(|b| [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0]);
    if huge.is_some_and(|h| r.g.is_some() || r.o.is_none() || h.iter().any(|b| b.kind == b'o')) {
        if let Some(p) = r.p.or_else(middle) {
            return p;
        }
    }
    r.g.as_ref().or(r.o.as_deref()).and_then(label_of).or(r.p).or_else(middle).unwrap_or([0.0, 0.0])
}

pub fn tile_box(zoom: u32, col: i64, row: i64) -> [f64; 4] {
    mercator::bbox_from_box(&mercator::tile_bounds(zoom, col, row)).map(|v| jsmath::round(v * 1e5) / 1e5)
}
/// A piece of the tile list (js/goblin/tilesbin.js decodePiece, with its packs' parts).
pub fn tiles_of(b: &[u8]) -> Option<Vec<TileAt>> {
    let mut p = 0;
    let mut short = false;
    let mut get = || {
        let (mut n, mut s) = (0u64, 0);
        loop {
            let Some(&c) = b.get(p) else { short = true; return 0 };
            p += 1;
            n |= ((c & 127) as u64) << s;
            s += 7;
            if c < 128 {
                return n;
            }
        }
    };
    let unzig = |n: u64| if n % 2 == 1 { -((n / 2) as i64) - 1 } else { (n / 2) as i64 };
    let k = get();
    let runs: Vec<[u64; 3]> = (0..k).map(|_| [get(), get(), get()]).collect();
    for _ in &runs {
        let (_, n, _) = (get(), get(), get());
        for _ in 1..n {
            get();
        }
    }
    // (4: poi's pieces have boxes, #1364; 5: and say which area each is of, #1390.)
    let version = get();
    if !(3..=5).contains(&version) {
        return None;
    }
    let (n, themes) = (get() as usize, get() as usize);
    for _ in 0..n {
        get(); // (tips)
    }
    let zooms: Vec<u32> = (0..n).map(|_| get() as u32).collect();
    let mut cells = || {
        let mut last = [0i64; 33];
        zooms.iter().map(|&z| { last[z as usize & 31] += unzig(get()); last[z as usize & 31] }).collect::<Vec<i64>>()
    };
    let (cols, rows) = (cells(), cells());
    let mut list = || (0..n).map(|_| get()).collect::<Vec<u64>>();
    let (_, head, way_names, big) = (list(), list(), list(), list());
    let chunks: Vec<Vec<u64>> = (0..themes).map(|_| list()).collect();
    let pieces = list();
    let mut parts: Vec<Vec<Vec<Part>>> = pieces.iter().map(|&k| {
        let mut v = vec![Vec::new(); themes];
        v[0] = (0..k).map(|j| Part { n: get(), area: j as usize, ..Part::default() }).collect();
        v
    }).collect();
    let boxes: Vec<[f64; 4]> = (0..n).map(|i| tile_box(zooms[i], cols[i], rows[i])).collect();
    let blocks: Vec<Vec<u64>> = (1..themes).map(|_| (0..n).map(|_| get()).collect()).collect();
    for (i, parts) in parts.iter_mut().enumerate() {
        for th in 1..themes {
            parts[th] = (0..blocks[th - 1][i]).map(|_| {
                let n = get();
                let mut four = || block_box(&boxes[i], [get(), get(), get(), get()]);
                Part { n, records: Some(four()), points: (th == ROUTES).then(four), area: 0 }
            }).collect();
        }
        for th in 0..themes {
            if parts[th].is_empty() {
                parts[th].push(Part { n: chunks[th][i], ..Part::default() });
            }
        }
    }
    if version > 3 {
        let mut byte = || { p += 1; b.get(p - 1).map_or_else(|| { short = true; 0 }, |&c| c as u64) };
        for (i, parts) in parts.iter_mut().enumerate().filter(|(i, _)| pieces[*i] > 0) {
            for part in &mut parts[0] {
                part.records = Some(block_box(&boxes[i], [byte(), byte(), byte(), byte()]));
                if version > 4 {
                    part.area = byte() as usize;
                }
            }
        }
    }
    let (mut out, mut i, mut place) = (Vec::with_capacity(n), 0, 0);
    for [gap, k, mut offset] in runs {
        place += gap;
        for _ in 0..k {
            let t = TileAt { i: place, offset, head: head[i], way_names: way_names[i], parts: std::mem::take(&mut parts[i]), pieces: pieces[i] > 0, big: big[i], bbox: boxes[i], cell: [zooms[i] as i64, cols[i], rows[i]] };
            offset = t.end() + t.big;
            out.push(t);
            i += 1;
            place += 1;
        }
    }
    (!short).then_some(out)
}
