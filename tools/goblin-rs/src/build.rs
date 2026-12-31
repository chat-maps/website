// SPDX-License-Identifier: AGPL-3.0-only
// Pass 2 of tools/goblin/build.mjs: each GOB tile's tagged features as goblin
// records, one JSON file (zstd) per tile, plus index.json and incomplete.json.
// The records, their keys' order and their numbers are the JS build's, to the
// byte; see that file for why each rule is as it is.

use crate::archive::{Archive, TileInfo};
use crate::area::{area_geometry, collection_geometry, AreaIndex};
use crate::geometry::{all_points, bbox_of, grid, label_point, point_geometry, way_coords, way_geometry, Geom, Pt};
use crate::json;
use crate::recbin;
use crate::bytes::ByteReader;
use crate::codec::Ring;
use crate::lossy::{lossy, lossy_geometry, round};
use crate::square::{fit_ring, LIMIT};
use crate::mercator::bbox_from_box;
use crate::points::{gob_box, tiles_over, Grid, PointCache, PAD};
use crate::tile::{coords_of, decode_tile, MemberRef, Str, Tile, NODE, RELATION, WAY};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use rustc_hash::{FxHashMap, FxHashSet};

pub type Tags = Vec<(Str, Str)>;

pub fn get<'a>(tags: &'a Tags, k: &str) -> Option<&'a str> {
    tags.iter().find(|(key, _)| &**key == k).map(|(_, v)| &**v)
}
fn is_building(t: &Tags) -> bool {
    get(t, "building").is_some() || get(t, "building:part").is_some()
}
fn may_contain(t: &Tags) -> bool {
    get(t, "name").is_some_and(|v| !v.is_empty()) || matches!(get(t, "leisure"), Some("park") | Some("playground"))
}

/// A number as a set key, as its JS string is (-0 and 0 alike).
fn key(v: f64) -> u64 {
    if v == 0.0 { 0 } else { v.to_bits() }
}

pub struct Ctx<'a> {
    pub gob: &'a Archive,
    pub strings: Vec<Str>,
    /// Each tile's tagged points, for is_container.
    pub points: PointCache,
    tag: fn(&str) -> bool,
    pub ours: HashSet<u32>,
    /// ONLY=file (goblin-rs layer's OUT.gob.only, #640): the only features to write; the others are there to be seen beside them.
    pub only: Option<HashSet<u64>>,
    pub extra: Mutex<HashSet<u32>>,
    pub extra_max: usize,
    /// Decoded tiles, shared by the threads.
    pub tiles: TileCache,
    /// Relations' shapes (those not in the tiles' records), shared by the threads.
    pub rels: RelCache,
    /// Tiles' export tables, as relations' members want them (member): much smaller
    /// than the tiles, so a big relation's members don't decode their tiles again.
    exports: TileCache<Exports>,
    /// Tiles' exported features as relations' shapes and routes want them (foreign): a
    /// way's coordinates, a node's position, a route's name. Much smaller than the tiles.
    pub members: TileCache<Members>,
    pub incomplete: Mutex<HashMap<u64, Incomplete>>,
    /// Network ways' junctions (#646), if the GOB has way node IDs.
    pub junctions: Option<crate::junctions::Junctions>,
    /// The low-zoom tiles' members, while they're built (Pre).
    pub pre: std::sync::RwLock<Option<Arc<Pre>>>,
    /// Whether there's one (asked for every member: without the lock).
    pub pre_on: std::sync::atomic::AtomicBool,
}

#[derive(Clone)]
pub struct Incomplete {
    pub id: u64,
    pub name: String,
    pub tag: String,
    pub missing: usize,
    pub clipped: bool,
    pub shape: bool,
    pub km: f64,
}

#[derive(Default)]
pub struct Stats {
    pub containers: AtomicU64,
    pub features: AtomicU64,
    pub buildings: AtomicU64,
    pub kept: AtomicU64,
    pub square: AtomicU64,
    pub square_tried: AtomicU64,
    pub bytes: AtomicU64,
    pub done: AtomicUsize,
}

impl Stats {
    fn count_way(&self, k: &Kept) {
        self.square.fetch_add(k.n[0], Ordering::Relaxed);
        self.square_tried.fetch_add(k.n[1], Ordering::Relaxed);
    }
}


impl<'a> Ctx<'a> {
    pub fn new(gob: &'a Archive, points: PointCache, tag: fn(&str) -> bool, tips: &[u32], extra_max: usize, tiles: TileCache, rels: RelCache) -> Ctx<'a> {
        Ctx {
            gob,
            strings: gob.meta.strings.iter().map(|s| Str::global(s)).collect(),
            points,
            tag,
            ours: tips.iter().copied().collect(),
            only: std::env::var("ONLY").ok().filter(|p| !p.is_empty()).map(|p| std::fs::read(&p).unwrap_or_else(|e| panic!("ONLY={p}: {e}")).chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect()),
            extra: Mutex::new(HashSet::new()),
            extra_max,
            tiles,
            rels,
            exports: TileCache::new((std::env::var("EXPORT_CACHE_MB").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(512.0).max(0.0) * 1e6) as u64),
            members: TileCache::new((std::env::var("MEMBER_CACHE_MB").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(1024.0).max(0.0) * 1e6) as u64),
            incomplete: Mutex::new(HashMap::new()),
            junctions: None,
            pre: std::sync::RwLock::new(None),
            pre_on: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// A foreign member, by its tile's export table: its type and ID (the ID None if the
    /// table points past the tile's features). None: no such tile, or not a feature there.
    fn member(&self, tip: i64, tex: i64) -> Option<(u8, Option<u64>)> {
        if let Some(pre) = self.pre() {
            if let Some((_, e)) = pre.of(tip, tex) {
                return e.id;
            }
        }
        let t = u32::try_from(tip).ok()?;
        let ex = EXPORTS.with(|r| {
            recent(r, t, || {
                self.exports.get(t, &|| {
                    let t = self.get_tile(tip)?;
                    Some(exports_of(&t))
                })
            })
        })?;
        if tex < 0 {
            return None;
        }
        *ex.0.get(tex as usize)?
    }

    pub fn rel_kept(&self) -> usize {
        self.rels.lru.lock().unwrap().made
    }

    /// Building relations' rings: square, tried, joined (of ways together).
    pub fn rel_square(&self) -> [u64; 3] {
        self.rels.lru.lock().unwrap().n
    }

    /// A tile, decoded (or from the cache).
    /// A foreign member, by its tile's export table, as walk wants it (None: no such
    /// tile). A relation's from its whole tile, to walk its members in turn.
    fn foreign(&self, tip: i64, tex: i64) -> Option<Found> {
        // (Pre's, if it has it: a relation there only with its members.)
        if let Some(pre) = self.pre() {
            if let Some((t, e)) = pre.of(tip, tex) {
                match e.what {
                    PreWhat::Rel(_, j) => if t.rel(j).is_some() {
                        return Some(Found::Rel(RelRef::Pre(t.clone(), j)));
                    },
                    w => return Some(w.found(t)),
                }
            }
        }
        let m = self.exported(tip)?;
        Some(Self::found_in(&m, (tex >= 0).then(|| m.0.get(tex as usize)).flatten()))
    }

    fn found_in(m: &Arc<Members>, e: Option<&Exported>) -> Found {
        match e {
            None | Some(Exported::Bad) => Found::Bad,
            Some(Exported::Way(g, area)) => Found::Way(g.as_ref().map(|(x, y, b)| coords_of(*x, *y, b)), *area),
            Some(Exported::Node(p)) => Found::Node(*p),
            Some(Exported::Rel(_, j)) => match m.1.contains_key(j) {
                true => Found::Rel(RelRef::Cached(m.clone(), *j)),
                false => Found::Bad,
            },
        }
    }

    fn pre(&self) -> Option<Arc<Pre>> {
        if !self.pre_on.load(Ordering::Acquire) {
            return None;
        }
        self.pre.read().unwrap().clone()
    }

    /// A foreign parent relation, by its tile's export table, if it's a route: its ID and name.
    fn foreign_route(&self, tip: i64, tex: i64) -> Option<(u64, Str)> {
        if let Some(pre) = self.pre() {
            if let Some((_, PreEntry { what: PreWhat::Rel(r, _), .. })) = pre.of(tip, tex) {
                return r.map(|(id, name)| (id, Str::from(name)));
            }
        }
        match self.exported(tip)?.0.get(usize::try_from(tex).ok()?)? {
            Exported::Rel(r, _) => r.clone(),
            _ => None,
        }
    }

    fn exported(&self, tip: i64) -> Option<Arc<Members>> {
        let t = u32::try_from(tip).ok()?;
        MEMBERS.with(|r| recent(r, t, || self.members.get(t, &|| self.get_tile(tip).map(|t| Members::of(&t, &self.strings)))))
    }

    fn load(&self, tip: u32) -> Option<Arc<Tile>> {
        let info: TileInfo = *self.gob.info.get(&tip)?;
        self.tiles.get(tip, &|| decode_tile(self.gob.tile_bytes(tip).ok()?, &info.bounds).ok())
    }

    /// A tile's tagged points, by cell. (Its tile kept too: built in the order of
    /// where they are, a neighbour's is wanted again soon, to build it.)
    fn grid(&self, tip: u32) -> Arc<Grid> {
        self.points.get(tip, &|| self.load(tip).map_or_else(|| Grid::new(&[]), |t| Grid::of(&t, &self.strings, self.tag)))
    }

    /// Anything tagged inside (but not on its outline)? `me`: its own point's
    /// key; `tip`: the tile it is in. (build.mjs isContainer, whose grid holds every
    /// tile's points; a point inside g's box is in a tile that meets the box.)
    pub fn is_container(&self, g: &Geom, me: f64, tip: u32) -> bool {
        if !matches!(g, Geom::Polygon(_) | Geom::MultiPolygon(_)) {
            return false;
        }
        let t0 = std::time::Instant::now();
        let bb = bbox_of(g);
        let [w, s, e, n] = bb;
        let mut pts = Vec::new();
        all_points(g, &mut pts);
        let corners: HashSet<(u64, u64)> = pts.iter().map(|&p| { let [x, y] = grid(p); (key(x), key(y)) }).collect();
        let mut index: Option<AreaIndex> = None;
        let mut inside = |x: f64, y: f64, k: f64| {
            !(k == me || x < w || x > e || y < s || y > n || corners.contains(&(key(x), key(y)))) && index.get_or_insert_with(|| AreaIndex::new(g)).contains(x, y)
        };
        // Its own tile first, then those cached, then the rest.
        let mut found = self.grid(tip).any(bb, &|| self.load(tip).expect("build: a tile with points gone"), &mut inside);
        let mut beyond = false;
        if !found {
            let mut tips = tiles_over(self.gob, &gob_box(bb, PAD), &|t| t != tip && self.ours.contains(&t));
            tips.sort_by_key(|&t| !self.points.contains(t));
            for t in tips {
                beyond = true;
                if self.grid(t).any(bb, &|| self.load(t).expect("build: a tile with points gone"), &mut inside) {
                    found = true;
                    break;
                }
            }
        }
        let st = &self.points.stats;
        let ns = t0.elapsed().as_nanos() as u64;
        st.checks.fetch_add(1, Ordering::Relaxed);
        st.check_ns.fetch_add(ns, Ordering::Relaxed);
        if beyond {
            st.checks_beyond.fetch_add(1, Ordering::Relaxed);
            st.check_beyond_ns.fetch_add(ns, Ordering::Relaxed);
        }
        found
    }

    /// A tile, for a relation's members: past EXTRA tiles beyond the build's, none.
    fn get_tile(&self, tip: i64) -> Option<Arc<Tile>> {
        let tip = u32::try_from(tip).ok()?;
        if !self.ours.contains(&tip) {
            let mut extra = self.extra.lock().unwrap();
            if !extra.contains(&tip) {
                if extra.len() >= self.extra_max {
                    return None;
                }
                extra.insert(tip);
            }
        }
        self.load(tip)
    }

    fn note_incomplete(&self, id: u64, tags: &Tags, bb: &[f64; 4], res: &RelGeom) {
        if res.incomplete == 0 && !res.clipped {
            return;
        }
        let mut inc = self.incomplete.lock().unwrap();
        if inc.contains_key(&id) {
            return;
        }
        let tag = ["route", "boundary", "type"].iter().find_map(|k| get(tags, k).filter(|v| !v.is_empty()).map(|v| format!("{k}={v}"))).unwrap_or_default();
        let name = get(tags, "name").filter(|v| !v.is_empty()).or_else(|| get(tags, "ref").filter(|v| !v.is_empty())).unwrap_or("").to_string();
        let across = ((bb[2] - bb[0]) * libm::cos(((bb[1] + bb[3]) / 2.0) * std::f64::consts::PI / 180.0)).max(bb[3] - bb[1]);
        let km = crate::jsmath::round(across * 111.0);
        inc.insert(id, Incomplete { id, name, tag, missing: res.incomplete, clipped: res.clipped, shape: res.geometry.is_some(), km });
    }
}

/// The last few a thread asked a TileCache for, kept by it: a tile's features ask for the
/// same few neighbours' again and again, each time the one lock all the threads share. One in
/// 64 asks the cache anyway, so that what's in use here isn't its least recently used.
struct Recent<T> {
    /// (None: no such tile, as the cache said.)
    held: [Option<(u32, Option<Arc<T>>)>; 8],
    asked: u32,
}
type RecentCell<T> = std::cell::RefCell<Recent<T>>;
thread_local! {
    static EXPORTS: RecentCell<Exports> = const { std::cell::RefCell::new(Recent { held: [const { None }; 8], asked: 0 }) };
    static MEMBERS: RecentCell<Members> = const { std::cell::RefCell::new(Recent { held: [const { None }; 8], asked: 0 }) };
}
fn recent<T>(r: &RecentCell<T>, tip: u32, get: impl FnOnce() -> Option<Arc<T>>) -> Option<Arc<T>> {
    let at = tip as usize % 8;
    {
        let mut r = r.borrow_mut();
        r.asked = r.asked.wrapping_add(1);
        if r.asked % 64 != 0 {
            if let Some((t, v)) = &r.held[at] {
                if *t == tip {
                    return v.clone();
                }
            }
        }
    }
    // (Not borrowed while it's made, which may ask for others.)
    let v = get();
    r.borrow_mut().held[at] = Some((tip, v.clone()));
    v
}

#[derive(Default)]
pub struct TileStats {
    pub hits: AtomicU64,
    pub misses: AtomicU64,
    /// Misses that waited for another thread decoding the same tile.
    pub waits: AtomicU64,
    pub evictions: AtomicU64,
    pub peak_bytes: AtomicU64,
    /// Reading, inflating and decoding (thread time).
    pub decode_ns: AtomicU64,
}

/// Relations' shapes by id, the least recently used dropped past `budget` bytes
/// (made again if wanted again: the same). Each counted once (rel_kept, rel_square).
pub struct RelCache {
    lru: Mutex<RelLru>,
    pub budget: u64,
    pub hits: AtomicU64,
    pub misses: AtomicU64,
    pub evictions: AtomicU64,
    pub peak_bytes: AtomicU64,
}

struct RelLru {
    /// Each relation's shape, its last use, and the bytes it was counted at.
    map: HashMap<u64, (Option<Arc<Kept>>, u64, u64)>,
    by_stamp: BTreeMap<u64, u64>,
    stamp: u64,
    bytes: u64,
    /// Every relation made (bits: the planet's 16 million were 0.3 GB as a HashSet), how
    /// many, and their rings' counts (Kept.n).
    seen: crate::junctions::Bits,
    made: usize,
    n: [u64; 3],
}

impl RelCache {
    pub fn new(budget: u64) -> RelCache {
        let lru = RelLru { map: HashMap::new(), by_stamp: BTreeMap::new(), stamp: 0, bytes: 0, seen: crate::junctions::Bits::new(1 << 33), made: 0, n: [0; 3] };
        RelCache { lru: Mutex::new(lru), budget, hits: AtomicU64::new(0), misses: AtomicU64::new(0), evictions: AtomicU64::new(0), peak_bytes: AtomicU64::new(0) }
    }

    /// Relation id's shape (None: none), if held.
    fn get(&self, id: u64) -> Option<Option<Arc<Kept>>> {
        let mut l = self.lru.lock().unwrap();
        let l = &mut *l;
        l.stamp += 1;
        let e = l.map.get_mut(&id)?;
        l.by_stamp.remove(&e.1);
        e.1 = l.stamp;
        l.by_stamp.insert(l.stamp, id);
        self.hits.fetch_add(1, Ordering::Relaxed);
        Some(e.0.clone())
    }

    /// Hold relation id's shape, just made (or the one another thread made meanwhile).
    fn put(&self, id: u64, k: Option<Arc<Kept>>) -> Option<Arc<Kept>> {
        self.misses.fetch_add(1, Ordering::Relaxed);
        let bytes = k.as_ref().map_or(64, |k| kept_bytes(k));
        let mut gone = Vec::new();
        let mut l = self.lru.lock().unwrap();
        let l = &mut *l;
        if let Some(e) = l.map.get(&id) {
            return e.0.clone();
        }
        if !l.seen.set(id) {
            l.made += 1;
            if let Some(k) = &k {
                for i in 0..3 {
                    l.n[i] += k.n[i];
                }
            }
        }
        l.stamp += 1;
        l.map.insert(id, (k.clone(), l.stamp, bytes));
        l.by_stamp.insert(l.stamp, id);
        l.bytes += bytes;
        // (Never the one just put: it's wanted now.)
        while l.bytes > self.budget && l.map.len() > 1 {
            let Some((_, old)) = l.by_stamp.pop_first() else { break };
            let (g, _, b) = l.map.remove(&old).unwrap();
            l.bytes -= b;
            gone.push(g);
            self.evictions.fetch_add(1, Ordering::Relaxed);
        }
        self.peak_bytes.fetch_max(l.bytes, Ordering::Relaxed);
        drop(l);
        drop(gone);
        k
    }

    /// Shapes held, and their bytes.
    pub fn len(&self) -> (usize, u64) {
        let l = self.lru.lock().unwrap();
        (l.map.len(), l.bytes)
    }
}

/// About the heap a kept shape takes.
fn kept_bytes(k: &Kept) -> u64 {
    fn geom(g: &Geom) -> u64 {
        let line = |ps: &Vec<Pt>| 24 + 16 * ps.len() as u64;
        let rings = |rs: &Vec<Vec<Pt>>| 24 + rs.iter().map(line).sum::<u64>();
        match g {
            Geom::Point(_) => 0,
            Geom::MultiPoint(ps) | Geom::LineString(ps) => line(ps),
            Geom::MultiLineString(rs) | Geom::Polygon(rs) => rings(rs),
            Geom::MultiPolygon(ps) => 24 + ps.iter().map(rings).sum::<u64>(),
            Geom::GeometryCollection(gs) => 24 + gs.iter().map(|g| std::mem::size_of::<Geom>() as u64 + geom(g)).sum::<u64>(),
        }
    }
    let sq = k.sq.as_ref().map_or(0, |rs| 24 + rs.iter().map(|r| std::mem::size_of::<Ring>() as u64 + if let Ring::Square(v, n) = r { 8 * (v.len() + n.len()) as u64 } else { 0 }).sum::<u64>());
    // (The Arcs, the Geom and the map's entry: 64.)
    64 + std::mem::size_of::<Geom>() as u64 + geom(&k.g) + sq
}

/// A tile's slot: filled once, by whichever thread wanted it first (others wait).
type Slot<T> = Arc<OnceLock<Option<Arc<T>>>>;

/// A tile's export table: per tex, its feature's type and ID (Ctx::member).
pub struct Exports(Vec<Option<(u8, Option<u64>)>>);

impl HeapBytes for Exports {
    fn heap_bytes(&self) -> usize {
        64 + self.0.capacity() * std::mem::size_of::<Option<(u8, Option<u64>)>>()
    }
}

/// A tile's exported feature, as Ctx::foreign and foreign_route want it.
pub enum Exported {
    /// Not a feature of the tile.
    Bad,
    /// Its coordinates as its tile holds them (Tile::way_geom; None: no geometry), and
    /// whether it's an area.
    Way(Option<(i32, i32, Box<[u8]>)>, bool),
    Node(Option<(i32, i32)>),
    /// A relation: its ID and name, if it's a route; and where it is in its tile (for
    /// Members' rels).
    Rel(Option<(u64, Str)>, u32),
}

/// A tile's exported features, per tex; and its relations, those exported and those they lead to.
pub struct Members(Vec<Exported>, HashMap<u32, RelEntry>);

/// A relation of a member tile, as walk wants it without the tile (#317's caches left
/// these to decode their whole tile): the exported ones, and the relations in the same
/// tile that they have as members.
pub struct RelEntry {
    id: u64,
    /// None: no member table.
    members: Option<Box<[(Str, Target)]>>,
}

/// A relation's member, as RelEntry keeps it.
enum Target {
    Bad,
    Way(Option<(i32, i32, Box<[u8]>)>, bool),
    Node(Option<(i32, i32)>),
    Foreign(i64, i64),
    /// A relation in the same tile: a key of Members' rels.
    Local(u32),
}

impl Members {
    fn of(t: &Tile, strings: &[Str]) -> Members {
        Members(t.exports.iter().map(|&j| exported_of(t, strings, j)).collect(), rel_entries(t, strings))
    }
}

/// The tile's feature j (an export table's entry) as Members keeps it.
fn exported_of(t: &Tile, strings: &[Str], j: i32) -> Exported {
    if j < 0 || j as usize >= t.count() {
        return Exported::Bad;
    }
    let j = j as usize;
    match t.type_of(j) {
        WAY => Exported::Way(t.way_geom(j), t.is_area(j)),
        NODE => Exported::Node(t.node_xy(j)),
        _ => Exported::Rel(
            t.tags(j, strings).and_then(|tags| {
                let name = get(&tags, "name")?;
                (get(&tags, "type") == Some("route")).then(|| (t.ids[j], Str::from(name)))
            }),
            j as u32,
        ),
    }
}

/// The tile's exported relations, and the relations of the tile they have as members, in turn.
fn rel_entries(t: &Tile, strings: &[Str]) -> HashMap<u32, RelEntry> {
    rel_entries_from(t, strings, t.exports.iter().filter(|&&j| j >= 0 && (j as usize) < t.count() && !matches!(t.type_of(j as usize), WAY | NODE)).map(|&j| j as u32).collect())
}

/// Relations `todo` of the tile, and the relations of the tile they have as members, in turn.
fn rel_entries_from(t: &Tile, strings: &[Str], mut todo: Vec<u32>) -> HashMap<u32, RelEntry> {
    let mut out = HashMap::new();
    while let Some(j) = todo.pop() {
        if out.contains_key(&j) {
            continue;
        }
        let members = t.relation(j as usize).is_some_and(|r| r.has_members()).then(|| {
            t.members(j as usize, strings)
                .into_iter()
                .map(|m| {
                    let target = match m.r {
                        MemberRef::Foreign { tip, tex } => Target::Foreign(tip, tex),
                        MemberRef::Local(l) if (l as usize) >= t.count() => Target::Bad,
                        MemberRef::Local(l) => match t.type_of(l as usize) {
                            WAY => Target::Way(t.way_geom(l as usize), t.is_area(l as usize)),
                            NODE => Target::Node(t.node_xy(l as usize)),
                            _ => {
                                todo.push(l);
                                Target::Local(l)
                            }
                        },
                    };
                    (m.role, target)
                })
                .collect()
        });
        out.insert(j, RelEntry { id: t.ids[j as usize], members });
    }
    out
}

/// The low-zoom tiles' relations' foreign members, each tile they're in decoded once (#809:
/// built as they wanted them, each a relation spanning a continent, the same tiles were
/// decoded again and again, past what the caches hold: 6 times each, on a few of Europe's).
/// Each tile's: only the exports wanted (and the relations they lead to), with their types
/// and IDs (member's). What it hasn't, Ctx reads as before: never an answer that the tile
/// itself wouldn't give.
#[derive(Default)]
pub struct Pre {
    tiles: FxHashMap<u32, Arc<PreTile>>,
    pub refs: usize,
}

/// A tile's of Pre, packed: the planet's low-zoom tiles want millions of features at once.
/// (As maps of Exported and RelEntry, some 130 bytes each beside their shapes'.)
#[derive(Default)]
pub struct PreTile {
    /// Its exports wanted, by tex, and where each's entry is (put_export); its relations, by
    /// their places in the tile, and theirs (put_rel). Sorted.
    exports: Vec<(u32, u32)>,
    rels: Vec<(u32, u32)>,
    buf: Vec<u8>,
}
/// An export's entry: its type and ID (as Ctx::member says them), and what it is.
struct PreEntry<'a> {
    id: Option<(u8, Option<u64>)>,
    what: PreWhat<'a>,
}
/// Exported's, read from a PreTile. (A way's shape: way_geom's, its points' bytes from there on.)
enum PreWhat<'a> {
    Bad,
    Way(Option<(i32, i32, &'a [u8])>, bool),
    Node(Option<(i32, i32)>),
    Rel(Option<(u64, &'a str)>, u32),
}
/// Target's.
enum PreTarget<'a> {
    Here(PreWhat<'a>),
    Foreign(i64, i64),
    Local(u32),
}

impl PreWhat<'_> {
    /// As walk wants it (not a relation: that's its tile's, RelRef::Pre).
    fn found(&self, t: &Arc<PreTile>) -> Found {
        match self {
            PreWhat::Bad => Found::Bad,
            PreWhat::Way(g, area) => Found::Way(g.map(|(x, y, b)| coords_of(x, y, b)), *area),
            PreWhat::Node(p) => Found::Node(*p),
            PreWhat::Rel(_, j) => Found::Rel(RelRef::Pre(t.clone(), *j)),
        }
    }
}

// An entry's first byte: what it is (these), then for a way whether it's an area; for a member
// whether its role is written (else the last one's), for an export how much of its ID is known.
const P_BAD: u8 = 0;
const P_WAY: u8 = 1;
const P_NO_WAY: u8 = 2;
const P_NODE: u8 = 3;
const P_NO_NODE: u8 = 4;
const P_REL: u8 = 5;
const P_ROUTE: u8 = 6; // (a relation, with its ID and name)
const P_FOREIGN: u8 = 7;
const P_AREA: u8 = 8;
const P_ROLE: u8 = 16;
const P_TYPE: u8 = 16;
const P_ID: u8 = 32;

fn put_xy(b: &mut Vec<u8>, (x, y): (i32, i32)) {
    b.extend_from_slice(&x.to_le_bytes());
    b.extend_from_slice(&y.to_le_bytes());
}
fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}
fn put_text(b: &mut Vec<u8>, s: &str) {
    recbin::uv(b, s.len() as u64);
    b.extend_from_slice(s.as_bytes());
}
fn text<'a>(r: &mut ByteReader<'a>) -> &'a str {
    let n = r.varint() as usize;
    r.p += n;
    std::str::from_utf8(&r.buf[r.p - n..r.p]).unwrap()
}
/// An export's entry: feature j of the tile (exported_of's).
fn put_export(b: &mut Vec<u8>, t: &Tile, strings: &[Str], j: i32) {
    let id = if j < 0 { None } else { let j = j as usize; Some((t.type_of(j), (j < t.count()).then(|| t.ids[j]))) };
    let head = b.len();
    b.push(match id { None => 0, Some((_, None)) => P_TYPE, Some(_) => P_TYPE | P_ID });
    if let Some((ty, id)) = id {
        b.push(ty);
        if let Some(id) = id {
            recbin::uv(b, id);
        }
    }
    b[head] |= match exported_of(t, strings, j) {
        Exported::Bad => P_BAD,
        Exported::Way(g, area) => put_way(b, g, area),
        Exported::Node(p) => put_node(b, p),
        Exported::Rel(route, j) => {
            recbin::uv(b, j as u64);
            match route {
                Some((id, name)) => {
                    recbin::uv(b, id);
                    put_text(b, &name);
                    P_ROUTE
                }
                None => P_REL,
            }
        }
    };
}
fn put_way(b: &mut Vec<u8>, g: Option<(i32, i32, Box<[u8]>)>, area: bool) -> u8 {
    let area = if area { P_AREA } else { 0 };
    let Some((x, y, points)) = g else { return P_NO_WAY | area };
    put_xy(b, (x, y));
    b.extend_from_slice(&points);
    P_WAY | area
}
fn put_node(b: &mut Vec<u8>, p: Option<(i32, i32)>) -> u8 {
    let Some(p) = p else { return P_NO_NODE };
    put_xy(b, p);
    P_NODE
}
/// What `kind` says is next.
fn pre_what<'a>(r: &mut ByteReader<'a>, kind: u8) -> PreWhat<'a> {
    let xy = |r: &mut ByteReader| {
        r.p += 8;
        (i32::from_le_bytes(r.buf[r.p - 8..r.p - 4].try_into().unwrap()), i32::from_le_bytes(r.buf[r.p - 4..r.p].try_into().unwrap()))
    };
    match kind & 7 {
        P_WAY => {
            let (x, y) = xy(r);
            let from = r.p;
            let n = r.varint();
            r.skip_varints(2 * n);
            PreWhat::Way(Some((x, y, &r.buf[from..r.p])), kind & P_AREA != 0)
        }
        P_NO_WAY => PreWhat::Way(None, kind & P_AREA != 0),
        P_NODE => PreWhat::Node(Some(xy(r))),
        P_NO_NODE => PreWhat::Node(None),
        P_REL => PreWhat::Rel(None, r.varint() as u32),
        P_ROUTE => {
            let j = r.varint() as u32;
            PreWhat::Rel(Some((r.varint(), text(r))), j)
        }
        _ => PreWhat::Bad,
    }
}
/// A relation's entry (rel_entries_from's): its ID; its members, one more than how many (0:
/// no member table), each its first byte, its role if not the last one's, and what it is.
fn put_rel(b: &mut Vec<u8>, e: RelEntry) {
    recbin::uv(b, e.id);
    let Some(members) = e.members else { return b.push(0) };
    recbin::uv(b, members.len() as u64 + 1);
    let mut last: Option<Str> = None;
    for (role, target) in members.into_vec() {
        let head = b.len();
        b.push(0);
        if last.as_deref() != Some(&*role) {
            b[head] = P_ROLE;
            put_text(b, &role);
            last = Some(role);
        }
        b[head] |= match target {
            Target::Bad => P_BAD,
            Target::Way(g, area) => put_way(b, g, area),
            Target::Node(p) => put_node(b, p),
            Target::Local(l) => {
                recbin::uv(b, l as u64);
                P_REL
            }
            Target::Foreign(tip, tex) => {
                recbin::uv(b, zigzag(tip));
                recbin::uv(b, zigzag(tex));
                P_FOREIGN
            }
        };
    }
}
/// A relation's members, from its entry: each one's role and what it is.
fn each_pre_member<'a>(mut r: ByteReader<'a>, mut each: impl FnMut(&'a str, PreTarget<'a>)) {
    r.varint();
    let mut role = "";
    for _ in 1..r.varint() {
        let kind = r.u8();
        if kind & P_ROLE != 0 {
            role = text(&mut r);
        }
        each(role, match kind & 7 {
            P_FOREIGN => {
                let tip = r.svarint();
                PreTarget::Foreign(tip, r.svarint())
            }
            P_REL => PreTarget::Local(r.varint() as u32),
            _ => PreTarget::Here(pre_what(&mut r, kind)),
        });
    }
}

impl PreTile {
    /// Its relation j's entry.
    fn rel(&self, j: u32) -> Option<ByteReader<'_>> {
        let i = self.rels.binary_search_by_key(&j, |r| r.0).ok()?;
        Some(ByteReader::new(&self.buf, self.rels[i].1 as usize))
    }
    fn export(&self, tex: u32) -> Option<PreEntry<'_>> {
        let i = self.exports.binary_search_by_key(&tex, |e| e.0).ok()?;
        let mut r = ByteReader::new(&self.buf, self.exports[i].1 as usize);
        let kind = r.u8();
        let id = (kind & P_TYPE != 0).then(|| {
            let ty = r.u8();
            (ty, (kind & P_ID != 0).then(|| r.varint()))
        });
        Some(PreEntry { id, what: pre_what(&mut r, kind) })
    }
    /// More of the same tile's. (What both have, the same: the first's kept.)
    fn add(&mut self, more: PreTile) {
        if self.buf.is_empty() {
            *self = more;
            return;
        }
        let from = u32::try_from(self.buf.len() + more.buf.len()).expect("a tile's members past 4 GB") - more.buf.len() as u32;
        self.buf.extend_from_slice(&more.buf);
        for (all, more) in [(&mut self.exports, more.exports), (&mut self.rels, more.rels)] {
            all.extend(more.into_iter().map(|(k, at)| (k, at + from)));
            all.sort_unstable();
            all.dedup_by_key(|e| e.0);
            all.shrink_to_fit();
        }
        self.buf.shrink_to_fit();
    }
}

/// A feature wanted: its tile, its tex there, and whether, a relation, it's to be walked. (One
/// number, for the sets of the planet's millions: tip, tex, walked.)
type Ref = u64;
fn ref_of((tip, tex, walked): (i64, i64, bool)) -> Option<Ref> {
    let (Ok(tip), Ok(tex)) = (u32::try_from(tip), u32::try_from(tex)) else { return None };
    (tip < 1 << 31).then_some((tip as u64) << 33 | (tex as u64) << 1 | walked as u64)
}
/// What a tile had of what was wanted, and what that leads to.
type Taken = (PreTile, Vec<Ref>);

/// A Pre being found, a round at a time: the refs wanted, by tile, and what they found.
/// A pass decoding every tile anyway (Junctions::find) can offer each tile as it goes:
/// what's wanted of it is taken then, the refs that leads to wanted in turn (of tiles
/// still to come, taken as they come). finish loads the tiles for what's left.
pub struct Feed {
    state: Mutex<FeedState>,
    fed: AtomicUsize,
}
#[derive(Default)]
struct FeedState {
    want: FxHashMap<u32, Vec<(u32, bool)>>,
    seen: FxHashSet<Ref>,
    refs: usize,
    got: FxHashMap<u32, PreTile>,
}

impl FeedState {
    /// Refs wanted, each once (walked once wanted walked).
    fn add(&mut self, todo: Vec<Ref>) {
        for r in todo {
            if self.seen.contains(&(r | 1)) || !self.seen.insert(r) {
                continue;
            }
            // (Wanted before, not walked: one ref still.)
            if r & 1 == 0 || !self.seen.remove(&(r & !1)) {
                self.refs += 1;
            }
            self.want.entry((r >> 33) as u32).or_default().push(((r >> 1) as u32, r & 1 != 0));
        }
    }

    fn put(&mut self, tip: u32, (got, next): Taken) {
        self.got.entry(tip).or_default().add(got);
        self.add(next);
    }
}

impl Feed {
    pub fn new(low: &[u32], strings: &[Str], load: &(dyn Fn(u32) -> Option<Tile> + Sync)) -> Feed {
        use rayon::prelude::*;
        let mut state = FeedState::default();
        // (Some tiles' at a time, each tile's once: all of them are tens of millions.)
        for some in low.chunks(64) {
            let todo: Vec<Vec<Ref>> = some.par_iter().map(|&tip| {
                let mut v: Vec<Ref> = load(tip).map_or_else(Vec::new, |t| Pre::first_refs(&t, strings).into_iter().filter_map(ref_of).collect());
                v.sort_unstable();
                v.dedup();
                v
            }).collect();
            todo.into_iter().for_each(|v| state.add(v));
        }
        Feed { state: Mutex::new(state), fed: AtomicUsize::new(0) }
    }

    /// A tile, decoded: what's wanted of it so far (and what that leads to in it).
    pub fn offer(&self, tip: u32, t: &Tile, strings: &[Str]) {
        let mut any = false;
        loop {
            let Some(texs) = self.state.lock().unwrap().want.remove(&tip) else { break };
            any = true;
            let taken = Pre::take(t, strings, &texs);
            self.state.lock().unwrap().put(tip, taken);
        }
        if any {
            self.fed.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// The tiles offered that were wanted.
    pub fn fed(&self) -> usize {
        self.fed.load(Ordering::Relaxed)
    }

    pub fn finish(self, strings: &[Str], load: &(dyn Fn(u32) -> Option<Tile> + Sync)) -> Pre {
        use rayon::prelude::*;
        let mut st = self.state.into_inner().unwrap();
        while !st.want.is_empty() {
            let round: Vec<(u32, Taken)> = std::mem::take(&mut st.want).into_par_iter().filter_map(|(tip, texs)| Some((tip, Pre::take(&load(tip)?, strings, &texs)))).collect();
            for (tip, taken) in round {
                st.put(tip, taken);
            }
        }
        Pre { tiles: st.got.into_iter().map(|(tip, t)| (tip, Arc::new(t))).collect(), refs: st.refs }
    }
}

impl Pre {
    /// A tile's relations' foreign members, and its features' foreign parents: (tip, tex,
    /// whether a relation there is walked: a parent's isn't).
    pub fn first_refs(t: &Tile, strings: &[Str]) -> Vec<(i64, i64, bool)> {
        let mut v = Vec::new();
        for j in 0..t.count() {
            for p in t.parent_relations(j) {
                if let MemberRef::Foreign { tip, tex } = p {
                    v.push((tip, tex, false));
                }
            }
            if t.type_of(j) == RELATION && t.relation(j).is_some_and(|r| r.has_members()) {
                for m in t.members(j, strings) {
                    if let MemberRef::Foreign { tip, tex } = m.r {
                        v.push((tip, tex, true));
                    }
                }
            }
        }
        v
    }

    /// Of the tiles `low` (decoded with `load`, which decodes any tile): first_refs; then,
    /// of those that are relations, their members, in turn (as walk would go). On every
    /// core, a tile at a time.
    pub fn build(low: &[u32], strings: &[Str], load: &(dyn Fn(u32) -> Option<Tile> + Sync)) -> Pre {
        Feed::new(low, strings, load).finish(strings, load)
    }

    /// What of `t` the refs `texs` want: each one's entry, the relations' among those walked,
    /// and their members in other tiles, the next round's refs.
    fn take(t: &Tile, strings: &[Str], texs: &[(u32, bool)]) -> Taken {
        let (mut got, mut walk, mut next) = (PreTile::default(), Vec::new(), Vec::new());
        for &(x, walked) in texs {
            let Some(&j) = t.exports.get(x as usize) else { continue };
            got.exports.push((x, got.buf.len() as u32));
            put_export(&mut got.buf, t, strings, j);
            if walked && j >= 0 && (j as usize) < t.count() && t.type_of(j as usize) == RELATION {
                walk.push(j as u32);
            }
        }
        for (j, e) in rel_entries_from(t, strings, walk) {
            next.extend(e.members.iter().flat_map(|ms| ms.iter()).filter_map(|(_, target)| match target {
                Target::Foreign(tip, tex) => ref_of((*tip, *tex, true)),
                _ => None,
            }));
            got.rels.push((j, got.buf.len() as u32));
            put_rel(&mut got.buf, e);
        }
        got.exports.sort_unstable();
        got.exports.dedup_by_key(|e| e.0);
        got.rels.sort_unstable();
        got.exports.shrink_to_fit();
        got.rels.shrink_to_fit();
        got.buf.shrink_to_fit();
        (got, next)
    }

    /// A feature's entry, and its tile's. None: not here.
    fn of(&self, tip: i64, tex: i64) -> Option<(&Arc<PreTile>, PreEntry<'_>)> {
        let t = self.tiles.get(&u32::try_from(tip).ok()?)?;
        Some((t, t.export(u32::try_from(tex).ok()?)?))
    }
    pub fn tile_count(&self) -> usize {
        self.tiles.len()
    }

    /// About its bytes on the heap.
    pub fn heap_bytes(&self) -> usize {
        self.tiles.values().map(|t| 96 + 8 * (t.exports.capacity() + t.rels.capacity()) + t.buf.capacity()).sum()
    }
}

impl HeapBytes for Members {
    fn heap_bytes(&self) -> usize {
        let target = |m: &(Str, Target)| 48 + match &m.1 { Target::Way(Some((_, _, b)), _) => b.len(), _ => 0 };
        64 + self.0.capacity() * std::mem::size_of::<Exported>()
            + self.0.iter().map(|e| match e { Exported::Way(Some((_, _, b)), _) => b.len() + 16, Exported::Rel(Some((_, n)), _) => n.len() + 32, _ => 0 }).sum::<usize>()
            + self.1.values().map(|r| 64 + r.members.as_ref().map_or(0, |ms| ms.iter().map(target).sum())).sum::<usize>()
    }
}

/// What a cached thing holds on the heap, in bytes (about), for the cache's budget.
pub trait HeapBytes {
    fn heap_bytes(&self) -> usize;
}

impl HeapBytes for Tile {
    fn heap_bytes(&self) -> usize {
        Tile::heap_bytes(self)
    }
}

struct TileLru<T> {
    /// Each tile's slot, its last use, and the bytes it was counted at.
    map: HashMap<u32, (Slot<T>, u64, u64)>,
    by_stamp: BTreeMap<u64, u32>,
    stamp: u64,
    bytes: u64,
}

/// Decoded GOB tiles (or what's made of them), the least recently used
/// dropped past `budget` bytes (heap_bytes). Evicted tiles are dropped outside the lock.
/// A tile's export table, as member() wants it: each entry's type and ID.
fn exports_of(t: &Tile) -> Exports {
    Exports(t.exports.iter().map(|&j| if j < 0 { None } else { let j = j as usize; Some((t.type_of(j), if j < t.count() { Some(t.ids[j]) } else { None })) }).collect())
}

pub struct TileCache<T: HeapBytes = Tile> {
    lru: Mutex<TileLru<T>>,
    pub budget: u64,
    pub stats: TileStats,
}

impl<T: HeapBytes> TileCache<T> {
    pub fn new(budget: u64) -> TileCache<T> {
        TileCache { lru: Mutex::new(TileLru { map: HashMap::new(), by_stamp: BTreeMap::new(), stamp: 0, bytes: 0 }), budget, stats: TileStats::default() }
    }

    /// A tile, from the cache or made with `make` (None: not cached either).
    pub fn get(&self, tip: u32, make: &dyn Fn() -> Option<T>) -> Option<Arc<T>> {
        let slot = {
            let mut l = self.lru.lock().unwrap();
            l.stamp += 1;
            let stamp = l.stamp;
            if let Some((slot, old, _)) = l.map.get_mut(&tip) {
                let (slot, old) = (slot.clone(), std::mem::replace(old, stamp));
                l.by_stamp.remove(&old);
                l.by_stamp.insert(stamp, tip);
                slot
            } else {
                let slot: Slot<T> = Arc::new(OnceLock::new());
                l.map.insert(tip, (slot.clone(), stamp, 0));
                l.by_stamp.insert(stamp, tip);
                slot
            }
        };
        if let Some(t) = slot.get() {
            self.stats.hits.fetch_add(1, Ordering::Relaxed);
            return t.clone();
        }
        let mut made = false;
        let t = slot
            .get_or_init(|| {
                made = true;
                let t0 = std::time::Instant::now();
                let t = make().map(Arc::new);
                self.stats.decode_ns.fetch_add(t0.elapsed().as_nanos() as u64, Ordering::Relaxed);
                t
            })
            .clone();
        if !made {
            // (Another thread was decoding it.)
            self.stats.waits.fetch_add(1, Ordering::Relaxed);
            self.stats.hits.fetch_add(1, Ordering::Relaxed);
            return t;
        }
        self.stats.misses.fetch_add(1, Ordering::Relaxed);
        let bytes = t.as_ref().map_or(64, |t| t.heap_bytes() as u64);
        let mut gone: Vec<Slot<T>> = Vec::new();
        {
            let mut l = self.lru.lock().unwrap();
            let l = &mut *l;
            // (Still ours: not evicted, while it was made, and made again.)
            if let Some(e) = l.map.get_mut(&tip).filter(|e| Arc::ptr_eq(&e.0, &slot)) {
                e.2 = bytes;
                l.bytes += bytes;
            }
            while l.bytes > self.budget {
                let Some((_, old)) = l.by_stamp.pop_first() else { break };
                let (s, _, b) = l.map.remove(&old).unwrap();
                l.bytes -= b;
                gone.push(s);
                self.stats.evictions.fetch_add(1, Ordering::Relaxed);
            }
            self.stats.peak_bytes.fetch_max(l.bytes, Ordering::Relaxed);
        }
        drop(gone);
        t
    }

    /// Tiles held, and their bytes.
    pub fn len(&self) -> (usize, u64) {
        let l = self.lru.lock().unwrap();
        (l.map.len(), l.bytes)
    }
}

pub struct RelGeom {
    pub geometry: Option<Geom>,
    pub incomplete: usize,
    pub clipped: bool,
    /// Per ring (an area's): one closed way?
    pub whole: Vec<bool>,
    /// Some of its ways or relations aren't in it (left_out).
    pub less: bool,
}

/// A kept shape: its rings marked (one per ring, if any is square or fine) and, a building's, its
/// rings: square, tried, joined.
pub struct Kept {
    pub g: Arc<Geom>,
    pub sq: Option<Vec<Ring>>,
    pub n: [u64; 3],
    /// A relation's: its box, where that isn't the GOB's, of all its members (RelGeom less).
    pub own_box: Option<[f64; 4]>,
}

/// A building's shape (build.mjs buildingGeometry): each ring square where it fits, else
/// only rounded; a relation's (whole: per ring) only where one way makes it, the rest as
/// any other's.
fn building_geometry(g: &Geom, whole: Option<&[bool]>) -> Kept {
    square_geometry(g, whole, true, true)
}

/// Areas' rings kept square (square_area; build.mjs stats.areaSquare).
/// Ways given @route (route_of; build.mjs stats.routed).
pub static ROUTED: AtomicU64 = AtomicU64::new(0);
pub static AREA_SQUARE: AtomicU64 = AtomicU64::new(0);

/// Any other area's shape (build.mjs areaGeometry, issue #271): each ring square where it
/// fits, else as any other's (simplified, on the grid), so a ring that isn't square is as it was.
fn square_area(g: &Geom, whole: Option<&[bool]>) -> Kept {
    square_geometry(g, whole, false, true)
}

/// Option A: a way with junctions on another's (the network's) points, not squared: its
/// points, every one, as a junction's index needs (a squared wall keeps only corners).
/// Whether a way keeps every point (unsquared), for its junctions: a network way with one, or
/// another way with a point on the network.
fn keeps_points(jn: &crate::junctions::Junctions, ids: &[u64], network: bool) -> bool {
    if network { !jn.of(ids).is_empty() } else { jn.touches(ids) }
}

fn unsquared(g: &Geom, building: bool) -> Kept {
    square_geometry(g, None, building, false)
}

/// building_geometry and square_area: a ring that's not square is only rounded (fine)
/// or as any other's.
fn square_geometry(g: &Geom, whole: Option<&[bool]>, fine: bool, fit: bool) -> Kept {
    let mut sq: Vec<Ring> = Vec::new();
    let mut n = [0u64; 3];
    let mut i = 0;
    let mut ring = |r: &Vec<Pt>| -> Vec<Pt> {
        let one = whole.map_or(true, |w| w.get(i).copied().unwrap_or(false));
        i += 1;
        n[if one { 1 } else { 2 }] += 1;
        if !one {
            sq.push(Ring::Plain);
            return lossy(&crate::nodes::places(r), true);
        }
        match if fit { fit_ring(r, LIMIT) } else { None } {
            Some(f) => {
                sq.push(Ring::Square(f.sq, crate::nodes::of_ring(r, &f.ring)));
                n[0] += 1;
                f.ring
            }
            None if fine => {
                sq.push(Ring::Fine);
                round(&crate::nodes::places(r))
            }
            None => {
                sq.push(Ring::Plain);
                lossy(&crate::nodes::places(r), true)
            }
        }
    };
    let out = match g {
        Geom::Polygon(rs) => Geom::Polygon(rs.iter().map(&mut ring).collect()),
        Geom::MultiPolygon(ps) => Geom::MultiPolygon(ps.iter().map(|p| p.iter().map(&mut ring).collect()).collect()),
        _ => return Kept { g: Arc::new(lossy_geometry(&crate::nodes::place_all(g))), sq: None, n: [0, 0, 0], own_box: None },
    };
    let any = sq.iter().any(|x| !matches!(x, Ring::Plain));
    Kept { g: Arc::new(out), sq: if any { Some(sq) } else { None }, n, own_box: None }
}

const AREA_ROLES: [&str; 3] = ["outer", "inner", ""];

/// Is a member of this role no part of the line a relation of this type is (#1234)? Another
/// river than the waterway's own, whole with its own tributaries; a route's platforms, listed
/// beside the ways it takes; the houses along a street. (By the type of the relation drawn,
/// for its sub-relations' members too: a route master's are its routes'.) js/gob/index.js leftOut.
fn left_out(kind: &str, role: &str) -> bool {
    match kind {
        "waterway" => matches!(role, "tributary" | "distributary"),
        "route" | "route_master" | "superroute" | "network" => role.starts_with("platform"),
        "associatedStreet" | "street" => matches!(role, "house" | "building" | "address" | "garage" | "garages"),
        _ => false,
    }
}

/// js/gob/index.js relationGeometry, with the build's getTile (which reads
/// any tile, up to EXTRA).
fn relation_geometry(ctx: &Ctx, tile: &Arc<Tile>, i: usize) -> RelGeom {
    let as_area = tile.relation(i).is_some_and(|r| r.area);
    let tags = if as_area { None } else { tile.tags(i, &ctx.strings) };
    let kind = tags.as_ref().and_then(|t| get(t, "type")).unwrap_or("");
    let walk = |kind| walk_with(&|tip, tex| ctx.foreign(tip, tex), &ctx.strings, tile, i, as_area, kind, 2);
    let mut st = walk(kind);
    // (All it has are those left out: them, rather than nothing.)
    if st.less && st.lines.is_empty() {
        st = walk("");
    }
    // (A way in several of its routes, or of its sub-relations, once. A route may take one twice.)
    if !as_area && kind != "route" {
        once(&mut st.lines);
    }
    if as_area {
        let (geometry, open, whole) = area_geometry(&st.outer, &st.inner);
        return RelGeom { geometry, incomplete: st.incomplete + open, clipped: st.clipped, whole, less: false };
    }
    RelGeom { geometry: collection_geometry(&st.lines, &st.points), incomplete: st.incomplete, clipped: st.clipped, whole: Vec::new(), less: st.less }
}

/// Each line once, in their order.
fn once(lines: &mut Vec<Vec<f64>>) {
    let mut had: HashSet<Vec<u64>> = HashSet::with_capacity(lines.len());
    lines.retain(|l| had.insert(l.iter().map(|v| v.to_bits()).collect()));
}

/// A relation's member ways and nodes (GeoDesk units), down `levels` levels
/// of sub-relations.
pub struct Walk {
    pub outer: Vec<Vec<f64>>,
    pub inner: Vec<Vec<f64>>,
    pub lines: Vec<Vec<f64>>,
    pub points: Vec<[f64; 2]>,
    pub incomplete: usize,
    pub clipped: bool,
    /// Were any ways or relations left out (left_out)?
    pub less: bool,
    /// The type of the relation walked from ("": none of its members are left out).
    kind: String,
    visited: HashSet<u64>,
}

/// A relation's member, as walk wants it.
pub enum Found {
    /// Not a feature.
    Bad,
    /// A way's coordinates (None: no geometry), and whether it's an area.
    Way(Option<Vec<f64>>, bool),
    Node(Option<(i32, i32)>),
    /// A relation, to walk in turn.
    Rel(RelRef),
}

/// A relation to walk: in a decoded tile (where it is in it), or in a tile's Members.
pub enum RelRef {
    Tile(Arc<Tile>, usize),
    Cached(Arc<Members>, u32),
    /// (In a tile's of Pre.)
    Pre(Arc<PreTile>, u32),
}

/// Feature idx of tile t, as walk wants it.
fn found(t: &Arc<Tile>, idx: i64) -> Found {
    if idx < 0 || idx as usize >= t.count() {
        return Found::Bad;
    }
    let j = idx as usize;
    match t.type_of(j) {
        WAY => Found::Way(t.way_coords(j), t.is_area(j)),
        NODE => Found::Node(t.node_xy(j)),
        _ => Found::Rel(RelRef::Tile(t.clone(), j)),
    }
}


/// The same, foreign members from `foreign` (tip, tex; None: no such tile).
pub fn walk_with(foreign: &dyn Fn(i64, i64) -> Option<Found>, strings: &[Str], tile: &Arc<Tile>, i: usize, as_area: bool, kind: &str, levels: u32) -> Walk {
    let mut st = Walk { outer: Vec::new(), inner: Vec::new(), lines: Vec::new(), points: Vec::new(), incomplete: 0, clipped: false, less: false, kind: kind.to_string(), visited: HashSet::from([tile.ids[i]]) };
    walk(foreign, strings, &mut st, tile, i, 0, as_area, levels);
    st
}

fn walk(foreign: &dyn Fn(i64, i64) -> Option<Found>, strings: &[Str], st: &mut Walk, tile: &Arc<Tile>, i: usize, depth: u32, as_area: bool, levels: u32) {
    if !tile.relation(i).is_some_and(|r| r.has_members()) {
        return;
    }
    for m in tile.members(i, strings) {
        if as_area && !AREA_ROLES.contains(&&*m.role) {
            continue;
        }
        let f = match m.r {
            MemberRef::Local(l) => found(tile, l as i64),
            MemberRef::Foreign { tip, tex } => match foreign(tip, tex) {
                Some(f) => f,
                None => {
                    if as_area { st.incomplete += 1 } else { st.clipped = true }
                    continue;
                }
            },
        };
        take(foreign, strings, st, f, &m.role, depth, as_area, levels);
    }
}

/// The same, for a relation kept in a tile's Members.
fn walk_cached(foreign: &dyn Fn(i64, i64) -> Option<Found>, strings: &[Str], st: &mut Walk, ms: &Arc<Members>, j: u32, depth: u32, as_area: bool, levels: u32) {
    let Some(members) = ms.1.get(&j).and_then(|r| r.members.as_ref()) else { return };
    for (role, target) in members.iter() {
        if as_area && !AREA_ROLES.contains(&&**role) {
            continue;
        }
        let f = match target {
            Target::Bad => Found::Bad,
            Target::Way(g, area) => Found::Way(g.as_ref().map(|(x, y, b)| coords_of(*x, *y, b)), *area),
            Target::Node(p) => Found::Node(*p),
            Target::Local(l) => Found::Rel(RelRef::Cached(ms.clone(), *l)),
            Target::Foreign(tip, tex) => match foreign(*tip, *tex) {
                Some(f) => f,
                None => {
                    if as_area { st.incomplete += 1 } else { st.clipped = true }
                    continue;
                }
            },
        };
        take(foreign, strings, st, f, role, depth, as_area, levels);
    }
}

/// The same, for a relation kept in a tile's of Pre.
fn walk_pre(foreign: &dyn Fn(i64, i64) -> Option<Found>, strings: &[Str], st: &mut Walk, t: &Arc<PreTile>, j: u32, depth: u32, as_area: bool, levels: u32) {
    let Some(r) = t.rel(j) else { return };
    each_pre_member(r, |role, target| {
        if as_area && !AREA_ROLES.contains(&role) {
            return;
        }
        let f = match target {
            PreTarget::Here(w) => w.found(t),
            PreTarget::Local(l) => Found::Rel(RelRef::Pre(t.clone(), l)),
            PreTarget::Foreign(tip, tex) => match foreign(tip, tex) {
                Some(f) => f,
                None => {
                    if as_area { st.incomplete += 1 } else { st.clipped = true }
                    return;
                }
            },
        };
        take(foreign, strings, st, f, role, depth, as_area, levels);
    });
}

/// A member found, into st.
fn take(foreign: &dyn Fn(i64, i64) -> Option<Found>, strings: &[Str], st: &mut Walk, f: Found, role: &str, depth: u32, as_area: bool, levels: u32) {
    match f {
        Found::Bad => st.incomplete += 1,
        // (Its points, a house's or a platform's, are only drawn where it has no lines.)
        Found::Way(Some(_), _) | Found::Rel(_) if !as_area && left_out(&st.kind, role) => st.less = true,
        Found::Way(c, area) => {
            if let Some(c) = c {
                let c = way_coords(c, area);
                if as_area {
                    if role == "inner" { st.inner.push(c) } else { st.outer.push(c) }
                } else {
                    st.lines.push(c);
                }
            }
        }
        Found::Node(p) => {
            if let Some((x, y)) = p {
                st.points.push([x as f64, y as f64]);
            }
        }
        Found::Rel(r) => {
            let id = match &r {
                RelRef::Tile(t, j) => t.ids[*j],
                RelRef::Cached(ms, j) => ms.1.get(j).map_or(0, |e| e.id),
                RelRef::Pre(t, j) => t.rel(*j).map_or(0, |mut r| r.varint()),
            };
            if depth < levels && !st.visited.contains(&id) {
                st.visited.insert(id);
                match r {
                    RelRef::Tile(t, j) => walk(foreign, strings, st, &t, j, depth + 1, as_area, levels),
                    RelRef::Cached(ms, j) => walk_cached(foreign, strings, st, &ms, j, depth + 1, as_area, levels),
                    RelRef::Pre(t, j) => walk_pre(foreign, strings, st, &t, j, depth + 1, as_area, levels),
                }
            }
        }
    }
}

/// A field's flag: its place in recbin::FIELDS.
#[inline(always)]
fn field(k: &str) -> u64 {
    1 << match k {
        "b" => 0,
        "p" => 1,
        "g" => 6,
        "m" => 8,
        "sq" => 9,
        "pa" => 10,
        "j" => 11,
        _ => unreachable!("not a field the build sets: {k}"),
    }
}

/// One record, as write_bin writes it.
struct Rec {
    t: char,
    id: u64,
    tags: Tags,
    m: Option<Vec<(char, Option<u64>, Str)>>,
    b: Option<[f64; 4]>,
    p: Option<[f64; 2]>,
    /// The fields set, as recbin's flags (a bit each, by its place in FIELDS).
    set: u64,
    g: Option<Arc<Geom>>,
    sq: Option<Vec<Ring>>,
    /// Its parent relations' IDs, in order (#646).
    pa: Option<Vec<u64>>,
    /// Where a network way's junctions are (#646): its points' indexes in g's line or outer ring.
    j: Option<Vec<u32>>,
}

impl Rec {
    fn new(t: char, id: u64, tags: Tags) -> Rec {
        Rec { t, id, tags, m: None, b: None, p: None, set: 0, g: None, sq: None, pa: None, j: None }
    }
    /// A kept shape (build.mjs keepBuilding): g, and sq if any ring is square.
    fn keep(&mut self, k: &Kept) {
        self.g = Some(k.g.clone());
        self.set("g");
        if k.sq.is_some() {
            self.sq = k.sq.clone();
            self.set("sq");
        }
    }
    #[inline(always)]
    fn set(&mut self, k: &'static str) {
        self.set |= field(k);
    }
    /// The record as tools/goblin/recbin.mjs writes it (recbin.rs): the fields set, its
    /// tags in a JS object's order. (None of the basemap's now, #905: no tl, pt, wz, ca, cl
    /// or o, and tl's byte 0.)
    fn write_bin(&self, out: &mut Vec<u8>) {
        let on = |k: &str| self.set & field(k) != 0;
        out.push(match self.t { 'n' => 0, 'w' => 1, _ => 2 });
        recbin::uv(out, self.id);
        recbin::uv(out, self.set);
        out.push(0); // (tl)
        let keys = json::key_order(self.tags.iter().map(|(k, _)| &**k));
        recbin::uv(out, keys.len() as u64);
        for k in keys {
            recbin::str(out, k);
            recbin::str(out, get(&self.tags, k).unwrap());
        }
        if on("b") {
            recbin::nums(out, &self.b.unwrap());
        }
        if on("p") {
            recbin::nums(out, &self.p.unwrap());
        }
        if on("g") {
            recbin::geom_sq(out, self.g.as_ref().unwrap(), self.sq.as_deref());
        }
        if on("m") {
            let m = self.m.as_ref().unwrap();
            recbin::uv(out, m.len() as u64);
            for (t, id, role) in m {
                out.push(match t { 'n' => 0, 'w' => 1, _ => 2 });
                recbin::uv(out, id.map_or(0, |i| i + 1));
                recbin::str(out, role);
            }
        }
        if on("sq") {
            recbin::rings(out, self.sq.as_ref().unwrap());
        }
        if on("pa") {
            recbin::parents(out, self.pa.as_ref().unwrap());
        }
        if on("j") {
            recbin::junctions(out, self.j.as_ref().unwrap());
        }
    }
}

/// A feature's parent relations' IDs (#646): local ones by index, foreign ones through
/// their tile's exports; sorted, each once.
fn parents_of(ctx: &Ctx, tile: &Tile, i: usize) -> Vec<u64> {
    let mut out: Vec<u64> = Vec::new();
    for p in tile.parent_relations(i) {
        let id = match p {
            MemberRef::Local(l) => {
                let l = l as usize;
                if l >= tile.count() || tile.type_of(l) != RELATION { continue }
                tile.ids[l]
            }
            MemberRef::Foreign { tip, tex } => match ctx.member(tip, tex) {
                Some((RELATION, Some(id))) => id,
                _ => continue,
            },
        };
        out.push(id);
    }
    out.sort_unstable();
    out.dedup();
    out
}

pub static JUNCTIONS: AtomicU64 = AtomicU64::new(0);
pub static JUNCTIONS_LOST: AtomicU64 = AtomicU64::new(0);
/// Option A: another way's junctions kept, and lost (not a point of its kept shape: a
/// squared building's wall, say, keeps only its corners).
pub static JUNCTIONS_OTHER: AtomicU64 = AtomicU64::new(0);
pub static JUNCTIONS_OTHER_LOST: AtomicU64 = AtomicU64::new(0);

/// A network way's junctions as indexes of its kept shape's points (g: a line, or a
/// polygon's outer ring): its points as the GOB has them (x, y pairs, one per node ID),
/// rounded and without repeats as kept, perhaps turned round (an area's ring). None: the
/// kept shape isn't those points (counted: JUNCTIONS_LOST).
fn junctions_of(js: Vec<usize>, n: usize, c: &[f64], g: &Geom, loose: bool) -> Option<Vec<u32>> {
    let line: &[Pt] = match g {
        Geom::LineString(l) => l,
        Geom::Polygon(rs) if !rs.is_empty() => &rs[0],
        _ => return None,
    };
    if n * 2 > c.len() || n == 0 {
        return None;
    }
    // Each node's point in the deduplicated, rounded list.
    let (mut at, mut pts): (Vec<usize>, Vec<Pt>) = (Vec::with_capacity(n), Vec::with_capacity(n));
    for k in 0..n {
        let p = crate::geometry::to_lon_lat(c[2 * k], c[2 * k + 1]);
        let p = grid(crate::nodes::place(&p));
        if pts.last().is_none_or(|l: &Pt| l[0] != p[0] || l[1] != p[1]) {
            pts.push(p);
        }
        at.push(pts.len() - 1);
    }
    // (An area's ring the GOB leaves open is closed in the kept shape.)
    if line.len() == pts.len() + 1 && line[0] == line[line.len() - 1] && pts[0] != pts[pts.len() - 1] {
        pts.push(pts[0]);
    }
    let m = line.len();
    let closed = m > 1 && line[0] == line[m - 1];
    let reversed = if line == pts.as_slice() {
        false
    } else if line.iter().rev().eq(pts.iter()) {
        true
    } else if loose {
        // (Another way's kept shape, not its points: each junction at the kept point it's
        // on, if any.)
        let mut out: Vec<u32> = Vec::new();
        for k in js {
            let p = pts[at[k]];
            match line.iter().position(|q| *q == p) {
                Some(x) => out.push(if closed && x == m - 1 { 0 } else { x } as u32),
                None => {
                    JUNCTIONS_OTHER_LOST.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
        out.sort_unstable();
        out.dedup();
        JUNCTIONS_OTHER.fetch_add(out.len() as u64, Ordering::Relaxed);
        return Some(out);
    } else {
        JUNCTIONS_LOST.fetch_add(1, Ordering::Relaxed);
        return None;
    };
    let mut out: Vec<u32> = js
        .into_iter()
        .map(|k| {
            let mut x = if reversed { m - 1 - at[k] } else { at[k] };
            if closed && x == m - 1 {
                x = 0;
            }
            x as u32
        })
        .collect();
    // (Two nodes on one point: once.)
    out.sort_unstable();
    out.dedup();
    if loose { JUNCTIONS_OTHER.fetch_add(out.len() as u64, Ordering::Relaxed) } else { JUNCTIONS.fetch_add(out.len() as u64, Ordering::Relaxed) };
    Some(out)
}

/// build.mjs routeOf: a named way in route relations of its own name keeps their IDs
/// (`@route`, "a;b" in order), for the map to join its pieces as one though they don't touch.
fn route_of(ctx: &Ctx, rec: &mut Rec, tile: &Arc<Tile>, i: usize) {
    let Some(name) = get(&rec.tags, "name").map(|s| s.to_string()) else { return };
    let mut ids: Vec<u64> = Vec::new();
    for p in tile.parent_relations(i) {
        let route = match p {
            MemberRef::Local(l) => {
                let Some(tags) = usize::try_from(l).ok().and_then(|j| tile.tags(j, &ctx.strings)) else { continue };
                if get(&tags, "type") != Some("route") { continue }
                let Some(n) = get(&tags, "name") else { continue };
                (tile.ids[l as usize], Str::from(n))
            }
            // (By its tile's export table: the tile isn't decoded again.)
            MemberRef::Foreign { tip, tex } => match ctx.foreign_route(tip, tex) {
                Some(r) => r,
                None => continue,
            },
        };
        if &*route.1 == name.as_str() && !ids.contains(&route.0) {
            ids.push(route.0);
        }
    }
    if ids.is_empty() {
        return;
    }
    ids.sort_unstable();
    let v = ids.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(";");
    rec.tags.push((Str::from("@route"), Str::from(v.as_str())));
    ROUTED.fetch_add(1, Ordering::Relaxed);
}

const TYPES: [char; 3] = ['n', 'w', 'r'];


/// One tile's records (recbin's), where in the bytes they start, and how many.
/// (And where its waterway ways end, as lossy::end_key: the sidecar's waterway-ends.bin, #1232.)
pub fn tile_records(ctx: &Ctx, stats: &Stats, tip: u32, clean: &dyn Fn(&crate::tile::Tags) -> Option<Tags>) -> (Vec<u8>, usize, usize, Vec<u64>, crate::themed::Counted) {
    let tile = ctx.load(tip).expect("a build tile");
    // (Room first for the magic and the count, written once it's known: no second copy.)
    const HEAD: usize = 4 + 10;
    let mut body: Vec<u8> = vec![0; HEAD];
    let mut count = 0;
    let mut ends: Vec<u64> = Vec::new();
    let mut counted = crate::themed::Counted::default();
    for i in 0..tile.count() {
        let Some(raw) = tile.tags(i, &ctx.strings) else { continue };
        let Some(tags) = clean(&raw) else { continue };
        let ty = tile.type_of(i);
        let id = tile.ids[i];
        if ctx.only.as_ref().is_some_and(|o| !o.contains(&((ty as u64) << 60 | id))) {
            continue;
        }
        let mut rec = Rec::new(TYPES[ty as usize], id, tags);
        if ty == NODE {
            let Some((x, y)) = tile.node_xy(i) else { continue };
            let Geom::Point(p) = point_geometry(x as f64, y as f64) else { unreachable!() };
            rec.p = Some(grid(crate::nodes::place(&p)));
            rec.set("p");
        } else if ty == WAY {
            let Some(c) = tile.way_coords(i) else { continue };
            if c.len() < 2 {
                continue;
            }
            let network = ctx.junctions.is_some() && crate::junctions::is_network(&raw);
            // (Option A: another way with a point on the network, its junctions there too.)
            let ids = ctx.junctions.as_ref().and_then(|_| tile.way_node_ids(i));
            let other = !network && ctx.junctions.as_ref().is_some_and(|jn| ids.as_ref().is_some_and(|ids| jn.touches(ids)));
            let c0 = if network || other { Some(c.clone()) } else { None };
            // (Neither it nor a network area with a junction, a pedestrian square or a station, is squared.)
            let plain = other || (network && ctx.junctions.as_ref().is_some_and(|jn| ids.as_ref().is_some_and(|ids| keeps_points(jn, ids, true))));
            let g = way_geometry(c, tile.is_area(i));
            rec.b = Some(bbox_of(&g));
            rec.set("b");
            rec.p = Some(label_point(&g));
            rec.set("p");
            if may_contain(&rec.tags) && ctx.is_container(&g, 1e15 + id as f64, tip) {
                if is_building(&rec.tags) {
                    let k = if plain { unsquared(&g, true) } else { building_geometry(&g, None) };
                    stats.count_way(&k);
                    rec.keep(&k);
                } else {
                    let k = if plain { unsquared(&g, false) } else { square_area(&g, None) };
                    AREA_SQUARE.fetch_add(k.n[0], Ordering::Relaxed);
                    rec.keep(&k);
                }
                stats.containers.fetch_add(1, Ordering::Relaxed);
            } else if is_building(&rec.tags) {
                stats.buildings.fetch_add(1, Ordering::Relaxed);
                let k = if plain { unsquared(&g, true) } else { building_geometry(&g, None) };
                stats.count_way(&k);
                rec.keep(&k);
                stats.kept.fetch_add(1, Ordering::Relaxed);
            } else {
                let k = if plain { unsquared(&g, false) } else { square_area(&g, None) };
                if k.n[0] > 0 {
                    AREA_SQUARE.fetch_add(k.n[0], Ordering::Relaxed);
                }
                rec.keep(&k);
                stats.kept.fetch_add(1, Ordering::Relaxed);
            }
            route_of(ctx, &mut rec, &tile, i);
            if let (Some(jn), Some(c0), Some(g)) = (&ctx.junctions, &c0, &rec.g) {
                if let Some(ids) = &ids {
                    let js = if network { jn.of(ids) } else { jn.of_other(ids) };
                    if let Some(j) = junctions_of(js, ids.len(), c0, g, !network) {
                        if !j.is_empty() {
                            rec.j = Some(j);
                            rec.set("j");
                        }
                    }
                }
            }
        } else {
            debug_assert_eq!(ty, RELATION);
            // Members as IDs: local ones by index, foreign ones through their tile's exports.
            let mut members = Vec::new();
            for m in tile.members(i, &ctx.strings) {
                let found = match m.r {
                    MemberRef::Local(l) => {
                        let j = l as usize;
                        Some((tile.type_of(j), if j < tile.count() { Some(tile.ids[j]) } else { None }))
                    }
                    MemberRef::Foreign { tip, tex } => ctx.member(tip, tex),
                };
                if let Some((ty, id)) = found {
                    members.push((TYPES[ty as usize], id, m.role.clone()));
                }
            }
            rec.m = Some(members);
            rec.set("m");
            let bounds = tile.relation(i).and_then(|r| r.bounds).expect("a relation's box");
            let mut bb = bbox_from_box(&bounds);
            // (A box to the map's south edge from the GOB: its shape's, as a way's box is its
            // own, #900. Its points past the north edge the GOB has at the south edge, and its
            // box from them; its ways' points put back (tile::north_edge), its shape's box isn't.)
            if bounds.min_y == i32::MIN as i64 {
                if let Some(g) = relation_geometry(ctx, &tile, i).geometry {
                    bb = bbox_of(&g);
                }
            }
            let cached = ctx.rels.get(id);
            let g = match cached {
                Some(g) => g,
                None => {
                    let res = relation_geometry(ctx, &tile, i);
                    ctx.note_incomplete(id, &rec.tags, &bb, &res);
                    let k = res.geometry.as_ref().map(|g| {
                        let mut k = if is_building(&rec.tags) { building_geometry(g, Some(&res.whole)) } else { square_area(g, Some(&res.whole)) };
                        k.own_box = res.less.then(|| bbox_of(g));
                        Arc::new(k)
                    });
                    ctx.rels.put(id, k)
                }
            };
            if let Some(b) = g.as_ref().and_then(|k| k.own_box) {
                bb = b;
            }
            let ([w, s], [e, n]) = (grid([bb[0], bb[1]]), grid([bb[2], bb[3]]));
            rec.b = Some([w, s, e, n]);
            rec.set("b");
            if let Some(k) = g {
                rec.p = Some(label_point(&k.g));
                rec.keep(&k);
                rec.set("p");
            } else {
                rec.p = Some(grid([(bb[0] + bb[2]) / 2.0, (bb[1] + bb[3]) / 2.0]));
                rec.set("p");
            }
        }
        let pa = parents_of(ctx, &tile, i);
        if !pa.is_empty() {
            rec.pa = Some(pa);
            rec.set("pa");
        }
        stats.features.fetch_add(1, Ordering::Relaxed);
        if rec.t == 'w' && get(&rec.tags, "waterway").is_some() {
            let lines: Vec<&Vec<[f64; 2]>> = match rec.g.as_deref() {
                Some(Geom::LineString(c)) => vec![c],
                Some(Geom::MultiLineString(ls)) => ls.iter().collect(),
                _ => Vec::new(),
            };
            for l in lines.into_iter().filter(|l| !l.is_empty()) {
                ends.push(crate::lossy::end_key(&l[0]));
                ends.push(crate::lossy::end_key(&l[l.len() - 1]));
            }
        }
        rec.write_bin(&mut body);
        counted.add(match rec.t { 'n' => 0, 'w' => 1, _ => 2 }, &rec.tags.iter().map(|(k, v)| (&**k, &**v)).collect::<Vec<_>>(), rec.g.as_deref().map_or(0, crate::themes::points_in));
        count += 1;
    }
    let mut head = recbin::MAGIC.to_vec();
    recbin::uv(&mut head, count as u64);
    let from = HEAD - head.len();
    body[from..HEAD].copy_from_slice(&head);
    (body, from, count, ends, counted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mercator::Box;

    // What's no part of a relation's line, by its type and the member's role (#1234).
    #[test]
    fn members_no_part_of_the_line() {
        for (kind, role) in [("waterway", "tributary"), ("waterway", "distributary"), ("route", "platform"), ("route_master", "platform_exit_only"), ("associatedStreet", "house"), ("street", "garages")] {
            assert!(left_out(kind, role), "{kind} {role}");
        }
        for (kind, role) in [("waterway", ""), ("waterway", "side_stream"), ("waterway", "main_stream"), ("route", "forward"), ("route", "alternative"), ("route", "tributary"), ("public_transport", "platform"), ("associatedStreet", "street"), ("associatedStreet", ""), ("site", "house"), ("", "platform")] {
            assert!(!left_out(kind, role), "{kind} {role}");
        }
    }
    #[test]
    fn a_line_once() {
        let (a, b, back) = (vec![0.0, 0.0, 1.0, 1.0], vec![1.0, 1.0, 2.0, 0.0], vec![1.0, 1.0, 0.0, 0.0]);
        let mut lines = vec![a.clone(), b.clone(), a.clone(), back.clone(), b.clone()];
        once(&mut lines);
        assert_eq!(lines, vec![a, b, back]);
    }

    /// A Pre's tile, packed, says what was put in it: each kind of export and member.
    #[test]
    fn a_tile_of_pre_says_what_it_was_given() {
        let line = |n: u8| -> std::boxed::Box<[u8]> { std::iter::once(n).chain((0..2 * n).map(|i| i + 1)).collect() };
        let (g, a) = (Str::global("outer"), Str::from("été"));
        let rel = |members| RelEntry { id: 1 << 40, members };
        let mut t = PreTile::default();
        let members: Vec<(Str, Target)> = vec![
            (g.clone(), Target::Way(Some((-5, i32::MIN, line(3))), true)),
            (g.clone(), Target::Way(None, false)),
            (a.clone(), Target::Node(Some((7, -9)))),
            (Str::from(""), Target::Node(None)),
            (Str::from(""), Target::Bad),
            (g.clone(), Target::Foreign(83613, 70000)),
            (a.clone(), Target::Foreign(-1, -2)),
            (a, Target::Local(300)),
            (g, Target::Way(Some((1, 2, line(1))), false)),
        ];
        for (j, m) in [(4, Some(members.into())), (2, None), (3, Some(Vec::new().into()))] {
            t.rels.push((j, t.buf.len() as u32));
            put_rel(&mut t.buf, rel(m));
        }
        t.rels.sort_unstable();
        let said = |t: &PreTile, j| {
            let mut v = Vec::new();
            each_pre_member(t.rel(j).unwrap(), |role, m| v.push(format!("{role}:{}", match m {
                PreTarget::Here(PreWhat::Way(g, area)) => format!("way {:?} {area}", g.map(|(x, y, b)| (x, y, coords_of(x, y, b).len(), b.len()))),
                PreTarget::Here(PreWhat::Node(p)) => format!("node {p:?}"),
                PreTarget::Here(_) => "bad".into(),
                PreTarget::Foreign(t, x) => format!("foreign {t} {x}"),
                PreTarget::Local(l) => format!("local {l}"),
            })));
            v
        };
        let want = ["outer:way Some((-5, -2147483648, 6, 7)) true", "outer:way None false", "été:node Some((7, -9))", ":node None", ":bad", "outer:foreign 83613 70000", "été:foreign -1 -2", "été:local 300", "outer:way Some((1, 2, 2, 3)) false"];
        assert_eq!(said(&t, 4), want);
        assert_eq!(t.rel(4).unwrap().varint(), 1 << 40);
        assert!(said(&t, 2).is_empty() && said(&t, 3).is_empty() && t.rel(5).is_none());
        // More of the same tile's: both are there, and what both had, once.
        let mut more = PreTile::default();
        for j in [4, 9] {
            more.rels.push((j, more.buf.len() as u32));
            put_rel(&mut more.buf, rel(Some(vec![(Str::from("x"), Target::Local(j))].into())));
        }
        t.add(more);
        assert_eq!((said(&t, 4).len(), said(&t, 9)), (9, vec!["x:local 9".to_string()]));
        assert_eq!(t.rels.iter().map(|r| r.0).collect::<Vec<_>>(), [2, 3, 4, 9]);
    }

    #[test]
    fn a_feed_wants_each_ref_once_and_again_to_walk() {
        let mut st = FeedState::default();
        let r = |tip, tex, walked| ref_of((tip, tex, walked)).unwrap();
        st.add(vec![r(5, 7, false), r(5, 7, false), r(5, 7, true), r(5, 7, false), r(5, 7, true), r(83613, u32::MAX as i64, true)]);
        assert_eq!(st.want[&5], [(7, false), (7, true)]);
        assert_eq!(st.want[&83613], [(u32::MAX, true)]);
        assert_eq!(st.refs, 2);
        assert!(ref_of((-1, 3, false)).is_none() && ref_of((3, -1, false)).is_none());
    }

    #[test]
    fn fields_as_recbin_has_them() {
        for k in ["b", "p", "g", "m", "sq", "pa", "j"] {
            assert_eq!(recbin::FIELDS[field(k).trailing_zeros() as usize], k);
        }
    }

    #[test]
    fn a_way_on_the_network_keeps_its_points_unsquared() {
        // (Option A: a squared garage keeps only corners; one a driveway meets, every point,
        // so a junction mid-wall has its own.)
        let mid = [-80.00004, 43.0];
        let ring = vec![[-80.0, 43.0], mid, [-80.00009, 43.0], [-80.00009, 43.00007], [-80.0, 43.00007], [-80.0, 43.0]];
        let g = Geom::Polygon(vec![ring]);
        let on_grid = grid(mid);
        let ring_of = |k: &Kept| match &*k.g { Geom::Polygon(rs) => rs[0].clone(), _ => panic!() };
        assert!(ring_of(&unsquared(&g, true)).contains(&on_grid));
        assert_eq!(ring_of(&unsquared(&g, true)).len(), 6);
    }

    #[test]
    fn a_network_area_with_a_junction_keeps_its_points() {
        // A pedestrian square a footway meets at node 2: not squared, or its junction goes.
        let ring = [1, 2, 3, 4, 1];
        assert!(keeps_points(&crate::junctions::Junctions::of_shared(&[2]), &ring, true));
        // One no other way meets is squared as before.
        assert!(!keeps_points(&crate::junctions::Junctions::of_shared(&[]), &ring, true));
    }

    #[test]
    fn two_junctions_on_one_point_are_one() {
        // Nodes 1 and 2 under a metre apart (here, on one spot): one point of the kept shape
        // (a roundabout's node a street ends at, beside another).
        let c = [1.0e8, 5.0e8, 1.0e8, 5.0e8, 1.001e8, 5.001e8];
        let pt = |k: usize| { grid(crate::geometry::to_lon_lat(c[2 * k], c[2 * k + 1])) };
        let g = Geom::LineString(vec![pt(0), pt(2)]);
        let jn = crate::junctions::Junctions::of_shared(&[2]);
        assert_eq!(junctions_of(jn.of(&[1, 2, 3]), 3, &c, &g, false), Some(vec![0, 1]));
    }

    /// The Egg Fountain (way 182450369, issue #271): a 3.1 by 3.5 m rectangle, turned.
    fn egg() -> Vec<Pt> {
        vec![[-80.5433209, 43.4717544], [-80.5433049, 43.4717294], [-80.5432656, 43.4717426], [-80.5432815, 43.4717676], [-80.5433209, 43.4717544]]
    }

    #[test]
    fn an_area_square_where_it_fits_else_as_before() {
        let k = square_area(&Geom::Polygon(vec![egg()]), None);
        assert!(matches!(k.sq.as_deref(), Some([Ring::Square(..)])), "the fountain is square");
        assert_eq!(k.n[0], 1);
        // A ring that isn't square: as lossy_geometry has it, with no sq.
        let blob = vec![[-80.5, 43.4], [-80.4993, 43.4004], [-80.4985, 43.4001], [-80.4989, 43.3994], [-80.4997, 43.3993], [-80.5, 43.4]];
        let g = Geom::Polygon(vec![blob]);
        let k = square_area(&g, None);
        assert!(k.sq.is_none());
        assert_eq!(format!("{:?}", k.g), format!("{:?}", lossy_geometry(&g)));
        // A relation's ring that ways make together isn't tried.
        let k = square_area(&Geom::Polygon(vec![egg()]), Some(&[false]));
        assert!(k.sq.is_none());
    }

    /// A tile with no features (and so a few hundred bytes).
    fn empty() -> Option<Tile> {
        Some(decode_tile(vec![0; 6], &Box { min_x: 0, min_y: 0, max_x: 0, max_y: 0 }).unwrap())
    }

    #[test]
    fn tile_cache_evicts_the_least_recently_used_by_bytes() {
        let size = empty().unwrap().heap_bytes() as u64;
        assert!(size > 0);
        let c = TileCache::new(2 * size);
        c.get(1, &empty);
        c.get(2, &empty);
        c.get(1, &empty); // 2 is now the oldest
        c.get(3, &empty);
        assert_eq!(c.len(), (2, 2 * size));
        let ld = |a: &AtomicU64| a.load(Ordering::Relaxed);
        assert_eq!((ld(&c.stats.hits), ld(&c.stats.misses), ld(&c.stats.evictions)), (1, 3, 1));
        c.get(1, &empty);
        assert_eq!(ld(&c.stats.hits), 2);
        c.get(2, &empty);
        assert_eq!(ld(&c.stats.misses), 4);
        // Not there: none, and made each time.
        assert!(c.get(9, &|| None).is_none());
        // A budget smaller than one tile: each is made, used and dropped.
        let tiny = TileCache::new(0);
        assert!(tiny.get(1, &empty).is_some());
        assert_eq!(tiny.len(), (0, 0));
        tiny.get(1, &empty);
        assert_eq!(ld(&tiny.stats.misses), 2);
    }
}

