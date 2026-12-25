// SPDX-License-Identifier: AGPL-3.0-only
// goblin-rs churn BASE WORK...: what builds changed from BASE's (#432): each a pipeline.sh
// WORK with its record's hashes (WORK/baseline/hashes, goblin-rs hashes). A table, a line a
// build; then, for each, the files it changed and why, where that's known.
//
// A file changed is one to upload: not at that path in BASE with those bytes. A piece (a
// tile's theme, a block) changed is one BASE has nowhere: a block that only moved isn't.
// "new" is the bytes BASE has nowhere, in any file: about what an edit has to cost, however
// its files are cut. Its files' MB far above it: big files for small changes. Itself far
// above what the edit says: something a whole build numbers, ranks or lists has moved.

use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use rayon::prelude::*;
use std::path::{Path, PathBuf};

/// A file's bytes in runs of ~100, cut where the bytes say (a rolling hash), so that a run
/// moved is the same run: each one's hash and length.
fn runs(path: &Path) -> Vec<(u64, u32)> {
    let b = std::fs::read(path).unwrap_or_else(|e| panic!("churn: {}: {e}", path.display()));
    let (mut out, mut from, mut h) = (Vec::new(), 0, 0u64);
    for (i, &x) in b.iter().enumerate() {
        // (The last 64 bytes, each one's say shifted out after them.)
        h = (h << 1).wrapping_add((x as u64 + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let n = i + 1 - from;
        if n >= 1024 || n >= 32 && h >> 58 == 0 {
            out.push((xxhash_rust::xxh3::xxh3_64(&b[from..=i]), n as u32));
            from = i + 1;
        }
    }
    if from < b.len() {
        out.push((xxhash_rust::xxh3::xxh3_64(&b[from..]), (b.len() - from) as u32));
    }
    out
}

struct Build {
    work: PathBuf,
    name: String,
    /// Path -> its sha256 and size.
    files: BTreeMap<String, (String, u64)>,
    /// A tile's quadkey -> its pieces' hashes, by what they are.
    tiles: HashMap<String, Vec<(&'static str, String)>>,
    /// Each block of the by-kind copy, the named areas and the name index's tables.
    blocks: BTreeMap<String, Vec<[u8; 8]>>,
    /// Lists a whole build shares, which an edit can reorder: name -> list.
    lists: Vec<(&'static str, Vec<String>)>,
}

fn json(p: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(p).unwrap_or_else(|e| panic!("churn: {}: {e}", p.display()))).unwrap()
}

fn read(work: &str) -> Build {
    let work = Path::new(work);
    let hashes = work.join("baseline/hashes");
    let text = |f: &str| std::fs::read(hashes.join(f)).unwrap_or_else(|e| panic!("churn: {}: {e} (a build's record: tools/goblin/baseline.sh)", hashes.join(f).display()));
    let mut files = BTreeMap::new();
    for l in String::from_utf8(text("files.sha256")).unwrap().lines() {
        let (sha, path) = l.split_once("  ").unwrap();
        // (Beside the packs, not uploaded.)
        if path.contains("/keycounts.json.") {
            continue;
        }
        files.insert(path.to_string(), (sha.to_string(), std::fs::metadata(work.join(path)).map_or(0, |m| m.len())));
    }
    let mut tiles = HashMap::new();
    for l in String::from_utf8(crate::gzip::unpack(&text("tiles.tsv.zst"))).unwrap().lines() {
        // quadkey, zoom, tip, bytes, head, way names, poi's pieces, the other themes, huge shapes
        let f: Vec<&str> = l.split('\t').collect();
        let themes = &crate::themes::THEMES;
        let what = |i: usize| match (i, f.len() - 1 - i) {
            (4, _) => "head",
            (5, _) => "way names",
            (_, 0) => "huge shapes",
            (_, e) if e < themes.len() => themes[themes.len() - e],
            _ => "poi",
        };
        tiles.insert(f[0].to_string(), (4..f.len()).filter(|&i| f[i] != "-").map(|i| (what(i), f[i].to_string())).collect());
    }
    let eights = |b: Vec<u8>| b.chunks_exact(8).map(|c| c.try_into().unwrap()).collect::<Vec<[u8; 8]>>();
    let mut blocks = BTreeMap::new();
    for (stem, name) in [("kinds", "by-kind copy"), ("areas", "named areas")] {
        if hashes.join(format!("{stem}.bin")).exists() {
            blocks.insert(name.to_string(), eights(text(&format!("{stem}.bin"))));
        }
    }
    for e in std::fs::read_dir(hashes.join("names")).into_iter().flatten().flatten() {
        let n = e.file_name().into_string().unwrap();
        blocks.insert(format!("names' {}", n.trim_end_matches(".bin")), eights(std::fs::read(e.path()).unwrap()));
    }
    let strings = |v: &Value| v.as_array().map(|l| l.iter().map(|s| s.to_string()).collect()).unwrap_or_default();
    let mut lists = Vec::new();
    let ni = work.join("names/index.json");
    if ni.exists() {
        let ni = json(&ni);
        lists.push(("names' kinds (each one's place is its code)", strings(&ni["kinds"])));
        lists.push(("names' address kinds", strings(&ni["addrkinds"])));
    }
    let index = json(&work.join("themed/index.json"));
    if let Some(f) = index["kinds"]["index"].as_str() {
        let k = json(&work.join("themed").join(f));
        lists.push(("the by-kind copy's kinds", strings(&k["kinds"])));
        for (key, name) in [("covers", "what the by-kind copy covers"), ("keys", "the by-kind copy's keys")] {
            lists.push((name, vec![k[key].to_string()]));
        }
    }
    Build { work: work.to_path_buf(), name: work.file_name().unwrap().to_string_lossy().into_owned(), files, tiles, blocks, lists }
}

/// How many of b's are none of a's (each of a's taken once).
fn new_in<T: Eq + std::hash::Hash>(a: impl Iterator<Item = T>, b: impl Iterator<Item = T>) -> usize {
    let mut left: HashMap<T, usize> = HashMap::new();
    a.for_each(|x| *left.entry(x).or_default() += 1);
    b.filter(|x| match left.get_mut(x) {
        Some(n) if *n > 0 => {
            *n -= 1;
            false
        }
        _ => true,
    })
    .count()
}

struct Diff {
    /// Each changed: its bytes, and how many of them are new.
    files: Vec<(String, u64, u64)>,
    gone: usize,
    tiles: usize,
    pieces: BTreeMap<&'static str, usize>,
    blocks: BTreeMap<String, (usize, usize)>,
    lists: Vec<String>,
}

fn diff(a: &Build, b: &Build, had: &HashSet<u64>) -> Diff {
    let files = b.files.iter().filter(|(p, (sha, _))| a.files.get(*p).is_none_or(|f| f.0 != *sha)).collect::<Vec<_>>()
        .into_par_iter()
        .map(|(p, (_, n))| (p.clone(), *n, runs(&b.work.join(p)).iter().filter(|r| !had.contains(&r.0)).map(|r| r.1 as u64).sum()))
        .collect();
    let gone = a.files.keys().filter(|p| !b.files.contains_key(*p)).count();
    let (mut tiles, mut pieces) = (0, BTreeMap::new());
    let none = Vec::new();
    for (q, list) in &b.tiles {
        let was = a.tiles.get(q).unwrap_or(&none);
        // (A tile in A and not in B: its neighbours', and the index's, to say.)
        if was != list {
            tiles += 1;
        }
        for what in list.iter().map(|x| x.0).collect::<std::collections::BTreeSet<_>>() {
            let of = |l: &'static str, v: &Vec<(&'static str, String)>| v.iter().filter(|x| x.0 == l).map(|x| x.1.clone()).collect::<Vec<_>>();
            let n = new_in(of(what, was).into_iter(), of(what, list).into_iter());
            if n > 0 {
                *pieces.entry(what).or_default() += n;
            }
        }
    }
    let nothing = Vec::new();
    let blocks = b.blocks.iter().map(|(n, l)| (n.clone(), (new_in(a.blocks.get(n).unwrap_or(&nothing).iter(), l.iter()), l.len()))).collect();
    let mut lists = Vec::new();
    for (name, now) in &b.lists {
        let Some((_, was)) = a.lists.iter().find(|l| l.0 == *name) else { continue };
        if was != now {
            let moved = (0..was.len().max(now.len())).filter(|&i| was.get(i) != now.get(i)).count();
            lists.push(if now.len() == 1 && was.len() == 1 { format!("{name}: changed") } else { format!("{name}: {moved} of {} not where they were", now.len()) });
        }
    }
    Diff { files, gone, tiles, pieces, blocks, lists }
}

fn mb(n: u64) -> String {
    format!("{:.1}", n as f64 / 1e6)
}

pub fn run(base: &str, works: &[String]) {
    let a = read(base);
    let had: HashSet<u64> = a.files.keys().collect::<Vec<_>>().into_par_iter().flat_map_iter(|p| runs(&a.work.join(p)).into_iter().map(|r| r.0)).collect();
    let total: u64 = a.files.values().map(|f| f.1).sum();
    let count = |d: &Diff, f: &dyn Fn(&str) -> bool| d.blocks.iter().filter(|(n, _)| f(n)).fold((0, 0), |s, (_, x)| (s.0 + x.0, s.1 + x.1));
    println!("from {} ({} files, {} MB), what changed:", a.name, a.files.len(), mb(total));
    println!("{:20} {:>9} {:>9} {:>9} {:>6} {:>8} {:>12} {:>12}", "", "files", "MB", "new", "tiles", "pieces", "by-kind", "names");
    let diffs: Vec<(Build, Diff)> = works.iter().map(|w| { let b = read(w); let d = diff(&a, &b, &had); (b, d) }).collect();
    let of = |x: (usize, usize)| format!("{}/{}", x.0, x.1);
    for (b, d) in &diffs {
        let size: u64 = d.files.iter().map(|f| f.1).sum();
        let copies = count(d, &|n| !n.starts_with("names'"));
        let names = count(d, &|n| n.starts_with("names'"));
        println!("{:20} {:>9} {:>9} {:>9} {:>6} {:>8} {:>12} {:>12}", b.name, of((d.files.len(), b.files.len())), mb(size), format!("{:.3}", d.files.iter().map(|f| f.2).sum::<u64>() as f64 / 1e6), d.tiles, d.pieces.values().sum::<usize>(), of(copies), of(names));
    }
    for (b, d) in &diffs {
        println!("\n{}:{}", b.name, if d.files.is_empty() && d.gone == 0 { " the same, every file" } else { "" });
        for l in &d.lists {
            println!("  ! {l}");
        }
        if !d.pieces.is_empty() {
            println!("  tiles' pieces: {}", d.pieces.iter().map(|(w, n)| format!("{w} {n}")).collect::<Vec<_>>().join(", "));
        }
        let changed: Vec<String> = d.blocks.iter().filter(|(_, x)| x.0 > 0).map(|(n, x)| format!("{n} {}/{}", x.0, x.1)).collect();
        if !changed.is_empty() {
            println!("  blocks: {}", changed.join(", "));
        }
        if d.gone > 0 {
            println!("  files gone: {}", d.gone);
        }
        let mut files = d.files.clone();
        files.sort_by(|a, b| b.2.cmp(&a.2).then(b.1.cmp(&a.1)).then(a.0.cmp(&b.0)));
        for (p, n, new) in files.iter().take(12) {
            println!("  {:>9} MB, {:>9} new  {p}", format!("{:.3}", *n as f64 / 1e6), format!("{:.3}", *new as f64 / 1e6));
        }
        if files.len() > 12 {
            println!("  and {} files more, {} MB", files.len() - 12, mb(files[12..].iter().map(|f| f.1).sum()));
        }
    }
}
