// SPDX-License-Identifier: AGPL-3.0-only
// The goblin sidecar build, from a local GOB: one file of records per GOB tile (binary,
// recbin.rs; zstd), for goblin-rs themed, plus index.json. A tagged feature that the
// basemap's vector tiles carry (by OSM ID, IDS: predict-ids') keeps only a label point and
// bbox, to be highlighted from the tiles by ID; anything else keeps its geometry, rounded to
// ~1 m and simplified to ~5 m. So do buildings, but a plain one: that keeps a point inside
// it, to be drawn from the tiles' polygon under it (tilepoint.rs). A building's ring whose
// corners are all right angles keeps them as such, its walls to 0.5 m (square.rs: its `sq`).
// Relations keep their members as IDs. A lake in IDS.json's waterFrom keeps that zoom (wz);
// a wood, wetland or stream the tiles have by ID keeps no coarse outline (#234), but its area
// (ca) or a stream its length (cl). Relations whose shapes lack members are listed, biggest
// first, in OUTDIR/incomplete.json. Other goblin-rs commands: themed, kinds, columns,
// names, crossings, ids-bin, probe (below). IDS "none": nothing is drawn from the basemap,
// so every feature keeps its shape, plain buildings too (#608).
//   [EXTENT=w,s,e,n] [EXTRA=n] [JOBS=n] goblin-rs GOB IDS.json[,IDS2.json…]|none OUTDIR
//   goblin-rs points GOB   (the containment check's points: any outside every tile of theirs?)
//   goblin-rs predict-ids GOB OUT.json [w,s,e,n…]   (IDS.json from the GOB: predict.rs)
// Options: CONTAINERS=all, OVERVIEW=0, TOL_O, MIN_O, LIMIT, TIPS, JUNCTIONS=0;
// TILE_CACHE_MB (decoded tiles kept, shared by the threads, in MB; default 2048), POINT_CACHE_MB (tiles' tagged points kept
// for the containment check, in MB; default 1024), REL_CACHE_MB (relations' shapes kept,
// for the tiles they're in, in MB; default 512), EXPORT_CACHE_MB (tiles' export tables, for
// relations' members' IDs without decoding their tiles again, in MB; default 512),
// MEMBER_CACHE_MB (tiles' exported ways' coordinates, nodes' positions and routes' names,
// and their exported relations' members, #317's last decodes, for relations' shapes and @route without decoding their tiles again, in MB; default 1024:
// France's all fit, 811 MB, its build 10% faster than at 512).
// PRE=0: the low-zoom tiles without their relations' members found first (build::Pre, #809);
// PRE_REFS: their batches' size, in their own foreign refs (default 10M).
// The tiles are built in the order of where they are (hilbert_order), so the threads
// work on neighbours and share the tiles they read; the files are the same in any order.
//
// Timing: any discrete part of a command that could take more than 5 s on the planet logs
// its own time when it ends (Phase below, or a progress line with its clock), so a build's
// record says where a slow step's time went without a rerun.

mod archive;
mod bench;
mod area;
mod build;
mod cellparts;
mod bytes;
mod codec;
mod columns;
mod crossings;
mod geometry;
mod gzip;
mod hashes;
mod idsbin;
mod jsmath;
mod json;
mod kinds;
mod keys;
mod lossy;
mod mercator;
mod names;
mod omt;
mod packparts;
mod planar;
mod points;
mod predict;
mod recbin;
mod relindex;
mod tagindex;
mod records;
mod simplify;
mod square;
mod qrank;
mod themed;
mod themes;
mod tile;
mod junctions;
mod tiledec;
mod tilepoint;

use archive::Archive;
use build::{Ctx, Stats};
use geometry::r5;
use rayon::prelude::*;
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;
use tile::{decode_tile, Str};

/// build.mjs NOISE: tags that say nothing about a feature (geodesk:*: GeoDesk's, on untagged nodes).
/// As the regex ^(source|source:.*|.*:source|created_by|tiger:.*|attribution|import_uuid|nhd:.*|
/// gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*|geodesk:.*)$,
/// without one (it was ~2% of a build): its `.` is any character but a newline. (check_date*,
/// fixme, FIXME, note and note:* are kept, for QA queries: +0.4% on Belgium's packs, #679.)
fn is_noise(k: &str) -> bool {
    const EXACT: [&str; 4] = ["source", "created_by", "attribution", "import_uuid"];
    const PREFIX: [&str; 12] = ["source:", "tiger:", "nhd:", "gnis:", "canvec:", "geobase:", "lacounty:", "yh:", "osak:", "ref:bag", "massgis:", "geodesk:"];
    if EXACT.contains(&k) {
        return true;
    }
    if PREFIX.iter().any(|p| k.strip_prefix(p).is_some_and(|rest| !rest.contains('\n'))) {
        return true;
    }
    k.strip_suffix(":source").is_some_and(|rest| !rest.contains('\n'))
}

#[cfg(test)]
fn noise() -> &'static regex::Regex {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"^(source|source:.*|.*:source|created_by|tiger:.*|attribution|import_uuid|nhd:.*|gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*|geodesk:.*)$").unwrap())
}

/// build.mjs clean: the tags without noise, or None when none are left.
fn clean(tags: &tile::Tags) -> Option<build::Tags> {
    let out: build::Tags = tags.iter().filter(|(k, _)| !k.is_empty() && !is_noise(k)).cloned().collect();
    if out.is_empty() { None } else { Some(out) }
}

/// Any tags left once cleaned?
fn tagged(tags: &tile::Tags) -> bool {
    tags.iter().any(|(k, _)| !k.is_empty() && !is_noise(k))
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
    // (TIPS=a,b,…: only those, to try a build on a few tiles of a sparse copy of a GOB.)
    if let Ok(only) = std::env::var("TIPS") {
        let only: std::collections::HashSet<u32> = only.split(',').filter_map(|t| t.trim().parse().ok()).collect();
        tips.retain(|t| only.contains(t));
    }
    if limit.is_finite() {
        tips.truncate(limit as usize);
    }
    tips
}

/// A point's distance along a Hilbert curve over 2^16 × 2^16 cells.
pub(crate) fn hilbert(mut x: u32, mut y: u32) -> u64 {
    const N: u32 = 1 << 16;
    let mut d = 0u64;
    let mut s = N / 2;
    while s > 0 {
        let rx = (x & s != 0) as u32;
        let ry = (y & s != 0) as u32;
        d += s as u64 * s as u64 * ((3 * rx) ^ ry) as u64;
        if ry == 0 {
            if rx == 1 {
                x = N - 1 - x;
                y = N - 1 - y;
            }
            std::mem::swap(&mut x, &mut y);
        }
        s /= 2;
    }
    d
}

/// A part of a command, timed: `let p = Phase::start("streets read"); ...; p.done();`
/// prints "streets read: 12.3 s" (the 5 s rule, above).
pub(crate) struct Phase(String, std::time::Instant);
impl Phase {
    pub(crate) fn start(name: impl Into<String>) -> Phase {
        Phase(name.into(), std::time::Instant::now())
    }
    pub(crate) fn done(self) {
        println!("{}: {:.1} s", self.0, self.1.elapsed().as_secs_f64());
    }
}

/// Seconds as h:mm:ss.
pub(crate) fn clock(secs: f64) -> String {
    let s = secs as u64;
    format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

/// Tiles this deep or less are built first: they are few, but hold the relations that
/// span the world, the slowest to build (on Ontario, its 27 tiles of zoom 0 to 6
/// finished a minute after the rest, a thread or two at work).
const LOW_ZOOM: u32 = 6;

/// The order to build the tiles in: by their centres along a Hilbert curve, so that
/// tiles built at once (and so the tiles they read) are near each other; the low-zoom
/// ones first. (Positions in `tips`.)
fn hilbert_order(gob: &Archive, tips: &[u32]) -> Vec<usize> {
    let key = |tip: u32| {
        let info = &gob.info[&tip];
        let b = info.bounds;
        let cell = |lo: i64, hi: i64| (((lo + hi) / 2 + (1i64 << 31)).clamp(0, (1i64 << 32) - 1) >> 16) as u32;
        (info.zoom > LOW_ZOOM, hilbert(cell(b.min_x, b.max_x), cell(b.min_y, b.max_y)))
    };
    let mut order: Vec<((bool, u64), usize)> = tips.iter().enumerate().map(|(i, &t)| (key(t), i)).collect();
    order.sort_unstable();
    order.into_iter().map(|(_, i)| i).collect()
}

/// IDS.json (or several, together) as IDS.bin (idsbin.rs).
fn ids_bin(paths: &str, out: &str) {
    let (zoom, build_text, sets, water) = load_id_lists(paths);
    let f = std::fs::File::create(out).unwrap_or_else(|e| panic!("{out}: {e}"));
    write_ids_bin(std::io::BufWriter::new(f), zoom, &build_text, &sets, &water).unwrap_or_else(|e| panic!("{out}: {e}"));
    println!("{} nodes, {} ways, {} relations; lakes: {} ways, {} relations", sets[0].len(), sets[1].len(), sets[2].len(), water[1].len(), water[2].len());
}

fn write_ids_bin<W: std::io::Write>(w: W, zoom: u64, build_text: &str, sets: &[Vec<u64>; 3], water: &build::Water) -> std::io::Result<W> {
    let mut o = idsbin::Out::new(w, zoom, build_text)?;
    for s in sets {
        o.list(s.len() as u64)?;
        for &id in s {
            o.id(id)?;
        }
    }
    for v in water {
        o.list(v.len() as u64)?;
        for &(id, z) in v {
            o.id(id)?;
            o.zoom(z)?;
        }
    }
    o.finish()
}

/// The IDs in the basemap's tiles, as the build's sets (load_id_lists'). One IDS.bin goes
/// straight into them, with no list of 8-byte IDs first (the planet's: 2 GB and more).
fn load_ids(paths: &str) -> (u64, [build::IdSet; 3], build::Water) {
    if paths == "none" {
        return (0, Default::default(), build::Water::default());
    }
    if !paths.contains(',') && idsbin::is_bin(paths) {
        let mut sets: [build::IdSet; 3] = Default::default();
        let mut water = build::Water::default();
        let (zoom, _) = idsbin::read(paths, |t, id| sets[t].push(id), &mut water);
        for s in sets.iter_mut() {
            s.shrink();
        }
        return (zoom, sets, water);
    }
    let (zoom, _, lists, water) = load_id_lists(paths);
    (zoom, lists.map(|v| build::IdSet::from_sorted(&v)), water)
}

/// The IDs in the basemap's tiles (predict-ids' or tileids.mjs's files, IDS.json or IDS.bin,
/// comma-separated), sorted: their zoom and build, and nodes, ways and relations; and their
/// waterFrom, lakes' zooms by type, sorted by ID (the higher, if two files differ). JSON is
/// read as a stream, straight into the arrays: for the planet the files are GBs, and a JSON
/// tree of them many times that.
fn load_id_lists(paths: &str) -> (u64, String, [Vec<u64>; 3], build::Water) {
    let mut ids = Ids::default();
    for p in paths.split(',') {
        if idsbin::is_bin(p) {
            let sets = &mut ids.sets;
            (ids.zoom, ids.build) = idsbin::read(p, |t, id| sets[t].push(id), &mut ids.water);
            continue;
        }
        let f = std::fs::File::open(p).unwrap_or_else(|e| panic!("{p}: {e}"));
        let mut de = serde_json::Deserializer::from_reader(std::io::BufReader::with_capacity(1 << 20, f));
        serde::Deserializer::deserialize_map(&mut de, &mut ids).unwrap_or_else(|e| panic!("{p}: {e}"));
        de.end().unwrap_or_else(|e| panic!("{p}: {e}"));
    }
    for s in ids.sets.iter_mut() {
        s.sort_unstable();
        s.dedup();
    }
    for w in ids.water.iter_mut() {
        // (By ID, the highest zoom last: that one kept.)
        w.sort_unstable();
        w.reverse();
        w.dedup_by_key(|e| e.0);
        w.reverse();
    }
    (ids.zoom, ids.build, ids.sets, ids.water)
}

#[derive(Default)]
struct Ids {
    zoom: u64,
    build: String,
    sets: [Vec<u64>; 3],
    water: build::Water,
}

impl<'de> serde::de::Visitor<'de> for &mut Ids {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("an object of zoom, node, way and relation")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while let Some(k) = map.next_key::<String>()? {
            match k.as_str() {
                "zoom" => self.zoom = map.next_value()?,
                "build" => self.build = map.next_value()?,
                "node" => map.next_value_seed(Append(&mut self.sets[0]))?,
                "way" => map.next_value_seed(Append(&mut self.sets[1]))?,
                "relation" => map.next_value_seed(Append(&mut self.sets[2]))?,
                "waterFrom" => map.next_value_seed(WaterFrom(&mut self.water))?,
                _ => {
                    map.next_value::<serde::de::IgnoredAny>()?;
                }
            }
        }
        Ok(())
    }
}

/// An array of IDs, onto the end of a Vec.
struct Append<'a>(&'a mut Vec<u64>);

impl<'de> serde::de::DeserializeSeed<'de> for Append<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_seq(self)
    }
}

impl<'de> serde::de::Visitor<'de> for Append<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("an array of IDs")
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        if let Some(n) = seq.size_hint() {
            self.0.reserve(n);
        }
        while let Some(id) = seq.next_element::<u64>()? {
            self.0.push(id);
        }
        Ok(())
    }
}

/// waterFrom: { way: [[id, zoom], …], relation: … }, onto the ends of the Vecs.
struct WaterFrom<'a>(&'a mut build::Water);

impl<'de> serde::de::DeserializeSeed<'de> for WaterFrom<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_map(self)
    }
}

impl<'de> serde::de::Visitor<'de> for WaterFrom<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("an object of node, way and relation")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while let Some(k) = map.next_key::<String>()? {
            let t = match k.as_str() {
                "node" => 0,
                "way" => 1,
                "relation" => 2,
                _ => {
                    map.next_value::<serde::de::IgnoredAny>()?;
                    continue;
                }
            };
            map.next_value_seed(Pairs(&mut self.0[t]))?;
        }
        Ok(())
    }
}

/// An array of [id, zoom], onto the end of a Vec.
struct Pairs<'a>(&'a mut Vec<(u64, u8)>);

impl<'de> serde::de::DeserializeSeed<'de> for Pairs<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_seq(self)
    }
}

impl<'de> serde::de::Visitor<'de> for Pairs<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("an array of [id, zoom]")
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        while let Some(e) = seq.next_element::<(u64, u8)>()? {
            self.0.push(e);
        }
        Ok(())
    }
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

/// glibc's malloc: allocations past 256 kB mapped on their own (not its dynamic
/// threshold, which climbs to 32 MB as big blocks are freed), so that a decoded tile's
/// big Vecs, freed once it is evicted, go back to the system and don't scatter the heap.
/// (On Ontario: peak RSS 7.3 GB against 8.4, and faster.) And trim: give back what
/// is free (after reading IDS.json, all of it parsed at once).
#[cfg(all(target_os = "linux", target_env = "gnu"))]
mod malloc {
    extern "C" {
        fn mallopt(param: i32, value: i32) -> i32;
        fn malloc_trim(pad: usize) -> i32;
    }
    const M_MMAP_THRESHOLD: i32 = -3;
    pub fn tune() {
        unsafe { mallopt(M_MMAP_THRESHOLD, 256 * 1024) };
    }
    pub fn trim() {
        unsafe { malloc_trim(0) };
    }
}
#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
mod malloc {
    pub fn tune() {}
    pub fn trim() {}
}

// mimalloc, not glibc's malloc: threads free what others allocated (a tile one decoded,
// another evicted), and glibc's arena lock had them waiting on each other (predict-ids:
// a third of the CPU idle on 4 cores).
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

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
    if (4..=5).contains(&args.len()) && args[1] == "columns" {
        columns::run(&args[2..]);
        return;
    }
    if args.len() == 4 && args[1] == "kinds" {
        kinds::run(&args[2], &args[3]);
        return;
    }
    if args.len() == 2 && args[1] == "bench" {
        bench::run();
        return;
    }
    if args.len() == 2 && args[1] == "probe" {
        names::probe();
        return;
    }
    if args.len() == 4 && args[1] == "names" {
        names::run(&args[2], &args[3]);
        return;
    }
    if args.len() == 3 && args[1] == "cellparts" {
        cellparts::run(&args[2]);
        return;
    }
    if args.len() == 5 && args[1] == "hashes" {
        hashes::run(&args[2], &args[3], &args[4]);
        return;
    }
    if args.len() == 4 && args[1] == "crossings" {
        crossings::run(&args[2], &args[3]);
        return;
    }
    if args.len() == 4 && args[1] == "ids-bin" {
        ids_bin(&args[2], &args[3]);
        return;
    }
    if args.len() == 3 && args[1] == "points" {
        check_points(&args[2]);
        return;
    }
    if args.len() != 4 {
        eprintln!("usage: goblin-rs GOB IDS.json[,IDS2.json…]|none OUTDIR  (or: goblin-rs themed SIDECAR_DIR OUTDIR, or: goblin-rs columns SIDECAR_DIR OUT [PACKS], or: goblin-rs names SIDECAR_DIR OUTDIR, or: goblin-rs kinds SIDECAR_DIR GOBLIN_DIR, or: goblin-rs crossings GOB OUT.tsv, or: goblin-rs hashes PACKS_DIR NAMES_DIR OUT, or: goblin-rs cellparts GOBLIN_DIR, or: goblin-rs points GOB, or: goblin-rs predict-ids GOB OUT.json|OUT.bin [w,s,e,n…], or: goblin-rs ids-bin IDS.json[,IDS2.json…] OUT.bin, or: goblin-rs bench)");
        std::process::exit(2);
    }
    if std::env::var("ONLY").is_ok() {
        eprintln!("goblin-rs: ONLY (a URL GOB's box) isn't supported: give a local GOB");
        std::process::exit(2);
    }
    let (gob_path, ids_path, out_dir) = (&args[1], &args[2], &args[3]);
    malloc::tune();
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
    let (ids_zoom, in_tiles, water) = load_ids(ids_path);
    malloc::trim();
    let point_mb = env_num("POINT_CACHE_MB", 1024.0);
    let points = points::PointCache::new((point_mb.max(0.0) * 1e6) as u64);

    let ov = build_overview();
    let extra_max = if extra_set { env_num("EXTRA", f64::INFINITY) as usize } else { usize::MAX };
    if std::env::var("TILE_CACHE").is_ok_and(|v| !v.is_empty()) {
        eprintln!("goblin-rs: TILE_CACHE (a count of tiles) was the JS build's; here it is TILE_CACHE_MB");
    }
    let tile_mb = env_num("TILE_CACHE_MB", 2048.0);
    let tiles = build::TileCache::new((tile_mb.max(0.0) * 1e6) as u64);
    let rel_mb = env_num("REL_CACHE_MB", 512.0);
    let rels = build::RelCache::new((rel_mb.max(0.0) * 1e6) as u64);
    let mut ctx = Ctx::new(&gob, in_tiles, water, points, tagged, ov, std::env::var("CONTAINERS").is_ok_and(|v| v == "all"), &tips, extra_max, tiles, rels);
    ctx.basemap = ids_path != "none";
    let n_tips = tips.len();
    // In the order of where they are; with EXTRA, the walk's: which tiles beyond the build's are read is first come.
    let order: Vec<usize> = if extra_set { (0..n_tips).collect() } else { hilbert_order(&gob, &tips) };
    // The low-zoom tiles (first in `order`) in batches, each with its relations' members found
    // first, every tile they're in decoded once (build::Pre, #809), and let go once the batch
    // is built; then the rest. A batch: tiles in order, up to PRE_REFS of their own foreign
    // refs, each tile's counted (default 10M: the planet in 4 batches, 2026-12-23, their Pre
    // 0.6-2.4 GB, 4.3 min of finding in all; a tile a batch reaches decoded once a batch;
    // in one, some 5 GB, the build at batch 3's 12 GB would near the CPX42's 15). The first
    // batch's found as the junctions pass decodes the tiles (build::Feed). Not with
    // EXTRA (which tiles beyond the build's are read is first come), nor PRE=0.
    let n_low = order.iter().take_while(|&&i| gob.info[&tips[i]].zoom <= LOW_ZOOM).count();
    let load = |tip: u32| -> Option<tile::Tile> {
        let info = gob.info.get(&tip)?;
        tile::decode_tile(gob.tile_bytes(tip).ok()?, &info.bounds).ok()
    };
    let mut phases: Vec<(std::ops::Range<usize>, bool)> = Vec::new();
    if !extra_set && n_low > 0 && std::env::var("PRE").map_or(true, |v| v != "0") {
        let budget = env_num("PRE_REFS", 1e7).max(1.0) as usize;
        let refs: Vec<usize> = order[..n_low].par_iter().map(|&i| load(tips[i]).map_or(0, |t| build::Pre::first_refs(&t, &ctx.strings).len())).collect();
        let (mut start, mut sum) = (0, 0);
        for (k, r) in refs.iter().enumerate() {
            if k > start && sum + r > budget {
                phases.push((start..k, true));
                (start, sum) = (k, 0);
            }
            sum += r;
        }
        phases.push((start..n_low, true));
        phases.push((n_low..n_tips, false));
    } else {
        phases.push((0..n_tips, false));
    }
    // The first batch's members as the junctions are found, from the tiles that pass decodes.
    let tf = Instant::now();
    let mut feed = phases.first().filter(|p| p.1).map(|(range, _)| build::Feed::new(&order[range.clone()].iter().map(|&i| tips[i]).collect::<Vec<_>>(), &ctx.strings, &load));
    let feed_s = tf.elapsed().as_secs_f64();
    let tj = Instant::now();
    ctx.junctions = junctions::Junctions::find(&gob, &tips, &ctx.strings, feed.as_ref());
    if ctx.junctions.is_some() {
        println!("junctions found in {:.1} s", tj.elapsed().as_secs_f64());
    }
    malloc::trim();
    let stats = Stats::default();
    let zstd_level = 1; // (as build.mjs: faster than 3, and on these tiles smaller too)
    // A shared index handing out the next of `order` (rayon's par_iter would give each
    // thread its own run of the list, far from the others').
    let next = std::sync::atomic::AtomicUsize::new(0);
    // For the progress lines: when the tiles began, the GOB's bytes built, and the slowest
    // tile since the last line (seconds, zoom, centre).
    let started = Instant::now();
    let gob_done = AtomicU64::new(0);
    let slowest = std::sync::Mutex::new((0f64, 0u8, [0f64; 2]));
    let build_one = |tip: u32| -> String {
        let t_tile = Instant::now();
        {
            let (bytes, count) = build::tile_records(&ctx, &stats, tip, &clean);
            let gz = zstd_as_node(&bytes, zstd_level);
            std::fs::write(format!("{out_dir}/tiles/{tip}.rec.zst"), &gz).unwrap();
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
            let secs = t_tile.elapsed().as_secs_f64();
            {
                let mut w = slowest.lock().unwrap();
                if secs > w.0 {
                    let b = mercator::bbox_from_box(&info.bounds);
                    *w = (secs, info.zoom as u8, [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0]);
                }
            }
            if std::env::var("TILE_LOG").is_ok() { eprintln!("TILE {tip} z{} {:.3}s gob {} feats {count} out {}", info.zoom, secs, gob.tiles[&tip].size, gz.len()); }
            if let Ok(m) = std::env::var("STOP_AFTER") { if stats.done.load(Ordering::Relaxed) + 1 >= m.parse::<usize>().unwrap() { eprintln!("STOP at {:.1}s", started.elapsed().as_secs_f64()); std::process::exit(0); } }
            let read = gob_done.fetch_add(gob.tiles[&tip].size as u64, Ordering::Relaxed) + gob.tiles[&tip].size as u64;
            let done = stats.done.fetch_add(1, Ordering::Relaxed) + 1;
            if done % 50 == 0 {
                let (s, z, [x, y]) = std::mem::take(&mut *slowest.lock().unwrap());
                println!(
                    "{done}/{n_tips} tiles, {:.1}% of the GOB, {:.0} MB written; {} (slowest: zoom {z} at {x:.1},{y:.1}, {s:.1} s)",
                    100.0 * read as f64 / gob_bytes.max(1) as f64,
                    stats.bytes.load(Ordering::Relaxed) as f64 / 1e6,
                    clock(started.elapsed().as_secs_f64())
                );
            }
            e
        }
    };
    let mut parts: Vec<Vec<(usize, String)>> = Vec::new();
    for (range, pre) in phases {
        if pre {
            let tp = Instant::now();
            let (p, also) = match feed.take() {
                Some(f) => {
                    let fed = f.fed();
                    (f.finish(&ctx.strings, &load), format!(" (and {feed_s:.1} s before the junctions pass, which found {fed} of the tiles' as it went)"))
                }
                None => (build::Pre::build(&order[range.clone()].iter().map(|&i| tips[i]).collect::<Vec<_>>(), &ctx.strings, &load), String::new()),
            };
            println!("low-zoom tiles {}-{} of {n_low}: their members, {} of them, from {} tiles ({:.0} MB), in {:.1} s{also}", range.start + 1, range.end, p.refs, p.tile_count(), p.heap_bytes() as f64 / 1e6, tp.elapsed().as_secs_f64());
            *ctx.pre.write().unwrap() = Some(std::sync::Arc::new(p));
        }
        next.store(range.start, Ordering::Relaxed);
        let end = range.end;
        let got: Vec<Vec<(usize, String)>> = std::thread::scope(|s| {
            let workers: Vec<_> = (0..jobs)
                .map(|_| {
                    s.spawn(|| {
                        let mut mine = Vec::new();
                        loop {
                            let n = next.fetch_add(1, Ordering::Relaxed);
                            if n >= end {
                                break;
                            }
                            let i = order[n];
                            mine.push((i, build_one(tips[i])));
                        }
                        mine
                    })
                })
                .collect();
            workers.into_iter().map(|w| w.join().unwrap()).collect()
        });
        parts.extend(got);
        if pre {
            ctx.pre.write().unwrap().take();
            malloc::trim();
        }
    }
    // index.json's list in the walk's order, as build.mjs's.
    let mut index: Vec<String> = vec![String::new(); n_tips];
    for (i, e) in parts.into_iter().flatten() {
        index[i] = e;
    }

    let h = &gob.header;
    let mut idx = String::from("{\"format\":\"goblin-0\",\"tileExt\":\"rec.zst\",\"source\":{\"guid\":");
    json::string(&mut idx, &h.guid);
    idx.push_str(",\"revision\":");
    json::int(&mut idx, h.revision as u64);
    idx.push_str(",\"timestamp\":");
    json::string(&mut idx, &iso(h.timestamp));
    idx.push('}');
    // (IDS "none": no tile IDs, nothing drawn from the basemap.)
    if ids_path != "none" {
        idx.push_str(",\"tileIds\":{\"zoom\":");
        json::int(&mut idx, ids_zoom);
        idx.push_str(",\"scheme\":\"openmaptiles: osm id * 10 + (1 node, 2 way, 3 relation, 0 merged way)\"}");
    }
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
        "{{\"containers\":{},\"features\":{},\"inTiles\":{},\"buildings\":{},\"kept\":{},\"points\":{},\"bytes\":{},\"relKept\":{},\"square\":{},\"squareTried\":{},\"relSquare\":{},\"relSquareTried\":{},\"relJoined\":{},\"waterOnly\":{},\"waterLate\":{},\"dots\":{},\"areaSquare\":{},\"routed\":{},\"extraTiles\":{},\"relIncomplete\":{},\"relNoShape\":{},\"junctions\":{},\"junctionsLost\":{}}}",
        stats.containers.load(Ordering::Relaxed),
        stats.features.load(Ordering::Relaxed),
        stats.in_tiles.load(Ordering::Relaxed),
        stats.buildings.load(Ordering::Relaxed),
        stats.kept.load(Ordering::Relaxed),
        stats.points.load(Ordering::Relaxed),
        stats.bytes.load(Ordering::Relaxed),
        ctx.rel_kept(),
        stats.square.load(Ordering::Relaxed),
        stats.square_tried.load(Ordering::Relaxed),
        rel_square[0],
        rel_square[1],
        rel_square[2],
        stats.water_only.load(Ordering::Relaxed),
        stats.water_late.load(Ordering::Relaxed),
        stats.dots.load(Ordering::Relaxed),
        build::AREA_SQUARE.load(Ordering::Relaxed),
        build::ROUTED.load(Ordering::Relaxed),
        extra,
        worst.len(),
        no_shape,
        build::JUNCTIONS.load(Ordering::Relaxed),
        build::JUNCTIONS_LOST.load(Ordering::Relaxed)
    );
    println!("junctions on other ways: {} kept, {} lost", build::JUNCTIONS_OTHER.load(Ordering::Relaxed), build::JUNCTIONS_OTHER_LOST.load(Ordering::Relaxed));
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
    let ts = &ctx.tiles.stats;
    let (held_tiles, held_bytes) = ctx.tiles.len();
    let (hits, misses) = (ld(&ts.hits), ld(&ts.misses));
    eprintln!(
        "tile cache ({tile_mb} MB): {hits} hits ({} waiting on another thread's decode), {misses} misses ({:.1}% hits), {} evicted, {:.0} MB at most, {held_tiles} tiles ({:.0} MB) at the end; decoding {:.1} s (thread time)",
        ld(&ts.waits),
        100.0 * hits as f64 / (hits + misses).max(1) as f64,
        ld(&ts.evictions),
        ld(&ts.peak_bytes) as f64 / 1e6,
        held_bytes as f64 / 1e6,
        ld(&ts.decode_ns) as f64 / 1e9
    );
    let ms = &ctx.members.stats;
    let (held_m, held_m_bytes) = ctx.members.len();
    eprintln!(
        "member cache ({} MB): {} hits, {} misses, {} evicted, {:.0} MB at most, {held_m} tiles ({:.0} MB) at the end",
        ctx.members.budget as f64 / 1e6,
        ld(&ms.hits),
        ld(&ms.misses),
        ld(&ms.evictions),
        ld(&ms.peak_bytes) as f64 / 1e6,
        held_m_bytes as f64 / 1e6
    );
    let rs = &ctx.rels;
    let (held_rels, held_rel_bytes) = rs.len();
    eprintln!(
        "relation cache ({rel_mb} MB): {} hits, {} misses, {} evicted, {:.0} MB at most, {held_rels} relations ({:.0} MB) at the end",
        ld(&rs.hits),
        ld(&rs.misses),
        ld(&rs.evictions),
        ld(&rs.peak_bytes) as f64 / 1e6,
        held_rel_bytes as f64 / 1e6
    );
    eprintln!("all {:.1} s, {jobs} threads", t0.elapsed().as_secs_f64());
}

/// The containment check's points, each tile's (points_of), against the tiles
/// it is in: how many are outside every tile that holds their feature, and how far.
/// (is_container looks in the tiles that meet an area's box, PAD wider.)
fn check_points(path: &str) {
    let gob = Archive::open(path).unwrap_or_else(|e| panic!("{e}"));
    let tips = build_tips(&gob);
    let strings: Vec<Str> = gob.meta.strings.iter().map(|s| Str::global(s)).collect();
    // How far (in degrees, the most of either axis) each of a tile's points is outside it.
    let scan = |tip: u32| -> Vec<(f64, f64, f64, f64)> {
        let info = gob.info[&tip];
        let tile = decode_tile(gob.tile_bytes(tip).unwrap(), &info.bounds).unwrap();
        let [w, s, e, n] = mercator::bbox_from_box(&info.bounds);
        let pts = points::points_of(&tile, &strings, &tagged);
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

#[cfg(test)]
mod tests {
    use super::{build, clean, hilbert, load_id_lists, load_ids, tagged, write_ids_bin};
    use crate::tile::Str;

    // Files of IDs, read together: sorted, without repeats, other keys skipped.
    #[test]
    fn ids_from_files() {
        let dir = std::env::temp_dir().join(format!("goblin-ids-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.json");
        let b = dir.join("b.json");
        std::fs::write(&a, r#"{"zoom":14,"build":"predicted: \"x\"","node":[5,3,9007199254740993],"way":[],"relation":[7],"extra":{"k":[1,2]},"waterFrom":{"way":[[4,9],[2,12]],"relation":[[7,6]],"x":[1]}}"#).unwrap();
        std::fs::write(&b, r#"{"node":[3,1],"way":[2],"relation":[7],"zoom":14,"waterFrom":{"relation":[[7,8]],"way":[[2,11]]}}"#).unwrap();
        let (zoom, build_text, sets, water) = load_id_lists(&format!("{},{}", a.display(), b.display()));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(zoom, 14);
        assert_eq!(build_text, "predicted: \"x\"");
        assert_eq!(sets, [vec![1, 3, 5, 9007199254740993], vec![2], vec![7]]);
        // Lakes' zooms by ID, the higher of two.
        assert_eq!(water, [vec![], vec![(2, 12), (4, 9)], vec![(7, 8)]]);
        // None: none.
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&a, r#"{"zoom":14,"node":[],"way":[2],"relation":[]}"#).unwrap();
        let (_, _, _, water) = load_id_lists(&a.display().to_string());
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(water, build::Water::default());
    }

    // IDS.bin: the same IDs, lakes and zoom as the IDS.json it's from, alone or with others,
    // and as the build's sets; what isn't IDS.bin (cut short, out of order) refused.
    #[test]
    fn ids_bin_as_json() {
        let dir = std::env::temp_dir().join(format!("goblin-idsbin-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (a, b, c) = (dir.join("a.json"), dir.join("b.json"), dir.join("a.bin"));
        std::fs::write(&a, r#"{"zoom":13,"build":"predicted: x","node":[5,3,127,128,16383,16384,9007199254740993,18446744073709551615],"way":[0,1],"relation":[],"waterFrom":{"way":[[1,9],[0,12]],"relation":[[7,6]]}}"#).unwrap();
        std::fs::write(&b, r#"{"node":[3,4],"way":[2],"relation":[7],"zoom":13,"waterFrom":{"way":[[1,11]]}}"#).unwrap();
        let json = load_id_lists(&a.display().to_string());
        let f = std::fs::File::create(&c).unwrap();
        write_ids_bin(f, json.0, &json.1, &json.2, &json.3).unwrap();
        assert_eq!(&std::fs::read(&c).unwrap()[..8], b"goblids1");
        assert_eq!(load_id_lists(&c.display().to_string()), json);
        // With another, as with the JSON.
        assert_eq!(load_id_lists(&format!("{},{}", c.display(), b.display())).2, load_id_lists(&format!("{},{}", a.display(), b.display())).2);
        assert_eq!(load_id_lists(&format!("{},{}", c.display(), b.display())).3, load_id_lists(&format!("{},{}", a.display(), b.display())).3);
        // Straight into the sets.
        let (zoom, sets, water) = load_ids(&c.display().to_string());
        assert_eq!((zoom, &water), (13, &json.3));
        for (t, ids) in json.2.iter().enumerate() {
            for x in [0, 1, 2, 3, 4, 5, 6, 127, 128, 129, 16383, 16384, 9007199254740993, 9007199254740992, u64::MAX, u64::MAX - 1] {
                assert_eq!(sets[t].contains(x), ids.contains(&x), "{t} {x}");
            }
        }
        let whole = std::fs::read(&c).unwrap();
        let cut = dir.join("cut.bin");
        std::fs::write(&cut, &whole[..whole.len() - 1]).unwrap();
        let cut = cut.display().to_string();
        let longer = dir.join("longer.bin");
        std::fs::write(&longer, [&whole[..], &[0]].concat()).unwrap();
        let longer = longer.display().to_string();
        let r1 = std::panic::catch_unwind(|| load_ids(&cut));
        let r2 = std::panic::catch_unwind(|| load_ids(&longer));
        let r3 = std::panic::catch_unwind(|| write_ids_bin(Vec::new(), 1, "", &[vec![2, 1], vec![], vec![]], &Default::default()));
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(r1.is_err(), "cut short");
        assert!(r2.is_err(), "longer");
        assert!(r3.is_err(), "out of order");
    }

    // A set of IDs, 2 bytes each: the same answers as a sorted list's.
    #[test]
    fn id_set_as_a_list() {
        let ids: Vec<u64> = vec![0, 1, 65535, 65536, 65537, 131072, 13_000_000_000, 9007199254740993];
        let set = build::IdSet::from_sorted(&ids);
        for x in [0, 1, 2, 65534, 65535, 65536, 65537, 65538, 131071, 131072, 131073, 13_000_000_000, 12_999_999_999, 9007199254740993, 9007199254740992, u64::MAX] {
            assert_eq!(set.contains(x), ids.binary_search(&x).is_ok(), "{x}");
        }
        assert!(!build::IdSet::from_sorted(&[]).contains(0));
    }

    // GeoDesk's marks on untagged nodes are no feature's tags, nor something inside an area.
    #[test]
    fn noise_as_the_regex() {
        use crate::{is_noise, noise};
        let mut keys: Vec<String> = ["source", "source:", "source:date", "name:source", ":source", "xsource", "sources", "Source", "note", "note:en", "notes", "fixme", "FIXME", "Fixme", "fixme:x", "created_by", "attribution", "import_uuid", "tiger:cfcc", "tiger", "check_date", "check_date:opening_hours", "nhd:x", "gnis:id", "canvec:UUID", "geobase:x", "lacounty:x", "yh:x", "osak:x", "ref:bag", "ref:bagid", "ref:ba", "massgis:x", "geodesk:orphan", "name", "building", "addr:street", "é:source", "source:é"].iter().map(|s| s.to_string()).collect();
        for k in ["source:a\nb", "a\n:source", "check_date\n", "note\n", "source\n", "\nsource", "tiger:\n", "x:source\n"] {
            keys.push(k.to_string());
        }
        for k in &keys {
            assert_eq!(is_noise(k), noise().is_match(k), "{k:?}");
        }
        // QA's tags are kept (#679).
        for k in ["check_date", "check_date:opening_hours", "fixme", "FIXME", "note", "note:en"] {
            assert!(!is_noise(k), "{k}");
        }
    }

    #[test]
    fn geodesk_marks_are_noise() {
        let v = |kv: &[(&str, &str)]| -> Vec<(Str, Str)> { kv.iter().map(|(k, v)| (Str::from(*k), Str::from(*v))).collect() };
        let t = |kv: &[(&str, &str)]| std::sync::Arc::new(v(kv));
        for kv in [&[("geodesk:duplicate", "yes")][..], &[("geodesk:orphan", "yes")]] {
            assert!(clean(&t(kv)).is_none(), "{kv:?}");
            assert!(!tagged(&t(kv)), "{kv:?}");
        }
        let pier = t(&[("man_made", "pier"), ("geodesk:duplicate", "yes")]);
        assert_eq!(clean(&pier).unwrap(), v(&[("man_made", "pier")]));
    }

    #[test]
    fn hilbert_visits_each_cell_once_stepping_to_a_neighbour() {
        // (On the first 2^4 × 2^4 cells, as the curve's first quarter-of-a-quarter… runs.)
        let mut at: Vec<(u64, u32, u32)> = (0..16).flat_map(|x| (0..16).map(move |y| (hilbert(x, y), x, y))).collect();
        at.sort();
        for (n, w) in at.windows(2).enumerate() {
            assert_eq!(w[0].0, n as u64);
            assert_eq!(w[1].0, w[0].0 + 1);
            assert_eq!(w[0].1.abs_diff(w[1].1) + w[0].2.abs_diff(w[1].2), 1, "{w:?}");
        }
        assert_eq!(hilbert(0, 0), 0);
        assert_eq!(hilbert(u16::MAX as u32, 0), (1u64 << 32) - 1);
    }
}
