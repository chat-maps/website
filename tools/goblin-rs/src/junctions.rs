// SPDX-License-Identifier: AGPL-3.0-only
// Junctions (#646): on a network way (road, rail, transit), the OSM node IDs at its ends
// and at every vertex it shares with another network way. Found in one pass over the
// GOB before the build: each network way's nodes counted once (a way in more than one
// tile is counted in its first only), into two bit sets, "seen" and "seen again". The
// GOB must have way node IDs (the planet's has; a region's not: then there are none).

use crate::archive::Archive;
use crate::tile::{decode_tile, Str, Tags, WAY};
use rayon::prelude::*;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::OnceLock;

/// A set of whole numbers, as bits, in blocks of 2^24 made when first written to.
pub struct Bits {
    blocks: Vec<OnceLock<Box<[AtomicU64]>>>,
}

const BLOCK: u64 = 1 << 24;

impl Bits {
    pub fn new(max: u64) -> Bits {
        Bits { blocks: (0..max / BLOCK + 1).map(|_| OnceLock::new()).collect() }
    }
    /// Sets v; whether it was set already.
    pub fn set(&self, v: u64) -> bool {
        let Some(b) = self.blocks.get((v / BLOCK) as usize) else { return false };
        let b = b.get_or_init(|| (0..BLOCK / 64).map(|_| AtomicU64::new(0)).collect());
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
}

/// Node IDs past this are not counted (the planet's are below 2^34 for years yet).
const MAX_NODE: u64 = 1 << 36;
const MAX_WAY: u64 = 1 << 33;

/// A road, rail or transit way (#646's network ways).
pub fn is_network(tags: &[(Str, Str)]) -> bool {
    tags.iter().any(|(k, v)| matches!(&**k, "highway" | "railway" | "aerialway" | "public_transport") || (&**k == "route" && &**v == "ferry"))
}

pub struct Junctions {
    shared: Bits,
    /// Every network way's nodes (option A: another way's points on the network).
    seen: Bits,
}

impl Junctions {
    /// None: JUNCTIONS=0, or the GOB has no way node IDs.
    pub fn find(gob: &Archive, tips: &[u32], strings: &[Str]) -> Option<Junctions> {
        if std::env::var("JUNCTIONS").is_ok_and(|v| v == "0") {
            return None;
        }
        let (seen, shared, ways_seen) = (Bits::new(MAX_NODE), Bits::new(MAX_NODE), Bits::new(MAX_WAY));
        let ways = AtomicUsize::new(0);
        let with_ids = AtomicUsize::new(0);
        tips.par_iter().for_each(|&tip| {
            let Some(info) = gob.info.get(&tip) else { return };
            let Ok(bytes) = gob.tile_bytes(tip) else { return };
            let Ok(t) = decode_tile(bytes, &info.bounds) else { return };
            for i in t.node_count as usize..(t.node_count + t.way_count) as usize {
                debug_assert_eq!(t.type_of(i), WAY);
                let Some(tags): Option<Tags> = t.tags(i, strings) else { continue };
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
        });
        if with_ids.load(Ordering::Relaxed) == 0 {
            println!("junctions: none (the GOB has no way node IDs)");
            return None;
        }
        println!("junctions: {} network ways; {:.0} MB of bits", ways.load(Ordering::Relaxed), (seen.bytes() + shared.bytes() + ways_seen.bytes()) as f64 / 1e6);
        Some(Junctions { shared, seen })
    }

    /// A network way's junctions: (its point's index, the node's ID), its ends and the
    /// points it shares with another network way, in order. (A closed way has no ends: its
    /// first point only if it's shared.)
    pub fn of(&self, ids: &[u64]) -> Vec<(usize, u64)> {
        let n = ids.len();
        let closed = n > 1 && ids[0] == ids[n - 1];
        let last = if closed { n - 1 } else { n };
        (0..last).filter(|&k| (!closed && (k == 0 || k == n - 1)) || self.shared.has(ids[k])).map(|k| (k, ids[k])).collect()
    }

    /// Another way's junctions: the points it shares with a network way (a garage's
    /// corner a driveway ends at, a fence's gate on a path), in order. Not its ends.
    pub fn of_other(&self, ids: &[u64]) -> Vec<(usize, u64)> {
        let n = ids.len();
        let last = if n > 1 && ids[0] == ids[n - 1] { n - 1 } else { n };
        (0..last).filter(|&k| self.seen.has(ids[k])).map(|k| (k, ids[k])).collect()
    }

    /// Whether any of a way's nodes is on a network way.
    pub fn touches(&self, ids: &[u64]) -> bool {
        ids.iter().any(|&id| self.seen.has(id))
    }

    #[cfg(test)]
    pub fn of_shared(ids: &[u64]) -> Junctions {
        let j = Junctions { shared: Bits::new(1 << 20), seen: Bits::new(1 << 20) };
        for &id in ids {
            j.shared.set(id);
        }
        j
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
    fn ends_and_shared() {
        let j = Junctions { shared: Bits::new(1 << 20), seen: Bits::new(1 << 20) };
        j.shared.set(30);
        assert_eq!(j.of(&[10, 20, 30, 40]), vec![(0, 10), (2, 30), (3, 40)]);
        // A closed way (a loop, a roundabout): no ends; its first point only if shared, once.
        assert_eq!(j.of(&[10, 20, 30, 10]), vec![(2, 30)]);
        assert_eq!(j.of(&[30, 20, 40, 30]), vec![(0, 30)]);
    }

    #[test]
    fn another_ways_points_on_the_network() {
        // (Option A: a garage's ring with a corner a driveway ends at; a fence across a
        // path. Their own ends are no junctions, only the network's points.)
        let j = Junctions { shared: Bits::new(1 << 20), seen: Bits::new(1 << 20) };
        j.seen.set(30);
        j.seen.set(10);
        assert_eq!(j.of_other(&[10, 20, 30, 40, 10]), vec![(0, 10), (2, 30)]);
        assert_eq!(j.of_other(&[50, 30, 60]), vec![(1, 30)]);
        assert!(j.touches(&[50, 30, 60]) && !j.touches(&[50, 60]));
    }
}
