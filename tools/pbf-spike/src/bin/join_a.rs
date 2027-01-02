// Design A (#1585): the node store in id order; each way's nodes looked up in it, a block at a time.
//   join_a PBF WORK    (PBF: a path, or - for stdin; NO_OUT=1: out.bin counted, not kept; CACHE: decoded blocks kept per thread, default 1024; BLOCK: nodes a block, 4096)
// WORK gets nodes.bin (the store), ways.bin (the ways, as the PBF had them) and out.bin (each way's
// nodes' ids and places), and the store's and ways' are removed after.
use lru::LruCache;
use pbf_spike::*;
use rayon::prelude::*;
use std::cell::RefCell;
use std::fs::File;
use std::num::NonZeroUsize;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::Instant;

thread_local! {
    static CACHE: RefCell<Option<LruCache<usize, Vec<Node>>>> = const { RefCell::new(None) };
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (src, work) = (&a[1], &a[2]);
    std::fs::create_dir_all(work).unwrap();
    let env = |k: &str, d: usize| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (cache, per) = (env("CACHE", 1024), env("BLOCK", 4096));
    let (nodes_p, ways_p, out_p) = (format!("{work}/nodes.bin"), format!("{work}/ways.bin"), format!("{work}/out.bin"));

    let t = Instant::now();
    let store = Chunks::<i64>::create(&nodes_p);
    let count = AtomicU64::new(0);
    let (ways_ix, ways_bytes) = read_pbf(src, &ways_p, &|ns| {
        count.fetch_add(ns.len() as u64, Relaxed);
        for c in ns.chunks(per) {
            let mut b = Vec::new();
            encode_block(&mut b, c);
            store.add(c[0].0, &b);
        }
    });
    let (mut ix, store_bytes) = store.done();
    ix.sort_unstable_by_key(|x| x.0);
    let n = count.into_inner();
    println!("A pass 1 (read the PBF; the store): {n} nodes, store {:.1} MB ({:.2} B a node), ways {:.1} MB, {:.1} s, peak {:.1} GB", store_bytes as f64 / 1e6, store_bytes as f64 / n as f64, ways_bytes as f64 / 1e6, t.elapsed().as_secs_f64(), peak_gb());

    let t = Instant::now();
    let (sf, wf) = (File::open(&nodes_p).unwrap(), File::open(&ways_p).unwrap());
    let firsts: Vec<i64> = ix.iter().map(|x| x.0).collect();
    let mut base = vec![0u64; ways_ix.len()];
    for i in 1..ways_ix.len() {
        base[i] = base[i - 1] + ways_ix[i - 1].3 as u64;
    }
    let out = Chunks::<usize>::create(if std::env::var("NO_OUT").is_ok_and(|v| v == "1") { "/dev/null" } else { &out_p });
    let (refs, missing, decoded, read, sum) = (AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0));
    ways_ix.par_iter().enumerate().for_each(|(ci, &(_, at, len, _))| {
        let ws = decode_ways(&read_at(&wf, at, len));
        let mut o = Vec::new();
        CACHE.with(|c| {
            let mut c = c.borrow_mut();
            let c = c.get_or_insert_with(|| LruCache::new(NonZeroUsize::new(cache).unwrap()));
            let (mut r, mut m, mut d, mut rb, mut s) = (0u64, 0u64, 0u64, 0u64, 0u64);
            for (wi, (id, rs)) in ws.ids.iter().zip(&ws.refs).enumerate() {
                let seq = base[ci] + wi as u64;
                let mut pl = Vec::with_capacity(rs.len());
                for (pos, &nid) in rs.iter().enumerate() {
                    r += 1;
                    let k = firsts.partition_point(|&f| f <= nid);
                    if k == 0 {
                        m += 1;
                        pl.push((0, 0));
                        continue;
                    }
                    let k = k - 1;
                    if !c.contains(&k) {
                        let (_, at, len) = ix[k];
                        let mut v = Vec::new();
                        decode_block(&read_at(&sf, at, len), &mut 0, &mut v);
                        c.put(k, v);
                        d += 1;
                        rb += len as u64;
                    }
                    let b = c.get(&k).unwrap();
                    match b.binary_search_by_key(&nid, |x| x.0) {
                        Ok(j) => {
                            pl.push((b[j].1, b[j].2));
                            s = s.wrapping_add(mix(seq as i64, pos, b[j].1, b[j].2));
                        }
                        Err(_) => {
                            m += 1;
                            pl.push((0, 0));
                        }
                    }
                }
                encode_way(&mut o, *id, rs, &pl);
            }
            refs.fetch_add(r, Relaxed);
            missing.fetch_add(m, Relaxed);
            decoded.fetch_add(d, Relaxed);
            read.fetch_add(rb, Relaxed);
            sum.fetch_add(s, Relaxed);
        });
        out.add(ci, &zstd::bulk::compress(&o, 3).unwrap());
    });
    let (_, out_bytes) = out.done();
    let refs = refs.into_inner();
    println!(
        "A pass 2 (the join): {refs} refs, {} not found, {} blocks decoded ({:.1} per 1000 refs), {:.1} MB of the store read, out {:.1} MB, {:.1} s, peak {:.1} GB",
        missing.into_inner(), decoded.load(Relaxed), decoded.load(Relaxed) as f64 * 1000.0 / refs as f64, read.into_inner() as f64 / 1e6, out_bytes as f64 / 1e6, t.elapsed().as_secs_f64(), peak_gb()
    );
    println!("A check: {:016x}", sum.into_inner());
    let _ = std::fs::remove_file(&nodes_p);
    let _ = std::fs::remove_file(&ways_p);
}
