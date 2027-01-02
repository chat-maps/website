// SPDX-License-Identifier: AGPL-3.0-only
//! A cut's by-kind copy (#1060): its blocks that meet the region, from the build's list for cuts
//! (kinds.cut.N.bin), kept where the build has them, less what in them misses the region (trim.rs),
//! and trees over them made here (goblin-rs kindscut), as the build makes its own.
use crate::cut::{step, Bigs};
use crate::net::{each, in_parts, part_at, runs, RUN_MAX};
use crate::reach::Box4;
use crate::trim::Trimmer;
use goblin_rs::kindspieces::{pieces_of, MORE, NAMES, SUMS};
use furfle_sql::{unpack::unpack, Res};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

/// What of a cut's index.json it makes, and its huge shapes kept as their outline alone.
pub struct Copy {
    pub said: Value,
    pub left: Vec<String>,
    pub blocks: usize,
}

pub fn varint(b: &mut &[u8]) -> Res<u64> {
    let (mut n, mut s) = (0, 0);
    loop {
        let (&c, rest) = b.split_first().ok_or("the by-kind copy's root: cut short")?;
        *b = rest;
        n |= ((c & 127) as u64) << s;
        s += 7;
        if c < 128 {
            return Ok(n);
        }
    }
}
fn parsed(what: &str, b: &[u8]) -> Res<Value> {
    serde_json::from_slice(b).map_err(|e| format!("{what}: {e}"))
}
fn starts(v: &Value) -> Vec<u64> {
    v.as_array().into_iter().flatten().filter_map(|v| v.as_u64()).collect()
}
fn four(v: &Value) -> Box4 {
    [0, 1, 2, 3].map(|i| v[i].as_f64().unwrap_or(f64::NAN))
}

pub fn keep(trimmer: &Trimmer, index: &Value, bigs: &Bigs, say: &(dyn Fn(&str, usize, usize) + Sync)) -> Res<Option<Copy>> {
    let (to, region, dicts) = (trimmer.to, trimmer.region, trimmer.dicts);
    let (kinds, net) = (&index["kinds"], &to.net);
    let (Some(root_file), false) = (kinds["root"].as_str(), kinds["cut"].is_null()) else { return Ok(None) };
    // The list's directory, then its pieces that meet the region, then their entries that do.
    let lists = starts(&kinds["cut"]["parts"]);
    if lists.is_empty() {
        return Err("this build is older than this program cuts (its by-kind copy's list for cuts is one file, #1119)".into());
    }
    let listed = |at: u64, n: u64| -> Res<Vec<u8>> {
        let parts = in_parts(&lists, (at, n)).into_iter().map(|(i, at, n)| net.get(&format!("kinds.cut.{i}.bin"), Some((at, n)))).collect::<Res<Vec<_>>>()?;
        Ok(parts.concat())
    };
    let n = u32::from_le_bytes(listed(0, 8)?[4..8].try_into().unwrap()) as u64;
    let dir = listed(8, 20 * n)?;
    let mut at = 8 + 20 * n;
    let mut pieces = Vec::new();
    for e in dir.chunks_exact(20) {
        let word = |i: usize| -> [u8; 4] { e[4 * i..4 * i + 4].try_into().unwrap() };
        let len = u32::from_le_bytes(word(4)) as u64;
        if region.meets(&[0, 1, 2, 3].map(|i| f32::from_le_bytes(word(i)) as f64)) {
            pieces.push((at, len));
        }
        at += len;
    }
    let (found, done) = (Mutex::new(Vec::new()), std::sync::atomic::AtomicUsize::new(0));
    let list = runs(pieces.clone(), RUN_MAX, |x| part_at(&lists, x));
    each(&list, |&(s, len)| {
        let raw = listed(s, len)?;
        for &(a, n) in &pieces[pieces.partition_point(|p| p.0 < s)..pieces.partition_point(|p| p.0 < s + len)] {
            let Value::Array(l) = parsed("the by-kind copy's list", &unpack(net, dicts, &raw[(a - s) as usize..(a + n - s) as usize]).map_err(|e| format!("the by-kind copy's list, at {a}: {e}"))?)? else { continue };
            let mine: Vec<Value> = l.into_iter().filter(|r| region.meets(&four(&r[0]))).collect();
            found.lock().unwrap().extend(mine);
        }
        say("copy's list", done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1, list.len());
        Ok(())
    })?;
    let mut entries = found.into_inner().unwrap();
    entries.sort_by_key(|r| r[1].as_u64());
    // The root: the pack's parts, the copy's keys, and the kinds' names (in its pieces, a top
    // ref's apiece: those of the kinds kept).
    let root = Root::read(&unpack(net, dicts, &net.get(root_file, None)?)?)?;
    let ids: BTreeSet<u64> = entries.iter().filter_map(|r| r[8][0].as_u64()).collect();
    let names = Mutex::new(BTreeMap::new());
    // (From the split's names, #1549: `every` a piece, newline-joined.)
    let file = root.said["split"]["names"].as_str().unwrap_or("kinds.names.bin");
    let every = root.said["split"]["every"].as_u64().unwrap_or(512).max(1);
    let want: BTreeSet<usize> = ids.iter().map(|k| (k / every) as usize).filter(|&i| i < root.names.len()).collect();
    let list: Vec<(u64, u64)> = want.iter().map(|&i| root.names[i]).collect();
    each(&runs(list, RUN_MAX, |_| 0), |&(s, len)| {
        let raw = net.get(file, Some((s, len)))?;
        for i in want.iter().copied().filter(|&i| root.names[i].0 >= s && root.names[i].0 + root.names[i].1 <= s + len) {
            let (a, n) = root.names[i];
            let text = String::from_utf8(unpack(net, dicts, &raw[(a - s) as usize..(a + n - s) as usize])?).map_err(|e| format!("the by-kind copy's names: {e}"))?;
            let first = i as u64 * every;
            for (k, name) in (first..).zip(text.split('\n')).filter(|(k, _)| ids.contains(k)) {
                names.lock().unwrap().insert(k, Value::from(name));
            }
        }
        Ok(())
    })?;
    // The blocks, kept where the build has them.
    // (And each one's coarse twin, #1197, [at, bytes]: where the build has it, trimmed as its block is.)
    let twin = |r: &Value| r.get(11).and_then(|c| Some((c[0].as_u64()?, c[1].as_u64()?)));
    let blocks = entries
        .iter()
        .filter_map(|r| Some((r[1].as_u64()?, r[2].as_u64()?, twin(r), !region.holds(&four(&r[0])))))
        .flat_map(|(at, len, twin, edge)| std::iter::once((at, len, edge)).chain(twin.map(|(a, n)| (a, n, edge))))
        .collect();
    let done = std::sync::atomic::AtomicUsize::new(0);
    let empty = trimmer.keep("kinds", &root.parts, blocks, |x| part_at(&root.parts, x), |_, of| say("copy", done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1, of))?;
    entries.retain(|r| r[1].as_u64().is_none_or(|at| !empty.contains(&at)));
    // Their huge shapes (#1059): a block meets the region, but some of its rows may not, and their
    // shapes may be in no tile the cut has. Kept as the tiles' are, or their outline alone.
    let left = bigs.of_blocks(to, region, dicts, entries.iter().map(|r| &r[5]))?;
    // Its trees, as the build makes them, its kinds numbered anew (in the build's order).
    let number: BTreeMap<u64, usize> = ids.iter().enumerate().map(|(i, k)| (*k, i)).collect();
    for r in &mut entries {
        let k = number[&r[8][0].as_u64().unwrap_or(0)];
        r[8] = json!([k, k]);
    }
    // (Its directories' file: past the build's last part, whatever its size.)
    let start = root.parts.last().copied().unwrap_or(0) + (1 << 34);
    let names = names.into_inner().unwrap();
    let count = entries.len();
    let input = json!({ "start": start, "dictionaries": index["dictionaries"], "parts": root.parts, "kinds": names.values().collect::<Vec<_>>(), "keys": root.said["keys"], "covers": root.said["covers"], "entries": entries });
    let path = |f: &str| to.out.join(f);
    let fail = |e: std::io::Error| format!("{}: {e}", to.out.display());
    std::fs::write(path("kinds.cut.in.json"), input.to_string()).map_err(fail)?;
    drop(input);
    // (And their tag index, #1053, made there of the blocks; from the build's, only its root, 1 MB
    // of the planet's 900: what each key has outside the copy.)
    if let Some(n) = kinds["tags"]["root"].as_u64() {
        std::fs::write(path("tags.root.in"), net.get("tags.0.bin", Some((0, n)))?).map_err(fail)?;
    }
    say("copy's index", 0, 1);
    step(&["kindscut", &to.out.to_string_lossy()], &[])?;
    let whole = parsed("kinds.json", &std::fs::read(path("kinds.json")).map_err(fail)?)?;
    let (split, tops) = pieces_of(&whole)?;
    std::fs::write(path(NAMES), split.names).and_then(|_| std::fs::write(path(SUMS), split.sums)).and_then(|_| std::fs::write(path("kinds.root.bin"), tops)).map_err(fail)?;
    // (Not kinds.json: a reader reads the root and its pieces alone.)
    for f in ["kinds.cut.in.json", "tags.root.in", "kinds.json"] {
        let _ = std::fs::remove_file(path(f));
    }
    let tags = &whole["tags"];
    to.made(&format!("kinds.{}.pack", root.parts.len()))?;
    to.made(NAMES)?;
    to.made(SUMS)?;
    to.made("kinds.root.bin")?;
    for i in 0..starts(&tags["parts"]).len() {
        to.made(&format!("tags.{i}.bin"))?;
    }
    say("copy's index", 1, 1);
    let mut said = json!({ "version": 3, "root": "kinds.root.bin" });
    if !tags.is_null() {
        said["tags"] = tags.clone();
    }
    // (Its small areas are in blocks of their own, as the build's are, #1242.)
    if !kinds["split"].is_null() {
        said["split"] = kinds["split"].clone();
    }
    // (Its records' last edits, found among its tiles', #1263.)
    if !whole["meta"].is_null() {
        for f in ["kmeta.bin", "kmeta.list.bin", "kmeta.top.bin"] {
            to.made(f)?;
        }
        said["meta"] = whole["meta"].clone();
    }
    Ok(Some(Copy { said, left, blocks: count }))
}

/// The build's own root (js/goblin/kindsroot.js decodeRoot): what a cut wants of it.
struct Root {
    said: Value,
    parts: Vec<u64>,
    /// The split's pieces of the kinds' names (goblin-rs kindspieces.rs): each's start and length.
    names: Vec<(u64, u64)>,
}
impl Root {
    fn read(b: &[u8]) -> Res<Root> {
        let mut left = b;
        let n = varint(&mut left)? as usize;
        let said = parsed("the by-kind copy's root", left.get(..n).ok_or("the by-kind copy's root: cut short")?)?;
        left = &left[n..];
        let mut get = || varint(&mut left);
        let (k, most) = (get()?, get()?);
        let mut start = 0;
        let mut parts = Vec::new();
        for _ in 0..k {
            start += most - get()?;
            parts.push(start);
        }
        // (Its top refs: passed.)
        let more = MORE.iter().filter(|m| said[m.0].is_boolean()).count();
        for _ in 0..get()? {
            for _ in 0..11 + more {
                get()?; // (its box, where it is, its length, level, base, dirBase and names)
            }
        }
        // (No piece of each top ref's, since #1549: the split's, #1512, its pieces of names.)
        if get()? != 0 || !said["split"].is_object() {
            return Err("this build is older than this program cuts (its by-kind copy has no split names, #1549)".into());
        }
        let (mut names, mut at) = (Vec::new(), 0);
        for _ in 0..get()? {
            let len = get()?;
            names.push((at, len));
            at += len;
        }
        Ok(Root { said, parts, names })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // (What the page's reader makes of it: test/furfle-cut.test.mjs.)
    #[test]
    fn a_root_reads_back_as_written() {
        let whole = json!({ "version": 3, "parts": [0, 4_000_000, 1u64 << 35], "keys": ["a"], "covers": { "x": 1 }, "kinds": ["a=1", "a=2", "b=1"],
            "refs": [[[-80.5, 43.1, -80.1, 43.5], 100, 50, [1, 2, { "a": [["1", 1, 2], [null, 1, 2, 4]] }, [[["b", "c"], [[true, 1, 2, 4, 8]]]], [["z", 1, 2]]], 1, [], 0, 0, [0, 1], 7, 3, null, 5], [[-81.0, 43.0, -80.0, 44.0], 5, 9, null, 0, [["r", 1, "g", 5, 6]], 2, 1, [2, 2], 9, 200, null, 300]] });
        let (split, root) = pieces_of(&whole).unwrap();
        let r = Root::read(&goblin_rs::pack::unpack(&root)).unwrap();
        assert_eq!(r.parts, [0, 4_000_000, 1 << 35]);
        assert_eq!(r.said["ends"], Value::Null);
        assert_eq!(r.said["split"], json!({ "names": NAMES, "sums": SUMS, "every": 512, "version": 2, "firsts": ["a=1"] }));
        assert_eq!(r.said["big"], json!({ "1": [["r", 1, "g", 5, 6]] }));
        assert_eq!(r.names, [(0, split.names.len() as u64)]);
        assert_eq!(String::from_utf8(goblin_rs::pack::unpack(&split.names)).unwrap(), "a=1\na=2\nb=1");
        // (Three keys, a bucket each, and the rest: test/furfle-cut.test.mjs reads them as the map does.)
        assert_eq!((split.bucket_lengths.len(), split.sums.len() as u64), (3, split.bucket_lengths.iter().sum::<u64>() + split.rest_length));
    }
}
