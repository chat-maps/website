// SPDX-License-Identifier: AGPL-3.0-only
//! Blocks read already, kept for lookups by id (#1256): a relation's members are often in blocks
//! the query has read, for its other rows or for the member before. So a lookup looks here, before
//! the index of ids (ids.rs), whose blocks are a request or two for each.
use crate::tiles::TileAt;
use crate::tiledec;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

/// The most bytes kept, as they're unpacked: the oldest go first.
const MOST: usize = if cfg!(target_arch = "wasm32") { 32 << 20 } else { 96 << 20 };

/// Where a block's huge shapes are listed.
#[derive(Clone)]
pub enum Huge {
    /// Its tile's own list.
    Tile(TileAt),
    /// With the by-kind copy's ref.
    Listed(Value),
}
#[derive(Clone)]
pub struct Block {
    pub raw: Arc<Vec<u8>>,
    /// For its records' metadata (lastedit.rs); and where it starts (Tile's at).
    pub src: u64,
    pub at: u64,
    pub huge: Huge,
}

#[derive(Default)]
pub struct InHand {
    /// By number, the first's being `first`; and whether its ids are listed.
    blocks: VecDeque<(Block, bool)>,
    first: usize,
    bytes: usize,
    unlisted: usize,
    /// Each block here, by its src.
    here: HashMap<u64, usize>,
    ids: HashMap<(u8, i64), usize>,
}
impl InHand {
    /// Keeps a block. looked_up: read for a lookup, so its ids are listed now.
    pub fn keep(&mut self, b: Block, looked_up: bool) {
        self.keep_within(b, looked_up, MOST);
    }
    fn keep_within(&mut self, b: Block, looked_up: bool, most: usize) {
        // (Not one by itself most of what's kept. And src 0: none known.)
        if b.raw.len() > most / 4 || b.src == 0 || self.here.contains_key(&b.src) {
            return;
        }
        let n = self.first + self.blocks.len();
        self.bytes += b.raw.len();
        self.here.insert(b.src, n);
        if looked_up {
            self.ids.extend(tiledec::all_ids(&b.raw).into_iter().map(|id| (id, n)));
        } else {
            self.unlisted += 1;
        }
        self.blocks.push_back((b, looked_up));
        while self.bytes > most {
            let Some((b, listed)) = self.blocks.pop_front() else { break };
            self.bytes -= b.raw.len();
            self.here.remove(&b.src);
            if listed {
                for id in tiledec::all_ids(&b.raw) {
                    // (Unless a later block has it too.)
                    if self.ids.get(&id) == Some(&self.first) {
                        self.ids.remove(&id);
                    }
                }
            } else {
                self.unlisted -= 1;
            }
            self.first += 1;
        }
    }
    /// The block with a record, if one here has it.
    pub fn find(&mut self, t: u8, id: i64) -> Option<Block> {
        self.has(t, id).then(|| self.blocks[self.ids[&(t, id)] - self.first].0.clone())
    }
    pub fn has(&mut self, t: u8, id: i64) -> bool {
        if self.ids.contains_key(&(t, id)) || self.unlisted == 0 {
            return self.ids.contains_key(&(t, id));
        }
        // (Listed only once one's looked up, as most queries look up none: 10 MB's in 5 ms. Not on
        // rayon's threads, whose other work may wait for this lock.)
        let first = self.first;
        let listed: Vec<_> = self.blocks.iter().enumerate().filter(|(_, b)| !b.1).map(|(i, b)| (first + i, tiledec::all_ids(&b.0.raw))).collect();
        for (n, ids) in listed {
            self.ids.extend(ids.into_iter().map(|id| (id, n)));
            self.blocks[n - first].1 = true;
        }
        self.unlisted = 0;
        self.ids.contains_key(&(t, id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codec::{encode, Rec};

    fn block(src: u64, ids: &[(u8, i64)]) -> Block {
        let recs: Vec<Rec> = ids.iter().map(|&(t, id)| Rec { t, id, tags: vec![("ref".into(), "7".into()), ("name".into(), "x".into())], p: Some([1.0, 43.0]), b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None }).collect();
        Block { raw: Arc::new(encode(&recs.iter().collect::<Vec<_>>())), src, at: 0, huge: Huge::Listed(Value::Null) }
    }
    fn src(h: &mut InHand, t: u8, id: i64) -> Option<u64> {
        h.find(t, id).map(|b| b.src)
    }

    #[test]
    fn a_blocks_ids_are_its_records() {
        let ids = [(0, 5), (1, 5), (1, 3), (2, 1 << 40), (0, 9), (2, 7)];
        let b = block(1, &ids);
        assert_eq!(tiledec::all_ids(&b.raw), ids);
        assert_eq!(tiledec::decode(&b.raw, &|_, _| true).recs.iter().map(|r| (r.t, r.id)).collect::<Vec<_>>(), ids);
    }

    #[test]
    fn a_record_is_found_in_a_block_read_for_others_or_for_a_lookup() {
        let mut h = InHand::default();
        assert_eq!(src(&mut h, 1, 5), None);
        h.keep(block(1, &[(1, 5), (0, 6)]), false);
        h.keep(block(2, &[(1, 8)]), true);
        assert_eq!([src(&mut h, 1, 5), src(&mut h, 0, 6), src(&mut h, 1, 8), src(&mut h, 0, 5)], [Some(1), Some(1), Some(2), None]);
        h.keep(block(3, &[(0, 5)]), false);
        assert_eq!(src(&mut h, 0, 5), Some(3));
        // (No metadata's known of one with no src: the index's lookups, as before.)
        h.keep(block(0, &[(0, 77)]), true);
        assert_eq!(src(&mut h, 0, 77), None);
    }

    #[test]
    fn the_oldest_go_first_and_a_later_blocks_records_stay() {
        let mut h = InHand::default();
        let size = block(1, &[(1, 1), (1, 100)]).raw.len();
        for n in 1..=9 {
            // (100 is in them all.)
            h.keep_within(block(n, &[(1, n as i64), (1, 100)]), n % 2 == 0, size * 5);
        }
        assert!(h.bytes <= size * 5 && h.blocks.len() == h.here.len());
        assert_eq!((1..=9).filter(|&n| src(&mut h, 1, n).is_some()).collect::<Vec<_>>(), [5, 6, 7, 8, 9]);
        assert_eq!(src(&mut h, 1, 100), Some(9));
        assert_eq!(h.ids.len(), 6);
    }
}
