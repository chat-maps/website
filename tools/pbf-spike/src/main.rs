// A spike (#1585): how long joining a PBF's nodes to its ways takes, and how much disk it needs.
//   pbf-spike PBF STORE    (CACHE: decoded blocks kept per thread, default 1024; BLOCK: nodes a block,
//   default 4096; ZSTD=1: blocks zstd'd)
// Pass 1: each PBF blob's nodes, in id order, BLOCK at a time, as blocks of the store (varints: each id's
// gap from the last, then its lat and lon's, zigzag'd), and where each block is and its first id.
// Pass 2: each way's nodes looked up: the block by its first id, then the node within it.

use lru::LruCache;
use osmpbf::{BlobDecode, BlobReader, Element};
use rayon::prelude::*;
use std::cell::RefCell;
use std::fs::File;
use std::io::Write;
use std::num::NonZeroUsize;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Instant;

fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}
fn get(b: &[u8], p: &mut usize) -> u64 {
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
fn zz(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}
fn unzz(v: u64) -> i64 {
    (v >> 1) as i64 ^ -((v & 1) as i64)
}

struct Block {
    ids: Vec<i64>,
    at: Vec<(i32, i32)>,
}

fn encode(nodes: &[(i64, i32, i32)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(nodes.len() * 6);
    put(&mut out, nodes.len() as u64);
    let (mut id, mut lat, mut lon) = (0i64, 0i64, 0i64);
    for &(i, a, o) in nodes {
        put(&mut out, (i - id) as u64);
        put(&mut out, zz(a as i64 - lat));
        put(&mut out, zz(o as i64 - lon));
        (id, lat, lon) = (i, a as i64, o as i64);
    }
    out
}
fn decode(b: &[u8]) -> Block {
    let mut p = 0;
    let n = get(b, &mut p) as usize;
    let (mut ids, mut at) = (Vec::with_capacity(n), Vec::with_capacity(n));
    let (mut id, mut lat, mut lon) = (0i64, 0i64, 0i64);
    for _ in 0..n {
        id += get(b, &mut p) as i64;
        lat += unzz(get(b, &mut p));
        lon += unzz(get(b, &mut p));
        ids.push(id);
        at.push((lat as i32, lon as i32));
    }
    Block { ids, at }
}

thread_local! {
    static CACHE: RefCell<Option<LruCache<usize, Block>>> = const { RefCell::new(None) };
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (pbf, store) = (&args[1], &args[2]);
    let cache: usize = std::env::var("CACHE").ok().and_then(|v| v.parse().ok()).unwrap_or(1024);
    let zstd_on = std::env::var("ZSTD").is_ok_and(|v| v == "1");
    let per: usize = std::env::var("BLOCK").ok().and_then(|v| v.parse().ok()).unwrap_or(4096);

    // Pass 1.
    let t = Instant::now();
    let out = Mutex::new((File::create(store).unwrap(), 0u64, Vec::<(i64, u64, u32)>::new()));
    let (nodes, first_way_blob) = (AtomicU64::new(0), AtomicU64::new(u64::MAX));
    BlobReader::from_path(pbf).unwrap().enumerate().par_bridge().for_each(|(i, blob)| {
        let BlobDecode::OsmData(block) = blob.unwrap().decode().unwrap() else { return };
        let mut ns = Vec::new();
        let mut ways = false;
        for e in block.elements() {
            match e {
                Element::DenseNode(n) => ns.push((n.id(), n.decimicro_lat(), n.decimicro_lon())),
                Element::Node(n) => ns.push((n.id(), n.decimicro_lat(), n.decimicro_lon())),
                Element::Way(_) => ways = true,
                _ => {}
            }
        }
        if ways {
            first_way_blob.fetch_min(i as u64, Relaxed);
        }
        if ns.is_empty() {
            return;
        }
        assert!(ns.windows(2).all(|w| w[0].0 < w[1].0), "a blob's nodes out of order");
        nodes.fetch_add(ns.len() as u64, Relaxed);
        let bs: Vec<(i64, Vec<u8>)> = ns.chunks(per).map(|c| (c[0].0, if zstd_on { zstd::bulk::compress(&encode(c), 1).unwrap() } else { encode(c) })).collect();
        let mut o = out.lock().unwrap();
        for (first, b) in bs {
            o.0.write_all(&b).unwrap();
            let at = o.1;
            o.1 += b.len() as u64;
            o.2.push((first, at, b.len() as u32));
        }
    });
    let (file, bytes, mut index) = out.into_inner().unwrap();
    drop(file);
    index.sort_unstable();
    let pass1 = t.elapsed().as_secs_f64();
    let nodes = nodes.into_inner();
    println!("pass 1: {nodes} nodes in {} blocks, store {:.1} MB ({:.2} B a node), {pass1:.1} s", index.len(), bytes as f64 / 1e6, bytes as f64 / nodes as f64);

    // Pass 2.
    let t = Instant::now();
    let map = unsafe { memmap2::Mmap::map(&File::open(store).unwrap()).unwrap() };
    let firsts: Vec<i64> = index.iter().map(|x| x.0).collect();
    let first_way_blob = first_way_blob.into_inner() as usize;
    let (ways, refs, missing, decoded, read, sum) = (AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0));
    BlobReader::from_path(pbf).unwrap().enumerate().filter(|(i, _)| *i >= first_way_blob).par_bridge().for_each(|(_, blob)| {
        let BlobDecode::OsmData(block) = blob.unwrap().decode().unwrap() else { return };
        CACHE.with(|c| {
            let mut c = c.borrow_mut();
            let c = c.get_or_insert_with(|| LruCache::new(NonZeroUsize::new(cache).unwrap()));
            let (mut w, mut r, mut m, mut d, mut rb, mut s) = (0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
            for e in block.elements() {
                let Element::Way(way) = e else { continue };
                w += 1;
                for id in way.refs() {
                    r += 1;
                    let k = firsts.partition_point(|&f| f <= id);
                    if k == 0 {
                        m += 1;
                        continue;
                    }
                    let k = k - 1;
                    if !c.contains(&k) {
                        let (_, at, len) = index[k];
                        let raw = &map[at as usize..at as usize + len as usize];
                        let b = if zstd_on { decode(&zstd::bulk::decompress(raw, 16 + per * 30).unwrap()) } else { decode(raw) };
                        c.put(k, b);
                        d += 1;
                        rb += len as u64;
                    }
                    let b = c.get(&k).unwrap();
                    match b.ids.binary_search(&id) {
                        Ok(j) => s = s.wrapping_add(b.at[j].0 as u64 ^ b.at[j].1 as u64),
                        Err(_) => m += 1,
                    }
                }
            }
            ways.fetch_add(w, Relaxed);
            refs.fetch_add(r, Relaxed);
            missing.fetch_add(m, Relaxed);
            decoded.fetch_add(d, Relaxed);
            read.fetch_add(rb, Relaxed);
            sum.fetch_add(s, Relaxed);
        });
    });
    let pass2 = t.elapsed().as_secs_f64();
    let (refs, decoded) = (refs.into_inner(), decoded.into_inner());
    println!(
        "pass 2: {} ways, {refs} refs ({} not found), {decoded} blocks decoded ({:.1} per 1000 refs), {:.1} MB of the store read, {pass2:.1} s ({:.0} M refs/s) [{}]",
        ways.into_inner(), missing.into_inner(), decoded as f64 * 1000.0 / refs as f64, read.into_inner() as f64 / 1e6, refs as f64 / pass2 / 1e6, sum.into_inner() % 1000
    );
}
