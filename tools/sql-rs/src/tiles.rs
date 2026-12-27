// SPDX-License-Identifier: AGPL-3.0-only
//! The map's data (js/goblin/index.js): the tiles in a box, what each one's head says may have
//! the tags asked for, and those records, decoded.
use crate::lastedit;
use crate::geometry::{self, Pt};
use crate::host::{Host, Once, Want as Read};
use crate::tiledec::{self, Geom, Rec, Tile, Val};
use crate::unpack::{unpack, Dicts};
use crate::shapes::Place;
use crate::{columns, ids::{self, Ids}, jsmath, kinds, mercator, meta, tagindex, Res};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::{value::RawValue, Value};
use std::borrow::Cow;
use crate::few::{By, Left};
use crate::inhand::{Block, Huge, InHand};
use crate::lastedit::Dates;
use std::collections::{BTreeMap, VecDeque, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

/// The data's format this reads.
pub const FORMAT: &str = "goblin-14";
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
}
impl Tag {
    /// 'key=value', 'key~part', 'key=*' or 'key'.
    pub fn parse(s: &str) -> Tag {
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
        }
    }
}

#[derive(Deserialize)]
struct Index {
    format: String,
    themes: Vec<String>,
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
    #[serde(default)]
    source: meta::Source,
    #[serde(default)]
    built: Option<meta::Built>,
    /// Each record's last edit and version, of the tile pack's (lastedit.rs).
    #[serde(default)]
    meta: Option<lastedit::TileIx>,
}
#[derive(Deserialize)]
struct Coarse {
    metres: f64,
}
#[derive(Deserialize)]
struct Tiles {
    pieces: Pieces,
}
#[derive(Deserialize)]
struct Pieces {
    file: String,
    zoom: u32,
    list: Vec<Vec<u64>>,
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
}


/// A part of a tile: its size, the box of a block's records, and that of a routes block's points.
#[derive(Clone, Copy, Default)]
pub struct Part {
    pub n: u64,
    records: Option<[f64; 4]>,
    points: Option<[f64; 4]>,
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
        let (mut at, mut out) = (self.offset + self.head + self.way_names, Vec::new());
        for (th, parts) in self.parts.iter().enumerate() {
            for (j, p) in parts.iter().enumerate() {
                let bit = if th == 0 && self.pieces { THEMES + j } else { th };
                if p.n > 0 && need >> bit & 1 != 0 && p.records.is_none_or(|b| area.meets(&b)) && (area.ring || p.points.is_none_or(|b| area.meets_in(points, &b))) {
                    out.push((at, p.n));
                }
                at += p.n;
            }
        }
        out
    }
}

/// Each feature once.
fn once(rows: impl Iterator<Item = Row>) -> Vec<Row> {
    let mut seen = HashSet::new();
    rows.filter(|r| { let r = r.rec(); seen.insert((r.t, r.id)) }).collect()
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
            Big { kind: b'c', at: from, len: n as usize }
        });
        if !left(t, id) {
            to.push(Big { kind: kind.as_bytes()[0], at, len: len as usize });
            to.extend(coarse);
        }
    }
    out.into_iter().map(|(k, v)| (k, Arc::new(v))).collect()
}
fn type_of(t: &str) -> Option<u8> {
    ["n", "w", "r"].iter().position(|x| *x == t).map(|t| t as u8)
}

/// Whether a record has the tags, by a tile's strings and its own.
pub fn has(tags: &[Tag]) -> impl Fn(&[String], &[(u32, Val)]) -> bool + '_ {
    |s, had| tags.iter().all(|t| had.iter().any(|(k, v)| s[*k as usize] == t.key && match v {
        Val::S(i) => t.fits(&s[*i as usize]),
        Val::N(n) => t.fits(&n.to_string()),
    }))
}
/// The records of a tile's part with the tags, whose own box meets `bbox` and point is in `points`.
/// `src`: its block's, for its records' metadata (lastedit.rs).
pub fn rows_of(raw: &[u8], src: u64, tags: &[Tag], bigs: &Bigs, bbox: &[f64; 4], points: &[f64; 4]) -> Vec<Row> {
    let mut tile = tiledec::decode(raw, &has(tags));
    tile.src = src;
    let tile = Arc::new(tile);
    // (A box none: an empty shape.)
    (0..tile.recs.len()).filter_map(|at| Row::of(&tile, at, bigs).filter(|r| r.fits(bbox, points))).collect()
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
}
impl Row {
    pub fn of(tile: &Arc<Tile>, at: usize, bigs: &Bigs) -> Option<Row> {
        let r = tile.recs.get(at)?;
        let (x, y, _) = Row::place(r, bigs)?;
        Some(Row { tile: tile.clone(), at, x, y, huge: bigs.get(&(r.t, r.id)).cloned() })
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
    /// Whether its own box meets `b`, and its point is in `p`.
    fn in_box(&self, b: &[f64; 4], p: &[f64; 4]) -> bool {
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
const PIECES_MOST: usize = 4;
/// Tiles held at once, of a region's cut: more are gone through some at a time.
const SCAN_MOST: usize = 8;
/// A request, as bytes read; and what's this near is read as one (js/goblin/index.js REQUEST, GAP).
const REQUEST: u64 = 32_768;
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
    dicts: Dicts,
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
    /// Huge shapes read before they're asked for, by where they are: as they're packed.
    ahead: Mutex<HashMap<u64, Arc<Vec<u8>>>>,
    /// What the columns say of the tags asked for before: each tile's parts that may have them.
    needs: Mutex<Vec<(Vec<Tag>, HashMap<u64, u64>)>>,
    /// Each tile's huge shapes, once read.
    huge: Mutex<HashMap<u64, Arc<Bigs>>>,
    /// What's been read of the tiles, the copy and its pieces, by where it starts: free to read again.
    seen: [Mutex<HashSet<u64>>; 3],
    /// And what they've cost to read, in all.
    taken: AtomicU64,
    tags: Option<TagParts>,
    tags_root: Once<tagindex::Root>,
    lists: Mutex<HashMap<u64, Arc<Vec<TileAt>>>>,
    /// The tags asked for before, and (from the second time on) each tile's rows with them: a
    /// join's inner table is asked for the same tags in a box after a box.
    asked: Mutex<Vec<Asked>>,
    /// Where each node, way and relation is, by its id; of a region's cut without such files, them all.
    ids: [Option<Ids>; 3],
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
    built: meta::Built,
    pub edits: lastedit::Edits,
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
const HELD_ROWS: usize = 400_000;
/// A list's lookups ahead: every 16th first, then the rest a quarter at a time.
const STEPS: [usize; 3] = [16, 4, 1];
const SAID_MOST: usize = 100_000;
const ANYWHERE: [f64; 4] = [-180.0, -90.0, 180.0, 90.0];

/// Of a tile's box: its middle, which is in no other of its zoom.
fn middle(b: &[f64; 4]) -> Area {
    let [x, y] = [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0];
    Area { bbox: [x, y, x, y], outline: None, ring: false }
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
        if i.format != FORMAT {
            return Err(format!("index.json: format {}: this reads {FORMAT} (newer data than furfle-sql: update it)", i.format));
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
        Ok(Data { host, dicts: Dicts::default(), zoom, file: i.tiles.pieces.file, pieces, starts, kinds, columns: i.columns.and_then(|c| c.columns()), in_hand: Default::default(), said: Default::default(), ahead: Default::default(), needs: Default::default(), huge: Default::default(), seen: Default::default(), taken: AtomicU64::new(0), tags: tag_parts, tags_root: Once::default(), region: i.region, themes: i.themes, kind_keys: i.kind_keys, root: Once::default(), lists: Default::default(), asked: Default::default(), ids: [i.nodes, i.ways, i.relations], all: Once::default(), looked: AtomicU64::new(0), whole: Once::default(), outlines: i.outlines, coarse: i.coarse.map(|c| c.metres), source: i.source, built: i.built.unwrap_or_default(), edits })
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
        let (mut want, mut of) = (Vec::new(), Vec::new());
        for &(at, n) in ranges {
            let (mut pos, first) = (at, want.len());
            while pos < at + n {
                let i = starts.partition_point(|&s| s <= pos).max(1) - 1;
                let stop = (at + n).min(starts.get(i + 1).copied().unwrap_or(u64::MAX));
                want.push(Read { file: format!("{stem}.{i}.{}", if ["tags", "nodes", "ways", "relations"].contains(&stem) { "bin" } else { "pack" }), at: pos - starts[i], n: Some((stop - pos) as usize) });
                pos = stop;
            }
            of.push(first..want.len());
        }
        let mut got = self.host.read_all(&want)?;
        self.dicts.ready(&*self.host, of.iter().map(|r| &got[r.start][..]))?;
        Ok(of.into_iter().map(|r| if r.len() == 1 { std::mem::take(&mut got[r.start]) } else { got[r].concat() }).collect())
    }

    fn tiles(&self, area: &Area) -> Res<Vec<TileAt>> {
        let region = self.region.as_ref().map(|r| &r.bbox);
        let pieces = self.pieces_of(area);
        let mut lists = self.lists.lock().unwrap();
        self.read_lists(&mut lists, &pieces)?;
        let had = self.region.as_ref().and_then(|r| r.tiles.as_ref());
        Ok(pieces.iter().flat_map(|p| lists[&p.1].iter()).filter(|t| area.tile(&t.bbox) && had.is_none_or(|h| h.contains(&t.offset)) && region.is_none_or(|r| meets(&t.bbox, r))).cloned().collect())
    }

    /// The pieces of the tiles' list that may have an area's.
    fn pieces_of(&self, area: &Area) -> Vec<&(Option<[f64; 4]>, u64, u64)> {
        let region = self.region.as_ref().map(|r| &r.bbox);
        self.pieces.iter().filter(|(cell, ..)| cell.is_none_or(|c| area.tile(&c) && region.is_none_or(|r| meets(&c, r)))).collect()
    }
    /// Those of the areas, read together, so that tiles() has them.
    fn lists_ready(&self, areas: &[Area]) -> Res<()> {
        let pieces: BTreeMap<u64, _> = areas.iter().flat_map(|a| self.pieces_of(a)).map(|p| (p.1, p)).collect();
        self.read_lists(&mut self.lists.lock().unwrap(), &pieces.into_values().collect::<Vec<_>>())
    }
    fn read_lists(&self, lists: &mut HashMap<u64, Arc<Vec<TileAt>>>, pieces: &[&(Option<[f64; 4]>, u64, u64)]) -> Res<()> {
        let want: Vec<Read> = pieces.iter().filter(|p| !lists.contains_key(&p.1)).map(|&&(_, at, n)| Read { file: self.file.clone(), at, n: Some(n as usize) }).collect();
        let got = self.host.read_all(&want)?;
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
        let bbox = self.had_of(area.bbox);
        if bbox[0] > bbox[2] || bbox[1] > bbox[3] {
            return Ok(Vec::new());
        }
        let area = Area { bbox, ..area };
        let kept = {
            let mut asked = self.asked.lock().unwrap();
            let had = asked.iter().find(|a| a.tags == tags && a.ring == area.ring).map(|a| (a.tiles.clone(), a.boxes.clone()));
            if had.is_none() {
                if asked.len() >= ASKED_KEPT {
                    asked.remove(0);
                }
                asked.push(Asked { tags: tags.to_vec(), ring: area.ring, tiles: Default::default(), boxes: Default::default() });
            }
            had
        };
        let kept = match kept {
            Some((_, boxes)) if !self.tiles_alone() => {
                if let Some(rows) = self.held(&boxes, tags, &area, &points)? {
                    return Ok(rows);
                }
                None
            }
            kept => kept.map(|k| k.0),
        };
        if let Some(rows) = self.by_kind(tags, &area, &points, dates)? {
            return Ok(rows);
        }
        let tiles = self.tiles(&area)?;
        let found = match kept {
            None => self.in_tiles(&tiles, tags, &area, &points)?,
            Some(kept) => {
                let mut kept = kept.lock().unwrap();
                let new: Vec<TileAt> = tiles.iter().filter(|t| !kept.contains_key(&t.offset)).cloned().collect();
                let rows = self.in_tiles(&new, tags, &Area { bbox: self.region.as_ref().map_or(ANYWHERE, |r| r.bbox), outline: None, ring: area.ring }, &ANYWHERE)?;
                kept.extend(new.iter().map(|t| t.offset).zip(rows.into_iter().map(Arc::new)));
                tiles.iter().map(|t| kept[&t.offset].iter().filter(|r| r.in_box(&bbox, &points)).cloned().collect()).collect()
            }
        };
        Ok(once(found.into_iter().flatten()))
    }

    /// The rows in a box, from those held of one round it, read now if none is: a join asks for a
    /// box after a box, each near the last. None: too big to.
    fn held(&self, held: &Mutex<Held>, tags: &[Tag], area: &Area, points: &[f64; 4]) -> Res<Option<Vec<Row>>> {
        let b = &area.bbox;
        let wide = (b[2] - b[0]).max(b[3] - b[1]);
        if wide > HOLD_MOST / 2.0 {
            return Ok(None);
        }
        let mut held = held.lock().unwrap();
        let of = |rows: &[Row]| Some(rows.iter().filter(|r| r.in_box(b, points)).cloned().collect());
        if let Some((_, rows)) = held.boxes.iter().find(|h| b[0] >= h.0[0] && b[1] >= h.0[1] && b[2] <= h.0[2] && b[3] <= h.0[3]) {
            return Ok(of(rows));
        }
        let size = held.wide * 2f64.powi((wide / held.wide).log2().ceil().max(0.0) as i32);
        let before = self.taken.load(Relaxed);
        let round = [(b[0] / size).floor() * size, (b[1] / size).floor() * size, (b[2] / size).ceil() * size, (b[3] / size).ceil() * size];
        let near = Area { bbox: round, outline: None, ring: area.ring };
        let rows = match self.by_kind(tags, &near, &ANYWHERE, &None)? {
            Some(rows) => rows,
            None => once(self.in_tiles(&self.tiles(&near)?, tags, &near, &ANYWHERE)?.into_iter().flatten()),
        };
        // (Little to read: the next, a bigger one, not a request for each.)
        if self.taken.load(Relaxed) - before <= CHEAP {
            held.wide = (size * 2.0).min(HOLD_MOST);
        }
        if held.boxes.iter().map(|h| h.1.len()).sum::<usize>() > HELD_ROWS {
            held.boxes.clear();
        }
        let found = of(&rows);
        held.boxes.push((round, Arc::new(rows)));
        Ok(found)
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
            let anywhere = Area { bbox: self.had_of(ANYWHERE), outline: None, ring: false };
            Ok(self.tiles(&anywhere)?.iter().flat_map(|t| t.parts.iter().flatten()).map(|p| p.n).sum())
        })?) {
            let all = self.all.get(|| {
                let rows = self.query(&[], Area { bbox: ANYWHERE, outline: None, ring: false }, ANYWHERE, &None)?;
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
        let by = self.ids[t as usize].as_ref().ok_or_else(|| format!("this map's data can't find {stem} by their ids alone"))?;
        by.find(&ids.iter().map(|&id| id as u64).collect::<Vec<_>>(), |r| self.unpacked_of(stem, &by.parts, r))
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
        let blocks: Vec<Block> = raws.into_iter().zip(parts).map(|(raw, (tile, p))| Block { raw: Arc::new(raw), src: tile.src_of(p.0), huge: Huge::Tile(tile) }).collect();
        let mut had = self.in_hand.lock().unwrap();
        blocks.iter().for_each(|b| had.keep(b.clone(), true));
        Ok(blocks)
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
        for step in STEPS {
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
        // (And the lists of huge shapes of the tiles of those that may be in one.)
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
        one.src = b.src;
        if one.recs.is_empty() {
            return Ok(None);
        }
        // (Its list of huge shapes: only if it may be in it.)
        let bigs = if !may_be_huge(&one) { Arc::default() } else { match &b.huge {
            Huge::Tile(tile) => self.huge_of(std::slice::from_ref(tile))?.remove(0),
            Huge::Listed(l) => Arc::new(bigs_of(l, |t, id| self.left(t, id))),
        } };
        Ok(Row::of(&Arc::new(one), 0, &bigs).filter(|r| r.fits(&self.had_of(ANYWHERE), &ANYWHERE)))
    }

    /// The rows by the by-kind copy, if it has them all and the area's big enough; else None.
    fn by_kind(&self, tags: &[Tag], area: &Area, points: &[f64; 4], dates: &Option<Dates>) -> Res<Option<Vec<Row>>> {
        if self.kinds.is_none() {
            return Ok(None);
        }
        // (A small area: its tiles, unless the copy's less to read.)
        let near = if self.pieces_in(area) > PIECES_MOST { None } else { Some(self.tiles(area)?).filter(|t| t.len() <= TILES_MOST) };
        let most = match near {
            None => u64::MAX,
            Some(_) if tags.is_empty() => return Ok(None),
            Some(tiles) => {
                let parts = self.parts_wanted(&tiles, tags, area)?;
                let cost = self.cost(TILES, &parts.concat());
                if cost <= if self.root.has() || cfg!(target_arch = "wasm32") { REQUEST } else { ROOT_BYTES + 2 * REQUEST } {
                    return Ok(None);
                }
                cost
            }
        };
        let small = most < u64::MAX;
        // (Everywhere: what's rare is found by the index sooner than by going down the copy.)
        let anywhere = self.anywhere(area);
        if anywhere {
            if let Some(rows) = self.by_index(tags, area, points, RARE, dates)? {
                return Ok(Some(rows));
            }
        }
        let root = self.kinds_root()?;
        // (A tag with one value first: fewer kinds.)
        let has = |t: &&Tag| root.has_all(t, &self.themes, &self.kind_keys);
        let Some(by) = tags.iter().filter(has).find(|t| matches!(t.want, Want::Is(_))).or_else(|| tags.iter().find(has)) else {
            if anywhere {
                return self.by_index(tags, area, points, u64::MAX, dates);
            }
            if small {
                return Ok(None);
            }
            let tiles = self.tiles(area)?;
            let most = self.cost(TILES, &self.parts_wanted(&tiles, tags, area)?.concat());
            // (The index's root alone may be a good part of that.)
            if !self.tags_root.has() && self.tags.as_ref().is_some_and(|ix| most < ix.root * 4) {
                return Ok(None);
            }
            return self.by_index(tags, area, points, most, dates);
        };
        if small && self.cost(PIECES, &root.picked(by, area)) >= most {
            return Ok(None);
        }
        let (mut refs, kinds) = self.refs(root, by, tags, area)?;
        let (mut blocks, mut ask) = (Vec::new(), tags.len() > 1 && self.tags.is_some());
        while !refs.is_empty() {
            let (dirs, own): (Vec<_>, Vec<_>) = refs.into_iter().partition(|r| r.level > 0);
            blocks.extend(own);
            if small && self.cost(COPY, &dirs.iter().chain(&blocks).map(|r| (r.at, r.len)).collect::<Vec<_>>()) >= most {
                return Ok(None);
            }
            // (Another of the tags may be in far fewer: a town's buses, of all a country's.)
            if ask && dirs.iter().chain(&blocks).map(|r| r.len).sum::<u64>() > ASK {
                ask = false;
                if let Some(rows) = self.by_rarer(by, tags, area, points, dates)? {
                    return Ok(Some(rows));
                }
            }
            refs = self.refs_under(&dirs.iter().collect::<Vec<_>>(), tags, &kinds, area)?.concat();
        }
        let blocks = self.dated(blocks, dates)?;
        let found = self.blocks_rows(&blocks.iter().map(|r| ((r.at, r.len), &r.big)).collect::<Vec<_>>(), tags, area, points)?;
        Ok(Some(once(found.into_iter().flatten())))
    }
    /// Of the copy's refs, all but the blocks that have none edited then (#1264).
    pub fn dated(&self, refs: Vec<kinds::Ref>, dates: &Option<Dates>) -> Res<Vec<kinds::Ref>> {
        let Some(dates) = dates else { return Ok(refs) };
        let starts: Vec<u64> = refs.iter().filter(|r| r.level == 0).map(|r| r.at).collect();
        let mut may = self.edits.may(&*self.host, &starts, dates)?.into_iter();
        Ok(refs.into_iter().filter(|r| r.level > 0 || may.next().unwrap()).collect())
    }
    /// The same of the tag index's.
    pub fn dated_at(&self, at: Vec<((u64, u64), Value)>, dates: &Option<Dates>) -> Res<Vec<((u64, u64), Value)>> {
        let Some(dates) = dates else { return Ok(at) };
        let may = self.edits.may(&*self.host, &at.iter().map(|b| b.0.0).collect::<Vec<_>>(), dates)?;
        Ok(at.into_iter().zip(may).filter(|b| b.1).map(|b| b.0).collect())
    }
    /// And each with the latest (lastedit::rank) any of its rows can be: a list of more, not known.
    pub fn newest(&self, refs: Vec<kinds::Ref>, dates: &Option<Dates>) -> Res<Vec<(f64, kinds::Ref)>> {
        let refs = self.dated(refs, dates)?;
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
    fn refs(&self, root: &kinds::Root, by: &Tag, tags: &[Tag], area: &Area) -> Res<(Vec<kinds::Ref>, Vec<u64>)> {
        self.saw(PIECES, &root.picked(by, area));
        root.refs(by, tags, area, |w| self.host.read_all(w)?.iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect())
    }
    /// What's under each of these refs of the copy's lists, of what may be wanted.
    pub fn refs_under(&self, dirs: &[&kinds::Ref], tags: &[Tag], kinds: &[u64], area: &Area) -> Res<Vec<Vec<kinds::Ref>>> {
        let list: Vec<_> = dirs.iter().map(|r| (r.at, r.len)).collect();
        self.saw(COPY, &list);
        let got = self.unpacked_of("kinds", &self.kinds_root()?.starts, &list)?;
        dirs.par_iter().zip(got).map(|(r, raw)| r.under(&raw, tags, kinds, area)).collect()
    }
    /// Whether the by-kind copy (and so the tag index) has every feature with a tag. (By what's
    /// been read of it: if none has, true.)
    pub fn copy_has(&self, t: &Tag) -> bool {
        self.root.had().is_none_or(|r| r.has_all(t, &self.themes, &self.kind_keys))
    }
    /// The rows of the copy's blocks (where each is, and its huge shapes).
    pub fn blocks_rows(&self, blocks: &[((u64, u64), &Value)], tags: &[Tag], area: &Area, points: &[f64; 4]) -> Res<Vec<Vec<Row>>> {
        let list: Vec<_> = blocks.iter().map(|b| b.0).collect();
        self.saw(COPY, &list);
        let got = self.unpacked_of("kinds", &self.kinds_root()?.starts, &list)?;
        let (rows, raws): (Vec<_>, Vec<_>) = blocks.par_iter().zip(got).map(|(b, raw)| (rows_of(&raw, lastedit::of_copy(b.0.0), tags, &bigs_of(b.1, |t, id| self.left(t, id)), &area.bbox, points), raw)).unzip();
        let mut had = self.in_hand.lock().unwrap();
        for (b, raw) in blocks.iter().zip(raws) {
            had.keep(Block { raw: Arc::new(raw), src: lastedit::of_copy(b.0.0), huge: Huge::Listed(b.1.clone()) }, false);
        }
        Ok(rows)
    }
    /// Where blocks are, and their huge shapes, by their numbers in the tag index.
    pub fn indexed(&self, blocks: &[u64]) -> Res<Vec<((u64, u64), Value)>> {
        let ix = self.tags.as_ref().ok_or("this map's data has no tag index")?;
        let root = self.index_root(ix)?;
        let pages = root.pages(blocks);
        let got = self.unpacked_of("tags", &ix.parts, &pages.iter().map(|p| p.1).collect::<Vec<_>>())?;
        Ok(pages.par_iter().zip(got).map(|(p, raw)| root.on(p.0, &raw, blocks)).collect::<Res<Vec<_>>>()?.concat())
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
        self.seen[of].lock().unwrap().extend(list.iter().map(|r| r.0));
    }
    fn pieces_in(&self, area: &Area) -> usize {
        self.pieces.iter().filter(|(cell, ..)| cell.is_none_or(|c| area.tile(&c))).count()
    }
    /// About how many tiles an area has (counted, if they're few).
    fn tiles_in(&self, area: &Area) -> Res<usize> {
        let near = self.pieces_in(area);
        Ok(if near > PIECES_MOST { near * PIECE_TILES } else { self.tiles(area)?.len() })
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
            if let (Some(ix), true, None) = (&self.tags, anywhere && (tags.len() > 1 || one.is_none()), by) {
                let index = self.index_root(ix)?;
                let read = |s| Ok(self.unpacked_of("tags", &ix.parts, &[s])?.remove(0));
                let mut best: Option<Vec<u64>> = None;
                for t in tags {
                    if let Some(b) = index.blocks(t, false, read)? {
                        best = best.filter(|had| had.len() <= b.len()).or(Some(b));
                    }
                }
                if let Some(b) = best {
                    return list(vec![Left::Blocks(b.into())]);
                }
                // (Not all of any's: those there are, and only if they're too few, the rest.)
                if one.is_none() {
                    let some = index.blocks(&tags[0], true, read)?.unwrap_or_default();
                    return list(vec![Left::Blocks(some.into()), Left::Whole]);
                }
            }
            // (Everywhere's, by a tag of few kinds or none: the index's blocks, by their dates.)
            if let (Some(ix), true, None, Some(By::Edited)) = (&self.tags, anywhere && self.edits.says_days(), one, by) {
                let index = self.index_root(ix)?;
                let read = |s| Ok(self.unpacked_of("tags", &ix.parts, &[s])?.remove(0));
                let all = tags.iter().map(|t| index.blocks(t, false, read)).collect::<Res<Vec<_>>>()?;
                let Some(best) = all.into_iter().flatten().min_by_key(|b| b.len()) else { return Ok(None) };
                let at = self.dated_at(self.indexed(&best)?, dates)?;
                return list(at.into_iter().map(|b| Left::Ref(kinds::Ref::block(b))).collect());
            }
            match one {
                Some(t) if by.is_none_or(|by| root.says(by) || by == By::Edited && self.edits.says_days()) => {
                    let (refs, kinds) = self.refs(root, t, tags, area)?;
                    let refs = self.dated(refs, dates)?;
                    return Ok(Some((refs.into_iter().map(Left::Ref).collect(), kinds)));
                }
                _ if by.is_some() || anywhere => return Ok(None),
                _ => {}
            }
        }
        let mut tiles = self.tiles(area)?;
        if !tags.is_empty() {
            let Some(needs) = self.needs(&tiles, tags)? else { return Ok(None) };
            let mut needs = needs.into_iter();
            tiles.retain(|_| needs.next() != Some(0));
        }
        if tiles.len() < 2 {
            return Ok(None);
        }
        // (The deepest first, whose features are the everyday ones: a shallow tile's are a sea's
        // ferries and cables. The smallest of those with some rows; the tiniest last.)
        tiles.sort_by_cached_key(|t| {
            let n = t.end() - t.offset;
            (!self.all_in(area, &t.bbox), ((t.bbox[2] - t.bbox[0]) * 1e5) as i64, n < SOME_ROWS, n)
        });
        list(tiles.into_iter().map(|t| Left::Tile(Box::new(t))).collect())
    }

    /// The rows by the tag index: the by-kind copy's blocks with the tag that's in fewest, if it
    /// has all of one's and they're at most this many bytes; else None.
    fn by_index(&self, tags: &[Tag], area: &Area, points: &[f64; 4], most: u64, dates: &Option<Dates>) -> Res<Option<Vec<Row>>> {
        let Some(ix) = self.tags.as_ref().filter(|_| self.kinds.is_some()) else { return Ok(None) };
        if most < ix.root * 3 / 2 && !self.tags_root.has() {
            return Ok(None); // (Its root alone is most of it.)
        }
        let read = |list: &[(u64, u64)]| self.unpacked_of("tags", &ix.parts, list);
        let root = self.index_root(ix)?;
        let mut best: Option<Vec<u64>> = None;
        for t in tags {
            if let Some(b) = root.blocks(t, false, |s| Ok(read(&[s])?.remove(0)))? {
                if best.as_ref().is_none_or(|had| b.len() < had.len()) {
                    best = Some(b);
                }
            }
        }
        // (Before their pages are read: about what a block is.)
        let Some(blocks) = best.filter(|b| (b.len() as u64).saturating_mul(BLOCK_BYTES) <= most) else { return Ok(None) };
        self.by_blocks(&blocks, tags, area, points, most, dates)
    }
    /// By another tag than the one whose every record the copy has, if it's in under a quarter of
    /// that one's blocks: the index then has all there are of both, whatever else has the tag.
    fn by_rarer(&self, by: &Tag, tags: &[Tag], area: &Area, points: &[f64; 4], dates: &Option<Dates>) -> Res<Option<Vec<Row>>> {
        let Some(ix) = &self.tags else { return Ok(None) };
        let root = self.index_root(ix)?;
        let read = |s| Ok(self.unpacked_of("tags", &ix.parts, &[s])?.remove(0));
        let Some(all) = root.blocks(by, true, read)? else { return Ok(None) };
        let mut best: Option<Vec<u64>> = None;
        for t in tags.iter().filter(|t| *t != by) {
            if let Some(b) = root.blocks(t, true, read)?.filter(|b| b.len() * 4 < best.as_ref().map_or(all.len(), |h| h.len() * 4)) {
                best = Some(b);
            }
        }
        best.map_or(Ok(None), |b| self.by_blocks(&b, tags, area, points, u64::MAX, dates))
    }
    fn by_blocks(&self, blocks: &[u64], tags: &[Tag], area: &Area, points: &[f64; 4], most: u64, dates: &Option<Dates>) -> Res<Option<Vec<Row>>> {
        let at = self.indexed(blocks)?;
        if at.iter().map(|b| b.0.1).sum::<u64>() > most {
            return Ok(None);
        }
        let at = self.dated_at(at, dates)?;
        let found = self.blocks_rows(&at.iter().map(|b| (b.0, &b.1)).collect::<Vec<_>>(), tags, area, points)?;
        Ok(Some(once(found.into_iter().flatten())))
    }

    /// Each tile's parts that may have the tags, as theme bits, by the head columns, or (they
    /// can't say) by their heads; None: only the heads can, of too many to read to say.
    fn needs(&self, tiles: &[TileAt], tags: &[Tag]) -> Res<Option<Vec<u64>>> {
        let Some(c) = &self.columns else { return Ok(None) };
        if tags.is_empty() {
            return Ok(Some(vec![u64::MAX; tiles.len()]));
        }
        let mut all = self.needs.lock().unwrap();
        let at = all.iter().position(|n| n.0 == tags).unwrap_or_else(|| {
            if all.len() >= ASKED_KEPT {
                all.remove(0);
            }
            all.push((tags.to_vec(), HashMap::new()));
            all.len() - 1
        });
        let had = &mut all[at].1;
        let new: Vec<u64> = tiles.iter().map(|t| t.i).filter(|i| !had.contains_key(i)).collect();
        if !new.is_empty() {
            let read = |w: &[Read]| self.host.read_all(w)?.iter().map(|b| unpack(&*self.host, &self.dicts, b)).collect();
            let Some(needs) = c.needs(&new, tags, read, |l| self.unpacked_of("columns", &c.parts, l))? else { return Ok(None) };
            had.extend(new.into_iter().zip(needs));
        }
        Ok(Some(tiles.iter().map(|t| had[&t.i]).collect()))
    }
    /// Where each tile's parts that may have what's wanted are.
    fn parts_wanted(&self, tiles: &[TileAt], tags: &[Tag], area: &Area) -> Res<Vec<Vec<(u64, u64)>>> {
        let needs = match self.needs(tiles, tags)? {
            Some(needs) => needs,
            None => {
                let heads = self.unpacked(&tiles.iter().map(|t| (t.offset, t.head)).collect::<Vec<_>>())?;
                // (A key whose value a head left out: maybe.)
                let may = |p: &Probe| tags.iter().all(|t| match p.0.get(&S(Cow::Borrowed(&t.key))) {
                    Some(v) => t.fits(&v.0),
                    None => p.1.iter().any(|k| k.0 == t.key),
                });
                heads.par_iter().map(|raw| Ok(parse::<Head>("a tile's head", raw)?.probes.iter().filter(|p| may(p)).fold(0, |m, p| m | p.3))).collect::<Res<_>>()?
            }
        };
        let points = self.points_of(&area.bbox);
        Ok(tiles.iter().zip(needs).map(|(t, need)| if need == 0 { Vec::new() } else { t.wanted(need, area, &points) }).collect())
    }
    /// Each tile's huge shapes: by the columns, else its head.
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
    /// Each tile's rows.
    fn in_tiles(&self, tiles: &[TileAt], tags: &[Tag], area: &Area, points: &[f64; 4]) -> Res<Vec<Vec<Row>>> {
        let rows: Vec<(usize, Vec<Row>)> = self.parts_of(tiles, tags, area)?.into_par_iter().map(|(i, bigs, raw, src)| (i, rows_of(&raw, src, tags, &bigs, &area.bbox, points))).collect();
        let mut out = vec![Vec::new(); tiles.len()];
        for (i, r) in rows {
            out[i].extend(r);
        }
        Ok(out)
    }
    /// Of these tiles, the parts that may have what's wanted: which tile's, its huge shapes, its
    /// bytes, and its metadata's block (lastedit.rs).
    pub fn parts_of(&self, tiles: &[TileAt], tags: &[Tag], area: &Area) -> Res<Vec<(usize, Arc<Bigs>, Vec<u8>, u64)>> {
        let parts = self.parts_wanted(tiles, tags, area)?;
        let each: Vec<(usize, (u64, u64))> = parts.iter().enumerate().flat_map(|(i, w)| w.iter().map(move |&p| (i, p))).collect();
        let of: Vec<usize> = (0..tiles.len()).filter(|&i| !parts[i].is_empty()).collect();
        let bigs: HashMap<usize, Arc<Bigs>> = of.iter().copied().zip(self.huge_of(&of.iter().map(|&i| tiles[i].clone()).collect::<Vec<_>>())?).collect();
        let list: Vec<(u64, u64)> = each.iter().map(|e| e.1).collect();
        self.saw(TILES, &list);
        let got = self.unpacked(&list)?;
        Ok(each.iter().zip(got).map(|(&(i, (at, _)), raw)| (i, bigs[&i].clone(), raw, tiles[i].src_of(at))).collect())
    }
    /// The tiles of an area, if it's one to go through some at a time (scan.rs): a region's cut's,
    /// on disk, and more than a few. (Not by a tag the by-kind copy has all of,
    /// by its kinds or the tag index: that's less to read.)
    pub fn scanned(&self, tags: &[Tag], area: Area) -> Res<Option<(Area, Vec<TileAt>)>> {
        if self.region.is_none() {
            return Ok(None);
        }
        let area = Area { bbox: self.had_of(area.bbox), ..area };
        if area.bbox[0] > area.bbox[2] || area.bbox[1] > area.bbox[3] {
            return Ok(None);
        }
        let tiles = self.tiles(&area)?;
        if tiles.len() <= SCAN_MOST {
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
                to.push(Big { kind: b'c', at: at as u64, len });
                continue;
            }
            // (A negative at: another tile wrote it, from this tile's start.)
            let from = if at < 0 { t.offset } else { t.end() };
            to.push(Big { kind: kind.as_bytes()[0], at: from.wrapping_add_signed(at), len });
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
    pub fn bigs_ahead(&self, rows: &[Row]) -> Res<()> {
        let mut had = self.ahead.lock().unwrap();
        let mut want: Vec<(u64, u64)> = rows.iter().filter_map(|r| r.huge.as_ref()).filter_map(|h| h.iter().find(|b| b.kind == b'g').or(h.iter().find(|b| b.kind == b'o'))).filter(|b| !had.contains_key(&b.at)).map(|b| (b.at, b.len as u64)).collect();
        want.sort_unstable();
        want.dedup();
        let got = self.packed_of("tiles", &self.starts, &want)?;
        had.extend(want.iter().map(|w| w.0).zip(got.into_iter().map(Arc::new)));
        Ok(())
    }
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
    r.b.or(r.p.map(|p| [p[0], p[1], p[0], p[1]]))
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
    let middle = || r.b.map(|b| [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0]);
    if huge.is_some_and(|h| r.g.is_some() || r.o.is_none() || h.iter().any(|b| b.kind == b'o')) {
        if let Some(p) = r.p.or_else(middle) {
            return p;
        }
    }
    r.g.as_ref().or(r.o.as_ref()).and_then(label_of).or(r.p).or_else(middle).unwrap_or([0.0, 0.0])
}

fn tile_box(zoom: u32, col: i64, row: i64) -> [f64; 4] {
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
    if get() != 3 {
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
        v[0] = (0..k).map(|_| Part { n: get(), ..Part::default() }).collect();
        v
    }).collect();
    let boxes: Vec<[f64; 4]> = (0..n).map(|i| tile_box(zooms[i], cols[i], rows[i])).collect();
    let blocks: Vec<Vec<u64>> = (1..themes).map(|_| (0..n).map(|_| get()).collect()).collect();
    for (i, parts) in parts.iter_mut().enumerate() {
        for th in 1..themes {
            parts[th] = (0..blocks[th - 1][i]).map(|_| {
                let n = get();
                let mut four = || block_box(&boxes[i], [get(), get(), get(), get()]);
                Part { n, records: Some(four()), points: (th == ROUTES).then(four) }
            }).collect();
        }
        for th in 0..themes {
            if parts[th].is_empty() {
                parts[th].push(Part { n: chunks[th][i], ..Part::default() });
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
