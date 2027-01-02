// SPDX-License-Identifier: AGPL-3.0-only
//! A cut's outlines: of the boundary file (FlatGeobuf, chat-maps/data-places), those whose box
//! meets the region, found by the file's own tree of boxes, kept in boundaries/ where they are in
//! theirs; and an id index of those alone, made here as data-places makes the build's (#1574).
use crate::net::{each, runs, Folder, RUN_MAX};
use crate::reach::Box4;
use furfle_sql::{outline::{self, Table}, Res};
use serde_json::json;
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
    std::fs::create_dir_all(to.out.join("boundaries")).map_err(|e| format!("{}: {e}", to.out.display()))?;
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
    let (rows, done) = (Mutex::new(Vec::new()), std::sync::atomic::AtomicUsize::new(0));
    each(&runs(list.clone(), RUN_MAX, |_| 0), |&(s, len)| {
        let raw = to.range(&fgb, s, len)?;
        let mine = &list[list.partition_point(|f| f.0 < s)..list.partition_point(|f| f.0 < s + len)];
        for &(at, n) in mine {
            let f = &raw[(at - s) as usize + 4..(at + n - s) as usize];
            let said = outline::listed(f).ok_or_else(|| format!("the boundary file: the outline at {at} doesn't read"))?;
            // (Where its line says it is: past its length, and without it.)
            rows.lock().unwrap().push((said, at + 4, n - 4));
        }
        let k = done.fetch_add(mine.len(), std::sync::atomic::Ordering::Relaxed) + mine.len();
        say(k, total);
        Ok(())
    })?;
    // And its own id index, of these alone (#1574): as data-places writes the build's.
    let (lines, pages) = id_index(rows.into_inner().unwrap());
    let path = to.out.join(&idx);
    std::fs::write(&path, &lines).map_err(|e| format!("{}: {e}", path.display()))?;
    to.made(&idx)?;
    b["idxBytes"] = lines.len().into();
    b["pages"] = pages.into_iter().map(|(id, at)| json!([id, at])).collect();
    std::fs::write(to.out.join("boundaries/boundaries.json"), b.to_string()).map_err(|e| format!("{}: {e}", to.out.display()))?;
    Ok(total)
}

/// What a page of the id index is, at most: a line past it starts the next, unless it's of the
/// same id as the one before (data-places' PAGE_BYTES).
const PAGE_BYTES: usize = 16 * 1024;

/// A feature, as the id index says it (outline::listed), where it starts past its length, and its bytes.
type Row = ((String, String, Option<i64>, String, f64), u64, u64);

/// An id index (data-places' tools/boundaries.mjs boundaryIndex): a line each feature,
/// "osm\toffset\tlength", and one each Wikidata item of it, "Q…\toffset\tlength\tosm\tkind\tlevel",
/// an item's best first (a settlement, then an admin area, a park, the rest; a relation, a way,
/// a node; the biggest; by osm), sorted by id as strings; and its pages, [first id, where].
fn id_index(mut rows: Vec<Row>) -> (Vec<u8>, Vec<(String, usize)>) {
    let order = |k: &str| match k {
        "megacity" | "city" | "town" | "village" | "hamlet" => 0,
        "country" | "dependency" | "region" | "county" | "localadmin" | "locality" => 1,
        "ski_area" | "university" | "park" | "protected_area" => 2,
        _ => 3,
    };
    let typed = |osm: &str| match osm.as_bytes().first() { Some(b'r') => 0, Some(b'w') => 1, _ => 2 };
    let item = |w: &str| w.len() > 1 && w.starts_with('Q') && w[1..].bytes().all(|c| c.is_ascii_digit());
    rows.sort_by(|a, b| a.0 .0.cmp(&b.0 .0));
    rows.dedup_by(|a, b| a.0 .0 == b.0 .0);
    let mut items: Vec<&Row> = rows.iter().filter(|r| item(&r.0 .3) && r.0 .3 != r.0 .0).collect();
    items.sort_by(|a, b| {
        let (x, y) = (&a.0, &b.0);
        x.3.cmp(&y.3).then(order(&x.1).cmp(&order(&y.1))).then(typed(&x.0).cmp(&typed(&y.0))).then(y.4.total_cmp(&x.4)).then(x.0.cmp(&y.0))
    });
    let mut list: Vec<(&str, String)> = rows.iter().map(|((osm, ..), at, n)| (osm.as_str(), format!("{osm}\t{at}\t{n}\n"))).collect();
    list.extend(items.iter().map(|((osm, kind, level, w, _), at, n)| (w.as_str(), format!("{w}\t{at}\t{n}\t{osm}\t{kind}\t{}\n", level.map_or(String::new(), |l| l.to_string())))));
    // (Stable: an item's lines stay best first.)
    list.sort_by(|a, b| a.0.cmp(b.0));
    let (mut out, mut pages, mut start, mut last): (Vec<u8>, Vec<(String, usize)>, Option<usize>, Option<&str>) = (Vec::new(), Vec::new(), None, None);
    for (id, line) in list {
        if start.is_none_or(|s| out.len() + line.len() - s > PAGE_BYTES && last != Some(id)) {
            pages.push((id.to_string(), out.len()));
            start = Some(out.len());
        }
        out.extend_from_slice(line.as_bytes());
        last = Some(id);
    }
    (out, pages)
}

#[cfg(test)]
mod tests {
    /// (As data-places writes the build's: Kraków the city before Kraków the district; a
    /// relation before a way; the biggest first; an item's lines never split between pages.)
    #[test]
    fn an_id_index_is_as_the_builds() {
        let row = |osm: &str, kind: &str, level: Option<i64>, q: &str, area: f64, at: u64| ((osm.to_string(), kind.to_string(), level, q.to_string(), area), at, 10);
        let rows = vec![
            row("r2", "district", Some(7), "Q1", 9.0, 100),
            row("r1", "city", Some(8), "Q1", 1.0, 200),
            row("w5", "park", None, "Q2", 5.0, 300),
            row("r9", "park", None, "Q2", 1.0, 400),
            row("r7", "park", None, "Q3", 1.0, 500),
            row("r8", "park", None, "Q3", 2.0, 600),
            row("r6", "town", None, "", 1.0, 700),
            row("r4", "town", None, "r4", 1.0, 800),
        ];
        let (idx, pages) = super::id_index(rows);
        let text = String::from_utf8(idx).unwrap();
        assert_eq!(text, "Q1\t200\t10\tr1\tcity\t8\nQ1\t100\t10\tr2\tdistrict\t7\nQ2\t400\t10\tr9\tpark\t\nQ2\t300\t10\tw5\tpark\t\nQ3\t600\t10\tr8\tpark\t\nQ3\t500\t10\tr7\tpark\t\nr1\t200\t10\nr2\t100\t10\nr4\t800\t10\nr6\t700\t10\nr7\t500\t10\nr8\t600\t10\nr9\t400\t10\nw5\t300\t10\n");
        assert_eq!(pages, [("Q1".to_string(), 0)]);
        // (Many: in pages of at most PAGE_BYTES, each starting at a line's start.)
        let many: Vec<_> = (0..5000).map(|i| row(&format!("r{i}"), "town", None, &format!("Q{}", i / 2), i as f64, i)).collect();
        let (idx, pages) = super::id_index(many);
        assert!(pages.len() > 5);
        for w in pages.windows(2) {
            assert!(w[1].1 - w[0].1 <= super::PAGE_BYTES + 64 && idx[w[1].1 - 1] == b'\n');
            let first = std::str::from_utf8(&idx[w[1].1..]).unwrap().split('\t').next().unwrap();
            assert_eq!(first, w[1].0);
            let before = std::str::from_utf8(&idx[..w[1].1 - 1]).unwrap().rsplit('\n').next().unwrap().split('\t').next().unwrap();
            assert_ne!(before, first, "an item's lines split");
        }
    }
    #[test]
    fn a_trees_levels_are_the_roots_first_and_the_leaves_last() {
        assert_eq!(super::levels(1), [(0, 1)]);
        assert_eq!(super::levels(17), [(0, 1), (1, 2), (3, 17)]);
        assert_eq!(super::levels(953_721).iter().map(|l| l.1).sum::<u64>() * 40, 40_693_784 - 1624);
    }
}
