// SPDX-License-Identifier: AGPL-3.0-only
// The nodes a feature shares with another (#1283: the SQL's shared_nodes), on the tile grid:
// where two features have the same cell, they have the same node.
//   - Two nodes in one cell, of things that don't meet, would say they do. All but one of them
//     are moved to a free cell beside it (find), before anything's built: place.
//   - A squared ring's corners aren't its nodes: its record has those too (of_ring, by the
//     sidecar's sq), and its tile's what they are from its corners (fit).
//   - Which cells two features or more have: shared.rs finds, as it simplifies.
//
// find goes by areas, as shared.rs does, so the planet's nodes are never all in memory: each
// tile's ways' points in others' areas to a scratch file, then each area's by itself.
use crate::archive::Archive;
use crate::bytes::{unzigzag, ByteReader};
use crate::geometry::{cell, from_cell, to_lon_lat, Geom, Pt};
use crate::mercator::{x_from_lon, y_from_lat};
use crate::relindex::put;
use crate::shared::{key, Areas, Spill, NONE};
use crate::square::{along, corner_cell, ring_nodes, NUDGES};
use crate::tile::{decode_tile, Tile};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::OnceLock;

type Cell = (i64, i64);

/// A node's place as the build has it (degrees, to 1e-7: nodes under 1 cm apart may be one), as
/// one number.
fn id_of(p: &Pt) -> u64 {
    let n = |v: f64| ((v + 180.0) * 1e7 + 0.5) as u32 as u64;
    n(p[0]) << 32 | n(p[1])
}
/// Back, to the bit.
fn point(id: u64) -> Pt {
    let v = |n: u64| (n as u32 as i64 - 1_800_000_000) as f64 / 1e7;
    [v(id >> 32), v(id)]
}
/// Its cell, as cell has it of its degrees, from GeoDesk's own whole numbers: 64 a cell. (To
/// 1e-7 degrees is within 0.6 of it, across, and up by 1 / cos of the latitude: under 2 to
/// y = 1.2e9, 72 degrees. So only by a cell's edge, or beyond that, can it matter.)
fn cell_xy(x: i64, y: i64) -> Cell {
    let clear = |v: i64| (3..61).contains(&(v + 32 & 63));
    if clear(x) && clear(y) && y.abs() < 1_200_000_000 { (x + 32 >> 6, y + 32 >> 6) } else { cell(&to_lon_lat(x as f64, y as f64)) }
}

/// Nodes moved: each one's place, in order, and how many cells it went, across and up.
#[derive(Default)]
struct Moved {
    from: Vec<u64>,
    by: Vec<(i8, i8)>,
    /// (Most aren't: a bit by each's hash, looked at first.)
    maybe: Vec<u64>,
}
fn bit(r: u64, n: usize) -> (usize, u64) {
    let h = r.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 20;
    ((h >> 6) as usize % n, 1 << (h & 63))
}
impl Moved {
    fn new(mut v: Vec<(u64, (i8, i8))>) -> Moved {
        v.sort_unstable();
        let mut maybe = vec![0; v.len() / 4 + 1];
        for (r, _) in &v {
            let (i, b) = bit(*r, maybe.len());
            maybe[i] |= b;
        }
        Moved { from: v.iter().map(|m| m.0).collect(), by: v.iter().map(|m| m.1).collect(), maybe }
    }
    fn of(&self, r: u64) -> Option<(i8, i8)> {
        let (i, b) = bit(r, self.maybe.len());
        if self.maybe[i] & b == 0 {
            return None;
        }
        self.from.binary_search(&r).ok().map(|i| self.by[i])
    }
}
static MOVED: OnceLock<Moved> = OnceLock::new();

/// A node's place: where it was moved, or as it is.
pub fn place(p: &Pt) -> Pt {
    let Some((dx, dy)) = MOVED.get().and_then(|m| m.of(id_of(p))) else { return *p };
    let (x, y) = cell(p);
    from_cell(x + dx as i64, y + dy as i64)
}
pub fn places(r: &[Pt]) -> Vec<Pt> {
    r.iter().map(place).collect()
}
pub fn place_all(g: &Geom) -> Geom {
    use Geom::*;
    let all = |ls: &Vec<Vec<Pt>>| ls.iter().map(|l| places(l)).collect::<Vec<_>>();
    match g {
        Point(p) => Point(place(p)),
        MultiPoint(l) => MultiPoint(places(l)),
        LineString(l) => LineString(places(l)),
        MultiLineString(ls) => MultiLineString(all(ls)),
        Polygon(ls) => Polygon(all(ls)),
        MultiPolygon(ps) => MultiPolygon(ps.iter().map(all).collect()),
        GeometryCollection(gs) => GeometryCollection(gs.iter().map(place_all).collect()),
    }
}

/// find's first pass, offered each tile as Junctions::find decodes it.
pub struct Finder {
    tips: Vec<u32>,
    at: FxHashMap<u32, u32>,
    areas: Areas,
    spill: Spill,
}
/// A tile's nodes and ways, each: its ID and type as one, and its points.
fn things(t: &Tile, f: &mut dyn FnMut(u64, &[(i64, i64)])) {
    for i in 0..t.node_count as usize {
        if let Some((x, y)) = t.node_xy(i) {
            f(t.ids[i] * 4, &[(x as i64, y as i64)]);
        }
    }
    let mut pts = Vec::new();
    for i in t.node_count as usize..(t.node_count + t.way_count) as usize {
        if let Some(c) = t.way_coords(i) {
            pts.clear();
            pts.extend(c.chunks_exact(2).map(|p| (p[0] as i64, p[1] as i64)));
            f(t.ids[i] * 4 + 1, &pts);
        }
    }
}
impl Finder {
    pub fn new(gob: &Archive, tips: &[u32], dir: &str) -> Finder {
        let tiles: Vec<(u32, i64, i64)> = tips.iter().map(|t| gob.info.get(t).map_or((0, 0, 0), |i| (i.zoom, i.col, i.row))).collect();
        Finder { tips: tips.to_vec(), at: tips.iter().zip(0..).map(|(&t, i)| (t, i)).collect(), areas: Areas::new(&tiles), spill: Spill::new(&format!("{dir}/nodes.tmp"), tips.len()) }
    }
    /// What it has in others' areas.
    pub fn offer(&self, tip: u32, t: &Tile) {
        let Some(&k) = self.at.get(&tip) else { return };
        let mut out: FxHashMap<u32, Vec<u8>> = FxHashMap::default();
        let mut of = Vec::new();
        things(t, &mut |who, pts| {
            of.clear();
            of.extend(pts.iter().map(|&(x, y)| self.areas.of(cell_xy(x, y))));
            let mut i = 0;
            while i < pts.len() {
                let j = (i..pts.len()).find(|&j| of[j] != of[i]).unwrap_or(pts.len());
                if of[i] != k && of[i] != NONE {
                    let b = out.entry(of[i]).or_default();
                    put(b, who);
                    put(b, (j - i) as u64);
                    let mut l = (0, 0);
                    for &(x, y) in &pts[i..j] {
                        put(b, zig(x - l.0));
                        put(b, zig(y - l.1));
                        l = (x, y);
                    }
                }
                i = j;
            }
        });
        self.spill.put(out);
    }
    /// The nodes that clash, moved: for place. Those that are features themselves, their new
    /// cells to the sidecar's moved.bin, for shared.rs to keep.
    pub fn finish(self, gob: &Archive, dir: &str) {
        let started = std::time::Instant::now();
        let got: Vec<(Vec<Move>, usize, usize)> = (0..self.tips.len()).into_par_iter().map(|k| self.area(gob, k)).collect();
        let (nodes, twice) = got.iter().fold((0, 0), |a, g| (a.0 + g.1, a.1 + g.2));
        let moves: Vec<Move> = got.into_iter().flat_map(|g| g.0).collect();
        let left = moves.iter().filter(|m| m.by.is_none()).count();
        let mut b: Vec<u64> = moves.iter().filter(|m| m.feature).filter_map(|m| { let (c, d) = (cell(&point(m.from)), m.by?); Some(key((c.0 + d.0 as i64, c.1 + d.1 as i64))) }).collect();
        b.sort_unstable();
        std::fs::write(format!("{dir}/moved.bin"), b.iter().flat_map(|k| k.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
        // (All of them to nodes.moves, for a layer over this build, #640: MOVES, so a node is moved in it as here.
        // A layer's own: only of nodes that weren't moved before.)
        let mut all: FxHashMap<u64, (i8, i8)> = moves.iter().filter_map(|m| Some((m.from, m.by?))).collect();
        if let Some(p) = std::env::var("MOVES").ok().filter(|p| !p.is_empty()) {
            all.extend(std::fs::read(&p).unwrap_or_else(|e| panic!("MOVES={p}: {e}")).chunks_exact(10).map(|b| (u64::from_le_bytes(b[..8].try_into().unwrap()), (b[8] as i8, b[9] as i8))));
        }
        let mut all: Vec<_> = all.into_iter().collect();
        all.sort_unstable();
        std::fs::write(format!("{dir}/nodes.moves"), all.iter().flat_map(|(k, (x, y))| k.to_le_bytes().into_iter().chain([*x as u8, *y as u8])).collect::<Vec<u8>>()).unwrap();
        let moved = Moved::new(all);
        println!("nodes: {nodes}, {twice} cells with two or more; {} moved to one of their own, {left} with none free; {:.0} MB of scratch, {:.1} s after the tiles", moved.from.len(), self.spill.bytes() as f64 / 1e6, started.elapsed().as_secs_f64());
        let _ = MOVED.set(moved);
    }
    /// An area's: its nodes that clash, how many nodes it has, and how many cells with two.
    fn area(&self, gob: &Archive, k: usize) -> (Vec<Move>, usize, usize) {
        let tile = gob.info.get(&self.tips[k]).and_then(|info| decode_tile(gob.tile_bytes(self.tips[k]).ok()?, &info.bounds).ok());
        let each = |f: &mut dyn FnMut(u64, Cell, u64)| {
            let mut one = |who: u64, pts: &[(i64, i64)]| {
                for &(x, y) in pts {
                    let c = cell_xy(x, y);
                    if self.areas.of(c) == k as u32 {
                        f(who, c, (x as i32 as u32 as u64) << 32 | y as i32 as u32 as u64);
                    }
                }
            };
            if let Some(t) = &tile {
                things(t, &mut one);
            }
            let mut pts = Vec::new();
            self.spill.read(k, &mut |b| {
                let mut r = ByteReader::new(b, 0);
                while r.p < b.len() {
                    let (who, n) = (r.varint(), r.varint());
                    let mut l = (0, 0);
                    pts.clear();
                    for _ in 0..n {
                        l = (l.0 + unzigzag(r.varint()), l.1 + unzigzag(r.varint()));
                        pts.push(l);
                    }
                    one(who, &pts);
                }
            });
        };
        let mut all: Vec<(u64, u64)> = Vec::new();
        each(&mut |_, c, r| all.push((key(c), r)));
        all.sort_unstable();
        all.dedup();
        let same = |r: u64| id_of(&to_lon_lat((r >> 32) as u32 as i32 as f64, r as u32 as i32 as f64));
        let nodes = all.len();
        let twice: FxHashSet<u64> = all.chunk_by(|a, b| a.0 == b.0).filter(|g| g.len() > 1 && g[1..].iter().any(|n| same(n.1) != same(g[0].1))).map(|g| g[0].0).collect();
        if twice.is_empty() {
            return (Vec::new(), nodes, 0);
        }
        // What has each node there.
        let mut who: Vec<(u64, u64, u64)> = Vec::new();
        each(&mut |id, c, r| if twice.contains(&key(c)) { who.push((key(c), same(r), id)) });
        who.sort_unstable();
        who.dedup();
        let mut taken: FxHashSet<u64> = FxHashSet::default();
        let mut out = Vec::new();
        for g in who.chunk_by(|a, b| a.0 == b.0) {
            let at: Vec<(u64, Vec<u64>)> = g.chunk_by(|a, b| a.1 == b.1).map(|c| (c[0].1, c.iter().map(|x| x.2).collect())).collect();
            for (r, things) in clash(at) {
                let p = point(r);
                let ((x, y), c) = ((x_from_lon(p[0]).round() as i64, y_from_lat(p[1]).round() as i64), cell(&p));
                let mut to: Vec<(i64, i8, i8)> = (-4..=4i8).flat_map(|a| (-4..=4i8).map(move |b| (a, b))).map(|(a, b)| (((c.0 + a as i64) * 64 - x).pow(2) + ((c.1 + b as i64) * 64 - y).pow(2), a, b)).collect();
                to.sort_unstable();
                let by = to.into_iter().find(|&(_, a, b)| {
                    let c = (c.0 + a as i64, c.1 + b as i64);
                    // (In this area: which of another's are free, its own knows.)
                    self.areas.of(c) == k as u32 && all.binary_search_by(|n| n.0.cmp(&key(c))).is_err() && taken.insert(key(c))
                });
                out.push(Move { from: r, by: by.map(|b| (b.1, b.2)), feature: things.iter().any(|w| w & 3 == 0) });
            }
        }
        (out, nodes, twice.len())
    }
}
struct Move {
    from: u64,
    by: Option<(i8, i8)>,
    feature: bool,
}
/// Of the nodes in one cell, each with the things that have it, those to move: the one most
/// have stays, and each other unless, with those staying, it says two things meet that don't.
fn clash(mut at: Vec<(u64, Vec<u64>)>) -> Vec<(u64, Vec<u64>)> {
    at.sort_by_key(|n| (std::cmp::Reverse(n.1.len()), n.0));
    let mut stay: Vec<(u64, Vec<u64>)> = Vec::new();
    let mut go = Vec::new();
    for n in at {
        stay.push(n);
        let (n, before) = stay.split_last().unwrap();
        let meet = |x: u64, y: u64| x == y || stay.iter().any(|s| s.1.contains(&x) && s.1.contains(&y));
        if !before.iter().all(|s| s.1.iter().all(|&x| n.1.iter().all(|&y| meet(x, y)))) {
            go.extend(stay.pop());
        }
    }
    go
}

/// A ring just squared, its nodes' cells, from its first corner's.
pub fn of_ring(was: &[Pt], ring: &[Pt]) -> Vec<(i32, i32)> {
    let (x, y) = cell(&ring[0]);
    let mut v: Vec<(i32, i32)> = was[..was.len() - 1].iter().map(|p| { let c = cell(&place(p)); ((c.0 - x) as i32, (c.1 - y) as i32) }).collect();
    v.dedup();
    v
}
/// Back.
pub fn cells_of<'a>(first: &Pt, v: &'a [(i32, i32)]) -> impl Iterator<Item = Cell> + 'a {
    let (x, y) = cell(first);
    v.iter().map(move |n| (x + n.0 as i64, y + n.1 as i64))
}

fn zig(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}
/// A squared ring's nodes (`want`: the cells of those shared) by its corners: which of
/// square.rs's ring_nodes they are, and its numbers. Nothing, for none.
pub fn fit(ring: &[Pt], mut want: Vec<Cell>) -> (Vec<bool>, Vec<u64>) {
    want.sort_unstable();
    want.dedup();
    if want.is_empty() {
        return Default::default();
    }
    let n = ring.len() - 1;
    let was: Vec<Cell> = ring[..n].iter().map(corner_cell).collect();
    let mut c = was.clone();
    let (mut claimed, mut left) = (vec![false; n], Vec::new());
    for &w in &want {
        match c.iter().position(|&q| q == w) {
            Some(i) => claimed[i] = true,
            None => left.push(w),
        }
    }
    // One beside a corner no other is at: that corner, nudged. Any other: along a wall.
    let (mut nudge, mut mid) = (Vec::new(), Vec::new());
    for w in left {
        let near = (0..n).filter(|&i| !claimed[i]).filter_map(|i| NUDGES.iter().position(|d| (was[i].0 + d.0, was[i].1 + d.1) == w).map(|d| (d, i))).min();
        if let Some((d, i)) = near {
            claimed[i] = true;
            c[i] = w;
            nudge.push((i, d));
        } else {
            mid.push(w);
        }
    }
    let mut wall: Vec<(usize, i64, i64)> = mid.into_iter().map(|w| {
        // (The wall whose cell, as far along it, is nearest.)
        let (_, i, t, e) = (0..n).map(|i| {
            let (a, b) = (c[i], c[(i + 1) % n]);
            let (dx, dy) = (b.0 - a.0, b.1 - a.1);
            let wide = dx.abs() >= dy.abs();
            let t = if wide { w.0 - a.0 } else { w.1 - a.1 };
            let p = along(a, b, t).0;
            let e = if wide { w.1 - p.1 } else { w.0 - p.0 };
            let (d, long) = (if wide { dx } else { dy }, dx.abs().max(dy.abs()));
            let over = if d >= 0 { (-t).max(t - long) } else { t.max(-t - long) }.max(0);
            (e.abs() + over, i, t, e)
        }).min_by_key(|x| (x.0, x.1)).unwrap();
        (i, t, e)
    }).collect();
    nudge.sort_unstable();
    wall.sort_unstable();
    let (mut o, mut last) = (Vec::new(), 0);
    for &(i, d) in &nudge {
        o.push((8 * (i - last) + d) as u64 * 2);
        last = i + 1;
    }
    last = 0;
    for &(i, t, e) in &wall {
        let code = match e { 0 => 0, 1 => 1, -1 => 2, _ => 3 };
        o.push((4 * (i - last) + code) as u64 * 2 + 1);
        last = i;
        let (a, b) = (c[i], c[(i + 1) % n]);
        let back = if (b.0 - a.0).abs() >= (b.1 - a.1).abs() { b.0 < a.0 } else { b.1 < a.1 };
        o.push(zig(if back { -t } else { t }));
        if code == 3 {
            o.push(zig(e));
        }
    }
    // (Back again, from the corners and those numbers alone, as they'll be read.)
    let got = ring_nodes(&ring[..n], &o);
    assert!(want.iter().all(|w| got.contains(w)), "nodes: a squared ring's don't come back");
    (got.iter().map(|c| want.binary_search(c).is_ok()).collect(), o)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn those_that_clash_go_and_no_others() {
        let ids = |v: Vec<(u64, Vec<u64>)>| v.into_iter().map(|n| n.0).collect::<Vec<_>>();
        // Two ways that don't meet; two nodes of one way; two that meet at one of them.
        assert_eq!(ids(clash(vec![(1, vec![5]), (2, vec![9])])), [2]);
        assert_eq!(ids(clash(vec![(1, vec![5]), (2, vec![5])])), [0; 0]);
        assert_eq!(ids(clash(vec![(1, vec![5]), (2, vec![5, 9])])), [0; 0]);
        // A third that only one of them has; one that neither has.
        assert_eq!(ids(clash(vec![(1, vec![5, 9]), (2, vec![9]), (3, vec![4])])), [3]);
    }

    #[test]
    fn a_node_moved_is_found_and_no_other() {
        let v: Vec<(u64, (i8, i8))> = (0..5000).map(|i| (i * 977 << 32 | i * 31, (1, -2))).collect();
        let m = Moved::new(v.clone());
        assert!(v.iter().all(|n| m.of(n.0) == Some((1, -2))));
        assert!((0..5000).all(|i| m.of(i * 977 + 1 << 32 | i * 31).is_none()));
        assert!(Moved::new(Vec::new()).of(7).is_none());
    }

    /// cell_xy, near the edges of cells and away from them: cell's.
    #[test]
    fn a_nodes_cell_without_its_degrees() {
        for i in 0..2_000_000i64 {
            // (Every y GeoDesk's map has, to 85.05 degrees.)
            let (x, y) = (i * 7919 * 271 % 4_294_967_296 - 2_147_483_648, i * 104_729 * 31 % 4_294_967_296 - 2_147_483_648);
            let p = to_lon_lat(x as f64, y as f64);
            assert_eq!(cell_xy(x, y), cell(&p), "{x} {y}");
            assert_eq!(point(id_of(&p)), p);
        }
    }
}
