// SPDX-License-Identifier: AGPL-3.0-only
// Head columns (#333, js/goblin/columns.js) for a packed goblin sidecar, from its heads: no
// rebuild. Writes columns.N.pack and columns.pieces.bin into OUT and, there, an index.json that
// lists them (the sidecar's own, with "columns" added; its packs stay where they are:
// PACKS, the path from OUT to them, as the index's base sees it).
//   goblin-rs columns SIDECAR_DIR OUT [PACKS]   [BLOCK_KB, PART_MAX, DIR_PIECE]
// The pack: lines [key, tile (its place in index.tiles), entries], sorted by key and then
// tile, in gzip members of about BLOCK_KB (of the lines as JSON, default 64), each in binary
// (#551, encode_block; js/goblin/columns.js decodeBlock; index.json's columns.binary: 1). Its directory: per member, its
// first key and tile and its length, and the parts, in pieces (below). The tiles' huge shapes (their heads'
// "big") are a column too, BIG, read only for the tiles a query reads. The entries' counts
// (#523, js/goblin/columns.js), apart, the same way: counts.N.pack and counts.pieces.bin (index.json's
// columns.pieces.counts), where the heads have them.
// The directories, also in pieces (#552, write_pieces): NAME.pieces.bin, said in index.json's
// columns.pieces. (No NAME.json: older readers can't read binary blocks anyway.)
// (Its index's tiles listed, as themed writes them.)


use crate::json;
use crate::themed::js_json;
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use serde_json::{Map, Value};

/// js/goblin/columns.js's BIG: the tiles' huge shapes, as a column.
const BIG: &str = "\u{0}big";
/// After a key, here, its entries' counts' lines (#523): written apart, to counts.N.pack.
const COUNTS: &str = "\u{0}n";

/// A head's columns (js/goblin/columns.js columnsAndCounts), each [key, its entries' JSON,
/// their counts' JSON (None: the head's probes haven't counts, #523)], in the order
/// columnsOf's Map has them.
///
/// tallies (#585): its probes', as themes::head_and_tallies made them, then true's and null's
/// counts are exact; without, each counts all the records of a probe that strips the key.
pub fn columns_of(head: &Value, tallies: Option<&[Option<Vec<u32>>]>) -> Vec<(String, String, Option<String>)> {
    // (A value's JSON names it: "a", true and null are three.)
    struct Col {
        values: Vec<(String, [i64; 4], u64)>,
        at: FxHashMap<String, usize>,
        groups_in: FxHashMap<usize, (usize, u64)>,
    }
    fn add(c: &mut Col, v: String, types: i64, themes: i64, named: bool, count: u64) {
        let n = match c.at.get(&v) {
            Some(&n) => n,
            None => {
                c.at.insert(v.clone(), c.values.len());
                c.values.push((v, [0; 4], 0));
                c.values.len() - 1
            }
        };
        let e = &mut c.values[n].1;
        e[0] |= types;
        e[1] |= themes;
        if named {
            e[2] |= types;
            e[3] |= themes;
        }
        c.values[n].2 += count;
    }
    let probes = head["probes"].as_array().map(|a| a.as_slice()).unwrap_or(&[]);
    let counted = probes.iter().all(|p| p.get(4).is_some_and(Value::is_number));
    let mut groups: Vec<(i64, i64, bool, usize, u64)> = Vec::new();
    let mut group_at: FxHashMap<(i64, i64, bool), usize> = FxHashMap::default();
    let mut cols: Vec<(String, Col)> = Vec::new();
    let mut col_at: FxHashMap<String, usize> = FxHashMap::default();
    let mut col = |cols: &mut Vec<(String, Col)>, k: &str, g: usize, count: u64| -> usize {
        let n = match col_at.get(k) {
            Some(&n) => n,
            None => {
                col_at.insert(k.to_string(), cols.len());
                cols.push((k.to_string(), Col { values: Vec::new(), at: FxHashMap::default(), groups_in: FxHashMap::default() }));
                cols.len() - 1
            }
        };
        let e = cols[n].1.groups_in.entry(g).or_insert((0, 0));
        e.0 += 1;
        e.1 += count;
        n
    };
    let bits = |v: &Value| v.as_f64().map_or(0, |f| f as i64);
    for (i, probe) in probes.iter().enumerate() {
        let (kept, stripped) = (probe[0].as_object(), probe[1].as_array());
        let has = tallies.and_then(|t| t[i].as_deref());
        let (types, themes) = (bits(&probe[2]), bits(&probe[3]));
        let count = probe.get(4).and_then(Value::as_u64).unwrap_or(0);
        let named = kept.is_some_and(|o| o.contains_key("name")) || stripped.is_some_and(|a| a.iter().any(|s| s.as_str() == Some("name")));
        let g = *group_at.entry((types, themes, named)).or_insert_with(|| {
            groups.push((types, themes, named, 0, 0));
            groups.len() - 1
        });
        groups[g].3 += 1;
        groups[g].4 += count;
        if let Some(o) = kept {
            for k in json::key_order(o.keys().map(String::as_str)) {
                let n = col(&mut cols, k, g, count);
                let mut v = String::new();
                js_json(&mut v, &o[k]);
                add(&mut cols[n].1, v, types, themes, named, count);
            }
        }
        for (j, k) in stripped.map(|a| a.as_slice()).unwrap_or(&[]).iter().enumerate() {
            let mut ks = String::new();
            let k = match k.as_str() {
                Some(s) => s,
                None => {
                    js_json(&mut ks, k);
                    ks.as_str()
                }
            };
            let n = col(&mut cols, k, g, count);
            let t = has.map_or(count, |h| h[j] as u64);
            add(&mut cols[n].1, "true".into(), types, themes, named, t);
            add(&mut cols[n].1, "null".into(), types, themes, named, if tallies.is_some() { count - t } else { count });
        }
    }
    cols.into_iter()
        .map(|(k, mut c)| {
            for (g, &(types, themes, named, probes, records)) in groups.iter().enumerate() {
                let (p, r) = c.groups_in.get(&g).copied().unwrap_or((0, 0));
                if p < probes {
                    add(&mut c, "null".into(), types, themes, named, records - r);
                }
            }
            let mut s = String::from("[");
            for (i, (v, e, _)) in c.values.iter().enumerate() {
                if i > 0 {
                    s.push(',');
                }
                s.push('[');
                s.push_str(v);
                let n = if e[2] == e[0] && e[3] == e[1] { 2 } else { 4 };
                for x in &e[..n] {
                    s.push(',');
                    s.push_str(&x.to_string());
                }
                s.push(']');
            }
            s.push(']');
            let counts = counted.then(|| format!("[{}]", c.values.iter().map(|v| v.2.to_string()).collect::<Vec<_>>().join(",")));
            (k, s, counts)
        })
        .collect()
}

/// A key's lines in one text, with each line's tile and length.
/// A block's lines (JSON, a line each, as written before #551), in binary: runs of a key's
/// lines, each run str(key), its values' strings (uv count, str each), uv lines, and its
/// lines. A line: uv(tile delta * 4 + how), then by how: 0, entries: uv count, each uv(value:
/// 0 null, 1 true, 2 + its string), uv(types * 2 + named), uv(themes), and if named
/// uv(named types), uv(named themes); 1, counts: uv count, uv each; 2, as JSON: str; 3, huge
/// shapes (BIG's: [type, id, kind, at, length, tags, bbox]): uv count, each uv("nwr" index),
/// uv(id), uv(kind's string * 2 + has a bbox), uv(at), uv(length), uv(tags), each uv(key's
/// string), uv(value's), and its bbox's four sv(x * 1e5), if it has one (else null). str: uv bytes, UTF-8. uv: unsigned LEB128; sv: zigzag.
pub fn encode_block(text: &str) -> Vec<u8> {
    fn uv(o: &mut Vec<u8>, mut n: u64) {
        while n >= 128 {
            o.push((n as u8 & 127) | 128);
            n >>= 7;
        }
        o.push(n as u8);
    }
    fn st(o: &mut Vec<u8>, s: &str) {
        uv(o, s.len() as u64);
        o.extend_from_slice(s.as_bytes());
    }
    let int = |v: &Value| v.as_u64();
    // (Entries: [value, types, themes(, named types, named themes)], value a string, true or null.)
    let entries = |p: &Value| -> bool {
        p.as_array().is_some_and(|es| es.iter().all(|e| e.as_array().is_some_and(|e| (e.len() == 3 || e.len() == 5) && (e[0].is_string() || e[0].is_null() || e[0] == Value::Bool(true)) && e[1..].iter().all(|x| int(x).is_some()))))
    };
    // (Huge shapes: [type, id, kind, at, length, tags, bbox], tags' values strings, the
    // bbox's of at most 5 decimals.)
    let five = |x: &Value| x.as_f64().is_some_and(|f| (f * 1e5).round() / 1e5 == f && (f * 1e5).abs() < 9e15);
    let bigs = |p: &Value| -> bool {
        p.as_array().is_some_and(|es| !es.is_empty() && es.iter().all(|e| e.as_array().is_some_and(|e| e.len() == 7 && e[0].as_str().is_some_and(|t| matches!(t, "n" | "w" | "r")) && int(&e[1]).is_some() && e[2].is_string() && int(&e[3]).is_some() && int(&e[4]).is_some() && e[5].as_object().is_some_and(|o| o.values().all(Value::is_string)) && (e[6].is_null() || e[6].as_array().is_some_and(|b| b.len() == 4 && b.iter().all(five))))))
    };
    let lines: Vec<Value> = text.split('\n').map(|l| serde_json::from_str(l).unwrap()).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let key = lines[i][0].as_str().unwrap();
        let mut j = i;
        while j < lines.len() && lines[j][0].as_str() == Some(key) {
            j += 1;
        }
        let run = &lines[i..j];
        let mut strings: Vec<&str> = Vec::new();
        let mut at: FxHashMap<&str, u64> = FxHashMap::default();
        fn add<'a>(at: &mut FxHashMap<&'a str, u64>, strings: &mut Vec<&'a str>, v: &'a str) {
            at.entry(v).or_insert_with(|| {
                strings.push(v);
                strings.len() as u64 - 1
            });
        }
        for l in run {
            if entries(&l[2]) {
                for e in l[2].as_array().unwrap() {
                    if let Some(v) = e[0].as_str() {
                        add(&mut at, &mut strings, v);
                    }
                }
            } else if bigs(&l[2]) {
                for e in l[2].as_array().unwrap() {
                    add(&mut at, &mut strings, e[2].as_str().unwrap());
                    for (k, v) in e[5].as_object().unwrap() {
                        add(&mut at, &mut strings, k);
                        add(&mut at, &mut strings, v.as_str().unwrap());
                    }
                }
            }
        }
        st(&mut out, key);
        uv(&mut out, strings.len() as u64);
        for v in &strings {
            st(&mut out, v);
        }
        uv(&mut out, run.len() as u64);
        let mut last = 0;
        for l in run {
            let tile = int(&l[1]).unwrap();
            let d = tile - last;
            last = tile;
            let p = &l[2];
            if entries(p) {
                uv(&mut out, d * 4);
                let es = p.as_array().unwrap();
                uv(&mut out, es.len() as u64);
                for e in es {
                    let e = e.as_array().unwrap();
                    uv(&mut out, match &e[0] { Value::Null => 0, Value::Bool(_) => 1, v => 2 + at[v.as_str().unwrap()] });
                    let named = e.len() == 5;
                    uv(&mut out, int(&e[1]).unwrap() * 2 + named as u64);
                    uv(&mut out, int(&e[2]).unwrap());
                    if named {
                        uv(&mut out, int(&e[3]).unwrap());
                        uv(&mut out, int(&e[4]).unwrap());
                    }
                }
            } else if let Some(ns) = p.as_array().filter(|a| a.iter().all(|x| int(x).is_some())) {
                uv(&mut out, d * 4 + 1);
                uv(&mut out, ns.len() as u64);
                for n in ns {
                    uv(&mut out, int(n).unwrap());
                }
            } else if bigs(p) {
                uv(&mut out, d * 4 + 3);
                let es = p.as_array().unwrap();
                uv(&mut out, es.len() as u64);
                for e in es {
                    let e = e.as_array().unwrap();
                    uv(&mut out, "nwr".find(e[0].as_str().unwrap()).unwrap() as u64);
                    uv(&mut out, int(&e[1]).unwrap());
                    uv(&mut out, at[e[2].as_str().unwrap()] * 2 + e[6].is_array() as u64);
                    uv(&mut out, int(&e[3]).unwrap());
                    uv(&mut out, int(&e[4]).unwrap());
                    let tags = e[5].as_object().unwrap();
                    uv(&mut out, tags.len() as u64);
                    for (k, v) in tags {
                        uv(&mut out, at[k.as_str()]);
                        uv(&mut out, at[v.as_str().unwrap()]);
                    }
                    for x in e[6].as_array().map_or(&[][..], |b| &b[..]) {
                        let n = (x.as_f64().unwrap() * 1e5).round() as i64;
                        uv(&mut out, if n < 0 { (-2 * n - 1) as u64 } else { 2 * n as u64 });
                    }
                }
            } else {
                uv(&mut out, d * 4 + 2);
                let mut s = String::new();
                js_json(&mut s, p);
                st(&mut out, &s);
            }
        }
        i = j;
    }
    out
}

struct KeyLines {
    text: String,
    lines: Vec<(u32, u32)>,
}

/// A set of columns' lines in gzip blocks of about BLOCK_KB, in parts of at most PART_MAX
/// (NAME.N.pack), and their directory (in pieces, write_pieces; its keys without SUFFIX): its blocks'
/// gzip and the bytes written.
#[allow(clippy::too_many_arguments)]
fn write_blocks(by_key: &mut FxHashMap<String, KeyLines>, keys: &[String], out: &str, name: &str, block: usize, part_max: usize, suffix: &str) -> (Vec<Vec<u8>>, usize, Value) {
    // The blocks' text ([first key, its tile, lines]), then their gzip, on all cores.
    let mut texts: Vec<(String, usize, String)> = Vec::new();
    let (mut raw, mut raw_len, mut first): (String, usize, Option<(String, usize)>) = (String::new(), 0, None);
    for k in keys {
        let kl = by_key.remove(k).unwrap();
        let mut at = 0usize;
        for &(tile, len) in &kl.lines {
            let (tile, line) = (tile as usize, &kl.text[at..at + len as usize]);
            at += len as usize;
            if first.is_none() {
                first = Some((k.clone(), tile));
            } else {
                raw.push('\n');
            }
            raw_len += line.encode_utf16().count() + 1;
            raw.push_str(line);
            if raw_len >= block {
                let (fk, ft) = first.take().unwrap();
                texts.push((fk, ft, std::mem::take(&mut raw)));
                raw_len = 0;
            }
        }
    }
    if let Some((fk, ft)) = first.take() {
        texts.push((fk, ft, raw));
    }
    let members: Vec<Vec<u8>> = texts.par_iter().map(|(_, _, t)| crate::gzip::pack(&encode_block(t))).collect();

    // In parts of at most PART_MAX bytes: NAME.N.pack.
    let mut starts: Vec<usize> = Vec::new();
    let (mut offset, mut part_start, mut part): (usize, usize, Vec<u8>) = (0, 0, Vec::new());
    for m in &members {
        if !part.is_empty() && part.len() + m.len() > part_max {
            std::fs::write(format!("{out}/{name}.{}.pack", starts.len()), &part).unwrap();
            starts.push(part_start);
            part.clear();
        }
        if part.is_empty() {
            part_start = offset;
        }
        part.extend_from_slice(m);
        offset += m.len();
    }
    if !part.is_empty() {
        std::fs::write(format!("{out}/{name}.{}.pack", starts.len()), &part).unwrap();
        starts.push(part_start);
    }
    // Its directory in pieces (#552): a query reads its keys' alone.
    let rows: Vec<(&str, usize, usize)> = texts.iter().zip(&members).map(|((k, tile, _), m)| (k.strip_suffix(suffix).unwrap_or(k), *tile, m.len())).collect();
    let pieces = write_pieces(&rows, &starts, out, name);
    (members, offset, pieces)
}

/// The directory's rows ([key, tile, length], a block each, in order) in pieces of about
/// 2 kB (DIR_PIECE), gzipped, side by side in NAME.pieces.bin, and what says where they are
/// (index.json's columns.pieces.NAME): { file, parts (the pack's, its parts' starts), root:
/// per piece [its first row's key, tile, index (of the rows), offset (of its block, in the
/// pack), its gzip's length] }. A piece, in binary: runs of a key's rows, each str(key),
/// uv(rows), and per row uv(tile delta, the first's from 0), uv(length). (As encode_block's
/// str and uv.)
fn write_pieces(rows: &[(&str, usize, usize)], starts: &[usize], out: &str, name: &str) -> Value {
    // (DIR_PIECE: bytes, for tests.)
    let piece = std::env::var("DIR_PIECE").ok().and_then(|v| v.parse::<usize>().ok()).unwrap_or(2048);
    fn uv(o: &mut Vec<u8>, mut n: u64) {
        while n >= 128 {
            o.push((n as u8 & 127) | 128);
            n >>= 7;
        }
        o.push(n as u8);
    }
    let (mut file, mut root) = (Vec::new(), Vec::new());
    let (mut i, mut offset) = (0usize, 0usize);
    while i < rows.len() {
        let (first, first_offset) = (i, offset);
        let mut raw = Vec::new();
        while i < rows.len() && raw.len() < piece {
            let key = rows[i].0;
            let mut j = i;
            while j < rows.len() && rows[j].0 == key && (j == i || raw.len() + (j - i) * 4 < piece) {
                j += 1;
            }
            uv(&mut raw, key.len() as u64);
            raw.extend_from_slice(key.as_bytes());
            uv(&mut raw, (j - i) as u64);
            let mut last = 0;
            for &(_, tile, len) in &rows[i..j] {
                uv(&mut raw, (tile - last) as u64);
                uv(&mut raw, len as u64);
                last = tile;
                offset += len;
            }
            i = j;
        }
        let gz = crate::gzip::pack(&raw);
        root.push(serde_json::json!([rows[first].0, rows[first].1, first, first_offset, gz.len()]));
        file.extend_from_slice(&gz);
    }
    let f = format!("{name}.pieces.bin");
    std::fs::write(format!("{out}/{f}"), &file).unwrap();
    serde_json::json!({ "file": f, "parts": starts, "root": root })
}

/// A tile's tallies (themes::head_and_tallies, #585) as tallies.bin keeps them, gzipped: per
/// probe that strips a key, uv 0 (each of its records has each), or a uv each (all ≥ 1).
pub fn encode_tallies(tallies: &[Option<Vec<u32>>], stripped: impl Fn(usize) -> usize) -> Vec<u8> {
    let mut o = Vec::new();
    for (i, t) in tallies.iter().enumerate() {
        match t {
            Some(t) => t.iter().for_each(|&n| crate::recbin::uv(&mut o, n as u64)),
            None if stripped(i) > 0 => o.push(0),
            None => {}
        }
    }
    crate::gzip::pack(&o)
}

/// encode_tallies' undone, by its head's probes (how many keys each strips). None: they
/// don't fit (not this head's).
pub fn decode_tallies(gz: &[u8], head: &Value) -> Option<Vec<Option<Vec<u32>>>> {
    let raw = crate::gzip::unpack(gz);
    let mut p = 0;
    let mut uv = || -> Option<u64> {
        let (mut v, mut shift) = (0u64, 0);
        loop {
            let b = *raw.get(p)?;
            p += 1;
            v |= ((b & 0x7f) as u64) << shift;
            if b < 0x80 {
                return Some(v);
            }
            shift += 7;
        }
    };
    let mut out = Vec::new();
    for probe in head["probes"].as_array()? {
        let n = probe[1].as_array().map_or(0, Vec::len);
        if n == 0 {
            out.push(None);
            continue;
        }
        let first = uv()?;
        if first == 0 {
            out.push(None);
            continue;
        }
        let mut t = vec![first as u32];
        for _ in 1..n {
            t.push(uv()? as u32);
        }
        out.push(Some(t));
    }
    (uv().is_none()).then_some(out)
}

/// tallies.bin (themed's TALLIES, #585): each tile's encode_tallies, in the index's order, then
/// their starts (u64 LE each, and the end's), then how many tiles (u64 LE).
pub struct TalliesFile {
    file: std::fs::File,
    starts: Vec<u64>,
}
impl TalliesFile {
    pub fn open(path: &str) -> Option<Self> {
        use std::os::unix::fs::FileExt;
        let file = std::fs::File::open(path).ok()?;
        let len = file.metadata().ok()?.len();
        let mut b = [0u8; 8];
        file.read_exact_at(&mut b, len.checked_sub(8)?).ok()?;
        let n = u64::from_le_bytes(b);
        let table = len.checked_sub(8 + 8 * (n + 1))?;
        let mut raw = vec![0u8; 8 * (n as usize + 1)];
        file.read_exact_at(&mut raw, table).ok()?;
        let starts = raw.chunks(8).map(|c| u64::from_le_bytes(c.try_into().unwrap())).collect();
        Some(TalliesFile { file, starts })
    }
    pub fn tiles(&self) -> usize {
        self.starts.len() - 1
    }
    pub fn tile(&self, i: usize) -> Vec<u8> {
        use std::os::unix::fs::FileExt;
        let mut b = vec![0u8; (self.starts[i + 1] - self.starts[i]) as usize];
        self.file.read_exact_at(&mut b, self.starts[i]).unwrap();
        b
    }
    /// Its writer: each tile's, in order, then finish.
    pub fn write(path: &str) -> TalliesWriter {
        TalliesWriter { out: std::io::BufWriter::new(std::fs::File::create(path).unwrap()), starts: vec![0] }
    }
}
pub struct TalliesWriter {
    out: std::io::BufWriter<std::fs::File>,
    starts: Vec<u64>,
}
impl TalliesWriter {
    pub fn tile(&mut self, gz: &[u8]) {
        use std::io::Write;
        self.out.write_all(gz).unwrap();
        self.starts.push(self.starts.last().unwrap() + gz.len() as u64);
    }
    pub fn finish(mut self) {
        use std::io::Write;
        for s in &self.starts {
            self.out.write_all(&s.to_le_bytes()).unwrap();
        }
        self.out.write_all(&(self.starts.len() as u64 - 1).to_le_bytes()).unwrap();
        self.out.flush().unwrap();
    }
}

/// JS's string order (UTF-16 code units), as columns.mjs's sort.
fn js_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

pub fn run(args: &[String]) {
    let (dir, out) = (&args[0], &args[1]);
    let packs = args.get(2).map(String::as_str).unwrap_or("");
    let block = std::env::var("BLOCK_KB").ok().and_then(|v| v.parse::<f64>().ok()).filter(|&v| v != 0.0).unwrap_or(64.0) as usize * 1024;
    let part_max = std::env::var("PART_MAX").ok().and_then(|v| v.parse::<f64>().ok()).filter(|&v| v != 0.0).unwrap_or(4e6) as usize;
    let mut index: Value = serde_json::from_str(&std::fs::read_to_string(format!("{dir}/index.json")).unwrap()).unwrap();
    // Its tiles: [number, offset, head length] each, numbered by their place in index.tiles.
    // (COLUMNS_TILES: a file of them, as JSON, for some of a build's tiles, by the build's
    // numbers, in order: a region's cut's, #1057, whose index lists the build's tiles in
    // tiles.bin, and has the region's alone.)
    let listed: Vec<(u32, u64, u64)> = match std::env::var("COLUMNS_TILES").ok().filter(|p| !p.is_empty()) {
        Some(p) => serde_json::from_str::<Vec<(u32, u64, u64)>>(&std::fs::read_to_string(&p).unwrap()).unwrap(),
        None => match index["tiles"].as_array() {
            Some(ts) => ts.iter().enumerate().map(|(i, t)| (i as u32, t["offset"].as_u64().unwrap(), t["head"].as_u64().unwrap())).collect(),
            None => {
                eprintln!("goblin-rs columns: its tiles in tiles.bin: want them listed in index.json, as goblin-rs themed writes them, or in COLUMNS_TILES");
                std::process::exit(2);
            }
        },
    };
    assert!(listed.windows(2).all(|w| w[0].0 < w[1].0), "columns: COLUMNS_TILES in the build's order");
    let tiles = &listed;
    // (Its pack in parts, or one tiles.pack: [file, start].)
    let packed: Vec<(String, u64)> = if let Some(ps) = index["parts"].as_array() {
        ps.iter()
            .enumerate()
            .map(|(i, p)| match p.as_u64() {
                Some(start) => (format!("tiles.{i}.pack"), start),
                None => (p["file"].as_str().unwrap().to_string(), p["start"].as_u64().unwrap()),
            })
            .collect()
    } else if let Some(p) = index["pack"].as_str() {
        vec![(p.to_string(), 0)]
    } else {
        panic!("columns: a packed sidecar only (index.parts or index.pack)");
    };
    // (A part opened for each head read, not all at once: the planet's are thousands,
    // past a shell's usual limit of open files.)
    // (A read may span parts: a tile too big for one is cut across several, #534.)
    let pack = crate::packparts::PackParts { list: packed.iter().map(|(f, s)| (format!("{dir}/{f}"), *s)).collect() };
    let read_at = |start: u64, len: usize| pack.read(start, len as u64);

    // Each tile's lines ([key, tile, entries]), on all cores, in the tiles' order: a
    // key's in one text, with each line's tile and length (8 bytes a line, not a String
    // and its key's each: the planet's columns took 6.6 GB for 1.5 GB of text). Tiles a
    // chunk at a time, so only a chunk's lines are apart at once.
    // Its heads' tallies (#585: TALLIES, themed's), for exact counts: index.json's
    // columns.exact, if every tile's fit its head.
    let tallies = std::env::var("TALLIES").ok().filter(|p| !p.is_empty()).and_then(|p| {
        let t = TalliesFile::open(&p);
        match &t {
            Some(t) if t.tiles() == tiles.len() && std::env::var("COLUMNS_TILES").map_or(true, |p| p.is_empty()) => {}
            Some(t) => {
                eprintln!("goblin-rs columns: {p} has {} tiles, not {}: no exact counts", t.tiles(), tiles.len());
                return None;
            }
            None => eprintln!("goblin-rs columns: no {p}: no exact counts"),
        }
        t
    });
    let loose = std::sync::atomic::AtomicBool::new(tallies.is_none());
    let line_of = |i: usize, &(num, offset, head_len): &(u32, u64, u64)| -> Vec<(String, String)> {
        let gz = read_at(offset, head_len as usize);
        let head = crate::themed::read_head(&gz);
        let tally = tallies.as_ref().and_then(|t| {
            let d = decode_tallies(&t.tile(i), &head);
            if d.is_none() {
                loose.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            d
        });
        let mut cols = columns_of(&head, tally.as_deref());
        if head["big"].as_array().is_some_and(|a| !a.is_empty()) {
            let mut s = String::new();
            js_json(&mut s, &head["big"]);
            match cols.iter_mut().find(|c| c.0 == BIG) {
                Some(c) => (c.1, c.2) = (s, None),
                None => cols.push((BIG.to_string(), s, None)),
            }
        }
        // ([key, tile, entries], and its counts' [key, tile, counts], kept here as key +
        // COUNTS's, to be written apart.)
        let line = |k: String, v: &str| {
            let mut line = String::from("[");
            json::string(&mut line, k.strip_suffix(COUNTS).unwrap_or(&k));
            line.push(',');
            line.push_str(&num.to_string());
            line.push(',');
            line.push_str(v);
            line.push(']');
            (k, line)
        };
        cols.into_iter()
            .flat_map(|(k, entries, counts)| {
                let c = counts.map(|c| line(format!("{k}{COUNTS}"), &c));
                std::iter::once(line(k, &entries)).chain(c)
            })
            .collect()
    };
    let head_bytes: u64 = tiles.iter().map(|t| t.2).sum();
    let mut by_key: FxHashMap<String, KeyLines> = FxHashMap::default();
    const CHUNK: usize = 1024;
    let p = crate::Phase::start("heads read");
    for (c, chunk) in tiles.chunks(CHUNK).enumerate() {
        let per_tile: Vec<Vec<(String, String)>> = chunk.par_iter().enumerate().map(|(j, t)| line_of(c * CHUNK + j, t)).collect();
        for (j, lines) in per_tile.into_iter().enumerate() {
            for (k, line) in lines {
                let e = match by_key.get_mut(&k) {
                    Some(e) => e,
                    None => by_key.entry(k).or_insert(KeyLines { text: String::new(), lines: Vec::new() }),
                };
                e.text.push_str(&line);
                e.lines.push((tiles[c * CHUNK + j].0, u32::try_from(line.len()).unwrap()));
            }
        }
    }
    p.done();
    let mut keys: Vec<String> = by_key.keys().cloned().collect();
    keys.sort_by(|a, b| js_cmp(a, b));
    std::fs::create_dir_all(out).unwrap();
    // The columns, and apart, their counts (#523: in the columns' blocks, they'd make a
    // query's reads and the directory it reads whole a third again as big).
    let (counted, keys): (Vec<String>, Vec<String>) = keys.into_iter().partition(|k| k.ends_with(COUNTS));
    let p = crate::Phase::start("columns written");
    let (members, offset, pieces) = write_blocks(&mut by_key, &keys, out, "columns", block, part_max, "");
    p.done();
    let p = crate::Phase::start("counts written");
    let counts = (!counted.is_empty()).then(|| write_blocks(&mut by_key, &counted, out, "counts", block, part_max, COUNTS));
    p.done();


    // The index, as indexfile.mjs's writeIndex: its parts' starts alone where they're
    // tiles.N.pack, and the packs' path from OUT (PACKS).
    let o = index.as_object_mut().unwrap();
    if !packs.is_empty() && o.contains_key("parts") {
        let ps: Vec<Value> = packed
            .iter()
            .map(|(f, s)| {
                let mut m = Map::new();
                m.insert("file".into(), format!("{packs}/{f}").into());
                m.insert("start".into(), (*s).into());
                Value::Object(m)
            })
            .collect();
        o.insert("parts".into(), ps.into());
    } else if !packs.is_empty() {
        let p = format!("{packs}/{}", o["pack"].as_str().unwrap());
        o.insert("pack".into(), p.into());
    } else if o.contains_key("parts") && packed.iter().enumerate().all(|(i, (f, _))| *f == format!("tiles.{i}.pack")) {
        o.insert("parts".into(), packed.iter().map(|(_, s)| Value::from(*s)).collect());
    }
    let mut c = Map::new();
    // (Its blocks in binary, #551: encode_block.)
    c.insert("binary".into(), 1.into());
    // (Their directories in pieces, #552: write_pieces.)
    let mut p = Map::new();
    p.insert("columns".into(), pieces);
    if let Some((_, _, cp)) = &counts {
        p.insert("counts".into(), cp.clone());
    }
    c.insert("pieces".into(), Value::Object(p));
    let exact = counts.is_some() && !loose.load(std::sync::atomic::Ordering::Relaxed);
    if exact {
        c.insert("exact".into(), 1.into());
    } else if tallies.is_some() {
        eprintln!("goblin-rs columns: a tile's tallies don't fit its head: no exact counts");
    }
    o.insert("columns".into(), Value::Object(c));
    let mut s = String::new();
    js_json(&mut s, &index);
    std::fs::write(format!("{out}/index.json"), s).unwrap();
    println!("{} keys, {} blocks, {:.1} MB (heads {:.1} MB)", keys.len(), members.len(), offset as f64 / 1e6, head_bytes as f64 / 1e6);
    if let Some((m, o, _)) = counts {
        println!("counts: {} keys, {} blocks, {:.1} MB", counted.len(), m.len(), o as f64 / 1e6);
    }
}
