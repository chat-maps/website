// SPDX-License-Identifier: AGPL-3.0-only
// The goblin sidecar build, from a local GOB: one file of records per GOB tile (binary,
// recbin.rs; zstd), for goblin-rs themed, plus index.json. Every tagged feature keeps its
// geometry, rounded to ~1 m and simplified to ~5 m (#608: none is drawn from the basemap's
// tiles, whose IDs it once took). A building's ring whose corners are all right angles keeps
// them as such, its walls to 0.5 m (square.rs: its `sq`). Relations keep their members as
// IDs. Relations whose shapes lack members are listed, biggest first, in
// OUTDIR/incomplete.json. Other goblin-rs commands: themed, kinds, columns, names,
// crossings, probe (below).
//   [EXTRA=n] [JOBS=n] goblin-rs GOB OUTDIR
//   goblin-rs points GOB   (the containment check's points: any outside every tile of theirs?)
// Options: LIMIT, TIPS;
// TILE_CACHE_MB (decoded tiles kept, shared by the threads, in MB; default 2048), POINT_CACHE_MB (tiles' tagged points kept
// for the containment check, in MB; default 1024), REL_CACHE_MB (relations' shapes kept,
// for the tiles they're in, in MB; default 512), EXPORT_CACHE_MB (tiles' export tables, for
// relations' members' IDs without decoding their tiles again, in MB; default 512),
// MEMBER_CACHE_MB (tiles' exported ways' coordinates, nodes' positions and routes' names,
// and their exported relations' members, #317's last decodes, for relations' shapes and @route without decoding their tiles again, in MB; default 1024:
// France's all fit, 811 MB, its build 10% faster than at 512).
// PRE=0: the low-zoom tiles without their relations' members found first (build::Pre, #809);
// PRE_REFS: their batches' size, in their own foreign refs (default: no end, one batch).
// The tiles are built in the order of where they are (hilbert_order), so the threads
// work on neighbours and share the tiles they read; the files are the same in any order.
//
// Timing: any discrete part of a command that could take more than 5 s on the planet logs
// its own time when it ends (Phase below, or a progress line with its clock), so a build's
// record says where a slow step's time went without a rerun.

mod archive;
mod bench;
mod area;
mod blockcols;
mod build;
mod builds;
mod words;
mod cellparts;
mod bytes;
mod churn;
mod codec;
mod columns;
mod crossings;
mod dicts;
mod diffday;
mod replay;
mod recdiff;
mod edit;
pub mod cutmeta;
pub mod edits;
mod geometry;
mod gobfree;
mod handed;
mod hashes;
mod jsmath;
mod json;
mod kinds;
pub mod licence;
pub mod kindspieces;
mod keys;
mod latest;
mod layer;
mod parts;
mod since;
mod state;
mod lossy;
mod mercator;
pub mod meta;
mod names;
pub use names::thousands;
mod onefile;
pub mod pack;
mod packparts;
mod points;
mod recbin;
mod members;
mod relindex;
mod tagindex;
#[allow(dead_code)] // (Its reader's half: tools/sql-rs's, next, #877.)
mod tagix;
mod records;
mod shared;
mod nodes;
mod simplify;
mod square;
mod qrank;
mod reach;
mod themed;
mod themes;
mod tile;
mod junctions;
mod tiledec;
#[allow(dead_code)] // (Its reader: tools/sql-rs's.)
mod runs;
pub mod trim;

use archive::Archive;
use build::{Ctx, Stats};
use geometry::r5;
use rayon::prelude::*;
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;
use tile::{decode_tile, Str};

/// Tags that say nothing about a feature: a feature with them keeps them all (but geodesk:*,
/// GeoDesk's own, on untagged nodes), and one with no others is kept too, for what imports left
/// behind, #1531 (themes.rs theme_of_tags puts it with the points or the land, not the addresses).
/// As the regex ^(source|source:.*|.*:source|created_by|tiger:.*|attribution|import_uuid|nhd:.*|
/// gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*|geodesk:.*)$,
/// without one (it was ~2% of a build): its `.` is any character but a newline. (check_date*,
/// fixme, FIXME, note and note:* are kept, for QA queries: +0.4% on Belgium's packs, #679.
/// And generator:source and plant:source, disused:… too: what it runs on, not where a tag's from, #1449.)
pub(crate) fn is_noise(k: &str) -> bool {
    const EXACT: [&str; 4] = ["source", "created_by", "attribution", "import_uuid"];
    const PREFIX: [&str; 12] = ["source:", "tiger:", "nhd:", "gnis:", "canvec:", "geobase:", "lacounty:", "yh:", "osak:", "ref:bag", "massgis:", "geodesk:"];
    if EXACT.contains(&k) {
        return true;
    }
    if PREFIX.iter().any(|p| k.strip_prefix(p).is_some_and(|rest| !rest.contains('\n'))) {
        return true;
    }
    k.strip_suffix(":source").is_some_and(|rest| !rest.contains('\n') && !matches!(rest.rsplit(':').next(), Some("generator" | "plant")))
}

#[cfg(test)]
fn noise() -> &'static regex::Regex {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"^(source|source:.*|.*:source|created_by|tiger:.*|attribution|import_uuid|nhd:.*|gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*|geodesk:.*)$").unwrap())
}

/// A feature's tags, all but GeoDesk's own, or None when it has no others. (Before #1531, None
/// when they were all noise.)
fn clean(tags: &tile::Tags) -> Option<build::Tags> {
    if !tags.iter().any(|(k, _)| is_tag(k)) {
        return None;
    }
    Some(tags.iter().filter(|(k, _)| !k.is_empty() && junctions::is_tag(k)).cloned().collect())
}

/// A key that makes a feature of what has it: any but GeoDesk's own, noise too (#1531).
fn is_tag(k: &str) -> bool {
    junctions::is_tag(k)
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

/// The sidecar's index.json's source: the GOB's id, revision and date.
fn source_json(h: &archive::Header) -> String {
    let mut s = String::from("{\"guid\":");
    json::string(&mut s, &h.guid);
    s.push_str(",\"revision\":");
    json::int(&mut s, h.revision as u64);
    s.push_str(",\"timestamp\":");
    json::string(&mut s, &iso(h.timestamp));
    s.push('}');
    s
}

/// A JS Date's JSON (ISO 8601, UTC, milliseconds).
pub fn iso(ms: i64) -> String {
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
// another evicted), and glibc's arena lock had them waiting on each other (a build: a third
// of the CPU idle on 4 cores).
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Memory freed, handed back to the system: after a stretch whose threads are gone, mimalloc
/// keeps what was theirs (kinds: over 1 GB on a sample).
pub(crate) fn give_back() {
    extern "C" {
        fn mi_collect(force: bool);
    }
    rayon::broadcast(|_| unsafe { mi_collect(true) });
    unsafe { mi_collect(true) };
}

/// The command: its arguments, the program's name first. (A library's, for tools/furfle too, which
/// has a cut's steps in itself; src/main.rs is goblin-rs, the build's.)
pub fn main(args: Vec<String>) {
    if args.len() == 4 && args[1] == "dicts" {
        return dicts::train(&args[2], &args[3]);
    }
    if args.len() == 4 && args[1] == "themed" {
        dicts::given();
        themed::run(&args[2], &args[3]);
        return;
    }
    if (4..=5).contains(&args.len()) && args[1] == "columns" {
        dicts::of_packs(&args[2]);
        columns::run(&args[2..]);
        return;
    }
    if args.len() == 3 && args[1] == "tagix" {
        dicts::of_packs(&args[2]);
        tagix::run(&args[2]);
        return;
    }
    if args.len() == 4 && args[1] == "kinds" {
        dicts::of_packs(&args[3]);
        kinds::run(&args[2], &args[3]);
        return;
    }
    if args.len() == 3 && args[1] == "cutids" {
        dicts::of_packs(&args[2]);
        relindex::cut_run(&args[2]);
        return;
    }
    if args.len() == 3 && args[1] == "tagixcut" {
        tagix::cut_run(&args[2]);
        return;
    }
    if args.len() == 3 && args[1] == "kindscut" {
        kinds::cut_run(&args[2]);
        return;
    }
    // (A GOB's date and revision, as its sidecar's index.json will have them: for the edits, fetched
    // while the sidecar is built. tools/goblin/edits-fetch.sh.)
    if args.len() == 3 && args[1] == "source" {
        let gob = archive::Archive::open(&args[2]).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
        println!("{{\"source\":{}}}", source_json(&gob.header));
        return;
    }
    if args.len() >= 2 && args[1] == "edits" {
        edits::run(&args[2..]);
        return;
    }
    // (Which planet to build next, and which old ones to delete: the workflows'.)
    if args.len() >= 2 && args[1] == "builds" {
        builds::run(&args[2..]);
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
    if args.len() == 2 && args[1] == "words" {
        names::words();
        return;
    }
    if args.len() == 4 && args[1] == "names" {
        dicts::of_packs(&args[2]);
        names::run(&args[2], &args[3]);
        return;
    }
    if args.len() == 3 && args[1] == "kindspieces" {
        kindspieces::run(&args[2]);
        return;
    }
    if args.len() == 3 && args[1] == "reach" {
        dicts::of_packs(&args[2]);
        reach::run(&args[2]);
        return;
    }
    if args.len() == 3 && args[1] == "cellparts" {
        dicts::of_packs(&args[2]);
        cellparts::run(&args[2]);
        return;
    }
    if args.len() == 5 && args[1] == "hashes" {
        dicts::of_packs(&args[2]);
        hashes::run(&args[2], &args[3], &args[4]);
        return;
    }
    if args.len() == 5 && args[1] == "edit" {
        edit::run(&args[2], &args[3], &args[4]);
        return;
    }
    if args.len() >= 4 && args[1] == "churn" {
        churn::run(&args[2], &args[3..]);
        return;
    }
    if args.len() == 5 && args[1] == "replay" {
        replay::run(&args[2], &args[3], &args[4]);
        return;
    }
    if args.len() == 5 && args[1] == "recdiff" && args[2] == "node" {
        recdiff::node(&args[3], &args[4]);
        return;
    }
    if args.len() == 6 && args[1] == "recdiff" && args[2] == "show" {
        recdiff::show(&args[3], &args[4], &args[5]);
        return;
    }
    if args.len() == 7 && args[1] == "recdiff" && args[2] == "merged" {
        recdiff::merged(&args[3], &args[4], &args[5], &args[6]);
        return;
    }
    if args.len() == 7 && args[1] == "recdiff" {
        recdiff::run(&args[2], &args[3], &args[4], &args[5], &args[6]);
        return;
    }
    if args.len() == 5 && args[1] == "state" && args[2] == "check" {
        state::check(&args[3], &args[4]);
        return;
    }
    if args.len() == 4 && args[1] == "state" {
        state::run(&args[2], &args[3]);
        return;
    }
    if args.len() == 5 && args[1] == "latest" {
        if let Err(e) = latest::run(&args[2], &args[3], &args[4]) {
            eprintln!("latest: {e}");
            std::process::exit(1);
        }
        return;
    }
    if args.len() == 6 && args[1] == "layer" && args[2] == "edits" {
        layer::edits(&args[3], &args[4], &args[5]);
        return;
    }
    if args.len() == 5 && args[1] == "layer" && args[2] == "file" {
        println!("{}", latest::file(std::path::Path::new(&args[3]), std::path::Path::new(&args[4])).unwrap_or_else(|e| panic!("{e}")));
        return;
    }
    if args.len() > 5 && args[1] == "layer" && args[2] == "over" {
        layer::over(&args[3], &args[4], &args[5..]);
        return;
    }
    if args.len() > 5 && args[1] == "layer" && args[2] == "join" {
        layer::join(&args[3], &args[4], &args[5..]);
        return;
    }
    if (args.len() == 5 || args.len() == 6) && args[1] == "layer" {
        layer::run(&args[2], &args[3], &args[4], args.get(5).map(|s| s.as_str()));
        return;
    }
    if args.len() > 2 && args[1] == "diffday" {
        diffday::run(&args[2..]);
        return;
    }
    if args.len() == 4 && args[1] == "crossings" {
        crossings::run(&args[2], &args[3]);
        return;
    }
    if args.len() == 3 && args[1] == "points" {
        check_points(&args[2]);
        return;
    }
    // (The basemap's IDs, an argument before OUTDIR until #905: none now.)
    if args.len() == 4 && (args[2] == "none" || args[2].ends_with(".json") || args[2].ends_with(".bin")) {
        eprintln!("goblin-rs: the basemap's IDs are gone (#905): goblin-rs GOB OUTDIR");
        std::process::exit(2);
    }
    if args.len() != 3 {
        eprintln!("usage: goblin-rs GOB OUTDIR  (or: goblin-rs themed SIDECAR_DIR OUTDIR, or: goblin-rs columns SIDECAR_DIR OUT [PACKS], or: goblin-rs names SIDECAR_DIR OUTDIR, or: goblin-rs kinds SIDECAR_DIR GOBLIN_DIR, or: goblin-rs crossings GOB OUT.tsv, or: goblin-rs hashes PACKS_DIR NAMES_DIR OUT, or: goblin-rs edit SIDECAR_DIR OUTDIR EDIT, or: goblin-rs churn WORK WORK..., or: goblin-rs cellparts GOBLIN_DIR, or: goblin-rs reach GOBLIN_DIR, or: goblin-rs dicts SAMPLES OUT, or: goblin-rs diffday scan|count …, or: goblin-rs replay OLD.gob NEW.gob OSC_DIR, or: goblin-rs points GOB, or: goblin-rs builds next|old …, or: goblin-rs bench)");
        std::process::exit(2);
    }
    let (gob_path, out_dir) = (&args[1], &args[2]);
    malloc::tune();
    let extra_set = std::env::var("EXTRA").is_ok_and(|v| !v.is_empty());
    let jobs = match std::env::var("JOBS") {
        Ok(v) if !v.is_empty() => v.parse::<usize>().unwrap_or(1).max(1),
        _ if extra_set => 1,
        _ => std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
    };
    rayon::ThreadPoolBuilder::new().num_threads(jobs).build_global().unwrap();
    let t0 = Instant::now();
    let gob = gobfree::open(gob_path).unwrap_or_else(|e| panic!("{e}"));
    let tips = build_tips(&gob);
    let gob_bytes: u64 = tips.iter().map(|t| gob.tiles[t].size as u64).sum();
    println!("{} tiles, {:.1} MB of GOB", tips.len(), gob_bytes as f64 / 1e6);
    std::fs::create_dir_all(format!("{out_dir}/tiles")).unwrap();
    if jobs > 1 {
        println!("{jobs} threads");
    }
    let point_mb = env_num("POINT_CACHE_MB", 1024.0);
    let points = points::PointCache::new((point_mb.max(0.0) * 1e6) as u64);

    let extra_max = if extra_set { env_num("EXTRA", f64::INFINITY) as usize } else { usize::MAX };
    let tile_mb = env_num("TILE_CACHE_MB", 2048.0);
    let tiles = build::TileCache::new((tile_mb.max(0.0) * 1e6) as u64);
    let rel_mb = env_num("REL_CACHE_MB", 512.0);
    let rels = build::RelCache::new((rel_mb.max(0.0) * 1e6) as u64);
    let mut ctx = Ctx::new(&gob, points, is_tag, &tips, extra_max, tiles, rels);
    let n_tips = tips.len();
    // In the order of where they are; with EXTRA, the walk's: which tiles beyond the build's are read is first come.
    let mut order: Vec<usize> = if extra_set { (0..n_tips).collect() } else { hilbert_order(&gob, &tips) };
    // The low-zoom tiles (first in `order`) with their relations' members found first, nearly every
    // tile they're in decoded once (build::Pre, #809), and let go once they're built; then the
    // rest. They're found as the junctions pass decodes the tiles (build::Feed): the planet's
    // want something of nearly all of them. (PRE_REFS: in batches instead, tiles in order, up to
    // so many of their own foreign refs, for less memory: only the first's found in that pass, the
    // rest's tiles decoded again, 60,000 of the planet's with 10M a batch.) Not with
    // EXTRA (which tiles beyond the build's are read is first come), nor PRE=0.
    let n_low = order.iter().take_while(|&&i| gob.info[&tips[i]].zoom <= LOW_ZOOM).count();
    let load = |tip: u32| -> Option<tile::Tile> {
        let info = gob.info.get(&tip)?;
        tile::decode_tile(gob.tile_bytes(tip).ok()?, &info.bounds).ok()
    };
    let mut phases: Vec<(std::ops::Range<usize>, bool)> = Vec::new();
    if !extra_set && n_low > 0 && std::env::var("PRE").map_or(true, |v| v != "0") {
        let budget = env_num("PRE_REFS", f64::INFINITY).max(1.0) as usize;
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
        // (Each batch's tiles by most refs first: the next batch waits for all of this one's,
        // so its slowest, minutes on the planet, isn't left to start last.)
        for (range, _) in &phases {
            let mut by: Vec<(usize, usize)> = range.clone().map(|k| (refs[k], order[k])).collect();
            by.sort_by_key(|&(r, _)| std::cmp::Reverse(r));
            by.into_iter().zip(range.clone()).for_each(|((_, i), k)| order[k] = i);
        }
        phases.push((n_low..n_tips, false));
    } else {
        phases.push((0..n_tips, false));
    }
    // The first batch's members as the junctions are found, from the tiles that pass decodes.
    let tf = Instant::now();
    let mut feed = phases.first().filter(|p| p.1).map(|(range, _)| build::Feed::new(&order[range.clone()].iter().map(|&i| tips[i]).collect::<Vec<_>>(), &ctx.strings, &load));
    let feed_s = tf.elapsed().as_secs_f64();
    let tj = Instant::now();
    // (And what the steps after want of every tile, #1248.)
    let handing = handed::Handing::new(&gob);
    // (And its nodes that would clash on the grid, moved, #1283.)
    let finder = nodes::Finder::new(&gob, &tips, out_dir);
    ctx.junctions = junctions::Junctions::find(&gob, &tips, &ctx.strings, feed.as_ref(), Some(&handing), Some(&finder));
    handing.finish(&gob);
    finder.finish(&gob, out_dir);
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
    // (Where its waterway ways end, for themed's outlines and kinds's twins, #1232.)
    let water: std::sync::Mutex<Vec<u64>> = Default::default();
    let counted: std::sync::Mutex<themed::Counted> = Default::default();
    let build_one = |tip: u32| -> String {
        let t_tile = Instant::now();
        {
            let (bytes, from, count, ends, n) = build::tile_records(&ctx, &stats, tip, &clean);
            water.lock().unwrap().extend(ends);
            counted.lock().unwrap().merge(n);
            let packed = zstd_as_node(&bytes[from..], zstd_level);
            drop(bytes);
            std::fs::write(format!("{out_dir}/tiles/{tip}.rec.zst"), &packed).unwrap();
            stats.bytes.fetch_add(packed.len() as u64, Ordering::Relaxed);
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
            json::int(&mut e, packed.len() as u64);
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
            if std::env::var("TILE_LOG").is_ok() { eprintln!("TILE {tip} z{} {:.3}s gob {} feats {count} out {}", info.zoom, secs, gob.tiles[&tip].size, packed.len()); }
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
            ctx.pre_on.store(true, Ordering::Release);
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
                            if let Some(f) = &gob.freeing {
                                f.built(tips[i], gob.tiles[&tips[i]]);
                            }
                        }
                        mine
                    })
                })
                .collect();
            workers.into_iter().map(|w| w.join().unwrap()).collect()
        });
        parts.extend(got);
        if pre {
            ctx.pre_on.store(false, Ordering::Release);
            ctx.pre.write().unwrap().take();
            malloc::trim();
        }
    }
    if let Some(f) = &gob.freeing {
        f.finish();
    }
    // index.json's list in the walk's order, as build.mjs's.
    let mut index: Vec<String> = vec![String::new(); n_tips];
    for (i, e) in parts.into_iter().flatten() {
        index[i] = e;
    }

    let mut idx = format!("{{\"format\":\"goblin-0\",\"tileExt\":\"rec.zst\",\"source\":{}", source_json(&gob.header));
    idx.push_str(",\"tiles\":[");
    idx.push_str(&index.join(","));
    idx.push_str("]}");
    std::fs::write(format!("{out_dir}/index.json"), idx).unwrap();
    counted.lock().unwrap().write(out_dir);
    let ends = crate::lossy::Ends::new(std::mem::take(&mut *water.lock().unwrap()));
    ends.write(&format!("{out_dir}/waterway-ends.bin"), &gob.header.guid).unwrap();
    println!("waterway ends: {}, {:.1} MB", ends.len(), ends.bytes() as f64 / 1e6);

    let mut worst: Vec<build::Incomplete> = ctx.incomplete.lock().unwrap().values().cloned().collect();
    worst.sort_by(|a, b| b.km.partial_cmp(&a.km).unwrap().then(a.id.cmp(&b.id)));
    std::fs::write(format!("{out_dir}/incomplete.json"), incomplete_json(&worst)).unwrap();
    let no_shape = worst.iter().filter(|r| !r.shape).count();
    let rel_square = ctx.rel_square();
    let extra = ctx.extra.lock().unwrap().len();
    println!(
        "{{\"containers\":{},\"features\":{},\"buildings\":{},\"kept\":{},\"bytes\":{},\"relKept\":{},\"square\":{},\"squareTried\":{},\"relSquare\":{},\"relSquareTried\":{},\"relJoined\":{},\"areaSquare\":{},\"routed\":{},\"extraTiles\":{},\"relIncomplete\":{},\"relNoShape\":{},\"junctions\":{},\"junctionsLost\":{}}}",
        stats.containers.load(Ordering::Relaxed),
        stats.features.load(Ordering::Relaxed),
        stats.buildings.load(Ordering::Relaxed),
        stats.kept.load(Ordering::Relaxed),
        stats.bytes.load(Ordering::Relaxed),
        ctx.rel_kept(),
        stats.square.load(Ordering::Relaxed),
        stats.square_tried.load(Ordering::Relaxed),
        rel_square[0],
        rel_square[1],
        rel_square[2],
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
        "point cache ({point_mb} MB): {} hits, {} misses, {} evicted, {:.0} MB at most, {entries} tiles ({:.0} MB) at the end; {} of {} ways' points worked out ({} not on the tile grid)",
        ld(&st.hits),
        ld(&st.misses),
        ld(&st.evictions),
        ld(&st.peak_bytes) as f64 / 1e6,
        held as f64 / 1e6,
        ld(&points::WAYS_MADE),
        ld(&points::WAYS),
        ld(&points::WAYS_ODD)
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
        let pts = points::points_of(&tile, &strings, is_tag);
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
    use super::{clean, hilbert, is_tag};
    use crate::tile::Str;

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
        // What a generator or a plant runs on is kept (#1449), whatever's become of it.
        for k in ["generator:source", "plant:source", "disused:generator:source", "was:plant:source"] {
            assert!(!is_noise(k), "{k}");
        }
        for k in ["generator:output:source", "xplant:source", "plant:name:source", "source:generator:source"] {
            assert!(is_noise(k), "{k}");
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
            assert!(!kv.iter().any(|(k, _)| is_tag(k)), "{kv:?}");
        }
        let pier = t(&[("man_made", "pier"), ("geodesk:duplicate", "yes")]);
        assert_eq!(clean(&pier).unwrap(), v(&[("man_made", "pier")]));
    }

    // A feature keeps every tag; one with only noise is kept too (#1531), one with only GeoDesk's not.
    #[test]
    fn noise_kept_beside_other_tags() {
        let v = |kv: &[(&str, &str)]| -> Vec<(Str, Str)> { kv.iter().map(|(k, v)| (Str::from(*k), Str::from(*v))).collect() };
        let road = v(&[("highway", "residential"), ("source", "survey"), ("tiger:reviewed", "no"), ("maxspeed:source", "sign"), ("created_by", "JOSM")]);
        assert_eq!(clean(&std::sync::Arc::new(road.clone())).unwrap(), road);
        assert_eq!(clean(&std::sync::Arc::new(road[1..].to_vec())).unwrap(), road[1..].to_vec());
        let left = v(&[("source", "Bing;USGS-LULC"), ("geodesk:duplicate", "yes")]);
        assert_eq!(clean(&std::sync::Arc::new(left)).unwrap(), v(&[("source", "Bing;USGS-LULC")]));
        assert!(clean(&std::sync::Arc::new(v(&[("geodesk:orphan", "yes")]))).is_none());
        assert!(is_tag("source") && !is_tag("geodesk:duplicate") && !is_tag(""));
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
