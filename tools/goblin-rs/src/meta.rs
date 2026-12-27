// SPDX-License-Identifier: AGPL-3.0-only
//! Each record's last edit and version (#1171), in blocks parallel to the tile pack's: a tile's
//! metadata has a block for each of its pack's blocks, the same records in the same order, so
//! record i of one is record i of the other. From the edits table (EDITS, edits.rs).
//!
//! A tile's blocks, in its pack's order: poi's pieces, then themes 1 to 6, each one block if it
//! isn't in blocks (and has records), else its blocks (t.blocks[i]). Its metadata: varint n,
//! then for each block varints of its frame's bytes, its records, and its newest and oldest
//! edit's day + 1 (0: none known); then the frames, each zstd (level 19) of each record's:
//!   varint when: 0 unknown; odd, (seconds after FROM) * 2 + 1, an edit within RECENT of the
//!   build; even, its day (since 2004-01-01) * 2
//!   varint version (0: unknown, not in the table)
//! FROM, the GOB's timestamp less RECENT, is index.json's meta.from. A block of no record
//! known is no frame (0 bytes).
//! The tiles' metadata one after another, in the tiles' order, in files of META_PART bytes or so
//! (128 MB; one: meta.bin): index.json's meta.files, each {file, tile: its first tile's place}.
//! meta.tiles.bin: zstd of each tile's metadata's bytes, varints, in the tiles' order; a tile's
//! start, the sum of its file's earlier tiles'. index.json's "meta": format, from, files, tiles,
//! and the edits table it's from (its folder's name) and whether with an overlay.
use crate::edits::{Edits, Entry, EPOCH};

/// Edits this recent have their second, not just their day: Ontario's 1.1%, for 1% more bytes.
pub const RECENT: i64 = 30 * 86400;
const LEVEL: i32 = 19;

pub fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}
fn get(b: &[u8], at: &mut usize) -> Option<u64> {
    let (mut v, mut s) = (0u64, 0);
    loop {
        let c = *b.get(*at)?;
        *at += 1;
        v |= ((c & 0x7f) as u64) << s;
        if c < 0x80 {
            return Some(v);
        }
        s += 7;
    }
}

/// A record's metadata as read back: its edit (seconds since 1970) and whether that's to the
/// second (else its day's start), and version.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Meta {
    pub time: i64,
    pub exact: bool,
    pub version: u32,
}

/// Counts, for the build's report.
#[derive(Default, Clone, Copy)]
pub struct Counts {
    pub records: u64,
    pub known: u64,
    pub exact: u64,
    pub read: u64,
}

/// A tile's metadata: `blocks`, each its records' (type, id), in the pack's order. `from`: FROM.
/// FROM, of a build's index.json (its GOB's timestamp less RECENT), with EDITS; else None.
pub fn from_index(index: &serde_json::Value) -> Option<i64> {
    crate::edits::edits()?;
    let ts = index["source"]["timestamp"].as_str().unwrap_or_else(|| panic!("EDITS: the index has no source.timestamp"));
    Some(crate::edits::parse_time(ts).unwrap_or_else(|| panic!("EDITS: its timestamp {ts}")) - RECENT)
}

/// One block's metadata: its frame (empty: none of its records known), and its newest and
/// oldest edit's day + 1 (0: none known). `found`: its records', in order.
pub struct Block {
    pub frame: Vec<u8>,
    pub newest: u64,
    pub oldest: u64,
}
pub fn block(found: &[Option<Entry>], from: i64, c: &mut Counts) -> Block {
    let (mut raw, mut newest, mut oldest, mut any) = (Vec::new(), 0u64, u64::MAX, false);
    for x in found {
        c.records += 1;
        match x {
            Some(x) if x.version > 0 => {
                any = true;
                c.known += 1;
                let day = (x.time - EPOCH).max(0) as u64 / 86400;
                (newest, oldest) = (newest.max(day + 1), oldest.min(day + 1));
                if x.time >= from {
                    c.exact += 1;
                    put(&mut raw, (x.time - from) as u64 * 2 + 1);
                } else {
                    put(&mut raw, day * 2);
                }
                put(&mut raw, x.version as u64);
            }
            _ => raw.extend_from_slice(&[0, 0]),
        }
    }
    // (A context per thread, kept: a new one at level 19 each time costs more than the block.)
    thread_local!(static Z: std::cell::RefCell<Option<zstd::bulk::Compressor<'static>>> = const { std::cell::RefCell::new(None) });
    let frame = if any { Z.with(|z| z.borrow_mut().get_or_insert_with(|| zstd::bulk::Compressor::new(LEVEL).unwrap()).compress(&raw).unwrap()) } else { Vec::new() };
    Block { frame, newest, oldest: if any { oldest } else { 0 } }
}
/// Each key's entry, in its order (the table read in id order, each block of it once).
pub fn found(e: &Edits, keys: &[(u8, u64)]) -> Vec<Option<Entry>> {
    let mut order: Vec<((u8, u64), usize)> = keys.iter().copied().zip(0..).collect();
    order.sort_unstable();
    let sorted: Vec<(u8, u64)> = order.iter().map(|k| k.0).collect();
    let got = e.get_sorted(&sorted).unwrap_or_else(|x| panic!("edits: {x}"));
    let mut found: Vec<Option<Entry>> = vec![None; keys.len()];
    for (k, g) in order.iter().zip(got) {
        found[k.1] = g;
    }
    found
}

/// A tile's metadata: `blocks`, each its records' (type, id), in the pack's order. `from`: FROM.
pub fn tile(e: &Edits, blocks: &[Vec<(u8, u64)>], from: i64) -> (Vec<u8>, Counts) {
    let mut c = Counts::default();
    // (All the tile's ids at once.)
    let all: Vec<(u8, u64)> = blocks.iter().flatten().copied().collect();
    let found = found(e, &all);
    let (mut head, mut frames, mut at) = (Vec::new(), Vec::new(), 0usize);
    put(&mut head, blocks.len() as u64);
    for b in blocks {
        let m = block(&found[at..at + b.len()], from, &mut c);
        at += b.len();
        put(&mut head, m.frame.len() as u64);
        put(&mut head, b.len() as u64);
        put(&mut head, m.newest);
        put(&mut head, m.oldest);
        frames.extend(m.frame);
    }
    head.extend(frames);
    (head, c)
}
/// A frame's records back (read_tile's), `count` of them.
pub fn read_frame(z: &[u8], count: usize, from: i64) -> Option<Vec<Option<Meta>>> {
    if z.is_empty() {
        return Some(vec![None; count]);
    }
    let raw = zstd::bulk::decompress(z, count * 20).ok()?;
    let mut i = 0;
    let mut rs = Vec::with_capacity(count);
    for _ in 0..count {
        let (w, v) = (get(&raw, &mut i)?, get(&raw, &mut i)? as u32);
        rs.push((v > 0).then(|| if w & 1 == 1 { Meta { time: from + (w >> 1) as i64, exact: true, version: v } } else { Meta { time: EPOCH + (w >> 1) as i64 * 86400, exact: false, version: v } }));
    }
    Some(rs)
}

/// A tile's metadata back: each block's records', None for one not known.
pub fn read_tile(b: &[u8], from: i64) -> Option<Vec<Vec<Option<Meta>>>> {
    let mut at = 0;
    let n = get(b, &mut at)? as usize;
    let mut heads = Vec::with_capacity(n);
    for _ in 0..n {
        let (len, count) = (get(b, &mut at)? as usize, get(b, &mut at)? as usize);
        get(b, &mut at)?;
        get(b, &mut at)?;
        heads.push((len, count));
    }
    let mut out = Vec::with_capacity(n);
    for (len, count) in heads {
        out.push(read_frame(b.get(at..at + len)?, count, from)?);
        at += len;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edits::{Table, Writer};

    #[test]
    fn a_tiles_blocks_back() {
        let dir = std::env::temp_dir().join(format!("meta-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (base, over) = (dir.join("base.bin"), dir.join("over.bin"));
        let day = 86400;
        let now = 1_766_000_000;
        let e = |t, id, time, version, deleted| Entry { t, id, time, version, deleted };
        let mut w = Writer::new(std::fs::File::create(&base).unwrap()).unwrap();
        for x in [e(0, 5, now - 400 * day, 3, false), e(1, 7, now - 2 * day, 9, false), e(1, 8, now - 90 * day, 1, false), e(2, 1, now - day, 4, false)] {
            w.push(x).unwrap();
        }
        w.finish().unwrap();
        // (The overlay: w8 edited since, r1 deleted.)
        let mut w = Writer::new(std::fs::File::create(&over).unwrap()).unwrap();
        for x in [e(1, 8, now - 3600, 2, false), e(2, 1, now - 60, 5, true)] {
            w.push(x).unwrap();
        }
        w.finish().unwrap();
        let edits = Edits { base: Table::open(base.to_str().unwrap()).unwrap(), overlay: Some(Table::open(over.to_str().unwrap()).unwrap()) };
        let from = now - RECENT;
        // (Out of id order, as a pack's are; a block with none known; an empty one.)
        let blocks = vec![vec![(1, 8), (0, 5), (1, 99)], vec![(2, 1)], vec![], vec![(1, 7)]];
        let (bytes, c) = tile(&edits, &blocks, from);
        assert_eq!((c.records, c.known, c.exact), (5, 3, 2));
        let back = read_tile(&bytes, from).unwrap();
        let start = |t: i64| EPOCH + (t - EPOCH) / day * day;
        assert_eq!(back[0], vec![Some(Meta { time: now - 3600, exact: true, version: 2 }), Some(Meta { time: start(now - 400 * day), exact: false, version: 3 }), None]);
        assert_eq!(back[1], vec![None]);
        assert!(back[2].is_empty());
        assert_eq!(back[3], vec![Some(Meta { time: now - 2 * day, exact: true, version: 9 })]);
        std::fs::remove_dir_all(dir).ok();
    }
}
