// SPDX-License-Identifier: AGPL-3.0-only
// Junctions (#646): on a network way (road, rail, transit), the OSM node IDs at its ends,
// at every vertex it shares with another network way, and at every tagged node on it (a
// stop position, a stop sign, a gate: #768). Found in one pass over the GOB before the
// build: each network way's nodes counted once (a way in more than one tile is counted in
// its first only), into two bit sets, "seen" and "seen again"; and every tagged node, into
// a third, folded into "seen again" where it's on a network way, then dropped. The GOB
// must have way node IDs (the planet's has; a region's not: then there are none).

use crate::archive::Archive;
use crate::tile::{decode_tile, Str, Tags, WAY};
use rayon::prelude::*;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::OnceLock;

/// A set of whole numbers, as bits, in blocks of 2^24 made when first written to.
pub struct Bits {
    blocks: Vec<OnceLock<Block>>,
    /// Most of it will be written to: in pages of 2 MB, which are found faster.
    dense: bool,
}

const BLOCK: u64 = 1 << 24;
/// One with none set: memory the system gives as zeros, so what's never written to isn't there. (A small layer's ids are all over
/// the planet's: written as zeros they were 6 GB, for a 2 MB GOB.)
/// (Mapped, not from the allocator, which has all in pages of 2 MB.)
struct Block(memmap2::MmapMut);
impl std::ops::Deref for Block {
    type Target = [AtomicU64];
    #[inline]
    fn deref(&self) -> &[AtomicU64] {
        // SAFETY: mapped for as long as self is, on a page's edge, BLOCK / 8 bytes; written to only as these.
        unsafe { std::slice::from_raw_parts(self.0.as_ptr() as *const AtomicU64, (BLOCK / 64) as usize) }
    }
}
fn block(_dense: bool) -> Block {
    let b = memmap2::MmapMut::map_anon((BLOCK / 8) as usize).expect("memory for a set's block");
    // (A system without them has it in small ones.)
    #[cfg(target_os = "linux")]
    if _dense { let _ = b.advise(memmap2::Advice::HugePage); }
    Block(b)
}

impl Bits {
    pub fn new(max: u64) -> Bits {
        Bits { blocks: (0..max / BLOCK + 1).map(|_| OnceLock::new()).collect(), dense: false }
    }
    fn dense(self, dense: bool) -> Bits { Bits { dense, ..self } }
    /// Sets v; whether it was set already.
    pub fn set(&self, v: u64) -> bool {
        let Some(b) = self.blocks.get((v / BLOCK) as usize) else { return false };
        let b = b.get_or_init(|| block(self.dense));
        let (w, bit) = (((v % BLOCK) / 64) as usize, 1u64 << (v % 64));
        b[w].fetch_or(bit, Ordering::Relaxed) & bit != 0
    }
    pub fn has(&self, v: u64) -> bool {
        let Some(b) = self.blocks.get((v / BLOCK) as usize).and_then(|b| b.get()) else { return false };
        b[((v % BLOCK) / 64) as usize].load(Ordering::Relaxed) & (1u64 << (v % 64)) != 0
    }
    pub fn bytes(&self) -> usize {
        self.blocks.iter().filter(|b| b.get().is_some()).count() * (BLOCK / 8) as usize
    }
    /// Sets every value set in both `a` and `also` (its blocks made only where there's one);
    /// how many were new.
    pub fn absorb(&self, a: &Bits, also: &Bits) -> u64 {
        (0..self.blocks.len()).into_par_iter().map(|k| {
            let (Some(x), Some(y)) = (a.blocks.get(k).and_then(|b| b.get()), also.blocks.get(k).and_then(|b| b.get())) else { return 0 };
            let mut added = 0u64;
            for w in 0..x.len() {
                let v = x[w].load(Ordering::Relaxed) & y[w].load(Ordering::Relaxed);
                if v == 0 {
                    continue;
                }
                let b = self.blocks[k].get_or_init(|| block(self.dense));
                added += (v & !b[w].fetch_or(v, Ordering::Relaxed)).count_ones() as u64;
            }
            added
        }).sum()
    }
}

/// A subset of a Bits, in a bit for each of the Bits' values, not one for each number there
/// could be: the k-th is the k-th value's, k from a count at every RANK numbers. (The shared
/// nodes, of the network's: some 0.3 GB on the planet, by the sample's share of them, not 1.8.)
struct Subset {
    blocks: Vec<Option<(Box<[u32]>, Box<[u64]>)>>,
}

/// Numbers to a count: 8 words, a cache line.
const RANK: u64 = 512;

impl Subset {
    /// Those of `all` that are in `some`, whose blocks are dropped as they're read.
    fn new(all: &Bits, some: Bits) -> Subset {
        let blocks = some.blocks.into_par_iter().enumerate().map(|(k, some)| {
            let (some, all) = (some.into_inner()?, all.blocks.get(k)?.get()?);
            let (mut ranks, mut bits, mut n) = (Vec::with_capacity((BLOCK / RANK) as usize), Vec::new(), 0u32);
            for (w, (a, s)) in all.iter().zip(some.iter()).enumerate() {
                if w as u64 % (RANK / 64) == 0 {
                    ranks.push(n);
                }
                let a = a.load(Ordering::Relaxed);
                let mut s = s.load(Ordering::Relaxed) & a;
                bits.resize((n + a.count_ones()).div_ceil(64) as usize, 0u64);
                while s != 0 {
                    let at = n + (a & ((s & s.wrapping_neg()) - 1)).count_ones();
                    bits[at as usize / 64] |= 1 << (at % 64);
                    s &= s - 1;
                }
                n += a.count_ones();
            }
            Some((ranks.into_boxed_slice(), bits.into_boxed_slice()))
        }).collect();
        Subset { blocks }
    }
    /// (`all`: the Bits it was made of.)
    fn has(&self, all: &Bits, v: u64) -> bool {
        let k = (v / BLOCK) as usize;
        let Some(a) = all.blocks.get(k).and_then(|b| b.get()) else { return false };
        let Some(Some((ranks, bits))) = self.blocks.get(k) else { return false };
        let (w, bit) = (((v % BLOCK) / 64) as usize, 1u64 << (v % 64));
        let word = a[w].load(Ordering::Relaxed);
        if word & bit == 0 {
            return false;
        }
        let line = w - w % (RANK / 64) as usize;
        let before: u32 = a[line..w].iter().map(|x| x.load(Ordering::Relaxed).count_ones()).sum();
        let at = ranks[line / (RANK / 64) as usize] + before + (word & (bit - 1)).count_ones();
        bits[at as usize / 64] >> (at % 64) & 1 != 0
    }
    fn bytes(&self) -> usize {
        self.blocks.iter().flatten().map(|(r, b)| 4 * r.len() + 8 * b.len()).sum()
    }
}

/// Whether a node's tags make it a junction (#768): any but GeoDesk's own (geodesk:*, and the
/// empty key it gives a thing with no tags, as a node at the same place as another: geodesk:duplicate).
pub fn is_tag(k: &str) -> bool {
    !k.is_empty() && !k.starts_with("geodesk:")
}
#[cfg(test)]
fn is_tagged(tags: &[(Str, Str)]) -> bool {
    tags.iter().any(|(k, _)| is_tag(k))
}

/// Node IDs past this are not counted (the planet's are below 2^34 for years yet).
const MAX_NODE: u64 = 1 << 36;
const MAX_WAY: u64 = 1 << 33;

/// A key is_network looks at.
fn network_key(k: &str) -> bool {
    matches!(k, "highway" | "railway" | "aerialway" | "public_transport" | "route")
}

/// A road, rail or transit way (#646's network ways).
pub fn is_network(tags: &[(Str, Str)]) -> bool {
    tags.iter().any(|(k, v)| matches!(&**k, "highway" | "railway" | "aerialway" | "public_transport") || (&**k == "route" && &**v == "ferry"))
}

pub struct Junctions {
    /// Nodes on two or more network ways, or tagged ones on a network way (#768).
    shared: Subset,
    /// Every network way's nodes (option A: another way's points on the network).
    seen: Bits,
}

impl Junctions {
    /// None: the GOB has no way node IDs.
    /// (And each tile, decoded, offered to `feed`: build::Feed, #809, so the low-zoom tiles'
    /// members are found without decoding their tiles again.)
    pub fn find(gob: &Archive, tips: &[u32], strings: &[Str], feed: Option<&crate::build::Feed>, hand: Option<&crate::handed::Handing>, nodes: Option<&crate::nodes::Finder>) -> Option<Junctions> {
        // (The planet's, and a big part's.)
        let dense = tips.iter().filter_map(|t| gob.tiles.get(t)).map(|t| t.size as u64).sum::<u64>() > 4_000_000_000;
        let bits = |max: u64| Bits::new(max).dense(dense);
        let (seen, shared, ways_seen, tagged) = (bits(MAX_NODE), bits(MAX_NODE), bits(MAX_WAY), bits(MAX_NODE));
        let ways = AtomicUsize::new(0);
        let with_ids = AtomicUsize::new(0);
        let look = |tip: u32| {
            let Some(info) = gob.info.get(&tip) else { return };
            let Ok(bytes) = gob.tile_bytes(tip) else { return };
            let Ok(t) = decode_tile(bytes, &info.bounds) else { return };
            if let Some(f) = feed {
                f.offer(tip, &t, strings);
            }
            if let Some(n) = nodes {
                n.offer(tip, &t);
            }
            for i in 0..t.node_count as usize {
                if t.any_key(i, strings, is_tag) {
                    tagged.set(t.ids[i]);
                }
            }
            let mut streets = Vec::new();
            for i in t.node_count as usize..(t.node_count + t.way_count) as usize {
                debug_assert_eq!(t.type_of(i), WAY);
                if !t.any_key(i, strings, network_key) {
                    continue;
                }
                let Some(tags): Option<Tags> = t.tags(i, strings) else { continue };
                if let Some(h) = hand {
                    h.street(&mut streets, &t, i, &tags);
                }
                if !is_network(&tags) {
                    continue;
                }
                let Some(ids) = t.way_node_ids(i) else { continue };
                with_ids.fetch_add(1, Ordering::Relaxed);
                if ways_seen.set(t.ids[i]) {
                    continue;
                }
                ways.fetch_add(1, Ordering::Relaxed);
                let n = ids.len();
                for (k, &id) in ids.iter().enumerate() {
                    // (A closed way's last node is its first: counted once.)
                    if k == n - 1 && n > 1 && id == ids[0] {
                        continue;
                    }
                    if seen.set(id) {
                        shared.set(id);
                    }
                }
            }
            if let Some(h) = hand {
                h.tile(tip, &t, &streets);
            }
        };
        // (With a feed, a zoom at a time, the lowest first: a relation's tile before most of its
        // members', which are deeper. In the tiles' own order, 20,000 of the planet's had
        // gone by before something in them was wanted, to be decoded again.)
        let mut by_zoom: std::collections::BTreeMap<u32, Vec<u32>> = std::collections::BTreeMap::new();
        for &tip in tips {
            by_zoom.entry(if feed.is_some() { gob.info.get(&tip).map_or(0, |i| i.zoom) } else { 0 }).or_default().push(tip);
        }
        for tips in by_zoom.values() {
            tips.par_iter().for_each(|&tip| look(tip));
        }
        if with_ids.load(Ordering::Relaxed) == 0 {
            println!("junctions: none (the GOB has no way node IDs)");
            return None;
        }
        let tagged_mb = tagged.bytes() as f64 / 1e6;
        let added = shared.absorb(&tagged, &seen);
        drop(tagged);
        let ways_mb = ways_seen.bytes() as f64 / 1e6;
        drop(ways_seen);
        let found_mb = shared.bytes() as f64 / 1e6;
        let shared = Subset::new(&seen, shared);
        println!("junctions: {} network ways, {added} tagged nodes on them that aren't otherwise junctions; {:.0} MB of bits ({:.0} MB more while found)", ways.load(Ordering::Relaxed), (seen.bytes() + shared.bytes()) as f64 / 1e6, tagged_mb + ways_mb + found_mb);
        Some(Junctions { shared, seen })
    }

    /// A network way's junctions, as its points' indexes: its ends, the
    /// points it shares with another network way and its tagged nodes, in order. (A closed way has no ends: its
    /// first point only if it's shared.)
    pub fn of(&self, ids: &[u64]) -> Vec<usize> {
        let n = ids.len();
        let closed = n > 1 && ids[0] == ids[n - 1];
        let last = if closed { n - 1 } else { n };
        (0..last).filter(|&k| (!closed && (k == 0 || k == n - 1)) || self.shared.has(&self.seen, ids[k])).collect()
    }

    /// Another way's junctions: the points it shares with a network way (a garage's
    /// corner a driveway ends at, a fence's gate on a path), in order. Not its ends.
    pub fn of_other(&self, ids: &[u64]) -> Vec<usize> {
        let n = ids.len();
        let last = if n > 1 && ids[0] == ids[n - 1] { n - 1 } else { n };
        (0..last).filter(|&k| self.seen.has(ids[k])).collect()
    }

    /// Whether any of a way's nodes is on a network way.
    pub fn touches(&self, ids: &[u64]) -> bool {
        ids.iter().any(|&id| self.seen.has(id))
    }

    #[cfg(test)]
    pub fn of_shared(ids: &[u64]) -> Junctions {
        Junctions::of_sets(ids, &[])
    }

    /// (Nodes on two network ways, and on one.)
    #[cfg(test)]
    fn of_sets(shared: &[u64], others: &[u64]) -> Junctions {
        let (two, seen) = (Bits::new(1 << 30), Bits::new(1 << 30));
        for &id in shared {
            two.set(id);
            seen.set(id);
        }
        others.iter().for_each(|&id| { seen.set(id); });
        Junctions { shared: Subset::new(&seen, two), seen }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bits() {
        let b = Bits::new(1 << 30);
        assert!(!b.set(5));
        assert!(b.set(5));
        assert!(b.has(5) && !b.has(6) && !b.has((1 << 29) + 5));
        assert!(!b.set((1 << 29) + 5));
        assert_eq!(b.bytes(), 2 * (BLOCK / 8) as usize);
        assert!(!b.set(1 << 40)); // (past the end: never set)
    }

    #[test]
    fn a_subset_as_its_bits() {
        // Dense and sparse stretches over three blocks (the middle one empty), and values of
        // the subset's that aren't in the set: not in it.
        let mut seed = 12345u64;
        let mut rnd = |n: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) % n
        };
        let (all, some) = (Bits::new(3 * BLOCK), Bits::new(3 * BLOCK));
        let mut tried = vec![0, 63, 64, 511, 512, BLOCK - 1, BLOCK, 2 * BLOCK, 3 * BLOCK - 1];
        tried.extend((0..5000).map(|_| rnd(5000)));
        tried.extend((0..5000).map(|_| 2 * BLOCK + rnd(BLOCK)));
        for &v in tried.iter().filter(|&&v| v / BLOCK != 1) {
            if rnd(4) != 0 { all.set(v); }
            if rnd(3) == 0 { some.set(v); }
        }
        let want: Vec<bool> = tried.iter().map(|&v| all.has(v) && some.has(v)).collect();
        assert!(want.iter().filter(|&&w| w).count() > 1000);
        let sub = Subset::new(&all, some);
        for (&v, w) in tried.iter().zip(want) {
            assert_eq!(sub.has(&all, v), w, "{v}");
        }
        assert!(!sub.has(&all, 1 << 40));
    }

    #[test]
    fn ends_and_shared() {
        let j = Junctions::of_sets(&[30], &[10, 20, 40]);
        assert_eq!(j.of(&[10, 20, 30, 40]), vec![0, 2, 3]);
        // A closed way (a loop, a roundabout): no ends; its first point only if shared, once.
        assert_eq!(j.of(&[10, 20, 30, 10]), vec![2]);
        assert_eq!(j.of(&[30, 20, 40, 30]), vec![0]);
    }

    #[test]
    fn tagged_nodes_on_the_network() {
        // (#768: a stop sign partway along a road is a junction; one off the network, or
        // only GeoDesk's own tags, isn't.)
        let (shared, seen, tagged) = (Bits::new(1 << 30), Bits::new(1 << 30), Bits::new(1 << 30));
        for id in [10, 20, 30, 40, (1 << 29) + 7] {
            seen.set(id);
        }
        shared.set(30);
        for id in [20, 30, 99, (1 << 29) + 7] {
            tagged.set(id);
        }
        // (20 and the far one new; 30 already shared; 99 on no network way.)
        assert_eq!(shared.absorb(&tagged, &seen), 2);
        assert!(!shared.has(99));
        let j = Junctions { shared: Subset::new(&seen, shared), seen };
        assert!(!j.shared.has(&j.seen, 99) && !j.shared.has(&j.seen, 10));
        assert_eq!(j.of(&[10, 20, 30, 40]), vec![0, 1, 2, 3]);
        assert_eq!(j.of(&[50, (1 << 29) + 7, 60]), vec![0, 1, 2]);
        let t = |kv: &[(&str, &str)]| kv.iter().map(|(k, v)| (Str::global(k), Str::global(v))).collect::<Vec<_>>();
        assert!(is_tagged(&t(&[("highway", "stop")])));
        assert!(is_tagged(&t(&[("geodesk:x", "1"), ("barrier", "gate")])));
        assert!(!is_tagged(&t(&[("geodesk:x", "1"), ("", "")])) && !is_tagged(&t(&[("geodesk:x", "1")])) && !is_tagged(&t(&[])));
    }

    #[test]
    fn another_ways_points_on_the_network() {
        // (Option A: a garage's ring with a corner a driveway ends at; a fence across a
        // path. Their own ends are no junctions, only the network's points.)
        let j = Junctions::of_sets(&[], &[10, 30]);
        assert_eq!(j.of_other(&[10, 20, 30, 40, 10]), vec![0, 2]);
        assert_eq!(j.of_other(&[50, 30, 60]), vec![1]);
        assert!(j.touches(&[50, 30, 60]) && !j.touches(&[50, 60]));
    }
}
