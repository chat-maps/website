// Design B (#1585): nodes grouped by the tile they're in (ZOOM, default 8), and each way grouped by
// its first node's; then a group at a time, its ways' nodes looked up in its own nodes, in memory.
// The few a way has elsewhere are found after, sorted by id.
//   join_b PBF WORK    (PBF: a path, or - for stdin; NO_OUT=1: out.bin counted, not kept; ZOOM: up to 8; BLOCK: nodes a block, 4096;
//                       HELD_MB: what's held before it's written to a group's file, 1024; SORT: pairs a sorted run, 64M)
// Its files, in WORK:
//   nodes.bin  each group's nodes, in blocks (encode_block), written a batch at a time
//   runs.bin   which group each node is in, in id order: runs of ids, each its first id and group
//   ways.bin   the ways, as the PBF had them (read_pbf), then gwaysbin: the ways by group
//   out.bin, left.bin  each way's nodes' ids and places; the places of those found after, by way and place in it
use pbf_spike::*;
use rayon::prelude::*;
use std::collections::HashMap;
use std::fs::File;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Instant;

/// Bytes for each group, written to `Chunks` a batch at a time once more than `cap` are held.
struct Held {
    by: Mutex<(HashMap<u16, Vec<u8>>, usize)>,
    cap: usize,
    to: Chunks<u16>,
    zstd: bool,
}
impl Held {
    fn add(&self, g: u16, b: &[u8]) {
        let mut h = self.by.lock().unwrap();
        h.0.entry(g).or_default().extend_from_slice(b);
        h.1 += b.len();
        if h.1 > self.cap {
            let all: Vec<(u16, Vec<u8>)> = h.0.drain().collect();
            h.1 = 0;
            drop(h);
            self.write(all);
        }
    }
    fn write(&self, all: Vec<(u16, Vec<u8>)>) {
        all.into_par_iter().for_each(|(g, b)| self.to.add(g, &if self.zstd { zstd::bulk::compress(&b, 3).unwrap() } else { b }));
    }
    fn done(self) -> (Vec<(u16, u64, u32)>, u64) {
        let all: Vec<(u16, Vec<u8>)> = self.by.lock().unwrap().0.drain().collect();
        self.write(all);
        let (mut ix, n) = self.to.done();
        ix.sort_unstable_by_key(|x| x.0);
        (ix, n)
    }
}
fn held(path: &str, cap: usize, zstd: bool) -> Held {
    Held { by: Mutex::new((HashMap::new(), 0)), cap, to: Chunks::create(path), zstd }
}
/// A group's chunks, from a sorted index.
fn of<'a>(ix: &'a [(u16, u64, u32)], g: u16) -> &'a [(u16, u64, u32)] {
    let a = ix.partition_point(|x| x.0 < g);
    &ix[a..a + ix[a..].partition_point(|x| x.0 == g)]
}
fn group_nodes(f: &File, ix: &[(u16, u64, u32)], g: u16) -> Vec<Node> {
    let mut v = Vec::new();
    for &(_, at, len) in of(ix, g) {
        let b = read_at(f, at, len);
        let mut p = 0;
        while p < b.len() {
            let n = get(&b, &mut p) as usize;
            let end = p + n;
            decode_block(&b, &mut p, &mut v);
            assert_eq!(p, end);
        }
    }
    v.par_sort_unstable_by_key(|x| x.0);
    v
}
/// Which group each of ids, in order, is in: runs.bin walked once.
struct Walk<'a> {
    f: &'a File,
    ix: &'a [(i64, u64, u32)],
    next_chunk: usize,
    runs: Vec<(i64, u16)>,
    at: usize,
}
impl<'a> Walk<'a> {
    fn new(f: &'a File, ix: &'a [(i64, u64, u32)]) -> Self {
        Walk { f, ix, next_chunk: 0, runs: Vec::new(), at: 0 }
    }
    fn group(&mut self, id: i64) -> u16 {
        loop {
            // (The run that has it: the last that starts at it or before.)
            while self.at + 1 < self.runs.len() && self.runs[self.at + 1].0 <= id {
                self.at += 1;
            }
            let more = self.next_chunk < self.ix.len() && self.ix[self.next_chunk].0 <= id;
            if self.at + 1 < self.runs.len() || !more {
                return self.runs.get(self.at).map_or(0, |r| r.1);
            }
            let (_, at, len) = self.ix[self.next_chunk];
            self.next_chunk += 1;
            let b = read_at(self.f, at, len);
            let (mut p, mut id0) = (0, 0i64);
            let keep = self.runs.last().copied();
            self.runs.clear();
            self.runs.extend(keep);
            self.at = 0;
            while p < b.len() {
                id0 += get(&b, &mut p) as i64;
                self.runs.push((id0, get(&b, &mut p) as u16));
            }
        }
    }
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (src, work) = (&a[1], &a[2]);
    std::fs::create_dir_all(work).unwrap();
    let env = |k: &str, d: usize| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (z, per, cap, sort) = (env("ZOOM", 8) as u32, env("BLOCK", 4096), env("HELD_MB", 1024) << 20, env("SORT", 64 << 20));
    assert!(z <= 8, "ZOOM: up to 8 (a group's number is 16 bits)");
    let p = |f: &str| format!("{work}/{f}");
    let grp = |x: u32, y: u32| tile(x, y, z) as u16;

    // Pass 1: the PBF read; each node to its group's blocks, and to runs.bin.
    let t = Instant::now();
    let nodes = held(&p("nodes.bin"), cap, false);
    let runs = Chunks::<i64>::create(&p("runs.bin"));
    let (count, nruns) = (AtomicU64::new(0), AtomicU64::new(0));
    let (ways_ix, ways_bytes) = read_pbf(src, &p("ways.bin"), &|ns| {
        count.fetch_add(ns.len() as u64, Relaxed);
        let mut r = Vec::new();
        let (mut last_g, mut last_id, mut k) = (u32::MAX, 0i64, 0u64);
        let mut by: HashMap<u16, Vec<Node>> = HashMap::new();
        for &n in &ns {
            let g = grp(n.1, n.2);
            if g as u32 != last_g {
                put(&mut r, (n.0 - last_id) as u64);
                put(&mut r, g as u64);
                (last_g, last_id) = (g as u32, n.0);
                k += 1;
            }
            by.entry(g).or_default().push(n);
        }
        nruns.fetch_add(k, Relaxed);
        runs.add(ns[0].0, &r);
        for (g, v) in by {
            let mut b = Vec::new();
            for c in v.chunks(per) {
                let mut blk = Vec::new();
                encode_block(&mut blk, c);
                put(&mut b, blk.len() as u64);
                b.extend_from_slice(&blk);
            }
            nodes.add(g, &b);
        }
    });
    let (nodes_ix, nodes_bytes) = nodes.done();
    let (mut runs_ix, runs_bytes) = runs.done();
    runs_ix.sort_unstable_by_key(|x| x.0);
    let n = count.into_inner();
    let groups: Vec<u16> = { let mut g: Vec<u16> = nodes_ix.iter().map(|x| x.0).collect(); g.dedup(); g };
    println!("B pass 1 (read the PBF; nodes by group): {n} nodes in {} groups, store {:.1} MB ({:.2} B a node) in {} chunks, runs {} ({:.1} MB), ways {:.1} MB, {:.1} s, peak {:.1} GB",
        groups.len(), nodes_bytes as f64 / 1e6, nodes_bytes as f64 / n as f64, nodes_ix.len(), nruns.into_inner(), runs_bytes as f64 / 1e6, ways_bytes as f64 / 1e6, t.elapsed().as_secs_f64(), peak_gb());

    // Pass 2: each way's group, by its first node: those sorted by id, then runs.bin walked once.
    let t = Instant::now();
    let wf = File::open(p("ways.bin")).unwrap();
    let mut base = vec![0u64; ways_ix.len() + 1];
    for i in 0..ways_ix.len() {
        base[i + 1] = base[i] + ways_ix[i].3 as u64;
    }
    let total = base[ways_ix.len()] as usize;
    let mut s = Sorter::new(&p("sort"), sort);
    for (ci, &(_, at, len, _)) in ways_ix.iter().enumerate() {
        let ws = decode_ways(&read_at(&wf, at, len));
        for (wi, rs) in ws.refs.iter().enumerate() {
            if let Some(&f) = rs.first() {
                s.push(f as u64, base[ci] + wi as u64);
            }
        }
    }
    let rf = File::open(p("runs.bin")).unwrap();
    let mut way_g = vec![0u16; total];
    let mut walk = Walk::new(&rf, &runs_ix);
    s.sorted(&mut |id, seq| way_g[seq as usize] = walk.group(id as i64));
    let t2a = t.elapsed().as_secs_f64();
    // ...then the ways, by group.
    let gways = held(&p("gways.bin"), cap, true);
    ways_ix.par_iter().enumerate().for_each(|(ci, &(_, at, len, _))| {
        let ws = decode_ways(&read_at(&wf, at, len));
        let mut by: HashMap<u16, Vec<u8>> = HashMap::new();
        for (wi, (id, rs)) in ws.ids.iter().zip(&ws.refs).enumerate() {
            let seq = base[ci] + wi as u64;
            let b = by.entry(way_g[seq as usize]).or_default();
            put(b, seq);
            put(b, *id as u64);
            put(b, rs.len() as u64);
            let mut r = 0;
            for &x in rs {
                put(b, zz(x - r));
                r = x;
            }
        }
        for (g, b) in by {
            gways.add(g, &b);
        }
    });
    let (gways_ix, gways_bytes) = gways.done();
    drop(wf);
    let _ = std::fs::remove_file(p("ways.bin"));
    println!("B pass 2 (each way's group): {:.1} s finding them, {:.1} s in all; ways by group {:.1} MB, peak {:.1} GB", t2a, t.elapsed().as_secs_f64(), gways_bytes as f64 / 1e6, peak_gb());

    // Pass 3: a group at a time, its ways' nodes in its own; the rest kept to find after.
    let t = Instant::now();
    let (nf, gf) = (File::open(p("nodes.bin")).unwrap(), File::open(p("gways.bin")).unwrap());
    let out = Chunks::<u16>::create(if std::env::var("NO_OUT").is_ok_and(|v| v == "1") { "/dev/null".to_string() } else { p("out.bin") }.as_str());
    let left = Mutex::new(Sorter::new(&p("sort"), sort));
    let (refs, nleft, sum, biggest) = (AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0));
    let mut all_groups: Vec<u16> = gways_ix.iter().map(|x| x.0).collect();
    all_groups.dedup();
    all_groups.par_iter().for_each(|&g| {
        let ns = group_nodes(&nf, &nodes_ix, g);
        biggest.fetch_max(ns.len() as u64, Relaxed);
        let (mut o, mut l, mut r, mut s) = (Vec::new(), Vec::new(), 0u64, 0u64);
        for &(_, at, len) in of(&gways_ix, g) {
            let b = zstd::stream::decode_all(&read_at(&gf, at, len)[..]).unwrap();
            let mut q = 0;
            while q < b.len() {
                let (seq, id, k) = (get(&b, &mut q), get(&b, &mut q) as i64, get(&b, &mut q) as usize);
                let (mut rs, mut pl, mut x) = (Vec::with_capacity(k), Vec::with_capacity(k), 0i64);
                for pos in 0..k {
                    x += unzz(get(&b, &mut q));
                    rs.push(x);
                    r += 1;
                    match ns.binary_search_by_key(&x, |n| n.0) {
                        Ok(j) => {
                            pl.push((ns[j].1, ns[j].2));
                            s = s.wrapping_add(mix(seq as i64, pos, ns[j].1, ns[j].2));
                        }
                        Err(_) => {
                            pl.push((0, 0));
                            l.push((x as u64, seq << 16 | pos as u64));
                        }
                    }
                }
                encode_way(&mut o, id, &rs, &pl);
            }
        }
        refs.fetch_add(r, Relaxed);
        sum.fetch_add(s, Relaxed);
        nleft.fetch_add(l.len() as u64, Relaxed);
        out.add(g, &zstd::bulk::compress(&o, 3).unwrap());
        let mut lf = left.lock().unwrap();
        for (k, v) in l {
            lf.push(k, v);
        }
    });
    let (_, out_bytes) = out.done();
    let (refs, nleft) = (refs.into_inner(), nleft.into_inner());
    println!("B pass 3 (the join, a group at a time): {refs} refs, {nleft} ({:.2}%) in another group, biggest group {} nodes, out {:.1} MB, {:.1} s, peak {:.1} GB",
        nleft as f64 * 100.0 / refs as f64, biggest.into_inner(), out_bytes as f64 / 1e6, t.elapsed().as_secs_f64(), peak_gb());

    // Pass 4: those, by id: each's group from runs.bin; then by group, in its nodes.
    let t = Instant::now();
    let mut walk = Walk::new(&rf, &runs_ix);
    let mut by_g = Sorter::new(&p("sort2"), sort);
    left.into_inner().unwrap().sorted(&mut |id, sp| by_g.push((walk.group(id as i64) as u64) << 40 | id, sp));
    let (mut missing, mut lo, mut cur, mut ns) = (0u64, Vec::new(), u16::MAX as u32 + 1, Vec::new());
    let mut s2 = 0u64;
    by_g.sorted(&mut |k, sp| {
        let (g, id) = ((k >> 40) as u32, (k & ((1 << 40) - 1)) as i64);
        if g != cur {
            ns = group_nodes(&nf, &nodes_ix, g as u16);
            cur = g;
        }
        match ns.binary_search_by_key(&id, |n| n.0) {
            Ok(j) => {
                s2 = s2.wrapping_add(mix((sp >> 16) as i64, (sp & 0xffff) as usize, ns[j].1, ns[j].2));
                put(&mut lo, sp);
                put(&mut lo, ns[j].1 as u64);
                put(&mut lo, ns[j].2 as u64);
            }
            Err(_) => missing += 1,
        }
    });
    let lz = zstd::bulk::compress(&lo, 3).unwrap();
    std::fs::write(p("left.bin"), &lz).unwrap();
    println!("B pass 4 (those in another group): {missing} not found, left {:.1} MB, {:.1} s, peak {:.1} GB", lz.len() as f64 / 1e6, t.elapsed().as_secs_f64(), peak_gb());
    println!("B check: {:016x}", sum.into_inner().wrapping_add(s2));
    for f in ["nodes.bin", "runs.bin", "gways.bin"] {
        let _ = std::fs::remove_file(p(f));
    }
}
