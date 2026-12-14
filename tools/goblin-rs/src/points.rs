// SPDX-License-Identifier: AGPL-3.0-only
// The containment check's tagged points (build.mjs pointsOf), one GOB tile's
// at a time: each sorted by ~100 m cell, built when a check first needs it
// and kept in an LRU cache under a byte budget (POINT_CACHE_MB). build.mjs
// sorts every tile's points into one grid up front instead; the answers are
// the same, since a point inside an area's box is in a tile that meets that
// box (GeoDesk stores a feature in each tile it is in), and the build's
// memory then no longer grows with the area built.

use crate::archive::{walk_tile_index, Archive};
use crate::geometry::{label_point, point_geometry, r5, way_geometry, Geom};
use crate::mercator::{x_from_lon, y_from_lat, Box};
use crate::tile::{Str, Tile, NODE, RELATION};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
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
            [r5(p[0]), r5(p[1])]
        } else {
            let Some(c) = tile.way_coords(i) else { continue };
            if c.len() < 2 {
                continue;
            }
            label_point(&way_geometry(c, tile.is_area(i)))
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

/// One tile's points, sorted by cell.
pub struct Grid {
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
        Grid { sx, sy, sk, cell_keys, cell_from, cx }
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.sx.len()
    }

    /// What it holds, in bytes (about).
    pub fn bytes(&self) -> u64 {
        (24 * self.sx.capacity() + 8 * self.cell_keys.capacity() + 4 * self.cell_from.capacity() + 96) as u64
    }

    /// Visit each point (x, y, key) of the cells that meet [w, s, e, n] until
    /// `f` says stop; true if it did.
    pub fn any(&self, [w, s, e, n]: [f64; 4], f: &mut dyn FnMut(f64, f64, f64) -> bool) -> bool {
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

/// Past the r5 rounding of label points and boxes (0.5e-5°), and the box's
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
        g.any(bb, &mut |_, _, k| {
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
        assert!(g.any([-180.0, -90.0, 180.0, 90.0], &mut |_, _, _| {
            n += 1;
            true
        }));
        assert_eq!(n, 1);
        assert!(!Grid::new(&[]).any([-1.0, -1.0, 1.0, 1.0], &mut |_, _, _| true));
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
