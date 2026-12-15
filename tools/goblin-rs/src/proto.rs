// Prototype: boundary and place relations straight from a GOB, with outlines.
// How long, how many tile reads, how many relations and rings.
use crate::archive::Archive;
use crate::build::walk_members;
use crate::tile::{decode_tile, Str, Tile, RELATION};
use rayon::prelude::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

struct Cache {
    gob: Archive,
    map: Mutex<(HashMap<u32, (Arc<Tile>, u64)>, u64)>,
    cap: usize,
    reads: AtomicU64,
    read_bytes: AtomicU64,
}

impl Cache {
    fn get(&self, tip: u32) -> Option<Arc<Tile>> {
        {
            let mut m = self.map.lock().unwrap();
            m.1 += 1;
            let now = m.1;
            if let Some(e) = m.0.get_mut(&tip) {
                e.1 = now;
                return Some(e.0.clone());
            }
        }
        let info = *self.gob.info.get(&tip)?;
        let bytes = self.gob.tile_bytes(tip).ok()?;
        self.reads.fetch_add(1, Ordering::Relaxed);
        self.read_bytes.fetch_add(bytes.len() as u64, Ordering::Relaxed);
        let t = Arc::new(decode_tile(bytes, &info.bounds).ok()?);
        let mut m = self.map.lock().unwrap();
        if m.0.len() >= self.cap {
            // Evict the least recently used eighth.
            let mut v: Vec<(u32, u64)> = m.0.iter().map(|(k, e)| (*k, e.1)).collect();
            v.sort_by_key(|x| x.1);
            for (k, _) in v.iter().take(self.cap / 8 + 1) {
                m.0.remove(k);
            }
        }
        let now = m.1;
        m.0.insert(tip, (t.clone(), now));
        Some(t)
    }
}

pub fn run(path: &str) {
    let t0 = Instant::now();
    let gob = Archive::open(path).expect("GOB");
    let strings: Vec<Str> = gob.meta.strings.iter().map(|s| Str::from(s.as_str())).collect();
    let tips = gob.all_tips();
    eprintln!("{} tiles", tips.len());
    let cap: usize = std::env::var("CAP").ok().and_then(|s| s.parse().ok()).unwrap_or(2000);
    let cache = Cache { gob, map: Mutex::new((HashMap::new(), 0)), cap, reads: AtomicU64::new(0), read_bytes: AtomicU64::new(0) };
    let want = |tags: &[(Str, Str)]| {
        let get = |k: &str| tags.iter().find(|(a, _)| &**a == k).map(|(_, v)| v.clone());
        get("name").is_some() && (get("boundary").as_deref() == Some("administrative") || get("place").is_some())
    };
    // 1. Which relations: every tile, once.
    let found: Vec<(u32, usize)> = tips
        .par_iter()
        .flat_map_iter(|&tip| {
            let mut out = Vec::new();
            if let Some(t) = cache.get(tip) {
                for i in 0..t.count() {
                    if t.type_of(i) == RELATION {
                        if let Some(tags) = t.tags(i, &strings) {
                            if want(&tags) {
                                out.push((tip, i));
                            }
                        }
                    }
                }
            }
            out
        })
        .collect();
    let (r1, b1) = (cache.reads.load(Ordering::Relaxed), cache.read_bytes.load(Ordering::Relaxed));
    eprintln!("scan: {} relations in {:.1}s, {} tile reads, {:.0} MB", found.len(), t0.elapsed().as_secs_f64(), r1, b1 as f64 / 1e6);
    // 2. Their outlines, a tile's relations together.
    let t1 = Instant::now();
    let mut by_tip: HashMap<u32, Vec<usize>> = HashMap::new();
    for (tip, i) in &found {
        by_tip.entry(*tip).or_default().push(*i);
    }
    let mut groups: Vec<(u32, Vec<usize>)> = by_tip.into_iter().collect();
    groups.sort_by_key(|g| g.0);
    let c = |n: &str| (n.to_string(), AtomicU64::new(0));
    let k: Vec<(String, AtomicU64)> = ["way pieces", "points", "polygons", "ring ns", "with open chains", "open chains",
        "missing: tile not in GOB only", "missing: bad index", "no rings", "no rings: no member table", "no rings: only other roles",
        "no rings: members all missing", "no rings: rest", "open chains, member missing", "open chains, nothing missing", "rest, member missing", "rest, nothing missing"].iter().map(|n| c(n)).collect();
    let add = |i: usize, v: u64| { k[i].1.fetch_add(v, Ordering::Relaxed); };
    let slow = Mutex::new((0u128, 0u64, 0usize));
    let clean: Mutex<Vec<(u64, usize, usize)>> = Mutex::new(Vec::new());
    groups.par_iter().for_each(|(tip, is)| {
        let Some(t) = cache.get(*tip) else { return };
        let get = |tp: i64| u32::try_from(tp).ok().and_then(|tp| cache.get(tp));
        for &i in is {
            let w = walk_members(&get, &strings, &t, i, true, 4);
            add(0, (w.outer.len() + w.inner.len()) as u64);
            add(1, w.outer.iter().chain(w.inner.iter()).map(|c| c.len() as u64 / 2).sum());
            let r0 = Instant::now();
            let (polys, open) = crate::area::area_rings(&w.outer, &w.inner);
            let ns = r0.elapsed().as_nanos();
            add(3, ns as u64);
            { let mut sl = slow.lock().unwrap(); if ns > sl.0 { *sl = (ns, t.ids[i], w.outer.len() + w.inner.len()); } }
            add(2, polys.len() as u64);
            let miss = w.no_tile > 0 || w.bad_index > 0;
            if open > 0 { add(4, 1); add(5, open as u64); if miss { add(13, 1) } else { add(14, 1); clean.lock().unwrap().push((t.ids[i], open, polys.len())); } }
            if w.bad_index > 0 { add(7, 1) } else if w.no_tile > 0 { add(6, 1) }
            if polys.is_empty() {
                add(8, 1);
                let has = t.relation(i).is_some_and(|r| r.has_members());
                if !has { add(9, 1) }
                else if w.outer.is_empty() && w.inner.is_empty() && w.other_roles > 0 && w.no_tile == 0 { add(10, 1) }
                else if w.outer.is_empty() && w.inner.is_empty() && (w.no_tile > 0 || w.bad_index > 0) { add(11, 1) }
                else { add(12, 1); if miss { add(15, 1) } else { add(16, 1) } }
            }
        }
    });
    let (r2, b2) = (cache.reads.load(Ordering::Relaxed) - r1, cache.read_bytes.load(Ordering::Relaxed) - b1);
    eprintln!("outlines and rings: {:.1}s, {} more tile reads, {:.0} MB", t1.elapsed().as_secs_f64(), r2, b2 as f64 / 1e6);
    for (n, v) in &k { eprintln!("  {n}: {}", v.load(Ordering::Relaxed)); }
    let sl = slow.lock().unwrap();
    eprintln!("  slowest rings: r{} ({} pieces) {:.2}s", sl.1, sl.2, sl.0 as f64 / 1e9);
    let mut cl = clean.lock().unwrap(); cl.sort();
    eprintln!("  open, nothing missing (id open polys): {:?}", cl.iter().map(|x| format!("r{} {} {}", x.0, x.1, x.2)).collect::<Vec<_>>());
    eprintln!("total {:.1}s", t0.elapsed().as_secs_f64());
}
