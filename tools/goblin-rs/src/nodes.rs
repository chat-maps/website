// SPDX-License-Identifier: AGPL-3.0-only
// PROTOTYPE (#1283): a squared ring's nodes, those it shares with another way, on the grid.
use crate::{archive::Archive, geometry::{Pt, CELL}, junctions::is_network, mercator::{x_from_lon, y_from_lat}, tile::{decode_tile, Str}};
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use std::hash::{Hash, Hasher};
use std::sync::{atomic::{AtomicU64, Ordering::Relaxed}, Mutex, OnceLock};

type Cell = (i64, i64);
/// NODES' bits, of a squared ring's node: another way has it; it's a feature itself (tagged, or a
/// relation's member); its corner would else round to a cell something else is in; any.
const WAY: u8 = 1;
const NODE: u8 = 2;
const CLASH: u8 = 4;
const ANY: u8 = 8;
/// Not a node: a cell of something else's, where a corner may not be.
const NOT: u8 = 16;
struct Seen { shared: Vec<u64>, net: Vec<u64>, nodes: Vec<u64>, cells: Vec<u64> }
static SEEN: OnceLock<Seen> = OnceLock::new();
/// A squared ring's row: its record, its key, its nodes' cells and kinds, its corners' cells.
struct Row { id: i64, key: u64, v: Vec<(i32, i32, u8)>, corners: Vec<Cell> }
static ROWS: Mutex<Vec<Row>> = Mutex::new(Vec::new());
thread_local! { static ID: std::cell::Cell<i64> = const { std::cell::Cell::new(0) }; }
/// The record this thread is at: its number and type as one.
pub fn at(t: u8, id: i64) { ID.set(id * 4 + t as i64) }

fn raw(x: f64, y: f64) -> u64 { ((x as i64 as i32 as u32 as u64) << 32) | (y as i64 as i32 as u32 as u64) }
fn xy(r: u64) -> (i64, i64) { ((r >> 32) as u32 as i32 as i64, r as u32 as i32 as i64) }
fn raw_of(p: &Pt) -> u64 { raw(x_from_lon(p[0]).round(), y_from_lat(p[1]).round()) }
/// A node's place as the build has it (degrees, to 1e-7: nodes under 1 cm apart are one here).
fn same(x: f64, y: f64) -> u64 { raw_of(&crate::geometry::to_lon_lat(x, y)) }
fn cell_of(r: u64) -> Cell { let (x, y) = xy(r); crate::geometry::cell(&crate::geometry::to_lon_lat(x as f64, y as f64)) }
fn ck(c: Cell) -> u64 { ((c.0 as i32 as u32 as u64) << 32) | c.1 as i32 as u32 as u64 }
fn has(v: &[u64], k: u64) -> bool { v.binary_search(&k).is_ok() }

/// Nodes moved to a cell of their own: another node, of something else, was in theirs.
static MOVED: OnceLock<FxHashMap<u64, Cell>> = OnceLock::new();
fn moves() -> &'static FxHashMap<u64, Cell> {
    MOVED.get_or_init(|| {
        let Ok(f) = std::env::var("NODES_FILE") else { return FxHashMap::default() };
        std::fs::read(f.replace("nodes.bin", "moves.bin")).unwrap().chunks_exact(16).map(|c| { let u = |i: usize| u64::from_le_bytes(c[i..i + 8].try_into().unwrap()); let (x, y) = xy(u(8)); (u(0), (x, y)) }).collect()
    })
}
pub fn moved_xy(x: i32, y: i32) -> Option<Cell> { if moves().is_empty() { None } else { moves().get(&same(x as f64, y as f64)).copied() } }
/// A node's place: where it was moved, or as it is.
pub fn place(p: &Pt) -> Pt {
    if SEEN.get().is_none() { return *p }
    moves().get(&raw_of(p)).map_or(*p, |c| crate::geometry::from_cell(c.0, c.1))
}
pub fn places(r: &[Pt]) -> Vec<Pt> { r.iter().map(place).collect() }
pub fn place_all(g: &crate::geometry::Geom) -> crate::geometry::Geom {
    use crate::geometry::Geom::*;
    match g {
        Point(p) => Point(place(p)), MultiPoint(l) => MultiPoint(places(l)), LineString(l) => LineString(places(l)),
        MultiLineString(ls) => MultiLineString(ls.iter().map(|l| places(l)).collect()), Polygon(ls) => Polygon(ls.iter().map(|l| places(l)).collect()),
        MultiPolygon(ps) => MultiPolygon(ps.iter().map(|p| p.iter().map(|l| places(l)).collect()).collect()),
        GeometryCollection(gs) => GeometryCollection(gs.iter().map(place_all).collect()),
    }
}
/// Every way's points, each way once: f(way's number, its points, is it on the network).
fn ways<T: Send + Default>(gob: &Archive, tips: &[u32], strings: &[Str], f: impl Fn(&mut T, i64, &[f64], bool) + Sync, node: impl Fn(&mut T, i64, u64) + Sync, join: impl Fn(T, T) -> T + Sync + Send) -> T {
    let seen = crate::junctions::Bits::new(1 << 33);
    tips.par_iter().map(|tip| {
        let mut o = T::default();
        let Some(info) = gob.info.get(tip) else { return o };
        let Ok(b) = gob.tile_bytes(*tip) else { return o };
        let Ok(t) = decode_tile(b, &info.bounds) else { return o };
        for i in 0..t.node_count as usize { if let Some((x, y)) = t.node_xy(i) { node(&mut o, t.ids[i] as i64 * 4, same(x as f64, y as f64)); } }
        for i in t.node_count as usize..(t.node_count + t.way_count) as usize {
            let Some(c) = t.way_coords(i) else { continue };
            if seen.set(t.ids[i]) { continue }
            f(&mut o, t.ids[i] as i64 * 4 + 1, &c, t.tags(i, strings).is_some_and(|g| is_network(&g)));
        }
        o
    }).reduce(T::default, &join)
}
fn append<T>(mut a: Vec<T>, mut b: Vec<T>) -> Vec<T> { if a.len() < b.len() { std::mem::swap(&mut a, &mut b); } a.append(&mut b); a }

pub fn find(gob: &Archive, tips: &[u32], strings: &[Str]) {
    if std::env::var("NODES_FIND").is_err() { return }
    let started = std::time::Instant::now();
    type A = (Vec<u64>, Vec<u64>, Vec<u64>);
    let (mut all, mut net, mut nodes): A = ways(gob, tips, strings, |o: &mut A, _, c, on| {
        let mut k: Vec<u64> = c.chunks_exact(2).map(|p| same(p[0], p[1])).collect();
        k.sort_unstable(); k.dedup();
        if on { o.1.extend(&k); }
        o.0.extend(k);
    }, |o, _, r| o.2.push(r), |a, b| (append(a.0, b.0), append(a.1, b.1), append(a.2, b.2)));
    all.par_sort_unstable(); net.par_sort_unstable(); net.dedup(); nodes.par_sort_unstable(); nodes.dedup();
    let mut shared: Vec<u64> = all.windows(2).filter(|w| w[0] == w[1]).map(|w| w[0]).collect(); shared.dedup();
    all.extend(&nodes); all.par_sort_unstable(); all.dedup();
    // (Cells with two nodes or more.)
    let mut cells: Vec<u64> = all.par_iter().map(|&r| ck(cell_of(r))).collect();
    let n = all.len(); drop(all);
    cells.par_sort_unstable();
    let mut twice: Vec<u64> = cells.windows(2).filter(|w| w[0] == w[1]).map(|w| w[0]).collect(); twice.dedup();
    cells.dedup();
    // What has each node there.
    type B = Vec<(u64, u64, i64)>;
    let mut who: B = ways(gob, tips, strings, |o: &mut B, id, c, _| c.chunks_exact(2).for_each(|p| { let r = same(p[0], p[1]); let k = ck(cell_of(r)); if has(&twice, k) { o.push((k, r, id)); } }),
        |o, id, r| { let k = ck(cell_of(r)); if has(&twice, k) { o.push((k, r, id)); } }, append);
    who.par_sort_unstable(); who.dedup();
    let mut moved: FxHashMap<u64, Cell> = FxHashMap::default();
    let mut taken: rustc_hash::FxHashSet<u64> = Default::default();
    let (mut clashes, mut far) = (0, [0usize; 5]);
    for g in who.chunk_by(|a, b| a.0 == b.0) {
        let mut rs: Vec<(u64, Vec<i64>)> = g.chunk_by(|a, b| a.1 == b.1).map(|c| (c[0].1, c.iter().map(|x| x.2).collect())).collect();
        // (The one most things have stays; each other, if with those staying it'd say two things meet that don't.)
        rs.sort_by_key(|r| (std::cmp::Reverse(r.1.len()), r.0));
        let mut stay: Vec<(u64, Vec<i64>)> = Vec::new();
        let mut any = false;
        for r in rs {
            let mut now = stay.clone(); now.push(r.clone());
            let ok = |x: i64, y: i64| x == y || now.iter().any(|s| s.1.contains(&x) && s.1.contains(&y));
            if stay.iter().all(|s| s.1.iter().all(|&x| r.1.iter().all(|&y| ok(x, y)))) { stay = now; continue }
            any = true;
            let ((x, y), c) = (xy(r.0), cell_of(r.0));
            let mut to: Vec<(i64, i64, i64)> = (-4..=4i64).flat_map(|a| (-4..=4i64).map(move |b| (c.0 + a, c.1 + b))).map(|q| ((q.0 * 64 - x).pow(2) + (q.1 * 64 - y).pow(2), q.0, q.1)).collect();
            to.sort_unstable();
            let Some(q) = to.into_iter().find(|q| !has(&cells, ck((q.1, q.2))) && !taken.contains(&ck((q.1, q.2)))) else { far[4] += 1; continue };
            far[(q.0 as f64).sqrt().div_euclid(64.0).min(3.0) as usize] += 1;
            taken.insert(ck((q.1, q.2)));
            moved.insert(r.0, (q.1, q.2));
        }
        clashes += any as usize;
    }
    cells.extend(&taken); cells.par_sort_unstable();
    println!("nodes: {n} nodes, {} on two ways or more, {} on the network, {} features; {} cells with two or more, {clashes} that clash, {} moved (by cells: {far:?}); {:.0} s", shared.len(), net.len(), nodes.len(), twice.len(), moved.len(), started.elapsed().as_secs_f64());
    let _ = MOVED.set(moved);
    if std::env::var("NODES_BOX").is_ok() {
        ways(gob, tips, strings, |_: &mut (), id, c, _| { let p: Vec<Cell> = c.chunks_exact(2).map(|p| xy(same(p[0], p[1]))).collect(); row(id, &p, cell_of(same(c[0], c[1]))); }, |_, id, r| row(id, &[xy(r)], cell_of(r)), |_, _| ());
    }
    let _ = SEEN.set(Seen { shared, net, nodes, cells });
}
/// Whether a way is on the network, so kept unsquared (a region's GOB has no node IDs to say).
pub fn plain(c: &[f64]) -> bool {
    SEEN.get().is_some_and(|s| c.chunks_exact(2).any(|p| has(&s.net, same(p[0], p[1]))))
}
fn key(ring: &[Pt]) -> u64 {
    let mut h = rustc_hash::FxHasher::default();
    ring.iter().for_each(|p| (p[0].to_bits(), p[1].to_bits()).hash(&mut h));
    h.finish()
}
/// A relation's area as mapped, for the check.
pub fn relation(g: &crate::geometry::Geom, id: i64) {
    use crate::geometry::Geom::*;
    if SEEN.get().is_none() || !matches!(g, Polygon(_) | MultiPolygon(_)) { return }
    let mut a = Vec::new();
    crate::geometry::all_points(g, &mut a);
    let p: Vec<Cell> = a.iter().map(|p| xy(raw_of(p))).collect();
    if let Some(&(x, y)) = p.first() { row(id * 4 + 2, &p, cell_of(raw(x as f64, y as f64))); }
}
/// A ring just squared: its nodes and what has them.
pub fn squared(was: &[Pt], ring: &[Pt]) {
    let Some(s) = SEEN.get() else { return };
    let rs: Vec<u64> = was[..was.len() - 1].iter().map(raw_of).collect();
    // (A relation's ring of a way kept unsquared: every point, as that way's.)
    let all = rs.iter().any(|&r| has(&s.net, r));
    let v: Vec<(i32, i32, u8)> = rs.iter().map(|&r| {
        let c = moves().get(&r).copied().unwrap_or(cell_of(r));
        (c.0 as i32, c.1 as i32, ANY | if all || has(&s.shared, r) { WAY } else { 0 } | if has(&s.nodes, r) { NODE } else { 0 })
    }).collect();
    let corners = ring[..ring.len() - 1].iter().map(crate::geometry::cell).collect();
    ROWS.lock().unwrap().push(Row { id: ID.get(), key: key(ring), v, corners });
}
pub fn save(dir: &str) {
    let Some(s) = SEEN.get() else { return };
    let mut rows = std::mem::take(&mut *ROWS.lock().unwrap());
    rows.par_sort_unstable_by_key(|r| (r.id, r.key)); rows.dedup_by_key(|r| (r.id, r.key));
    // (A relation's ring and its way's, each squared by itself: every node of both.)
    let place = |n: &(i32, i32, u8)| ck((n.0 as i64, n.1 as i64));
    let mut rel: Vec<u64> = rows.iter().filter(|r| r.id & 3 == 2).flat_map(|r| r.v.iter().map(place)).collect();
    rel.par_sort_unstable(); rel.dedup();
    let mut twins = 0;
    for r in &mut rows { if r.id & 3 == 2 || r.v.iter().all(|n| has(&rel, place(n))) { twins += 1; r.v.iter_mut().for_each(|n| n.2 |= WAY); } }
    println!("nodes: {twins} rings of a relation, or a way in one");
    // Corners in a cell something else is in: a node's, or another squared ring's corner's.
    let own = |r: &Row, c: Cell| r.v.iter().any(|n| (n.0 as i64, n.1 as i64) == c);
    let mut stray: Vec<(u64, u32)> = rows.par_iter().enumerate().flat_map_iter(|(i, r)| r.corners.iter().filter(|&&c| !own(r, c)).map(|&c| (ck(c), i as u32)).collect::<Vec<_>>()).collect();
    stray.par_sort_unstable(); stray.dedup();
    let bad: Vec<(u64, u32)> = stray.par_iter().enumerate().filter(|&(i, x)| has(&s.cells, x.0) || i > 0 && stray[i - 1].0 == x.0 || stray.get(i + 1).is_some_and(|y| y.0 == x.0)).map(|x| *x.1).collect();
    let on_node = bad.iter().filter(|x| has(&s.cells, x.0)).count();
    let (mut fixed, mut lost) = (0, 0);
    for &(c, i) in &bad {
        let (r, c) = (&mut rows[i as usize], xy(c));
        r.v.push((c.0 as i32, c.1 as i32, NOT));
        // (Its own node's cell, if a nudge away: nothing else is in that.)
        match r.v.iter_mut().filter(|n| n.2 != NOT && (n.0 as i64 - c.0).abs() < 2 && (n.1 as i64 - c.1).abs() < 2).min_by_key(|n| (n.0 as i64 - c.0).pow(2) + (n.1 as i64 - c.1).pow(2)) { Some(n) => { n.2 |= CLASH; fixed += 1; } None => lost += 1 }
    }
    let mut b: Vec<u8> = Vec::new();
    for r in &rows {
        b.extend(r.id.to_le_bytes()); b.extend(r.key.to_le_bytes()); b.extend((r.v.len() as u32).to_le_bytes());
        for (x, y, t) in &r.v { b.extend(x.to_le_bytes()); b.extend(y.to_le_bytes()); b.push(*t); }
    }
    println!("nodes: {} squared rings; corners in others' cells {} ({on_node} a node's), {fixed} to their own node's, {lost} not", rows.len(), bad.len());
    std::fs::write(format!("{dir}/nodes.bin"), b).unwrap();
    let mut b: Vec<u8> = Vec::new();
    for (r, c) in moves() { b.extend(r.to_le_bytes()); b.extend(ck(*c).to_le_bytes()); }
    std::fs::write(format!("{dir}/moves.bin"), b).unwrap();
}
type Rows = FxHashMap<u64, Vec<(i32, i32, u8)>>;
/// NODES: which kinds (WAY, NODE, CLASH, ANY). NODES_FILE: the build's nodes.bin. By ring and
/// record; and by ring alone, for shared.rs.
fn rows() -> Option<&'static (u8, Rows, Rows)> {
    static R: OnceLock<Option<(u8, Rows, Rows)>> = OnceLock::new();
    R.get_or_init(|| {
        let want: u8 = std::env::var("NODES").ok()?.parse().unwrap();
        let b = std::fs::read(std::env::var("NODES_FILE").unwrap()).unwrap();
        let (mut m, mut a, mut i) = (Rows::default(), Rows::default(), 0);
        while i < b.len() {
            let u = |i: usize| u64::from_le_bytes(b[i..i + 8].try_into().unwrap());
            let (id, k) = (u(i), u(i + 8));
            let n = u32::from_le_bytes(b[i + 16..i + 20].try_into().unwrap()) as usize;
            i += 20;
            let v: Vec<_> = b[i..i + 9 * n].chunks_exact(9).map(|c| (i32::from_le_bytes(c[..4].try_into().unwrap()), i32::from_le_bytes(c[4..8].try_into().unwrap()), c[8])).filter(|c| c.2 & (want | NOT) > 0).collect();
            i += 9 * n;
            if v.is_empty() { continue }
            a.entry(k).or_default().extend(&v);
            m.insert(k ^ id.wrapping_mul(0x9e37_79b9_7f4a_7c15), v);
        }
        Some((want, m, a))
    }).as_ref()
}
fn cells_in(v: Option<&Vec<(i32, i32, u8)>>) -> Vec<Cell> {
    let mut v: Vec<Cell> = v.into_iter().flatten().filter(|n| n.2 != NOT).map(|n| (n.0 as i64, n.1 as i64)).collect();
    v.sort_unstable(); v.dedup(); v
}
/// The cells of any squared ring's nodes that's as this one.
pub fn pinned(ring: &[Pt]) -> Vec<Cell> { rows().map_or(Vec::new(), |r| cells_in(r.2.get(&key(ring)))) }
/// The cells this thread's record's squared ring's nodes are really in.
pub fn wanted(ring: &[Pt]) -> Vec<Cell> { rows().map_or(Vec::new(), |r| cells_in(r.1.get(&(key(ring) ^ (ID.get() as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15))))) }
fn barred(ring: &[Pt]) -> Vec<Cell> { rows().and_then(|r| r.1.get(&(key(ring) ^ (ID.get() as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15)))).into_iter().flatten().filter(|n| n.2 == NOT).map(|n| (n.0 as i64, n.1 as i64)).collect() }
fn uv(o: &mut Vec<u8>, mut v: u64) { while v > 127 { o.push(v as u8 | 128); v >>= 7; } o.push(v as u8); }
fn sv(o: &mut Vec<u8>, v: i64) { uv(o, ((v << 1) ^ (v >> 63)) as u64) }
/// A wall's cell `t` from its start, along its longer way.
fn along(a: Cell, b: Cell, t: i64) -> Cell {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let half = |n: i64, d: i64| if d == 0 { 0 } else { let (n, d) = if d < 0 { (-n, -d) } else { (n, d) }; (2 * n + d).div_euclid(2 * d) };
    if dx.abs() >= dy.abs() { (a.0 + t, a.1 + half(dy * t, dx)) } else { (a.0 + half(dx * t, dy), a.1 + t) }
}
const NUDGES: [Cell; 8] = [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)];
/// Counts: rings, corners right, nudged, along a wall, bytes, rings that don't come back.
pub static N: [AtomicU64; 7] = [const { AtomicU64::new(0) }; 7];
const GONE: usize = 8;
/// A squared ring's corrections: a byte, how many corners move (its low 3 bits) and nodes along
/// walls (the rest; 31: more, after); each corner's: 8 × corners since the last + which way;
/// each other's: walls since the last × 4 + across (0, 1, -1; 3: after), how far along.
pub fn put(ring: &[Pt], out: &mut [&mut Vec<u8>; 2]) {
    if rows().is_none() { return }
    let n = ring.len() - 1;
    let mut c: Vec<Cell> = ring[..n].iter().map(crate::geometry::cell).collect();
    let was = c.clone();
    let want = wanted(ring);
    let (mut claimed, mut left) = (vec![false; n], Vec::new());
    for &w in &want { if let Some(i) = c.iter().position(|&q| q == w) { claimed[i] = true; N[1].fetch_add(1, Relaxed); } else { left.push(w); } }
    let (mut nudge, mut wall): (Vec<(usize, usize)>, Vec<(usize, i64, i64)>) = Default::default();
    let mut mid = Vec::new();
    for w in left {
        let near = (0..n).filter(|&i| !claimed[i]).filter_map(|i| NUDGES.iter().position(|d| (was[i].0 + d.0, was[i].1 + d.1) == w).map(|d| (d, i))).min();
        if let Some((d, i)) = near { claimed[i] = true; c[i] = w; nudge.push((i, d)); } else { mid.push(w); }
    }
    for w in mid {
        // (The wall whose cell, as far along it, is nearest.)
        let (_, i, t, e) = (0..n).map(|i| {
            let (a, b) = (c[i], c[(i + 1) % n]);
            let (dx, dy) = (b.0 - a.0, b.1 - a.1);
            let wide = dx.abs() >= dy.abs();
            let t = if wide { w.0 - a.0 } else { w.1 - a.1 };
            let p = along(a, b, t);
            let e = if wide { w.1 - p.1 } else { w.0 - p.0 };
            let over = if (if wide { dx } else { dy }) >= 0 { (-t).max(t - dx.abs().max(dy.abs())) } else { t.max(-t - dx.abs().max(dy.abs())) }.max(0);
            (e.abs() + over, i, t, e)
        }).min_by_key(|x| (x.0, x.1)).unwrap();
        wall.push((i, t, e));
    }
    // (Left in a cell it may not be in: no node.)
    let bar = barred(ring);
    if !bar.is_empty() { for i in 0..n { if bar.contains(&c[i]) { nudge.retain(|x| x.0 != i); nudge.push((i, GONE)); c[i] = was[i]; N[5].fetch_add(1, Relaxed); } } }
    nudge.sort_unstable(); wall.sort_unstable();
    N[0].fetch_add(1, Relaxed); N[2].fetch_add(nudge.len() as u64, Relaxed); N[3].fetch_add(wall.len() as u64, Relaxed);
    let before = out[0].len() + out[1].len();
    let (head, body) = out.split_at_mut(1);
    let (o, m) = (&mut *head[0], &mut *body[0]);
    uv(o, (nudge.len().min(7) + 8 * wall.len()) as u64);
    if nudge.len() >= 7 { uv(o, nudge.len() as u64 - 7); }
    let mut last = 0;
    for &(i, d) in &nudge { uv(o, (16 * (i - last) + d) as u64); last = i + 1; }
    last = 0;
    for &(i, t, e) in &wall {
        let code = match e { 0 => 0, 1 => 1, -1 => 2, _ => 3 };
        uv(o, (4 * (i - last) + code) as u64); last = i;
        // (Along: the way the wall goes, so not signed, but for a node just off its end.)
        let (a, b) = (c[i], c[(i + 1) % n]);
        let neg = if (b.0 - a.0).abs() >= (b.1 - a.1).abs() { b.0 < a.0 } else { b.1 < a.1 };
        sv(m, if neg { -t } else { t });
        if code == 3 { sv(m, e); }
    }
    N[4].fetch_add((o.len() + m.len() - before) as u64, Relaxed);
    // (Back again, from the corners and those numbers alone.)
    let mut got: Vec<Cell> = was;
    for &(i, d) in nudge.iter().filter(|x| x.1 != GONE) { got[i] = (got[i].0 + NUDGES[d].0, got[i].1 + NUDGES[d].1); }
    let corners = got.clone();
    for &(i, t, e) in &wall {
        let (a, b) = (corners[i], corners[(i + 1) % n]);
        let p = along(a, b, t);
        got.push(if (b.0 - a.0).abs() >= (b.1 - a.1).abs() { (p.0, p.1 + e) } else { (p.0 + e, p.1) });
    }
    for &(i, _) in nudge.iter().rev().filter(|x| x.1 == GONE) { got.remove(i); }
    CUR.with_borrow_mut(|c| c.extend(&got));
    if !want.iter().all(|w| got.contains(w)) { N[6].fetch_add(1, Relaxed); }
}
pub fn said() {
    if rows().is_some() { eprintln!("nodes: rings, right, nudged, along walls, bytes, corners no nodes, wrong: {:?}", N.each_ref().map(|n| n.load(Relaxed))); }
}
// (The check: every way in a box, its cells as a join would have them, and as mapped.)
thread_local! { pub static CUR: std::cell::RefCell<Vec<Cell>> = const { std::cell::RefCell::new(Vec::new()) }; }
static OUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());
fn inside(c: Cell) -> bool {
    static B: OnceLock<Option<[f64; 4]>> = OnceLock::new();
    let Some(b) = B.get_or_init(|| { let v: Vec<f64> = std::env::var("NODES_BOX").ok()?.split(',').map(|x| x.parse().unwrap()).collect(); Some([x_from_lon(v[0]) / CELL, y_from_lat(v[1]) / CELL, x_from_lon(v[2]) / CELL, y_from_lat(v[3]) / CELL]) }) else { return false };
    let (x, y) = (c.0 as f64, c.1 as f64);
    x > b[0] && x < b[2] && y > b[1] && y < b[3]
}
pub fn row(id: i64, cells: &[(i64, i64)], at: Cell) {
    if !inside(at) { return }
    let mut b = Vec::new();
    b.extend(id.to_le_bytes()); b.extend((cells.len() as u32).to_le_bytes());
    for c in cells { b.extend((c.0 as i32).to_le_bytes()); b.extend((c.1 as i32).to_le_bytes()); }
    OUT.lock().unwrap().extend(b);
}
pub fn flush(id: i64, keep: bool) {
    CUR.with_borrow_mut(|c| { if keep && !c.is_empty() { row(id, c, c[0]); } c.clear(); });
}
pub fn dumped(p: &str) { let b = std::mem::take(&mut *OUT.lock().unwrap()); if !b.is_empty() { std::fs::write(p, b).unwrap(); } }

/// goblin-rs nodescheck TRUTH GOT MOVES: every two things' points as mapped, and as a join has them.
pub fn check(truth: &str, got: &str, moves: &str) {
    let read = |p: &str| { let b = std::fs::read(p).unwrap(); let (mut v, mut i): (Vec<(u64, i64)>, usize) = (Vec::new(), 0); while i < b.len() { let id = i64::from_le_bytes(b[i..i + 8].try_into().unwrap()); let n = u32::from_le_bytes(b[i + 8..i + 12].try_into().unwrap()) as usize; i += 12; for c in b[i..i + 8 * n].chunks_exact(8) { v.push((ck((i32::from_le_bytes(c[..4].try_into().unwrap()) as i64, i32::from_le_bytes(c[4..].try_into().unwrap()) as i64)), id)); } i += 8 * n; } v.par_sort_unstable(); v.dedup(); v };
    let (mut t, mut g) = (read(truth), read(got));
    let ids = |v: &[(u64, i64)]| { let mut x: Vec<i64> = v.iter().map(|p| p.1).collect(); x.par_sort_unstable(); x.dedup(); x };
    let (a, b) = (ids(&t), ids(&g));
    let both: Vec<i64> = a.into_iter().filter(|x| b.binary_search(x).is_ok()).collect();
    let ok = |p: &(u64, i64)| both.binary_search(&p.1).is_ok(); t.retain(ok); g.retain(ok);
    let pairs = |v: &[(u64, i64)]| { let mut o: Vec<(i64, i64)> = v.chunk_by(|a, b| a.0 == b.0).filter(|c| c.len() > 1).flat_map(|c| (0..c.len()).flat_map(move |i| (i + 1..c.len()).map(move |j| (c[i].1, c[j].1)))).collect(); o.par_sort_unstable(); o.dedup(); o };
    let (tp, gp) = (pairs(&t), pairs(&g));
    let kinds = |x: &(i64, i64)| format!("{}{}", ["n", "w", "r"][(x.0 & 3) as usize], ["n", "w", "r"][(x.1 & 3) as usize]);
    let count = |v: &[&(i64, i64)]| { let mut m = std::collections::BTreeMap::new(); for x in v { let mut k: Vec<char> = kinds(x).chars().collect(); k.sort_unstable(); *m.entry(k.into_iter().collect::<String>()).or_insert(0) += 1; } format!("{m:?}") };
    let (miss, extra): (Vec<_>, Vec<_>) = (tp.par_iter().filter(|x| gp.binary_search(x).is_err()).collect(), gp.par_iter().filter(|x| tp.binary_search(x).is_err()).collect());
    println!("{} things, {} pairs that share a node {}; missed {} {}; extra {} {}", both.len(), tp.len(), count(&tp.iter().collect::<Vec<_>>()), miss.len(), count(&miss), extra.len(), count(&extra));
    // Node by node: kept by some of the things that have it, and not by others.
    let mv: FxHashMap<u64, u64> = std::fs::read(moves).unwrap().chunks_exact(16).map(|c| (u64::from_le_bytes(c[..8].try_into().unwrap()), u64::from_le_bytes(c[8..].try_into().unwrap()))).collect();
    let (mut n, mut gone, mut part) = (0, 0, 0);
    let mut show = Vec::new();
    for c in t.chunk_by(|a, b| a.0 == b.0).filter(|c| c.len() > 1) {
        let k = mv.get(&c[0].0).copied().unwrap_or_else(|| ck(cell_of(c[0].0)));
        let h = c.iter().filter(|x| g.binary_search(&(k, x.1)).is_ok()).count();
        n += 1; gone += (h == 0) as usize;
        if h > 0 && h < c.len() { part += 1; if show.len() < 5 { show.push((c[0].0, k, c.to_vec())); } }
    }
    println!("{n} shared nodes: {gone} simplified away from all that have them, {part} from some only");
    let name = |i: i64| format!("{}{}", ["n", "w", "r"][(i & 3) as usize], i >> 2);
    for (r, k, c) in show { println!("  part: {:?} cell {:?}: {:?}", xy(r), xy(k), c.iter().map(|x| (name(x.1), g.binary_search(&(k, x.1)).is_ok())).collect::<Vec<_>>()); }
    for x in miss.iter().take(5) { println!("  missed {} {}", name(x.0), name(x.1)); }
    let of = |v: &[(u64, i64)], id: i64| v.iter().filter(|p| p.1 == id).map(|p| p.0).collect::<Vec<_>>();
    for x in extra.iter().step_by(extra.len() / 10 + 1) {
        let (a, b, ta, tb) = (of(&g, x.0), of(&g, x.1), of(&t, x.0), of(&t, x.1));
        let k = *a.iter().find(|k| b.contains(k)).unwrap();
        let near = |v: &[u64]| v.iter().filter(|r| { let (q, c) = (cell_of(**r), xy(k)); (q.0 - c.0).abs() < 2 && (q.1 - c.1).abs() < 2 }).map(|r| (*r, mv.contains_key(r), cell_of(*r))).collect::<Vec<_>>();
        println!("  extra {} {} at {:?}: {:?} | {:?}", name(x.0), name(x.1), xy(k), near(&ta), near(&tb));
    }
}
