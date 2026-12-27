// SPDX-License-Identifier: AGPL-3.0-only
// Street crossings, from a local GOB, for the name index (#350: "pin king and university"):
// every point where streets of two or more names meet, the node they share. A way's
// points are its nodes' own, so a shared node is the same point, to the unit, in both.
//   goblin-rs crossings GOB OUT.tsv
// STREETS=file: the streets as build handed them on (handed.rs), so the GOB isn't read again.
// OUT.tsv: a line a point, sorted by x then y (GOB units: js/gob/mercator.js), its names
// after, in the order the GOB first has them there:
//   x <tab> y <tab> name <tab> name [<tab> name …]
// The streets: ways (not areas) with a name and a highway of ROADS.
// Memory: a GOB's names, once, and a strip of its points at a time (STRIPS of them, by x:
// the planet's whole would be GBs): each strip's points go to a file of their own (OUT.tsv's
// folder), read back one strip at a time, then deleted.
// JOBS=n: tiles decoded by n threads (default: one per core); the names are numbered,
// and the points written, in the GOB's order all the same.

use crate::archive::Archive;
use crate::tile::{coords_of, decode_tile, Str};
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use std::io::{BufWriter, Read, Write};
use std::time::Instant;

pub const ROADS: &[&str] = &[
    "motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "pedestrian", "road", "busway",
    "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link",
];
const STRIPS: usize = 64; // by x: each 2^26 GOB units wide

fn strip_of(x: i32) -> usize {
    ((x as i64 + (1i64 << 31)) >> 26) as usize
}

// (A name written as a field: no tabs or line breaks in it.)
fn field(s: &str) -> String {
    s.chars().map(|c| if c == '\t' || c == '\n' || c == '\r' { ' ' } else { c }).collect()
}

/// Whether a way with these is a street with a name (if it's not an area).
pub fn is_street(highway: &str, name: &str) -> bool {
    ROADS.contains(&highway) && !name.is_empty()
}
fn points(x: i32, y: i32, geom: &[u8]) -> Vec<(i32, i32)> {
    coords_of(x, y, geom).chunks(2).map(|p| (p[0] as i32, p[1] as i32)).collect()
}

// A tile's named streets: each one's name and points. (From what build handed on, if it did.)
fn streets(gob: &Archive, held: Option<&crate::handed::Held>, strings: &[Str], keys: &[u64; 2], tip: u32) -> Vec<(String, Vec<(i32, i32)>)> {
    if let Some(h) = held {
        let mut out = Vec::new();
        crate::handed::each_street(&h.tile(tip), |name, x, y, geom| out.push((field(name), points(x, y, geom))));
        return out;
    }
    let info = &gob.info[&tip];
    // (A compact GOB's tiles outside its boxes have size 0: tools/goblin/slice.mjs.)
    if gob.tiles[&tip].size == 0 {
        return Vec::new();
    }
    let raw = gob.tile_bytes(tip).unwrap_or_else(|e| panic!("{e}"));
    let t = decode_tile(raw, &info.bounds).unwrap_or_else(|e| panic!("tile {tip}: {e}"));
    let mut out = Vec::new();
    for i in t.node_count as usize..(t.node_count + t.way_count) as usize {
        let mut got = [None, None];
        t.global_tags(i, strings, keys, &mut got);
        let [Some(h), Some(name)] = got else { continue };
        if !is_street(&h, &name) || t.is_area(i) {
            continue;
        }
        let Some((x0, y0, geom)) = t.way_geom(i) else { continue };
        out.push((field(&name), points(x0, y0, &geom)));
    }
    out
}

pub fn run(gob_path: &str, out_path: &str) {
    let jobs = std::env::var("JOBS").ok().and_then(|v| v.parse::<usize>().ok()).unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get())).max(1);
    rayon::ThreadPoolBuilder::new().num_threads(jobs).build_global().unwrap();
    let t0 = Instant::now();
    let gob = Archive::open(gob_path).unwrap_or_else(|e| panic!("{e}"));
    let strings: Vec<Str> = gob.meta.strings.iter().map(|s| Str::global(s)).collect();
    // (Keys the GOB's string table has, as any GOB of streets would: else no streets.)
    let key = |k: &str| gob.meta.strings.iter().position(|s| s == k).map_or(u64::MAX, |i| i as u64);
    let keys = [key("highway"), key("name")];

    let held = crate::handed::Held::open("STREETS", &gob.header.guid);

    let dir = std::path::Path::new(out_path).parent().map(|p| if p.as_os_str().is_empty() { std::path::Path::new(".") } else { p }).unwrap().to_path_buf();
    let tmp = dir.join(format!(".crossings-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let mut files: Vec<BufWriter<std::fs::File>> =
        (0..STRIPS).map(|s| BufWriter::with_capacity(1 << 16, std::fs::File::create(tmp.join(format!("{s}.bin"))).unwrap())).collect();
    let mut names: Vec<String> = Vec::new();
    let mut name_id: FxHashMap<String, u32> = FxHashMap::default();
    let (mut ways, mut points) = (0u64, 0u64);
    // A batch of tiles at a time, decoded side by side, then taken in the GOB's order.
    let p = crate::Phase::start("streets read");
    for batch in gob.order.chunks(256) {
        let got: Vec<_> = batch.par_iter().map(|&tip| streets(&gob, held.as_ref(), &strings, &keys, tip)).collect();
        for (name, pts) in got.into_iter().flatten() {
            let id = *name_id.entry(name.clone()).or_insert_with(|| {
                names.push(name);
                (names.len() - 1) as u32
            });
            ways += 1;
            for (x, y) in pts {
                let mut rec = [0u8; 12];
                rec[0..4].copy_from_slice(&x.to_le_bytes());
                rec[4..8].copy_from_slice(&y.to_le_bytes());
                rec[8..12].copy_from_slice(&id.to_le_bytes());
                files[strip_of(x)].write_all(&rec).unwrap();
                points += 1;
            }
        }
    }
    for f in files {
        // (Not synced: they're read back below, then gone.)
        f.into_inner().unwrap();
    }
    p.done();
    let p = crate::Phase::start("crossings found and written");

    let mut out = BufWriter::with_capacity(1 << 20, std::fs::File::create(out_path).unwrap_or_else(|e| panic!("{out_path}: {e}")));
    let mut crossings = 0u64;
    for s in 0..STRIPS {
        let path = tmp.join(format!("{s}.bin"));
        let mut b = Vec::new();
        std::fs::File::open(&path).unwrap().read_to_end(&mut b).unwrap();
        let rec: Vec<(i32, i32, u32)> = b
            .chunks_exact(12)
            .map(|r| (i32::from_le_bytes(r[0..4].try_into().unwrap()), i32::from_le_bytes(r[4..8].try_into().unwrap()), u32::from_le_bytes(r[8..12].try_into().unwrap())))
            .collect();
        drop(b);
        // By x, then y, then as they came (the GOB's order: a stable sort).
        let mut order: Vec<u32> = (0..rec.len() as u32).collect();
        order.par_sort_by_key(|&i| (rec[i as usize].0, rec[i as usize].1, i));
        let mut i = 0;
        let mut at: Vec<u32> = Vec::new();
        while i < order.len() {
            let (x, y, _) = rec[order[i] as usize];
            at.clear();
            while i < order.len() && rec[order[i] as usize].0 == x && rec[order[i] as usize].1 == y {
                let id = rec[order[i] as usize].2;
                if !at.contains(&id) {
                    at.push(id);
                }
                i += 1;
            }
            if at.len() > 1 {
                write!(out, "{x}\t{y}").unwrap();
                for id in &at {
                    write!(out, "\t{}", names[*id as usize]).unwrap();
                }
                out.write_all(b"\n").unwrap();
                crossings += 1;
            }
        }
        std::fs::remove_file(&path).ok();
    }
    out.flush().unwrap();
    std::fs::remove_dir_all(&tmp).ok();
    p.done();
    println!("{ways} named streets, {points} points, {} names: {crossings} crossings", names.len());
    eprintln!("{:.1} s", t0.elapsed().as_secs_f64());
}
