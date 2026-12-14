// SPDX-License-Identifier: AGPL-3.0-only
// The goblin sidecar build (tools/goblin/build.mjs), in Rust. So far: pass 1,
// the containment grid.
//   goblin-rs pass1 GOB [DUMP]
// DUMP: the grid's points (x, y, key; f64, little-endian), sorted by cell, to
// compare with the JS build's.

mod archive;
mod bytes;
mod geometry;
mod jsmath;
mod mercator;
mod tile;

use archive::Archive;
use geometry::{label_point, point_geometry, r5, way_geometry};
use rayon::prelude::*;
use regex::Regex;
use std::io::Write;
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use tile::{decode_tile, Str, Tags, NODE, RELATION};

fn noise() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^(source|source:.*|.*:source|note|note:.*|fixme|FIXME|created_by|tiger:.*|check_date.*|attribution|import_uuid|nhd:.*|gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*)$").unwrap())
}

/// build.mjs clean: the tags without noise, or None when none are left.
fn clean(tags: &Tags) -> Option<Vec<(Str, Str)>> {
    let out: Vec<(Str, Str)> = tags.iter().filter(|(k, _)| !k.is_empty() && !noise().is_match(k)).cloned().collect();
    if out.is_empty() { None } else { Some(out) }
}

/// The build's tiles: every tile in the pyramid with a chunk, in the walk's order.
fn build_tips(gob: &Archive) -> Vec<u32> {
    gob.all_tips().into_iter().filter(|t| gob.tiles.get(t).is_some_and(|e| e.size > 0)).collect()
}

/// A tile's tagged points and ways: [x, y, key] after each other (build.mjs pointsOf).
fn points_of(gob: &Archive, strings: &[Str], tip: u32) -> Vec<f64> {
    let info = gob.info[&tip];
    let tile = decode_tile(gob.tile_bytes(tip).unwrap(), strings, &info.bounds).unwrap();
    let mut out = Vec::new();
    for i in 0..tile.count() {
        let t = tile.type_of(i);
        if t == RELATION {
            continue;
        }
        let Some(tags) = &tile.tags[i] else { continue };
        if clean(tags).is_none() {
            continue;
        }
        let p = if t == NODE {
            let Some((x, y)) = tile.node_xy(i) else { continue };
            match point_geometry(x as f64, y as f64) {
                geometry::Geom::Point(p) => [r5(p[0]), r5(p[1])],
                _ => unreachable!(),
            }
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

const CELL: f64 = 1e-3;
fn cell_key(x: f64, y: f64) -> f64 {
    (x / CELL).floor() * 1e6 + (y / CELL).floor()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 || args[1] != "pass1" {
        eprintln!("usage: goblin-rs pass1 GOB [DUMP]");
        std::process::exit(2);
    }
    let t0 = Instant::now();
    let gob = Archive::open(&args[2]).unwrap_or_else(|e| panic!("{e}"));
    let strings: Vec<Str> = gob.meta.strings.iter().map(|s| Str::from(s.as_str())).collect();
    let tips = build_tips(&gob);
    let bytes: u64 = tips.iter().map(|t| gob.tiles[t].size as u64).sum();
    println!("{} tiles, {:.1} MB of GOB", tips.len(), bytes as f64 / 1e6);

    // Each tile's, in the tiles' order (however many threads read them).
    let strings = Arc::new(strings);
    let parts: Vec<Vec<f64>> = tips.par_iter().map(|&tip| points_of(&gob, &strings, tip)).collect();
    let np: usize = parts.iter().map(|a| a.len() / 3).sum();
    let (mut px, mut py, mut pk) = (Vec::with_capacity(np), Vec::with_capacity(np), Vec::with_capacity(np));
    for a in &parts {
        for c in a.chunks_exact(3) {
            px.push(c[0]);
            py.push(c[1]);
            pk.push(c[2]);
        }
    }
    drop(parts);
    let t1 = t0.elapsed();
    // Sorted by cell (stably, as the JS's sort).
    let cells: Vec<f64> = (0..np).map(|i| cell_key(px[i], py[i])).collect();
    let mut order: Vec<u32> = (0..np as u32).collect();
    order.par_sort_by(|&a, &b| cells[a as usize].partial_cmp(&cells[b as usize]).unwrap());
    let sx: Vec<f64> = order.iter().map(|&j| px[j as usize]).collect();
    let sy: Vec<f64> = order.iter().map(|&j| py[j as usize]).collect();
    let sk: Vec<f64> = order.iter().map(|&j| pk[j as usize]).collect();
    let sc: Vec<f64> = order.iter().map(|&j| cells[j as usize]).collect();
    let ncells = (0..np).filter(|&i| i == 0 || sc[i] != sc[i - 1]).count();
    println!("{np} tagged points and ways, {ncells} cells");
    eprintln!("read {:.1} s, sorted {:.1} s, {} threads", t1.as_secs_f64(), t0.elapsed().as_secs_f64(), rayon::current_num_threads());
    if let Some(path) = args.get(3) {
        let mut f = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
        for i in 0..np {
            for v in [sx[i], sy[i], sk[i]] {
                f.write_all(&v.to_le_bytes()).unwrap();
            }
        }
    }
}
