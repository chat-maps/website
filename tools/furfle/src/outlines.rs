// SPDX-License-Identifier: AGPL-3.0-only
//! A cut's outlines: of the boundary file (FlatGeobuf, chat-maps/data-places), those whose box
//! meets the region, found by the file's own tree of boxes; and the pages of its id index that
//! say where they are. Kept in boundaries/, where they are in theirs.
use crate::net::{each, runs, Folder, RUN_MAX};
use crate::reach::Box4;
use furfle_sql::{outline::Table, Res};
use std::collections::BTreeSet;
use std::sync::Mutex;

/// A node of the tree: a box (four f64), and a u64.
const NODE: u64 = 40;
/// (The boundary file's, and FlatGeobuf's own default.)
const NODES: u64 = 16;

/// The tree's levels, the root first: each one's first node, and how many it has.
fn levels(count: u64) -> Vec<(u64, u64)> {
    let mut n = vec![count];
    while n.last().is_some_and(|&n| n > 1) {
        n.push(n[n.len() - 1].div_ceil(NODES));
    }
    let mut at = 0;
    n.iter().rev().map(|&n| { at += n; (at - n, n) }).collect()
}

pub fn keep(to: &Folder, meets: &(dyn Fn(&Box4) -> bool + Sync), say: &(dyn Fn(usize, usize) + Sync)) -> Res<usize> {
    let mut b = to.net.json("boundaries/boundaries.json")?;
    // (Its pieces are the file again: a cut has the file's own ranges, and says so.)
    if let Some(b) = b.as_object_mut() {
        b.remove("pieces");
    }
    let odd = || "boundaries.json: not one this reads".to_string();
    let num = |k: &str| b[k].as_u64().ok_or_else(odd);
    let (fgb, idx) = (format!("boundaries/{}", b["fgb"].as_str().ok_or_else(odd)?), format!("boundaries/{}", b["idx"].as_str().ok_or_else(odd)?));
    let (tree, first, count) = (num("headerBytes")?, num("featuresStart")?, num("count")?);
    let levels = levels(count);
    let all: u64 = levels.iter().map(|l| l.1).sum();
    if tree + all * NODE != first {
        return Err("the boundary file: its tree isn't as this reads one".into());
    }
    std::fs::create_dir_all(to.out.join("boundaries")).and_then(|_| std::fs::write(to.out.join("boundaries/boundaries.json"), b.to_string())).map_err(|e| format!("{}: {e}", to.out.display()))?;
    // Down the tree: of each level, the nodes under those that meet the region.
    let mut want = vec![(0, 1)];
    // (Each one's start in the file, from the first's; and the next one's, if it was read too.)
    let mut found: Vec<(u64, Option<u64>)> = Vec::new();
    for (l, &(at, n)) in levels.iter().enumerate() {
        let leaves = l + 1 == levels.len();
        // (A leaf's next, for where its feature ends.)
        let list = want.iter().map(|&(i, k): &(u64, u64)| ((at + i) * NODE, (k + leaves as u64).min(n - i) * NODE)).collect();
        let hits = Mutex::new(Vec::new());
        each(&runs(list, RUN_MAX, |_| 0), |&(s, len)| {
            let raw = to.range(&fgb, tree + s, len)?;
            let word = |p: usize| raw[p..p + 8].try_into().unwrap();
            let k = (len / NODE) as usize;
            let mut mine = Vec::new();
            for i in 0..k {
                let p = i * NODE as usize;
                let bx = [0, 1, 2, 3].map(|j| f64::from_le_bytes(word(p + 8 * j)));
                if meets(&bx) {
                    mine.push((s / NODE - at + i as u64, u64::from_le_bytes(word(p + 32)), (i + 1 < k).then(|| u64::from_le_bytes(word(p + 72)))));
                }
            }
            hits.lock().unwrap().extend(mine);
            Ok(())
        })?;
        let hits = hits.into_inner().unwrap();
        if leaves {
            found = hits.into_iter().map(|h| (h.1, h.2)).collect();
        } else {
            let below = levels[l + 1].1;
            want = hits.iter().map(|h| (h.0 * NODES, NODES.min(below - h.0 * NODES))).collect();
        }
    }
    // The features: each its length, then it.
    let mut list = Vec::new();
    for (at, next) in found {
        let n = match next {
            Some(e) if e > at => e - at,
            _ => 4 + u32::from_le_bytes(to.range(&fgb, first + at, 4)?.try_into().unwrap()) as u64,
        };
        list.push((first + at, n));
    }
    list.sort_unstable();
    let total = list.len();
    let (ids, done) = (Mutex::new(BTreeSet::new()), std::sync::atomic::AtomicUsize::new(0));
    each(&runs(list.clone(), RUN_MAX, |_| 0), |&(s, len)| {
        let raw = to.range(&fgb, s, len)?;
        let mine = &list[list.partition_point(|f| f.0 < s)..list.partition_point(|f| f.0 < s + len)];
        for &(at, n) in mine {
            let f = &raw[(at - s) as usize + 4..(at + n - s) as usize];
            let (_, osm, ..) = Table::feature(f).ok_or_else(|| format!("the boundary file: the outline at {at} doesn't read"))?;
            ids.lock().unwrap().insert(osm);
        }
        let k = done.fetch_add(mine.len(), std::sync::atomic::Ordering::Relaxed) + mine.len();
        say(k, total);
        Ok(())
    })?;
    // And the id index's pages that have them.
    let pages: Vec<(&str, u64)> = b["pages"].as_array().into_iter().flatten().filter_map(|p| Some((p[0].as_str()?, p[1].as_u64()?))).collect();
    let end = num("idxBytes")?;
    let want: BTreeSet<usize> = ids.into_inner().unwrap().iter().filter_map(|id| pages.partition_point(|p| p.0 <= id.as_str()).checked_sub(1)).collect();
    let list = want.into_iter().map(|i| (pages[i].1, pages.get(i + 1).map_or(end, |p| p.1) - pages[i].1)).collect();
    each(&runs(list, RUN_MAX, |_| 0), |&(s, n)| to.range(&idx, s, n).map(|_| ()))?;
    Ok(total)
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_trees_levels_are_the_roots_first_and_the_leaves_last() {
        assert_eq!(super::levels(1), [(0, 1)]);
        assert_eq!(super::levels(17), [(0, 1), (1, 2), (3, 17)]);
        assert_eq!(super::levels(953_721).iter().map(|l| l.1).sum::<u64>() * 40, 40_693_784 - 1624);
    }
}
