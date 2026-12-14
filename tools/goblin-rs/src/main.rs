// SPDX-License-Identifier: AGPL-3.0-only
// The goblin sidecar build (tools/goblin/build.mjs), in Rust: the same files,
// to the byte, from a local GOB.
//   [EXTENT=w,s,e,n] [EXTRA=n] [JOBS=n] goblin-rs GOB IDS.json[,IDS2.json…] OUTDIR
//   goblin-rs points GOB   (the containment check's points: any outside every tile of theirs?)
//   goblin-rs predict-ids GOB OUT.json [w,s,e,n…]   (IDS.json from the GOB: predict.rs)
// Options as build.mjs's: CONTAINERS=all, OVERVIEW=0, TOL_O, MIN_O, LIMIT,
// TILE_CACHE (decoded tiles kept, shared by the threads; default 64), POINT_CACHE_MB
// (tiles' tagged points kept for the containment check, in MB; default 1024).

mod archive;
mod area;
mod build;
mod bytes;
mod codec;
mod geometry;
mod gzip;
mod jsmath;
mod json;
mod keys;
mod lossy;
mod mercator;
mod omt;
mod planar;
mod points;
mod predict;
mod records;
mod square;
mod themed;
mod themes;
mod tile;

use archive::Archive;
use build::{Ctx, Stats};
use geometry::r5;
use rayon::prelude::*;
use regex::Regex;
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::OnceLock;
use std::time::Instant;
use tile::{decode_tile, Str};

fn noise() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^(source|source:.*|.*:source|note|note:.*|fixme|FIXME|created_by|tiger:.*|check_date.*|attribution|import_uuid|nhd:.*|gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*)$").unwrap())
}

/// build.mjs clean: the tags without noise, or None when none are left.
fn clean(tags: &tile::Tags) -> Option<build::Tags> {
    let out: build::Tags = tags.iter().filter(|(k, _)| !k.is_empty() && !noise().is_match(k)).cloned().collect();
    if out.is_empty() { None } else { Some(out) }
}

/// Any tags left once cleaned?
fn tagged(tags: &tile::Tags) -> bool {
    tags.iter().any(|(k, _)| !k.is_empty() && !noise().is_match(k))
}

fn env_num(k: &str, default: f64) -> f64 {
    match std::env::var(k) {
        Ok(v) if !v.is_empty() => v.trim().parse().unwrap_or(f64::NAN),
        _ => default,
    }
}

/// The build's tiles: every tile in the pyramid with a chunk, in the walk's order.
fn build_tips(gob: &Archive) -> Vec<u32> {
    let limit = env_num("LIMIT", f64::INFINITY);
    let mut tips: Vec<u32> = gob.all_tips().into_iter().filter(|t| gob.tiles.get(t).is_some_and(|e| e.size > 0)).collect();
    if limit.is_finite() {
        tips.truncate(limit as usize);
    }
    tips
}

fn load_ids(paths: &str) -> (u64, [Vec<u64>; 3]) {
    let mut sets: [Vec<u64>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    let mut zoom = 0;
    for p in paths.split(',') {
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{p}: {e}"))).unwrap();
        zoom = v["zoom"].as_u64().unwrap_or(0);
        for (k, set) in ["node", "way", "relation"].iter().zip(sets.iter_mut()) {
            set.extend(v[*k].as_array().unwrap().iter().map(|x| x.as_f64().unwrap() as u64));
        }
    }
    for s in sets.iter_mut() {
        s.sort_unstable();
        s.dedup();
    }
    (zoom, sets)
}

/// A JS Date's JSON (ISO 8601, UTC, milliseconds).
fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    // (Howard Hinnant's civil_from_days.)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 4 && args[1] == "predict-ids" {
        predict::run(&args[2..]);
        return;
    }
    if args.len() == 4 && args[1] == "themed" {
        themed::run(&args[2], &args[3]);
        return;
    }
    if args.len() == 3 && args[1] == "points" {
        check_points(&args[2]);
        return;
    }
    if args.len() != 4 {
        eprintln!("usage: goblin-rs GOB IDS.json[,IDS2.json…] OUTDIR  (or: goblin-rs themed SIDECAR_DIR OUTDIR, or: goblin-rs points GOB, or: goblin-rs predict-ids GOB OUT.json [w,s,e,n…])");
        std::process::exit(2);
    }
    if std::env::var("ONLY").is_ok() {
        eprintln!("goblin-rs: ONLY (a URL GOB's box) isn't supported: give a local GOB");
        std::process::exit(2);
    }
    let (gob_path, ids_path, out_dir) = (&args[1], &args[2], &args[3]);
    let extra_set = std::env::var("EXTRA").is_ok_and(|v| !v.is_empty());
    let jobs = match std::env::var("JOBS") {
        Ok(v) if !v.is_empty() => v.parse::<usize>().unwrap_or(1).max(1),
        _ if extra_set => 1,
        _ => std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
    };
    rayon::ThreadPoolBuilder::new().num_threads(jobs).build_global().unwrap();
    let t0 = Instant::now();
    let gob = Archive::open(gob_path).unwrap_or_else(|e| panic!("{e}"));
    let tips = build_tips(&gob);
    let gob_bytes: u64 = tips.iter().map(|t| gob.tiles[t].size as u64).sum();
    println!("{} tiles, {:.1} MB of GOB", tips.len(), gob_bytes as f64 / 1e6);
    std::fs::create_dir_all(format!("{out_dir}/tiles")).unwrap();
    if jobs > 1 {
        println!("{jobs} threads");
    }
    let (ids_zoom, in_tiles) = load_ids(ids_path);
    let point_mb = env_num("POINT_CACHE_MB", 1024.0);
    let points = points::PointCache::new((point_mb.max(0.0) * 1e6) as u64);

    let ov = build_overview();
    let extra_max = if extra_set { env_num("EXTRA", f64::INFINITY) as usize } else { usize::MAX };
    let cache_size = env_num("TILE_CACHE", 64.0) as usize;
    let ctx = Ctx::new(&gob, in_tiles, points, tagged, ov, std::env::var("CONTAINERS").is_ok_and(|v| v == "all"), &tips, extra_max, cache_size);
    let stats = Stats::default();
    let zstd_level = 3;
    let n_tips = tips.len();
    let index: Vec<String> = tips
        .par_iter()
        .map(|&tip| {
            let (json, count) = build::tile_records(&ctx, &stats, tip, &clean);
            let gz = zstd_as_node(json.as_bytes(), zstd_level);
            std::fs::write(format!("{out_dir}/tiles/{tip}.json.zst"), &gz).unwrap();
            stats.bytes.fetch_add(gz.len() as u64, Ordering::Relaxed);
            let info = gob.info[&tip];
            let mut e = String::from("{\"tip\":");
            json::int(&mut e, tip as u64);
            e.push_str(",\"zoom\":");
            json::int(&mut e, info.zoom as u64);
            e.push_str(",\"bbox\":[");
            for (n, v) in mercator::bbox_from_box(&info.bounds).iter().enumerate() {
                if n > 0 {
                    e.push(',');
                }
                json::num(&mut e, r5(*v));
            }
            e.push_str("],\"bytes\":");
            json::int(&mut e, gz.len() as u64);
            e.push_str(",\"features\":");
            json::int(&mut e, count as u64);
            e.push('}');
            let done = stats.done.fetch_add(1, Ordering::Relaxed) + 1;
            if done % 50 == 0 {
                println!("{done}/{n_tips} tiles, {:.0} MB so far", stats.bytes.load(Ordering::Relaxed) as f64 / 1e6);
            }
            e
        })
        .collect();

    let h = &gob.header;
    let mut idx = String::from("{\"format\":\"goblin-0\",\"tileExt\":\"json.zst\",\"source\":{\"guid\":");
    json::string(&mut idx, &h.guid);
    idx.push_str(",\"revision\":");
    json::int(&mut idx, h.revision as u64);
    idx.push_str(",\"timestamp\":");
    json::string(&mut idx, &iso(h.timestamp));
    idx.push_str("},\"tileIds\":{\"zoom\":");
    json::int(&mut idx, ids_zoom);
    idx.push_str(",\"scheme\":\"openmaptiles: osm id * 10 + (1 node, 2 way, 3 relation, 0 merged way)\"}");
    if let Ok(ext) = std::env::var("EXTENT") {
        if !ext.is_empty() {
            idx.push_str(",\"extent\":[");
            for (n, v) in ext.split(',').enumerate() {
                if n > 0 {
                    idx.push(',');
                }
                json::num(&mut idx, v.trim().parse().unwrap_or(f64::NAN));
            }
            idx.push(']');
        }
    }
    idx.push_str(",\"tiles\":[");
    idx.push_str(&index.join(","));
    idx.push_str("]}");
    std::fs::write(format!("{out_dir}/index.json"), idx).unwrap();

    let mut worst: Vec<build::Incomplete> = ctx.incomplete.lock().unwrap().values().cloned().collect();
    worst.sort_by(|a, b| b.km.partial_cmp(&a.km).unwrap().then(a.id.cmp(&b.id)));
    std::fs::write(format!("{out_dir}/incomplete.json"), incomplete_json(&worst)).unwrap();
    let no_shape = worst.iter().filter(|r| !r.shape).count();
    let rel_square = ctx.rel_square();
    let extra = ctx.extra.lock().unwrap().len();
    println!(
        "{{\"containers\":{},\"features\":{},\"inTiles\":{},\"buildings\":{},\"kept\":{},\"bytes\":{},\"relKept\":{},\"square\":{},\"squareTried\":{},\"relSquare\":{},\"relSquareTried\":{},\"relJoined\":{},\"extraTiles\":{},\"relIncomplete\":{},\"relNoShape\":{}}}",
        stats.containers.load(Ordering::Relaxed),
        stats.features.load(Ordering::Relaxed),
        stats.in_tiles.load(Ordering::Relaxed),
        stats.buildings.load(Ordering::Relaxed),
        stats.kept.load(Ordering::Relaxed),
        stats.bytes.load(Ordering::Relaxed),
        ctx.rel_kept(),
        stats.square.load(Ordering::Relaxed),
        stats.square_tried.load(Ordering::Relaxed),
        rel_square[0],
        rel_square[1],
        rel_square[2],
        extra,
        worst.len(),
        no_shape
    );
    if !worst.is_empty() {
        let reached = if extra_set && extra >= extra_max { format!(" (EXTRA={extra_max} tiles reached)") } else { String::new() };
        println!("{} relations lack members{reached}; the biggest (all in {out_dir}/incomplete.json):", worst.len());
        for r in worst.iter().take(10) {
            let mut why = Vec::new();
            if r.clipped {
                why.push("tiles not read".to_string());
            }
            if r.missing > 0 {
                why.push(format!("{} members missing", r.missing));
            }
            if !r.shape {
                why.push("no shape".to_string());
            }
            println!("  relation/{} {} ({}), {} km across: {}", r.id, r.name, r.tag, r.km, why.join(", "));
        }
    }
    let st = &ctx.points.stats;
    let ld = |a: &std::sync::atomic::AtomicU64| a.load(Ordering::Relaxed);
    let (entries, held) = ctx.points.len();
    eprintln!(
        "containment: {} checks, {} reading other tiles; {:.1} s in all, {:.1} s in those (thread time); points of {} tiles made in {:.1} s",
        ld(&st.checks),
        ld(&st.checks_beyond),
        ld(&st.check_ns) as f64 / 1e9,
        ld(&st.check_beyond_ns) as f64 / 1e9,
        ld(&st.misses),
        ld(&st.built_ns) as f64 / 1e9
    );
    eprintln!(
        "point cache ({point_mb} MB): {} hits, {} misses, {} evicted, {:.0} MB at most, {entries} tiles ({:.0} MB) at the end",
        ld(&st.hits),
        ld(&st.misses),
        ld(&st.evictions),
        ld(&st.peak_bytes) as f64 / 1e6,
        held as f64 / 1e6
    );
    eprintln!("all {:.1} s, {jobs} threads", t0.elapsed().as_secs_f64());
}

/// The containment check's points, each tile's (points_of), against the tiles
/// it is in: how many are outside every tile that holds their feature, and how far.
/// (is_container looks in the tiles that meet an area's box, PAD wider.)
fn check_points(path: &str) {
    let gob = Archive::open(path).unwrap_or_else(|e| panic!("{e}"));
    let tips = build_tips(&gob);
    let strings: Vec<Str> = gob.meta.strings.iter().map(|s| Str::from(s.as_str())).collect();
    // How far (in degrees, the most of either axis) each of a tile's points is outside it.
    let scan = |tip: u32| -> Vec<(f64, f64, f64, f64)> {
        let info = gob.info[&tip];
        let tile = decode_tile(gob.tile_bytes(tip).unwrap(), &strings, &info.bounds).unwrap();
        let [w, s, e, n] = mercator::bbox_from_box(&info.bounds);
        let pts = points::points_of(&tile, &tagged);
        pts.chunks_exact(3).map(|c| (c[2], (w - c[0]).max(c[0] - e).max(s - c[1]).max(c[1] - n).max(0.0), c[0], c[1])).collect()
    };
    let parts: Vec<(usize, Vec<(f64, f64, f64, f64)>)> = tips
        .par_iter()
        .map(|&tip| {
            let all = scan(tip);
            (all.len(), all.into_iter().filter(|p| p.1 > 0.0).collect())
        })
        .collect();
    let total: usize = parts.iter().map(|p| p.0).sum();
    let mut out: std::collections::HashMap<u64, (f64, f64, f64)> = std::collections::HashMap::new();
    for (_, v) in &parts {
        for &(k, d, x, y) in v {
            let e = out.entry(k as u64).or_insert((d, x, y));
            if d < e.0 {
                *e = (d, x, y);
            }
        }
    }
    let n_out: usize = parts.iter().map(|p| p.1.len()).sum();
    drop(parts);
    // Those with another copy, in a tile they are in.
    let inside: Vec<u64> = tips.par_iter().flat_map_iter(|&tip| scan(tip).into_iter().filter(|p| p.1 == 0.0 && out.contains_key(&(p.0 as u64))).map(|p| p.0 as u64)).collect();
    for k in inside {
        out.remove(&k);
    }
    println!("{total} tagged points and ways in {} tiles; {n_out} outside the tile they came from", tips.len());
    let mut far: Vec<(u64, (f64, f64, f64))> = out.into_iter().collect();
    far.sort_by(|a, b| b.1 .0.partial_cmp(&a.1 .0).unwrap().then(a.0.cmp(&b.0)));
    // Where the GOB has a tile (its deepest there, with a chunk): an extract's
    // features run past its tiles, their label points too.
    let held = |x: f64, y: f64| {
        let mut deepest = (0, true);
        archive::walk_tile_index(&gob.meta.tile_index, gob.meta.zoom_levels, &points::gob_box([x, y, x, y], 0.0), &mut |t| {
            if t.zoom >= deepest.0 {
                deepest = (t.zoom, gob.tiles.get(&t.tip).is_some_and(|e| e.size > 0));
            }
        });
        deepest.1
    };
    let (ins, outs): (Vec<&(u64, (f64, f64, f64))>, Vec<_>) = far.iter().partition(|f| held(f.1 .1, f.1 .2));
    println!("{} outside every tile that holds them: {} where the GOB has tiles, {} where it has none", far.len(), ins.len(), outs.len());
    for (what, set) in [("where it has tiles", &ins), ("where it has none", &outs)] {
        println!(" {what}:");
        for lim in [1e-7, 1e-6, 5e-6, 1e-5, points::PAD, 1e-4, 1e-3] {
            println!("  more than {lim:e}°: {}", set.iter().filter(|f| f.1 .0 > lim).count());
        }
        for (k, (d, x, y)) in set.iter().take(8) {
            let ty = ["node", "way"][(k / 1_000_000_000_000_000) as usize];
            println!("  {ty}/{} at {x},{y}: {d:e}° out", k % 1_000_000_000_000_000);
        }
    }
}

/// zstd as Node's zlib.zstdCompressSync writes it: streamed, its size pledged (the same bytes).
fn zstd_as_node(raw: &[u8], level: i32) -> Vec<u8> {
    let mut e = zstd::stream::Encoder::new(Vec::new(), level).unwrap();
    e.set_pledged_src_size(Some(raw.len() as u64)).unwrap();
    e.include_contentsize(true).unwrap();
    e.write_all(raw).unwrap();
    e.finish().unwrap()
}

fn build_overview() -> lossy::Overview {
    lossy::Overview { on: std::env::var("OVERVIEW").map_or(true, |v| v != "0"), tol: env_num("TOL_O", 2.6e-4), min: env_num("MIN_O", 4e-4) }
}

/// JSON.stringify(worst, null, 1).
fn incomplete_json(worst: &[build::Incomplete]) -> String {
    if worst.is_empty() {
        return "[]".into();
    }
    let mut s = String::from("[\n");
    for (n, r) in worst.iter().enumerate() {
        s.push_str(" {\n  \"id\": ");
        json::int(&mut s, r.id);
        s.push_str(",\n  \"name\": ");
        json::string(&mut s, &r.name);
        s.push_str(",\n  \"tag\": ");
        json::string(&mut s, &r.tag);
        s.push_str(",\n  \"missing\": ");
        json::int(&mut s, r.missing as u64);
        s.push_str(",\n  \"clipped\": ");
        s.push_str(if r.clipped { "true" } else { "false" });
        s.push_str(",\n  \"shape\": ");
        s.push_str(if r.shape { "true" } else { "false" });
        s.push_str(",\n  \"km\": ");
        json::num(&mut s, r.km);
        s.push_str("\n }");
        if n + 1 < worst.len() {
            s.push(',');
        }
        s.push('\n');
    }
    s.push(']');
    s
}
