// SPDX-License-Identifier: AGPL-3.0-only
// Kept geometry, as mapped on the tile grid (geometry.rs CELL, ~0.6 m × cos(latitude); #646:
// simplified to ~5 m before, then the ~1 m grid; buildings still squared where they fit), and
// a huge shape's coarse outline (simplified: overview, its points but its ends on a grid 16
// times coarser).

use crate::geometry::{bbox_of, cell, from_cell, grid, Geom, Pt};
use crate::jsmath::hypot;
use rustc_hash::FxHashMap;

/// A coarse outline's simplifying: within tol (degrees), and a line under min both ways
/// its ends alone. (themed.rs's huge shapes', #905.) joints: its parts' ends kept (#1232),
/// for a waterway's: its member ways, rivers too, still meet it there; and its points where
/// another line ends (ends: a tributary, a side channel), for them.
pub struct Overview<'a> {
    pub tol: f64,
    pub min: f64,
    pub joints: bool,
    pub ends: &'a Ends,
}

/// The cells' west and south, from the middle (shared.rs's): each of a point's within 0..2^26.
const HALF: i64 = 1 << 25;
/// A zoom-12 tile's side in cells, as bits.
const Z12: u32 = 14;
const PLACE: u64 = (1 << (2 * Z12)) - 1;

/// A point's cell as one number, for Ends: its zoom-12 tile (24 bits), then its place in that
/// (28). The same for any point the grid puts there.
pub fn end_key(p: &Pt) -> u64 {
    let (x, y) = cell(p);
    let x = (x + HALF).clamp(0, 2 * HALF - 1) as u64;
    let y = (y + HALF).clamp(0, 2 * HALF - 1) as u64;
    ((y >> Z12) << 12 | x >> Z12) << (2 * Z12) | (y & ((1 << Z12) - 1)) << Z12 | x & ((1 << Z12) - 1)
}

const ENDS_MAGIC: &[u8] = b"goblin-ends-1\n";

/// Points, by their cells (end_key), in 4 bytes each: by zoom-12 tile (dir: each tile with any,
/// and where its first is), then each one's place in its tile, two to a u64.
#[derive(Default)]
pub struct Ends {
    places: Vec<u64>,
    dir: Vec<(u32, u32)>,
    n: usize,
}

impl Ends {
    /// From end_keys, in any order, repeated or not: sorted and packed where they are (never a
    /// second copy of them all).
    pub fn new(mut keys: Vec<u64>) -> Ends {
        use rayon::slice::ParallelSliceMut;
        keys.par_sort_unstable();
        keys.dedup();
        let n = keys.len();
        let mut dir: Vec<(u32, u32)> = Vec::new();
        for i in 0..n {
            let tile = (keys[i] >> (2 * Z12)) as u32;
            if dir.last().map_or(true, |d| d.0 != tile) {
                dir.push((tile, i as u32));
            }
        }
        // (Slot j takes places 2j and 2j + 1: both read before it's written, as j <= 2j.)
        for j in 0..n.div_ceil(2) {
            let a = keys[2 * j] & PLACE;
            let b = keys.get(2 * j + 1).map_or(0, |k| k & PLACE);
            keys[j] = a | b << 32;
        }
        keys.truncate(n.div_ceil(2));
        keys.shrink_to_fit();
        dir.shrink_to_fit();
        Ends { places: keys, dir, n }
    }
    pub fn len(&self) -> usize {
        self.n
    }
    /// As a file, for the sidecar's GOB (guid): its magic, guid, count, directory and places.
    pub fn write(&self, path: &str, guid: &str) -> std::io::Result<()> {
        let mut b: Vec<u8> = ENDS_MAGIC.to_vec();
        b.extend((guid.len() as u32).to_le_bytes());
        b.extend(guid.as_bytes());
        b.extend((self.n as u64).to_le_bytes());
        b.extend((self.dir.len() as u64).to_le_bytes());
        for &(t, at) in &self.dir {
            b.extend(t.to_le_bytes());
            b.extend(at.to_le_bytes());
        }
        for p in &self.places {
            b.extend(p.to_le_bytes());
        }
        // (Whole or not at all.)
        let part = format!("{path}.{}", std::process::id());
        std::fs::write(&part, b)?;
        std::fs::rename(part, path)
    }
    /// One write wrote, if it's there and of this guid's GOB.
    pub fn read(path: &str, guid: &str) -> Option<Ends> {
        let b = std::fs::read(path).ok()?;
        let mut at = 0usize;
        let mut take = |n: usize| -> Option<&[u8]> { let s = b.get(at..at + n)?; at += n; Some(s) };
        if take(ENDS_MAGIC.len())? != ENDS_MAGIC {
            return None;
        }
        let g = u32::from_le_bytes(take(4)?.try_into().ok()?) as usize;
        if take(g)? != guid.as_bytes() {
            return None;
        }
        let n = u64::from_le_bytes(take(8)?.try_into().ok()?) as usize;
        let d = u64::from_le_bytes(take(8)?.try_into().ok()?) as usize;
        let mut dir = Vec::with_capacity(d);
        for _ in 0..d {
            let e = take(8)?;
            dir.push((u32::from_le_bytes(e[..4].try_into().ok()?), u32::from_le_bytes(e[4..].try_into().ok()?)));
        }
        let mut places: Vec<u64> = Vec::with_capacity(n.div_ceil(2));
        for _ in 0..n.div_ceil(2) {
            places.push(u64::from_le_bytes(take(8)?.try_into().ok()?));
        }
        Some(Ends { places, dir, n })
    }
    /// Its memory, in bytes.
    pub fn bytes(&self) -> usize {
        self.places.capacity() * 8 + self.dir.capacity() * 8
    }
    fn place(&self, i: usize) -> u64 {
        self.places[i / 2] >> (32 * (i % 2)) & 0xffff_ffff
    }
    pub fn contains(&self, p: &Pt) -> bool {
        let k = end_key(p);
        let tile = (k >> (2 * Z12)) as u32;
        let Ok(d) = self.dir.binary_search_by_key(&tile, |d| d.0) else { return false };
        let (mut lo, mut hi) = (self.dir[d].1 as usize, self.dir.get(d + 1).map_or(self.n, |e| e.1 as usize));
        let want = k & PLACE;
        while lo < hi {
            let mid = (lo + hi) / 2;
            match self.place(mid).cmp(&want) {
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
                std::cmp::Ordering::Equal => return true,
            }
        }
        false
    }
}

/// A point on the grid 16 cells a side (~10 m), for an overview's points but its ends.
fn coarse(p: Pt) -> Pt {
    let (x, y) = cell(&p);
    let k = |v: i64| 16 * crate::jsmath::round(v as f64 / 16.0) as i64;
    from_cell(k(x), k(y))
}

/// Which of a line's points simplify (Douglas-Peucker, within tol degrees) keeps: its ends,
/// and those `fixed` says, whatever their error, the stretches between them simplified one
/// by one (a coarse line's, #1197: a point another line shares, so they still meet there).
pub fn kept(pts: &[Pt], tol: f64, fixed: impl Fn(usize) -> bool) -> Vec<bool> {
    let n = pts.len();
    let mut keep = vec![false; n];
    if n == 0 {
        return keep;
    }
    keep[0] = true;
    keep[n - 1] = true;
    for k in 1..n.saturating_sub(1) {
        keep[k] = fixed(k);
    }
    let mut stack: Vec<(usize, usize)> = Vec::new();
    let mut a = 0;
    for b in 1..n {
        if keep[b] {
            stack.push((a, b));
            a = b;
        }
    }
    while let Some((a, b)) = stack.pop() {
        let [ax, ay] = pts[a];
        let dx = pts[b][0] - ax;
        let dy = pts[b][1] - ay;
        let l = hypot(dx, dy);
        let (mut best, mut bd) = (usize::MAX, tol);
        for k in a + 1..b {
            let px = pts[k][0] - ax;
            let py = pts[k][1] - ay;
            let d = if l != 0.0 { (px * dy - py * dx).abs() / l } else { hypot(px, py) };
            if d > bd {
                bd = d;
                best = k;
            }
        }
        if best != usize::MAX {
            keep[best] = true;
            stack.push((a, best));
            stack.push((best, b));
        }
    }
    keep
}

pub fn round(pts: &[Pt]) -> Vec<Pt> {
    let mut out: Vec<Pt> = Vec::with_capacity(pts.len());
    for &[x, y] in pts {
        let p = grid([x, y]);
        if out.last().map_or(true, |l| l[0] != p[0] || l[1] != p[1]) {
            out.push(p);
        }
    }
    out
}

/// A line or ring as kept: every point on the grid, none simplified away (#646).
pub fn lossy(pts: &[Pt], _ring: bool) -> Vec<Pt> {
    round(pts)
}

pub fn lossy_geometry(g: &Geom) -> Geom {
    match g {
        Geom::Point(p) => Geom::Point(grid(*p)),
        Geom::MultiPoint(ps) => Geom::MultiPoint(ps.iter().map(|&p| grid(p)).collect()),
        Geom::LineString(ps) => Geom::LineString(lossy(ps, false)),
        Geom::MultiLineString(ls) => Geom::MultiLineString(ls.iter().map(|l| lossy(l, false)).collect()),
        Geom::Polygon(rs) => Geom::Polygon(rs.iter().map(|r| lossy(r, true)).collect()),
        Geom::MultiPolygon(ps) => Geom::MultiPolygon(ps.iter().map(|p| p.iter().map(|r| lossy(r, true)).collect()).collect()),
        Geom::GeometryCollection(gs) => Geom::GeometryCollection(gs.iter().map(lossy_geometry).collect()),
    }
}

/// The coarse outline, or None when it would be a dot anyway.
pub fn overview(g: &Geom, o: &Overview) -> Option<Geom> {
    let [w, s, e, n] = bbox_of(g);
    if e - w < o.min && n - s < o.min {
        let Geom::LineString(c) = g else { return None };
        let (a, b) = (grid(c[0]), grid(c[c.len() - 1]));
        return if a[0] == b[0] && a[1] == b[1] { None } else { Some(Geom::LineString(vec![a, b])) };
    }
    // (small: a ring smaller than tol, a dot, kept whole: only when every ring of the shape is
    // one, so that it has an outline still. Else dropped, #950: a forest's thousand holes, a
    // country's islets, under a pixel wherever the outline is drawn.)
    // (joints: its member ways' ends, #1232: kept, and on the fine grid, as its ends are, so
    // that a way of its name, which ends there too, still meets it there.)
    let key = |p: &Pt| (p[0].to_bits(), p[1].to_bits());
    let no_joints = rustc_hash::FxHashSet::default();
    let line = |pts: &[Pt], ring: bool, small: bool, joints: &rustc_hash::FxHashSet<(u64, u64)>| -> Option<Vec<Pt>> {
        let fixed = |p: &Pt| joints.contains(&key(p)) || (!ring && o.joints && o.ends.contains(p));
        let sp: Vec<Pt> = if pts.len() < 3 {
            pts.to_vec()
        } else {
            let keep = kept(pts, o.tol, |k| fixed(&pts[k]));
            (0..pts.len()).filter(|&k| keep[k]).map(|k| pts[k]).collect()
        };
        let mut out: Vec<Pt> = Vec::new();
        for (i, &[x, y]) in sp.iter().enumerate() {
            let end = i == 0 || i == sp.len() - 1 || fixed(&[x, y]);
            let p = if end { grid([x, y]) } else { coarse([x, y]) };
            if out.last().map_or(true, |l| l[0] != p[0] || l[1] != p[1]) {
                out.push(p);
            }
        }
        if !ring || out.len() >= 4 {
            return Some(out);
        }
        if !small {
            return None;
        }
        let full = round(pts);
        if full.len() >= 4 { Some(full) } else { None }
    };
    let rings = |rs: &Vec<Vec<Pt>>, small: bool| -> Option<Vec<Vec<Pt>>> {
        let out: Vec<Option<Vec<Pt>>> = rs.iter().map(|r| line(r, true, small, &no_joints)).collect();
        if out[0].is_some() { Some(out.into_iter().flatten().collect()) } else { None }
    };
    match g {
        Geom::LineString(c) => Some(Geom::LineString(line(c, false, false, &no_joints).unwrap())),
        Geom::MultiLineString(ls) => {
            let joints: rustc_hash::FxHashSet<(u64, u64)> = if o.joints { ls.iter().filter(|l| !l.is_empty()).flat_map(|l| [key(&l[0]), key(&l[l.len() - 1])]).collect() } else { Default::default() };
            Some(Geom::MultiLineString(chains(ls).iter().map(|l| line(l, false, false, &joints).unwrap()).collect()))
        }
        Geom::Polygon(rs) => rings(rs, false).or_else(|| rings(rs, true)).map(Geom::Polygon),
        Geom::MultiPolygon(ps) => {
            let mut kept: Vec<Vec<Vec<Pt>>> = ps.iter().filter_map(|p| rings(p, false)).collect();
            if kept.is_empty() {
                kept = ps.iter().filter_map(|p| rings(p, true)).collect();
            }
            if kept.is_empty() { None } else { Some(Geom::MultiPolygon(kept)) }
        }
        Geom::GeometryCollection(gs) => {
            let gs: Vec<Geom> = gs.iter().filter_map(|g| overview(g, o)).collect();
            if gs.is_empty() { None } else { Some(Geom::GeometryCollection(gs)) }
        }
        _ => None,
    }
}

/// A line's parts joined end to end where just two of them meet (#948): a route's member
/// ways, each else kept to its two ends in an outline, as the long runs they make. (Not
/// through a point where three or more meet: a branch is its own run. Each part once, in
/// order, turned round as need be.)
fn chains(ls: &[Vec<Pt>]) -> Vec<Vec<Pt>> {
    let key = |p: &Pt| (p[0].to_bits(), p[1].to_bits());
    let mut at: FxHashMap<(u64, u64), Vec<usize>> = FxHashMap::default();
    for (i, l) in ls.iter().enumerate() {
        if l.len() >= 2 && key(&l[0]) != key(&l[l.len() - 1]) {
            at.entry(key(&l[0])).or_default().push(i);
            at.entry(key(&l[l.len() - 1])).or_default().push(i);
        }
    }
    // The other part ending at p, if just two do.
    let next = |p: &Pt, i: usize| -> Option<usize> {
        match at.get(&key(p)).map(|v| v.as_slice()) {
            Some([a, b]) if a != b => Some(if *a == i { *b } else { *a }),
            _ => None,
        }
    };
    let mut used = vec![false; ls.len()];
    let mut out = Vec::new();
    for i in 0..ls.len() {
        if used[i] {
            continue;
        }
        used[i] = true;
        let mut run: std::collections::VecDeque<Pt> = ls[i].iter().copied().collect();
        if ls[i].len() >= 2 && key(&ls[i][0]) != key(&ls[i][ls[i].len() - 1]) {
            // Forwards from its end, then backwards from its start.
            for fwd in [true, false] {
                let mut j = i;
                loop {
                    let end = if fwd { *run.back().unwrap() } else { *run.front().unwrap() };
                    let Some(k) = next(&end, j).filter(|&k| !used[k]) else { break };
                    used[k] = true;
                    let l = &ls[k];
                    let along = key(&l[0]) == key(&end);
                    let pts: Vec<Pt> = if along == fwd { l.clone() } else { l.iter().rev().copied().collect() };
                    if fwd {
                        run.extend(pts.into_iter().skip(1));
                    } else {
                        for p in pts.into_iter().rev().skip(1) {
                            run.push_front(p);
                        }
                    }
                    j = k;
                }
            }
        }
        out.push(run.into_iter().collect());
    }
    out
}

#[cfg(test)]
mod chain_tests {
    use super::chains;
    #[test]
    fn joins_end_to_end_turning_parts_round() {
        // a→b, c←b (backwards), d→c... and a part before a: z→a.
        let ls = vec![vec![[0.0, 0.0], [1.0, 0.0]], vec![[2.0, 0.0], [1.0, 0.0]], vec![[2.0, 0.0], [3.0, 0.0]], vec![[-1.0, 0.0], [0.0, 0.0]]];
        assert_eq!(chains(&ls), vec![vec![[-1.0, 0.0], [0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [3.0, 0.0]]]);
    }
    #[test]
    fn stops_where_three_meet() {
        let ls = vec![vec![[0.0, 0.0], [1.0, 0.0]], vec![[1.0, 0.0], [2.0, 0.0]], vec![[1.0, 0.0], [1.0, 1.0]]];
        assert_eq!(chains(&ls).len(), 3);
    }
    #[test]
    fn a_loop_once() {
        let ls = vec![vec![[0.0, 0.0], [1.0, 0.0]], vec![[1.0, 0.0], [1.0, 1.0]], vec![[1.0, 1.0], [0.0, 0.0]]];
        let c = chains(&ls);
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].len(), 4);
    }
}

#[cfg(test)]
mod ends_tests {
    use super::{end_key, Ends};
    #[test]
    fn has_every_point_given_and_none_other() {
        // Points over the world, some in one tile, some repeated, an odd number in all.
        let mut s = 7u64;
        let mut next = || { s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (s >> 11) as f64 / (1u64 << 53) as f64 };
        let mut pts: Vec<[f64; 2]> = (0..20001).map(|i| if i % 3 == 0 { [-80.5 + next() * 0.01, 43.4 + next() * 0.01] } else { [next() * 360.0 - 180.0, next() * 170.0 - 85.0] }).collect();
        pts.extend(pts[..50].to_vec());
        let ends = Ends::new(pts.iter().map(end_key).collect());
        let mut keys: Vec<u64> = pts.iter().map(end_key).collect();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(ends.len(), keys.len());
        assert!(pts.iter().all(|p| ends.contains(p)));
        let others: Vec<[f64; 2]> = (0..20000).map(|i| if i % 2 == 0 { [-80.5 + next() * 0.01, 43.4 + next() * 0.01] } else { [next() * 360.0 - 180.0, next() * 170.0 - 85.0] }).collect();
        for p in &others {
            assert_eq!(ends.contains(p), keys.binary_search(&end_key(p)).is_ok(), "{p:?}");
        }
        assert!(!Ends::default().contains(&[0.0, 0.0]));
        // (As a file, and back: for its GOB alone.)
        let path = format!("{}/ends-test-{}.bin", std::env::temp_dir().display(), std::process::id());
        ends.write(&path, "abc").unwrap();
        let back = Ends::read(&path, "abc").expect("read back");
        assert_eq!((back.len(), back.places.clone(), back.dir.clone()), (ends.len(), ends.places.clone(), ends.dir.clone()));
        assert!(back.bytes() <= ends.bytes(), "{} bytes, not {}", back.bytes(), ends.bytes());
        assert!(Ends::read(&path, "abd").is_none(), "another GOB's");
        std::fs::remove_file(&path).unwrap();
    }
}

#[cfg(test)]
mod overview_tests {
    use super::{overview, Ends, Overview};
    use crate::geometry::Geom;
    // A ring round (x, y), r degrees across, of n points.
    fn ring(x: f64, y: f64, r: f64, n: usize) -> Vec<[f64; 2]> {
        (0..=n).map(|i| { let a = (i % n) as f64 / n as f64 * std::f64::consts::TAU; [x + r * a.cos(), y + r * a.sin()] }).collect()
    }
    fn rings(g: &Geom) -> Vec<usize> {
        match g {
            Geom::Polygon(rs) => vec![rs.len()],
            Geom::MultiPolygon(ps) => ps.iter().map(|p| p.len()).collect(),
            _ => vec![],
        }
    }
    #[test]
    fn rings_smaller_than_its_error_dropped_but_a_shape_keeps_one() {
        let o = Overview { tol: 0.0026, min: 0.0, joints: false, ends: &Ends::default() };
        // A lake, 0.2° across, with a 10 m hole and a 1 km one; and a 10 m islet beside it.
        let lake = vec![ring(0.0, 0.0, 0.1, 400), ring(0.02, 0.0, 0.00005, 12), ring(-0.02, 0.0, 0.005, 40)];
        let g = Geom::MultiPolygon(vec![lake.clone(), vec![ring(0.3, 0.0, 0.00005, 12)]]);
        assert_eq!(rings(&overview(&g, &o).unwrap()), vec![2], "the small hole and the islet dropped; the big hole kept");
        // A shape every ring of which is small: its ring kept whole, as before, so it has an outline.
        let tiny = Geom::Polygon(vec![ring(0.0, 0.0, 0.00005, 12)]);
        assert_eq!(rings(&overview(&tiny, &o).unwrap()), vec![1]);
    }
    #[test]
    fn a_routes_member_ways_still_meet_it_where_they_end() {
        // A river of two member ways, each a gentle wiggle of 200 points, meeting off the coarse
        // grid: the point where they meet kept, exactly, so its ways still meet the outline (#1232).
        let o = Overview { tol: 0.0026, min: 0.0, joints: true, ends: &Ends::default() };
        let wiggle = |x0: f64| -> Vec<[f64; 2]> { (0..200).map(|i| { let x = x0 + i as f64 * 0.001; [x, 45.0 + 0.0001 * (x * 900.0).sin()] }).collect() };
        let (a, mut b) = (wiggle(1.0), wiggle(1.199));
        b[0] = a[199];
        let joint = crate::geometry::grid(a[199]);
        let Some(Geom::MultiLineString(ls)) = overview(&Geom::MultiLineString(vec![a, b]), &o) else { panic!() };
        assert_eq!(ls.len(), 1, "one run");
        assert!(ls[0].len() < 10, "simplified: {} points", ls[0].len());
        assert!(ls[0].contains(&joint), "the joint kept");
        // A route's (no joints): its member ways aren't of its layer.
        let o = Overview { joints: false, ..o };
        let Some(Geom::MultiLineString(ls)) = overview(&Geom::MultiLineString(vec![wiggle(1.0), { let mut b = wiggle(1.199); b[0] = wiggle(1.0)[199]; b }]), &o) else { panic!() };
        assert!(!ls[0].contains(&joint), "not kept");
    }
    #[test]
    fn a_waterways_points_where_another_line_ends_kept() {
        // A river of one wiggly way, and a tributary's end on its 100th point (#1232): kept,
        // exactly; and not without the tributary, nor for a route.
        let line: Vec<[f64; 2]> = (0..200).map(|i| { let x = 1.0 + i as f64 * 0.001; [x, 45.0 + 0.0001 * (x * 900.0).sin()] }).collect();
        let at = crate::geometry::grid(line[100]);
        let g = Geom::MultiLineString(vec![line.clone()]);
        let ends = super::Ends::new(vec![super::end_key(&line[100])]);
        let points = |o: &Overview| match overview(&g, o) { Some(Geom::MultiLineString(ls)) => ls[0].clone(), _ => panic!() };
        assert!(points(&Overview { tol: 0.0026, min: 0.0, joints: true, ends: &ends }).contains(&at), "kept");
        assert!(!points(&Overview { tol: 0.0026, min: 0.0, joints: true, ends: &super::Ends::default() }).contains(&at), "simplified away without it");
        assert!(!points(&Overview { tol: 0.0026, min: 0.0, joints: false, ends: &ends }).contains(&at), "a route's: not kept");
        // (A huge way's outline, one line: the same.)
        let one = Geom::LineString(line.clone());
        let Some(Geom::LineString(l)) = overview(&one, &Overview { tol: 0.0026, min: 0.0, joints: true, ends: &ends }) else { panic!() };
        assert!(l.contains(&at) && l.len() < 10, "{} points", l.len());
    }
}
