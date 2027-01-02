// SPDX-License-Identifier: AGPL-3.0-only
// The by-kind copy's directory (kinds.json, goblin-rs kinds) in pieces (#506): read whole, it's
// 1.5 MB on the planet, for a query of one city's cafés. The kinds' names apart, and the top
// refs' summaries by key (#1512), read as a query needs them; the rest is the root, with where
// each top ref's names are among them, and each piece of names' first (which keys a query reads,
// js/goblin/kinds.js kindKeysFor, says which pieces, #1549). The build's (`goblin-rs kindspieces
// DIR`, in place, its index.json's `kinds` given `root`) and a furfle cut's (tools/furfle copy.rs).
// (Before #1549, tools/goblin/kindspieces.mjs and kindssplit.mjs, and each top ref's summary and
// names a piece too, kinds.pieces.bin.)
//   kinds.names.bin: the kinds' names, in order, EVERY a piece, newline-joined; packed. (Which
//   piece a name is in: each piece's first, the root's split's `firsts`.)
//   kinds.sums.bin: the keys of the summaries in buckets, by their hash (bucket_of), a piece
//   each: for each of its keys, what each top ref has of it (from its own entries or its
//   group's); then a piece of what each has of the rest (the summary's entries for any key
//   it doesn't name), and each's types and themes. Unsigned LEB128 varints: a bucket's piece,
//   how many keys, each (its length in bytes, and it, then its list); the rest's, its list,
//   then how many refs, each (its place from the one before's, its types, its themes). A
//   list: how many values, each (its length in bytes, and it), then how many refs, each (its
//   place from the one before's, how many entries, and each: 0 for none, 1 for some value it
//   doesn't name, else the value's place, from 2; its types, themes, and which of the two
//   "if not" it has, 1 and 2, and them). Packed. Version 2 (#1549): all a summary has, so the
//   map reads these for a filter with no kind's tag (js/goblin/kindssums.js readSums).
//   kinds.root.bin: js/goblin/kindsroot.js says it (decodeRoot), packed.
use crate::mercator;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

type Res<T> = Result<T, String>;

fn pack(b: &[u8]) -> Vec<u8> {
    crate::pack::pack_small(b)
}
fn four(v: &Value) -> [f64; 4] {
    [0, 1, 2, 3].map(|i| v[i].as_f64().unwrap_or(f64::NAN))
}
fn starts(v: &Value) -> Vec<u64> {
    v.as_array().into_iter().flatten().filter_map(|v| v.as_u64()).collect()
}

/// `goblin-rs kindspieces DIR`: its by-kind copy's kinds.json (version 3) in pieces, beside it;
/// its index.json's `kinds` given `root`. A copy without kind names is left as it is.
pub fn run(dir: &str) {
    let path = format!("{dir}/index.json");
    let mut index: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    if index["kinds"]["version"] != 3 {
        println!("kindspieces: {dir}: no by-kind copy with kind names (version 3): left as it is");
        return;
    }
    let file = index["kinds"]["index"].as_str().unwrap_or("kinds.json").to_string();
    let whole: Value = serde_json::from_slice(&std::fs::read(format!("{dir}/{file}")).unwrap()).unwrap();
    let (split, root) = pieces_of(&whole).unwrap();
    std::fs::write(format!("{dir}/{NAMES}"), &split.names).unwrap();
    std::fs::write(format!("{dir}/{SUMS}"), &split.sums).unwrap();
    std::fs::write(format!("{dir}/kinds.root.bin"), &root).unwrap();
    // (An older build's, gone: nothing reads it.)
    let _ = std::fs::remove_file(format!("{dir}/kinds.pieces.bin"));
    index["kinds"]["root"] = "kinds.root.bin".into();
    let mut s = String::new();
    crate::themed::js_json(&mut s, &index);
    // (All at once: another step may be reading it.)
    std::fs::write(format!("{path}.part"), s).unwrap();
    std::fs::rename(format!("{path}.part"), &path).unwrap();
    let kb = |n: usize| format!("{:.0} kB", n as f64 / 1e3);
    println!("kindspieces: {} pieces, {} in all; kinds.root.bin {}", split.name_lengths.len() + split.bucket_lengths.len() + 1, kb(split.names.len() + split.sums.len()), kb(root.len()));
}

/// The split's files (tools/goblin/kindssplit.mjs): the kinds' names, EVERY a piece, and the top
/// refs' summaries by key, version 2, #1549.
pub const NAMES: &str = "kinds.names.bin";
pub const SUMS: &str = "kinds.sums.bin";
pub const EVERY: usize = 512;
pub struct Split {
    pub names: Vec<u8>,
    pub sums: Vec<u8>,
    pub said: Value,
    pub name_lengths: Vec<u64>,
    pub bucket_lengths: Vec<u64>,
    pub rest_length: u64,
}
/// A key's bucket of n: its FNV-1a hash, of its UTF-8, mod n (js/goblin/kindssums.js bucketOf).
fn bucket_of(key: &str, n: usize) -> usize {
    let h = key.bytes().fold(0x811c9dc5u32, |h, b| (h ^ b as u32).wrapping_mul(0x01000193));
    (h as usize) % n.max(1)
}
fn put(out: &mut Vec<u8>, mut n: u64) {
    while n >= 128 {
        out.push(n as u8 | 128);
        n >>= 7;
    }
    out.push(n as u8);
}
/// kindssplit.mjs's splitOf: the kinds' names in order, and each top ref's summary ([types,
/// themes, { key: entries }, [[keys, entries]…], entries of the rest]).
pub fn split_of(kinds: &[Value], summaries: &[&Value]) -> Res<Split> {
    let name_bufs: Vec<Vec<u8>> = kinds.chunks(EVERY).map(|c| pack(c.iter().map(|k| k.as_str().unwrap_or("")).collect::<Vec<_>>().join("\n").as_bytes())).collect();
    let none = Vec::new();
    let (mut by_key, mut rest, mut all): (BTreeMap<String, Vec<(usize, &Vec<Value>)>>, Vec<(usize, &Vec<Value>)>, Vec<(usize, u64, u64)>) = Default::default();
    for (i, s) in summaries.iter().enumerate() {
        if !s.is_array() || s[2].is_null() || s[2] == false || !s[3].is_array() {
            continue;
        }
        all.push((i, s[0].as_u64().unwrap_or(0), s[1].as_u64().unwrap_or(0)));
        let own = s[2].as_object().into_iter().flatten().map(|(k, es)| (k.as_str(), es));
        let grouped = s[3].as_array().into_iter().flatten().flat_map(|g| g[0].as_array().into_iter().flatten().map(move |k| (k.as_str().unwrap_or(""), &g[1])));
        for (k, es) in own.chain(grouped) {
            by_key.entry(k.to_string()).or_default().push((i, es.as_array().unwrap_or(&none)));
        }
        rest.push((i, s[4].as_array().unwrap_or(&none)));
    }
    let text = |out: &mut Vec<u8>, v: &str| {
        put(out, v.len() as u64);
        out.extend_from_slice(v.as_bytes());
    };
    let list = |out: &mut Vec<u8>, l: &[(usize, &Vec<Value>)]| -> Res<()> {
        let strings: BTreeSet<&str> = l.iter().flat_map(|(_, es)| es.iter().filter_map(|e| e[0].as_str())).collect();
        let place: BTreeMap<&str, u64> = strings.iter().enumerate().map(|(k, v)| (*v, k as u64 + 2)).collect();
        put(out, strings.len() as u64);
        strings.iter().for_each(|v| text(out, v));
        put(out, l.len() as u64);
        let mut last = 0;
        for &(i, es) in l {
            put(out, (i - last) as u64);
            last = i;
            put(out, es.len() as u64);
            for e in es {
                let n = |v: &Value| v.as_u64().ok_or_else(|| format!("kinds.json: an entry this doesn't read: {e}"));
                put(out, match &e[0] { Value::Null => 0, Value::String(v) => place[v.as_str()], _ => 1 });
                put(out, n(&e[1])?);
                put(out, n(&e[2])?);
                let (a, b) = (e.get(3).filter(|v| !v.is_null()), e.get(4).filter(|v| !v.is_null()));
                put(out, a.is_some() as u64 | (b.is_some() as u64) << 1);
                for v in a.into_iter().chain(b) {
                    put(out, n(v)?);
                }
            }
        }
        Ok(())
    };
    let n = by_key.len().max(1);
    let mut buckets: Vec<Vec<&str>> = vec![Vec::new(); n];
    for k in by_key.keys() {
        buckets[bucket_of(k, n)].push(k);
    }
    let bucket_bufs = buckets.iter().map(|ks| {
        let mut out = Vec::new();
        put(&mut out, ks.len() as u64);
        for k in ks {
            text(&mut out, k);
            list(&mut out, &by_key[*k])?;
        }
        Ok(pack(&out))
    }).collect::<Res<Vec<_>>>()?;
    let mut out = Vec::new();
    list(&mut out, &rest)?;
    put(&mut out, all.len() as u64);
    let mut last = 0;
    for (i, t, h) in all {
        put(&mut out, (i - last) as u64);
        last = i;
        put(&mut out, t);
        put(&mut out, h);
    }
    let rest_buf = pack(&out);
    let firsts: Vec<Value> = kinds.iter().step_by(EVERY).cloned().collect();
    Ok(Split {
        said: json!({ "names": NAMES, "sums": SUMS, "every": EVERY, "version": 2, "firsts": firsts }),
        name_lengths: name_bufs.iter().map(|b| b.len() as u64).collect(),
        bucket_lengths: bucket_bufs.iter().map(|b| b.len() as u64).collect(),
        rest_length: rest_buf.len() as u64,
        names: name_bufs.concat(),
        sums: [bucket_bufs.concat(), rest_buf].concat(),
    })
}

/// kinds.json's kinds' names and summaries, split, and the rest, the root
/// (tools/goblin/kindspieces.mjs, js/goblin/kindsroot.js): the split, and the root's bytes.
pub fn pieces_of(whole: &Value) -> Res<(Split, Vec<u8>)> {
    let none = Vec::new();
    let list = |k: &str| whole[k].as_array().unwrap_or(&none);
    let (refs, kinds) = (list("refs"), list("kinds"));
    let of = |r: &Value| (r[8][0].as_u64().unwrap_or(0) as usize, r[8][1].as_u64().unwrap_or(0) as usize);
    let split = split_of(kinds, &refs.iter().map(|r| &r[3]).collect::<Vec<_>>())?;
    let mut said = Map::new();
    said.insert("version".into(), whole["version"].clone());
    for k in ["keys", "covers"] {
        if !whole[k].is_null() {
            said.insert(k.into(), whole[k].clone());
        }
    }
    said.insert("count".into(), kinds.len().into());
    said.insert("split".into(), split.said.clone());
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
    // (No piece of each top ref's, #1549; the split's pieces.)
    put(0);
    for l in [&split.name_lengths, &split.bucket_lengths] {
        put(l.len() as u64);
        l.iter().for_each(|&n| put(n));
    }
    put(split.rest_length);
    Ok((split, pack(&out)))
}

const CELL: f64 = 64.0;
pub fn cell(x: i64, y: i64) -> [f64; 2] {
    [mercator::lon_from_x(x as f64 * CELL), mercator::lat_from_y(y as f64 * CELL)]
}
/// The tile grid's cells (js/goblin/codec.js), rounded out: the most west and south, the least
/// east and north, whose points hold the box.
pub fn box_cells(b: &[f64; 4]) -> [i64; 4] {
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
pub const MORE: [(&str, usize); 3] = [("most", 9), ("pop", 10), ("long", 12)];


#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_boxs_cells_hold_it_and_read_back_the_same() {
        let b = [-80.123456, 43.4, -80.1, 43.51234];
        let c = box_cells(&b);
        let (p, q) = (cell(c[0], c[1]), cell(c[2], c[3]));
        assert!(p[0] <= b[0] && p[1] <= b[1] && q[0] >= b[2] && q[1] >= b[3]);
        assert_eq!(box_cells(&[p[0], p[1], q[0], q[1]]), c);
    }
}
