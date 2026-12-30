// SPDX-License-Identifier: AGPL-3.0-only
//! Where a relation's members are (tools/goblin-rs/src/members.rs: members.bin, #1316), so a join
//! to them reads their blocks and not the ids' indexes first (ids.rs).
use crate::ids::{at_code, holds, varints, Found};
use crate::Res;
use serde::Deserialize;

/// The file's part of index.json: its root, then its blocks.
#[derive(Deserialize)]
pub struct Members {
    pub parts: Vec<u64>,
    root: u64,
}
impl Members {
    /// Where each of a relation's first `count` members is, or None: it's in none. None of it at
    /// all: the file doesn't have the relation. read: a range of the file's, unpacked.
    pub fn of(&self, rel: u64, count: usize, read: impl Fn((u64, u64)) -> Res<Vec<u8>>) -> Res<Option<Vec<Option<Found>>>> {
        let root = varints(&read((0, self.root))?);
        let Some((first, block, _)) = holds(&root, 2, self.root, rel, 0) else { return Ok(None) };
        Ok(listed(&read(block)?, first, rel, count))
    }
}

/// A block's, of one relation.
fn listed(b: &[u8], first: u64, rel: u64, count: usize) -> Option<Vec<Option<Found>>> {
    // (Its first two parts' lengths, then the parts.)
    let mut ends = b.iter().enumerate().filter(|c| *c.1 < 128).map(|c| c.0 + 1);
    let (_, at) = (ends.next()?, ends.next()?);
    let lens = varints(&b[..at]);
    let (heads, rest) = b[at..].split_at_checked(*lens.first()? as usize)?;
    let (places, members) = rest.split_at_checked(*lens.get(1)? as usize)?;
    let [mut heads, mut places, mut members] = [heads, places, members].map(|p| varints(p).into_iter());
    let mut id = first;
    loop {
        id += heads.next()?;
        let n = heads.next()?;
        let of = if n > 1 { heads.next()? } else { 0 };
        if id > rel {
            return None;
        }
        if id < rel {
            places.by_ref().take(n as usize * 2).for_each(drop);
            for _ in 0..of {
                if members.next()? & 1 == 1 {
                    members.next()?;
                }
            }
            continue;
        }
        let (mut tile, mut block) = (0, 0);
        let mut at = Vec::new();
        for _ in 0..n {
            let (t, b) = (places.next()?, places.next()?);
            block = if t == 0 { block + b } else { b };
            tile += t;
            at.push(at_code(tile, block as usize));
        }
        // (All in one place: its members are there, or nowhere.)
        if n == 1 {
            return Some(vec![at.pop(); count]);
        }
        let mut out = vec![None; count];
        let (mut nth, mut place) = (0, 0i64);
        for _ in 0..of {
            let v = members.next()?;
            if v & 1 == 1 {
                nth += members.next()? as usize;
            }
            place += (v >> 2) as i64 ^ -((v >> 1 & 1) as i64);
            *out.get_mut(nth)? = Some(at.get(place as usize)?.clone());
            nth += 1;
        }
        return Some(out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // (goblin-rs's members.rs has the same bytes: a_blocks_bytes.)
    const BLOCK: [u8; 23] = [5, 11, 0, 3, 4, 3, 1, 132, 7, 2, 0, 2, 160, 6, 1, 132, 7, 2, 4, 2, 9, 2, 6];

    #[test]
    fn a_relations_members_places() {
        let part = |f: Option<Found>| f.map(|f| (f.theme, f.part));
        let of = |rel, count| listed(&BLOCK, 70, rel, count).map(|l| l.into_iter().map(part).collect::<Vec<_>>());
        let [a, b, c] = [Some((4, 4)), Some((4, 2)), Some((4, 1))];
        assert_eq!(of(70, 7), Some(vec![a, b, None, None, c, b, None]));
        assert_eq!(of(73, 3), Some(vec![b; 3]));
        assert_eq!([of(71, 2), of(74, 2)], [None, None]);
        // (Fewer members than it says: not the relation it was made of.)
        assert_eq!(of(70, 5), None);
    }
}
