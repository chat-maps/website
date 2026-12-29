// SPDX-License-Identifier: AGPL-3.0-only
//! The complete tag index (#877): every tag of every record in the tiles, and the tiles' blocks
//! that have it, so `has_tag()` and `tags ->> 'k' = v` anywhere read only those blocks, and a
//! key's values can be listed with their counts from the index alone. (tagindex.rs's, before
//! it: the by-kind copy's records alone.) goblin-rs writes it; tools/sql-rs reads it (this file,
//! #[path], with "one-query": the reading half).
//!
//! A value is looked up folded (fold): its case and runs of spaces don't count, so "Otter
//! Lake" and "Otter lake" share a list. The rows are tested after, as ever, so `=` stays exact,
//! and `lower(x) = …` and `like` with no wildcards may use the index too.
//!
//! A key's values are kept one of two ways:
//! - stored, if it has at most STORED_MAX: each value itself, in order of its folded text (then
//!   its own), so `museum`'s values and their counts are read from its chunks alone;
//! - hashed, else (`name`, `ref`, `addr:*`): murmur3's 32 bits of the folded value, cut to its
//!   key's bits (tagindex.rs bits_for); values with the same hash share one list.
//!
//! A value's list is of blocks, by their numbers: a block is its place among all the tiles'
//! blocks, in the pack's order (each tile's, theme by theme), so a list is in the order of the
//! pack, near ones near. The block table says where each is.
//!
//! The file, as one (in parts, tagix.N.bin, of at most PART_MAX; a piece in one part), each
//! piece packed:
//!   root: VERSION, F, blocks, BLOCK_PAGE, each block page's length, then each's first block's
//!   place in the pack (its gap from the page before's; so an area's tiles' blocks are found
//!   from their pages alone); where the key pages
//!   start (from the root's end), how many, then each's first key (str) and length. Then the
//!   block pages, the keys' sections (in any order: their pages say where), and the key pages,
//!   in turn, from the root's end.
//!   block page: BLOCK_PAGE blocks (the last, the rest), each: where it starts in the pack
//!   (its gap from the end of the one before; the first's from 0), its length, its tile's
//!   place among the pack's tiles (its gap from the one before's), and its records' metadata's
//!   block among that tile's (tools/sql-rs tiles.rs src_of's: poi's pieces, then each theme's
//!   blocks, or it whole), + 1; 0, none (poi's chunk, not in pieces).
//!   key page: its keys, in order, each: its name (shared bytes with the one before, then
//!   str of the rest), its records, values, how (0: hashed, 1: stored), bits, where its section
//!   starts, and its pieces' lengths: its own list, its table, its chunks, its long lists.
//!   a key's section: its own list (a list: every block with any value of it), its table, its
//!   chunks, its long lists.
//!   table: its chunks, each: its first value's folded text (str; hashed: its hash's gap from
//!   the one before's) and its length.
//!   chunk: values, each: stored, its text (shared bytes with the one before's, then str of the
//!   rest); hashed, its hash's gap from the one before's (the first's from the table's); then
//!   its list: n * 4 + 1 and its blocks' gaps, or (more than LONG) its runs' table's place in
//!   the long lists * 4 + 2 and its length; + 0 (a long one's, always) instead of + 1 if its
//!   records aren't its blocks' count, then them. (Most of a key like name's values: a record,
//!   in a block. 3% smaller in Ontario.) A hashed key's: n * 8, and + 4 if it says its
//!   values' spellings (Tim Hortons, TIM HORTONS): how many, and those it keeps (a value in at
//!   least spelt blocks), how many, and each (str); before its records. (A reader that finds each
//!   spelling of a folded value elsewhere then knows it has them all.)
//!   long list: its runs' table, then its runs: each RUN blocks, packed apart, so a part of
//!   the map reads only its runs. Its table: runs, each its first block's gap from the one
//!   before's first, and its length.
//! Every number a varint (7 bits a byte, low first; the top bit: more). str: its length, then
//! its UTF-8.

pub const VERSION: u64 = 1;
/// Bits a hash has more than its key's values need (tagindex.rs's F).
pub const F: u32 = 8;
pub const BLOCK_PAGE: usize = 1024;

/// How a build's index is cut up: the defaults, or smaller to test them.
#[derive(Clone, Copy)]
pub struct Sizes {
    /// A key with at most this many values has them stored, not hashed.
    pub stored_max: usize,
    /// A chunk, before packing, at about this many bytes: a lookup reads one.
    pub chunk: usize,
    /// A list of more blocks than this is a long one, in runs.
    pub long: usize,
    /// A long list's run: this many blocks.
    pub run: usize,
    /// A key page, before packing, at about this many bytes.
    pub key_page: usize,
    pub block_page: usize,
    /// A hashed key's value in at least this many blocks has its spellings kept: those a
    /// folded lookup's blocks are many of, and would be found together by the by-kind copy.
    pub spelt: usize,
}
pub const SIZES: Sizes = Sizes { stored_max: 1000, chunk: 16 * 1024, long: 4096, run: 1024, key_page: 16 * 1024, block_page: BLOCK_PAGE, spelt: 32 };

/// A value as it's looked up: its case folded (lowercase), its spaces trimmed, a run of them one.
pub fn fold(v: &str) -> String {
    let mut out = String::with_capacity(v.len());
    for w in v.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.extend(w.chars().flat_map(char::to_lowercase));
    }
    out
}
/// A folded value's hash, at its key's bits.
pub fn hash(v: &str, bits: u32) -> u32 {
    murmur3(fold(v).as_bytes(), 0) >> (32 - bits)
}
/// murmur3's 32 bits (tagindex.rs's: here too for tools/sql-rs, which hasn't that file).
pub fn murmur3(b: &[u8], seed: u32) -> u32 {
    let mix = |k: u32| k.wrapping_mul(0xcc9e2d51).rotate_left(15).wrapping_mul(0x1b873593);
    let (mut h, each) = (seed, b.chunks_exact(4));
    let rest = each.remainder();
    for c in each {
        h = (h ^ mix(u32::from_le_bytes([c[0], c[1], c[2], c[3]]))).rotate_left(13).wrapping_mul(5).wrapping_add(0xe6546b64);
    }
    if !rest.is_empty() {
        h ^= mix(rest.iter().rev().fold(0, |k, &x| k << 8 | x as u32));
    }
    h ^= b.len() as u32;
    h = (h ^ (h >> 16)).wrapping_mul(0x85ebca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2ae35);
    h ^ (h >> 16)
}
/// A key's hashes' length, for this many values (tagindex.rs's).
pub fn bits_for(values: usize) -> u32 {
    let log = u64::BITS - (values.max(1) as u64 - 1).leading_zeros();
    (log + F).clamp(8, 32)
}

fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 128 {
        out.push(v as u8 | 128);
        v >>= 7;
    }
    out.push(v as u8);
}
fn put_str(out: &mut Vec<u8>, s: &[u8]) {
    put(out, s.len() as u64);
    out.extend_from_slice(s);
}
/// Bytes read in turn.
pub struct Reader<'a> {
    b: &'a [u8],
    at: usize,
}
impl<'a> Reader<'a> {
    pub fn new(b: &'a [u8]) -> Reader<'a> {
        Reader { b, at: 0 }
    }
    pub fn done(&self) -> bool {
        self.at >= self.b.len()
    }
    pub fn u(&mut self) -> Result<u64, String> {
        let (mut v, mut s) = (0u64, 0);
        loop {
            let &b = self.b.get(self.at).ok_or("tagix: past the end")?;
            self.at += 1;
            if s > 63 {
                return Err("tagix: a number too long".into());
            }
            v |= ((b & 127) as u64) << s;
            s += 7;
            if b < 128 {
                return Ok(v);
            }
        }
    }
    pub fn bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        let out = self.b.get(self.at..self.at + n).ok_or("tagix: past the end")?;
        self.at += n;
        Ok(out)
    }
    pub fn str(&mut self) -> Result<String, String> {
        let n = self.u()? as usize;
        Ok(String::from_utf8_lossy(self.bytes(n)?).into_owned())
    }
}
/// The bytes two texts share at their start.
fn shared(a: &[u8], b: &[u8]) -> usize {
    a.iter().zip(b).take_while(|(x, y)| x == y).count()
}

/// A block of the tiles: where it starts in the pack, its length, its tile's place among the
/// pack's tiles, and its metadata's block among that tile's, + 1 (0: none).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BlockAt {
    pub at: u64,
    pub len: u64,
    pub tile: u64,
    pub part: u64,
}

// ---- Writing (goblin-rs) ----

#[cfg(not(feature = "one-query"))]
pub use write::*;
#[cfg(not(feature = "one-query"))]
mod write {
    use super::*;
    use rayon::prelude::*;
    use rustc_hash::{FxHashMap, FxHashSet};
    use serde_json::{Map, Value};
    use std::io::{BufReader, BufWriter, Read, Write};
    use std::os::unix::fs::FileExt;

    /// A folded value's hash, all 32 bits (hash's before it's cut to its key's).
    fn folded(v: &str) -> u32 {
        murmur3(fold(v).as_bytes(), 0)
    }
    /// A value's own (not folded) 64 bits: to count a hashed key's values without keeping them.
    fn own(v: &str) -> u64 {
        (murmur3(v.as_bytes(), 0) as u64) << 32 | murmur3(v.as_bytes(), 0x9747_b28c) as u64
    }

    /// A key's values, as they're added: each value and its (block, records), while it has at
    /// most stored_max; past that, hashed, its values not kept: (folded, own, block, records)
    /// for each.
    enum Acc {
        Stored(FxHashMap<String, Vec<(u32, u32)>>),
        /// (And the spellings kept, by their own hash: empty till they're read again.)
        Hashed(Vec<(u32, u64, u32, u32)>, FxHashMap<u64, String>),
    }
    impl Acc {
        fn add(&mut self, block: u32, value: &str, records: u32, stored_max: usize) {
            match self {
                Acc::Stored(m) => {
                    let list = match m.get_mut(value) {
                        Some(l) => l,
                        None => m.entry(value.to_string()).or_default(),
                    };
                    match list.last_mut() {
                        Some(l) if l.0 == block => l.1 += records,
                        _ => list.push((block, records)),
                    }
                    if m.len() > stored_max {
                        let p = m.drain().flat_map(|(v, l)| {
                            let (f, o) = (folded(&v), own(&v));
                            l.into_iter().map(move |(b, n)| (f, o, b, n))
                        }).collect();
                        *self = Acc::Hashed(p, FxHashMap::default());
                    }
                }
                Acc::Hashed(p, _) => {
                    let o = own(value);
                    match p.last_mut() {
                        Some(x) if x.1 == o && x.2 == block => x.3 += records,
                        _ => p.push((folded(value), o, block, records)),
                    }
                }
            }
        }
    }

    /// The index, as blocks and their records' tags are added. (All in memory: run's, for the
    /// planet, a share of its keys at a time.)
    pub struct Builder {
        sizes: Sizes,
        blocks: Vec<BlockAt>,
        keys: FxHashMap<String, Acc>,
    }
    impl Builder {
        pub fn new(sizes: Sizes) -> Builder {
            Builder { sizes, blocks: Vec::new(), keys: FxHashMap::default() }
        }
        /// A block, the next in the pack's order: its number.
        pub fn block(&mut self, b: BlockAt) -> u32 {
            self.blocks.push(b);
            self.blocks.len() as u32 - 1
        }
        /// Records of a block with this tag; a key's blocks added in order.
        pub fn tag(&mut self, block: u32, key: &str, value: &str, records: u32) {
            let acc = match self.keys.get_mut(key) {
                Some(a) => a,
                None => self.keys.entry(key.to_string()).or_insert_with(|| Acc::Stored(FxHashMap::default())),
            };
            acc.add(block, value, records, self.sizes.stored_max);
        }
        /// Its hashed keys' values in at least `spelt` blocks, to keep their spellings of, as
        /// they're added again (spell): whether any.
        pub fn to_spell(&mut self) -> bool {
            let most = self.sizes.spelt;
            let mut any = false;
            for acc in self.keys.values_mut() {
                let Acc::Hashed(p, spelt) = acc else { continue };
                // (Each value's blocks: added in order.)
                let mut n: FxHashMap<u64, (u32, usize)> = FxHashMap::default();
                for x in p.iter() {
                    let e = n.entry(x.1).or_insert((u32::MAX, 0));
                    if e.0 != x.2 {
                        *e = (x.2, e.1 + 1);
                    }
                }
                spelt.extend(n.into_iter().filter(|x| x.1 .1 >= most).map(|x| (x.0, String::new())));
                any |= !spelt.is_empty();
            }
            any
        }
        /// A value of a key's, again: its spelling kept, if it's to be.
        pub fn spell(&mut self, key: &str, value: &str) {
            if let Some(Acc::Hashed(_, spelt)) = self.keys.get_mut(key) {
                if let Some(t) = spelt.get_mut(&own(value)).filter(|t| t.is_empty()) {
                    *t = value.to_string();
                }
            }
        }
        /// Its keys' sections, each key's on its own core.
        fn sections(&mut self) -> Vec<Section> {
            let sizes = self.sizes;
            std::mem::take(&mut self.keys).into_par_iter().map(|(k, a)| section(k, a, sizes)).collect()
        }
        /// The parts' bytes (tagix.N.bin, in order), and what index.json says of them.
        pub fn encode(mut self, part_max: usize) -> (Vec<Vec<u8>>, Map<String, Value>) {
            let sections = self.sections();
            let mut parts = Parts::new(part_max, None);
            let metas: Vec<Meta> = sections.iter().map(|s| s.meta.clone()).collect();
            let m = assemble(&self.blocks, &metas, self.sizes, &mut parts, |p| {
                for s in &sections {
                    s.pieces.iter().for_each(|x| p.add(x));
                }
            });
            (parts.mem.unwrap(), m)
        }
    }

    /// What a key's page says of its section.
    #[derive(Clone)]
    struct Meta {
        name: String,
        records: u64,
        values: u64,
        stored: bool,
        bits: u32,
        lens: [u64; 4],
    }
    /// A key's section: its pieces, packed.
    struct Section {
        meta: Meta,
        pieces: [Vec<u8>; 4],
    }

    fn list_of(out: &mut Vec<u8>, blocks: &[u32]) {
        let mut prev = 0;
        for &b in blocks {
            put(out, (b - prev) as u64);
            prev = b;
        }
    }
    fn sorted(mut all: Vec<u32>) -> Vec<u32> {
        all.sort_unstable();
        all.dedup();
        all
    }

    /// A value's (or a hash's) entry: what orders it, its own text (stored), records, blocks,
    /// and (hashed) its values' spellings: how many, and those kept.
    type Ent = (Vec<u8>, Option<String>, u64, Vec<u32>, u64, Vec<String>);

    fn section(name: String, acc: Acc, sizes: Sizes) -> Section {
        let (stored, n, bits, entries, all): (bool, usize, u32, Vec<Ent>, Vec<u32>) = match acc {
            Acc::Stored(values) => {
                let n = values.len();
                let all = sorted(values.values().flat_map(|l| l.iter().map(|x| x.0)).collect());
                let mut e: Vec<Ent> = values.into_iter().map(|(v, l)| (fold(&v).into_bytes(), Some(v), l.iter().map(|x| x.1 as u64).sum(), l.iter().map(|x| x.0).collect(), 1, Vec::new())).collect();
                e.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
                (true, n, bits_for(n), e, all)
            }
            Acc::Hashed(mut p, spelt) => {
                let n = {
                    let mut o: Vec<u64> = p.iter().map(|x| x.1).collect();
                    o.sort_unstable();
                    o.dedup();
                    o.len()
                };
                let bits = bits_for(n);
                let all = sorted(p.iter().map(|x| x.2).collect());
                for x in &mut p {
                    x.0 >>= 32 - bits;
                }
                p.sort_unstable_by_key(|x| (x.0, x.2));
                let mut e: Vec<Ent> = Vec::new();
                for g in p.chunk_by(|a, b| a.0 == b.0) {
                    let mut blocks: Vec<u32> = g.iter().map(|x| x.2).collect();
                    blocks.dedup();
                    let mut owns: Vec<u64> = g.iter().map(|x| x.1).collect();
                    owns.sort_unstable();
                    owns.dedup();
                    let mut kept: Vec<String> = owns.iter().filter_map(|o| spelt.get(o)).filter(|t| !t.is_empty()).cloned().collect();
                    kept.sort();
                    e.push((g[0].0.to_be_bytes().to_vec(), None, g.iter().map(|x| x.3 as u64).sum(), blocks, owns.len() as u64, kept));
                }
                (false, n, bits, e, all)
            }
        };
        let records: u64 = entries.iter().map(|e| e.2).sum();
        let own = {
            let mut raw = Vec::new();
            put(&mut raw, all.len() as u64);
            list_of(&mut raw, &all);
            crate::pack::pack(&raw)
        };
        let mut chunks: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
        let mut longs: Vec<u8> = Vec::new();
        let (mut cur, mut first, mut prev_text, mut prev_hash): (Vec<u8>, Vec<u8>, Vec<u8>, u32) = (Vec::new(), Vec::new(), Vec::new(), 0);
        let mut last_fold: Option<Vec<u8>> = None;
        for (order, text, recs, blocks, spelt, kept) in entries {
            // (A chunk ends between values that fold apart: a folded lookup reads one.)
            if cur.len() >= sizes.chunk && last_fold.as_ref() != Some(&order) {
                chunks.push((std::mem::take(&mut first), std::mem::take(&mut cur)));
            }
            if cur.is_empty() {
                first = order.clone();
                prev_text.clear();
            }
            match &text {
                Some(t) => {
                    let s = shared(&prev_text, t.as_bytes());
                    put(&mut cur, s as u64);
                    put_str(&mut cur, &t.as_bytes()[s..]);
                    prev_text = t.as_bytes().to_vec();
                }
                None => {
                    let h = u32::from_be_bytes(order[..4].try_into().unwrap());
                    // (The chunk's first from the table's: itself.)
                    let from = if first == order { h } else { prev_hash };
                    put(&mut cur, (h - from) as u64);
                    prev_hash = h;
                }
            }
            let implied = recs == blocks.len() as u64;
            // (A hashed value's: n * 8, + 4 if more than one spelling, then how many.)
            let head = |cur: &mut Vec<u8>, n: u64, low: u64| if stored {
                put(cur, n * 4 + low);
            } else {
                let said = spelt > 1 || !kept.is_empty();
                put(cur, n * 8 + said as u64 * 4 + low);
                if said {
                    put(cur, spelt);
                    put(cur, kept.len() as u64);
                    kept.iter().for_each(|t| put_str(cur, t.as_bytes()));
                }
            };
            if blocks.len() <= sizes.long {
                head(&mut cur, blocks.len() as u64, implied as u64);
                if !implied {
                    put(&mut cur, recs);
                }
                list_of(&mut cur, &blocks);
            } else {
                let (table, runs) = long(&blocks, sizes.run);
                // (Its records always said: its blocks aren't counted till its runs are read.)
                head(&mut cur, longs.len() as u64, 2);
                put(&mut cur, recs);
                put(&mut cur, table.len() as u64);
                longs.extend_from_slice(&table);
                for r in runs {
                    longs.extend_from_slice(&r);
                }
            }
            last_fold = Some(order);
        }
        if !cur.is_empty() {
            chunks.push((first, cur));
        }
        let packed: Vec<(Vec<u8>, Vec<u8>)> = chunks.into_par_iter().map(|(f, c)| (f, crate::pack::pack(&c))).collect();
        let mut table = Vec::new();
        put(&mut table, packed.len() as u64);
        let mut prev = 0u32;
        for (f, c) in &packed {
            if stored {
                put_str(&mut table, f);
            } else {
                let h = u32::from_be_bytes(f[..4].try_into().unwrap());
                put(&mut table, (h - prev) as u64);
                prev = h;
            }
            put(&mut table, c.len() as u64);
        }
        let chunks: Vec<u8> = packed.into_iter().flat_map(|c| c.1).collect();
        let pieces = [own, crate::pack::pack(&table), chunks, longs];
        let lens = [0, 1, 2, 3].map(|i| pieces[i].len() as u64);
        Section { meta: Meta { name, records, values: n as u64, stored, bits, lens }, pieces }
    }
    /// A long list's table and runs, packed.
    fn long(blocks: &[u32], run: usize) -> (Vec<u8>, Vec<Vec<u8>>) {
        let runs: Vec<Vec<u8>> = blocks.chunks(run).map(|r| {
            let mut raw = Vec::new();
            put(&mut raw, r.len() as u64);
            let mut prev = r[0];
            for &b in &r[1..] {
                put(&mut raw, (b - prev) as u64);
                prev = b;
            }
            crate::pack::pack(&raw)
        }).collect();
        let mut t = Vec::new();
        put(&mut t, runs.len() as u64);
        let mut prev = 0;
        for (r, raw) in blocks.chunks(run).zip(&runs) {
            put(&mut t, (r[0] - prev) as u64);
            put(&mut t, raw.len() as u64);
            prev = r[0];
        }
        (crate::pack::pack(&t), runs)
    }

    /// The parts, as pieces are added: in memory, or tagix.N.bin in a folder. A piece in one part.
    struct Parts {
        part_max: u64,
        starts: Vec<u64>,
        written: u64,
        len: u64,
        mem: Option<Vec<Vec<u8>>>,
        dir: Option<(String, BufWriter<std::fs::File>)>,
    }
    impl Parts {
        fn new(part_max: usize, dir: Option<&str>) -> Parts {
            let dir = dir.map(|d| (d.to_string(), BufWriter::new(std::fs::File::create(format!("{d}/tagix.0.bin")).unwrap())));
            Parts { part_max: part_max as u64, starts: vec![0], written: 0, len: 0, mem: dir.is_none().then(|| vec![Vec::new()]), dir }
        }
        fn add(&mut self, piece: &[u8]) {
            if self.len > 0 && self.len + piece.len() as u64 > self.part_max {
                self.starts.push(self.written);
                self.len = 0;
                if let Some(m) = &mut self.mem {
                    m.push(Vec::new());
                }
                if let Some((d, f)) = &mut self.dir {
                    f.flush().unwrap();
                    *f = BufWriter::new(std::fs::File::create(format!("{d}/tagix.{}.bin", self.starts.len() - 1)).unwrap());
                }
            }
            if let Some(m) = &mut self.mem {
                m.last_mut().unwrap().extend_from_slice(piece);
            }
            if let Some((_, f)) = &mut self.dir {
                f.write_all(piece).unwrap();
            }
            self.written += piece.len() as u64;
            self.len += piece.len() as u64;
        }
        fn done(&mut self) {
            if let Some((_, f)) = &mut self.dir {
                f.flush().unwrap();
            }
        }
    }

    /// The root, block pages, sections (`sections`, adding each's pieces, in metas' order) and
    /// key pages, into the parts: what index.json says of them.
    fn assemble(blocks: &[BlockAt], metas: &[Meta], sizes: Sizes, parts: &mut Parts, sections: impl FnOnce(&mut Parts)) -> Map<String, Value> {
        let pages: Vec<Vec<u8>> = blocks.par_chunks(sizes.block_page).map(|page| {
            let (mut raw, mut end, mut tile) = (Vec::new(), 0, 0);
            for x in page {
                put(&mut raw, x.at - end);
                put(&mut raw, x.len);
                put(&mut raw, x.tile - tile);
                put(&mut raw, x.part);
                end = x.at + x.len;
                tile = x.tile;
            }
            crate::pack::pack(&raw)
        }).collect();
        // (Where each section starts, from the root's end: after the block pages.)
        let mut at: u64 = pages.iter().map(|p| p.len() as u64).sum();
        let mut starts = Vec::with_capacity(metas.len());
        for s in metas {
            starts.push(at);
            at += s.lens.iter().sum::<u64>();
        }
        let mut order: Vec<usize> = (0..metas.len()).collect();
        order.sort_by(|&a, &b| metas[a].name.cmp(&metas[b].name));
        let mut key_pages: Vec<(String, Vec<u8>)> = Vec::new();
        let (mut cur, mut first, mut prev): (Vec<u8>, String, Vec<u8>) = (Vec::new(), String::new(), Vec::new());
        for i in order {
            let s = &metas[i];
            if cur.len() >= sizes.key_page {
                key_pages.push((std::mem::take(&mut first), crate::pack::pack(&std::mem::take(&mut cur))));
            }
            if cur.is_empty() {
                first = s.name.clone();
                prev.clear();
            }
            let sh = shared(&prev, s.name.as_bytes());
            put(&mut cur, sh as u64);
            put_str(&mut cur, &s.name.as_bytes()[sh..]);
            prev = s.name.as_bytes().to_vec();
            for n in [s.records, s.values, s.stored as u64, s.bits as u64, starts[i]] {
                put(&mut cur, n);
            }
            for n in s.lens {
                put(&mut cur, n);
            }
        }
        if !cur.is_empty() {
            key_pages.push((first, crate::pack::pack(&cur)));
        }
        let mut root = Vec::new();
        for n in [VERSION, F as u64, blocks.len() as u64, sizes.block_page as u64] {
            put(&mut root, n);
        }
        for p in &pages {
            put(&mut root, p.len() as u64);
        }
        let mut prev = 0;
        for page in blocks.chunks(sizes.block_page) {
            put(&mut root, page[0].at - prev);
            prev = page[0].at;
        }
        put(&mut root, at);
        put(&mut root, key_pages.len() as u64);
        for (f, p) in &key_pages {
            put_str(&mut root, f.as_bytes());
            put(&mut root, p.len() as u64);
        }
        let root = crate::pack::pack(&root);
        parts.add(&root);
        pages.iter().for_each(|p| parts.add(p));
        sections(parts);
        key_pages.iter().for_each(|p| parts.add(&p.1));
        parts.done();
        let mut m = Map::new();
        m.insert("parts".into(), parts.starts.iter().map(|&s| Value::from(s)).collect());
        m.insert("root".into(), root.len().into());
        m.insert("version".into(), VERSION.into());
        m.insert("blocks".into(), blocks.len().into());
        m.insert("keys".into(), metas.len().into());
        m
    }

    /// The tiles' blocks, as the pack lists them (index.json's tiles: tools/sql-rs tiles.rs's
    /// parts): each with its tile's place and its metadata's block (src_of's), + 1; 0, none.
    pub fn blocks_of(tiles: &[Value]) -> Vec<BlockAt> {
        let n = |v: &Value| v.as_u64().unwrap_or(0);
        let mut out = Vec::new();
        for (i, t) in tiles.iter().enumerate() {
            let chunks: Vec<u64> = t["chunks"].as_array().map_or_else(Vec::new, |c| c.iter().map(n).collect());
            let (mut at, mut k) = (n(&t["offset"]) + n(&t["head"]) + n(&t["wayNames"]), 0u64);
            for (th, &chunk) in chunks.iter().enumerate() {
                // (poi's: its pieces, else its chunk, uncounted; another's: its blocks, else its chunk.)
                let (sizes, counted): (Vec<u64>, bool) = match (th, t["pieces"].as_array(), t["blocks"][th].as_array()) {
                    (0, Some(p), _) if !p.is_empty() => (p.iter().map(n).collect(), true),
                    (0, _, _) => (vec![chunk], false),
                    (_, _, Some(b)) if !b.is_empty() => (b.iter().map(|b| n(&b[0])).collect(), true),
                    _ => (vec![chunk], true),
                };
                for len in sizes {
                    if len > 0 {
                        out.push(BlockAt { at, len, tile: i as u64, part: if counted { k + 1 } else { 0 } });
                        k += counted as u64;
                    }
                    at += len;
                }
            }
        }
        out
    }

    /// A block's records' tags (not the build's own, "@…"), each with how many have it; and
    /// LIST_KEYS' parts, as tags of their "~" keys.
    pub fn tags_of(t: &crate::tiledec::Tile) -> Vec<(String, String, u32)> {
        let mut n: FxHashMap<(&str, std::borrow::Cow<str>), u32> = FxHashMap::default();
        for r in &t.recs {
            for (k, v) in &r.tags {
                let k = t.strings[*k as usize].as_str();
                if k.starts_with('@') {
                    continue;
                }
                let v = match v {
                    crate::tiledec::Val::S(i) => std::borrow::Cow::Borrowed(t.strings[*i as usize].as_str()),
                    crate::tiledec::Val::N(x) => std::borrow::Cow::Owned(x.to_string()),
                };
                if let Some(&(_, lk)) = crate::tagindex::LIST_KEYS.iter().find(|(l, _)| *l == k) {
                    for p in crate::tagindex::parts(&v) {
                        *n.entry((lk, std::borrow::Cow::Owned(p.to_string()))).or_default() += 1;
                    }
                }
                *n.entry((k, v)).or_default() += 1;
            }
        }
        n.into_iter().map(|((k, v), c)| (k.to_string(), v.into_owned(), c)).collect()
    }

    /// Those of `sample` (key, value, records, blocks) a lookup with `piece` doesn't find as
    /// they were: among its values (those it may be), one with its records (stored) and every
    /// one of its blocks in its list.
    fn check(root: &Root, root_len: u64, piece: &(dyn Fn((u64, u64)) -> Vec<u8> + Sync), sample: &[(String, String, u64, Vec<u32>)]) -> Vec<String> {
        sample.par_iter().filter_map(|(k, v, recs, want)| {
            let found = lookup(root, root_len, piece, k, v).unwrap_or_default();
            let ok = found.iter().any(|(text, r, blocks)| match text {
                Some(t) => t == v && r == recs && *blocks == *want,
                None => *r >= *recs && want.iter().all(|b| blocks.binary_search(b).is_ok()),
            });
            (!ok).then(|| format!("{k}={v}"))
        }).collect()
    }

    /// This process's most memory so far, in GB (Linux's VmHWM), for its log.
    fn peak() -> f64 {
        let s = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        s.lines().find_map(|l| l.strip_prefix("VmHWM:")).and_then(|v| v.trim().trim_end_matches("kB").trim().parse::<f64>().ok()).unwrap_or(0.0) / 1e6
    }

    /// Keys' buckets: each's tags on disk apart, then indexed one bucket at a time.
    const BUCKETS: u32 = 64;
    /// Blocks read at once, on every core.
    const AT_ONCE: usize = 1024;
    /// A value in this many is checked after (and every key's first).
    const SAMPLE: u32 = 4096;

    fn get_u(r: &mut impl Read) -> Option<u64> {
        let (mut v, mut s, mut b) = (0u64, 0, [0u8]);
        loop {
            if r.read(&mut b).ok()? == 0 {
                return None;
            }
            v |= ((b[0] & 127) as u64) << s;
            s += 7;
            if b[0] < 128 {
                return Some(v);
            }
        }
    }
    fn get_str(r: &mut impl Read) -> String {
        let mut b = vec![0u8; get_u(r).unwrap() as usize];
        r.read_exact(&mut b).unwrap();
        String::from_utf8(b).unwrap()
    }

    /// The step (pipeline.sh's tagix, after cellparts): DIR's tiles' blocks read, decoded, their
    /// tags indexed; tagix.N.bin written beside them, and index.json's `tagix`. Its tags on disk
    /// first, in BUCKETS by key (DIR/tagix.tmp), so it's a bucket's keys in memory at once.
    pub fn run(dir: &str) {
        let started = std::time::Instant::now();
        let path = format!("{dir}/index.json");
        let mut index: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap();
        let Some(tiles) = index["tiles"].as_array() else { panic!("tagix: {dir}: its tiles in tiles.bin: run it before tilesbin.mjs") };
        let pack = crate::packparts::PackParts::of_index(dir, &index).expect("tagix: a packed sidecar only");
        let blocks = blocks_of(tiles);
        let (m, total, parts) = index_of(dir, &blocks, &pack, started);
        index["tagix"] = Value::Object(m);
        let part = format!("{path}.part");
        let mut text = String::new();
        crate::themed::js_json(&mut text, &index);
        std::fs::write(&part, text).unwrap();
        std::fs::rename(&part, &path).unwrap();
        println!("tagix: {:.2} MB in {parts} parts, in {:.0} s", total as f64 / 1e6, started.elapsed().as_secs_f64());
    }

    /// A region's cut's (furfle cut, #877), of the blocks it kept (trimmed of what misses the
    /// region: what's left of them indexed): DIR/tagix.in.json says the tiles' pack's parts'
    /// starts, and DIR/tagix.in.bin its blocks (at, len, tile, metadata's block + 1: u64s, LE).
    /// tagix.N.bin written, and what its index.json is to say of them, in tagix.out.json.
    pub fn cut_run(dir: &str) {
        let started = std::time::Instant::now();
        let input: Value = serde_json::from_slice(&std::fs::read(format!("{dir}/tagix.in.json")).unwrap()).unwrap();
        crate::dicts::of_cut(&input, dir);
        let starts: Vec<u64> = input["parts"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()).collect();
        let pack = crate::packparts::PackParts { list: starts.iter().enumerate().map(|(i, &s)| (format!("{dir}/tiles.{i}.pack"), s)).collect() };
        let raw = std::fs::read(format!("{dir}/tagix.in.bin")).unwrap();
        let u = |b: &[u8]| u64::from_le_bytes(b.try_into().unwrap());
        let blocks: Vec<BlockAt> = raw.chunks_exact(32).map(|b| BlockAt { at: u(&b[0..8]), len: u(&b[8..16]), tile: u(&b[16..24]), part: u(&b[24..32]) }).collect();
        let (mut m, total, parts) = index_of(dir, &blocks, &pack, started);
        m.insert("region".into(), true.into());
        std::fs::write(format!("{dir}/tagix.out.json"), Value::Object(m).to_string()).unwrap();
        println!("tagix: {:.2} MB in {parts} parts, in {:.0} s", total as f64 / 1e6, started.elapsed().as_secs_f64());
    }

    /// The index of these blocks, read from `pack`: tagix.N.bin written in DIR, and what
    /// index.json says of them, their bytes in all, and how many parts.
    fn index_of(dir: &str, blocks: &[BlockAt], pack: &crate::packparts::PackParts, started: std::time::Instant) -> (Map<String, Value>, u64, usize) {
        let part_max = std::env::var("PART_MAX").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(4e6) as usize;
        let tmp = format!("{dir}/tagix.tmp");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let bucket = |k: &str| murmur3(k.as_bytes(), 0) % BUCKETS;
        let mut files: Vec<zstd::stream::write::Encoder<'static, BufWriter<std::fs::File>>> =
            (0..BUCKETS).map(|i| zstd::stream::write::Encoder::new(BufWriter::new(std::fs::File::create(format!("{tmp}/{i}.zst")).unwrap()), 1).unwrap()).collect();
        // (What's checked after: each's records and blocks, as read.)
        let mut keys: FxHashSet<String> = FxHashSet::default();
        let mut sample: FxHashMap<(String, String), (u64, Vec<u32>)> = FxHashMap::default();
        let (mut records, mut bytes, mut pointers, mut spilled) = (0usize, 0u64, 0u64, 0u64);
        // Pass 1: some blocks at a time, each on every core; their tags into their keys' buckets,
        // in the pack's order.
        for (c, some) in blocks.chunks(AT_ONCE).enumerate() {
            let got: Vec<(usize, Vec<(String, String, u32)>)> = some.par_iter().map(|x| {
                let t = crate::tiledec::decode_as(&crate::pack::unpack(&pack.read(x.at, x.len)), &|_, _| true, false);
                (t.recs.len(), tags_of(&t))
            }).collect();
            let mut out: Vec<Vec<u8>> = vec![Vec::new(); BUCKETS as usize];
            for (j, (n, tags)) in got.into_iter().enumerate() {
                let i = (c * AT_ONCE + j) as u32;
                records += n;
                bytes += some[j].len;
                pointers += tags.len() as u64;
                for (k, v, n) in tags {
                    let o = &mut out[bucket(&k) as usize];
                    put(o, i as u64);
                    put(o, n as u64);
                    put_str(o, k.as_bytes());
                    put_str(o, v.as_bytes());
                    let first = !keys.contains(&k);
                    let kv = (k, v);
                    if first || sample.contains_key(&kv) || murmur3(format!("{}\0{}", kv.0, kv.1).as_bytes(), 1) % SAMPLE == 0 {
                        if first {
                            keys.insert(kv.0.clone());
                        }
                        let e = sample.entry(kv).or_default();
                        e.0 += n as u64;
                        e.1.push(i);
                    }
                }
            }
            for (f, o) in files.iter_mut().zip(out) {
                spilled += o.len() as u64;
                f.write_all(&o).unwrap();
            }
            if c % 200 == 199 {
                println!("tagix: {}/{} blocks; {:.0} s", (c + 1) * AT_ONCE, blocks.len(), started.elapsed().as_secs_f64());
            }
        }
        files.into_iter().for_each(|f| {
            f.finish().unwrap().flush().unwrap();
        });
        println!("tagix: {} blocks ({:.0} MB), {records} records, {} keys, {pointers} blocks' tags ({:.0} MB on disk, before packing), in {:.0} s; at most {:.2} GB", blocks.len(), bytes as f64 / 1e6, keys.len(), spilled as f64 / 1e6, started.elapsed().as_secs_f64(), peak());
        // Pass 2: a bucket at a time, its keys' sections, into sections.bin.
        let mut metas: Vec<Meta> = Vec::new();
        let mut out = BufWriter::new(std::fs::File::create(format!("{tmp}/sections.bin")).unwrap());
        for i in 0..BUCKETS {
            let f = format!("{tmp}/{i}.zst");
            let mut r = BufReader::new(zstd::stream::read::Decoder::new(std::fs::File::open(&f).unwrap()).unwrap());
            let mut b = Builder::new(SIZES);
            while let Some(block) = get_u(&mut r) {
                let n = get_u(&mut r).unwrap() as u32;
                let (k, v) = (get_str(&mut r), get_str(&mut r));
                b.tag(block as u32, &k, &v, n);
            }
            // (Read again for the spellings of its values in many blocks.)
            if b.to_spell() {
                let mut r = BufReader::new(zstd::stream::read::Decoder::new(std::fs::File::open(&f).unwrap()).unwrap());
                while get_u(&mut r).is_some() {
                    get_u(&mut r).unwrap();
                    let (k, v) = (get_str(&mut r), get_str(&mut r));
                    b.spell(&k, &v);
                }
            }
            std::fs::remove_file(&f).unwrap();
            for s in b.sections() {
                s.pieces.iter().for_each(|p| out.write_all(p).unwrap());
                metas.push(s.meta);
            }
        }
        out.flush().unwrap();
        drop(out);
        println!("tagix: sections in {:.0} s; at most {:.2} GB", started.elapsed().as_secs_f64(), peak());
        let mut parts = Parts::new(part_max, Some(dir));
        let mut m = assemble(&blocks, &metas, SIZES, &mut parts, |p| {
            let f = std::fs::File::open(format!("{tmp}/sections.bin")).unwrap();
            let mut at = 0u64;
            for s in &metas {
                for &n in &s.lens {
                    let mut b = vec![0u8; n as usize];
                    f.read_exact_at(&mut b, at).unwrap();
                    p.add(&b);
                    at += n;
                }
            }
        });
        std::fs::remove_dir_all(&tmp).unwrap();
        let total = parts.written;
        // (Checked: as a reader reads it, from the parts.)
        let starts = parts.starts.clone();
        let piece = |(at, n): (u64, u64)| {
            let i = starts.partition_point(|&s| s <= at) - 1;
            let mut b = vec![0u8; n as usize];
            std::fs::File::open(format!("{dir}/tagix.{i}.bin")).unwrap().read_exact_at(&mut b, at - starts[i]).unwrap();
            crate::pack::unpack(&b)
        };
        let root_len = m["root"].as_u64().unwrap();
        let root = Root::read(&piece((0, root_len)), root_len).unwrap();
        let sample: Vec<(String, String, u64, Vec<u32>)> = sample.into_iter().map(|((k, v), (n, b))| (k, v, n, b)).collect();
        let bad = check(&root, root_len, &piece, &sample);
        assert!(bad.is_empty(), "tagix: {} of {} looked up aren't as indexed: {:?}", bad.len(), sample.len(), &bad[..bad.len().min(5)]);
        println!("tagix: {} values looked up, as indexed", sample.len());
        m.insert("pointers".into(), pointers.into());
        (m, total, starts.len())
    }
}

// ---- Reading ----

/// The root: the block pages', and the key pages' (each's first key), places in the file.
pub struct Root {
    pub blocks: u64,
    pub block_page: u64,
    pub block_pages: Vec<(u64, u64)>,
    /// Each block page's first block's place in the pack.
    pub page_at: Vec<u64>,
    pub key_pages: Vec<(String, u64, u64)>,
}
impl Root {
    /// From the root, unpacked, and its packed length (where the rest starts).
    pub fn read(raw: &[u8], root_len: u64) -> Result<Root, String> {
        let mut r = Reader::new(raw);
        let version = r.u()?;
        if version != VERSION {
            return Err(format!("tagix: version {version}: this reads {VERSION}"));
        }
        let (_f, blocks, block_page) = (r.u()?, r.u()?, r.u()?);
        let mut at = root_len;
        let mut block_pages = Vec::new();
        for _ in 0..blocks.div_ceil(block_page.max(1)) {
            let n = r.u()?;
            block_pages.push((at, n));
            at += n;
        }
        let mut page_at = Vec::with_capacity(block_pages.len());
        let mut prev = 0;
        for _ in 0..block_pages.len() {
            prev += r.u()?;
            page_at.push(prev);
        }
        let mut at = root_len + r.u()?;
        let mut key_pages = Vec::new();
        for _ in 0..r.u()? {
            let (f, n) = (r.str()?, r.u()?);
            key_pages.push((f, at, n));
            at += n;
        }
        Ok(Root { blocks, block_page, block_pages, page_at, key_pages })
    }
    /// The key page a key would be in.
    pub fn key_page_of(&self, key: &str) -> Option<usize> {
        let i = self.key_pages.partition_point(|p| p.0.as_str() <= key);
        i.checked_sub(1)
    }
    /// The block pages that may have blocks starting in the pack from `at` to before `end`.
    pub fn pages_between(&self, at: u64, end: u64) -> std::ops::Range<usize> {
        let first = self.page_at.partition_point(|&a| a <= at).max(1) - 1;
        let last = self.page_at.partition_point(|&a| a < end);
        first..last.max(first)
    }
    /// The block page a block is in, and its first block.
    pub fn block_page_of(&self, block: u32) -> (usize, u32) {
        let p = block as u64 / self.block_page;
        (p as usize, (p * self.block_page) as u32)
    }
}

/// A key, as its page says: where its pieces are.
#[derive(Clone, Debug)]
pub struct Key {
    pub name: String,
    pub records: u64,
    pub values: u64,
    pub stored: bool,
    pub bits: u32,
    /// Its own list's, table's, chunks', and long lists' places.
    pub own: (u64, u64),
    pub table: (u64, u64),
    pub chunks: (u64, u64),
    pub longs: (u64, u64),
}
/// A key page's keys, unpacked. (Places: from the root's end; root_len added.)
pub fn key_page(raw: &[u8], root_len: u64) -> Result<Vec<Key>, String> {
    let mut r = Reader::new(raw);
    let (mut out, mut prev): (Vec<Key>, Vec<u8>) = (Vec::new(), Vec::new());
    while !r.done() {
        let sh = r.u()? as usize;
        let rest = r.u()? as usize;
        let mut name = prev.get(..sh).ok_or("tagix: a key's start past the one before's")?.to_vec();
        name.extend_from_slice(r.bytes(rest)?);
        prev = name.clone();
        let (records, values, stored, bits, start) = (r.u()?, r.u()?, r.u()? == 1, r.u()? as u32, r.u()? + root_len);
        let lens = [r.u()?, r.u()?, r.u()?, r.u()?];
        let mut at = start;
        let mut places = [(0, 0); 4];
        for (p, n) in places.iter_mut().zip(lens) {
            *p = (at, n);
            at += n;
        }
        out.push(Key { name: String::from_utf8_lossy(&name).into_owned(), records, values, stored, bits, own: places[0], table: places[1], chunks: places[2], longs: places[3] });
    }
    Ok(out)
}
/// A list's blocks, unpacked: its count, then its gaps.
pub fn own_list(raw: &[u8]) -> Result<Vec<u32>, String> {
    let mut r = Reader::new(raw);
    let n = r.u()?;
    gaps(&mut r, n, 0)
}
fn gaps(r: &mut Reader, n: u64, from: u32) -> Result<Vec<u32>, String> {
    let mut out = Vec::with_capacity(n as usize);
    let mut b = from as u64;
    for _ in 0..n {
        b += r.u()?;
        out.push(u32::try_from(b).map_err(|_| "tagix: a block past u32")?);
    }
    Ok(out)
}
/// A chunk's first value: its folded text, or its hash.
#[derive(Clone, Debug, PartialEq)]
pub enum First {
    Text(String),
    Hash(u32),
}
/// A key's table, unpacked: each chunk's first value and place.
pub fn table(raw: &[u8], key: &Key) -> Result<Vec<(First, u64, u64)>, String> {
    let mut r = Reader::new(raw);
    let (mut out, mut at, mut h) = (Vec::new(), key.chunks.0, 0u64);
    for _ in 0..r.u()? {
        let f = if key.stored {
            First::Text(r.str()?)
        } else {
            h += r.u()?;
            First::Hash(h as u32)
        };
        let n = r.u()?;
        out.push((f, at, n));
        at += n;
    }
    Ok(out)
}
/// The chunks a value's folded form may be in: by the table, the last starting at or before it,
/// and (stored) those after starting at it too.
pub fn chunks_for(table: &[(First, u64, u64)], key: &Key, value: &str) -> Vec<usize> {
    let f = fold(value);
    let h = hash(value, key.bits);
    let le = |x: &First| match x {
        First::Text(t) => t.as_str() <= f.as_str(),
        First::Hash(x) => *x <= h,
    };
    let i = table.partition_point(|t| le(&t.0));
    let Some(start) = i.checked_sub(1) else { return Vec::new() };
    let mut out = vec![start];
    // (A folded group starts a chunk, never crosses one, so this is for a table's first ties.)
    out.extend((start + 1..table.len()).take_while(|&j| table[j].0 == First::Text(f.clone())));
    out
}
/// A value of a key, as its chunk has it: its own text (stored) or hash, records, and list.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub text: Option<String>,
    pub hash: u32,
    pub records: u64,
    pub list: List,
    /// (Hashed) the spellings of the values it's of; stored, 1.
    pub spellings: u64,
    /// (Hashed) those it keeps: of a value in many blocks.
    pub kept: Vec<String>,
}
#[derive(Clone, Debug, PartialEq)]
pub enum List {
    Blocks(Vec<u32>),
    /// Its runs' table's place in the key's long lists: from its start, and its length.
    Long(u64, u64),
}
/// A chunk's values, unpacked; `first`: its table's first value.
pub fn chunk(raw: &[u8], key: &Key, first: &First) -> Result<Vec<Entry>, String> {
    let mut r = Reader::new(raw);
    let (mut out, mut prev): (Vec<Entry>, Vec<u8>) = (Vec::new(), Vec::new());
    let mut h = match first { First::Hash(h) => *h as u64, First::Text(_) => 0 };
    while !r.done() {
        let (text, hash) = if key.stored {
            let sh = r.u()? as usize;
            let rest = r.u()? as usize;
            let mut t = prev.get(..sh).ok_or("tagix: a value's start past the one before's")?.to_vec();
            t.extend_from_slice(r.bytes(rest)?);
            prev = t.clone();
            (Some(String::from_utf8_lossy(&t).into_owned()), 0)
        } else {
            h += r.u()?;
            (None, h as u32)
        };
        let head = r.u()?;
        let (n, spellings, kept) = if key.stored {
            (head >> 2, 1, Vec::new())
        } else if head & 4 != 0 {
            let k = r.u()?;
            let kept = (0..r.u()?).map(|_| { let n = r.u()? as usize; Ok(String::from_utf8_lossy(r.bytes(n)?).into_owned()) }).collect::<Result<_, String>>()?;
            (head >> 3, k, kept)
        } else {
            (head >> 3, 1, Vec::new())
        };
        let given = if head & 1 == 0 { Some(r.u()?) } else { None };
        let list = if head & 2 == 0 { List::Blocks(gaps(&mut r, n, 0)?) } else { List::Long(n, r.u()?) };
        let records = match (given, &list) {
            (Some(x), _) => x,
            (None, List::Blocks(b)) => b.len() as u64,
            (None, List::Long(..)) => return Err("tagix: a long list's records unsaid".into()),
        };
        out.push(Entry { text, hash, records, list, spellings, kept });
    }
    Ok(out)
}
/// The entries of a chunk that a value may be: stored, those that fold the same; hashed, its hash's.
pub fn matching<'a>(entries: &'a [Entry], key: &Key, value: &str) -> Vec<&'a Entry> {
    if key.stored {
        let f = fold(value);
        entries.iter().filter(|e| e.text.as_deref().is_some_and(|t| fold(t) == f)).collect()
    } else {
        let h = hash(value, key.bits);
        entries.iter().filter(|e| e.hash == h).collect()
    }
}
/// A long list's runs' table, unpacked: each run's first block and place (from `at`, where the
/// table ends).
pub fn runs(raw: &[u8], at: u64) -> Result<Vec<(u32, u64, u64)>, String> {
    let mut r = Reader::new(raw);
    let (mut out, mut first, mut at) = (Vec::new(), 0u64, at);
    for _ in 0..r.u()? {
        first += r.u()?;
        let n = r.u()?;
        out.push((first as u32, at, n));
        at += n;
    }
    Ok(out)
}
/// A run's blocks, unpacked, from its first.
pub fn run_blocks(raw: &[u8], first: u32) -> Result<Vec<u32>, String> {
    let mut r = Reader::new(raw);
    let n = r.u()?;
    let mut out = vec![first];
    out.extend(gaps(&mut r, n.saturating_sub(1), first)?);
    Ok(out)
}
/// A block page's blocks, unpacked.
pub fn block_page(raw: &[u8]) -> Result<Vec<BlockAt>, String> {
    let mut r = Reader::new(raw);
    let (mut out, mut end, mut tile) = (Vec::new(), 0, 0);
    while !r.done() {
        let at = end + r.u()?;
        let len = r.u()?;
        tile += r.u()?;
        let part = r.u()?;
        out.push(BlockAt { at, len, tile, part });
        end = at + len;
    }
    Ok(out)
}

/// A value's entries (those it may be): each's own text (stored), records, and blocks; read with
/// `piece`, a piece's bytes unpacked by its place.
pub fn lookup(root: &Root, root_len: u64, piece: &dyn Fn((u64, u64)) -> Vec<u8>, k: &str, v: &str) -> Result<Vec<(Option<String>, u64, Vec<u32>)>, String> {
    let Some(p) = root.key_page_of(k) else { return Ok(Vec::new()) };
    let p = &root.key_pages[p];
    let Some(key) = key_page(&piece((p.1, p.2)), root_len)?.into_iter().find(|x| x.name == k) else { return Ok(Vec::new()) };
    let t = table(&piece(key.table), &key)?;
    let mut out = Vec::new();
    for c in chunks_for(&t, &key, v) {
        let es = chunk(&piece((t[c].1, t[c].2)), &key, &t[c].0)?;
        for e in matching(&es, &key, v) {
            let blocks = match &e.list {
                List::Blocks(b) => b.clone(),
                List::Long(at, n) => {
                    let at = key.longs.0 + at;
                    let mut all = Vec::new();
                    for (f, a, n) in runs(&piece((at, *n)), at + n)? {
                        all.extend(run_blocks(&piece((a, n)), f)?);
                    }
                    all
                }
            };
            out.push((e.text.clone(), e.records, blocks));
        }
    }
    Ok(out)
}

#[cfg(all(test, not(feature = "one-query")))]
mod tests {
    use super::*;

    /// An index, read as the reader would, from its parts as one.
    struct Got {
        file: Vec<u8>,
        root: Root,
        root_len: u64,
    }
    impl Got {
        fn of(b: Builder, part_max: usize) -> Got {
            let (parts, m) = b.encode(part_max);
            let file: Vec<u8> = parts.concat();
            let root_len = m["root"].as_u64().unwrap();
            let root = Root::read(&crate::pack::unpack(&file[..root_len as usize]), root_len).unwrap();
            Got { file, root, root_len }
        }
        fn piece(&self, (at, n): (u64, u64)) -> Vec<u8> {
            crate::pack::unpack(&self.file[at as usize..(at + n) as usize])
        }
        fn key(&self, name: &str) -> Option<Key> {
            let p = &self.root.key_pages[self.root.key_page_of(name)?];
            key_page(&self.piece((p.1, p.2)), self.root_len).unwrap().into_iter().find(|k| k.name == name)
        }
        fn lookup(&self, k: &str, v: &str) -> Vec<(Option<String>, u64, Vec<u32>)> {
            lookup(&self.root, self.root_len, &|p| self.piece(p), k, v).unwrap()
        }
    }
    fn small() -> Sizes {
        Sizes { stored_max: 4, chunk: 64, long: 8, run: 3, key_page: 48, block_page: 5, spelt: 2 }
    }
    fn built() -> Builder {
        let mut b = Builder::new(small());
        // (Each tag as it's added, to add again for its spellings, as run's second reading.)
        let mut said: Vec<(String, String)> = Vec::new();
        let mut tag = |b: &mut Builder, n: u32, k: &str, v: &str, r: u32| { b.tag(n, k, v, r); said.push((k.into(), v.into())); };
        for i in 0..40u64 {
            let n = b.block(BlockAt { at: i * 100 + 7, len: 90 + i, tile: i / 3, part: i % 3 });
            tag(&mut b, n, "museum", if i % 2 == 0 { "history" } else { "art" }, 1);
            tag(&mut b, n, "name", &format!("Place {i}"), 1);
            tag(&mut b, n, "maxspeed", "50", 2);
            // (Hashed from its fifth value on, and one value in every block: a long list.)
            tag(&mut b, n, "ref", if i < 30 { "A1" } else { "B" }, 1);
            if i % 10 == 0 {
                tag(&mut b, n, "ref", &format!("R{i}"), 1);
            }
            if i == 17 {
                tag(&mut b, n, "name", "Otter lake", 1);
                tag(&mut b, n, "museum", "History", 1);
            }
            if i == 30 {
                tag(&mut b, n, "name", "Otter  Lake", 1);
            }
            for k in 0..30 {
                tag(&mut b, n, &format!("key{k:02}"), "x", 1);
            }
        }
        if b.to_spell() {
            for (k, v) in &said {
                b.spell(k, v);
            }
        }
        b
    }

    #[test]
    fn murmur3_is_tagindex_s() {
        for s in ["", "a", "ab", "abc", "abcd", "Hello, world!", "Otter Lake"] {
            for seed in [0, 1, 0x9747_b28c] {
                assert_eq!(murmur3(s.as_bytes(), seed), crate::tagindex::murmur3(s.as_bytes(), seed), "{s}");
            }
        }
    }

    #[test]
    fn a_value_folds_its_case_and_spaces() {
        assert_eq!(fold("  Otter   LAKE "), "otter lake");
        assert_eq!(fold("Straße"), "straße");
        assert_eq!(fold("ÉCOLE"), "école");
        assert_eq!(hash("Otter Lake", 20), hash("otter  lake", 20));
    }

    #[test]
    fn stored_values_are_found_exactly_and_folded() {
        let g = Got::of(built(), 1 << 20);
        let k = g.key("museum").unwrap();
        assert!(k.stored && k.values == 3 && k.records == 41);
        let got = g.lookup("museum", "HISTORY");
        let texts: Vec<_> = got.iter().map(|x| x.0.clone().unwrap()).collect();
        assert_eq!(texts, ["History", "history"]);
        assert_eq!(got[0].2, [17]);
        assert_eq!(got[1].2, (0..40).step_by(2).collect::<Vec<u32>>());
        assert_eq!(g.lookup("museum", "art")[0].2.len(), 20);
        assert!(g.lookup("museum", "science").is_empty());
    }

    #[test]
    fn hashed_values_share_a_list_when_they_fold_the_same() {
        let g = Got::of(built(), 1 << 20);
        let k = g.key("name").unwrap();
        assert!(!k.stored && k.values == 42);
        let got = g.lookup("name", "otter lake");
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].1, &got[0].2[..]), (2, &[17, 30][..]));
        assert_eq!(g.lookup("name", "Place 23")[0].2, [23]);
        // (Its spellings: Otter lake, Otter  Lake; Place 23's, one.)
        let spellings = |v: &str| {
            let t = table(&g.piece(k.table), &k).unwrap();
            chunks_for(&t, &k, v).into_iter().flat_map(|c| chunk(&g.piece((t[c].1, t[c].2)), &k, &t[c].0).unwrap()).filter(|e| e.hash == hash(v, k.bits)).map(|e| e.spellings).collect::<Vec<_>>()
        };
        assert_eq!(spellings("otter lake"), [2]);
        assert_eq!(spellings("Place 23"), [1]);
    }

    #[test]
    fn a_hashed_value_in_many_blocks_keeps_its_spelling() {
        let g = Got::of(built(), 1 << 20);
        let k = g.key("ref").unwrap();
        let entry = |v: &str| {
            let t = table(&g.piece(k.table), &k).unwrap();
            chunks_for(&t, &k, v).into_iter().flat_map(|c| chunk(&g.piece((t[c].1, t[c].2)), &k, &t[c].0).unwrap()).find(|e| e.hash == hash(v, k.bits)).unwrap()
        };
        assert_eq!((entry("a1").spellings, entry("a1").kept), (1, vec!["A1".to_string()]));
        assert_eq!(entry("b").kept, ["B"]);
        // (In one block: not kept.)
        assert!(entry("r20").kept.is_empty());
    }

    #[test]
    fn a_key_hashed_once_it_has_more_values_keeps_what_it_had() {
        let g = Got::of(built(), 1 << 20);
        let k = g.key("ref").unwrap();
        assert!(!k.stored && k.values == 6 && k.records == 44);
        let got = g.lookup("ref", "a1");
        assert_eq!((got[0].1, &got[0].2), (30, &(0..30).collect::<Vec<u32>>()));
        assert_eq!(g.lookup("ref", "R20")[0].2, [20]);
        assert_eq!(g.lookup("ref", "B")[0].2, (30..40).collect::<Vec<u32>>());
    }

    #[test]
    fn a_long_list_is_read_by_its_runs() {
        let g = Got::of(built(), 1 << 20);
        let got = g.lookup("maxspeed", "50");
        assert_eq!(got[0].1, 80);
        assert_eq!(got[0].2, (0..40).collect::<Vec<u32>>());
    }

    #[test]
    fn a_key_s_own_list_and_its_blocks_places() {
        let g = Got::of(built(), 1 << 20);
        let k = g.key("key07").unwrap();
        assert_eq!(own_list(&g.piece(k.own)).unwrap(), (0..40).collect::<Vec<u32>>());
        assert!(g.key("nokey").is_none() && g.key("aaa").is_none());
        assert_eq!(g.root.blocks, 40);
        let (p, first) = g.root.block_page_of(23);
        let page = block_page(&g.piece(g.root.block_pages[p])).unwrap();
        assert_eq!(page[(23 - first) as usize], BlockAt { at: 2307, len: 113, tile: 7, part: 2 });
        // (Blocks i start at 100 i + 7, five a page.)
        assert_eq!(g.root.page_at, [7, 507, 1007, 1507, 2007, 2507, 3007, 3507]);
        assert_eq!(g.root.pages_between(2307, 2400), 4..5);
        assert_eq!(g.root.pages_between(2000, 2600), 3..6);
        assert_eq!(g.root.pages_between(0, 5), 0..0);
    }

    #[test]
    fn in_parts_the_same() {
        let (parts, m) = built().encode(200);
        assert!(parts.len() > 3);
        let starts: Vec<u64> = m["parts"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()).collect();
        let mut at = 0;
        for (p, s) in parts.iter().zip(&starts) {
            assert_eq!(at, *s);
            at += p.len() as u64;
        }
        let one = Got::of(built(), 200);
        assert_eq!(one.lookup("name", "Otter Lake")[0].2, [17, 30]);
    }
}
