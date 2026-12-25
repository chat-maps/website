// SPDX-License-Identifier: AGPL-3.0-only
// The containment check's tagged points (build.mjs pointsOf), one GOB tile's
// at a time: each sorted by ~100 m cell, built when a check first needs it
// and kept in an LRU cache under a byte budget (POINT_CACHE_MB). build.mjs
// sorts every tile's points into one grid up front instead; the answers are
// the same, since a point inside an area's box is in a tile that meets that
// box (GeoDesk stores a feature in each tile it is in), and the build's
// memory then no longer grows with the area built.

use crate::archive::{walk_tile_index, Archive};
use crate::geometry::{cell, from_cell, grid, point_geometry, way_label_point, Geom};
use crate::mercator::{x_from_lon, y_from_lat, Box};
use crate::tile::{Str, Tile, NODE, RELATION};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicI32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// A tile's tagged points and ways: [x, y, key] after each other, the key
/// type * 1e15 + id (build.mjs pointsOf). `tagged`: has tags left once cleaned.
pub fn points_of(tile: &Tile, strings: &[Str], tagged: &dyn Fn(&crate::tile::Tags) -> bool) -> Vec<f64> {
    let mut out = Vec::new();
    for i in 0..tile.count() {
        let t = tile.type_of(i);
        if t == RELATION {
            continue;
        }
        let Some(tags) = tile.tags(i, strings) else { continue };
        if !tagged(&tags) {
            continue;
        }
        let p = if t == NODE {
            let Some((x, y)) = tile.node_xy(i) else { continue };
            let Geom::Point(p) = point_geometry(x as f64, y as f64) else { unreachable!() };
            grid(p)
        } else {
            let Some(c) = tile.way_coords(i) else { continue };
            if c.len() < 2 {
                continue;
            }
            way_label_point(c, tile.is_area(i))
        };
        out.extend_from_slice(&[p[0], p[1], t as f64 * 1e15 + tile.ids[i] as f64]);
    }
    out
}

pub const CELL: f64 = 1e-3;

fn cell_of(v: f64) -> i64 {
    (v / CELL).floor() as i64
}

/// A cell's key: by column, then row (|row| < 1e6).
fn cell_key(cx: i64, cy: i64) -> f64 {
    cx as f64 * 1e6 + cy as f64
}

/// A tile's tagged ways, for their label points (points_of's) when a check first looks
/// where one may be: most are never looked at (7 of 8 in Ontario), and working them all
/// out was an eighth of the build. Each has the cells its point is somewhere in (its
/// points' box, PAD wider: a label point is in its shape's box, but for the tile grid's
/// rounding), and its point once worked out, from its tile again (Grid::any's `tile`).
/// Sorted to find those whose cells meet a box: by level (the least whose cells, 2^level
/// of these a side, it spans two of at most each way), then its first cell there.
struct Ways {
    /// (w, s, e, n) in cells, from `from` and 2^shift to one (for a tile so wide: 65536 fit).
    cells: Vec<[u16; 4]>,
    from: (i64, i64),
    shift: u32,
    /// type * 1e15 + id.
    keys: Vec<f64>,
    /// Which of its tile's features.
    at: Vec<u32>,
    /// Its point's cell on the tile grid (geometry::cell: a label point is one's own
    /// point); x UNMADE until made (y stored first), or ODD: its point is in `odd`.
    x: Vec<AtomicI32>,
    y: Vec<AtomicI32>,
    odd: Mutex<HashMap<u32, (f64, f64)>>,
    /// Each level with ways: (level, from, to), and its first cells' columns' span.
    levels: Vec<(u32, usize, usize, i32, i32)>,
}
const UNMADE: i32 = i32::MIN;
const ODD: i32 = i32::MIN + 1;

/// How many ways' points were asked for, and worked out: for the log.
pub static WAYS: AtomicU64 = AtomicU64::new(0);
pub static WAYS_MADE: AtomicU64 = AtomicU64::new(0);

fn level_of(c: &[u16; 4]) -> u32 {
    let mut l = 0;
    while (c[2] >> l) - (c[0] >> l) > 1 || (c[3] >> l) - (c[1] >> l) > 1 {
        l += 1;
    }
    l
}

impl Ways {
    fn new(all: Vec<([i32; 4], f64, u32)>) -> Ways {
        let from = all.iter().fold((i64::MAX, i64::MAX), |m, (c, _, _)| (m.0.min(c[0] as i64), m.1.min(c[1] as i64)));
        let span = all.iter().map(|(c, _, _)| (c[2] as i64 - from.0).max(c[3] as i64 - from.1)).max().unwrap_or(0);
        let shift = (0..).find(|s| span >> s <= u16::MAX as i64).unwrap();
        let mut all: Vec<([u16; 4], f64, u32)> = all.into_iter().map(|(c, k, at)| ([0, 1, 2, 3].map(|i| ((c[i] as i64 - if i % 2 == 0 { from.0 } else { from.1 }) >> shift) as u16), k, at)).collect();
        let order = |c: &[u16; 4]| {
            let l = level_of(c);
            (l, c[0] >> l, c[1] >> l)
        };
        all.sort_by_cached_key(|w| order(&w.0));
        let mut levels: Vec<(u32, usize, usize, i32, i32)> = Vec::new();
        for (i, (c, _, _)) in all.iter().enumerate() {
            let (l, cx, _) = order(c);
            match levels.last_mut() {
                Some(v) if v.0 == l => *v = (l, v.1, i + 1, v.3, cx as i32),
                _ => levels.push((l, i, i + 1, cx as i32, cx as i32)),
            }
        }
        WAYS.fetch_add(all.len() as u64, Ordering::Relaxed);
        Ways {
            cells: all.iter().map(|w| w.0).collect(),
            from,
            shift,
            keys: all.iter().map(|w| w.1).collect(),
            at: all.iter().map(|w| w.2).collect(),
            x: all.iter().map(|_| AtomicI32::new(UNMADE)).collect(),
            y: all.iter().map(|_| AtomicI32::new(0)).collect(),
            odd: Mutex::new(HashMap::new()),
            levels,
        }
    }

    fn bytes(&self) -> u64 {
        28 * self.cells.len() as u64
    }

    /// Way i's point: worked out the first time, from its tile.
    fn point(&self, i: usize, tile: &dyn Fn() -> Arc<Tile>, got: &mut Option<Arc<Tile>>) -> (f64, f64) {
        let x = self.x[i].load(Ordering::Acquire);
        if x == ODD {
            return self.odd.lock().unwrap()[&(i as u32)];
        }
        if x != UNMADE {
            let [x, y] = from_cell(x as i64, self.y[i].load(Ordering::Relaxed) as i64);
            return (x, y);
        }
        let t = got.get_or_insert_with(tile);
        let at = self.at[i] as usize;
        let p = way_label_point(t.way_coords(at).expect("points: a way's shape gone"), t.is_area(at));
        // (Another thread's at once: the same point. Kept as its cell if that gives it back
        // to the bit, as a point of the tile grid does.)
        let (cx, cy) = cell(&p);
        if from_cell(cx, cy) == p && cx > ODD as i64 && cx <= i32::MAX as i64 && cy.abs() <= i32::MAX as i64 {
            self.y[i].store(cy as i32, Ordering::Relaxed);
            self.x[i].store(cx as i32, Ordering::Release);
        } else {
            self.odd.lock().unwrap().insert(i as u32, (p[0], p[1]));
            self.x[i].store(ODD, Ordering::Release);
            WAYS_ODD.fetch_add(1, Ordering::Relaxed);
        }
        WAYS_MADE.fetch_add(1, Ordering::Relaxed);
        (p[0], p[1])
    }

    /// Grid::any's, of the ways whose cells meet the box's (x0..=x1, y0..=y1).
    fn any(&self, (x0, y0, x1, y1): (i64, i64, i64, i64), tile: &dyn Fn() -> Arc<Tile>, f: &mut dyn FnMut(f64, f64, f64) -> bool) -> bool {
        let sh = self.shift;
        let (x0, y0, x1, y1) = ((x0 - self.from.0) >> sh, (y0 - self.from.1) >> sh, (x1 - self.from.0) >> sh, (y1 - self.from.1) >> sh);
        if x1 < 0 || y1 < 0 || x0 > u16::MAX as i64 || y0 > u16::MAX as i64 {
            return false;
        }
        let mut got = None;
        for &(l, from, to, c0, c1) in &self.levels {
            let cells = &self.cells[from..to];
            // (A way's first cell is at most one before the box's first, at its level.)
            let (ya, yb) = ((y0 >> l) - 1, y1 >> l);
            for cx in ((x0 >> l) - 1).max(c0 as i64)..=(x1 >> l).min(c1 as i64) {
                let first = |c: &[u16; 4]| ((c[0] >> l) as i64, (c[1] >> l) as i64);
                let mut i = cells.partition_point(|c| first(c) < (cx, ya));
                while i < cells.len() && first(&cells[i]) <= (cx, yb) {
                    let c = &cells[i];
                    if c[0] as i64 <= x1 && c[2] as i64 >= x0 && c[1] as i64 <= y1 && c[3] as i64 >= y0 {
                        let (x, y) = self.point(from + i, tile, &mut got);
                        if f(x, y, self.keys[from + i]) {
                            return true;
                        }
                    }
                    i += 1;
                }
            }
        }
        false
    }
}
pub static WAYS_ODD: AtomicU64 = AtomicU64::new(0);

/// One tile's points, sorted by cell: its nodes', and its ways' as they're asked for.
pub struct Grid {
    ways: Option<Ways>,
    sx: Vec<f64>,
    sy: Vec<f64>,
    sk: Vec<f64>,
    /// Each cell's key, and where its points start (one past the end last).
    cell_keys: Vec<f64>,
    cell_from: Vec<u32>,
    cx: (i64, i64),
}

impl Grid {
    /// From points_of's [x, y, key]s.
    pub fn new(pts: &[f64]) -> Grid {
        let np = pts.len() / 3;
        let cells: Vec<(i64, i64)> = pts.chunks_exact(3).map(|c| (cell_of(c[0]), cell_of(c[1]))).collect();
        let keys: Vec<f64> = cells.iter().map(|&(x, y)| cell_key(x, y)).collect();
        let mut order: Vec<u32> = (0..np as u32).collect();
        order.sort_by(|&a, &b| keys[a as usize].partial_cmp(&keys[b as usize]).unwrap());
        let (mut sx, mut sy, mut sk) = (Vec::with_capacity(np), Vec::with_capacity(np), Vec::with_capacity(np));
        let (mut cell_keys, mut cell_from) = (Vec::new(), Vec::new());
        let mut cx = (i64::MAX, i64::MIN);
        for (n, &j) in order.iter().enumerate() {
            let j = j as usize;
            sx.push(pts[3 * j]);
            sy.push(pts[3 * j + 1]);
            sk.push(pts[3 * j + 2]);
            if cell_keys.last() != Some(&keys[j]) {
                cell_keys.push(keys[j]);
                cell_from.push(n as u32);
            }
            cx = (cx.0.min(cells[j].0), cx.1.max(cells[j].0));
        }
        cell_from.push(np as u32);
        cell_keys.shrink_to_fit();
        cell_from.shrink_to_fit();
        Grid { ways: None, sx, sy, sk, cell_keys, cell_from, cx }
    }

    /// A tile's: points_of's, its ways' points left for when they're looked for (Ways).
    /// LAZY_CHECK=1: each worked out now, and in its cells, or it stops.
    pub fn of(tile: &Tile, strings: &[Str], tagged: &dyn Fn(&crate::tile::Tags) -> bool) -> Grid {
        static CHECK: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        let check = *CHECK.get_or_init(|| std::env::var("LAZY_CHECK").is_ok_and(|v| v == "1"));
        let (mut nodes, mut ways) = (Vec::new(), Vec::new());
        for i in 0..tile.count() {
            let t = tile.type_of(i);
            if t == RELATION {
                continue;
            }
            let Some(tags) = tile.tags(i, strings) else { continue };
            if !tagged(&tags) {
                continue;
            }
            let key = t as f64 * 1e15 + tile.ids[i] as f64;
            if t == NODE {
                let Some((x, y)) = tile.node_xy(i) else { continue };
                let Geom::Point(p) = point_geometry(x as f64, y as f64) else { unreachable!() };
                let p = grid(p);
                nodes.extend_from_slice(&[p[0], p[1], key]);
                continue;
            }
            let Some((n, [w, s, e, nn])) = tile.way_box(i) else { continue };
            if n == 0 {
                continue;
            }
            let ([w, s], [e, nn]) = (crate::geometry::to_lon_lat(w, s), crate::geometry::to_lon_lat(e, nn));
            let c = [cell_of(w - PAD) as i32, cell_of(s - PAD) as i32, cell_of(e + PAD) as i32, cell_of(nn + PAD) as i32];
            if check {
                let all = tile.way_coords(i).unwrap();
                let of = |k: usize, f: fn(f64, f64) -> f64, from: f64| all.chunks_exact(2).fold(from, |m, p| f(m, p[k]));
                let b = tile.way_box(i).unwrap().1;
                assert!(b == [of(0, f64::min, f64::INFINITY), of(1, f64::min, f64::INFINITY), of(0, f64::max, f64::NEG_INFINITY), of(1, f64::max, f64::NEG_INFINITY)], "points: way {}'s box", tile.ids[i]);
                let p = way_label_point(all, tile.is_area(i));
                let (x, y) = (cell_of(p[0]) as i32, cell_of(p[1]) as i32);
                assert!(c[0] <= x && x <= c[2] && c[1] <= y && y <= c[3], "points: way {}'s point {p:?} outside its cells {c:?}", tile.ids[i]);
            }
            ways.push((c, key, i as u32));
        }
        let mut g = Grid::new(&nodes);
        g.ways = Some(Ways::new(ways));
        g
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.sx.len()
    }

    /// What it holds, in bytes (about).
    pub fn bytes(&self) -> u64 {
        (24 * self.sx.capacity() + 8 * self.cell_keys.capacity() + 4 * self.cell_from.capacity() + 96) as u64 + self.ways.as_ref().map_or(0, Ways::bytes)
    }

    /// Visit each point (x, y, key) of the cells that meet [w, s, e, n] (and a way's that
    /// may be in them, wherever it is) until `f` says stop; true if it did. `tile`: its
    /// tile, for a way's point not yet worked out.
    pub fn any(&self, [w, s, e, n]: [f64; 4], tile: &dyn Fn() -> Arc<Tile>, f: &mut dyn FnMut(f64, f64, f64) -> bool) -> bool {
        self.any_node([w, s, e, n], f) || self.ways.as_ref().is_some_and(|ws| ws.any((cell_of(w), cell_of(s), cell_of(e), cell_of(n)), tile, f))
    }
    fn any_node(&self, [w, s, e, n]: [f64; 4], f: &mut dyn FnMut(f64, f64, f64) -> bool) -> bool {
        if self.sx.is_empty() {
            return false;
        }
        let (y0, y1) = (cell_of(s), cell_of(n));
        for cx in cell_of(w).max(self.cx.0)..=cell_of(e).min(self.cx.1) {
            let (lo, hi) = (cell_key(cx, y0), cell_key(cx, y1));
            let mut c = self.cell_keys.partition_point(|&k| k < lo);
            while c < self.cell_keys.len() && self.cell_keys[c] <= hi {
                for i in self.cell_from[c] as usize..self.cell_from[c + 1] as usize {
                    if f(self.sx[i], self.sy[i], self.sk[i]) {
                        return true;
                    }
                }
                c += 1;
            }
        }
        false
    }
}

/// Past the tile grid's rounding of label points and boxes (under 0.3e-5°), and the box's
/// conversion to GeoDesk units: how far around an area's box to look for tiles.
pub const PAD: f64 = 2e-5;

/// A box in degrees, `pad` wider each way, in GeoDesk units (inclusive).
pub fn gob_box([w, s, e, n]: [f64; 4], pad: f64) -> Box {
    const LO: f64 = -2147483648.0;
    const HI: f64 = 2147483647.0;
    let x = |lon: f64, up: bool| {
        let v = x_from_lon(lon);
        (if up { v.ceil() } else { v.floor() }).clamp(LO, HI) as i64
    };
    let y = |lat: f64, up: bool| {
        let v = y_from_lat(lat.clamp(-89.99, 89.99));
        (if up { v.ceil() } else { v.floor() }).clamp(LO, HI) as i64
    };
    Box { min_x: x(w - pad, false), min_y: y(s - pad, false), max_x: x(e + pad, true), max_y: y(n + pad, true) }
}

/// The build's tiles (with a chunk) that meet `bx`, at every zoom level.
pub fn tiles_over(gob: &Archive, bx: &Box, ours: &dyn Fn(u32) -> bool) -> Vec<u32> {
    let mut out = Vec::new();
    walk_tile_index(&gob.meta.tile_index, gob.meta.zoom_levels, bx, &mut |t| {
        if gob.tiles.get(&t.tip).is_some_and(|e| e.size > 0) && ours(t.tip) && !out.contains(&t.tip) {
            out.push(t.tip);
        }
    });
    out
}

#[derive(Default)]
pub struct CacheStats {
    pub hits: AtomicU64,
    pub misses: AtomicU64,
    pub evictions: AtomicU64,
    pub built_ns: AtomicU64,
    pub peak_bytes: AtomicU64,
    /// Checks; those that read a tile besides their own; time in all, and in those.
    pub checks: AtomicU64,
    pub checks_beyond: AtomicU64,
    pub check_ns: AtomicU64,
    pub check_beyond_ns: AtomicU64,
}

struct Lru {
    map: HashMap<u32, (Arc<Grid>, u64)>,
    by_stamp: BTreeMap<u64, u32>,
    stamp: u64,
    bytes: u64,
}

/// Tiles' grids, the least recently used dropped past `budget` bytes.
pub struct PointCache {
    lru: Mutex<Lru>,
    pub budget: u64,
    pub stats: CacheStats,
}

impl PointCache {
    pub fn new(budget: u64) -> PointCache {
        PointCache { lru: Mutex::new(Lru { map: HashMap::new(), by_stamp: BTreeMap::new(), stamp: 0, bytes: 0 }), budget, stats: CacheStats::default() }
    }

    pub fn contains(&self, tip: u32) -> bool {
        self.lru.lock().unwrap().map.contains_key(&tip)
    }

    /// A tile's grid, from the cache or made with `make`.
    pub fn get(&self, tip: u32, make: &dyn Fn() -> Grid) -> Arc<Grid> {
        {
            let mut l = self.lru.lock().unwrap();
            l.stamp += 1;
            let stamp = l.stamp;
            if let Some((g, old)) = l.map.get_mut(&tip) {
                let (g, old) = (g.clone(), std::mem::replace(old, stamp));
                l.by_stamp.remove(&old);
                l.by_stamp.insert(stamp, tip);
                self.stats.hits.fetch_add(1, Ordering::Relaxed);
                return g;
            }
        }
        self.stats.misses.fetch_add(1, Ordering::Relaxed);
        let t = std::time::Instant::now();
        let g = Arc::new(make());
        self.stats.built_ns.fetch_add(t.elapsed().as_nanos() as u64, Ordering::Relaxed);
        let mut l = self.lru.lock().unwrap();
        if let Some((other, _)) = l.map.get(&tip) {
            // (Another thread made it meanwhile.)
            return other.clone();
        }
        l.stamp += 1;
        let stamp = l.stamp;
        l.bytes += g.bytes();
        l.map.insert(tip, (g.clone(), stamp));
        l.by_stamp.insert(stamp, tip);
        while l.bytes > self.budget {
            let Some((_, old)) = l.by_stamp.pop_first() else { break };
            let (e, _) = l.map.remove(&old).unwrap();
            l.bytes -= e.bytes();
            self.stats.evictions.fetch_add(1, Ordering::Relaxed);
        }
        self.stats.peak_bytes.fetch_max(l.bytes, Ordering::Relaxed);
        g
    }

    pub fn len(&self) -> (usize, u64) {
        let l = self.lru.lock().unwrap();
        (l.map.len(), l.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(g: &Grid, bb: [f64; 4]) -> Vec<f64> {
        let mut ks = Vec::new();
        g.any(bb, &|| unreachable!(), &mut |_, _, k| {
            ks.push(k);
            false
        });
        ks.sort_by(|a, b| a.partial_cmp(b).unwrap());
        ks
    }

    #[test]
    fn grid_scans_the_cells_of_a_box() {
        // Around 0, both signs, and two points in one cell.
        let pts = [
            0.0005, 0.0005, 1.0, //
            -0.0005, 0.0005, 2.0, //
            -0.0005, -0.0005, 3.0, //
            0.0015, -0.0025, 4.0, //
            0.0006, 0.0004, 5.0, //
            10.0, 50.0, 6.0,
        ];
        let g = Grid::new(&pts);
        assert_eq!(g.len(), 6);
        assert_eq!(all(&g, [-1.0, -1.0, 1.0, 1.0]), vec![1.0, 2.0, 3.0, 4.0, 5.0]);
        assert_eq!(all(&g, [0.0, 0.0, 0.0009, 0.0009]), vec![1.0, 5.0]);
        // Cells, not points: a box in a cell's corner still sees all of it.
        assert_eq!(all(&g, [0.0009, 0.0009, 0.0009, 0.0009]), vec![1.0, 5.0]);
        assert_eq!(all(&g, [-0.0001, -0.0001, -0.0001, -0.0001]), vec![3.0]);
        assert_eq!(all(&g, [0.001, -0.003, 0.0019, -0.002]), vec![4.0]);
        assert_eq!(all(&g, [9.9995, 49.9995, 10.0, 50.0]), vec![6.0]);
        assert_eq!(all(&g, [5.0, 5.0, 6.0, 6.0]), Vec::<f64>::new());
        assert_eq!(all(&g, [-180.0, -90.0, 180.0, 90.0]), vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
        // Stops at the first yes.
        let mut n = 0;
        assert!(g.any([-180.0, -90.0, 180.0, 90.0], &|| unreachable!(), &mut |_, _, _| {
            n += 1;
            true
        }));
        assert_eq!(n, 1);
        assert!(!Grid::new(&[]).any([-1.0, -1.0, 1.0, 1.0], &|| unreachable!(), &mut |_, _, _| true));
    }

    // Ways::any: every way whose cells meet the box's, and no other, whatever its size and
    // wherever it is (its point made already: no tile to ask).
    #[test]
    fn ways_meet_a_box_by_their_cells() {
        let mut seed = 12345u64;
        let mut rnd = |n: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) % n
        };
        let mut all = Vec::new();
        for k in 0..3000u32 {
            // (Mostly a cell or two; some hundreds, some thousands; both signs.)
            let span = [2, 2, 2, 3, 40, 700, 9000][rnd(7) as usize];
            let (x, y) = (rnd(4000) as i32 - 2000, rnd(4000) as i32 - 2000);
            all.push(([x, y, x + rnd(span) as i32, y + rnd(span) as i32], k as f64, k));
        }
        let ws = Ways::new(all.clone());
        ws.x.iter().for_each(|x| x.store(0, Ordering::Relaxed));
        assert_eq!(ws.shift, 0);
        assert_eq!(level_of(&[0, 0, 1, 1]), 0);
        assert_eq!(level_of(&[1, 0, 3, 0]), 1);
        assert_eq!(level_of(&[1, 1, 2, 2]), 0);
        assert_eq!(level_of(&[0, 0, 0, 5]), 2);
        // A tile too wide for its cells one to one: coarser, and still every way that meets a box.
        let wide = Ways::new(vec![([-100000, 0, -99999, 1], 1.0, 0), ([150000, 7, 150001, 9], 2.0, 1), ([0, 0, 3, 3], 3.0, 2)]);
        wide.x.iter().for_each(|x| x.store(0, Ordering::Relaxed));
        assert_eq!(wide.shift, 2);
        let seen = |b| {
            let mut ks = Vec::new();
            wide.any(b, &|| unreachable!(), &mut |_, _, k| {
                ks.push(k);
                false
            });
            ks
        };
        assert_eq!(seen((150001, 9, 150001, 9)), vec![2.0]);
        assert_eq!(seen((-200000, -5, -100000, 0)), vec![1.0]);
        assert_eq!(seen((2, 2, 5, 5)), vec![3.0]);
        assert_eq!(seen((200000, 0, 300000, 5)), Vec::<f64>::new());
        assert_eq!(seen((-300000, 0, -200000, 5)), Vec::<f64>::new());
        for _ in 0..2000 {
            let span = [1, 1, 3, 50, 5000][rnd(5) as usize];
            let (x0, y0) = (rnd(4400) as i64 - 2200, rnd(4400) as i64 - 2200);
            let (x1, y1) = (x0 + rnd(span) as i64, y0 + rnd(span) as i64);
            let mut got = Vec::new();
            ws.any((x0, y0, x1, y1), &|| unreachable!(), &mut |_, _, k| {
                got.push(k);
                false
            });
            got.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let want: Vec<f64> = all.iter().filter(|(c, _, _)| c[0] as i64 <= x1 && c[2] as i64 >= x0 && c[1] as i64 <= y1 && c[3] as i64 >= y0).map(|w| w.1).collect();
            assert_eq!(got, want, "{:?}", (x0, y0, x1, y1));
        }
        // Stops at the first yes.
        let mut n = 0;
        assert!(ws.any((-3000, -3000, 12000, 12000), &|| unreachable!(), &mut |_, _, _| {
            n += 1;
            true
        }));
        assert_eq!(n, 1);
    }

    #[test]
    fn cache_evicts_the_least_recently_used() {
        let one = || Grid::new(&[0.0, 0.0, 1.0]);
        let size = one().bytes();
        let c = PointCache::new(2 * size);
        c.get(1, &one);
        c.get(2, &one);
        c.get(1, &one); // 2 is now the oldest
        c.get(3, &one);
        assert!(c.contains(1) && !c.contains(2) && c.contains(3));
        assert_eq!(c.len(), (2, 2 * size));
        assert_eq!(c.stats.hits.load(Ordering::Relaxed), 1);
        assert_eq!(c.stats.misses.load(Ordering::Relaxed), 3);
        assert_eq!(c.stats.evictions.load(Ordering::Relaxed), 1);
        // A budget smaller than one tile: each is made, used and dropped.
        let tiny = PointCache::new(0);
        assert_eq!(tiny.get(1, &one).len(), 1);
        assert_eq!(tiny.len(), (0, 0));
        tiny.get(1, &one);
        assert_eq!(tiny.stats.misses.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn gob_box_contains_its_box() {
        use crate::mercator::{lat_from_y, lon_from_x};
        for bb in [[-80.5, 43.4, -80.4, 43.5], [0.0, 0.0, 0.0, 0.0], [-180.0, -85.0, 180.0, 85.0], [179.9999, -0.00001, 180.0, 0.0]] {
            let b = gob_box(bb, 0.0);
            // (180° is just past the map's last unit: clamped to it.)
            assert!(lon_from_x(b.min_x as f64) <= bb[0] && (lon_from_x(b.max_x as f64) >= bb[2] || b.max_x == (1 << 31) - 1), "{bb:?}");
            assert!(lat_from_y(b.min_y as f64) <= bb[1] && lat_from_y(b.max_y as f64) >= bb[3], "{bb:?}");
            assert!(b.min_x <= b.max_x && b.min_y <= b.max_y);
            let p = gob_box(bb, PAD);
            assert!(p.min_x < b.min_x || b.min_x == -(1 << 31));
            assert!(p.max_y > b.max_y);
        }
        // Past the poles and the antimeridian: clamped to the map.
        let w = gob_box([-200.0, -90.0, 200.0, 90.0], PAD);
        assert_eq!((w.min_x, w.max_x), (-(1i64 << 31), (1i64 << 31) - 1));
        assert!(w.min_y >= -(1i64 << 31) && w.max_y <= (1i64 << 31) - 1);
    }
}
