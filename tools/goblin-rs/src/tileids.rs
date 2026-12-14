// SPDX-License-Identifier: AGPL-3.0-only
// tools/gob-lite/tileids.mjs: the OSM IDs in a PMTiles archive's tiles at one zoom, in its
// scheme (openmaptiles or protomaps, by the archive's metadata name), as the same JSON
// (IDs in the order first met, tiles in the archive's order). Tiles are read in parallel;
// a tile that several entries share (the sea, the land) is read once.
//   goblin-rs tileids ARCHIVE.pmtiles OUT.json [ZOOM]

use crate::json;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::io::{Read, Write};
use std::os::unix::fs::FileExt;

struct Entry {
    id: u64,
    run: u64,
    len: u64,
    ofs: u64,
}

fn varint(b: &[u8], p: &mut usize) -> u64 {
    let (mut v, mut s) = (0u64, 0);
    loop {
        let c = b[*p];
        *p += 1;
        v |= ((c & 127) as u64) << s;
        if c & 128 == 0 {
            return v;
        }
        s += 7;
    }
}

fn unz(b: Vec<u8>, c: u8) -> Vec<u8> {
    if c != 2 {
        return b;
    }
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(&b[..]).read_to_end(&mut out).unwrap();
    out
}

fn parse_dir(b: &[u8]) -> Vec<Entry> {
    let mut p = 0;
    let n = varint(b, &mut p) as usize;
    let mut e: Vec<Entry> = Vec::with_capacity(n);
    let mut last = 0;
    for _ in 0..n {
        last += varint(b, &mut p);
        e.push(Entry { id: last, run: 0, len: 0, ofs: 0 });
    }
    for x in e.iter_mut() {
        x.run = varint(b, &mut p);
    }
    for x in e.iter_mut() {
        x.len = varint(b, &mut p);
    }
    for i in 0..n {
        let v = varint(b, &mut p);
        e[i].ofs = if v == 0 && i > 0 { e[i - 1].ofs + e[i - 1].len } else { v - 1 };
    }
    e
}

/// A vector tile's features' IDs, by layer: (layer name, ids).
fn tile_ids(b: &[u8]) -> Vec<(String, Vec<u64>)> {
    let mut out = Vec::new();
    let mut p = 0;
    while p < b.len() {
        let key = varint(b, &mut p);
        let (field, wire) = (key >> 3, key & 7);
        let body = match wire {
            0 => {
                varint(b, &mut p);
                continue;
            }
            1 => {
                p += 8;
                continue;
            }
            5 => {
                p += 4;
                continue;
            }
            2 => {
                let n = varint(b, &mut p) as usize;
                p += n;
                &b[p - n..p]
            }
            _ => panic!("tileids: wire type {wire}"),
        };
        if field != 3 {
            continue;
        }
        // A layer: its name (1) and features (2).
        let (mut name, mut ids) = (String::new(), Vec::new());
        let mut q = 0;
        while q < body.len() {
            let key = varint(body, &mut q);
            let (field, wire) = (key >> 3, key & 7);
            match wire {
                0 => {
                    varint(body, &mut q);
                }
                1 => q += 8,
                5 => q += 4,
                2 => {
                    let n = varint(body, &mut q) as usize;
                    let v = &body[q..q + n];
                    q += n;
                    if field == 1 {
                        name = String::from_utf8_lossy(v).into_owned();
                    } else if field == 2 {
                        // A feature: its id (1), if it has one.
                        let mut r = 0;
                        while r < v.len() {
                            let key = varint(v, &mut r);
                            match key & 7 {
                                0 => {
                                    let x = varint(v, &mut r);
                                    if key >> 3 == 1 {
                                        ids.push(x);
                                    }
                                }
                                1 => r += 8,
                                5 => r += 4,
                                2 => {
                                    let n = varint(v, &mut r) as usize;
                                    r += n;
                                }
                                w => panic!("tileids: wire type {w}"),
                            }
                        }
                    }
                }
                w => panic!("tileids: wire type {w}"),
            }
        }
        out.push((name, ids));
    }
    out
}

pub fn run(path: &str, out: &str, z: u32) {
    let f = std::fs::File::open(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let get = |o: u64, n: u64| {
        let mut b = vec![0u8; n as usize];
        f.read_exact_at(&mut b, o).unwrap();
        b
    };
    let h = get(0, 127);
    let u64at = |o: usize| u64::from_le_bytes(h[o..o + 8].try_into().unwrap());
    let (root_ofs, root_len, meta_ofs, meta_len, leaf_ofs, data_ofs) = (u64at(8), u64at(16), u64at(24), u64at(32), u64at(40), u64at(56));
    let (ic, tc) = (h[97], h[98]);
    let meta: serde_json::Value = serde_json::from_slice(&unz(get(meta_ofs, meta_len), ic)).unwrap();
    let pm = meta["name"].as_str() == Some("Protomaps Basemap");
    let osm_time = meta["planetiler:osm:osmosisreplicationtime"].as_str().map(String::from);
    let first: u64 = (0..z).map(|t| 4u64.pow(t)).sum();
    let last = first + 4u64.pow(z);
    // The tile entries at the zoom, in the archive's order.
    let mut entries: Vec<Entry> = Vec::new();
    fn walk(dir: Vec<Entry>, first: u64, last: u64, get: &dyn Fn(u64, u64) -> Vec<u8>, leaf_ofs: u64, ic: u8, out: &mut Vec<Entry>) {
        for e in dir {
            if e.run == 0 {
                walk(parse_dir(&unz(get(leaf_ofs + e.ofs, e.len), ic)), first, last, get, leaf_ofs, ic, out);
                continue;
            }
            if e.id + e.run <= first || e.id >= last {
                continue;
            }
            out.push(e);
        }
    }
    walk(parse_dir(&unz(get(root_ofs, root_len), ic)), first, last, &get, leaf_ofs, ic, &mut entries);
    let tiles: u64 = entries.iter().map(|e| (e.id + e.run).min(last) - e.id.max(first)).sum();
    // A chunk of entries at a time, in order: each distinct tile's IDs read once, in parallel.
    let mut sets: [(FxHashSet<u64>, Vec<u64>); 3] = Default::default();
    let mut other = 0u64;
    let mut by_layer: Vec<(String, u64)> = Vec::new();
    const PM: u64 = 1 << 44;
    for chunk in entries.chunks(200_000) {
        let mut distinct: Vec<(u64, u64)> = chunk.iter().map(|e| (e.ofs, e.len)).collect();
        distinct.sort_unstable();
        distinct.dedup();
        let read: Vec<Vec<(String, Vec<u64>)>> = distinct.par_iter().map(|&(o, n)| tile_ids(&unz(get(data_ofs + o, n), tc))).collect();
        let at: FxHashMap<u64, usize> = distinct.iter().enumerate().map(|(i, &(o, _))| (o, i)).collect();
        for e in chunk {
            for (name, ids) in &read[at[&e.ofs]] {
                match by_layer.iter_mut().find(|(n, _)| n == name) {
                    Some(x) => x.1 += ids.len() as u64,
                    None => by_layer.push((name.clone(), ids.len() as u64)),
                }
                for &id in ids {
                    // (Over 2^53, which tileids.mjs can't read exactly: not an OSM feature's.)
                    if id > (1 << 53) - 1 {
                        other += 1;
                        continue;
                    }
                    let (ty, osm) = if pm { (id / PM, id % PM) } else { (id % 10, id / 10) };
                    if (1..=3).contains(&ty) {
                        let s = &mut sets[ty as usize - 1];
                        if s.0.insert(osm) {
                            s.1.push(osm);
                        }
                    } else {
                        other += 1;
                    }
                }
            }
        }
    }
    let scheme = if pm { "protomaps" } else { "openmaptiles" };
    println!("z{z} ({scheme}): {tiles} tiles; ids: {} nodes, {} ways, {} relations, {other} other", sets[0].1.len(), sets[1].1.len(), sets[2].1.len());
    let layers: Vec<String> = by_layer.iter().map(|(n, c)| format!("{}:{c}", { let mut s = String::new(); json::string(&mut s, n); s })).collect();
    println!("features by layer: {{{}}}", layers.join(","));
    let mut w = std::io::BufWriter::new(std::fs::File::create(out).unwrap());
    write!(w, "{{\"zoom\":{z}").unwrap();
    if pm {
        let mut s = String::from(",\"scheme\":\"protomaps\"");
        if let Some(t) = &osm_time {
            s.push_str(",\"osm\":");
            json::string(&mut s, t);
        }
        w.write_all(s.as_bytes()).unwrap();
    }
    for (k, (_, list)) in ["node", "way", "relation"].iter().zip(&sets) {
        write!(w, ",\"{k}\":[").unwrap();
        for (i, x) in list.iter().enumerate() {
            if i > 0 {
                w.write_all(b",").unwrap();
            }
            write!(w, "{x}").unwrap();
        }
        w.write_all(b"]").unwrap();
    }
    w.write_all(b"}").unwrap();
    w.flush().unwrap();
}
