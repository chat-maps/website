// What pbf-spike's joins share (#1585): places, the node store's blocks, the ways file, reading a
// PBF as it arrives, spilling to disk, and sorting what won't fit in memory.

use osmpbf::{BlobDecode, BlobReader, Element};
use rayon::prelude::*;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::os::unix::fs::FileExt;
use std::sync::Mutex;

// ---- places: Web Mercator (EPSG:3857), in eighths of a cell: 2^29 a side of the world ----

pub const UNITS: f64 = (1u64 << 29) as f64;
pub fn xy(lat: f64, lon: f64) -> (u32, u32) {
    let x = (lon + 180.0) / 360.0 * UNITS;
    let r = lat.to_radians();
    let y = (1.0 - (r.tan() + 1.0 / r.cos()).ln() / std::f64::consts::PI) / 2.0 * UNITS;
    (x.clamp(0.0, UNITS - 1.0) as u32, y.clamp(0.0, UNITS - 1.0) as u32)
}
/// The tile a place is in, at zoom z, as one number.
pub fn tile(x: u32, y: u32, z: u32) -> u32 {
    ((x >> (29 - z)) << z) | (y >> (29 - z))
}

// ---- varints ----

pub fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}
pub fn get(b: &[u8], p: &mut usize) -> u64 {
    let (mut v, mut s) = (0u64, 0);
    loop {
        let c = b[*p];
        *p += 1;
        v |= ((c & 0x7f) as u64) << s;
        if c < 0x80 {
            return v;
        }
        s += 7;
    }
}
pub fn zz(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}
pub fn unzz(v: u64) -> i64 {
    (v >> 1) as i64 ^ -((v & 1) as i64)
}
fn bits(v: u64) -> u32 {
    64 - v.leading_zeros()
}

// ---- pfor: values packed at one width, those wider as exceptions (their place and the rest of their bits) ----

fn pfor_put(out: &mut Vec<u8>, vs: &[u64]) {
    let mut count = [0u64; 65];
    for &v in vs {
        count[bits(v) as usize] += 1;
    }
    let cost = |w: u32| -> u64 { vs.len() as u64 * w as u64 + (w as usize + 1..=64).map(|b| count[b] * (16 + (b as u64 - w as u64 + 6) / 7 * 8)).sum::<u64>() };
    let w = (0..=56).min_by_key(|&w| cost(w)).unwrap();
    out.push(w as u8);
    let (mut acc, mut n) = (0u64, 0u32);
    let mask = if w == 0 { 0 } else { (1u64 << w) - 1 };
    let mut ex = Vec::new();
    for (i, &v) in vs.iter().enumerate() {
        if bits(v) > w {
            ex.push((i, v >> w));
        }
        let mut lo = v & mask;
        let mut left = w;
        while left > 0 {
            let take = left.min(64 - n).min(8);
            acc |= (lo & ((1 << take) - 1)) << n;
            lo >>= take;
            left -= take;
            n += take;
            while n >= 8 {
                out.push(acc as u8);
                acc >>= 8;
                n -= 8;
            }
        }
    }
    if n > 0 {
        out.push(acc as u8);
    }
    put(out, ex.len() as u64);
    let mut last = 0;
    for (i, hi) in ex {
        put(out, (i - last) as u64);
        put(out, hi);
        last = i;
    }
}
fn pfor_get(b: &[u8], p: &mut usize, n: usize, out: &mut Vec<u64>) {
    let w = b[*p] as u32;
    *p += 1;
    let start = out.len();
    let (mut acc, mut have, mut q) = (0u64, 0u32, *p);
    let mask = if w == 0 { 0 } else { (1u64 << w) - 1 };
    for _ in 0..n {
        while have < w {
            acc |= (b[q] as u64) << have;
            q += 1;
            have += 8;
        }
        out.push(acc & mask);
        if w > 0 {
            acc = if w >= 64 { 0 } else { acc >> w };
        }
        have -= w;
    }
    *p += (n * w as usize).div_ceil(8);
    let e = get(b, p) as usize;
    let mut at = 0;
    for _ in 0..e {
        at += get(b, p) as usize;
        out[start + at] |= get(b, p) << w;
    }
}

// ---- the node store's blocks: nodes in id order, their id gaps and places' deltas packed ----

pub type Node = (i64, u32, u32);

pub fn encode_block(out: &mut Vec<u8>, ns: &[Node]) {
    put(out, ns.len() as u64);
    put(out, ns[0].0 as u64);
    put(out, ns[0].1 as u64);
    put(out, ns[0].2 as u64);
    let gaps: Vec<u64> = ns.windows(2).map(|w| (w[1].0 - w[0].0 - 1) as u64).collect();
    let dx: Vec<u64> = ns.windows(2).map(|w| zz(w[1].1 as i64 - w[0].1 as i64)).collect();
    let dy: Vec<u64> = ns.windows(2).map(|w| zz(w[1].2 as i64 - w[0].2 as i64)).collect();
    pfor_put(out, &gaps);
    pfor_put(out, &dx);
    pfor_put(out, &dy);
}
pub fn decode_block(b: &[u8], p: &mut usize, out: &mut Vec<Node>) {
    let n = get(b, p) as usize;
    let (mut id, mut x, mut y) = (get(b, p) as i64, get(b, p) as i64, get(b, p) as i64);
    let (mut g, mut dx, mut dy) = (Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(n));
    pfor_get(b, p, n - 1, &mut g);
    pfor_get(b, p, n - 1, &mut dx);
    pfor_get(b, p, n - 1, &mut dy);
    out.push((id, x as u32, y as u32));
    for i in 0..n - 1 {
        id += g[i] as i64 + 1;
        x += unzz(dx[i]);
        y += unzz(dy[i]);
        out.push((id, x as u32, y as u32));
    }
}

// ---- a file of chunks, written from many threads, each with what's said of it ----

pub struct Chunks<K> {
    file: Mutex<(BufWriter<File>, u64, Vec<(K, u64, u32)>)>,
}
impl<K: Send> Chunks<K> {
    pub fn create(path: &str) -> Self {
        Chunks { file: Mutex::new((BufWriter::with_capacity(1 << 22, File::create(path).unwrap()), 0, Vec::new())) }
    }
    pub fn add(&self, key: K, bytes: &[u8]) {
        let mut f = self.file.lock().unwrap();
        f.0.write_all(bytes).unwrap();
        let at = f.1;
        f.1 += bytes.len() as u64;
        f.2.push((key, at, bytes.len() as u32));
    }
    /// Its index, and its size.
    pub fn done(self) -> (Vec<(K, u64, u32)>, u64) {
        let (mut w, n, ix) = self.file.into_inner().unwrap();
        w.flush().unwrap();
        (ix, n)
    }
}
pub fn read_at(f: &File, at: u64, len: u32) -> Vec<u8> {
    let mut b = vec![0; len as usize];
    f.read_exact_at(&mut b, at).unwrap();
    b
}

// ---- the ways file: for each PBF blob of ways, one zstd chunk: each way's id and its nodes' ----

pub struct Ways {
    pub ids: Vec<i64>,
    pub refs: Vec<Vec<i64>>,
}
pub fn encode_ways(ws: &[(i64, Vec<i64>)]) -> Vec<u8> {
    let mut out = Vec::new();
    put(&mut out, ws.len() as u64);
    let mut last = 0;
    for (id, refs) in ws {
        put(&mut out, (id - last) as u64);
        last = *id;
        put(&mut out, refs.len() as u64);
        let mut r = 0;
        for &n in refs {
            put(&mut out, zz(n - r));
            r = n;
        }
    }
    zstd::bulk::compress(&out, 3).unwrap()
}
pub fn decode_ways(z: &[u8]) -> Ways {
    let b = zstd::stream::decode_all(z).unwrap();
    let mut p = 0;
    let n = get(&b, &mut p) as usize;
    let (mut ids, mut refs) = (Vec::with_capacity(n), Vec::with_capacity(n));
    let mut last = 0i64;
    for _ in 0..n {
        last += get(&b, &mut p) as i64;
        ids.push(last);
        let k = get(&b, &mut p) as usize;
        let mut v = Vec::with_capacity(k);
        let mut r = 0i64;
        for _ in 0..k {
            r += unzz(get(&b, &mut p));
            v.push(r);
        }
        refs.push(v);
    }
    Ways { ids, refs }
}

/// Reads a PBF as it arrives (a path, or - for stdin): each blob of nodes to `nodes`, in no order
/// (each's in id order); each blob's ways to the ways file. Relations are left out.
/// Returns the ways file's index, (first way id, at, length, how many), in id order.
pub fn read_pbf(src: &str, ways_path: &str, nodes: &(dyn Fn(Vec<Node>) + Sync)) -> (Vec<(i64, u64, u32, u32)>, u64) {
    let r: Box<dyn Read + Send> = if src == "-" { Box::new(std::io::stdin()) } else { Box::new(File::open(src).unwrap()) };
    let ways = Chunks::create(ways_path);
    BlobReader::new(BufReader::with_capacity(1 << 24, r)).par_bridge().for_each(|blob| {
        let BlobDecode::OsmData(block) = blob.unwrap().decode().unwrap() else { return };
        let (mut ns, mut ws) = (Vec::new(), Vec::new());
        for e in block.elements() {
            match e {
                Element::DenseNode(n) => {
                    let (x, y) = xy(n.lat(), n.lon());
                    ns.push((n.id(), x, y));
                }
                Element::Node(n) => {
                    let (x, y) = xy(n.lat(), n.lon());
                    ns.push((n.id(), x, y));
                }
                Element::Way(w) => ws.push((w.id(), w.refs().collect::<Vec<_>>())),
                _ => {}
            }
        }
        if !ns.is_empty() {
            assert!(ns.windows(2).all(|w| w[0].0 < w[1].0), "a blob's nodes out of order");
            nodes(ns);
        }
        if !ws.is_empty() {
            ways.add((ws[0].0, ws.len() as u32), &encode_ways(&ws));
        }
    });
    let (mut ix, n) = ways.done();
    ix.sort_unstable_by_key(|x| x.0 .0);
    (ix.into_iter().map(|((id, k), at, len)| (id, at, len, k)).collect(), n)
}

/// A way's output: its id, its nodes' ids, and their places (deltas, varints).
pub fn encode_way(out: &mut Vec<u8>, id: i64, refs: &[i64], at: &[(u32, u32)]) {
    put(out, id as u64);
    put(out, refs.len() as u64);
    let (mut r, mut x, mut y) = (0i64, 0i64, 0i64);
    for (&n, &(a, b)) in refs.iter().zip(at) {
        put(out, zz(n - r));
        put(out, zz(a as i64 - x));
        put(out, zz(b as i64 - y));
        (r, x, y) = (n, a as i64, b as i64);
    }
}

/// What both joins agree on, in any order: each way's node at each place in it, and where it is.
pub fn mix(way: i64, pos: usize, x: u32, y: u32) -> u64 {
    let mut h = (way as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (pos as u64).wrapping_mul(0xc2b2_ae3d_27d4_eb4f);
    h ^= ((x as u64) << 32 | y as u64).wrapping_mul(0x1656_67b1_9e37_79f9);
    h ^ (h >> 29)
}

// ---- sorting pairs that may not fit in memory: sorted runs on disk, then merged ----

pub struct Sorter {
    dir: String,
    buf: Vec<(u64, u64)>,
    runs: Vec<String>,
    per: usize,
}
impl Sorter {
    pub fn new(dir: &str, per: usize) -> Self {
        std::fs::create_dir_all(dir).unwrap();
        Sorter { dir: dir.into(), buf: Vec::new(), runs: Vec::new(), per }
    }
    pub fn push(&mut self, k: u64, v: u64) {
        self.buf.push((k, v));
        if self.buf.len() >= self.per {
            self.spill();
        }
    }
    fn spill(&mut self) {
        self.buf.par_sort_unstable();
        let path = format!("{}/run{}", self.dir, self.runs.len());
        let mut w = BufWriter::with_capacity(1 << 22, File::create(&path).unwrap());
        for (k, v) in &self.buf {
            w.write_all(&k.to_le_bytes()).unwrap();
            w.write_all(&v.to_le_bytes()).unwrap();
        }
        w.flush().unwrap();
        self.buf.clear();
        self.runs.push(path);
    }
    /// Every pair, in order.
    pub fn sorted(mut self, f: &mut dyn FnMut(u64, u64)) {
        if !self.buf.is_empty() {
            self.spill();
        }
        let mut rs: Vec<BufReader<File>> = self.runs.iter().map(|p| BufReader::with_capacity(1 << 20, File::open(p).unwrap())).collect();
        let next = |r: &mut BufReader<File>| -> Option<(u64, u64)> {
            let mut b = [0u8; 16];
            r.read_exact(&mut b).ok()?;
            Some((u64::from_le_bytes(b[..8].try_into().unwrap()), u64::from_le_bytes(b[8..].try_into().unwrap())))
        };
        let mut heap = std::collections::BinaryHeap::new();
        for (i, r) in rs.iter_mut().enumerate() {
            if let Some((k, v)) = next(r) {
                heap.push(std::cmp::Reverse((k, v, i)));
            }
        }
        while let Some(std::cmp::Reverse((k, v, i))) = heap.pop() {
            f(k, v);
            if let Some((k, v)) = next(&mut rs[i]) {
                heap.push(std::cmp::Reverse((k, v, i)));
            }
        }
        for p in &self.runs {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Peak resident memory so far, in GB.
pub fn peak_gb() -> f64 {
    std::fs::read_to_string("/proc/self/status").ok().and_then(|s| s.lines().find(|l| l.starts_with("VmHWM")).and_then(|l| l.split_whitespace().nth(1)?.parse::<f64>().ok())).unwrap_or(0.0) / 1e6
}
