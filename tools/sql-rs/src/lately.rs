// SPDX-License-Identifier: AGPL-3.0-only
//! What was asked lately, kept: a join asks its inner table again for each row of its outer, and
//! a query run again asks it all again.
use rustc_hash::FxHashMap;
use std::hash::Hash;
use std::sync::Mutex;

/// The last few are kept whatever their size; others, the latest used first, while all of them
/// come to no more than this, and are no more than so many.
const FEW: usize = 8;
const SIZE: usize = if cfg!(target_arch = "wasm32") { 400_000 } else { 1_000_000 };
const MOST: usize = 4096;

struct Had<V> {
    v: V,
    size: usize,
    used: u64,
}
pub struct Lately<K, V>(Mutex<(FxHashMap<K, Had<V>>, usize, u64)>);
impl<K, V> Default for Lately<K, V> {
    fn default() -> Self {
        Lately(Mutex::new((FxHashMap::default(), 0, 0)))
    }
}
impl<K: Hash + Eq + Clone, V: Clone> Lately<K, V> {
    pub fn has(&self, k: &K) -> bool {
        self.0.lock().unwrap().0.contains_key(k)
    }
    pub fn get(&self, k: &K) -> Option<V> {
        let mut had = self.0.lock().unwrap();
        had.2 += 1;
        let now = had.2;
        had.0.get_mut(k).map(|h| {
            h.used = now;
            h.v.clone()
        })
    }
    /// size: its rows.
    pub fn put(&self, k: K, v: V, size: usize) {
        let mut had = self.0.lock().unwrap();
        had.2 += 1;
        had.1 += size + 1;
        let new = Had { v, size: size + 1, used: had.2 };
        if let Some(old) = had.0.insert(k, new) {
            had.1 -= old.size;
        }
        if had.0.len() <= FEW || (had.1 <= SIZE && had.0.len() <= MOST) {
            return;
        }
        // (Down to three quarters: not a walk of them all for each one put.)
        let mut by: Vec<(u64, K)> = had.0.iter().map(|(k, h)| (h.used, k.clone())).collect();
        by.sort_unstable_by_key(|b| b.0);
        for (_, k) in by {
            if had.0.len() <= FEW || (had.1 <= SIZE / 4 * 3 && had.0.len() <= MOST / 4 * 3) {
                break;
            }
            let gone = had.0.remove(&k).map_or(0, |h| h.size);
            had.1 -= gone;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_latest_stay() {
        let l = Lately::default();
        for i in 0..20 {
            l.put(i, i, SIZE); // (each too big, but the few)
        }
        assert!((0..20).filter(|i| l.has(i)).eq(12..20));
        let l = Lately::default();
        for i in 0..MOST + 1 {
            l.put(i, i, 1);
            assert_eq!(l.get(&0), Some(0));
        }
        assert!(l.has(&MOST) && !l.has(&1) && l.0.lock().unwrap().0.len() == MOST / 4 * 3);
    }
}
