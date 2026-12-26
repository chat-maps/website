// SPDX-License-Identifier: AGPL-3.0-only
//! A region's own place index (chat-maps/data-places src/region.js, cells.js and
//! prefixshards/build.js, whose comments say the formats): the places whose box meets one of the
//! region's, read from the published cell file by range, and built into an index like the
//! published one, so what searches that searches it.
use crate::net::{each, runs, Net, RUN_MAX};
use crate::reach::{meet, union, Box4, NONE};
use furfle_sql::{places::{compact, normalize}, Res};
use serde_json::{json, Map, Value};
use sha2::Digest;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::sync::Mutex;

const SHARD: usize = 65536;
const SUMMARY: usize = 262144;
const BEST: usize = 1000;

fn inflate(b: &[u8]) -> Res<Vec<u8>> {
    let mut out = Vec::new();
    flate2::read::DeflateDecoder::new(b).read_to_end(&mut out).map_err(|e| format!("the places' cells: {e}"))?;
    Ok(out)
}
fn deflate(b: &[u8]) -> Vec<u8> {
    let mut e = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::best());
    e.write_all(b).and_then(|_| e.finish()).expect("to memory")
}
fn uint(b: &mut &[u8]) -> Res<u64> {
    let (mut v, mut s) = (0, 0);
    loop {
        let (&c, rest) = b.split_first().ok_or("the places' cells: cut short")?;
        *b = rest;
        v |= ((c & 127) as u64) << s;
        s += 7;
        if c < 128 {
            return Ok(v);
        }
    }
}
fn put(out: &mut Vec<u8>, mut v: usize) {
    while v >= 128 {
        out.push(v as u8 | 128);
        v >>= 7;
    }
    out.push(v as u8);
}

/// Lines by column, as they're stored: how many, each one's fields' number, then their fields.
fn to_columns(lines: &[&str]) -> String {
    let rows: Vec<Vec<&str>> = lines.iter().map(|l| l.split('\t').collect()).collect();
    let mut out: Vec<String> = vec![rows.len().to_string()];
    out.extend(rows.iter().map(|r| r.len().to_string()));
    for i in 0..rows.iter().map(|r| r.len()).max().unwrap_or(0) {
        out.extend(rows.iter().filter_map(|r| r.get(i).map(|s| s.to_string())));
    }
    out.join("\n")
}
fn from_columns(text: &str) -> Option<Vec<String>> {
    let mut parts = text.split('\n');
    let n: usize = parts.next()?.parse().ok()?;
    let widths = (0..n).map(|_| parts.next()?.parse::<usize>().ok()).collect::<Option<Vec<_>>>()?;
    let mut rows = vec![String::new(); n];
    for i in 0..widths.iter().copied().max().unwrap_or(0) {
        for (r, _) in rows.iter_mut().zip(&widths).filter(|(_, &w)| i < w) {
            if i > 0 {
                r.push('\t');
            }
            r.push_str(parts.next()?);
        }
    }
    parts.next().is_none().then_some(rows)
}
fn line_box(l: &str) -> Option<Box4> {
    let b: Vec<f64> = l.split('\t').nth(4)?.split(',').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    (b.len() == 4).then(|| [b[0], b[1], b[0] + b[2], b[1] + b[3]])
}

/// The cell file's lines whose box meets one of `boxes`, and its meta.
fn lines_in(net: &Net, file: &str, boxes: &[Box4]) -> Res<(Value, Vec<String>)> {
    let odd = |what: &str| format!("{file}: {what}");
    let head = net.get(file, Some((0, 65536)))?;
    let word = |i: usize| u32::from_le_bytes(head[i..i + 4].try_into().unwrap()) as usize;
    if !head.starts_with(b"PCEL") || word(4) != 1 {
        return Err(odd("not a cell file this reads"));
    }
    let (meta_end, start) = (16 + word(8), 16 + word(8) + word(12));
    let front = if head.len() >= start { head } else { net.get(file, Some((0, start as u64)))? };
    let meta: Value = serde_json::from_slice(&front[16..meta_end]).map_err(|e| odd(&e.to_string()))?;
    if meta["format"] != "place-cells-1" {
        return Err(odd("not cells this reads"));
    }
    let dir = inflate(&front[meta_end..start])?;
    let mut r = &dir[..];
    let (mut want, mut at) = (Vec::new(), start as u64);
    for z in 0..=meta["maxZoom"].as_u64().unwrap_or(0) {
        let (size, cols) = (360.0 / 2f64.powi(z as i32), 1u64 << z);
        // (A line's box is in its cell and those round it: the cells a box meets, and those.)
        let near: Vec<[i64; 4]> = boxes.iter().map(|b| [((b[0] + 180.0) / size).floor() as i64 - 1, ((b[1] + 90.0) / size).floor() as i64 - 1, ((b[2] + 180.0) / size).floor() as i64 + 1, ((b[3] + 90.0) / size).floor() as i64 + 1]).collect();
        let mut number = 0;
        let cells = (0..uint(&mut r)?).map(|_| { number += uint(&mut r)?; Ok(number) }).collect::<Res<Vec<u64>>>()?;
        for c in cells {
            let n = uint(&mut r)?;
            let (x, y) = ((c % cols) as i64, (c / cols) as i64);
            if near.iter().any(|b| x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) {
                want.push((at, n));
            }
            at += n;
        }
    }
    let lines = Mutex::new(Vec::new());
    each(&runs(want.clone(), RUN_MAX, |_| 0), |&(s, len)| {
        let raw = net.get(file, Some((s, len)))?;
        for &(a, n) in &want[want.partition_point(|c| c.0 < s)..want.partition_point(|c| c.0 < s + len)] {
            let text = String::from_utf8(inflate(&raw[(a - s) as usize..(a + n - s) as usize])?).map_err(|_| odd("not text"))?;
            let rows = from_columns(&text).ok_or_else(|| odd("a cell that doesn't add up"))?;
            lines.lock().unwrap().extend(rows.into_iter().filter(|l| line_box(l).is_some_and(|b| boxes.iter().any(|o| meet(&b, o)))));
        }
        Ok(())
    })?;
    let mut lines = lines.into_inner().unwrap();
    lines.sort_unstable();
    Ok((meta, lines))
}

/// How well known a place is, as data-places' placeScore.
fn score(l: &str) -> u64 {
    let c: Vec<&str> = l.splitn(8, '\t').collect();
    let n = |i: usize| c.get(i).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
    let b: Vec<f64> = c.get(4).into_iter().flat_map(|b| b.split(',')).map(|x| x.parse().unwrap_or(0.0)).collect();
    let size = ((10.0 * (b[2] * b[3]).log10() + 0.5).floor() + 60.0).clamp(0.0, 99.0);
    ((n(5) * 5.0 + n(6)) * 100.0 + size) as u64
}

struct Row {
    key: String,
    score: u64,
    line: String,
}
fn blob(copies: &[usize], rows: &[usize], all: &[Row]) -> Vec<u8> {
    let lines: Vec<&str> = copies.iter().chain(rows).map(|&i| all[i].line.as_str()).collect();
    deflate(format!("{}\n{}", copies.len(), to_columns(&lines)).as_bytes())
}
/// The rows of lo..hi whose key starts `key`, or is it.
fn copies_of(all: &[Row], key: &str, lo: usize, hi: usize) -> Vec<usize> {
    let mut out = Vec::new();
    for end in key.char_indices().map(|(i, c)| i + c.len_utf8()) {
        let p = &key[..end];
        let from = lo + all[lo..hi].partition_point(|r| r.key.as_str() < p);
        out.extend((from..hi).take_while(|&j| all[j].key == p));
    }
    out
}
/// The most rows from lo on that take SHARD bytes or less, about (one, at least): where they end.
fn fill(all: &[Row], lo: usize) -> usize {
    let size = |r: &Row| r.line.len() + 1;
    let range = |hi: usize| (lo..hi).collect::<Vec<_>>();
    let (mut ratio, mut best) = (4.0f64, lo + 1);
    for _ in 0..8 {
        let (mut hi, mut n) = (lo, 0);
        while hi < all.len() && (hi == lo || (n + size(&all[hi])) as f64 <= SHARD as f64 * ratio * 0.97) {
            n += size(&all[hi]);
            hi += 1;
        }
        let len = blob(&[], &range(hi), all).len();
        let fits = len <= SHARD;
        if fits {
            best = best.max(hi);
            if hi == all.len() || len as f64 > SHARD as f64 * 0.95 {
                break;
            }
        }
        ratio = n as f64 / len as f64 * if fits { 1.0 } else { 0.95 };
    }
    best
}
/// Where to end a shard: at hi, or a little before it, where fewest rows before have keys that
/// start the next one's (each shard starts with copies of those).
fn cut_at(all: &[Row], lo: usize, hi: usize) -> usize {
    if hi >= all.len() {
        return hi;
    }
    (hi - (hi - lo) / 4..=hi).rev().filter(|&c| c > lo).min_by_key(|&c| (copies_of(all, &all[c].key, lo, c).len(), hi - c)).unwrap_or(hi)
}

/// The index, of these lines (js: prefixshards build).
fn build(lines: Vec<String>, meta: Value) -> Vec<u8> {
    let n = lines.len();
    let mut all: Vec<Row> = lines.into_iter().map(|line| Row { key: compact(&normalize(line.split('\t').nth(1).unwrap_or(""))), score: score(&line), line }).filter(|r| !r.key.is_empty()).collect();
    let dropped = n - all.len();
    all.sort_by(|a, b| a.key.cmp(&b.key)); // (stable: those of one key as they came)
    let (mut firsts, mut shards, mut copies, mut lo) = (Vec::new(), Vec::new(), 0, 0);
    while lo < all.len() {
        let hi = cut_at(&all, lo, fill(&all, lo));
        let before = copies_of(&all, &all[lo].key, 0, lo);
        copies += before.len();
        firsts.push(all[lo].key.clone());
        shards.push(blob(&before, &(lo..hi).collect::<Vec<_>>(), &all));
        lo = hi;
    }
    // Summaries: of every prefix whose shards take more than SUMMARY, the best rows.
    let (mut summaries, mut entries): (Vec<Vec<u8>>, Vec<(String, usize, usize)>) = (Vec::new(), Vec::new());
    let mut seen: HashMap<(Vec<usize>, Vec<usize>), usize> = HashMap::new();
    let mut pending = vec![String::new()];
    while let Some(prefix) = pending.pop() {
        let a = firsts.partition_point(|f| *f <= prefix).max(1) - 1;
        let b = a + firsts.iter().skip(a + 1).take_while(|f| f.starts_with(&prefix)).count();
        if firsts.is_empty() || a == b || shards[a..=b].iter().map(|s| s.len()).sum::<usize>() <= SUMMARY {
            continue;
        }
        let lo = all.partition_point(|r| r.key < prefix);
        let mid = lo + all[lo..].iter().take_while(|r| r.key == prefix).count();
        let hi = mid + all[mid..].iter().take_while(|r| r.key.starts_with(&prefix)).count();
        let mut best: Vec<usize> = (mid..hi).collect();
        best.sort_by(|&a, &b| all[b].score.cmp(&all[a].score).then_with(|| all[a].key.cmp(&all[b].key)).then_with(|| all[a].line.cmp(&all[b].line)).then(a.cmp(&b)));
        best.truncate(BEST);
        let before = copies_of(&all, &prefix, 0, mid);
        let k = *seen.entry((before.clone(), best.clone())).or_insert_with(|| {
            copies += before.len();
            summaries.push(blob(&before, &best, &all));
            summaries.len() - 1
        });
        entries.push((prefix.clone(), k, hi - mid));
        let mut j = mid;
        while j < hi {
            let mut next = prefix.clone();
            next.extend(all[j].key[prefix.len()..].chars().next());
            j += all[j..hi].iter().take_while(|r| r.key.starts_with(&next)).count();
            pending.push(next);
        }
    }
    entries.sort();
    let mut toc = Vec::new();
    let keys = |toc: &mut Vec<u8>, ks: Vec<&String>| for k in ks {
        put(toc, k.len());
        toc.extend_from_slice(k.as_bytes());
    };
    put(&mut toc, summaries.len());
    summaries.iter().for_each(|s| put(&mut toc, s.len()));
    put(&mut toc, shards.len());
    keys(&mut toc, firsts.iter().collect());
    shards.iter().for_each(|s| put(&mut toc, s.len()));
    put(&mut toc, entries.len());
    keys(&mut toc, entries.iter().map(|e| &e.0).collect());
    entries.iter().for_each(|e| put(&mut toc, e.1));
    entries.iter().for_each(|e| put(&mut toc, e.2));
    let contents = deflate(&toc);
    let meta = json!({ "records": all.len(), "dropped": dropped, "shards": shards.len(), "summaries": summaries.len(), "copies": copies, "k": BEST, "summaryBytes": SUMMARY, "meta": meta }).to_string();
    let mut out = b"PSHD".to_vec();
    for n in [1, meta.len(), contents.len()] {
        out.extend_from_slice(&(n as u32).to_le_bytes());
    }
    out.extend_from_slice(meta.as_bytes());
    out.extend(contents);
    summaries.iter().chain(&shards).for_each(|s| out.extend_from_slice(s));
    out
}

/// A region's: its bytes, its file's name, and its pointer (latest.json beside it).
pub fn of(net: &Net, boxes: &[Box4]) -> Res<(Vec<u8>, String, Value)> {
    let mut said = net.json("places/latest.json")?;
    let info = said.as_object_mut().ok_or("places/latest.json: not one this reads")?;
    let cells = info.shift_remove("cells").and_then(|c| Some(c.as_str()?.rsplit('/').next()?.to_string())).ok_or("the place index names no cell file, so a region's places can't be read on their own")?;
    info.shift_remove("url");
    let (meta, lines) = lines_in(net, &format!("places/{cells}"), boxes)?;
    if meta["index"]["format"] != "places-1" {
        return Err(format!("places/{cells}: lines this doesn't read"));
    }
    let mut of = Map::new();
    of.insert("region".into(), json!(boxes.iter().fold(NONE, union)));
    if boxes.len() > 1 {
        of.insert("boxes".into(), json!(boxes));
    }
    let mut mine = meta["index"].as_object().cloned().unwrap_or_default();
    mine.insert("lines".into(), lines.len().into());
    mine.insert("places".into(), lines.iter().filter_map(|l| l.split('\t').next()).collect::<HashSet<_>>().len().into());
    mine.extend(of.clone());
    let bytes = build(lines, mine.into());
    let hash: String = sha2::Sha256::digest(&bytes).iter().take(6).map(|b| format!("{b:02x}")).collect();
    let name = format!("places-{hash}.bin");
    let mut pointer = Map::from_iter([("url".to_string(), json!(name))]);
    pointer.extend(info.clone());
    pointer.extend(of);
    Ok((bytes, name, pointer.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use furfle_sql::host::{Host, Want};

    struct Mem(HashMap<String, Vec<u8>>);
    impl Host for Mem {
        fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
            Ok(want.iter().map(|w| { let f = &self.0[&w.file]; w.n.map_or(f.clone(), |n| f[w.at as usize..(w.at as usize + n).min(f.len())].to_vec()) }).collect())
        }
    }
    #[test]
    fn columns_there_and_back() {
        let l = ["a\tb\tc", "d", "e\tf\t\tg"];
        assert_eq!(from_columns(&to_columns(&l)).unwrap(), l);
    }
    // Enough places for several shards and summaries, and each still found by its name.
    #[test]
    fn a_built_index_finds_each_place_by_its_name() {
        let mut seed = 7u64;
        let mut rand = |n: u64| { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (seed >> 33) % n };
        let lines: Vec<String> = (0..60_000).map(|i| {
            let name: String = (0..3 + rand(9)).map(|_| (b'a' + rand(12) as u8) as char).collect();
            format!("r{i}\t{name}\t9\tOntario, Canada\t-{}.{:03},43.{:03},0.1,0.1\t{}\t{}\tQ{}", 70 + rand(20), rand(1000), rand(1000), rand(60), rand(60), rand(1 << 30))
        }).collect();
        let picked: Vec<String> = (0..40).map(|_| lines[rand(60_000) as usize].split('\t').nth(1).unwrap().to_string()).collect();
        let b = build(lines, json!({}));
        assert!(b.len() > 3 * SUMMARY);
        let h = Mem(HashMap::from([("places/latest.json".into(), br#"{"url":"x.bin"}"#.to_vec()), ("places/x.bin".into(), b)]));
        let ix = furfle_sql::places::Index::open(&h).unwrap();
        for name in picked {
            let p = ix.called(&h, &name).unwrap().unwrap_or_else(|| panic!("{name}"));
            assert!(p.describe().starts_with(&format!("{name} (")), "{name}: {}", p.describe());
        }
    }
}
