// SPDX-License-Identifier: AGPL-3.0-only
// A goblin pack's parts cut where its tiles' places say, not every PART_MAX bytes (#432):
// tiles side by side (themed writes them in the quadtree's order, on a Hilbert curve) share
// a part of at most PART_MAX, which ends, past half full, before the tile whose quadkey's
// hash is lowest. So a tile that grows changes its own part and seldom another, not every
// part after it, and two builds' parts can be compared, uploaded, by what's in them.
// (Till #1103, a part was a cell's tiles, or a quarter of it if they didn't fit: 1.65 MB on
// average, 26,065 for the planet.)
// A tile bigger than PART_MAX is cut too (#534), between its pieces (head, way names, each
// theme, poi's pieces) and its huge shapes, as many as fit in a part: a cold read anywhere
// in a part is then quick (#339). (A piece or shape bigger than PART_MAX is a part alone.)
// The pack's bytes stay where they are in the whole (its tiles' offsets): only its files
// and index.json's `parts` change. In place, a part at a time (the old ones deleted once
// read): the disk it needs is a part's. Then index.json says `cut: "hash"`.
//   goblin-rs cellparts GOBLIN_DIR   [PART_MAX, default 8e6]
// (Was tools/goblin/cellparts.mjs.)

use crate::packparts::PackParts;
use crate::themed::{js_json, quadkey};
use serde_json::{Map, Value};
use std::io::Write;

/// Where a pack is cut between its tiles: their sizes and quadkeys -> each part's
/// [from, to) of them. Of the tiles a part could end before (half full or more, and at most
/// `max`), the one whose quadkey's hash is lowest: its place alone, so two builds' cuts soon
/// meet again after a tile that changed. (A tile bigger than `max` has a part of its own.)
pub fn tile_groups(sizes: &[u64], keys: &[String], max: u64) -> Vec<(usize, usize)> {
    let hashes: Vec<u32> = keys.iter().map(|k| xxhash_rust::xxh32::xxh32(k.as_bytes(), 0)).collect();
    let mut cuts = Vec::new();
    let mut from = 0usize;
    while from < sizes.len() {
        let (mut to, mut bytes) = (from + 1, sizes[from]);
        let mut best: Option<usize> = None;
        while to < sizes.len() {
            if bytes >= max / 2 && best.is_none_or(|b| hashes[to] < hashes[b]) {
                best = Some(to);
            }
            if bytes + sizes[to] > max {
                break;
            }
            bytes += sizes[to];
            to += 1;
        }
        // (All the rest, if they fit; or as many as do, if the next is too big for half.)
        let end = if to == sizes.len() { to } else { best.unwrap_or(to) };
        cuts.push((from, end));
        from = end;
    }
    cuts
}

/// A tile's cuts inside it: given where its units start (offsets from the tile's start, in
/// order, the first 0) and its size, the starts of its parts after the first: as many units
/// as fit in `max`, a unit bigger alone.
pub fn tile_cuts(units: &[u64], bytes: u64, max: u64) -> Vec<u64> {
    let mut cuts = Vec::new();
    let mut start = 0u64;
    for (k, &u) in units.iter().enumerate() {
        let end = units.get(k + 1).copied().unwrap_or(bytes);
        if u > start && end - start > max {
            cuts.push(u);
            start = u;
        }
    }
    cuts
}

/// A tile's units: offsets from its start where a piece or a huge shape begins.
fn units_of(t: &Value, pack: &PackParts) -> Vec<u64> {
    let u = |k: &str| t.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
    let offset = u("offset");
    let mut sizes = vec![u("head"), u("wayNames")];
    let chunks: Vec<u64> = t["chunks"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()).collect();
    match t.get("pieces").and_then(|p| p.as_array()) {
        Some(p) => {
            sizes.extend(p.iter().map(|v| v.as_u64().unwrap()));
            sizes.extend(&chunks[1..]);
        }
        None => sizes.extend(&chunks),
    }
    let mut units = Vec::new();
    let mut at = 0u64;
    for n in sizes {
        if n > 0 {
            units.push(at);
        }
        at += n;
    }
    // The huge shapes, after the themes: where each begins, by the head's list of them.
    let big = u("big");
    if big > 0 {
        let packed = pack.read(offset, u("head"));
        let head: Value = serde_json::from_slice(&crate::pack::unpack(&packed)).unwrap();
        // (Its own: not one another tile wrote, #930, its at negative.)
        let mut starts: Vec<u64> = head["big"].as_array().map(|l| l.iter().filter_map(|b| b[3].as_u64()).map(|a| at + a).collect()).unwrap_or_default();
        starts.push(at);
        starts.sort_unstable();
        starts.dedup();
        units.extend(starts.into_iter().filter(|&s| s < at + big));
    }
    units.sort_unstable();
    units.dedup();
    units
}

pub fn run(dir: &str) {
    let part_max = std::env::var("PART_MAX").ok().filter(|v| !v.is_empty()).map_or(8e6, |v| v.parse::<f64>().unwrap_or_else(|_| panic!("PART_MAX={v}"))) as u64;
    let text = std::fs::read_to_string(format!("{dir}/index.json")).unwrap_or_else(|e| panic!("cellparts: {dir}/index.json: {e}"));
    let index: Value = serde_json::from_str(&text).unwrap();
    let Some(tiles) = index["tiles"].as_array() else { panic!("cellparts: {dir}: its tiles in tiles.bin: list them in index.json (cellparts runs before tilesbin)") };
    let keys: Vec<String> = tiles.iter().map(quadkey).collect();
    let num = |t: &Value, k: &str| t[k].as_u64().unwrap();
    for i in 1..tiles.len() {
        if keys[i - 1] >= keys[i] {
            panic!("cellparts: {dir}: its tiles aren't in the quadtree's order (tile {}): convert it again (goblin-rs themed)", tiles[i]["tip"]);
        }
        if num(&tiles[i], "offset") != num(&tiles[i - 1], "offset") + num(&tiles[i - 1], "bytes") {
            panic!("cellparts: {dir}: its tiles aren't side by side in the pack");
        }
    }
    let old = PackParts::of_index(dir, &index).unwrap_or(PackParts { list: Vec::new() });
    let sizes: Vec<u64> = tiles.iter().map(|t| num(t, "bytes")).collect();
    let first = tiles.first().map_or(0, |t| num(t, "offset"));
    let base = old.list.first().map_or(0, |p| p.1);
    let total = tiles.last().map_or(0, |t| num(t, "offset") + num(t, "bytes"));
    // The new parts' starts: between tiles, and inside a tile too big for one.
    let mut starts: Vec<u64> = Vec::new();
    let mut split = 0usize;
    for (a, b) in tile_groups(&sizes, &keys, part_max) {
        let t = &tiles[a];
        let at = num(t, "offset") - first + base;
        starts.push(at);
        if b - a == 1 && sizes[a] > part_max {
            let inside = tile_cuts(&units_of(t, &old), sizes[a], part_max);
            split += 1;
            starts.extend(inside.into_iter().map(|c| at + c));
        }
    }
    // The bytes, into the new parts (as .new till all are written), the old parts deleted
    // once read past. Several at once (JOBS, default every core: one copy is far slower than
    // the disk), each taking the next part, at most WINDOW ahead of the first not yet
    // written, so that the old parts read past still go as it runs: the disk it needs is
    // about WINDOW parts'.
    let jobs = std::env::var("JOBS").ok().and_then(|v| v.parse::<usize>().ok()).unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get())).max(1);
    let window = jobs * 4;
    let ends: Vec<u64> = (0..starts.len()).map(|i| starts.get(i + 1).copied().unwrap_or(total)).collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    // (Which are written; the first not yet; the old parts deleted so far.)
    let state = std::sync::Mutex::new((vec![false; starts.len()], 0usize, 0usize));
    let moved = std::sync::Condvar::new();
    let p = crate::Phase::start("parts copied");
    std::thread::scope(|scope| {
        for _ in 0..jobs {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if i >= starts.len() {
                    break;
                }
                {
                    let mut st = state.lock().unwrap();
                    while i >= st.1 + window {
                        st = moved.wait(st).unwrap();
                    }
                }
                let mut out = std::io::BufWriter::new(std::fs::File::create(format!("{dir}/tiles.{i}.pack.new")).unwrap());
                let mut pos = starts[i];
                while pos < ends[i] {
                    let n = (ends[i] - pos).min(1 << 22);
                    out.write_all(&old.read(pos, n)).unwrap();
                    pos += n;
                }
                out.flush().unwrap();
                drop(out);
                let mut st = state.lock().unwrap();
                st.0[i] = true;
                while st.1 < starts.len() && st.0[st.1] {
                    st.1 += 1;
                }
                // (Every byte before the first part not yet written is copied.)
                let copied = if st.1 < starts.len() { starts[st.1] } else { total };
                while st.2 < old.list.len() && old.end_of(st.2) <= copied {
                    std::fs::remove_file(&old.list[st.2].0).unwrap();
                    st.2 += 1;
                }
                moved.notify_all();
            });
        }
    });
    let gone = state.into_inner().unwrap().2;
    for p in &old.list[gone..] {
        let _ = std::fs::remove_file(&p.0);
    }
    for i in 0..starts.len() {
        std::fs::rename(format!("{dir}/tiles.{i}.pack.new"), format!("{dir}/tiles.{i}.pack")).unwrap();
    }
    p.done();
    // index.json: its keys as they were, but `pack`; `parts` (their starts), `cut`.
    let mut o = Map::new();
    for (k, v) in index.as_object().unwrap() {
        if k != "pack" {
            o.insert(k.clone(), v.clone());
        }
    }
    o.insert("parts".into(), starts.iter().map(|&s| Value::from(s)).collect());
    o.insert("cut".into(), "hash".into());
    let mut s = String::new();
    js_json(&mut s, &Value::Object(o));
    std::fs::write(format!("{dir}/index.json"), s).unwrap();
    let mut lens: Vec<u64> = starts.iter().enumerate().map(|(i, &s)| starts.get(i + 1).copied().unwrap_or(total) - s).collect();
    lens.sort_unstable();
    let mb = |n: u64| n as f64 / 1e6;
    println!(
        "cellparts: {} parts -> {} (median {:.2} MB, the biggest {:.2} MB; {split} tiles over {:.1} MB cut inside)",
        old.list.len(),
        starts.len(),
        mb(lens.get(lens.len() / 2).copied().unwrap_or(0)),
        mb(lens.last().copied().unwrap_or(0)),
        mb(part_max)
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tiles in a row at zoom 6, of 1 to 100 bytes.
    fn row(n: u64) -> (Vec<u64>, Vec<String>) {
        (0..n).map(|i| (1 + i * 7919 % 100, format!("{}{}{}{}{}{}", i >> 10 & 3, i >> 8 & 3, i >> 6 & 3, i >> 4 & 3, i >> 2 & 3, i & 3))).unzip()
    }

    #[test]
    fn groups() {
        let keys: Vec<String> = ["", "0", "00", "01"].iter().map(|s| s.to_string()).collect();
        assert_eq!(tile_groups(&[], &[], 10), vec![]);
        assert_eq!(tile_groups(&[1, 1, 1, 1], &keys, 100), vec![(0, 4)]);
        // A tile bigger than any part: its own.
        assert_eq!(tile_groups(&[1, 50, 1, 1], &keys, 10), vec![(0, 1), (1, 2), (2, 4)]);
        // Every tile once, in order; none too full; each but the last ended half full, or as
        // the next tile didn't fit.
        let (sizes, keys) = row(4096);
        let cuts = tile_groups(&sizes, &keys, 1000);
        assert_eq!((cuts[0].0, cuts.last().unwrap().1), (0, 4096));
        assert!(cuts.windows(2).all(|w| w[0].1 == w[1].0));
        let bytes = |c: &(usize, usize)| sizes[c.0..c.1].iter().sum::<u64>();
        assert!(cuts.iter().all(|c| bytes(c) <= 1000));
        assert!(cuts[..cuts.len() - 1].iter().all(|c| bytes(c) >= 500));
    }

    #[test]
    fn a_tile_that_grows_changes_few_groups() {
        let (sizes, keys) = row(4096);
        let was: std::collections::HashSet<_> = tile_groups(&sizes, &keys, 1000).into_iter().collect();
        let changed: Vec<usize> = (0..4096)
            .map(|i| {
                let mut s = sizes.clone();
                s[i] += s[i] / 10 + 1;
                tile_groups(&s, &keys, 1000).iter().filter(|c| !was.contains(c)).count()
            })
            .collect();
        // (Of 270 or so.)
        assert!(changed.iter().sum::<usize>() < 4096 * 3 / 2, "{} on average", changed.iter().sum::<usize>() as f64 / 4096.0);
        assert!(*changed.iter().max().unwrap() < 20, "{} at most", changed.iter().max().unwrap());
    }

    #[test]
    fn inside_a_tile() {
        // Units at 0, 3, 5, 9, 20 of a 24-byte tile, parts of at most 6.
        assert_eq!(tile_cuts(&[0, 3, 5, 9, 20], 24, 6), vec![5, 9, 20]);
        // One unit bigger than a part: alone.
        assert_eq!(tile_cuts(&[0, 2, 30], 31, 6), vec![2, 30]);
        // All fit: no cut.
        assert_eq!(tile_cuts(&[0, 3], 6, 6), Vec::<u64>::new());
    }
}
