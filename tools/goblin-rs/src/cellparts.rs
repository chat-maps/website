// SPDX-License-Identifier: AGPL-3.0-only
// A goblin pack's parts cut at the quadtree's cells, not every PART_MAX bytes (#432): a
// cell's tiles (side by side: themed writes them in the quadtree's order, on a Hilbert curve) are a part of
// their own if they fit in PART_MAX, else its own tile is one, and each of its four cells
// is cut the same way. So a tile that grows changes its own part, not every part after it,
// and two builds' parts can be compared, uploaded, by what's in them.
// A tile bigger than PART_MAX is cut too (#534), between its pieces (head, way names, each
// theme, poi's pieces) and its huge shapes, as many as fit in a part: a cold read anywhere
// in a part is then quick (#339). (A piece or shape bigger than PART_MAX is a part alone.)
// The pack's bytes stay where they are in the whole (its tiles' offsets): only its files
// and index.json's `parts` change. In place, a part at a time (the old ones deleted once
// read): the disk it needs is a part's. Then index.json says `cut: "cells"`.
//   goblin-rs cellparts GOBLIN_DIR   [PART_MAX, default 4e6]
// (Was tools/goblin/cellparts.mjs.)

use crate::packparts::PackParts;
use crate::themed::{js_json, quadkey};
use serde_json::{Map, Value};
use std::io::Write;

/// Where a pack is cut at cells (js/goblin/parts.js cellCuts, as was): its tiles' sizes and
/// quadkeys -> each part's [from, to) of them.
pub fn cell_cuts(sizes: &[u64], keys: &[String], max: u64) -> Vec<(usize, usize)> {
    let mut sum = vec![0u64];
    for &n in sizes {
        sum.push(sum.last().unwrap() + n);
    }
    let mut cuts = Vec::new();
    fn walk(a: usize, b: usize, k: &str, sum: &[u64], keys: &[String], max: u64, cuts: &mut Vec<(usize, usize)>) {
        if a == b {
            return;
        }
        if sum[b] - sum[a] <= max || b - a == 1 {
            cuts.push((a, b));
            return;
        }
        let mut i = a;
        if keys[i] == k {
            cuts.push((i, i + 1)); // (the cell's own tile)
            i += 1;
        }
        for d in ['0', '1', '2', '3'] {
            let sub = format!("{k}{d}");
            let mut j = i;
            while j < b && keys[j].starts_with(&sub) {
                j += 1;
            }
            walk(i, j, &sub, sum, keys, max, cuts);
            i = j;
        }
        if i != b {
            panic!("cellparts: the tiles of cell \"{k}\" aren't all in it");
        }
    }
    walk(0, sizes.len(), "", &sum, keys, max, &mut cuts);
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
        let gz = pack.read(offset, u("head"));
        let head: Value = serde_json::from_slice(&crate::gzip::unpack(&gz)).unwrap();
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
    let part_max = std::env::var("PART_MAX").ok().filter(|v| !v.is_empty()).map_or(4e6, |v| v.parse::<f64>().unwrap_or_else(|_| panic!("PART_MAX={v}"))) as u64;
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
    // The new parts' starts: at cells, and inside a tile too big for one.
    let mut starts: Vec<u64> = Vec::new();
    let mut split = 0usize;
    for (a, b) in if tiles.is_empty() { Vec::new() } else { cell_cuts(&sizes, &keys, part_max) } {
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
    o.insert("cut".into(), "cells".into());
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

    #[test]
    fn cells() {
        let keys: Vec<String> = ["", "0", "00", "01", "1", "2", "20", "21", "3"].iter().map(|s| s.to_string()).collect();
        let sizes = [5, 3, 3, 3, 4, 2, 6, 6, 1];
        assert_eq!(cell_cuts(&sizes, &keys, 100), vec![(0, 9)]);
        // (The world's tile, then cells 0, 1, 2 and 3; cell 2's own and its cells, apart.)
        let ten = vec![(0, 1), (1, 4), (4, 5), (5, 6), (6, 7), (7, 8), (8, 9)];
        assert_eq!(cell_cuts(&sizes, &keys, 10), ten);
        // A tile bigger than any part: its own.
        assert_eq!(cell_cuts(&[50], &["0".to_string()], 10), vec![(0, 1)]);
        // One that grows: its cell's parts change, no other's (by size, all after it would).
        let grown: Vec<u64> = sizes.iter().enumerate().map(|(i, &n)| if i == 7 { 7 } else { n }).collect();
        assert_eq!(cell_cuts(&grown, &keys, 10), ten);
        let more: Vec<u64> = sizes.iter().enumerate().map(|(i, &n)| if i == 2 { 6 } else { n }).collect();
        assert_eq!(cell_cuts(&more, &keys, 10), (0..9).map(|i| (i, i + 1)).collect::<Vec<_>>());
    }

    #[test]
    #[should_panic(expected = "aren't all in it")]
    fn cells_out_of_order() {
        let keys: Vec<String> = ["", "1", "0"].iter().map(|s| s.to_string()).collect();
        cell_cuts(&[1, 1, 1], &keys, 1);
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
