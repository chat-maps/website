// SPDX-License-Identifier: AGPL-3.0-only
//! Which tile a relation, way or node is in, by its id (tools/goblin-rs/src/relindex.rs: relations.bin,
//! ways.bin, nodes.bin).
use crate::Res;
use serde::Deserialize;
use std::collections::{BTreeSet, HashMap};

/// A file's part of index.json. relations.bin: its root, then its blocks. ways.bin and
/// nodes.bin: a top, then pages (a root each), then their blocks.
#[derive(Deserialize)]
pub struct Ids {
    pub parts: Vec<u64>,
    #[serde(default)]
    root: u64,
    #[serde(default)]
    top: u64,
    /// Whether each entry says its block of its theme.
    #[serde(default)]
    block: bool,
}
/// Where a feature is: its tile (zoom, column, row), its theme there, and that one's part (from 1; 0: any).
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub zoom: u32,
    pub col: i64,
    pub row: i64,
    pub theme: usize,
    pub part: usize,
}

pub fn varints(b: &[u8]) -> Vec<u64> {
    let (mut out, mut n, mut s) = (Vec::new(), 0u64, 0);
    for &c in b {
        n |= ((c & 127) as u64).checked_shl(s).unwrap_or(0);
        s += 7;
        if c < 128 {
            out.push(n);
            (n, s) = (0, 0);
        }
    }
    out
}

/// Of a list of (first id, length, …) `step` numbers each, the one an id is in: its first id,
/// where it starts (`at`: the first's) and its length; and the sum of the numbers `sum` along of
/// those before it.
pub fn holds(list: &[u64], step: usize, at: u64, id: u64, sum: usize) -> Option<(u64, (u64, u64), u64)> {
    let (mut first, mut start, mut before, mut found) = (0, at, 0, None);
    for c in list.get(1..)?.chunks_exact(step) {
        first += c[0];
        if first > id {
            break;
        }
        found = Some((first, (start, c[1]), before));
        start += c[1];
        before += c[sum];
    }
    found
}

/// The tile and theme of a code (its tile's * 8 + its theme), and a part of it.
pub fn at_code(c: u64, part: usize) -> Found {
    let (theme, code) = ((c % 8) as usize, c / 8);
    let (zoom, n) = ((code % 16) as u32, code / 16);
    Found { zoom, col: (n % (1 << zoom)) as i64, row: (n >> zoom) as i64, theme, part }
}

impl Ids {
    /// Where each feature is, or None: none has the id. read: ranges of the file's, unpacked: those
    /// wanted of its pages, then of its blocks, each once and all together.
    pub fn find(&self, ids: &[u64], read: impl Fn(&[(u64, u64)]) -> Res<Vec<Vec<u8>>>) -> Res<Vec<Option<Found>>> {
        let all = |of: Vec<(u64, u64)>| -> Res<HashMap<(u64, u64), Vec<u64>>> {
            let of: Vec<_> = of.into_iter().collect::<BTreeSet<_>>().into_iter().collect();
            let got = if of.is_empty() { Vec::new() } else { read(&of)? };
            Ok(of.into_iter().zip(got.iter().map(|b| varints(b))).collect())
        };
        // (Each one's page, and where its blocks start.)
        let pages: Vec<Option<((u64, u64), u64)>> = if self.top > 0 {
            let at = (0, self.top);
            let top = all(vec![at])?.remove(&at).unwrap_or_default();
            let bytes: u64 = top.get(1..).unwrap_or_default().chunks_exact(3).map(|c| c[1]).sum();
            ids.iter().map(|&id| holds(&top, 3, self.top, id, 2).map(|(_, page, before)| (page, self.top + bytes + before))).collect()
        } else {
            vec![Some(((0, self.root), self.root)); ids.len()]
        };
        let roots = all(pages.iter().flatten().map(|p| p.0).collect())?;
        let held: Vec<Option<(u64, (u64, u64))>> = ids.iter().zip(&pages).map(|(&id, p)| {
            let (page, blocks) = p.as_ref()?;
            holds(&roots[page], 2, *blocks, id, 0).map(|(first, block, _)| (first, block))
        }).collect();
        let blocks = all(held.iter().flatten().map(|h| h.1).collect())?;
        Ok(ids.iter().zip(held).map(|(&id, h)| h.and_then(|(first, block)| self.listed(&blocks[&block], first, id))).collect())
    }
    /// Where a feature is, as its block says.
    fn listed(&self, block: &[u64], first: u64, id: u64) -> Option<Found> {
        let mut at = first;
        for c in block.chunks_exact(if self.block { 3 } else { 2 }) {
            at += c[0];
            if at >= id {
                return (at == id).then(|| at_code(c[1], c.get(2).map_or(0, |p| *p as usize)));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(ns: &[u64]) -> Vec<u8> {
        let mut out = Vec::new();
        for &n in ns {
            let mut n = n;
            while n > 127 {
                out.push(n as u8 | 128);
                n >>= 7;
            }
            out.push(n as u8);
        }
        out
    }
    /// A file of these pieces, end to end, and a reader of it that takes only whole pieces.
    fn reader(pieces: Vec<Vec<u8>>) -> impl Fn(&[(u64, u64)]) -> Res<Vec<Vec<u8>>> {
        move |of| of.iter().map(|&(at, n)| {
            let mut p = 0;
            for b in &pieces {
                if p == at && b.len() as u64 == n {
                    return Ok(b.clone());
                }
                p += b.len() as u64;
            }
            Err(format!("no piece at {at} of {n}"))
        }).collect()
    }
    // (Zoom 3, column 5, row 2, theme 6.)
    const AT: u64 = (3 + 16 * (5 + 8 * 2)) * 8 + 6;

    #[test]
    fn a_relation_by_its_root_and_one_of_two_blocks() {
        let blocks = [bytes(&[0, 8, 0, 90, AT, 4]), bytes(&[0, 8, 0, 300, AT, 9])];
        let root = bytes(&[2, 10, blocks[0].len() as u64, 990, blocks[1].len() as u64]);
        let ids = Ids { parts: vec![0], root: root.len() as u64, top: 0, block: true };
        let read = reader(vec![root, blocks[0].clone(), blocks[1].clone()]);
        let at = |part| Some(Found { zoom: 3, col: 5, row: 2, theme: 6, part });
        assert_eq!(ids.find(&[100, 1300, 11, 100], &read).unwrap(), [at(4), at(9), None, at(4)]);
        assert_eq!(ids.find(&[1300], &read).unwrap(), [at(9)]);
        for none in [9, 11, 999, 1001, 5000] {
            assert_eq!(ids.find(&[none], &read).unwrap(), [None], "{none}");
        }
    }
    #[test]
    fn a_way_by_its_top_its_page_and_a_block_past_the_page_befores() {
        let block = |v| bytes(&[0, v, 0]);
        let (a, b, c) = (block(8), block(16), block(AT));
        let n = |b: &Vec<u8>| b.len() as u64;
        let pages = [bytes(&[2, 10, n(&a), 10, n(&b)]), bytes(&[1, 500, n(&c)])];
        let top = bytes(&[2, 10, n(&pages[0]), n(&a) + n(&b), 490, n(&pages[1]), n(&c)]);
        let ids = Ids { parts: vec![0], root: 0, top: n(&top), block: true };
        let read = reader(vec![top, pages[0].clone(), pages[1].clone(), a, b, c]);
        let got = ids.find(&[500, 20, 3], &read).unwrap();
        assert_eq!(got[0], Some(Found { zoom: 3, col: 5, row: 2, theme: 6, part: 0 }));
        assert_eq!((got[1].as_ref().unwrap().theme, &got[2]), (0, &None));
        assert_eq!(ids.find(&[3], &read).unwrap(), [None]);
    }
}
