// SPDX-License-Identifier: AGPL-3.0-only
// Pass 2 of tools/goblin/build.mjs: each GOB tile's tagged features as goblin
// records, one JSON file (zstd) per tile, plus index.json and incomplete.json.
// The records, their keys' order and their numbers are the JS build's, to the
// byte; see that file for why each rule is as it is.

use crate::archive::{Archive, TileInfo};
use crate::area::{area_geometry, collection_geometry, AreaIndex};
use crate::geometry::{all_points, bbox_of, geometry_area, grid, label_point, point_geometry, way_coords, way_geometry, Geom, Pt};
use crate::json;
use crate::recbin;
use crate::codec::Ring;
use crate::lossy::{lossy, lossy_geometry, overview, round, Overview};
use crate::square::{fit_ring, LIMIT};
use crate::tilepoint::tile_point;
use crate::mercator::bbox_from_box;
use crate::points::{gob_box, points_of, tiles_over, Grid, PointCache, PAD};
use crate::tile::{coords_of, decode_tile, MemberRef, Str, Tile, NODE, RELATION, WAY};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

pub type Tags = Vec<(Str, Str)>;
/// IDS.json's waterFrom: by type, lakes' [id, zoom], sorted by id.
pub type Water = [Vec<(u64, u8)>; 3];

pub fn get<'a>(tags: &'a Tags, k: &str) -> Option<&'a str> {
    tags.iter().find(|(key, _)| &**key == k).map(|(_, v)| &**v)
}
fn is_building(t: &Tags) -> bool {
    get(t, "building").is_some() || get(t, "building:part").is_some()
}
fn may_contain(t: &Tags, all: bool) -> bool {
    all || get(t, "name").is_some_and(|v| !v.is_empty()) || matches!(get(t, "leisure"), Some("park") | Some("playground"))
}

/// A number as a set key, as its JS string is (-0 and 0 alike).
fn key(v: f64) -> u64 {
    if v == 0.0 { 0 } else { v.to_bits() }
}

pub struct Ctx<'a> {
    pub gob: &'a Archive,
    pub strings: Vec<Str>,
    pub in_tiles: [IdSet; 3],
    pub water: Water,
    /// Each tile's tagged points, for is_container.
    pub points: PointCache,
    tagged: fn(&crate::tile::Tags) -> bool,
    pub ov: Overview,
    pub all_containers: bool,
    pub ours: HashSet<u32>,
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
    /// Whether the map draws shapes from the basemap (IDS given): plain buildings then keep
    /// a point for their outline there. Without (IDS "none", #608), every shape is ours.
    pub basemap: bool,
    /// Network ways' junctions (#646), if the GOB has way node IDs.
    pub junctions: Option<crate::junctions::Junctions>,
    /// The low-zoom tiles' members, while they're built (Pre).
    pub pre: std::sync::RwLock<Option<Arc<Pre>>>,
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
    pub in_tiles: AtomicU64,
    pub buildings: AtomicU64,
    pub points: AtomicU64,
    pub kept: AtomicU64,
    pub square: AtomicU64,
    pub square_tried: AtomicU64,
    pub water_only: AtomicU64,
    pub water_late: AtomicU64,
    pub dots: AtomicU64,
    pub bytes: AtomicU64,
    pub done: AtomicUsize,
}

impl Stats {
    fn count_way(&self, k: &Kept) {
        self.square.fetch_add(k.n[0], Ordering::Relaxed);
        self.square_tried.fetch_add(k.n[1], Ordering::Relaxed);
    }
}

fn has(a: &IdSet, x: u64) -> bool {
    a.contains(x)
}

/// A set of IDs, in about 2 bytes each, not 8 (the planet's 243M: 0.5 GB, not 2 GB and
/// its Vec's spare room): their low 16 bits, by their high bits' run.
#[derive(Default)]
pub struct IdSet {
    highs: Vec<u64>,
    /// highs[i]'s lows are lows[starts[i]..starts[i + 1]] (the last's, to the end), sorted.
    starts: Vec<usize>,
    lows: Vec<u16>,
}
impl IdSet {
    /// From IDs sorted, without repeats.
    pub fn from_sorted(ids: &[u64]) -> IdSet {
        let mut s = IdSet { lows: Vec::with_capacity(ids.len()), ..Default::default() };
        for &id in ids {
            s.push(id);
        }
        s.shrink();
        s
    }
    /// The next ID, above the last.
    pub fn push(&mut self, id: u64) {
        if self.highs.last() != Some(&(id >> 16)) {
            self.highs.push(id >> 16);
            self.starts.push(self.lows.len());
        }
        self.lows.push(id as u16);
    }
    /// Its spare room let go, when its IDs are all in.
    pub fn shrink(&mut self) {
        self.highs.shrink_to_fit();
        self.starts.shrink_to_fit();
        self.lows.shrink_to_fit();
    }
    pub fn contains(&self, id: u64) -> bool {
        match self.highs.binary_search(&(id >> 16)) {
            Ok(i) => self.lows[self.starts[i]..self.starts.get(i + 1).copied().unwrap_or(self.lows.len())].binary_search(&(id as u16)).is_ok(),
            Err(_) => false,
        }
    }
}

impl<'a> Ctx<'a> {
    pub fn new(gob: &'a Archive, in_tiles: [IdSet; 3], water: Water, points: PointCache, tagged: fn(&crate::tile::Tags) -> bool, ov: Overview, all_containers: bool, tips: &[u32], extra_max: usize, tiles: TileCache, rels: RelCache) -> Ctx<'a> {
        Ctx {
            gob,
            strings: gob.meta.strings.iter().map(|s| Str::global(s)).collect(),
            in_tiles,
            water,
            points,
            tagged,
            ov,
            all_containers,
            ours: tips.iter().copied().collect(),
            extra: Mutex::new(HashSet::new()),
            extra_max,
            tiles,
            rels,
            exports: TileCache::new((std::env::var("EXPORT_CACHE_MB").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(512.0).max(0.0) * 1e6) as u64),
            members: TileCache::new((std::env::var("MEMBER_CACHE_MB").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(1024.0).max(0.0) * 1e6) as u64),
            incomplete: Mutex::new(HashMap::new()),
            basemap: true,
            junctions: None,
            pre: std::sync::RwLock::new(None),
        }
    }

    /// A foreign member, by its tile's export table: its type and ID (the ID None if the
    /// table points past the tile's features). None: no such tile, or not a feature there.
    fn member(&self, tip: i64, tex: i64) -> Option<(u8, Option<u64>)> {
        if let Some(pre) = self.pre() {
            if let Some(e) = u32::try_from(tip).ok().zip(u32::try_from(tex).ok()).and_then(|(t, x)| pre.tiles.get(&t)?.1.get(&x)) {
                return *e;
            }
        }
        let ex = u32::try_from(tip).ok().and_then(|t| {
            self.exports.get(t, &|| {
                let t = self.get_tile(tip)?;
                Some(exports_of(&t))
            })
        })?;
        if tex < 0 {
            return None;
        }
        *ex.0.get(tex as usize)?
    }

    pub fn rel_kept(&self) -> usize {
        self.rels.lru.lock().unwrap().seen.len()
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
            if let Some((m, _)) = u32::try_from(tip).ok().and_then(|t| pre.tiles.get(&t)) {
                match (tex >= 0).then(|| m.0.get(tex as usize)).flatten() {
                    None => {}
                    Some(Exported::Rel(_, j)) if !m.1.contains_key(j) => {}
                    Some(e) => return Some(Self::found_in(m, Some(e))),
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
        self.pre.read().unwrap().clone()
    }

    /// A foreign parent relation, by its tile's export table, if it's a route: its ID and name.
    fn foreign_route(&self, tip: i64, tex: i64) -> Option<(u64, Str)> {
        if let Some(pre) = self.pre() {
            if let Some(Exported::Rel(r, _)) = u32::try_from(tip).ok().zip(usize::try_from(tex).ok()).and_then(|(t, x)| pre.tiles.get(&t)?.0 .0.get(x)) {
                return r.clone();
            }
        }
        match self.exported(tip)?.0.get(usize::try_from(tex).ok()?)? {
            Exported::Rel(r, _) => r.clone(),
            _ => None,
        }
    }

    fn exported(&self, tip: i64) -> Option<Arc<Members>> {
        let t = u32::try_from(tip).ok()?;
        self.members.get(t, &|| self.get_tile(tip).map(|t| Members::of(&t, &self.strings)))
    }

    fn load(&self, tip: u32) -> Option<Arc<Tile>> {
        let info: TileInfo = *self.gob.info.get(&tip)?;
        self.tiles.get(tip, &|| decode_tile(self.gob.tile_bytes(tip).ok()?, &info.bounds).ok())
    }

    /// A tile's tagged points, by cell. (Its tile kept too: built in the order of
    /// where they are, a neighbour's is wanted again soon, to build it.)
    fn grid(&self, tip: u32) -> Arc<Grid> {
        self.points.get(tip, &|| Grid::new(&self.load(tip).map_or_else(Vec::new, |t| points_of(&t, &self.strings, &self.tagged))))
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
        let mut found = self.grid(tip).any(bb, &mut inside);
        let mut beyond = false;
        if !found {
            let mut tips = tiles_over(self.gob, &gob_box(bb, PAD), &|t| t != tip && self.ours.contains(&t));
            tips.sort_by_key(|&t| !self.points.contains(t));
            for t in tips {
                beyond = true;
                if self.grid(t).any(bb, &mut inside) {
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
    /// Every relation made, and their rings' counts (Kept.n).
    seen: HashSet<u64>,
    n: [u64; 3],
}

impl RelCache {
    pub fn new(budget: u64) -> RelCache {
        let lru = RelLru { map: HashMap::new(), by_stamp: BTreeMap::new(), stamp: 0, bytes: 0, seen: HashSet::new(), n: [0; 3] };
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
        if l.seen.insert(id) {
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
    let sq = k.sq.as_ref().map_or(0, |rs| 24 + rs.iter().map(|r| std::mem::size_of::<Ring>() as u64 + if let Ring::Square(v) = r { 8 * v.len() as u64 } else { 0 }).sum::<u64>());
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

/// A tile's exported features, per tex.
pub struct Members(Ex, HashMap<u32, RelEntry>);

/// A Members' exported features: all of a tile's, or (Pre's) those wanted, by export index.
pub enum Ex {
    Dense(Vec<Exported>),
    Sparse(HashMap<u32, Exported>),
}

impl Ex {
    fn get(&self, tex: usize) -> Option<&Exported> {
        match self {
            Ex::Dense(v) => v.get(tex),
            Ex::Sparse(m) => u32::try_from(tex).ok().and_then(|t| m.get(&t)),
        }
    }
    fn len_and_iter(&self) -> (usize, Box<dyn Iterator<Item = &Exported> + '_>) {
        match self {
            Ex::Dense(v) => (v.capacity(), Box::new(v.iter())),
            Ex::Sparse(m) => (m.capacity(), Box::new(m.values())),
        }
    }
}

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
        Members(Ex::Dense(t.exports.iter().map(|&j| exported_of(t, strings, j)).collect()), rel_entries(t, strings))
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
/// Each tile's: a Members of only the exports wanted (and the relations they lead to), and
/// their types and IDs (member's). What it hasn't, Ctx reads as before: never an answer
/// that the tile itself wouldn't give.
#[derive(Default)]
pub struct Pre {
    tiles: HashMap<u32, (Arc<Members>, HashMap<u32, Option<(u8, Option<u64>)>>)>,
    pub refs: usize,
}

type Taken = (HashMap<u32, Exported>, HashMap<u32, RelEntry>, HashMap<u32, Option<(u8, Option<u64>)>>, Vec<(i64, i64, bool)>);
type Got = HashMap<u32, (HashMap<u32, Exported>, HashMap<u32, RelEntry>, HashMap<u32, Option<(u8, Option<u64>)>>)>;

/// A Pre being found, a round at a time: the refs wanted, by tile, and what they found.
/// A pass decoding every tile anyway (Junctions::find) can offer each tile as it goes:
/// what's wanted of it is taken then, the refs that leads to wanted in turn (of tiles
/// still to come, taken as they come). finish loads the tiles for what's left.
pub struct Feed {
    state: Mutex<FeedState>,
    fed: AtomicUsize,
}
struct FeedState {
    want: HashMap<u32, Vec<(u32, bool)>>,
    seen: HashMap<(i64, i64), bool>,
    got: Got,
}

impl FeedState {
    /// Refs wanted, each once (walked once wanted walked).
    fn add(&mut self, todo: Vec<(i64, i64, bool)>) {
        for (tip, tex, walked) in todo {
            let (Ok(t), Ok(x)) = (u32::try_from(tip), u32::try_from(tex)) else { continue };
            let was = self.seen.get(&(tip, tex)).copied();
            if was == Some(true) || (was == Some(false) && !walked) {
                continue;
            }
            self.seen.insert((tip, tex), walked || was == Some(true));
            self.want.entry(t).or_default().push((x, walked));
        }
    }

    fn put(&mut self, tip: u32, (ex, rels, ids, next): Taken) {
        let g = self.got.entry(tip).or_default();
        g.0.extend(ex);
        g.1.extend(rels);
        g.2.extend(ids);
        self.add(next);
    }
}

impl Feed {
    pub fn new(low: &[u32], strings: &[Str], load: &(dyn Fn(u32) -> Option<Tile> + Sync)) -> Feed {
        use rayon::prelude::*;
        let todo: Vec<(i64, i64, bool)> = low.par_iter().flat_map_iter(|&tip| load(tip).map_or_else(Vec::new, |t| Pre::first_refs(&t, strings))).collect();
        let mut state = FeedState { want: HashMap::new(), seen: HashMap::new(), got: HashMap::new() };
        state.add(todo);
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
        Pre { tiles: st.got.into_iter().map(|(tip, (ex, rels, ids))| (tip, (Arc::new(Members(Ex::Sparse(ex), rels)), ids))).collect(), refs: st.seen.len() }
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

    /// What of `t` the refs `texs` want: each one's Exported and ID, the relations among
    /// those walked, and their members in other tiles, the next round's refs.
    fn take(t: &Tile, strings: &[Str], texs: &[(u32, bool)]) -> Taken {
        let (mut ex, mut ids, mut walk) = (HashMap::new(), HashMap::new(), Vec::new());
        for &(x, walked) in texs {
            let Some(&j) = t.exports.get(x as usize) else { continue };
            ids.insert(x, if j < 0 { None } else { let j = j as usize; Some((t.type_of(j), if j < t.count() { Some(t.ids[j]) } else { None })) });
            let e = exported_of(t, strings, j);
            if let (Exported::Rel(_, j), true) = (&e, walked) {
                walk.push(*j);
            }
            ex.insert(x, e);
        }
        let rels = rel_entries_from(t, strings, walk);
        let next: Vec<(i64, i64, bool)> = rels.values().flat_map(|r| r.members.iter().flat_map(|ms| ms.iter())).filter_map(|(_, target)| match target {
            Target::Foreign(tip, tex) => Some((*tip, *tex, true)),
            _ => None,
        }).collect();
        (ex, rels, ids, next)
    }
    pub fn tile_count(&self) -> usize {
        self.tiles.len()
    }

    /// About its bytes on the heap.
    pub fn heap_bytes(&self) -> usize {
        self.tiles.values().map(|(m, ids)| m.heap_bytes() + ids.capacity() * 32).sum()
    }
}

impl HeapBytes for Members {
    fn heap_bytes(&self) -> usize {
        let target = |m: &(Str, Target)| 48 + match &m.1 { Target::Way(Some((_, _, b)), _) => b.len(), _ => 0 };
        let (cap, it) = self.0.len_and_iter();
        64 + cap * std::mem::size_of::<Exported>()
            + it.map(|e| match e { Exported::Way(Some((_, _, b)), _) => b.len() + 16, Exported::Rel(Some((_, n)), _) => n.len() + 32, _ => 0 }).sum::<usize>()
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

/// Decoded GOB tiles (or what's made of them: predict.rs's), the least recently used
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
}

/// A kept shape: its rings marked (one per ring, if any is square or fine) and, a building's, its
/// rings: square, tried, joined.
pub struct Kept {
    pub g: Arc<Geom>,
    pub sq: Option<Vec<Ring>>,
    pub n: [u64; 3],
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
            return lossy(r, true);
        }
        match if fit { fit_ring(r, LIMIT) } else { None } {
            Some(f) => {
                sq.push(Ring::Square(f.sq));
                n[0] += 1;
                f.ring
            }
            None if fine => {
                sq.push(Ring::Fine);
                round(r)
            }
            None => {
                sq.push(Ring::Plain);
                lossy(r, true)
            }
        }
    };
    let out = match g {
        Geom::Polygon(rs) => Geom::Polygon(rs.iter().map(&mut ring).collect()),
        Geom::MultiPolygon(ps) => Geom::MultiPolygon(ps.iter().map(|p| p.iter().map(&mut ring).collect()).collect()),
        _ => return Kept { g: Arc::new(lossy_geometry(g)), sq: None, n: [0, 0, 0] },
    };
    let any = sq.iter().any(|x| !matches!(x, Ring::Plain));
    Kept { g: Arc::new(out), sq: if any { Some(sq) } else { None }, n }
}

const AREA_ROLES: [&str; 3] = ["outer", "inner", ""];

/// js/gob/index.js relationGeometry, with the build's getTile (which reads
/// any tile, up to EXTRA).
fn relation_geometry(ctx: &Ctx, tile: &Arc<Tile>, i: usize) -> RelGeom {
    let as_area = tile.relation(i).is_some_and(|r| r.area);
    let st = walk_with(&|tip, tex| ctx.foreign(tip, tex), &ctx.strings, tile, i, as_area, 2);
    if as_area {
        let (geometry, open, whole) = area_geometry(&st.outer, &st.inner);
        return RelGeom { geometry, incomplete: st.incomplete + open, clipped: st.clipped, whole };
    }
    RelGeom { geometry: collection_geometry(&st.lines, &st.points), incomplete: st.incomplete, clipped: st.clipped, whole: Vec::new() }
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

/// Walk relation i's members, reading foreign ones' tiles with get_tile.
pub fn walk_members(get_tile: &dyn Fn(i64) -> Option<Arc<Tile>>, strings: &[Str], tile: &Arc<Tile>, i: usize, as_area: bool, levels: u32) -> Walk {
    let foreign = |tip: i64, tex: i64| -> Option<Found> {
        let t = get_tile(tip)?;
        let idx = if tex >= 0 && (tex as usize) < t.exports.len() { t.exports[tex as usize] as i64 } else { -1 };
        Some(found(&t, idx))
    };
    walk_with(&foreign, strings, tile, i, as_area, levels)
}

/// The same, foreign members from `foreign` (tip, tex; None: no such tile).
pub fn walk_with(foreign: &dyn Fn(i64, i64) -> Option<Found>, strings: &[Str], tile: &Arc<Tile>, i: usize, as_area: bool, levels: u32) -> Walk {
    let mut st = Walk { outer: Vec::new(), inner: Vec::new(), lines: Vec::new(), points: Vec::new(), incomplete: 0, clipped: false, visited: HashSet::from([tile.ids[i]]) };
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

/// A member found, into st.
fn take(foreign: &dyn Fn(i64, i64) -> Option<Found>, strings: &[Str], st: &mut Walk, f: Found, role: &str, depth: u32, as_area: bool, levels: u32) {
    match f {
        Found::Bad => st.incomplete += 1,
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
            };
            if depth < levels && !st.visited.contains(&id) {
                st.visited.insert(id);
                match r {
                    RelRef::Tile(t, j) => walk(foreign, strings, st, &t, j, depth + 1, as_area, levels),
                    RelRef::Cached(ms, j) => walk_cached(foreign, strings, st, &ms, j, depth + 1, as_area, levels),
                }
            }
        }
    }
}

/// One record's JSON, its keys in the JS's order.
struct Rec {
    t: char,
    id: u64,
    tags: Tags,
    m: Option<Vec<(char, Option<u64>, Str)>>,
    b: Option<[f64; 4]>,
    p: Option<[f64; 2]>,
    order: Vec<&'static str>, // keys after t, id, tags, as set
    tl: bool,
    pt: Option<u32>,
    wz: Option<u8>,
    ca: Option<u32>,
    cl: Option<u32>,
    g: Option<Arc<Geom>>,
    sq: Option<Vec<Ring>>,
    o: Option<Geom>,
    /// Its parent relations' IDs, in order (#646).
    pa: Option<Vec<u64>>,
    /// A network way's junctions (#646): (its point's index in g's line or outer ring, node ID).
    j: Option<Vec<(u32, u64)>>,
}

impl Rec {
    fn new(t: char, id: u64, tags: Tags) -> Rec {
        Rec { t, id, tags, m: None, b: None, p: None, order: Vec::new(), tl: false, pt: None, wz: None, ca: None, cl: None, g: None, sq: None, o: None, pa: None, j: None }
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
    fn set(&mut self, k: &'static str) {
        if !self.order.contains(&k) {
            self.order.push(k);
        }
    }
    fn unset(&mut self, k: &'static str) {
        self.order.retain(|x| *x != k);
    }
    /// The record as tools/goblin/recbin.mjs writes it (recbin.rs): the fields set (and o
    /// only if it has one, tl only if true), its tags in a JS object's order.
    fn write_bin(&self, out: &mut Vec<u8>) {
        let on = |k: &str| self.order.contains(&k) && match k {
            "o" => self.o.is_some(),
            "tl" => self.tl,
            _ => true,
        };
        out.push(match self.t { 'n' => 0, 'w' => 1, _ => 2 });
        recbin::uv(out, self.id);
        let flags = recbin::FIELDS.iter().enumerate().filter(|(_, k)| on(k)).fold(0u64, |f, (i, _)| f | 1 << i);
        recbin::uv(out, flags);
        out.push(on("tl") as u8);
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
        for (k, v) in [("pt", self.pt), ("wz", self.wz.map(u32::from)), ("ca", self.ca), ("cl", self.cl)] {
            if on(k) {
                recbin::uv(out, v.unwrap() as u64);
            }
        }
        if on("g") {
            recbin::geom_sq(out, self.g.as_ref().unwrap(), self.sq.as_deref());
        }
        if on("o") {
            recbin::geom(out, self.o.as_ref().unwrap());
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
fn junctions_of(js: Vec<(usize, u64)>, ids: &[u64], c: &[f64], g: &Geom, loose: bool) -> Option<Vec<(u32, u64)>> {
    let line: &[Pt] = match g {
        Geom::LineString(l) => l,
        Geom::Polygon(rs) if !rs.is_empty() => &rs[0],
        _ => return None,
    };
    let n = ids.len();
    if n * 2 > c.len() || n == 0 {
        return None;
    }
    // Each node's point in the deduplicated, rounded list.
    let (mut at, mut pts): (Vec<usize>, Vec<Pt>) = (Vec::with_capacity(n), Vec::with_capacity(n));
    for k in 0..n {
        let p = crate::geometry::to_lon_lat(c[2 * k], c[2 * k + 1]);
        let p = grid(p);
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
        let mut out: Vec<(u32, u64)> = Vec::new();
        for (k, id) in js {
            let p = pts[at[k]];
            match line.iter().position(|q| *q == p) {
                Some(x) => out.push((if closed && x == m - 1 { 0 } else { x } as u32, id)),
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
    let mut out: Vec<(u32, u64)> = js
        .into_iter()
        .map(|(k, id)| {
            let mut x = if reversed { m - 1 - at[k] } else { at[k] };
            if closed && x == m - 1 {
                x = 0;
            }
            (x as u32, id)
        })
        .collect();
    // (Two nodes on one point, under a metre apart: both, at its index.)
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

/// build.mjs fromWater: a lake the tiles' water layer has from zoom wz keeps it; from 10
/// or before, no coarse outline, but its area's code (g: its whole shape, if it has one).
fn from_water(ctx: &Ctx, stats: &Stats, rec: &mut Rec, ty: u8, g: Option<&Geom>) {
    let w = &ctx.water[ty as usize];
    let Ok(k) = w.binary_search_by_key(&rec.id, |e| e.0) else { return };
    let wz = w[k].1;
    rec.wz = Some(wz);
    rec.set("wz");
    if wz > 10 {
        stats.water_late.fetch_add(1, Ordering::Relaxed);
        return;
    }
    rec.o = None;
    rec.unset("o");
    stats.water_only.fetch_add(1, Ordering::Relaxed);
    if let Some(g) = g {
        rec.ca = Some(crate::codec::area_code(geometry_area(g)));
        rec.set("ca");
    }
}

/// build.mjs asDot: a wood, wetland or stream the tiles have by ID, not a lake's: no
/// coarse outline, drawn from the tiles from 14 (wz 14), a dot before, with its area (ca)
/// or a stream its length (cl) (issue #234). DOTS=0: as before.
fn as_dot(stats: &Stats, rec: &mut Rec, g: Option<&Geom>) {
    static DOTS: OnceLock<bool> = OnceLock::new();
    if !*DOTS.get_or_init(|| std::env::var("DOTS").map_or(true, |v| v != "0")) || !rec.tl || rec.wz.is_some() {
        return;
    }
    let Some(g) = g else { return };
    let t = &rec.tags;
    let area = matches!(get(t, "natural"), Some("wood") | Some("wetland")) || get(t, "landuse") == Some("forest");
    if !area && get(t, "waterway") != Some("stream") {
        return;
    }
    let size = if area { geometry_area(g) } else { line_metres(g) };
    if size == 0.0 {
        return;
    }
    rec.o = None;
    rec.unset("o");
    rec.wz = Some(14);
    rec.set("wz");
    stats.dots.fetch_add(1, Ordering::Relaxed);
    if area {
        rec.ca = Some(crate::codec::area_code(size));
        rec.set("ca");
    } else {
        rec.cl = Some(crate::codec::area_code(size));
        rec.set("cl");
    }
}

/// build.mjs flatLength: metres along a line, flat at each step's mid-latitude (to the bit).
fn flat_length(pts: &[Pt]) -> f64 {
    let mut m = 0.0;
    for i in 1..pts.len() {
        let dx = (pts[i][0] - pts[i - 1][0]) * crate::jsmath::cos(((pts[i][1] + pts[i - 1][1]) / 2.0) * std::f64::consts::PI / 180.0);
        let dy = pts[i][1] - pts[i - 1][1];
        m += (dx * dx + dy * dy).sqrt() * 111195.0;
    }
    m
}
fn line_metres(g: &Geom) -> f64 {
    match g {
        Geom::LineString(l) => flat_length(l),
        Geom::MultiLineString(ls) => ls.iter().fold(0.0, |m, l| m + flat_length(l)),
        _ => 0.0,
    }
}

/// One tile's records as JSON, and how many.
pub fn tile_records(ctx: &Ctx, stats: &Stats, tip: u32, clean: &dyn Fn(&crate::tile::Tags) -> Option<Tags>) -> (Vec<u8>, usize) {
    let tile = ctx.load(tip).expect("a build tile");
    let mut body: Vec<u8> = Vec::new();
    let mut count = 0;
    for i in 0..tile.count() {
        let Some(raw) = tile.tags(i, &ctx.strings) else { continue };
        let Some(tags) = clean(&raw) else { continue };
        let ty = tile.type_of(i);
        let id = tile.ids[i];
        let mut rec = Rec::new(TYPES[ty as usize], id, tags);
        if ty == NODE {
            let Some((x, y)) = tile.node_xy(i) else { continue };
            let Geom::Point(p) = point_geometry(x as f64, y as f64) else { unreachable!() };
            rec.p = Some(grid(p));
            rec.set("p");
            rec.tl = has(&ctx.in_tiles[0], id);
            rec.set("tl");
        } else if ty == WAY {
            let Some(c) = tile.way_coords(i) else { continue };
            if c.len() < 2 {
                continue;
            }
            let network = ctx.junctions.is_some() && crate::junctions::is_network(&raw);
            // (Option A: another way with a point on the network, its junctions there too.)
            let other = !network && ctx.junctions.as_ref().is_some_and(|jn| tile.way_node_ids(i).is_some_and(|ids| jn.touches(&ids)));
            let c0 = if network || other { Some(c.clone()) } else { None };
            // (Neither it nor a network area with a junction, a pedestrian square or a station, is squared.)
            let plain = ctx.junctions.as_ref().is_some_and(|jn| tile.way_node_ids(i).is_some_and(|ids| keeps_points(jn, &ids, network)));
            let g = way_geometry(c, tile.is_area(i));
            rec.b = Some(bbox_of(&g));
            rec.set("b");
            rec.p = Some(label_point(&g));
            rec.set("p");
            if may_contain(&rec.tags, ctx.all_containers) && ctx.is_container(&g, 1e15 + id as f64, tip) {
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
                // (build.mjs: a plain building, a point inside it for its outline in the tiles.)
                stats.buildings.fetch_add(1, Ordering::Relaxed);
                let tp = match &g {
                    Geom::Polygon(rings) if ctx.basemap && plain_building(&rec.tags) => tile_point(&rings[0], rec.p.unwrap()),
                    _ => None,
                };
                if let Some((p, size)) = tp {
                    rec.b = None;
                    rec.unset("b");
                    rec.p = Some(p);
                    rec.pt = Some(size);
                    rec.set("pt");
                    stats.points.fetch_add(1, Ordering::Relaxed);
                } else {
                    let k = if plain { unsquared(&g, true) } else { building_geometry(&g, None) };
                    stats.count_way(&k);
                    rec.keep(&k);
                    stats.kept.fetch_add(1, Ordering::Relaxed);
                }
            } else if has(&ctx.in_tiles[1], id) {
                rec.tl = true;
                rec.set("tl");
                if ctx.ov.on {
                    rec.o = overview(&g, &ctx.ov);
                    rec.set("o");
                }
                from_water(ctx, stats, &mut rec, WAY, Some(&g));
                as_dot(stats, &mut rec, Some(&g));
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
                if let Some(ids) = tile.way_node_ids(i) {
                    let js = if network { jn.of(&ids) } else { jn.of_other(&ids) };
                    if let Some(j) = junctions_of(js, &ids, c0, g, !network) {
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
            let ([w, s], [e, n]) = (grid([bb[0], bb[1]]), grid([bb[2], bb[3]]));
            rec.b = Some([w, s, e, n]);
            rec.set("b");
            if has(&ctx.in_tiles[2], id) {
                rec.tl = true;
                rec.set("tl");
                rec.p = Some(grid([(bb[0] + bb[2]) / 2.0, (bb[1] + bb[3]) / 2.0]));
                rec.set("p");
                let area = tile.relation(i).is_some_and(|r| r.area);
                let mut shape: Option<RelGeom> = None;
                if area || (ctx.ov.on && !is_building(&rec.tags) && (bb[2] - bb[0] >= ctx.ov.min || bb[3] - bb[1] >= ctx.ov.min)) {
                    let res = shape.insert(relation_geometry(ctx, &tile, i));
                    ctx.note_incomplete(id, &rec.tags, &bb, &res);
                    if let Some(geometry) = &res.geometry {
                        rec.p = Some(label_point(geometry));
                        if may_contain(&rec.tags, ctx.all_containers) && ctx.is_container(geometry, 2e15 + id as f64, tip) {
                            if is_building(&rec.tags) {
                                rec.keep(&building_geometry(geometry, Some(&res.whole)));
                            } else {
                                let k = square_area(geometry, Some(&res.whole));
                                AREA_SQUARE.fetch_add(k.n[0], Ordering::Relaxed);
                                rec.keep(&k);
                            }
                            rec.tl = false;
                            rec.unset("tl");
                            rec.unset("o");
                            stats.containers.fetch_add(1, Ordering::Relaxed);
                        } else if ctx.ov.on && !is_building(&rec.tags) {
                            rec.o = overview(geometry, &ctx.ov);
                            rec.set("o");
                        }
                    }
                }
                if rec.tl {
                    from_water(ctx, stats, &mut rec, RELATION, shape.as_ref().and_then(|r| r.geometry.as_ref()));
                    as_dot(stats, &mut rec, shape.as_ref().and_then(|r| r.geometry.as_ref()));
                }
            } else {
                let cached = ctx.rels.get(id);
                let g = match cached {
                    Some(g) => g,
                    None => {
                        let res = relation_geometry(ctx, &tile, i);
                        ctx.note_incomplete(id, &rec.tags, &bb, &res);
                        let k = res.geometry.as_ref().map(|g| {
                            Arc::new(if is_building(&rec.tags) { building_geometry(g, Some(&res.whole)) } else { square_area(g, Some(&res.whole)) })
                        });
                        ctx.rels.put(id, k)
                    }
                };
                if let Some(k) = g {
                    rec.p = Some(label_point(&k.g));
                    rec.keep(&k);
                    rec.set("p");
                } else {
                    rec.p = Some(grid([(bb[0] + bb[2]) / 2.0, (bb[1] + bb[3]) / 2.0]));
                    rec.set("p");
                }
            }
        }
        let pa = parents_of(ctx, &tile, i);
        if !pa.is_empty() {
            rec.pa = Some(pa);
            rec.set("pa");
        }
        if rec.tl {
            stats.in_tiles.fetch_add(1, Ordering::Relaxed);
        }
        stats.features.fetch_add(1, Ordering::Relaxed);
        rec.write_bin(&mut body);
        count += 1;
    }
    let mut out = recbin::MAGIC.to_vec();
    recbin::uv(&mut out, count as u64);
    out.extend_from_slice(&body);
    (out, count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mercator::Box;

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
    fn two_junctions_on_one_point_are_both_kept() {
        // Nodes 1 and 2 under a metre apart (here, on one spot): one point of the kept shape,
        // and both its junctions (a roundabout's node a street ends at, beside another).
        let c = [1.0e8, 5.0e8, 1.0e8, 5.0e8, 1.001e8, 5.001e8];
        let pt = |k: usize| { grid(crate::geometry::to_lon_lat(c[2 * k], c[2 * k + 1])) };
        let g = Geom::LineString(vec![pt(0), pt(2)]);
        let jn = crate::junctions::Junctions::of_shared(&[2]);
        assert_eq!(junctions_of(jn.of(&[1, 2, 3]), &[1, 2, 3], &c, &g, false), Some(vec![(0, 1), (0, 2), (1, 3)]));
    }

    /// The Egg Fountain (way 182450369, issue #271): a 3.1 by 3.5 m rectangle, turned.
    fn egg() -> Vec<Pt> {
        vec![[-80.5433209, 43.4717544], [-80.5433049, 43.4717294], [-80.5432656, 43.4717426], [-80.5432815, 43.4717676], [-80.5433209, 43.4717544]]
    }

    #[test]
    fn an_area_square_where_it_fits_else_as_before() {
        let k = square_area(&Geom::Polygon(vec![egg()]), None);
        assert!(matches!(k.sq.as_deref(), Some([Ring::Square(_)])), "the fountain is square");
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

/// A building in the "buildings" theme (js/goblin/themes.js themeOf: 1).
fn plain_building(tags: &Tags) -> bool {
    const PLACE_KEYS: [&str; 15] = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse"];
    let truthy = |k: &str| get(tags, k).is_some_and(|v| !v.is_empty());
    (truthy("building") || truthy("building:part")) && !PLACE_KEYS.iter().any(|k| get(tags, k).is_some())
}
