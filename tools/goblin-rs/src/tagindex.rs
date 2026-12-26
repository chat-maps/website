//! tags.bin (#730): every key and value of the by-kind copy's records, and the blocks of
//! the copy that have them, so `has_tag(tags, 'k=v')` reads only those blocks, anywhere,
//! with neither a kind nor a box: tools/sql-rs/src/tagindex.rs reads it. kinds writes it.
//!
//! A record is counted in one block a tag only, so no record is in two of a lookup's blocks
//! for the index's sake: a kind's key's tag (leisure=park) in its own kind's block, so a
//! tag's blocks are of its kind, one run in the pack (#758); any other in its first kind's
//! (kinds' order, as the pack has them).
//! A block is its number in the pack: kinds in the pack's order, each's blocks in order.
//!
//! A value is a hash: murmur3's 32 bits (x86, seed 0) of its UTF-8, cut to its key's
//! length, bits: log2 of the key's values (its whole hashes), rounded up, + F, from 8 to 32. Values with the
//! same hash share one list: a value that isn't in the data matches one of a key's in
//! about 2^-F, which reads blocks for nothing (the rows are tested after, as ever).
//!
//! The file: its root, then the blocks' pages, then each key's section, each piece packed.
//!   root: version, hash (1: murmur3, seed 0), F, the count of blocks, PAGE, then each
//!   page's length; the count of keys, then each key's: its name (its UTF-8's length, then
//!   it), its records, (version 2, #789) its records the copy doesn't hold (0: it has them
//!   all, so has_tag() of it is answered by it alone; a key with none in it isn't here), its values, its bits, and its pieces' lengths: blocks, table (0: one
//!   chunk, none), values (the table and the chunks). Its section: after the one before.
//!   page: PAGE blocks (the last, the rest), each: where it starts in the pack (its gap
//!   from the end of the one before; the first's from 0), its length, then its huge shapes
//!   (kinds.json's ref's list, as JSON): the JSON's length (0: none), then it.
//!   a key's blocks: their count, then each's gap from the one before (the first's from
//!   0) and the key's records in it.
//!   table: the count of chunks, then each's first hash (its gap from the one before's)
//!   and its length.
//!   chunk: its hashes, in order, each: its gap from the one before (the first's from 0),
//!   then its blocks as a key's are.
//! Every number a varint (7 bits a byte, low first; the top bit: more).
//! In parts (#743), tags.0.bin, tags.1.bin…, of at most PART_MAX (a piece bigger than that,
//! in a part of its own), cut between pieces: a piece is in one part. Its offsets above are
//! in the parts as one. (One file of 713 MB, the planet's, was once sent whole for a range
//! of it.) index.json's kinds says where: "tags": { parts (each's start), root (its
//! length), version: 2 }. (Version 1: one file, "file": "tags.bin".)

use crate::relindex::put;
use rayon::prelude::*;
use serde_json::{Map, Value};

pub const VERSION: u64 = 2;
/// index.json's: in parts (#743).
pub const FILE_VERSION: u64 = 2;
pub const PAGE: usize = 1024;
/// A value chunk's numbers, before packing, at about this many bytes: a lookup reads one.
pub const CHUNK: usize = 16 * 1024;
pub const F: u32 = 8;

/// The keys whose values are lists, parts split by ";" (#874: cuisine=pizza;kebab), and the
/// key each's parts are indexed under, as values of their own: "vending~" has "cheese" for
/// vending=cheese and vending=milk;cheese, so has_tag(tags, 'vending~cheese') is one lookup,
/// and vending=cheese's own list stays exact. (Not every key with a ";": opening_hours,
/// destination and turn:lanes use it otherwise, and opening_hours alone has 171k parts in
/// France.)
pub const LIST_KEYS: [(&str, &str); 4] = [("cuisine", "cuisine~"), ("healthcare:speciality", "healthcare:speciality~"), ("sport", "sport~"), ("vending", "vending~")];

/// A list's parts, as js/shared/rules.js's "~" match has them: split on ";", trimmed; none
/// empty, none twice.
pub fn parts(v: &str) -> Vec<&str> {
    let mut out: Vec<&str> = Vec::new();
    for p in v.split(';').map(str::trim) {
        if !p.is_empty() && !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

/// murmur3's x86 32-bit hash.
pub fn murmur3(data: &[u8], seed: u32) -> u32 {
    let (c1, c2) = (0xcc9e2d51u32, 0x1b873593u32);
    let mut h = seed;
    let mut chunks = data.chunks_exact(4);
    for c in &mut chunks {
        let mut k = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        k = k.wrapping_mul(c1).rotate_left(15).wrapping_mul(c2);
        h ^= k;
        h = h.rotate_left(13).wrapping_mul(5).wrapping_add(0xe6546b64);
    }
    let rest = chunks.remainder();
    let mut k = 0u32;
    for (i, &b) in rest.iter().enumerate() {
        k |= (b as u32) << (8 * i);
    }
    if !rest.is_empty() {
        k = k.wrapping_mul(c1).rotate_left(15).wrapping_mul(c2);
        h ^= k;
    }
    h ^= data.len() as u32;
    h ^= h >> 16;
    h = h.wrapping_mul(0x85ebca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2ae35);
    h ^ (h >> 16)
}

/// A key's hashes' length, for this many values.
pub fn bits_for(values: usize) -> u32 {
    let log = u64::BITS - (values.max(1) as u64 - 1).leading_zeros();
    (log + F).clamp(8, 32)
}


/// A block of the pack: where it starts, its length, and its huge shapes (as JSON, "" none).
pub struct Block {
    pub at: u64,
    pub len: u64,
    pub big: String,
}

/// A key: its name, and its values by their whole hash (murmur3's 32 bits: values with the
/// same one are one), each with (block, records) in any order.
pub struct Key {
    pub name: String,
    /// Its records the copy doesn't hold (#789): 0, it has them all.
    pub outside: u64,
    pub values: Vec<(u32, Vec<(u32, u32)>)>,
}

/// A key's pieces, packed (blocks, table, chunks), and what the root says of it.
pub struct Section {
    name: String,
    blocks: Vec<u8>,
    table: Vec<u8>,
    chunks: Vec<Vec<u8>>,
    records: u64,
    outside: u64,
    values: usize,
    bits: u32,
}

fn list(out: &mut Vec<u8>, l: &[(u32, u32)]) {
    put(out, l.len() as u64);
    let mut prev = 0;
    for &(b, n) in l {
        put(out, (b - prev) as u64);
        put(out, n as u64);
        prev = b;
    }
}

/// (block, records) pairs merged: by block, records summed. (Sorted, on every core for
/// a big key's: the planet's name has tens of millions.)
fn merged(mut pairs: Vec<(u32, u32)>) -> Vec<(u32, u32)> {
    if pairs.len() > BIG {
        pairs.par_sort_unstable_by_key(|p| p.0);
    } else {
        pairs.sort_unstable_by_key(|p| p.0);
    }
    let mut out: Vec<(u32, u32)> = Vec::with_capacity(pairs.len());
    for (b, n) in pairs {
        match out.last_mut() {
            Some(l) if l.0 == b => l.1 += n,
            _ => out.push((b, n)),
        }
    }
    out
}
/// A key this big (its pairs) has its section's parts worked out on every core.
const BIG: usize = 1 << 16;
impl Key {
    /// Its (block, records) pairs, for working out first the keys that take longest.
    pub fn pairs(&self) -> usize {
        self.values.iter().map(|v| v.1.len()).sum()
    }
}

/// A key's section.
pub fn section(k: Key) -> Section {
    let all = merged(k.values.iter().flat_map(|(_, l)| l.iter().copied()).collect());
    let records: u64 = all.iter().map(|x| x.1 as u64).sum();
    let mut raw = Vec::new();
    list(&mut raw, &all);
    let blocks = crate::pack::pack(&raw);
    let bits = bits_for(k.values.len());
    // (Its values by their hash cut to its bits, in order: a list each, merged.)
    let values = k.values.len();
    let mut cut: Vec<(u32, Vec<(u32, u32)>)> = k.values.into_iter().map(|(h, l)| (h >> (32 - bits), l)).collect();
    if cut.len() > BIG {
        cut.par_sort_unstable_by_key(|v| v.0);
    } else {
        cut.sort_unstable_by_key(|v| v.0);
    }
    let mut groups: Vec<(u32, Vec<(u32, u32)>)> = Vec::new();
    for (h, l) in cut {
        match groups.last_mut() {
            Some(g) if g.0 == h => g.1.extend(l),
            _ => groups.push((h, l)),
        }
    }
    let by_hash: Vec<(u32, Vec<(u32, u32)>)> = if groups.len() > BIG { groups.into_par_iter().map(|(h, l)| (h, merged(l))).collect() } else { groups.into_iter().map(|(h, l)| (h, merged(l))).collect() };
    let mut chunks: Vec<(u32, Vec<u8>)> = Vec::new();
    let (mut cur, mut first, mut prev) = (Vec::new(), 0u32, 0u32);
    for (h, l) in by_hash {
        if cur.is_empty() {
            first = h;
            prev = 0;
        }
        put(&mut cur, (h - prev) as u64);
        prev = h;
        list(&mut cur, &l);
        if cur.len() >= CHUNK {
            chunks.push((first, std::mem::take(&mut cur)));
        }
    }
    if !cur.is_empty() {
        chunks.push((first, cur));
    }
    let chunks: Vec<(u32, Vec<u8>)> = chunks.into_par_iter().map(|(f, c)| (f, crate::pack::pack(&c))).collect();
    let table = if chunks.len() > 1 {
        let mut t = Vec::new();
        put(&mut t, chunks.len() as u64);
        let mut last = 0;
        for (f, c) in &chunks {
            put(&mut t, (f - last) as u64);
            put(&mut t, c.len() as u64);
            last = *f;
        }
        crate::pack::pack(&t)
    } else {
        Vec::new()
    };
    Section { name: k.name, blocks, table, chunks: chunks.into_iter().map(|c| c.1).collect(), records, outside: k.outside, values, bits }
}

/// The parts' bytes (tags.N.bin, in order), and what index.json says of them.
pub fn encode(blocks: &[Block], mut sections: Vec<Section>, part_max: usize) -> (Vec<Vec<u8>>, Map<String, Value>) {
    sections.sort_by(|a, b| a.name.cmp(&b.name));
    // (TAGS_PAGE: fewer blocks a page, to test a tag's pages in runs, #757.)
    let page = std::env::var("TAGS_PAGE").ok().and_then(|v| v.parse().ok()).unwrap_or(PAGE);
    let pages: Vec<Vec<u8>> = blocks
        .par_chunks(page)
        .map(|page| {
            let mut raw = Vec::new();
            let mut end = 0;
            for b in page {
                put(&mut raw, b.at - end);
                put(&mut raw, b.len);
                put(&mut raw, b.big.len() as u64);
                raw.extend_from_slice(b.big.as_bytes());
                end = b.at + b.len;
            }
            crate::pack::pack(&raw)
        })
        .collect();
    let mut root = Vec::new();
    for n in [VERSION, 1, F as u64, blocks.len() as u64, page as u64] {
        put(&mut root, n);
    }
    for p in &pages {
        put(&mut root, p.len() as u64);
    }
    put(&mut root, sections.len() as u64);
    for k in &sections {
        put(&mut root, k.name.len() as u64);
        root.extend_from_slice(k.name.as_bytes());
        put(&mut root, k.records);
        put(&mut root, k.outside);
        put(&mut root, k.values as u64);
        put(&mut root, k.bits as u64);
        put(&mut root, k.blocks.len() as u64);
        put(&mut root, k.table.len() as u64);
        put(&mut root, (k.table.len() + k.chunks.iter().map(|x| x.len()).sum::<usize>()) as u64);
    }
    let root = crate::pack::pack(&root);
    let root_len = root.len();
    // (Each piece in one part: a new one where it wouldn't fit.)
    let mut parts: Vec<Vec<u8>> = vec![Vec::new()];
    let mut starts: Vec<Value> = vec![0.into()];
    let mut at = 0usize;
    let mut add = |piece: &[u8]| {
        let cur = parts.last().unwrap();
        if !cur.is_empty() && cur.len() + piece.len() > part_max {
            parts.push(Vec::new());
            starts.push(at.into());
        }
        parts.last_mut().unwrap().extend_from_slice(piece);
        at += piece.len();
    };
    add(&root);
    for p in &pages {
        add(p);
    }
    for k in &sections {
        add(&k.blocks);
        add(&k.table);
        for x in &k.chunks {
            add(x);
        }
    }
    let mut m = Map::new();
    m.insert("parts".into(), Value::Array(starts));
    m.insert("root".into(), root_len.into());
    m.insert("version".into(), FILE_VERSION.into());
    (parts, m)
}

/// Each key's records that the copy doesn't hold, by an index's root (unpacked): for a region's
/// cut's index (kinds.rs cut_tags), whose blocks can't say.
pub fn outside(root: &[u8]) -> rustc_hash::FxHashMap<String, u64> {
    let mut at = 0;
    let mut u = |skip: usize| {
        at += skip;
        let (mut v, mut s) = (0u64, 0);
        loop {
            let b = root[at];
            at += 1;
            v |= ((b & 127) as u64) << s;
            s += 7;
            if b < 128 {
                return (v, at);
            }
        }
    };
    let [version, _, _, blocks, page] = std::array::from_fn(|_| u(0).0);
    assert!(version == VERSION, "tags.bin: version {version}: this reads {VERSION}");
    for _ in 0..blocks.div_ceil(page) {
        u(0);
    }
    let mut out = rustc_hash::FxHashMap::default();
    for _ in 0..u(0).0 {
        let (n, from) = u(0);
        let name = String::from_utf8_lossy(&root[from..from + n as usize]).into_owned();
        u(n as usize); // (its records)
        let more = u(0).0;
        for _ in 0..5 {
            u(0);
        }
        if more > 0 {
            out.insert(name, more);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn murmur3_is_murmur3() {
        // (Its reference's.)
        assert_eq!(murmur3(b"", 0), 0);
        assert_eq!(murmur3(b"", 1), 0x514e28b7);
        assert_eq!(murmur3(b"hello", 0), 0x248bfa47);
        assert_eq!(murmur3(b"The quick brown fox jumps over the lazy dog", 0), 0x2e4ff723);
        // (Every length's tail, and UTF-8.)
        let got: Vec<u32> = ["a", "ab", "abc", "abcd", "Café", "東京"].iter().map(|s| murmur3(s.as_bytes(), 0)).collect();
        assert_eq!(got, [0x3c2569b2, 0x9bbfd75f, 0xb3dd93fa, 0x43ed676a, 0x14391320, 0x96bf1142]);
    }

    #[test]
    fn a_list_s_parts_split_trimmed_once() {
        assert_eq!(parts("milk;cheese"), ["milk", "cheese"]);
        assert_eq!(parts(" milk ; eggs;;milk"), ["milk", "eggs"]);
        assert_eq!(parts("cheese"), ["cheese"]);
        assert!(parts(" ; ").is_empty());
    }

    #[test]
    fn a_key_s_bits_are_its_values_log_plus_f() {
        assert_eq!(bits_for(0), 8);
        assert_eq!(bits_for(1), 8);
        assert_eq!(bits_for(2), 9);
        assert_eq!(bits_for(1000), 18);
        assert_eq!(bits_for(1 << 30), 32);
    }

    #[test]
    fn values_with_one_hash_share_a_list() {
        // (A key of many values: some share a hash at its length, and their lists merge.)
        let values: Vec<(u32, Vec<(u32, u32)>)> = (0..5000).map(|i| (murmur3(format!("v{i}").as_bytes(), 0), vec![(i % 7, 1)])).collect();
        let s = section(Key { name: "k".into(), outside: 0, values });
        assert_eq!((s.records, s.values, s.bits), (5000, 5000, 21));
        assert!(s.chunks.len() > 1 && !s.table.is_empty());
    }
}
