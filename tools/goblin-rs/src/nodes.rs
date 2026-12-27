// SPDX-License-Identifier: AGPL-3.0-only
// PROTOTYPE (#1283): a squared ring's nodes, those it shares with another way, on the grid.
use crate::{archive::Archive, geometry::{Pt, CELL}, junctions::is_network, mercator::{x_from_lon, y_from_lat}, tile::{decode_tile, Str}};
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use std::hash::{Hash, Hasher};
use std::sync::{atomic::{AtomicU64, Ordering::Relaxed}, Mutex, OnceLock};

type Cell = (i64, i64);
struct Seen { shared: Vec<u64>, net: Vec<u64>, tagged: Vec<u64> }
static SEEN: OnceLock<Seen> = OnceLock::new();
static ROWS: Mutex<Vec<(u64, Vec<(i32, i32, u8)>)>> = Mutex::new(Vec::new());

fn raw(x: f64, y: f64) -> u64 { ((x as i64 as i32 as u32 as u64) << 32) | (y as i64 as i32 as u32 as u64) }
/// Every way's points, once: those on two ways or more, on the network's, and tagged nodes'.
pub fn find(gob: &Archive, tips: &[u32], strings: &[Str]) {
    if std::env::var("NODES_FIND").is_err() { return }
    let seen = crate::junctions::Bits::new(1 << 33);
    let (mut all, mut net, mut tagged): (Vec<u64>, Vec<u64>, Vec<u64>) = tips.par_iter().map(|tip| {
        let (mut a, mut n, mut g) = (Vec::new(), Vec::new(), Vec::new());
        let Some(info) = gob.info.get(tip) else { return (a, n, g) };
        let Ok(b) = gob.tile_bytes(*tip) else { return (a, n, g) };
        let Ok(t) = decode_tile(b, &info.bounds) else { return (a, n, g) };
        for i in 0..t.node_count as usize {
            if let (Some((x, y)), Some(ts)) = (t.node_xy(i), t.tags(i, strings)) { if !ts.is_empty() { g.push(raw(x as f64, y as f64)); } }
        }
        for i in t.node_count as usize..(t.node_count + t.way_count) as usize {
            let Some(c) = t.way_coords(i) else { continue };
            if seen.set(t.ids[i]) { continue }
            let mut k: Vec<u64> = c.chunks_exact(2).map(|p| raw(p[0], p[1])).collect();
            { let p: Vec<Cell> = c.chunks_exact(2).map(|p| (p[0] as i64, p[1] as i64)).collect(); row(t.ids[i] as i64, &p, ((c[0] / CELL).round() as i64, (c[1] / CELL).round() as i64)); }
            k.sort_unstable(); k.dedup();
            if t.tags(i, strings).is_some_and(|g| is_network(&g)) { n.extend(&k); }
            a.extend(k);
        }
        (a, n, g)
    }).reduce(|| (Vec::new(), Vec::new(), Vec::new()), |mut x, mut y| {
        if x.0.len() < y.0.len() { std::mem::swap(&mut x, &mut y); }
        x.0.extend(y.0); x.1.extend(y.1); x.2.extend(y.2); x
    });
    all.par_sort_unstable(); net.par_sort_unstable(); net.dedup(); tagged.par_sort_unstable(); tagged.dedup();
    let mut shared: Vec<u64> = all.windows(2).filter(|w| w[0] == w[1]).map(|w| w[0]).collect(); shared.dedup();
    println!("nodes: {} points of ways, {} on two or more, {} on the network, {} tagged nodes", all.len(), shared.len(), net.len(), tagged.len());
    let _ = SEEN.set(Seen { shared, net, tagged });
}
/// Whether a way is on the network, so kept unsquared (a region's GOB has no node IDs to say).
pub fn plain(c: &[f64]) -> bool {
    SEEN.get().is_some_and(|s| c.chunks_exact(2).any(|p| s.net.binary_search(&raw(p[0], p[1])).is_ok()))
}
fn key(ring: &[Pt]) -> u64 {
    let mut h = rustc_hash::FxHasher::default();
    ring.iter().for_each(|p| (p[0].to_bits(), p[1].to_bits()).hash(&mut h));
    h.finish()
}
/// A ring just squared: its nodes that another way has (1), or that are tagged (2).
pub fn squared(was: &[Pt], ring: &[Pt]) {
    let Some(s) = SEEN.get() else { return };
    let mut v = Vec::new();
    for p in &was[..was.len() - 1] {
        let (x, y) = (x_from_lon(p[0]).round(), y_from_lat(p[1]).round());
        let k = raw(x, y);
        let kind = s.shared.binary_search(&k).is_ok() as u8 | (s.tagged.binary_search(&k).is_ok() as u8) << 1;
        if kind > 0 { let c = crate::geometry::cell(p); v.push((c.0 as i32, c.1 as i32, kind)); }
    }
    if !v.is_empty() { ROWS.lock().unwrap().push((key(ring), v)); }
}
pub fn save(dir: &str) {
    if SEEN.get().is_none() { return }
    let rows = std::mem::take(&mut *ROWS.lock().unwrap());
    let mut b: Vec<u8> = Vec::new();
    for (k, v) in &rows {
        b.extend(k.to_le_bytes()); b.extend((v.len() as u32).to_le_bytes());
        for (x, y, t) in v { b.extend(x.to_le_bytes()); b.extend(y.to_le_bytes()); b.push(*t); }
    }
    println!("nodes: {} squared rings with some, {} nodes", rows.len(), rows.iter().map(|r| r.1.len()).sum::<usize>());
    std::fs::write(format!("{dir}/nodes.bin"), b).unwrap();
}
/// NODES: 1, those shared with a way; 3, the tagged too. (NODES_FILE: the build's nodes.bin.)
fn rows() -> Option<&'static (u8, FxHashMap<u64, Vec<(i32, i32, u8)>>)> {
    static R: OnceLock<Option<(u8, FxHashMap<u64, Vec<(i32, i32, u8)>>)>> = OnceLock::new();
    R.get_or_init(|| {
        let want: u8 = std::env::var("NODES").ok()?.parse().unwrap();
        let b = std::fs::read(std::env::var("NODES_FILE").unwrap()).unwrap();
        let (mut m, mut i) = (FxHashMap::default(), 0);
        while i < b.len() {
            let k = u64::from_le_bytes(b[i..i + 8].try_into().unwrap());
            let n = u32::from_le_bytes(b[i + 8..i + 12].try_into().unwrap()) as usize;
            i += 12;
            let v: Vec<_> = b[i..i + 9 * n].chunks_exact(9).map(|c| (i32::from_le_bytes(c[..4].try_into().unwrap()), i32::from_le_bytes(c[4..8].try_into().unwrap()), c[8])).collect();
            i += 9 * n;
            m.insert(k, v);
        }
        Some((want, m))
    }).as_ref()
}
/// The cells a squared ring's nodes are really in.
pub fn wanted(ring: &[Pt]) -> Vec<Cell> {
    let Some((want, m)) = rows() else { return Vec::new() };
    let mut v: Vec<Cell> = m.get(&key(ring)).into_iter().flatten().filter(|n| n.2 & want > 0).map(|n| (n.0 as i64, n.1 as i64)).collect();
    v.sort_unstable(); v.dedup(); v
}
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
pub static N: [AtomicU64; 6] = [const { AtomicU64::new(0) }; 6];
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
    nudge.sort_unstable(); wall.sort_unstable();
    N[0].fetch_add(1, Relaxed); N[2].fetch_add(nudge.len() as u64, Relaxed); N[3].fetch_add(wall.len() as u64, Relaxed);
    let before = out[0].len() + out[1].len();
    let (head, body) = out.split_at_mut(1);
    let (o, m) = (&mut *head[0], &mut *body[0]);
    uv(o, (nudge.len().min(7) + 8 * wall.len()) as u64);
    if nudge.len() >= 7 { uv(o, nudge.len() as u64 - 7); }
    let mut last = 0;
    for &(i, d) in &nudge { uv(o, (8 * (i - last) + d) as u64); last = i + 1; }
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
    for &(i, d) in &nudge { got[i] = (got[i].0 + NUDGES[d].0, got[i].1 + NUDGES[d].1); }
    let corners = got.clone();
    for &(i, t, e) in &wall {
        let (a, b) = (corners[i], corners[(i + 1) % n]);
        let p = along(a, b, t);
        got.push(if (b.0 - a.0).abs() >= (b.1 - a.1).abs() { (p.0, p.1 + e) } else { (p.0 + e, p.1) });
    }
    CUR.with_borrow_mut(|c| c.extend(&got));
    if !want.iter().all(|w| got.contains(w)) { N[5].fetch_add(1, Relaxed); }
}
pub fn said() {
    if rows().is_some() { eprintln!("nodes: rings, right, nudged, along walls, bytes, wrong: {:?}", N.each_ref().map(|n| n.load(Relaxed))); }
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
pub fn flush(id: i64, way: bool) {
    CUR.with_borrow_mut(|c| { if way && !c.is_empty() { row(id, c, c[0]); } c.clear(); });
}
pub fn dumped(p: &str) { let b = std::mem::take(&mut *OUT.lock().unwrap()); if !b.is_empty() { std::fs::write(p, b).unwrap(); } }
