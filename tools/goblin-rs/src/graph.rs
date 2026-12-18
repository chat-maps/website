// SPDX-License-Identifier: AGPL-3.0-only
// A road graph, from a local GOB (an experiment for #423: walking and driving distance
// in the browser without reading road shapes). Nodes: where routable ways meet (a shared
// node is the same point, to the unit, in each: as crossings.rs relies on), and where they
// end; edges: the ways between them, each its length and what may use it. A point where a
// way only goes on (two edges alike) isn't a node: its edges are joined.
//   goblin-rs graph GOB OUT.bin
// OUT.bin (little-endian, varints LEB128, zigzag where signed):
//   "RG1\0", nodes n (u32), edges m (u32)
//   n nodes, in Morton order: x, y as zigzag deltas from the one before (GOB units)
//   m edges, by from then to: from as a delta (unsigned) from the edge before's, to as a
//   zigzag delta from its from, length (decimetres), attrs (a byte: ATTRS)
// Each edge once; one-way ones from where they may be entered.
// (An experiment: the whole GOB in memory, no strips, no tiles of its own yet.)

use crate::archive::Archive;
use crate::tile::{coords_of, decode_tile, Str};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::io::Write;
use std::time::Instant;

// A way's class: its attrs' low 4 bits.
const CLASSES: &[&[&str]] = &[
    &["motorway", "motorway_link"],
    &["trunk", "trunk_link"],
    &["primary", "primary_link"],
    &["secondary", "secondary_link"],
    &["tertiary", "tertiary_link"],
    &["unclassified", "road"],
    &["residential"],
    &["living_street"],
    &["service"],
    &["track"],
    &["pedestrian"],
    &["footway", "corridor"],
    &["path", "bridleway"],
    &["steps"],
    &["cycleway"],
    &["busway"],
];
// ATTRS: class (4 bits), then car, foot, bike (may use it), one-way (for cars and bikes).
const CAR: u8 = 16;
const FOOT: u8 = 32;
const BIKE: u8 = 64;
const ONEWAY: u8 = 128;
const KEYS: &[&str] = &["highway", "oneway", "junction", "access", "foot", "bicycle", "motor_vehicle", "area"];

fn class_of(h: &str) -> Option<u8> {
    CLASSES.iter().position(|c| c.contains(&h)).map(|i| i as u8)
}

fn attrs_of(t: &[Option<Str>]) -> Option<(u8, bool)> {
    let get = |i: usize| t[i].as_deref().unwrap_or("");
    let h = get(0);
    let class = class_of(h)?;
    let no = |v: &str| v == "no" || v == "private";
    let yes = |v: &str| v == "yes" || v == "designated" || v == "permissive";
    let (access, foot, bicycle, motor) = (get(3), get(4), get(5), get(6));
    let road = class <= 9 || class == 15;
    let car = road && class != 15 && !no(motor) && !(no(access) && !yes(motor));
    let foot_ok = !(class <= 1 && !yes(foot)) && !no(foot) && !(no(access) && !yes(foot));
    let bike_ok = !(class <= 1 || class == 13 || (class == 11 && !yes(bicycle))) && !no(bicycle) && !(no(access) && !yes(bicycle)) || yes(bicycle);
    let ow = get(1);
    let reverse = ow == "-1";
    let oneway = reverse || ow == "yes" || ow == "1" || ow == "true" || get(2) == "roundabout" || class == 0 && h == "motorway";
    let mut a = class;
    if car { a |= CAR; }
    if foot_ok { a |= FOOT; }
    if bike_ok { a |= BIKE; }
    if oneway { a |= ONEWAY; }
    Some((a, reverse))
}

// Metres along a line of GOB points (Web Mercator: a unit's length shrinks with latitude).
fn metres(a: (i32, i32), b: (i32, i32)) -> f64 {
    const UNIT: f64 = 40_075_016.686 / 4_294_967_296.0;
    let lat = crate::mercator::lat_from_y((a.1 as f64 + b.1 as f64) / 2.0).to_radians();
    let (dx, dy) = ((b.0 as f64 - a.0 as f64), (b.1 as f64 - a.1 as f64));
    (dx * dx + dy * dy).sqrt() * UNIT * lat.cos()
}

fn ways_of(gob: &Archive, strings: &[Str], keys: &[u64], tip: u32) -> Vec<(u64, u8, Vec<(i32, i32)>)> {
    if gob.tiles[&tip].size == 0 {
        return Vec::new();
    }
    let raw = gob.tile_bytes(tip).unwrap_or_else(|e| panic!("{e}"));
    let t = decode_tile(raw, &gob.info[&tip].bounds).unwrap_or_else(|e| panic!("tile {tip}: {e}"));
    let mut got = vec![None; keys.len()];
    let mut out = Vec::new();
    for i in t.node_count as usize..(t.node_count + t.way_count) as usize {
        t.global_tags(i, strings, keys, &mut got);
        if t.is_area(i) || got[7].as_deref() == Some("yes") {
            continue;
        }
        let Some((a, reverse)) = attrs_of(&got) else { continue };
        if a & (CAR | FOOT | BIKE) == 0 {
            continue;
        }
        let Some((x0, y0, geom)) = t.way_geom(i) else { continue };
        let mut pts: Vec<(i32, i32)> = coords_of(x0, y0, &geom).chunks(2).map(|p| (p[0] as i32, p[1] as i32)).collect();
        if reverse {
            pts.reverse();
        }
        out.push((t.ids[i], a, pts));
    }
    out
}

fn morton(x: i32, y: i32) -> u64 {
    let spread = |v: u32| {
        let mut v = v as u64;
        v = (v | (v << 16)) & 0x0000_FFFF_0000_FFFF;
        v = (v | (v << 8)) & 0x00FF_00FF_00FF_00FF;
        v = (v | (v << 4)) & 0x0F0F_0F0F_0F0F_0F0F;
        v = (v | (v << 2)) & 0x3333_3333_3333_3333;
        (v | (v << 1)) & 0x5555_5555_5555_5555
    };
    spread((x as u32) ^ 0x8000_0000) | (spread((y as u32) ^ 0x8000_0000) << 1)
}

fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}
fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

pub fn run(gob_path: &str, out_path: &str) {
    let t0 = Instant::now();
    let gob = Archive::open(gob_path).unwrap_or_else(|e| panic!("{e}"));
    let strings: Vec<Str> = gob.meta.strings.iter().map(|s| Str::from(s.as_str())).collect();
    let key = |k: &str| gob.meta.strings.iter().position(|s| s == k).map_or(u64::MAX, |i| i as u64);
    let keys: Vec<u64> = KEYS.iter().map(|k| key(k)).collect();

    // Each way once (one crossing a tile's edge is in each tile it's in).
    let mut seen = FxHashSet::default();
    let mut ways = Vec::new();
    for batch in gob.order.chunks(256) {
        let got: Vec<_> = batch.par_iter().map(|&tip| ways_of(&gob, &strings, &keys, tip)).collect();
        for w in got.into_iter().flatten() {
            if seen.insert(w.0) {
                ways.push(w);
            }
        }
    }
    let points: usize = ways.iter().map(|w| w.2.len()).sum();

    // Where ways meet: a point used twice (by two ways, or one twice), and every way's ends.
    let mut uses: FxHashMap<(i32, i32), u32> = FxHashMap::default();
    for (_, _, pts) in &ways {
        for p in pts {
            *uses.entry(*p).or_insert(0) += 1;
        }
        *uses.get_mut(&pts[0]).unwrap() += 2;
        *uses.get_mut(pts.last().unwrap()).unwrap() += 2;
    }
    // The ways, cut there: (from, to, decimetres, attrs) by point.
    let mut cut: Vec<((i32, i32), (i32, i32), f64, u8)> = Vec::new();
    for (_, a, pts) in &ways {
        let (mut from, mut len) = (pts[0], 0.0);
        for w in pts.windows(2) {
            len += metres(w[0], w[1]);
            if uses[&w[1]] >= 2 {
                if from != w[1] || len > 0.0 {
                    cut.push((from, w[1], len, *a));
                }
                from = w[1];
                len = 0.0;
            }
        }
    }

    // Join edges through points where a way only goes on: two edge ends, alike, one way
    // in and one out if one-way.
    let mut ends: FxHashMap<(i32, i32), Vec<u32>> = FxHashMap::default();
    for (i, e) in cut.iter().enumerate() {
        ends.entry(e.0).or_default().push(i as u32);
        ends.entry(e.1).or_default().push(i as u32);
    }
    let through = |p: &(i32, i32)| -> bool {
        let es = &ends[p];
        if es.len() != 2 || es[0] == es[1] {
            return false;
        }
        let (a, b) = (&cut[es[0] as usize], &cut[es[1] as usize]);
        a.3 == b.3 && (a.3 & ONEWAY == 0 || (a.1 == *p) != (b.1 == *p))
    };
    let mut used = vec![false; cut.len()];
    let mut edges: Vec<((i32, i32), (i32, i32), f64, u8)> = Vec::new();
    let walk = |start: usize, from: (i32, i32), used: &mut Vec<bool>| -> ((i32, i32), (i32, i32), f64, u8) {
        let (mut at, mut i, mut len) = (from, start, 0.0);
        loop {
            used[i] = true;
            let e = &cut[i];
            len += e.2;
            at = if e.0 == at { e.1 } else { e.0 };
            if at == from || !through(&at) {
                break;
            }
            let es = &ends[&at];
            let next = if es[0] as usize == i { es[1] } else { es[0] } as usize;
            if used[next] {
                break;
            }
            i = next;
        }
        (from, at, len, cut[start].3)
    };
    for i in 0..cut.len() {
        if used[i] {
            continue;
        }
        let e = cut[i];
        // Start from an end that's a node (else: a loop of through points, from one of them).
        let from = if !through(&e.0) { e.0 } else if !through(&e.1) { e.1 } else { e.0 };
        let mut j = walk(i, from, &mut used);
        // One-way: from where it's entered (cut's direction, at its first edge).
        if e.3 & ONEWAY != 0 && from != e.0 {
            j = (j.1, j.0, j.2, j.3);
        }
        edges.push(j);
    }
    // (Through points left only inside loops a walk began at: whatever they are, nodes.)

    // Nodes: the edges' ends, in Morton order.
    let mut nodes: Vec<(i32, i32)> = edges.iter().flat_map(|e| [e.0, e.1]).collect();
    nodes.par_sort_unstable_by_key(|p| morton(p.0, p.1));
    nodes.dedup();
    let index: FxHashMap<(i32, i32), u32> = nodes.iter().enumerate().map(|(i, p)| (*p, i as u32)).collect();
    let mut e2: Vec<(u32, u32, u32, u8)> = edges
        .iter()
        .map(|e| {
            let (a, b) = (index[&e.0], index[&e.1]);
            let dm = (e.2 * 10.0).round().max(1.0) as u32;
            // (Two-way: from the lower; one-way: as it goes.)
            if e.3 & ONEWAY == 0 && b < a { (b, a, dm, e.3) } else { (a, b, dm, e.3) }
        })
        .collect();
    e2.par_sort_unstable();

    let mut out = Vec::new();
    out.extend_from_slice(b"RG1\0");
    out.extend_from_slice(&(nodes.len() as u32).to_le_bytes());
    out.extend_from_slice(&(e2.len() as u32).to_le_bytes());
    let (mut px, mut py) = (0i64, 0i64);
    for &(x, y) in &nodes {
        varint(&mut out, zigzag(x as i64 - px));
        varint(&mut out, zigzag(y as i64 - py));
        (px, py) = (x as i64, y as i64);
    }
    let nodes_bytes = out.len();
    let mut pf = 0u32;
    for &(a, b, dm, attrs) in &e2 {
        varint(&mut out, (a - pf) as u64);
        varint(&mut out, zigzag(b as i64 - a as i64));
        varint(&mut out, dm as u64);
        out.push(attrs);
        pf = a;
    }
    std::fs::File::create(out_path).unwrap_or_else(|e| panic!("{out_path}: {e}")).write_all(&out).unwrap();
    let z = zstd::bulk::compress(&out, 19).unwrap();
    let km: f64 = e2.iter().map(|e| e.2 as f64).sum::<f64>() / 10_000.0;
    eprintln!(
        "graph: {} ways ({} points) -> {} cut edges -> {} nodes, {} edges, {:.0} km; {} bytes ({} nodes, {} edges), {} zstd-19 ({:.2} bytes an edge); {:.1}s",
        ways.len(),
        points,
        cut.len(),
        nodes.len(),
        e2.len(),
        km,
        out.len(),
        nodes_bytes,
        out.len() - nodes_bytes,
        z.len(),
        z.len() as f64 / e2.len() as f64,
        t0.elapsed().as_secs_f64()
    );
}
