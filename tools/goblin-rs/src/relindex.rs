//! relations.bin (#685): the tile each relation is in, by its id, so the reader finds one
//! anywhere on the planet with neither a tag nor a box: js/goblin/relations.js reads it.
//! themed writes it, from the relations its tiles hold.
//!
//! A relation is in a tile, its zoom, column and row, as one number, its code:
//! zoom + 16 * (column + 2^zoom * row). (Not the tile's place in the index's list: in
//! pieces (#506), that isn't known without reading them.) Where it's in several (GeoDesk
//! keeps one across tiles in each, the same), the deepest's (the smallest to read), else
//! the first's. And its theme (themes.rs theme_of), so only that theme of the tile is read.
//!
//! The file: its root, gzipped, then its blocks, each gzipped, one after another.
//!   root: the count of blocks; then each block's first id (as its gap from the one
//!   before's; the first's from 0) and its length in the file.
//!   block: its relations', in id order: each its id's gap from the one before (the
//!   first's from the block's first id: 0), then its tile's code * 8 + its theme, then
//!   its block in that theme (themed's BLOCK, #724: its place + 1; 0, a theme not in
//!   blocks), so a lookup reads that block, not the theme's every one.
//! Every number a varint (7 bits a byte, low first; the top bit: more).
//! index.json says where: "relations": { file, root (its length), count, blocks, block:
//! true }. (Without block, an older build's: two numbers a relation, no block.)

use serde_json::{Map, Value};

/// Relations a block: a lookup reads its root, then one block.
pub const BLOCK: usize = 2048;

pub fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

/// A tile's code: its zoom, column and row, as one number.
pub fn code(zoom: u32, col: i64, row: i64) -> u64 {
    zoom as u64 + 16 * (col as u64 + (row as u64) * (1u64 << zoom))
}

/// (zoom, column, row) of a code (js/goblin/relations.js tileOf).
#[cfg(test)]
pub fn uncode(c: u64) -> (u32, i64, i64) {
    let zoom = (c % 16) as u32;
    let n = c / 16;
    (zoom, (n % (1u64 << zoom)) as i64, (n >> zoom) as i64)
}

/// The root's and the blocks' bytes, before gzip, for these (id, code * 8 + theme, block)s:
/// in any order, a relation maybe in several tiles. And how many relations.
pub fn raw(mut rels: Vec<(i64, u64, u32)>, block: usize) -> (Vec<u8>, Vec<Vec<u8>>, usize) {
    // (By id, its deepest tile first, else its first: stable.)
    { use rayon::prelude::*; rels.par_sort_by(|a, b| a.0.cmp(&b.0).then((b.1 / 8 % 16).cmp(&(a.1 / 8 % 16)))); }
    rels.dedup_by_key(|r| r.0);
    let mut blocks: Vec<Vec<u8>> = Vec::new();
    let mut root = Vec::new();
    put(&mut root, rels.len().div_ceil(block) as u64);
    let mut last = 0i64;
    for b in rels.chunks(block) {
        let mut raw = Vec::new();
        let mut prev = b[0].0;
        for &(id, c, k) in b {
            put(&mut raw, (id - prev) as u64);
            put(&mut raw, c);
            put(&mut raw, k as u64);
            prev = id;
        }
        blocks.push(raw);
        put(&mut root, (b[0].0 - last) as u64);
        last = b[0].0;
    }
    (root, blocks, rels.len())
}

/// The file's bytes, and what index.json says of it (raw's rels).
pub fn encode(rels: Vec<(i64, u64, u32)>, block: usize) -> (Vec<u8>, Map<String, Value>) {
    let (first_gaps, raw_blocks, count) = raw(rels, block);
    let blocks: Vec<Vec<u8>> = { use rayon::prelude::*; raw_blocks.par_iter().map(|b| crate::gzip::pack(b)).collect() };
    // (The root: the count, then each block's first id's gap and its length, gzipped.)
    let gaps = varints(&first_gaps);
    let mut root = Vec::new();
    put(&mut root, gaps[0]);
    for (g, b) in gaps[1..].iter().zip(&blocks) {
        put(&mut root, *g);
        put(&mut root, b.len() as u64);
    }
    let root = crate::gzip::pack(&root);
    let mut bytes = root.clone();
    for b in &blocks {
        bytes.extend_from_slice(b);
    }
    let mut m = Map::new();
    m.insert("file".into(), "relations.bin".into());
    m.insert("root".into(), root.len().into());
    m.insert("count".into(), count.into());
    m.insert("blocks".into(), blocks.len().into());
    m.insert("block".into(), true.into());
    (bytes, m)
}

fn varints(b: &[u8]) -> Vec<u64> {
    let mut out = Vec::new();
    let (mut v, mut s) = (0u64, 0);
    for &x in b {
        v |= ((x & 0x7f) as u64) << s;
        s += 7;
        if x < 0x80 {
            out.push(v);
            v = 0;
            s = 0;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gunzip(b: &[u8]) -> Vec<u8> {
        crate::gzip::unpack(b)
    }
    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn codes_round_trip() {
        for (z, c, r) in [(0, 0, 0), (2, 1, 3), (12, 4095, 4095), (12, 1137, 1478), (6, 17, 23)] {
            assert_eq!(uncode(code(z, c, r)), (z, c, r));
        }
        assert_eq!(code(12, 1137, 1478), 12 + 16 * (1137 + 4096 * 1478));
    }

    // r7 in two tiles: its zoom 12's kept, not its zoom 6's. Blocks of 2.
    // (test/goblin-relations.test.mjs reads these same bytes.)
    // (r9 in its theme's block 2, r1000000 in block 0; the rest's themes not in blocks.)
    fn sample() -> Vec<(i64, u64, u32)> {
        vec![(9, code(12, 5, 6) * 8 + 6, 3), (7, code(6, 1, 2) * 8 + 4, 0), (3, code(2, 1, 1) * 8, 0), (7, code(12, 70, 80) * 8 + 4, 0), (1_000_000, code(0, 0, 0) * 8 + 6, 1)]
    }

    #[test]
    fn blocks_root_and_the_deepest_tile() {
        let (root, blocks, n) = raw(sample(), 2);
        assert_eq!(n, 4);
        assert_eq!(varints(&root), vec![2, 3, 9 - 3]);
        assert_eq!(varints(&blocks[0]), vec![0, code(2, 1, 1) * 8, 0, 4, code(12, 70, 80) * 8 + 4, 0]);
        assert_eq!(varints(&blocks[1]), vec![0, code(12, 5, 6) * 8 + 6, 3, 1_000_000 - 9, code(0, 0, 0) * 8 + 6, 1]);
        assert_eq!(hex(&root), "020306");
        assert_eq!(hex(&blocks[0]), "0090050004e4c6801400");
        assert_eq!(hex(&blocks[1]), "00e685c00103b7843d0601");
        let (bytes, m) = encode(sample(), 2);
        assert_eq!((m["count"].as_u64(), m["blocks"].as_u64(), m["block"].as_bool()), (Some(4), Some(2), Some(true)));
        let k = m["root"].as_u64().unwrap() as usize;
        let r = varints(&gunzip(&bytes[..k]));
        assert_eq!((r[0], r[1], r[3]), (2, 3, 6));
        let (l0, l1) = (r[2] as usize, r[4] as usize);
        assert_eq!(k + l0 + l1, bytes.len());
        assert_eq!(gunzip(&bytes[k..k + l0]), blocks[0]);
        assert_eq!(gunzip(&bytes[k + l0..]), blocks[1]);
    }
}
