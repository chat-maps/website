// SPDX-License-Identifier: AGPL-3.0-only
// The goblin sidecar build (tools/goblin/build.mjs), in Rust: the same files,
// to the byte, from a local GOB.
//   [EXTENT=w,s,e,n] [EXTRA=n] [JOBS=n] goblin-rs GOB IDS.json[,IDS2.json…] OUTDIR
//   goblin-rs pass1 GOB [DUMP]   (the containment grid only; DUMP: its points)
// Options as build.mjs's: CONTAINERS=all, OVERVIEW=0, TOL_O, MIN_O, LIMIT,
// TILE_CACHE (decoded tiles kept, shared by the threads; default 64).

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
mod records;
mod themed;
mod themes;
mod tile;
mod tileids;

use archive::Archive;
use build::{Ctx, Grid, Stats};
use geometry::{label_point, point_geometry, r5, way_geometry, Geom};
use rayon::prelude::*;
use regex::Regex;
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::OnceLock;
use std::time::Instant;
use tile::{decode_tile, Str, NODE, RELATION};

fn noise() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^(source|source:.*|.*:source|note|note:.*|fixme|FIXME|created_by|tiger:.*|check_date.*|attribution|import_uuid|nhd:.*|gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*)$").unwrap())
}

/// build.mjs clean: the tags without noise, or None when none are left.
fn clean(tags: &tile::Tags) -> Option<build::Tags> {
    let out: build::Tags = tags.iter().filter(|(k, _)| !k.is_empty() && !noise().is_match(k)).cloned().collect();
    if out.is_empty() { None } else { Some(out) }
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

const CELL: f64 = 1e-3;
fn cell_key(x: f64, y: f64) -> f64 {
    (x / CELL).floor() * 1e6 + (y / CELL).floor()
}

/// Pass 1: every tagged point and way, sorted by ~100 m cell.
fn pass1(gob: &Archive, tips: &[u32]) -> Grid {
    let strings: Vec<Str> = gob.meta.strings.iter().map(|s| Str::from(s.as_str())).collect();
    let parts: Vec<Vec<f64>> = tips.par_iter().map(|&tip| points_of(gob, &strings, tip)).collect();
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
    let cells: Vec<f64> = (0..np).map(|i| cell_key(px[i], py[i])).collect();
    let mut order: Vec<u32> = (0..np as u32).collect();
    // (Stable, as JS's sort.)
    order.par_sort_by(|&a, &b| cells[a as usize].partial_cmp(&cells[b as usize]).unwrap());
    let sx: Vec<f64> = order.iter().map(|&j| px[j as usize]).collect();
    let sy: Vec<f64> = order.iter().map(|&j| py[j as usize]).collect();
    let sk: Vec<f64> = order.iter().map(|&j| pk[j as usize]).collect();
    let sc: Vec<f64> = order.iter().map(|&j| cells[j as usize]).collect();
    let (mut cell_keys, mut cell_from) = (Vec::new(), Vec::new());
    for i in 0..np {
        if i == 0 || sc[i] != sc[i - 1] {
            cell_keys.push(sc[i]);
            cell_from.push(i as u32);
        }
    }
    Grid { sx, sy, sk, sc, cell_keys, cell_from }
}

/// The tiles' ID schemes (tools/gob-lite/tileids.mjs), as index.json names them.
const SCHEME_OMT: &str = "openmaptiles: osm id * 10 + (1 node, 2 way, 3 relation, 0 merged way)";
const SCHEME_PM: &str = "protomaps: (1 node, 2 way, 3 relation) * 2^44 + osm id";

fn load_ids(paths: &str) -> (u64, &'static str, [Vec<u64>; 3]) {
    let mut sets: [Vec<u64>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    let mut zoom = 0;
    let mut scheme: Option<&'static str> = None;
    for p in paths.split(',') {
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{p}: {e}"))).unwrap();
        zoom = v["zoom"].as_u64().unwrap_or(0);
        let this = if v["scheme"].as_str() == Some("protomaps") { SCHEME_PM } else { SCHEME_OMT };
        if scheme.is_some_and(|s| s != this) {
            panic!("{p}: its tiles' IDs are in another scheme than the others'");
        }
        scheme = Some(this);
        for (k, set) in ["node", "way", "relation"].iter().zip(sets.iter_mut()) {
            set.extend(v[*k].as_array().unwrap().iter().map(|x| x.as_f64().unwrap() as u64));
        }
    }
    for s in sets.iter_mut() {
        s.sort_unstable();
        s.dedup();
    }
    (zoom, scheme.unwrap_or(SCHEME_OMT), sets)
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
    if (args.len() == 4 || args.len() == 5) && args[1] == "tileids" {
        tileids::run(&args[2], &args[3], args.get(4).map_or(14, |z| z.parse().unwrap()));
        return;
    }
    if args.len() == 4 && args[1] == "themed" {
        themed::run(&args[2], &args[3]);
        return;
    }
    if args.len() >= 3 && args[1] == "pass1" {
        let gob = Archive::open(&args[2]).unwrap_or_else(|e| panic!("{e}"));
        let tips = build_tips(&gob);
        let g = pass1(&gob, &tips);
        println!("{} tagged points and ways, {} cells", g.sx.len(), g.cell_keys.len());
        if let Some(path) = args.get(3) {
            let mut f = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
            for i in 0..g.sx.len() {
                for v in [g.sx[i], g.sy[i], g.sk[i]] {
                    f.write_all(&v.to_le_bytes()).unwrap();
                }
            }
        }
        return;
    }
    if args.len() != 4 {
        eprintln!("usage: goblin-rs GOB IDS.json[,IDS2.json…] OUTDIR  (or: goblin-rs themed SIDECAR_DIR OUTDIR, or: goblin-rs pass1 GOB [DUMP])");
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
    let (ids_zoom, ids_scheme, in_tiles) = load_ids(ids_path);
    let grid = pass1(&gob, &tips);
    println!("{} tagged points and ways, {} cells", grid.sx.len(), grid.cell_keys.len());
    let t1 = t0.elapsed();

    let ov = build_overview();
    let extra_max = if extra_set { env_num("EXTRA", f64::INFINITY) as usize } else { usize::MAX };
    let cache_size = env_num("TILE_CACHE", 64.0) as usize;
    let ctx = Ctx::new(&gob, in_tiles, grid, ov, std::env::var("CONTAINERS").is_ok_and(|v| v == "all"), &tips, extra_max, cache_size);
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
    idx.push_str(",\"scheme\":");
    json::string(&mut idx, ids_scheme);
    idx.push('}');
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
    let extra = ctx.extra.lock().unwrap().len();
    println!(
        "{{\"containers\":{},\"features\":{},\"inTiles\":{},\"buildings\":{},\"kept\":{},\"bytes\":{},\"relKept\":{},\"extraTiles\":{},\"relIncomplete\":{},\"relNoShape\":{}}}",
        stats.containers.load(Ordering::Relaxed),
        stats.features.load(Ordering::Relaxed),
        stats.in_tiles.load(Ordering::Relaxed),
        stats.buildings.load(Ordering::Relaxed),
        stats.kept.load(Ordering::Relaxed),
        stats.bytes.load(Ordering::Relaxed),
        ctx.rel_kept(),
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
    eprintln!("pass 1 {:.1} s, all {:.1} s, {jobs} threads", t1.as_secs_f64(), t0.elapsed().as_secs_f64());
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
