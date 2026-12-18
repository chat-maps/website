// SPDX-License-Identifier: AGPL-3.0-only
// goblin-rs predict-ids: which OSM ids OpenFreeMap's z14 tiles carry, worked
// out from a GOB with the rules of the tileset it builds (omt.rs), not read
// from its tiles. Writes the IDS.json the goblin build reads, or (OUT.bin) its IDS.bin
// (idsbin.rs): the same, in about a ninth of the room (Canada: 60 MB, not 554).
//   [JOBS=n] [DETAIL=rows.tsv] [TILES=tiles.tsv] [ANY_TILE=1] goblin-rs predict-ids GOB OUT.json|OUT.bin [w,s,e,n …]
// Boxes limit it to their z14 tiles (features elsewhere, and tiles outside,
// don't count); none: the planet. EXTENT=w,s,e,n only limits the regions read
// (as the build's EXTENT), keeping the planet's rules.
//
// Some layers merge features with the same attributes in a tile into one,
// which loses their ids. An id is kept only if its feature keeps it in every
// z14 tile it crosses (issue #200: else the goblin skips its shape, and the
// stretch where it was merged can't be drawn); stretches of under GRAZE_M
// meters (lines) or GRAZE_M2 square meters (areas) inside a tile don't count.
// ANY_TILE=1: in any one tile, as the tiles themselves would list it.
//
// The planet is done in regions (z12 tiles, REGION_ZOOM), in parallel: each
// reads the GOB tiles over it and a margin, so every feature that meets one
// of its z14 tiles (with the buffer) is counted there. A feature in more than
// one region keeps a small state per region until all are done. Regions go in
// Z-order, so the ones done together share their GOB tiles (and the cache
// rereads fewer: on Canada with a 512 MB cache, 21 GB instead of 34 GB).
// DETAIL: per feature and layer, its status with either rule (any, every).
// TILES: per z14 tile, feature and layer, its status there and how much of it
// is inside (meters, square meters, or 1 for the tile a point is in).
//
// Below z14 the tiles' water layer has an OSM lake (Water.java: min zoom 6,
// setMinPixelSizeBelowZoom(11, 2)) where its biggest part's outer ring is at
// least 4 px² (to z11) or 1 px² (z12-13; Planetiler's FeatureRenderer). For each
// id kept, IDS.json's waterFrom has the first zoom it is surely there (water_zoom:
// with a margin), for the map to draw it from the tiles from then on (issue #236).

use crate::archive::{walk_tile_index, Archive};
use crate::area::area_rings;
use crate::build::walk_members;
use crate::geometry::way_coords;
use crate::mercator::Box as GBox;
use crate::omt::{self, At, Bound, Context, Emit, GType, Layer, Route};
use crate::planar::{self, Cover, Poly, Shape, Window, P};
use crate::tile::{decode_tile, MemberRef, Str, Tile, NODE, RELATION, WAY};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet, FxHasher};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

const Z: u32 = 14;
/// GeoDesk units in a z14 tile.
const UNIT: f64 = (1u64 << (32 - Z)) as f64;
const TWO_31: f64 = 2147483648.0;

fn tile_x(x: f64) -> f64 {
    (x + TWO_31) / UNIT
}
fn tile_y(y: f64) -> f64 {
    (TWO_31 - y) / UNIT
}
fn to_tile(c: &[f64]) -> Vec<P> {
    c.chunks_exact(2).map(|p| [tile_x(p[0]), tile_y(p[1])]).collect()
}
/// Meters in a tile unit at z14 tile row y.
fn meters_per_unit(y: i64) -> f64 {
    let n = (1i64 << Z) as f64;
    let lat = (std::f64::consts::PI * (1.0 - 2.0 * (y as f64 + 0.5) / n)).sinh().atan();
    40075016.686 * lat.cos() / n
}

// ---- statuses ----

const MERGED: u8 = 0;
const UNSURE: u8 = 1;
const OK: u8 = 2;
const NONE: u8 = 255;
const STATUS: [&str; 3] = ["merged", "unsure", "ok"];

/// Ids: a bitmap in zeroed pages (only those written to take memory), or for
/// sparse ids (nodes) a list, sorted at the end.
enum IdSet {
    Bits(Vec<OnceLock<Box<[AtomicU64]>>>),
    List(Vec<Mutex<Vec<u64>>>),
}
const PAGE_BITS: u32 = 22;

fn zeroed_page() -> Box<[AtomicU64]> {
    let n = (1usize << PAGE_BITS) / 64;
    let v: Vec<u64> = vec![0; n];
    // (AtomicU64 has u64's layout; vec![0] is calloc's lazily zeroed memory.)
    let p = Box::into_raw(v.into_boxed_slice()) as *mut [AtomicU64];
    unsafe { Box::from_raw(p) }
}

impl IdSet {
    fn bits(max_id: u64) -> IdSet {
        IdSet::Bits((0..(max_id >> PAGE_BITS) + 1).map(|_| OnceLock::new()).collect())
    }
    fn list() -> IdSet {
        IdSet::List((0..64).map(|_| Mutex::new(Vec::new())).collect())
    }
    fn insert(&self, id: u64) {
        match self {
            IdSet::Bits(pages) => {
                let Some(page) = pages.get((id >> PAGE_BITS) as usize) else { panic!("id {id} beyond the id space") };
                let bit = id & ((1 << PAGE_BITS) - 1);
                page.get_or_init(zeroed_page)[(bit / 64) as usize].fetch_or(1 << (bit % 64), Ordering::Relaxed);
            }
            IdSet::List(shards) => shards[(id % 64) as usize].lock().unwrap().push(id),
        }
    }
    /// In it? (Bitmaps only.)
    fn contains(&self, id: u64) -> bool {
        match self {
            IdSet::Bits(pages) => {
                let bit = id & ((1 << PAGE_BITS) - 1);
                pages.get((id >> PAGE_BITS) as usize).and_then(|p| p.get()).is_some_and(|w| w[(bit / 64) as usize].load(Ordering::Relaxed) >> (bit % 64) & 1 == 1)
            }
            IdSet::List(_) => unimplemented!("contains on a list"),
        }
    }
    /// Each id once, in order.
    fn for_each(&self, mut f: impl FnMut(u64)) {
        match self {
            IdSet::Bits(pages) => {
                for (p, page) in pages.iter().enumerate() {
                    let Some(words) = page.get() else { continue };
                    for (w, word) in words.iter().enumerate() {
                        let mut v = word.load(Ordering::Relaxed);
                        while v != 0 {
                            let b = v.trailing_zeros() as u64;
                            f(((p as u64) << PAGE_BITS) + w as u64 * 64 + b);
                            v &= v - 1;
                        }
                    }
                }
            }
            IdSet::List(shards) => {
                let mut all: Vec<u64> = Vec::new();
                for s in shards {
                    let mut v = s.lock().unwrap();
                    v.sort_unstable();
                    v.dedup();
                    all.extend_from_slice(&v);
                }
                all.sort_unstable();
                all.into_iter().for_each(f);
            }
        }
    }
}

// ---- lakes zoomed out ----

/// Lakes' first zooms are claimed only this far over the threshold.
const MARGIN: (i128, i128) = (5, 4);

/// The first zoom (6 to 13) the tiles' water layer surely has a polygon whose
/// outer rings (GeoDesk units, x, y after each other; world: 2^32 a side) are
/// these: its biggest ring's area, in 256-px tile pixels at the zoom, at least
/// MARGIN times 4 px² (to z11) or 1 px² (z12, 13). None: not before z14.
/// Exact: twice the area in whole units², against 2^(49 - 2z) to a pixel.
pub fn water_zoom<'a>(rings: impl IntoIterator<Item = &'a [f64]>) -> Option<u8> {
    let twice = |c: &[f64]| -> i128 {
        let n = c.len() / 2;
        let mut a: i128 = 0;
        for i in 0..n {
            let j = (i + 1) % n;
            let (x0, y0, x1, y1) = (c[2 * i] as i64 as i128, c[2 * i + 1] as i64 as i128, c[2 * j] as i64 as i128, c[2 * j + 1] as i64 as i128);
            a += x0 * y1 - x1 * y0;
        }
        a.abs()
    };
    let a2 = rings.into_iter().map(twice).max()?;
    (6u32..=13)
        .find(|&z| {
            let px: i128 = if z <= 11 { 4 } else { 1 };
            MARGIN.1 * a2 >= (MARGIN.0 * px) << (49 - 2 * z)
        })
        .map(|z| z as u8)
}

// ---- GOB tiles, shared by the threads ----

struct Loaded {
    tile: Arc<Tile>,
    /// Each feature's box (GeoDesk units): min x, min y, max x, max y.
    bbox: Vec<[i32; 4]>,
    bytes: usize,
}

impl crate::build::HeapBytes for Loaded {
    fn heap_bytes(&self) -> usize {
        self.bytes
    }
}

/// The tiles, shared by the threads: build.rs's cache (each tile decoded once, the
/// oldest found without a scan, evicted ones dropped outside its lock).
struct Cache<'a> {
    gob: &'a Archive,
    strings: Vec<Str>,
    tiles: crate::build::TileCache<Loaded>,
    loads: AtomicU64,
    load_bytes: AtomicU64,
}

impl Cache<'_> {
    fn get(&self, tip: u32) -> Option<Arc<Loaded>> {
        self.tiles.get(tip, &|| self.decode(tip))
    }

    fn decode(&self, tip: u32) -> Option<Loaded> {
        let info = self.gob.info.get(&tip)?;
        let raw = self.gob.tile_bytes(tip).ok()?;
        self.loads.fetch_add(1, Ordering::Relaxed);
        self.load_bytes.fetch_add(self.gob.tiles[&tip].size as u64, Ordering::Relaxed);
        let len = raw.len();
        let tile = decode_tile(raw, &info.bounds).ok()?;
        // (Read often here, a feature's tags are read once.)
        tile.keep_tags(&self.strings);
        let bbox = (0..tile.count())
            .map(|i| match tile.type_of(i) {
                NODE => tile.node_xy(i).map_or([1, 1, 0, 0], |(x, y)| [x, y, x, y]),
                WAY => tile.way_coords(i).map_or([1, 1, 0, 0], |c| {
                    let mut b = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
                    for p in c.chunks_exact(2) {
                        b = [b[0].min(p[0] as i32), b[1].min(p[1] as i32), b[2].max(p[0] as i32), b[3].max(p[1] as i32)];
                    }
                    b
                }),
                _ => tile.relation(i).and_then(|r| r.bounds).map_or([1, 1, 0, 0], |b| [b.min_x as i32, b.min_y as i32, b.max_x as i32, b.max_y as i32]),
            })
            .collect::<Vec<_>>();
        let bytes = len * 2 + bbox.len() * 64;
        Some(Loaded { tile: Arc::new(tile), bbox, bytes })
    }

    fn tile(&self, tip: i64) -> Option<Arc<Tile>> {
        self.get(u32::try_from(tip).ok()?).map(|l| l.tile.clone())
    }

    /// A member or parent reference: its tile and index there.
    fn resolve(&self, from: &Arc<Tile>, r: &MemberRef) -> Option<(Arc<Tile>, usize)> {
        match *r {
            MemberRef::Local(l) => Some((from.clone(), l as usize)).filter(|(t, j)| *j < t.count()),
            MemberRef::Foreign { tip, tex } => {
                let t = self.tile(tip)?;
                let j = *t.exports.get(usize::try_from(tex).ok()?)?;
                if j < 0 || j as usize >= t.count() {
                    return None;
                }
                Some((t, j as usize))
            }
        }
    }
}

// ---- regions ----

#[derive(Clone, Copy)]
struct Region {
    x0: i64,
    y0: i64,
    n: i64,
}

impl Region {
    fn holds(&self, x: i64, y: i64) -> bool {
        x >= self.x0 && x < self.x0 + self.n && y >= self.y0 && y < self.y0 + self.n
    }
    /// Its z14 tiles plus a margin, in GeoDesk units.
    fn load_box(&self, margin: f64) -> GBox {
        let gx = |t: f64| (t * UNIT - TWO_31).clamp(-TWO_31, TWO_31 - 1.0) as i64;
        let gy = |t: f64| (TWO_31 - t * UNIT).clamp(-TWO_31, TWO_31 - 1.0) as i64;
        GBox {
            min_x: gx(self.x0 as f64 - margin),
            max_x: gx((self.x0 + self.n) as f64 + margin),
            min_y: gy((self.y0 + self.n) as f64 + margin),
            max_y: gy(self.y0 as f64 - margin),
        }
    }
}

/// Regions: the z(REGION_ZOOM) tiles over the GOB's tiles, or a tile above
/// that zoom that nothing finer covers (a leaf, or a parent's child slot with
/// no tile: there, only the parent's features).
fn regions(gob: &Archive, zoom: u32, cover: &Option<Vec<[i64; 4]>>) -> Vec<Region> {
    let present: FxHashSet<(u32, i64, i64)> = gob.info.values().map(|t| (t.zoom, t.col, t.row)).collect();
    let mut zooms: Vec<u32> = present.iter().map(|t| t.0).collect();
    zooms.sort();
    zooms.dedup();
    let mut parents: FxHashSet<(u32, i64, i64)> = FxHashSet::default();
    for t in gob.info.values() {
        for z in 0..t.zoom {
            parents.insert((z, t.col >> (t.zoom - z), t.row >> (t.zoom - z)));
        }
    }
    let mut out: FxHashSet<(u32, i64, i64)> = FxHashSet::default();
    let mut add = |z: u32, c: i64, r: i64| {
        if z >= zoom { out.insert((zoom, c >> (z - zoom), r >> (z - zoom))) } else { out.insert((z, c, r)) };
    };
    for t in gob.info.values() {
        if !parents.contains(&(t.zoom, t.col, t.row)) {
            add(t.zoom, t.col, t.row);
            continue;
        }
        if t.zoom >= zoom {
            add(t.zoom, t.col, t.row);
            continue;
        }
        let Some(&zc) = zooms.iter().find(|z| **z > t.zoom) else { continue };
        let k = 1i64 << (zc - t.zoom);
        for r in (t.row * k)..(t.row + 1) * k {
            for c in (t.col * k)..(t.col + 1) * k {
                if !present.contains(&(zc, c, r)) {
                    add(zc, c, r);
                }
            }
        }
    }
    let mut rs: Vec<(u32, i64, i64)> = out.into_iter().collect();
    rs.sort();
    let mut gs: Vec<Region> = rs
        .into_iter()
        .map(|(z, c, r)| Region { x0: c << (Z - z), y0: r << (Z - z), n: 1 << (Z - z) })
        .filter(|g| cover.as_ref().map_or(true, |bs| bs.iter().any(|b| b[0] < g.x0 + g.n && b[2] >= g.x0 && b[1] < g.y0 + g.n && b[3] >= g.y0)))
        .collect();
    z_order(&mut gs);
    gs
}

fn z_order(gs: &mut [Region]) {
    gs.sort_by_key(|g| morton(g.x0, g.y0));
}

/// A z14 tile's place in Z-order: its column's and row's bits interleaved.
fn morton(x: i64, y: i64) -> u64 {
    (0..Z).fold(0, |k, b| k | ((x as u64 >> b & 1) << (2 * b)) | ((y as u64 >> b & 1) << (2 * b + 1)))
}

// ---- what a region leaves behind ----

/// A feature's layer in more than one region: the best status in any of its
/// tiles, the worst in the ones that count, and, if none counts, its biggest.
#[derive(Clone, Copy)]
struct Cross {
    any: u8,
    every: u8,
    biggest: f32,
    at_biggest: u8,
}

#[derive(Default, Clone, Copy)]
struct LayerStats {
    features: u64,
    any_ok: u64,
    every_ok: u64,
}

struct Out {
    any_rule: bool,
    ids: [IdSet; 3],
    /// The other rule's ids (with boxes only, to compare).
    other: Option<[IdSet; 3]>,
    cross: Vec<Mutex<FxHashMap<u64, Cross>>>,
    stats: Mutex<[LayerStats; 16]>,
    detail: Option<Mutex<std::io::BufWriter<std::fs::File>>>,
    tiles: Option<Mutex<std::io::BufWriter<std::fs::File>>>,
    features: AtomicU64,
    relations: AtomicU64,
    relations_failed: AtomicU64,
    /// Lakes' first zooms in the water layer (water_zoom; 0, none), by id << 2 | type.
    water: Vec<Mutex<FxHashMap<u64, u8>>>,
}

const TYPES: [char; 3] = ['n', 'w', 'r'];

/// Does the map draw this layer's features' shapes from the tiles, picked out by
/// ID (js/main.js addTileShapes: VT_FILLS and VT_LINES)?
fn drawn(layer: Layer) -> bool {
    use Layer::*;
    matches!(layer, Building | Water | Landuse | Landcover | Park | Aeroway | Transportation | Waterway | Boundary)
}

/// Is this tile feature its source's shape, as the map draws it (not a label's point)?
fn a_shape(e: &Emit) -> bool {
    e.at == At::Geom && drawn(e.layer)
}

impl Out {
    /// In the tiles (`any`, `every`: in a tile it is in, in every one). A way or
    /// relation only where they have its shape, as the map draws it (`shape`);
    /// a label's point won't do (the sidecar keeps its shape then).
    fn keep(&self, typ: u8, id: u64, any: u8, every: u8, shape: bool) {
        if typ != NODE && !shape {
            return;
        }
        let (mine, theirs) = if self.any_rule { (any, every) } else { (every, any) };
        if mine == OK {
            self.ids[typ as usize].insert(id);
        }
        if let Some(o) = &self.other {
            if theirs == OK {
                o[typ as usize].insert(id);
            }
        }
    }
    fn row(&self, typ: u8, id: u64, layer: Layer, any: u8, every: u8) {
        if let Some(d) = &self.detail {
            writeln!(d.lock().unwrap(), "{}\t{id}\t{}\t{}\t{}", TYPES[typ as usize], layer.name(), STATUS[any as usize], STATUS[every as usize]).unwrap();
        }
    }
    fn finish(&self, typ: u8, id: u64, layer: Layer, any: u8, every: u8) {
        // (Merged ones: their own shapes, a housenumber's point but in a layer not drawn.)
        self.keep(typ, id, any, every, drawn(layer));
        self.row(typ, id, layer, any, every);
        let mut s = self.stats.lock().unwrap();
        let l = &mut s[layer as usize];
        l.features += 1;
        l.any_ok += (any == OK) as u64;
        l.every_ok += (every == OK) as u64;
    }
}

impl Out {
    /// A feature in the water layer, from zoom wz (if any). (The higher, if two regions differ.)
    fn water_at(&self, typ: u8, id: u64, wz: Option<u8>) {
        let wz = wz.unwrap_or(0);
        let k = (id << 2) | typ as u64;
        let mut m = self.water[(id % self.water.len() as u64) as usize].lock().unwrap();
        let e = m.entry(k).or_insert(wz);
        *e = (*e).max(wz);
    }
}

fn cross_key(typ: u8, layer: Layer, ord: u8, id: u64) -> u64 {
    (id << 9) | ((typ as u64) << 7) | ((layer as u64) << 2) | ord as u64
}

// ---- one region ----

/// A relation a feature is in, as far as the layers care.
struct RelInfo {
    route: Option<Route>,
    bound: Option<Bound>,
    /// type=building: its tile and index, for its members' roles.
    building: Option<(Arc<Tile>, usize)>,
}

/// One feature's emit in one layer, in this region.
struct Rec {
    typ: u8,
    id: u64,
    layer: Layer,
    ord: u8,
    /// Stretches under this (meters, square meters, or for points 0.5) don't count.
    min_inside: f64,
    complete: bool,
    keys: Vec<u64>,
    hn: Option<(u64, u64, bool)>,
    tiles: Vec<(u32, f32)>,
}

struct Ctx<'a> {
    cache: Cache<'a>,
    cover: Option<Vec<[i64; 4]>>,
    out: Out,
    /// Relations with an area or not (and their water_zoom), done once (planet only).
    rel_ok: Mutex<FxHashMap<u64, Option<Option<u8>>>>,
    graze_m: f64,
    graze_m2: f64,
}

impl Ctx<'_> {
    fn covered(&self, x: i64, y: i64) -> bool {
        self.cover.as_ref().map_or(true, |bs| bs.iter().any(|b| x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]))
    }
}

fn hash_key(layer: Layer, k: &str) -> u64 {
    let mut h = FxHasher::default();
    (layer as u8).hash(&mut h);
    k.hash(&mut h);
    h.finish()
}

fn mergeable(e: &Emit) -> bool {
    e.keys.is_some() || e.bld.is_some() || e.hn.is_some()
}

fn tags_of(t: &Tile, i: usize) -> &[(Str, Str)] {
    t.kept_tags(i)
}

fn is_closed(c: &[f64]) -> bool {
    c.len() >= 4 && c[0] == c[c.len() - 2] && c[1] == c[c.len() - 1]
}

fn region(ctx: &Ctx, g: Region) {
    let cache = &ctx.cache;
    let gob = cache.gob;
    // (The widest buffer of a merging layer: 8 px. With boxes, labels' too
    // (256 px), for those just outside them.)
    let lb = g.load_box(if ctx.cover.is_some() { 257.0 / 256.0 } else { 8.0 / 256.0 });
    let mut tips = Vec::new();
    walk_tile_index(&gob.meta.tile_index, gob.meta.zoom_levels, &lb, &mut |t| {
        if gob.tiles.get(&t.tip).is_some_and(|e| e.size > 0) {
            tips.push(t.tip);
        }
    });
    let loaded: Vec<Arc<Loaded>> = tips.iter().filter_map(|&t| cache.get(t)).collect();
    let meets = |b: &[i32; 4]| (b[0] as i64) <= lb.max_x && (b[2] as i64) >= lb.min_x && (b[1] as i64) <= lb.max_y && (b[3] as i64) >= lb.min_y;
    // Every feature over the region once.
    let mut seen: FxHashSet<u64> = FxHashSet::default();
    let mut feats: Vec<(u32, u32)> = Vec::new();
    for (n, l) in loaded.iter().enumerate() {
        let t = &l.tile;
        for i in 0..t.count() {
            if !meets(&l.bbox[i]) {
                continue;
            }
            if seen.insert((t.ids[i] << 2) | t.type_of(i) as u64) {
                feats.push((n as u32, i as u32));
            }
        }
    }
    drop(seen);
    let get_tile = |tip: i64| cache.tile(tip);

    // Motorway junctions: the highest class of highway through each.
    let mut junctions: FxHashMap<(i32, i32), u8> = FxHashMap::default();
    for &(n, i) in &feats {
        let t = &loaded[n as usize].tile;
        let i = i as usize;
        if t.type_of(i) == NODE && omt::get(tags_of(t, i), "highway") == Some("motorway_junction") {
            if let Some(xy) = t.node_xy(i) {
                junctions.insert(xy, 0);
            }
        }
    }
    if !junctions.is_empty() {
        for &(n, i) in &feats {
            let t = &loaded[n as usize].tile;
            let i = i as usize;
            if t.type_of(i) != WAY {
                continue;
            }
            let v = omt::highway_class_value(omt::get(tags_of(t, i), "highway").unwrap_or(""));
            if v == 0 {
                continue;
            }
            if let Some(c) = t.way_coords(i) {
                for p in c.chunks_exact(2) {
                    if let Some(j) = junctions.get_mut(&(p[0] as i32, p[1] as i32)) {
                        *j = (*j).max(v);
                    }
                }
            }
        }
    }

    // Relations' areas, and the relations features are in.
    // (With its water_zoom.)
    let area_of = |t: &Arc<Tile>, i: usize| -> Option<(Vec<Poly>, Option<u8>)> {
        ctx.out.relations.fetch_add(1, Ordering::Relaxed);
        // (osmium reads only member ways, not sub-relations.)
        let st = walk_members(&get_tile, &cache.strings, t, i, true, 0);
        let (polys, open) = area_rings(&st.outer, &st.inner);
        // (osmium makes no area of a multipolygon with members missing or a ring open.)
        if st.incomplete > 0 || open > 0 || polys.is_empty() {
            ctx.out.relations_failed.fetch_add(1, Ordering::Relaxed);
            return None;
        }
        let wz = water_zoom(polys.iter().map(|p| p[0].as_slice()));
        Some((polys.iter().map(|p| p.iter().map(|r| to_tile(r)).collect()).collect(), wz))
    };
    let in_water = |es: &[Emit]| es.iter().any(|e| e.layer == Layer::Water && e.at == At::Geom);
    let mut rel_info: FxHashMap<(usize, usize), Option<Arc<RelInfo>>> = FxHashMap::default();
    let mut parents_of = |t: &Arc<Tile>, i: usize| -> Vec<Arc<RelInfo>> {
        let mut out = Vec::new();
        for r in t.parent_relations(i) {
            let Some((rt, j)) = cache.resolve(t, &r) else { continue };
            if rt.type_of(j) != RELATION {
                continue;
            }
            let info = rel_info
                .entry((Arc::as_ptr(&rt) as usize, j))
                .or_insert_with(|| {
                    let tags = tags_of(&rt, j);
                    let id = rt.ids[j];
                    let route = omt::route_of(tags, id);
                    let bound = omt::bound_of(tags, id);
                    let building = if omt::get(tags, "type") == Some("building") { Some((rt.clone(), j)) } else { None };
                    if route.is_none() && bound.is_none() && building.is_none() {
                        None
                    } else {
                        Some(Arc::new(RelInfo { route, bound, building }))
                    }
                })
                .clone();
            out.extend(info);
        }
        out
    };
    let is_outline = |parents: &[Arc<RelInfo>], typ: u8, id: u64| -> bool {
        parents.iter().filter_map(|p| p.building.as_ref()).any(|(rt, j)| {
            rt.members(*j, &cache.strings).iter().any(|m| {
                &*m.role == "outline" && cache.resolve(rt, &m.r).is_some_and(|(mt, k)| mt.type_of(k) == typ && mt.ids[k] == id)
            })
        })
    };

    // A feature's shapes and what the layers make of them.
    struct Made {
        typ: u8,
        id: u64,
        emits: Vec<(Emit, Arc<Shape>)>,
    }
    let mut make = |n: u32, i: u32| -> Option<Made> {
        let t = &loaded[n as usize].tile;
        let i = i as usize;
        let typ = t.type_of(i);
        let id = t.ids[i];
        let tags = tags_of(t, i);
        let mut emits = Vec::new();
        match typ {
            NODE => {
                if tags.is_empty() {
                    return None;
                }
                let (x, y) = t.node_xy(i)?;
                let junction = junctions.get(&(x, y)).copied().unwrap_or(0);
                let cx = Context { routes: &[], junction, outline: false, closed: false, is_way: false };
                let shape = Arc::new(Shape::Point([tile_x(x as f64), tile_y(y as f64)]));
                emits.extend(omt::process(tags, GType::Point, &cx).into_iter().map(|e| (e, shape.clone())));
            }
            WAY => {
                let raw = t.way_coords(i)?;
                let area = t.is_area(i);
                // (GeoDesk keeps area ways without their closing node.)
                let nodes = raw.len() / 2 + (area && !is_closed(&raw)) as usize;
                let c = way_coords(raw, area);
                let closed = area || is_closed(&c);
                let area_tag = omt::get(tags, "area");
                let can_line = (!closed || area_tag != Some("yes")) && nodes >= 2;
                let can_poly = closed && area_tag != Some("no") && nodes >= 4;
                let parents = if t.parent_relations(i).is_empty() { Vec::new() } else { parents_of(t, i) };
                let mut routes: Vec<Route> = parents.iter().filter_map(|p| p.route.clone()).collect();
                omt::sort_routes(&mut routes);
                let pts = to_tile(&c);
                if !tags.is_empty() {
                    if can_line {
                        let cx = Context { routes: &routes, junction: 0, outline: false, closed: is_closed(&c), is_way: true };
                        let es = omt::process(tags, GType::Line, &cx);
                        if !es.is_empty() {
                            let shape = Arc::new(Shape::Line(pts.clone()));
                            emits.extend(es.into_iter().map(|e| (e, shape.clone())));
                        }
                    }
                    if can_poly {
                        let outline = parents.iter().any(|p| p.building.is_some()) && is_outline(&parents, WAY, id);
                        let cx = Context { routes: &routes, junction: 0, outline, closed, is_way: true };
                        let es = omt::process(tags, GType::Polygon, &cx);
                        if in_water(&es) {
                            ctx.out.water_at(WAY, id, water_zoom([c.as_slice()]));
                        }
                        if !es.is_empty() {
                            let shape = Arc::new(Shape::Area(vec![vec![pts.clone()]]));
                            emits.extend(es.into_iter().map(|e| (e, shape.clone())));
                        }
                    }
                }
                let mut bounds: Vec<Bound> = parents.iter().filter_map(|p| p.bound.clone()).collect();
                if !bounds.is_empty() && nodes >= 2 && !(closed && area_tag == Some("yes")) {
                    bounds.sort_by_key(|b| b.id);
                    if let Some(e) = omt::boundary_line(tags, &bounds) {
                        emits.push((e, Arc::new(Shape::Line(pts))));
                    }
                }
            }
            _ => {
                if !matches!(omt::get(tags, "type"), Some("multipolygon") | Some("boundary")) || omt::tables_for(tags, GType::Polygon).is_empty() {
                    return None;
                }
                let parents = if t.parent_relations(i).is_empty() { Vec::new() } else { parents_of(t, i) };
                let outline = parents.iter().any(|p| p.building.is_some()) && is_outline(&parents, RELATION, id);
                let cx = Context { routes: &[], junction: 0, outline, closed: true, is_way: false };
                let es = omt::process(tags, GType::Polygon, &cx);
                if es.is_empty() {
                    return None;
                }
                // Over the planet, a relation in layers that never merge only needs to
                // have an area, worked out once (big ones are in many regions).
                let polys = if ctx.cover.is_none() && es.iter().all(|e| !mergeable(e)) {
                    let known = ctx.rel_ok.lock().unwrap().get(&id).copied();
                    let ok = known.unwrap_or_else(|| {
                        let ok = area_of(t, i).map(|(_, wz)| wz);
                        ctx.rel_ok.lock().unwrap().insert(id, ok);
                        ok
                    });
                    let wz = ok?;
                    if in_water(&es) {
                        ctx.out.water_at(RELATION, id, wz);
                    }
                    Vec::new()
                } else {
                    let (polys, wz) = area_of(t, i)?;
                    if in_water(&es) {
                        ctx.out.water_at(RELATION, id, wz);
                    }
                    polys
                };
                let shape = Arc::new(Shape::Area(polys));
                emits.extend(es.into_iter().map(|e| (e, shape.clone())));
            }
        }
        if emits.is_empty() { None } else { Some(Made { typ, id, emits }) }
    };

    // Building parts first, for the outlines they may hide.
    let cell = |v: f64| (v * 16.0).floor() as i64;
    let mut parts: Vec<Vec<Poly>> = Vec::new();
    let mut part_grid: FxHashMap<(i64, i64), Vec<u32>> = FxHashMap::default();
    for &(n, i) in &feats {
        if omt::get(tags_of(&loaded[n as usize].tile, i as usize), "building:part").is_none() {
            continue;
        }
        let Some(m) = make(n, i) else { continue };
        for (e, s) in m.emits {
            if !e.bld.as_ref().is_some_and(|b| b.is_part) {
                continue;
            }
            let bb = planar::bounds(&s);
            if let Shape::Area(p) = Arc::unwrap_or_clone(s) {
                for cy in cell(bb[1])..=cell(bb[3]) {
                    for cx in cell(bb[0])..=cell(bb[2]) {
                        part_grid.entry((cx, cy)).or_default().push(parts.len() as u32);
                    }
                }
                parts.push(p);
            }
        }
    }
    let has_part = |s: &Shape| -> bool {
        let Shape::Area(p) = s else { return false };
        let bb = planar::bounds(s);
        let mut tried = FxHashSet::default();
        for cy in cell(bb[1])..=cell(bb[3]) {
            for cx in cell(bb[0])..=cell(bb[2]) {
                for &k in part_grid.get(&(cx, cy)).map_or(&[][..], |v| v.as_slice()) {
                    if tried.insert(k) && planar::areas_intersect(p, &parts[k as usize]) {
                        return true;
                    }
                }
            }
        }
        false
    };

    // Each emit's tiles.
    let keep = |x: i64, y: i64| ctx.covered(x, y);
    let win = Window { x0: g.x0, y0: g.y0, x1: g.x0 + g.n - 1, y1: g.y0 + g.n - 1, keep: &keep };
    let mut recs: Vec<Rec> = Vec::new();
    // (One feature at a time: only its records stay.)
    for &(n, i) in &feats {
        let Some(m) = make(n, i) else { continue };
        ctx.out.features.fetch_add(1, Ordering::Relaxed);
        let mut ords = [0u8; 16];
        for (e, shape) in &m.emits {
            if !mergeable(e) && ctx.cover.is_none() {
                // Never merged, and every tile counts: in.
                ctx.out.keep(m.typ, m.id, OK, OK, a_shape(e));
                ctx.out.row(m.typ, m.id, e.layer, OK, OK);
                continue;
            }
            let point = match e.at {
                At::Geom => None,
                At::PointOnSurface => Some(planar::point_on_surface(shape)),
                At::CentroidIfConvex => Some(planar::centroid_if_convex(shape, m.typ == WAY)),
                At::Centroid => Some(planar::centroid(shape)),
            };
            let s: Shape = match point {
                None => (**shape).clone(),
                Some(Some(p)) => Shape::Point(p),
                Some(None) => continue,
            };
            let b = e.buf / 256.0;
            if !mergeable(e) {
                // Never merged: in the tiles if in any.
                if !planar::cover(&s, b, &win, false).is_empty() {
                    ctx.out.keep(m.typ, m.id, OK, OK, a_shape(e));
                    ctx.out.row(m.typ, m.id, e.layer, OK, OK);
                }
                continue;
            }
            let cov: Cover = planar::cover(&s, b, &win, matches!(s, Shape::Area(_)));
            if cov.is_empty() {
                continue;
            }
            let bb = planar::bounds(&s);
            let complete = g.holds((bb[0] - b).floor() as i64, (bb[1] - b).floor() as i64) && g.holds((bb[2] + b).floor() as i64, (bb[3] + b).floor() as i64);
            let (min_inside, power) = match s {
                Shape::Point(_) => (0.5, 0),
                Shape::Line(_) => (ctx.graze_m, 1),
                Shape::Area(_) => (ctx.graze_m2, 2),
            };
            let mut tiles: Vec<(u32, f32)> = cov
                .iter()
                .map(|(&(x, y), &inside)| (((y - g.y0) * g.n + (x - g.x0)) as u32, (inside * meters_per_unit(y).powi(power)) as f32))
                .collect();
            tiles.sort_by_key(|t| t.0);
            let keys = if let Some(bl) = &e.bld {
                if !bl.is_part && !bl.outline && has_part(shape) {
                    vec![format!("{}|N", bl.attrs), format!("{}|T", bl.attrs)]
                } else {
                    vec![format!("{}|{}", bl.attrs, if bl.outline { "T" } else { "N" })]
                }
            } else {
                e.keys.clone().unwrap_or_default()
            };
            let ord = ords[e.layer as usize];
            ords[e.layer as usize] += 1;
            recs.push(Rec {
                typ: m.typ,
                id: m.id,
                layer: e.layer,
                ord,
                min_inside,
                complete,
                keys: keys.iter().map(|k| hash_key(e.layer, k)).collect(),
                hn: e.hn.as_ref().map(|h| (hash_key(e.layer, &h.display), hash_key(e.layer, &h.partition), h.has_name)),
                tiles,
            });
        }
    }
    drop(make);

    // Groups: per layer, tile and attributes, how many features (1 or more).
    let mut groups: FxHashMap<(u32, u64), (u8, u64)> = FxHashMap::default();
    let mut hn_tiles: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    for (r, rec) in recs.iter().enumerate() {
        let me = (rec.id << 2) | rec.typ as u64;
        for &(tile, _) in &rec.tiles {
            if rec.hn.is_some() {
                hn_tiles.entry(tile).or_default().push(r as u32);
                continue;
            }
            for &k in &rec.keys {
                let e = groups.entry((tile, k)).or_insert((0, me));
                if e.0 == 0 || (e.0 == 1 && e.1 != me) {
                    e.0 += 1;
                }
            }
        }
    }
    // Housenumbers: one per partition (street + number) survives, named ones
    // giving way; then equal numbers with different partitions merge.
    let mut hn_status: FxHashMap<(u32, u32), u8> = FxHashMap::default();
    for (&tile, list) in &hn_tiles {
        let mut by_display: FxHashMap<u64, FxHashSet<u64>> = FxHashMap::default();
        let mut by_part: FxHashMap<u64, Vec<bool>> = FxHashMap::default();
        for &r in list {
            let (d, p, named) = recs[r as usize].hn.unwrap();
            by_display.entry(d).or_default().insert(p);
            by_part.entry(p).or_default().push(named);
        }
        for &r in list {
            let (d, p, named) = recs[r as usize].hn.unwrap();
            let mem = &by_part[&p];
            let unnamed = mem.iter().filter(|n| !**n).count();
            let survives = if mem.len() == 1 {
                Some(true)
            } else if named && unnamed > 0 {
                Some(false)
            } else if !named && unnamed == 1 {
                Some(true)
            } else {
                None
            };
            let st = match survives {
                Some(false) => MERGED,
                _ if by_display[&d].len() > 1 => MERGED,
                Some(true) => OK,
                None => UNSURE,
            };
            hn_status.insert((r, tile), st);
        }
    }

    // Each emit's status in each tile, then under either rule.
    let mut tiles_out = ctx.out.tiles.as_ref().map(|_| String::new());
    for (r, rec) in recs.iter().enumerate() {
        let (mut any, mut every) = (MERGED, NONE);
        let (mut biggest, mut at_biggest) = (-1.0f32, MERGED);
        for &(tile, inside) in &rec.tiles {
            let st = if rec.hn.is_some() {
                hn_status[&(r as u32, tile)]
            } else {
                let single: Vec<bool> = rec.keys.iter().map(|k| groups[&(tile, *k)].0 == 1).collect();
                if single.iter().all(|s| *s) {
                    OK
                } else if single.iter().any(|s| *s) {
                    UNSURE
                } else {
                    MERGED
                }
            };
            any = any.max(st);
            if inside as f64 >= rec.min_inside {
                every = every.min(st);
            }
            if inside > biggest {
                biggest = inside;
                at_biggest = st;
            }
            if let Some(s) = &mut tiles_out {
                let (x, y) = (g.x0 + tile as i64 % g.n, g.y0 + tile as i64 / g.n);
                s.push_str(&format!("{x}\t{y}\t{}\t{}\t{}\t{}\t{inside:.1}\n", TYPES[rec.typ as usize], rec.id, rec.layer.name(), STATUS[st as usize]));
            }
        }
        if rec.complete {
            ctx.out.finish(rec.typ, rec.id, rec.layer, any, if every == NONE { at_biggest } else { every });
        } else {
            let k = cross_key(rec.typ, rec.layer, rec.ord, rec.id);
            let mut m = ctx.out.cross[(k % ctx.out.cross.len() as u64) as usize].lock().unwrap();
            let c = m.entry(k).or_insert(Cross { any: MERGED, every: NONE, biggest: -1.0, at_biggest: MERGED });
            c.any = c.any.max(any);
            c.every = c.every.min(every);
            if biggest > c.biggest {
                c.biggest = biggest;
                c.at_biggest = at_biggest;
            }
        }
    }
    if let (Some(s), Some(f)) = (tiles_out, &ctx.out.tiles) {
        f.lock().unwrap().write_all(s.as_bytes()).unwrap();
    }
}

fn boxes_of(args: &[String]) -> Option<Vec<[i64; 4]>> {
    let v: Vec<String> = args.to_vec();
    if v.is_empty() {
        return None;
    }
    let n = (1i64 << Z) as f64;
    let tx = |lon: f64| (((lon + 180.0) / 360.0) * n).floor() as i64;
    let ty = |lat: f64| {
        let r = lat.to_radians();
        ((1.0 - (r.tan() + 1.0 / r.cos()).ln() / std::f64::consts::PI) / 2.0 * n).floor() as i64
    };
    Some(
        v.iter()
            .map(|b| {
                let c: Vec<f64> = b.split(',').map(|x| x.trim().parse().unwrap_or_else(|_| panic!("bad box {b}"))).collect();
                assert_eq!(c.len(), 4, "a box is w,s,e,n");
                [tx(c[0]), ty(c[3]), tx(c[2]), ty(c[1])]
            })
            .collect(),
    )
}

fn env_f(k: &str, d: f64) -> f64 {
    std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d)
}

pub fn run(args: &[String]) {
    if args.len() < 2 {
        eprintln!("usage: goblin-rs predict-ids GOB OUT.json [w,s,e,n …]");
        std::process::exit(2);
    }
    let jobs = std::env::var("JOBS").ok().and_then(|v| v.parse::<usize>().ok()).unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get())).max(1);
    rayon::ThreadPoolBuilder::new().num_threads(jobs).build_global().unwrap();
    let t0 = Instant::now();
    let gob = Archive::open(&args[0]).unwrap_or_else(|e| panic!("{e}"));
    let cover = boxes_of(&args[2..]);
    let rz = env_f("REGION_ZOOM", 12.0) as u32;
    let extent = std::env::var("EXTENT").ok().filter(|e| !e.is_empty()).and_then(|e| boxes_of(&[e]));
    let regs = regions(&gob, rz.min(Z), if cover.is_some() { &cover } else { &extent });
    let any_rule = std::env::var("ANY_TILE").is_ok_and(|v| v == "1");
    let file = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty()).map(|p| Mutex::new(std::io::BufWriter::new(std::fs::File::create(&p).unwrap_or_else(|e| panic!("{p}: {e}")))));
    let sets = || [IdSet::list(), IdSet::bits(1 << 33), IdSet::bits(1 << 30)];
    let ctx = Ctx {
        cache: Cache {
            gob: &gob,
            strings: gob.meta.strings.iter().map(|s| Str::from(s.as_str())).collect(),
            tiles: crate::build::TileCache::new((env_f("TILE_CACHE_MB", 2048.0) * 1e6) as u64),
            loads: AtomicU64::new(0),
            load_bytes: AtomicU64::new(0),
        },
        out: Out {
            any_rule,
            ids: sets(),
            other: cover.as_ref().map(|_| sets()),
            cross: (0..64).map(|_| Mutex::new(FxHashMap::default())).collect(),
            stats: Mutex::new([LayerStats::default(); 16]),
            detail: file("DETAIL"),
            tiles: file("TILES"),
            features: AtomicU64::new(0),
            relations: AtomicU64::new(0),
            relations_failed: AtomicU64::new(0),
            water: (0..64).map(|_| Mutex::new(FxHashMap::default())).collect(),
        },
        cover,
        rel_ok: Mutex::new(FxHashMap::default()),
        graze_m: env_f("GRAZE_M", 20.0),
        graze_m2: env_f("GRAZE_M2", 400.0),
    };
    println!("{} regions (z{rz}), {jobs} threads", regs.len());
    let done = AtomicU64::new(0);
    regs.par_iter().with_max_len(1).for_each(|&g| {
        region(&ctx, g);
        let d = done.fetch_add(1, Ordering::Relaxed) + 1;
        if d % 100 == 0 {
            println!("{d}/{} regions, {:.0} s", regs.len(), t0.elapsed().as_secs_f64());
        }
    });
    let mut crossing = 0;
    for shard in &ctx.out.cross {
        let m = std::mem::take(&mut *shard.lock().unwrap());
        crossing += m.len();
        for (k, c) in m {
            let (id, typ, layer) = (k >> 9, ((k >> 7) & 3) as u8, Layer::from_index(((k >> 2) & 31) as u8));
            ctx.out.finish(typ, id, layer, c.any, if c.every == NONE { c.at_biggest } else { c.every });
        }
    }
    for f in [&ctx.out.detail, &ctx.out.tiles].into_iter().flatten() {
        f.lock().unwrap().flush().unwrap();
    }

    // Lakes kept, from the zoom they're in the water layer: [id, zoom], by id.
    let mut water: [Vec<(u64, u8)>; 3] = Default::default();
    for shard in &ctx.out.water {
        for (&k, &wz) in shard.lock().unwrap().iter() {
            let (id, typ) = (k >> 2, (k & 3) as usize);
            if ctx.out.ids[typ].contains(id) {
                water[typ].push((id, wz));
            }
        }
    }
    // (0: not before z14, and not written.)
    let mut by_zoom = [0u64; 14];
    for v in water.iter_mut() {
        v.sort_unstable();
        for &(_, wz) in v.iter() {
            by_zoom[wz as usize] += 1;
        }
        v.retain(|&(_, wz)| wz != 0);
    }
    let h = &gob.header;
    let build = format!("predicted: GOB {} revision {}, OpenMapTiles 3.16.0 rules, {}", h.guid, h.revision, if any_rule { "any tile" } else { "every tile" });
    let w = std::io::BufWriter::new(std::fs::File::create(&args[1]).unwrap_or_else(|e| panic!("{}: {e}", args[1])));
    let mut counts = [0u64; 3];
    for n in 0..3 {
        ctx.out.ids[n].for_each(|_| counts[n] += 1);
    }
    if args[1].ends_with(".bin") {
        // IDS.bin (idsbin.rs).
        let mut o = crate::idsbin::Out::new(w, Z as u64, &build).unwrap();
        for n in 0..3 {
            o.list(counts[n]).unwrap();
            ctx.out.ids[n].for_each(|id| o.id(id).unwrap());
        }
        for v in &water {
            o.list(v.len() as u64).unwrap();
            for &(id, wz) in v {
                o.id(id).unwrap();
                o.zoom(wz).unwrap();
            }
        }
        o.finish().unwrap();
    } else {
        // IDS.json, as tools/goblin/ofmids.mjs writes it.
        let mut w = w;
        write!(w, "{{\"zoom\":{Z},\"build\":\"{build}\"").unwrap();
        for (n, key) in ["node", "way", "relation"].iter().enumerate() {
            write!(w, ",\"{key}\":[").unwrap();
            let mut first = true;
            ctx.out.ids[n].for_each(|id| {
                if !first {
                    w.write_all(b",").unwrap();
                }
                first = false;
                write!(w, "{id}").unwrap();
            });
            w.write_all(b"]").unwrap();
        }
        write!(w, ",\"waterFrom\":{{").unwrap();
        for (n, typ) in [WAY, RELATION].into_iter().enumerate() {
            write!(w, "{}\"{}\":[", if n > 0 { "," } else { "" }, ["node", "way", "relation"][typ as usize]).unwrap();
            for (i, &(id, wz)) in water[typ as usize].iter().enumerate() {
                write!(w, "{}[{id},{wz}]", if i == 0 { "" } else { "," }).unwrap();
            }
            w.write_all(b"]").unwrap();
        }
        w.write_all(b"}}").unwrap();
        w.flush().unwrap();
    }

    let s = ctx.out.stats.lock().unwrap();
    println!("{} nodes, {} ways, {} relations ({} rule)", counts[0], counts[1], counts[2], if any_rule { "any-tile" } else { "every-tile" });
    if let Some(o) = &ctx.out.other {
        let mut c = [0u64; 3];
        for n in 0..3 {
            o[n].for_each(|_| c[n] += 1);
        }
        println!("with the {} rule: {} nodes, {} ways, {} relations", if any_rule { "every-tile" } else { "any-tile" }, c[0], c[1], c[2]);
    }
    println!("lakes in the water layer from z6 to z13: {}; from z14: {}", by_zoom[6..].iter().map(|n| n.to_string()).collect::<Vec<_>>().join(" "), by_zoom[0]);
    println!("layer                 features   ok in a tile  ok in every tile  dropped by the rule");
    for (n, l) in s.iter().enumerate() {
        if l.features > 0 {
            println!("{:<20} {:>9} {:>14} {:>17} {:>20}", omt::LAYERS[n], l.features, l.any_ok, l.every_ok, l.any_ok - l.every_ok.min(l.any_ok));
        }
    }
    println!(
        "{} features in layers, {} in more than one region; {} relation areas, {} failed; {} GOB tiles read ({:.1} MB)",
        ctx.out.features.load(Ordering::Relaxed),
        crossing,
        ctx.out.relations.load(Ordering::Relaxed),
        ctx.out.relations_failed.load(Ordering::Relaxed),
        ctx.cache.loads.load(Ordering::Relaxed),
        ctx.cache.load_bytes.load(Ordering::Relaxed) as f64 / 1e6
    );
    eprintln!("{:.1} s, {jobs} threads", t0.elapsed().as_secs_f64());
}

#[cfg(test)]
mod tests {
    use super::*;

    // A nature reserve's shape is in the tiles (and its label's point); a campground's,
    // an island's and an address's only as points: theirs stays in the sidecar.
    #[test]
    fn in_the_tiles_as_shapes_only() {
        let cx = Context { routes: &[], junction: 0, outline: false, closed: true, is_way: true };
        let shaped = |kv: &[(&str, &str)]| -> Vec<(&'static str, bool)> {
            let t: Vec<(Str, Str)> = kv.iter().map(|(k, v)| (Str::from(*k), Str::from(*v))).collect();
            omt::process(&t, GType::Polygon, &cx).iter().map(|e| (e.layer.name(), a_shape(e))).collect()
        };
        let park = shaped(&[("leisure", "nature_reserve"), ("name", "Rare")]);
        assert!(park.contains(&("park", true)), "{park:?}");
        for kv in [&[("tourism", "camp_site"), ("name", "Camp")][..], &[("place", "island"), ("name", "Michipicoten Island")], &[("addr:housenumber", "12"), ("addr:street", "King Street")]] {
            let e = shaped(kv);
            assert!(!e.is_empty() && e.iter().all(|&(_, s)| !s), "{kv:?}: {e:?}");
        }
    }

    // A lake's first zoom in the water layer: its biggest outer ring at 1.25 × 4 px²
    // (to z11) or 1.25 × 1 px² (z12, 13), exactly; a unit² less, the next zoom.
    #[test]
    fn lakes_from_the_zoom_they_are_big_enough() {
        // A w × h rectangle (GeoDesk units, either way round), and its twice area 2wh.
        let rect = |x: f64, y: f64, w: f64, h: f64, cw: bool| -> Vec<f64> {
            let c = vec![x, y, x + w, y, x + w, y + h, x, y + h, x, y];
            if cw { c.chunks(2).rev().flatten().copied().collect() } else { c }
        };
        let wz = |w: f64, h: f64| water_zoom([rect(-7e8, 3e8, w, h, false).as_slice()]);
        for z in 6u32..=13 {
            let px = if z <= 11 { 4.0 } else { 1.0 };
            // 2wh / 2^(49 - 2z) = 1.25 px: wh = 1.25 px 2^(48 - 2z).
            let wh = 1.25 * px * (2f64).powi(48 - 2 * z as i32);
            let next = if z == 13 { None } else { Some(z as u8 + 1) };
            assert_eq!(wz(wh / 1024.0, 1024.0), Some(z as u8), "z{z}");
            assert_eq!(wz(wh / 1024.0 - 1.0, 1024.0), next, "z{z}, a little less");
            // Without the margin it would be in at z.
            let bare = px * (2f64).powi(48 - 2 * z as i32);
            assert_eq!(wz(bare / 1024.0, 1024.0), if z == 11 { Some(12) } else { next }, "z{z}, no margin");
        }
        // The biggest ring counts, whichever way round; none: none.
        let big = rect(0.0, 0.0, 5.0 * 1024.0, 1024.0, true);
        let small = rect(1e6, 0.0, 10.0, 10.0, false);
        assert_eq!(water_zoom([small.as_slice(), big.as_slice()]), Some(13));
        assert_eq!(water_zoom([small.as_slice()]), None);
        assert_eq!(water_zoom(std::iter::empty::<&[f64]>()), None);
    }

    #[test]
    fn id_sets() {
        for s in [IdSet::bits(1 << 30), IdSet::list()] {
            for id in [5u64, 1 << 25, 3, 5, 64] {
                s.insert(id);
            }
            let mut v = Vec::new();
            s.for_each(|id| v.push(id));
            assert_eq!(v, [3, 5, 64, 1 << 25]);
        }
        let s = IdSet::bits(1 << 30);
        s.insert(1 << 25);
        assert!(s.contains(1 << 25) && !s.contains((1 << 25) + 1) && !s.contains(3) && !s.contains(1 << 29));
    }

    // Regions in Z-order: the four z12 regions of a z11 tile one after another,
    // then the next z11 tile's (a bigger region, a z10 leaf, in its place).
    #[test]
    fn regions_in_z_order() {
        let r = |x: i64, y: i64, n: i64| Region { x0: x * 4, y0: y * 4, n };
        let mut gs = vec![r(0, 1, 4), r(4, 0, 16), r(1, 0, 4), r(2, 0, 4), r(1, 1, 4), r(0, 0, 4), r(0, 2, 4)];
        z_order(&mut gs);
        let got: Vec<(i64, i64)> = gs.iter().map(|g| (g.x0 / 4, g.y0 / 4)).collect();
        assert_eq!(got, [(0, 0), (1, 0), (0, 1), (1, 1), (2, 0), (0, 2), (4, 0)]);
    }

    #[test]
    fn regions_and_boxes() {
        let b = boxes_of(&["-63.9,44.5,-63.3,44.9".to_string()]).unwrap();
        // Halifax: z14 columns 5283..5311, rows 5900..5925.
        assert_eq!(b[0], [5283, 5900, 5311, 5925]);
        let g = Region { x0: 1024, y0: 2048, n: 16 };
        assert!(g.holds(1039, 2063) && !g.holds(1040, 2063));
        let lb = g.load_box(0.0);
        assert_eq!(tile_x(lb.min_x as f64), 1024.0);
        assert_eq!(tile_y(lb.max_y as f64).round(), 2048.0);
    }
}
