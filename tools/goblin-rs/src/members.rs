//! members.N.bin (#1316): where each relation's members are, so a query that joins to them
//! asks for their blocks straight away, and not the id indexes (relindex.rs) first, a few
//! reads for each: tools/sql-rs/src/memberat.rs reads it. themed writes it.
//!
//! The file: its root, packed, then its blocks, each packed, as relations.bin's, of BLOCK
//! relations each: those with a member in the packs, in id order. A block, varints:
//!   the lengths of its first two parts, in bytes; then its parts:
//!   1. each relation: its id's gap from the one before (the first's from the block's first
//!      id: 0), its places' count, and if that's over 1, how many of its members are in one.
//!   2. each relation's places, in order: each its tile's code * 8 + its theme (as
//!      relindex.rs's), as its gap from the place before's (the first's from 0), then its
//!      block in that theme (+ 1, as relindex.rs's), as its gap if the tile and theme are the
//!      place before's.
//!   3. of a relation of more than one place, each member in one, in the relation's order: its
//!      place among them, as its difference from the member before's (the first's from 0),
//!      zigzag, * 2; + 1 if members before it are in none, and then how many.
//! (Of one place, which members are in it isn't said: its block says.)
//! index.json: "members": { parts, root (its length), count, blocks }, in parts as relations.bin's.
//!
//! Made as the id indexes are: who wants which member goes to the same spilled files as the
//! members' own ids (relindex.rs Spill), so a file read back has both, and what's found goes to
//! files by relation (Places), each then put in order.

use crate::relindex::put;
use rayon::prelude::*;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::io::{BufWriter, Write};
use std::sync::Mutex;

/// Relations a block.
pub const BLOCK: usize = 2048;
/// A relation's id's bits below its file's number: the planet's in some 160 files.
const BITS: u32 = 17;

/// Who wants a member: its type and id, the relation's id, and the member's place in it.
pub type Want = (u8, i64, u32, u32);
/// The same, of one type.
pub type Of = (i64, u32, u32);

/// A tile's relations' members, by type and id.
pub fn wants(records: &[crate::codec::Rec]) -> Vec<Want> {
    let mut out: Vec<Want> = Vec::new();
    for r in records.iter().filter(|r| r.t == 2) {
        let id = u32::try_from(r.id).expect("members: a relation's id");
        out.extend(r.m.iter().flatten().zip(0..).map(|(m, i)| (m.0, m.1, id, i)));
    }
    out.sort_unstable();
    out
}

fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

/// A run of them, of one type, in id order, for a spilled file; and read back (their count read).
pub fn put_run(out: &mut Vec<u8>, run: &[Want]) {
    let (mut id, mut rel) = (0i64, 0i64);
    for w in run {
        put(out, (w.1 - id) as u64);
        put(out, zigzag(w.2 as i64 - rel));
        put(out, w.3 as u64);
        (id, rel) = (w.1, w.2 as i64);
    }
}
pub fn read_run(r: &mut crate::bytes::ByteReader, count: u64, out: &mut Vec<Of>) {
    let (mut id, mut rel) = (0i64, 0i64);
    for _ in 0..count {
        id += r.varint() as i64;
        let v = r.varint();
        rel += (v >> 1) as i64 ^ -((v & 1) as i64);
        out.push((id, rel as u32, r.varint() as u32));
    }
}

/// The members found, spilled by relation.
pub struct Places {
    dir: String,
    files: Mutex<BTreeMap<u32, BufWriter<std::fs::File>>>,
}
/// (A relation, a member's place in it, where that is: code * 8 + theme, block.)
type Placed = (u32, u32, u64, u32);
impl Places {
    pub fn new(dir: &str) -> Places {
        let _ = std::fs::remove_dir_all(dir);
        std::fs::create_dir_all(dir).unwrap();
        Places { dir: dir.into(), files: Default::default() }
    }
    /// Those wanted of these ids, each once, in order: (id, code * 8 + theme, block).
    pub fn find(&self, mut wants: Vec<Of>, at: &[(i64, u64, u32)]) {
        // (A relation in several tiles is the same in each.)
        wants.par_sort_unstable();
        wants.dedup();
        let mut out: BTreeMap<u32, Vec<u8>> = BTreeMap::new();
        let mut i = 0;
        for (id, rel, nth) in wants {
            while at.get(i).is_some_and(|a| a.0 < id) {
                i += 1;
            }
            let Some(a) = at.get(i).filter(|a| a.0 == id) else { continue };
            let o = out.entry(rel >> BITS).or_default();
            put(o, rel as u64);
            put(o, nth as u64);
            put(o, a.1);
            put(o, a.2 as u64);
        }
        let mut files = self.files.lock().unwrap();
        for (b, o) in out {
            files.entry(b).or_insert_with(|| BufWriter::new(std::fs::File::create(format!("{}/{b}", self.dir)).unwrap())).write_all(&o).unwrap();
        }
    }
    /// members.N.bin into `out`: what index.json says of them, and their size.
    pub fn write(self, block: usize, out: &str, part_max: usize) -> (Map<String, Value>, u64) {
        let Places { dir, files } = self;
        let mut of = Vec::new();
        for (b, mut w) in files.into_inner().unwrap() {
            w.flush().unwrap();
            of.push(b);
        }
        let mut blocks: Vec<(u32, Vec<u8>)> = Vec::new();
        let mut count = 0;
        for some in of.chunks(rayon::current_num_threads()) {
            let done: Vec<(usize, Vec<(u32, Vec<u8>)>)> = some.par_iter().map(|b| {
                let mut v = {
                    let bytes = std::fs::read(format!("{dir}/{b}")).unwrap();
                    std::fs::remove_file(format!("{dir}/{b}")).unwrap();
                    let mut v: Vec<Placed> = Vec::new();
                    let mut r = crate::bytes::ByteReader::new(&bytes, 0);
                    while r.p < bytes.len() {
                        v.push((r.varint() as u32, r.varint() as u32, r.varint(), r.varint() as u32));
                    }
                    v
                };
                v.sort_unstable();
                let rels: Vec<&[Placed]> = v.chunk_by(|a, b| a.0 == b.0).collect();
                (rels.len(), rels.par_chunks(block).map(|c| (c[0][0].0, crate::pack::pack(&encode(c)))).collect())
            }).collect();
            for (n, b) in done {
                count += n;
                blocks.extend(b);
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
        let mut root = Vec::new();
        put(&mut root, blocks.len() as u64);
        let mut last = 0;
        for (first, b) in &blocks {
            put(&mut root, (first - last) as u64);
            put(&mut root, b.len() as u64);
            last = *first;
        }
        let root = crate::pack::pack(&root);
        let mut parts = crate::relindex::Parts::new(out, "members", part_max);
        parts.add(&root);
        blocks.iter().for_each(|b| parts.add(&b.1));
        let (starts, size) = parts.finish();
        let mut m = Map::new();
        m.insert("root".into(), root.len().into());
        m.insert("count".into(), count.into());
        m.insert("blocks".into(), blocks.len().into());
        m.insert("parts".into(), starts.into());
        (m, size)
    }
}

/// A block's bytes, before packing: of these relations, each its members found, in order.
fn encode(rels: &[&[Placed]]) -> Vec<u8> {
    let (mut heads, mut places, mut members) = (Vec::new(), Vec::new(), Vec::new());
    let mut last = rels[0][0].0;
    for r in rels {
        let mut at: Vec<(u64, u32)> = r.iter().map(|m| (m.2, m.3)).collect();
        at.sort_unstable();
        at.dedup();
        put(&mut heads, (r[0].0 - last) as u64);
        put(&mut heads, at.len() as u64);
        last = r[0].0;
        let mut was = (0, 0);
        for &(tile, block) in &at {
            put(&mut places, tile - was.0);
            put(&mut places, if tile == was.0 { block - was.1 } else { block } as u64);
            was = (tile, block);
        }
        if at.len() > 1 {
            put(&mut heads, r.len() as u64);
            let (mut next, mut was) = (0, 0);
            for m in r.iter() {
                let i = at.binary_search(&(m.2, m.3)).unwrap() as i64;
                put(&mut members, zigzag(i - was) * 2 + (m.1 != next) as u64);
                if m.1 != next {
                    put(&mut members, (m.1 - next) as u64);
                }
                (next, was) = (m.1 + 1, i);
            }
        }
    }
    let mut out = Vec::with_capacity(heads.len() + places.len() + members.len() + 10);
    put(&mut out, heads.len() as u64);
    put(&mut out, places.len() as u64);
    out.extend(heads);
    out.extend(places);
    out.extend(members);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // (tools/sql-rs/src/memberat.rs reads these same bytes.)
    #[test]
    fn a_blocks_bytes() {
        let a: &[Placed] = &[(70, 0, 900, 4), (70, 1, 900, 2), (70, 4, 1700, 1), (70, 5, 900, 2)];
        let b: &[Placed] = &[(73, 1, 900, 2), (73, 2, 900, 2)];
        assert_eq!(encode(&[a, b]), [5, 11, 0, 3, 4, 3, 1, 132, 7, 2, 0, 2, 160, 6, 1, 132, 7, 2, 4, 2, 9, 2, 6]);
    }

    #[test]
    fn found_by_relation() {
        let dir = std::env::temp_dir().join(format!("members-test-{}", std::process::id()));
        let d = dir.to_str().unwrap();
        let p = Places::new(&format!("{d}/tmp"));
        let mut run = Vec::new();
        // (Relation 9's members: 5, one there's none of, 7; in two tiles, so twice.)
        let wants: Vec<Want> = vec![(1, 5, 9, 0), (1, 5, 300_000, 2), (1, 6, 9, 1), (1, 7, 9, 2)];
        put_run(&mut run, &wants);
        let mut of = Vec::new();
        for _ in 0..2 {
            read_run(&mut crate::bytes::ByteReader::new(&run, 0), 4, &mut of);
        }
        assert_eq!(of[..4], [(5, 9, 0), (5, 300_000, 2), (6, 9, 1), (7, 9, 2)]);
        p.find(of, &[(4, 1, 1), (5, 80, 1), (7, 88, 3), (8, 1, 1)]);
        let (m, size) = p.write(BLOCK, d, 1);
        assert_eq!((m["count"].as_u64(), m["blocks"].as_u64()), (Some(2), Some(2)));
        assert_eq!(m["parts"].as_array().unwrap().len(), 3);
        let part = |i: u32| std::fs::read(format!("{d}/members.{i}.bin")).unwrap();
        assert_eq!((0..3).map(|i| part(i).len() as u64).sum::<u64>(), size);
        assert_eq!(crate::pack::unpack(&part(1)), encode(&[&[(9, 0, 80, 1), (9, 2, 88, 3)]]));
        assert_eq!(crate::pack::unpack(&part(2)), encode(&[&[(300_000, 2, 80, 1)]]));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
