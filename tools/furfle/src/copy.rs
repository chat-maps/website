// SPDX-License-Identifier: AGPL-3.0-only
//! A cut's by-kind copy (#1060): its blocks that meet the region, from the build's list for cuts
//! (kinds.cut.N.bin), kept where the build has them, less what in them misses the region (trim.rs),
//! and trees over them made here (goblin-rs kindscut), as the build makes its own.
use crate::cut::{step, Bigs};
use crate::net::{each, in_parts, part_at, runs, RUN_MAX};
use crate::reach::Box4;
use crate::trim::Trimmer;
use furfle_sql::{mercator, unpack::unpack, Res};
use rayon::prelude::*;
use serde_json::{json, Map, Value};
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
// (The copy's root and pieces: packed as the build's, zstd, tools/goblin/kindspieces.mjs, #1190.)
fn pack(b: &[u8]) -> Vec<u8> {
    goblin_rs::pack::pack_small(b)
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
    let tops: Vec<_> = root.tops.iter().filter(|t| ids.range(t.lo..=t.hi).next().is_some()).collect();
    let names = Mutex::new(BTreeMap::new());
    // (From the split's names, where the build has them, #1549: `every` a piece, newline-joined.)
    if !root.names.is_empty() {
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
    }
    let tops: Vec<_> = if root.names.is_empty() { tops } else { Vec::new() };
    let file = root.said["file"].as_str().unwrap_or("kinds.pieces.bin");
    each(&runs(tops.iter().map(|t| (t.at, t.len)).collect(), RUN_MAX, |_| 0), |&(s, len)| {
        let raw = net.get(file, Some((s, len)))?;
        for t in tops.iter().filter(|t| t.at >= s && t.at + t.len <= s + len) {
            let p = parsed("the by-kind copy's kinds", &unpack(net, dicts, &raw[(t.at - s) as usize..(t.at + t.len - s) as usize])?)?;
            for (k, name) in (t.lo..).zip(p[1].as_array().into_iter().flatten()).filter(|(k, _)| ids.contains(k)) {
                names.lock().unwrap().insert(k, name.clone());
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
    let (pieces, tops) = pieces_of(&whole)?;
    std::fs::write(path("kinds.pieces.bin"), pieces).and_then(|_| std::fs::write(path("kinds.root.bin"), tops)).map_err(fail)?;
    // (Not kinds.json: a reader reads the root and its pieces alone.)
    for f in ["kinds.cut.in.json", "tags.root.in", "kinds.json"] {
        let _ = std::fs::remove_file(path(f));
    }
    let tags = &whole["tags"];
    to.made(&format!("kinds.{}.pack", root.parts.len()))?;
    to.made("kinds.pieces.bin")?;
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

/// kinds.json's refs' summaries and kind names, a piece each, and the rest, the root
/// (tools/goblin/kindspieces.mjs, js/goblin/kindsroot.js): their two files.
fn pieces_of(whole: &Value) -> Res<(Vec<u8>, Vec<u8>)> {
    let none = Vec::new();
    let list = |k: &str| whole[k].as_array().unwrap_or(&none);
    let (refs, kinds) = (list("refs"), list("kinds"));
    let of = |r: &Value| (r[8][0].as_u64().unwrap_or(0) as usize, r[8][1].as_u64().unwrap_or(0) as usize);
    let bufs: Vec<Vec<u8>> = refs.par_iter().map(|r| { let (lo, hi) = of(r); pack(json!([r[3], kinds[lo..=hi]]).to_string().as_bytes()) }).collect();
    let mut said = Map::new();
    said.insert("version".into(), whole["version"].clone());
    for k in ["keys", "covers"] {
        if !whole[k].is_null() {
            said.insert(k.into(), whole[k].clone());
        }
    }
    said.insert("file".into(), "kinds.pieces.bin".into());
    said.insert("count".into(), kinds.len().into());
    said.insert("ends".into(), refs.iter().map(|r| { let (lo, hi) = of(r); json!([kinds[lo], kinds[hi]]) }).collect());
    let big: Map<String, Value> = refs.iter().enumerate().filter(|(_, r)| r[5].as_array().is_some_and(|b| !b.is_empty())).map(|(i, r)| (i.to_string(), r[5].clone())).collect();
    if !big.is_empty() {
        said.insert("big".into(), big.into());
    }
    let more: Vec<(&str, usize)> = MORE.into_iter().filter(|m| refs.first().is_some_and(|r| r[m.1].is_u64())).collect();
    said.extend(more.iter().map(|m| (m.0.into(), true.into())));
    // (kindsroot.js's encodeRoot.)
    let json = Value::Object(said).to_string();
    let mut out = Vec::new();
    let mut n = json.len();
    while n >= 128 {
        out.push(n as u8 | 128);
        n >>= 7;
    }
    out.push(n as u8);
    out.extend_from_slice(json.as_bytes());
    let mut put = |mut n: u64| {
        while n >= 128 {
            out.push(n as u8 | 128);
            n >>= 7;
        }
        out.push(n as u8);
    };
    let zig = |n: i64| if n < 0 { (-2 * n - 1) as u64 } else { 2 * n as u64 };
    let parts = starts(&whole["parts"]);
    let gaps: Vec<u64> = parts.iter().scan(0, |last, &s| { let g = s - *last; *last = s; Some(g) }).collect();
    let most = gaps.iter().copied().max().unwrap_or(0);
    put(parts.len() as u64);
    put(most);
    gaps.iter().for_each(|g| put(most - g));
    put(refs.len() as u64);
    let (mut cells, mut end, mut last) = ([0i64; 4], 0, 0);
    for r in refs {
        let num = |i: usize| r[i].as_u64().ok_or("kinds.json: a ref this doesn't read");
        let q = box_cells(&four(&r[0]));
        for (a, b) in q.iter().zip(cells) {
            put(zig(a - b));
        }
        cells = q;
        let (at, len) = (num(1)?, num(2)?);
        put(zig(at as i64 - end));
        end = (at + len) as i64;
        for n in [len, num(4)?, num(6)?, num(7)?] {
            put(n);
        }
        let (lo, hi) = of(r);
        put(zig(lo as i64 - last));
        put((hi - lo) as u64);
        for m in &more {
            put(num(m.1)?);
        }
        last = hi as i64;
    }
    put(bufs.len() as u64);
    bufs.iter().for_each(|b| put(b.len() as u64));
    Ok((bufs.concat(), pack(&out)))
}

const CELL: f64 = 64.0;
fn cell(x: i64, y: i64) -> [f64; 2] {
    [mercator::lon_from_x(x as f64 * CELL), mercator::lat_from_y(y as f64 * CELL)]
}
/// The tile grid's cells (js/goblin/codec.js), rounded out: the most west and south, the least
/// east and north, whose points hold the box.
fn box_cells(b: &Box4) -> [i64; 4] {
    const MAX: f64 = 85.0511287;
    let lon = |c: i64| cell(c, 0)[0];
    let lat = |c: i64| cell(0, c)[1];
    fn down(v: f64, of: &dyn Fn(i64) -> f64, about: f64) -> i64 {
        let mut c = (about / CELL).floor() as i64;
        while of(c) > v { c -= 1 }
        while of(c + 1) <= v { c += 1 }
        c
    }
    let up = |v: f64, of: &dyn Fn(i64) -> f64, about: f64| { let c = down(v, of, about); if of(c) < v { c + 1 } else { c } };
    let (s, n) = (b[1].clamp(-MAX, MAX), b[3].clamp(-MAX, MAX));
    [down(b[0], &lon, mercator::x_from_lon(b[0])), down(s, &lat, mercator::y_from_lat(s)), up(b[2], &lon, mercator::x_from_lon(b[2])), up(n, &lat, mercator::y_from_lat(n))]
}

/// What a ref has past its names, if the root says so, and its place in it (kindsroot.js).
const MORE: [(&str, usize); 3] = [("most", 9), ("pop", 10), ("long", 12)];

struct Top {
    at: u64,
    len: u64,
    lo: u64,
    hi: u64,
}
/// The build's own root (js/goblin/kindsroot.js decodeRoot): what a cut wants of it.
struct Root {
    said: Value,
    parts: Vec<u64>,
    tops: Vec<Top>,
    /// The split's pieces of the kinds' names (tools/goblin/kindssplit.mjs), where it has them.
    names: Vec<(u64, u64)>,
}
impl Root {
    fn read(b: &[u8]) -> Res<Root> {
        let unzig = |n: u64| if n % 2 == 1 { -((n / 2) as i64) - 1 } else { (n / 2) as i64 };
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
        // (Of a top ref: its kinds' names alone, which say where its piece is wanted.)
        let more = MORE.iter().filter(|m| said[m.0].is_boolean()).count();
        let (mut tops, mut last) = (Vec::new(), 0);
        for _ in 0..get()? {
            for _ in 0..9 {
                get()?; // (its box, where it is, its length, level, base and dirBase)
            }
            let lo = last + unzig(get()?);
            last = lo + get()? as i64;
            for _ in 0..more {
                get()?;
            }
            tops.push(Top { at: 0, len: 0, lo: lo as u64, hi: last as u64 });
        }
        // (Each top ref's piece: none since #1549, its names in the split's pieces alone.)
        let mut at = 0;
        let n = get()? as usize;
        if n != tops.len() && n != 0 {
            return Err("the by-kind copy's root: not one this reads".into());
        }
        for t in tops.iter_mut().take(n) {
            (t.at, t.len) = (at, get()?);
            at += t.len;
        }
        // (The split's, #1512: its pieces of names, each's start and length.)
        let mut names = Vec::new();
        if said["split"].is_object() {
            let mut at = 0;
            for _ in 0..get()? {
                let len = get()?;
                names.push((at, len));
                at += len;
            }
        }
        if n == 0 && names.is_empty() && !tops.is_empty() {
            return Err("the by-kind copy's root: no pieces of names".into());
        }
        Ok(Root { said, parts, tops, names })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // (What the page's reader makes of it: test/furfle-cut.test.mjs.)
    #[test]
    fn a_root_reads_back_as_written() {
        let whole = json!({ "version": 3, "parts": [0, 4_000_000, 1u64 << 35], "keys": ["a"], "covers": { "x": 1 }, "kinds": ["a=1", "a=2", "b=1"],
            "refs": [[[-80.5, 43.1, -80.1, 43.5], 100, 50, { "k": 1 }, 1, [], 0, 0, [0, 1], 7, 3, null, 5], [[-81.0, 43.0, -80.0, 44.0], 5, 9, null, 0, [["r", 1, "g", 5, 6]], 2, 1, [2, 2], 9, 200, null, 300]] });
        let (pieces, root) = pieces_of(&whole).unwrap();
        let r = Root::read(&goblin_rs::pack::unpack(&root)).unwrap();
        assert_eq!(r.parts, [0, 4_000_000, 1 << 35]);
        assert_eq!(r.said["ends"], json!([["a=1", "a=2"], ["b=1", "b=1"]]));
        assert_eq!(r.said["big"], json!({ "1": [["r", 1, "g", 5, 6]] }));
        assert_eq!(r.tops.iter().map(|t| (t.lo, t.hi)).collect::<Vec<_>>(), [(0, 1), (2, 2)]);
        let t = &r.tops[0];
        assert_eq!(parsed("", &goblin_rs::pack::unpack(&pieces[t.at as usize..(t.at + t.len) as usize])).unwrap(), json!([{ "k": 1 }, ["a=1", "a=2"]]));
        assert_eq!(r.tops[1].at + r.tops[1].len, pieces.len() as u64);
    }
    #[test]
    fn a_boxs_cells_hold_it_and_read_back_the_same() {
        let b = [-80.123456, 43.4, -80.1, 43.51234];
        let c = box_cells(&b);
        let (p, q) = (cell(c[0], c[1]), cell(c[2], c[3]));
        assert!(p[0] <= b[0] && p[1] <= b[1] && q[0] >= b[2] && q[1] >= b[3]);
        assert_eq!(box_cells(&[p[0], p[1], q[0], q[1]]), c);
    }
}
