// SPDX-License-Identifier: AGPL-3.0-only
// A build's hashes, for comparing two builds exactly (#432): what changed from one to the
// next, file by file and piece by piece, without decoding them. Into OUT:
//   files.sha256        every file of the packs and the name index: sha256sum's lines
//   tiles.tsv.zst       each tile: quadkey (on the Hilbert curve, #529), zoom, tip, bytes, then a hash of each of its
//                       pieces in the order they're stored (head, way names, each theme,
//                       poi's pieces in its place, huge shapes): js/goblin/tilesbin.js quadkey
//   names/TABLE.bin     each block of the name index's table, in order: 8 bytes of its hash
//   kinds.bin           each block, then each directory piece, of the by-kind copy, as
//                       its tree lists them: 8 bytes each
// (A hash: sha256's first 8 bytes, hex in tiles.tsv.zst.)
//   goblin-rs hashes PACKS_DIR NAMES_DIR OUT
// On all cores: files hashed side by side, and pieces part by part (a part's file read once).

use crate::pack::unpack;
use rayon::prelude::*;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

// Files' sha256s, as they're read for their pieces: each file read once (the planet's
// packs are larger than the machine's memory, so a second pass would read the disk again).
static SEEN: Mutex<Option<HashMap<PathBuf, String>>> = Mutex::new(None);
fn seen(p: &Path, bytes: &[u8]) {
    let h = hex(&Sha256::digest(bytes));
    SEEN.lock().unwrap().get_or_insert_with(HashMap::new).insert(std::path::absolute(p).unwrap(), h);
}

fn h8(b: &[u8]) -> [u8; 8] {
    Sha256::digest(b)[..8].try_into().unwrap()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn read_json(p: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(p).unwrap_or_else(|e| panic!("hashes: {}: {e}", p.display()))).unwrap()
}

/// A file's sha256, read in pieces (files can be GBs).
fn file_sha(p: &Path) -> String {
    let mut f = std::fs::File::open(p).unwrap();
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).unwrap();
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    hex(&h.finalize())
}

fn walk(d: &Path, out: &mut Vec<PathBuf>) {
    if !d.exists() {
        return;
    }
    let mut names: Vec<_> = std::fs::read_dir(d).unwrap().map(|e| e.unwrap().file_name()).collect();
    // (As JS's sort: by UTF-16 code units; the same as bytes for these names.)
    names.sort();
    for n in names {
        let p = d.join(n);
        if p.is_dir() {
            walk(&p, out);
        } else {
            out.push(p);
        }
    }
}

/// A pack's parts, as js/goblin/parts.js partsOf: (file, start), by start.
fn parts_of(list: &Value, stem: &str) -> Vec<(String, u64)> {
    list.as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(i, p)| match p.as_u64() {
            Some(s) => (format!("{stem}.{i}.pack"), s),
            None => (p["file"].as_str().unwrap().to_string(), p["start"].as_u64().unwrap()),
        })
        .collect()
}

/// The part holding byte `at`: the last that starts at or before it.
fn part_at(parts: &[(String, u64)], at: u64) -> usize {
    parts.partition_point(|p| p.1 <= at).max(1) - 1
}

/// Ranges of a pack [(at, length)] -> their hashes, in order: each part's file read once,
/// the parts side by side.
fn hash_ranges(dir: &Path, parts: &[(String, u64)], ranges: &[(u64, u64)]) -> Vec<[u8; 8]> {
    let mut by_part: Vec<Vec<usize>> = vec![Vec::new(); parts.len()];
    for (i, &(at, _)) in ranges.iter().enumerate() {
        by_part[part_at(parts, at)].push(i);
    }
    let got: Vec<Vec<(usize, [u8; 8])>> = by_part
        .par_iter()
        .enumerate()
        .filter(|(_, list)| !list.is_empty())
        .map(|(p, list)| {
            let (file, start) = &parts[p];
            let path = dir.join(file);
            let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("hashes: {file}: {e}"));
            seen(&path, &bytes);
            list.iter()
                .map(|&i| {
                    let (at, n) = ranges[i];
                    let a = (at - start) as usize;
                    // (One that runs on past its part: a tile cut across parts, #534.)
                    if p + 1 < parts.len() && at + n > parts[p + 1].1 {
                        let pack = crate::packparts::PackParts { list: parts.iter().map(|(f, s)| (dir.join(f).to_string_lossy().into_owned(), *s)).collect() };
                        return (i, h8(&pack.read(at, n)));
                    }
                    if a + n as usize > bytes.len() {
                        panic!("hashes: {file}: shorter than its index says");
                    }
                    (i, h8(&bytes[a..a + n as usize]))
                })
                .collect()
        })
        .collect();
    let mut out = vec![[0u8; 8]; ranges.len()];
    for (i, h) in got.into_iter().flatten() {
        out[i] = h;
    }
    out
}

/// One range of a pack, read alone (directory pieces, as a tree is walked).
fn read_range(dir: &Path, parts: &[(String, u64)], at: u64, n: u64) -> Vec<u8> {
    use std::io::{Seek, SeekFrom};
    let (file, start) = &parts[part_at(parts, at)];
    let mut f = std::fs::File::open(dir.join(file)).unwrap();
    f.seek(SeekFrom::Start(at - start)).unwrap();
    let mut b = vec![0u8; n as usize];
    f.read_exact(&mut b).unwrap_or_else(|_| panic!("hashes: {file}: shorter than its index says"));
    b
}

struct Tile {
    tip: i64,
    zoom: u64,
    col: i64,
    row: i64,
    sizes: Vec<u64>, // head, way names, themes (poi's pieces in its place), huge shapes
}

/// tiles.bin's bytes (unpacked) -> the tiles (js/goblin/tilesbin.js decodeTiles).
fn decode_tiles(b: &[u8]) -> Vec<Tile> {
    let mut at = 0usize;
    let mut get = || {
        let (mut n, mut m) = (0u64, 1u64);
        loop {
            let x = b[at];
            at += 1;
            n += (x & 127) as u64 * m;
            m *= 128;
            if x & 128 == 0 {
                return n;
            }
        }
    };
    let unzig = |n: u64| if n % 2 == 1 { -((n as i64 + 1) / 2) } else { (n / 2) as i64 };
    // (Its themes' blocks, #746, after the rest: read past. Their sizes add up to their
    // theme's, hashed as a whole here.)
    let version = get();
    assert!(version == 3 || version == 4, "tiles.bin: versions 3 and 4 only (#785)");
    let n = get() as usize;
    let themes = get() as usize;
    let mut tip = 0i64;
    let tips: Vec<i64> = (0..n).map(|_| { tip += unzig(get()); tip }).collect();
    let zooms: Vec<u64> = (0..n).map(|_| get()).collect();
    let mut place = [vec![0i64; n], vec![0i64; n]];
    for list in place.iter_mut() {
        let mut last = std::collections::HashMap::new();
        for i in 0..n {
            let v = last.get(&zooms[i]).copied().unwrap_or(0) + unzig(get());
            last.insert(zooms[i], v);
            list[i] = v;
        }
    }
    let mut fields = [vec![0u64; n], vec![0u64; n], vec![0u64; n], vec![0u64; n]]; // features, head, way names, big
    for f in fields.iter_mut() {
        for v in f.iter_mut() {
            *v = get();
        }
    }
    let mut chunks = vec![vec![0u64; themes]; n];
    for i in 0..themes {
        for c in chunks.iter_mut() {
            c[i] = get();
        }
    }
    let counts: Vec<u64> = (0..n).map(|_| get()).collect();
    let mut tiles = Vec::with_capacity(n);
    for i in 0..n {
        let mut sizes = vec![fields[1][i], fields[2][i]];
        if counts[i] > 0 {
            sizes.extend((0..counts[i]).map(|_| get()));
            sizes.extend(&chunks[i][1..]);
        } else {
            sizes.extend(&chunks[i]);
        }
        sizes.push(fields[3][i]);
        tiles.push(Tile { tip: tips[i], zoom: zooms[i], col: place[0][i], row: place[1][i], sizes });
    }
    // (A routes block's points' box too, its four bytes.)
    let mut blocks = vec![0u64; n];
    for th in 1..themes {
        for c in blocks.iter_mut() {
            let k = get();
            *c += k * if th == 6 { 9 } else { 5 };
        }
    }
    for c in blocks {
        for _ in 0..c {
            get();
        }
    }
    // (Its poi pieces' boxes, #1364: four bytes each.)
    if version > 3 {
        at += 4 * counts.iter().sum::<u64>() as usize;
    }
    assert_eq!(at, b.len(), "tiles.bin: bytes left over");
    tiles
}

/// index.json's tiles listed (goblin-rs themed's) -> the tiles, their place from their box.
fn listed_tiles(list: &[Value]) -> Vec<Tile> {
    list.iter()
        .map(|t| {
            let zoom = t["zoom"].as_u64().unwrap();
            let b: Vec<f64> = t["bbox"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
            let (mut col, mut row) = (0, 0);
            if zoom > 0 {
                let x = crate::mercator::x_from_lon((b[0] + b[2]) / 2.0).round() as i64;
                let y = crate::mercator::y_from_lat((b[1] + b[3]) / 2.0).round() as i64;
                col = crate::mercator::column_from_x(x, zoom as u32) as i64;
                row = crate::mercator::row_from_y(y, zoom as u32) as i64;
            }
            let u = |k: &str| t.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
            let chunks: Vec<u64> = t["chunks"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()).collect();
            let mut sizes = vec![u("head"), u("wayNames")];
            match t.get("pieces").and_then(|p| p.as_array()) {
                Some(p) => {
                    sizes.extend(p.iter().map(|v| v.as_u64().unwrap()));
                    sizes.extend(&chunks[1..]);
                }
                None => sizes.extend(&chunks),
            }
            sizes.push(u("big"));
            Tile { tip: t["tip"].as_i64().unwrap(), zoom, col, row, sizes }
        })
        .collect()
}

fn quadkey(t: &Tile) -> String {
    crate::themed::hilbert_key(t.col, t.row, t.zoom as u32)
}

/// A list of a names-6 index's (js/goblin/names.js entriesOf): its first offset, then
/// [key, length]s -> (offset, length)s.
fn entries_of(list: &Value) -> Vec<(u64, u64)> {
    let l = list.as_array().unwrap();
    if l.is_empty() {
        return Vec::new();
    }
    let mut at = l[0].as_u64().unwrap_or_else(|| panic!("hashes: a list's start: {}", l[0]));
    l[1..]
        .iter()
        .map(|e| {
            let n = e[1].as_u64().unwrap();
            at += n;
            (at - n, n)
        })
        .collect()
}

pub fn run(packs: &str, names: &str, out: &str) {
    let (packs, names, out) = (Path::new(packs), Path::new(names), Path::new(out));
    std::fs::create_dir_all(out).unwrap();
    let top = packs.join("..");

    // The tiles' pieces.
    let p = crate::Phase::start("hashes: tiles");
    let index = read_json(&packs.join("index.json"));
    let tiles = match &index["tiles"] {
        Value::Array(list) => listed_tiles(list),
        t => decode_tiles(&unpack(&std::fs::read(packs.join(t["file"].as_str().unwrap())).unwrap())),
    };
    let tile_parts = match crate::packparts::parts_value(&packs.to_string_lossy(), &index) {
        p if !p.is_null() => parts_of(&p, "tiles"),
        _ => vec![(index["pack"].as_str().unwrap().to_string(), 0)],
    };
    let mut ranges = Vec::new();
    let mut offset = 0u64;
    for t in &tiles {
        for &n in &t.sizes {
            if n > 0 {
                ranges.push((offset, n));
            }
            offset += n;
        }
    }
    let mut hs = hash_ranges(packs, &tile_parts, &ranges).into_iter();
    let mut rows = String::new();
    for t in &tiles {
        let qk = quadkey(t);
        rows.push_str(&format!("{}\t{}\t{}\t{}", if qk.is_empty() { "-" } else { &qk }, t.zoom, t.tip, t.sizes.iter().sum::<u64>()));
        for &n in &t.sizes {
            rows.push('\t');
            if n > 0 {
                rows.push_str(&hex(&hs.next().unwrap()));
            } else {
                rows.push('-');
            }
        }
        rows.push('\n');
    }
    std::fs::write(out.join("tiles.tsv.zst"), crate::pack::pack(rows.as_bytes())).unwrap();
    p.done();

    // The name index's blocks: each table's lists, down its levels.
    let ni_path = names.join("index.json");
    let p = crate::Phase::start("hashes: the name index");
    if ni_path.exists() {
        let ni = read_json(&ni_path);
        std::fs::create_dir_all(out.join("names")).unwrap();
        let six = ["names-6", "names-7", "names-8", "names-9", "names-10", "names-11"].iter().any(|f| ni["format"] == *f);
        for (name, t) in ni["tables"].as_object().unwrap() {
            let (parts, mut list) = if six {
                let Some(starts) = t.get("starts").and_then(|s| s.as_array()) else { continue };
                let mut start = 0u64;
                let parts: Vec<(String, u64)> = starts
                    .iter()
                    .enumerate()
                    .map(|(i, d)| {
                        start += d.as_u64().unwrap();
                        (if i > 0 { format!("{name}.{i}.bin") } else { format!("{name}.bin") }, start)
                    })
                    .collect();
                (parts, entries_of(&t["pages"]))
            } else {
                let Some(p) = t.get("parts") else { continue };
                let parts = parts_of(p, name);
                let list = t["pages"].as_array().unwrap().iter().map(|e| (e[1].as_u64().unwrap(), e[2].as_u64().unwrap())).collect();
                (parts, list)
            };
            for _ in 0..t.get("levels").and_then(|l| l.as_u64()).unwrap_or(0) {
                list = list
                    .par_iter()
                    .map(|&(at, n)| entries_of(&serde_json::from_slice(&unpack(&read_range(names, &parts, at, n))).unwrap()))
                    .collect::<Vec<_>>()
                    .concat();
            }
            let hs = hash_ranges(names, &parts, &list);
            std::fs::write(out.join("names").join(format!("{name}.bin")), hs.concat()).unwrap();
        }
    }

    p.done();
    // The by-kind copy's blocks and directory pieces (js/goblin/index.js fromKinds' tree).
    if let Some(file) = index.get("kinds").and_then(|c| c.get("index")).and_then(|f| f.as_str()) {
        let p = crate::Phase::start("hashes: kinds");
        let dir = read_json(&packs.join(file));
        let parts = parts_of(&dir["parts"], "kinds");
        let (mut blocks, mut dirs) = (Vec::new(), Vec::new());
        // (Directory pieces read as the tree is walked; the blocks hashed after, side by side.)
        fn visit(refs: &Value, base: (u64, u64), packs: &Path, parts: &[(String, u64)], blocks: &mut Vec<(u64, u64)>, dirs: &mut Vec<[u8; 8]>) {
            for r in refs.as_array().unwrap() {
                let at = r[1].as_u64().unwrap();
                let length = r[2].as_u64().unwrap();
                let level = r[4].as_u64().unwrap_or(0);
                let b = r.get(6).and_then(|v| v.as_u64()).unwrap_or(base.0);
                let d = r.get(7).and_then(|v| v.as_u64()).unwrap_or(base.1);
                if level == 0 {
                    blocks.push((b + at, length));
                } else {
                    let bytes = read_range(packs, parts, d + at, length);
                    dirs.push(h8(&bytes));
                    visit(&serde_json::from_slice(&unpack(&bytes)).unwrap(), (b, d), packs, parts, blocks, dirs);
                }
            }
        }
        visit(&dir["refs"], (0, 0), packs, &parts, &mut blocks, &mut dirs);
        let mut all = hash_ranges(packs, &parts, &blocks);
        let nb = all.len();
        all.extend(&dirs);
        std::fs::write(out.join("kinds.bin"), all.concat()).unwrap();
        p.done();
        println!("hashes: kinds: {nb} blocks, {} directory pieces", dirs.len());
    }
    // Every file, by its path from the folder above both.
    let p = crate::Phase::start("hashes: every file");
    let mut files = Vec::new();
    walk(packs, &mut files);
    walk(names, &mut files);
    let done = SEEN.lock().unwrap().take().unwrap_or_default();
    let shas: Vec<String> = files.par_iter().map(|p| done.get(&std::path::absolute(p).unwrap()).cloned().unwrap_or_else(|| file_sha(p))).collect();
    let mut lines = String::new();
    for (p, s) in files.iter().zip(&shas) {
        let rel = pathdiff(p, &top);
        lines.push_str(&format!("{s}  {rel}\n"));
    }
    std::fs::write(out.join("files.sha256"), lines).unwrap();

    p.done();
    println!("hashes: {} files, {} tiles", files.len(), tiles.len());
}

/// p's path from `top`, as node's path.relative gives it (lexically: no links followed).
fn pathdiff(p: &Path, top: &Path) -> String {
    let norm = |p: &Path| {
        let mut out: Vec<String> = Vec::new();
        for c in std::path::absolute(p).unwrap().components() {
            match c {
                std::path::Component::ParentDir => {
                    out.pop();
                }
                std::path::Component::Normal(n) => out.push(n.to_string_lossy().into_owned()),
                _ => {}
            }
        }
        out
    };
    let (a, b) = (norm(p), norm(top));
    let common = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let mut parts: Vec<String> = std::iter::repeat("..".to_string()).take(b.len() - common).collect();
    parts.extend(a[common..].iter().cloned());
    parts.join("/")
}
