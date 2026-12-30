//! relations.bin (#685): the tile each relation is in, by its id, so the reader finds one
//! anywhere on the planet with neither a tag nor a box: tools/sql-rs/src/ids.rs reads it.
//! themed writes it, from the relations its tiles hold.
//!
//! A relation is in a tile, its zoom, column and row, as one number, its code:
//! zoom + 16 * (column + 2^zoom * row). (Not the tile's place in the index's list: in
//! pieces (#506), that isn't known without reading them.) Where it's in several (GeoDesk
//! keeps one across tiles in each, the same), the deepest's (the smallest to read), else
//! the first's. And its theme (themes.rs theme_of), so only that theme of the tile is read.
//!
//! The file: its root, packed, then its blocks, each packed, one after another.
//!   root: the count of blocks; then each block's first id (as its gap from the one
//!   before's; the first's from 0) and its length in the file.
//!   block: its relations', in id order: each its id's gap from the one before (the
//!   first's from the block's first id: 0), then its tile's code * 8 + its theme, then
//!   its block in that theme (themed's BLOCK, #724: its place + 1; 0, a theme not in
//!   blocks), so a lookup reads that block, not the theme's every one.
//! Every number a varint (7 bits a byte, low first; the top bit: more).
//! index.json says where: "relations": { parts, root (its length), count, blocks, block:
//! true }. (Without block, an older build's: two numbers a relation, no block.)
//! In parts (#743's, as tags.bin's), relations.0.bin, relations.1.bin…, of at most themed's PART_MAX
//! (Parts), cut between pieces (the root, each page, each block): `parts`, each one's
//! start, its offsets above in the parts as one. (Before: one file, `file`. Cloudflare
//! keeps no file over 512 MB, and sent the planet's ways.bin, 1 GB, whole for a range.)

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

/// (zoom, column, row) of a code.
#[cfg(test)]
pub fn uncode(c: u64) -> (u32, i64, i64) {
    let zoom = (c % 16) as u32;
    let n = c / 16;
    (zoom, (n % (1u64 << zoom)) as i64, (n >> zoom) as i64)
}

/// Each once: in id order, its deepest tile's, else its first.
pub fn once(rels: &mut Vec<(i64, u64, u32)>) {
    // (Stable.)
    { use rayon::prelude::*; rels.par_sort_by(|a, b| a.0.cmp(&b.0).then((b.1 / 8 % 16).cmp(&(a.1 / 8 % 16)))); }
    rels.dedup_by_key(|r| r.0);
}

/// The root's and the blocks' bytes, before packing, for these (id, code * 8 + theme, block)s:
/// in any order, a relation maybe in several tiles. And how many relations.
pub fn raw(mut rels: Vec<(i64, u64, u32)>, block: usize) -> (Vec<u8>, Vec<Vec<u8>>, usize) {
    once(&mut rels);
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

/// Pieces into parts, DIR/STEM.0.bin, STEM.1.bin…, each at most `max` bytes (a piece bigger
/// than that, a part of its own), a piece in one part; and each part's start, the pieces'
/// offsets as one file. Removes STEM.bin and every STEM.N.bin there first, an earlier build's.
pub struct Parts {
    dir: String,
    stem: String,
    max: usize,
    w: Option<std::io::BufWriter<std::fs::File>>,
    len: usize,
    at: u64,
    pub starts: Vec<u64>,
}
impl Parts {
    pub fn new(dir: &str, stem: &str, max: usize) -> Parts {
        let _ = std::fs::remove_file(format!("{dir}/{stem}.bin"));
        for i in 0.. {
            if std::fs::remove_file(format!("{dir}/{stem}.{i}.bin")).is_err() {
                break;
            }
        }
        Parts { dir: dir.into(), stem: stem.into(), max, w: None, len: 0, at: 0, starts: Vec::new() }
    }
    pub fn add(&mut self, piece: &[u8]) {
        use std::io::Write;
        if self.w.is_none() || (self.len > 0 && self.len + piece.len() > self.max) {
            if let Some(mut w) = self.w.take() {
                w.flush().unwrap();
            }
            let i = self.starts.len();
            self.w = Some(std::io::BufWriter::new(std::fs::File::create(format!("{}/{}.{i}.bin", self.dir, self.stem)).unwrap()));
            self.starts.push(self.at);
            self.len = 0;
        }
        self.w.as_mut().unwrap().write_all(piece).unwrap();
        self.len += piece.len();
        self.at += piece.len() as u64;
    }
    /// Each part's start; its size in all.
    pub fn finish(mut self) -> (Vec<u64>, u64) {
        use std::io::Write;
        if let Some(mut w) = self.w.take() {
            w.flush().unwrap();
        }
        (self.starts, self.at)
    }
}

/// Its pieces' bytes, in order (the root, then each block), and what index.json says of it
/// but its parts (raw's rels).
pub fn encode(rels: Vec<(i64, u64, u32)>, block: usize) -> (Vec<Vec<u8>>, Map<String, Value>) {
    let (first_gaps, raw_blocks, count) = raw(rels, block);
    let blocks: Vec<Vec<u8>> = { use rayon::prelude::*; raw_blocks.par_iter().map(|b| crate::pack::pack(b)).collect() };
    // (The root: the count, then each block's first id's gap and its length, packed.)
    let gaps = varints(&first_gaps);
    let mut root = Vec::new();
    put(&mut root, gaps[0]);
    for (g, b) in gaps[1..].iter().zip(&blocks) {
        put(&mut root, *g);
        put(&mut root, b.len() as u64);
    }
    let root = crate::pack::pack(&root);
    let mut m = Map::new();
    m.insert("root".into(), root.len().into());
    m.insert("count".into(), count.into());
    m.insert("blocks".into(), blocks.len().into());
    m.insert("block".into(), true.into());
    let mut pieces = vec![root];
    pieces.extend(blocks);
    (pieces, m)
}

/// relations.N.bin into `dir`: what index.json says of them, and their size.
pub fn write(rels: Vec<(i64, u64, u32)>, block: usize, dir: &str, part_max: usize) -> (Map<String, Value>, u64) {
    let (pieces, mut m) = encode(rels, block);
    let mut parts = Parts::new(dir, "relations", part_max);
    for p in &pieces {
        parts.add(p);
    }
    let (starts, size) = parts.finish();
    m.insert("parts".into(), starts.into());
    (m, size)
}

// ---------- ways.bin and nodes.bin (#798) ----------
// Every way and node in the packs, by its id, as relations.bin's relations: each its id's
// gap, its tile's code * 8 + its theme, then its block in that theme (its place + 1; 0, a
// theme not in blocks), or, poi's, its piece (its place + 1). IDS_BLOCK of them a block.
// Too many for one root (the planet's ways: ~130k blocks, a root of ~600 kB), so two
// levels: a top, then pages, each a root as relations.bin's of PAGE_BLOCKS blocks.
//   file: top, packed; its pages, each packed; then the blocks, each packed.
//   top: the count of pages; then each page's first id (its gap from the one before's;
//   the first's from 0), its length in the file, and its blocks' bytes together.
//   page: as relations.bin's root: the count of its blocks, then each one's first id (its
//   gap from the one before's, the first's from 0) and its length. Its blocks follow those
//   of the pages before it, after every page.
// index.json: "ways", "nodes": { parts, top (its length), pages, count, blocks, block: true }.
// In parts as relations.bin's: ways.N.bin, nodes.N.bin, cut between the top, each page and
// each block.
// Too many to hold while the tiles are written (the planet's ~1.5 billion): spilled to
// files by id (Spill), each read and sorted in turn. In a file, a tile's ids as a run: its
// code * 2 and their count, then each by id, its gap from the one before (the first's from 0),
// and its block * 8 + its theme: a few bytes an id, not the tile's code each. And those of them
// a tile's relations have as members, a run too: 1, their count, then each (members.rs).
pub const IDS_BLOCK: usize = 8192;
pub const PAGE_BLOCKS: usize = 1024;
/// `goblin-rs cutids CUT`: a region's cut's relations.N.bin, ways.N.bin and nodes.N.bin
/// (tools/furfle), as a build's, of its own tiles' records: CUT/ids.in.json lists the
/// tiles, [zoom, column, row, where its first theme starts in the pack, [each theme's parts'
/// lengths]]. CUT/ids.json: what index.json says of them. And its tiles' metadata, if the build
/// has it (cutmeta.rs).
pub fn cut_run(dir: &str) {
    use rayon::prelude::*;
    type Tile = (u32, i64, i64, u64, Vec<Vec<u64>>);
    let json = |f: &str| std::fs::read(format!("{dir}/{f}")).unwrap_or_else(|e| panic!("{dir}/{f}: {e}"));
    let index: Value = serde_json::from_slice(&json("index.json")).unwrap();
    let tiles: Vec<Tile> = serde_json::from_slice(&json("ids.in.json")).unwrap();
    let pack = crate::packparts::PackParts::of_index(dir, &index).expect("cutids: a packed sidecar only");
    let part_max = std::env::var("PART_MAX").ok().and_then(|v| v.parse().ok()).unwrap_or(4_000_000);
    let mut rels: Vec<(i64, u64, u32)> = Vec::new();
    let mut spills = [Spill::new(&format!("{dir}/nodes.tmp"), NODE_BITS), Spill::new(&format!("{dir}/ways.tmp"), WAY_BITS)];
    let mut edits = crate::cutmeta::Tiles::open(dir);
    // (Some tiles at a time, their parts on every core: ids alone are kept of them.)
    for (c, some) in tiles.chunks(64).enumerate() {
        let parts: Vec<(usize, u8, u32, u64, u64)> = some.iter().enumerate().flat_map(|(i, t)| {
            let mut at = t.3;
            let mut out = Vec::new();
            for (th, ps) in t.4.iter().enumerate() {
                for (j, &n) in ps.iter().enumerate() {
                    if n > 0 {
                        out.push((i, th as u8, if ps.len() > 1 { j as u32 + 1 } else { 0 }, at, n));
                    }
                    at += n;
                }
            }
            out
        }).collect();
        let (got, kept): (Vec<Vec<(u8, i64)>>, Vec<crate::trim::Kept>) = parts.par_iter().map(|&(_, _, _, at, n)| {
            let b = pack.read(at, n);
            (crate::tiledec::decode_as(&crate::pack::unpack(&b), &|_, _| true, false).recs.iter().map(|r| (r.t, r.id)).collect(), crate::trim::kept(&b))
        }).unzip();
        // (Their metadata, #1263: a tile's parts are next to each other here, in its order.)
        if let Some(e) = &mut edits {
            let mut at = 0;
            let of: Vec<_> = some.iter().enumerate().map(|(i, t)| {
                let from = at;
                at += parts[from..].iter().take_while(|p| p.0 == i).count();
                (c * 64 + i, &t.4, &got[from..at], &kept[from..at])
            }).collect();
            e.add(&of);
        }
        let mut ids: Vec<[Vec<(i64, u8, u32)>; 2]> = vec![Default::default(); some.len()];
        for (&(i, th, part, ..), recs) in parts.iter().zip(&got) {
            for &(t, id) in recs {
                match t {
                    2 => rels.push((id, code(some[i].0, some[i].1, some[i].2) * 8 + th as u64, part)),
                    _ => ids[i][t as usize].push((id, th, part)),
                }
            }
        }
        for (t, ids) in some.iter().zip(&ids) {
            for (s, ids) in spills.iter_mut().zip(ids) {
                s.tile(code(t.0, t.1, t.2), ids);
            }
        }
    }
    let mut out = Map::new();
    let (m, mut size) = write(rels, BLOCK, dir, part_max);
    out.insert("relations".into(), Value::Object(m));
    for (s, name) in spills.into_iter().zip(["nodes", "ways"]) {
        let (m, n) = s.encode(IDS_BLOCK, PAGE_BLOCKS, dir, name, part_max, None);
        size += n;
        out.insert(name.into(), Value::Object(m));
    }
    if let Some(e) = edits {
        out.insert("meta".into(), e.finish());
    }
    println!("cutids: {} tiles, {:.2} MB", tiles.len(), size as f64 / 1e6);
    std::fs::write(format!("{dir}/ids.json"), Value::Object(out).to_string()).unwrap();
}

/// An id's bits below its file's number: the planet's nodes in some 200 files, its ways,
/// nearly every id of them, in some 350 (of up to 4 million each).
pub const NODE_BITS: u32 = 26;
pub const WAY_BITS: u32 = 22;

/// (id, code * 8 + theme, block)s, spilled to files by id (`bits` of it a file), a
/// tile's as a run in each.
pub struct Spill {
    dir: String,
    bits: u32,
    files: std::collections::BTreeMap<u64, std::io::BufWriter<std::fs::File>>,
    /// Bytes written, for the build's log.
    pub bytes: u64,
}
impl Spill {
    pub fn new(dir: &str, bits: u32) -> Spill {
        let _ = std::fs::remove_dir_all(dir);
        std::fs::create_dir_all(dir).unwrap();
        Spill { dir: dir.into(), bits, files: Default::default(), bytes: 0 }
    }
    /// A tile's (id, theme, block)s, its code `code`: a run in each file its ids are in.
    pub fn tile(&mut self, code: u64, ids: &[(i64, u8, u32)]) {
        let mut ids: Vec<(i64, u8, u32)> = ids.to_vec();
        ids.sort_unstable_by_key(|r| r.0);
        let bits = self.bits;
        for run in ids.chunk_by(|a, b| a.0 >> bits == b.0 >> bits) {
            assert!(run[0].0 >= 0, "ids index: id {}", run[0].0);
            let mut out = Vec::with_capacity(run.len() * 4 + 16);
            put(&mut out, code * 2);
            put(&mut out, run.len() as u64);
            let mut prev = 0i64;
            for &(id, theme, block) in run {
                put(&mut out, (id - prev) as u64);
                put(&mut out, block as u64 * 8 + theme as u64);
                prev = id;
            }
            self.put(run[0].0, &out);
        }
    }
    /// A tile's relations' members of these ids' type, in id order.
    pub fn wants(&mut self, wants: &[crate::members::Want]) {
        let bits = self.bits;
        for run in wants.chunk_by(|a, b| a.1 >> bits == b.1 >> bits) {
            let mut out = Vec::with_capacity(run.len() * 8 + 8);
            put(&mut out, 1);
            put(&mut out, run.len() as u64);
            crate::members::put_run(&mut out, run);
            self.put(run[0].1, &out);
        }
    }
    /// A run, to the file of its ids.
    fn put(&mut self, id: i64, run: &[u8]) {
        use std::io::Write;
        let (b, dir) = (id as u64 >> self.bits, &self.dir);
        let f = self.files.entry(b).or_insert_with(|| std::io::BufWriter::new(std::fs::File::create(format!("{dir}/{b}")).unwrap()));
        f.write_all(run).unwrap();
        self.bytes += run.len() as u64;
    }
    /// Writes DIR/STEM.N.bin (Parts, at most part_max each) from them, IDS_BLOCK (block) an
    /// encoded block and PAGE_BLOCKS (page) a page; its files removed. What index.json
    /// says, and their size. And finds the members wanted of them.
    pub fn encode(self, block: usize, page: usize, dir_out: &str, stem: &str, part_max: usize, places: Option<&crate::members::Places>) -> (Map<String, Value>, u64) {
        use rayon::prelude::*;
        use std::io::Write;
        let Spill { dir, files, .. } = self;
        let tmp = format!("{dir_out}/{stem}.blocks");
        let mut bw = std::io::BufWriter::new(std::fs::File::create(&tmp).unwrap());
        let mut heads: Vec<(i64, usize)> = Vec::new(); // each block's first id and length
        let mut count = 0usize;
        let mut cur: Vec<(i64, u64, u32)> = Vec::new();
        // (Blocks wait, PENDING of them at most (~50 MB), to be packed on every core and
        // written in their order: one at a time, packing them was one core's two minutes on the
        // planet, the rest idle.)
        const PENDING: usize = 256;
        let mut pending: Vec<Vec<(i64, u64, u32)>> = Vec::new();
        let pack = |pending: &mut Vec<Vec<(i64, u64, u32)>>, bw: &mut std::io::BufWriter<std::fs::File>, heads: &mut Vec<(i64, usize)>| {
            let packed: Vec<(i64, Vec<u8>)> = pending
                .par_iter()
                .map(|cur| {
                    let mut raw = Vec::new();
                    let mut prev = cur[0].0;
                    for &(id, c, k) in cur.iter() {
                        put(&mut raw, (id - prev) as u64);
                        put(&mut raw, c);
                        put(&mut raw, k as u64);
                        prev = id;
                    }
                    (cur[0].0, crate::pack::pack(&raw))
                })
                .collect();
            for (first, block) in packed {
                bw.write_all(&block).unwrap();
                heads.push((first, block.len()));
            }
            pending.clear();
        };
        let mut flush = |cur: &mut Vec<(i64, u64, u32)>, bw: &mut std::io::BufWriter<std::fs::File>, heads: &mut Vec<(i64, usize)>, last: bool| {
            if !cur.is_empty() {
                pending.push(std::mem::replace(cur, Vec::with_capacity(block)));
            }
            if pending.len() >= PENDING || (last && !pending.is_empty()) {
                pack(&mut pending, bw, heads);
            }
        };
        // A file's (id, code * 8 + theme, block)s, by id, each id once.
        let sorted = |b: u64| -> Vec<(i64, u64, u32)> {
            let at = format!("{dir}/{b}");
            let bytes = std::fs::read(&at).unwrap();
            std::fs::remove_file(&at).unwrap();
            // (Its runs: each a tile's code * 2, its count, then each id's gap and block * 8 + theme;
            // or 1, its count, then members wanted.)
            let mut v: Vec<(i64, u64, u32)> = Vec::new();
            let mut wants = Vec::new();
            let mut r = crate::bytes::ByteReader::new(&bytes, 0);
            while r.p < bytes.len() {
                let (code, count) = (r.varint(), r.varint());
                if code == 1 {
                    crate::members::read_run(&mut r, count, &mut wants);
                    continue;
                }
                let code = code / 2;
                let mut id = 0i64;
                for _ in 0..count {
                    id += r.varint() as i64;
                    let n = r.varint();
                    v.push((id, code * 8 + n % 8, (n / 8) as u32));
                }
            }
            drop(bytes);
            // (By id, its deepest tile first, else its first: raw's, for relations.)
            v.sort_by(|a, b| a.0.cmp(&b.0).then((b.1 / 8 % 16).cmp(&(a.1 / 8 % 16))).then(a.1.cmp(&b.1)));
            v.dedup_by_key(|r| r.0);
            if let Some(p) = places {
                p.find(wants, &v);
            }
            v
        };
        let mut of = Vec::new();
        for (b, mut f) in files {
            f.flush().unwrap();
            of.push(b);
        }
        // (As many files at once as cores, in their order.)
        for some in of.chunks(rayon::current_num_threads()) {
            for v in some.par_iter().map(|&b| sorted(b)).collect::<Vec<_>>() {
                count += v.len();
                for x in v {
                    cur.push(x);
                    if cur.len() == block {
                        flush(&mut cur, &mut bw, &mut heads, false);
                    }
                }
            }
        }
        flush(&mut cur, &mut bw, &mut heads, true);
        bw.flush().unwrap();
        drop(bw);
        let _ = std::fs::remove_dir_all(&dir);
        // Its pages, then its top.
        let mut pages: Vec<Vec<u8>> = Vec::new();
        let mut top_raw = Vec::new();
        put(&mut top_raw, heads.len().div_ceil(page) as u64);
        let mut last_page = 0i64;
        for hs in heads.chunks(page) {
            let mut raw = Vec::new();
            put(&mut raw, hs.len() as u64);
            let mut last = 0i64;
            for &(first, len) in hs {
                put(&mut raw, (first - last) as u64);
                put(&mut raw, len as u64);
                last = first;
            }
            let page = crate::pack::pack(&raw);
            put(&mut top_raw, (hs[0].0 - last_page) as u64);
            put(&mut top_raw, page.len() as u64);
            put(&mut top_raw, hs.iter().map(|h| h.1 as u64).sum());
            last_page = hs[0].0;
            pages.push(page);
        }
        let top = crate::pack::pack(&top_raw);
        let mut parts = Parts::new(dir_out, stem, part_max);
        parts.add(&top);
        for p in &pages {
            parts.add(p);
        }
        // (The blocks, from where they were spilled: each by its length.)
        {
            use std::io::Read;
            let mut br = std::io::BufReader::new(std::fs::File::open(&tmp).unwrap());
            let mut buf = Vec::new();
            for &(_, len) in &heads {
                buf.resize(len, 0);
                br.read_exact(&mut buf).unwrap();
                parts.add(&buf);
            }
        }
        std::fs::remove_file(&tmp).unwrap();
        let (starts, size) = parts.finish();
        let mut m = Map::new();
        m.insert("parts".into(), starts.into());
        m.insert("top".into(), top.len().into());
        m.insert("pages".into(), pages.len().into());
        m.insert("count".into(), count.into());
        m.insert("blocks".into(), heads.len().into());
        m.insert("block".into(), true.into());
        (m, size)
    }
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

    use crate::pack::unpack;
    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    // ways.bin's two levels: 7 ids, blocks of 2, pages of 2 blocks: 4 blocks, 2 pages. w5
    // in two tiles: its zoom 12's kept. Each found from the top down as the reader does.
    #[test]
    fn ids_paged() {
        let dir = std::env::temp_dir().join(format!("ids-test-{}", std::process::id()));
        let d = dir.to_str().unwrap().to_string();
        let mut s = Spill::new(&format!("{d}/spill"), WAY_BITS);
        let want: Vec<(i64, u64, u32)> = vec![(1, code(12, 1, 2) * 8, 1), (3, code(12, 3, 3) * 8 + 4, 0), (5, code(12, 9, 9) * 8 + 5, 7), (8, code(10, 2, 2) * 8 + 6, 2), (13, code(12, 1, 1) * 8 + 1, 0), (1 << 30, code(14, 9000, 9000) * 8 + 4, 3), (900_000_000_001, code(0, 0, 0) * 8, 0)];
        // (By tile, as themed writes them, a tile's ids in no order.)
        let mut tiles: std::collections::BTreeMap<u64, Vec<(i64, u8, u32)>> = Default::default();
        for &(id, c, k) in want.iter().rev() {
            tiles.entry(c / 8).or_default().push((id, (c % 8) as u8, k));
        }
        tiles.entry(code(6, 1, 1)).or_default().push((5, 5, 1));
        for (c, ids) in &tiles {
            s.tile(*c, ids);
        }
        // (Parts of 1 byte: each piece a part of its own.)
        std::fs::write(format!("{d}/ways.bin"), b"an earlier build's").unwrap();
        s.wants(&[(1, 3, 77, 0), (1, 4, 77, 1), (1, 1 << 30, 77, 2)]);
        let places = crate::members::Places::new(&format!("{d}/members"));
        let (m, size) = s.encode(2, 2, &d, "ways", 1, Some(&places));
        assert_eq!(places.write(9, &d, 1).0["count"], 1);
        assert_eq!((m["count"].as_u64(), m["blocks"].as_u64(), m["pages"].as_u64()), (Some(7), Some(4), Some(2)));
        assert!(!std::path::Path::new(&format!("{d}/ways.bin")).exists());
        let starts: Vec<u64> = m["parts"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()).collect();
        assert_eq!(starts.len(), 1 + 2 + 4);
        let mut bytes = Vec::new();
        for (i, &st) in starts.iter().enumerate() {
            assert_eq!(st as usize, bytes.len());
            bytes.extend(std::fs::read(format!("{d}/ways.{i}.bin")).unwrap());
        }
        assert_eq!(bytes.len() as u64, size);
        let k = m["top"].as_u64().unwrap() as usize;
        let t = varints(&unpack(&bytes[..k]));
        assert_eq!(t[0], 2);
        let (pages_len, page_lens) = (t[2] + t[5], [t[2] as usize, t[5] as usize]);
        let blocks_at = k + pages_len as usize;
        let mut got = Vec::new();
        let (mut p_at, mut b_at) = (k, blocks_at);
        for (p, &plen) in page_lens.iter().enumerate() {
            let r = varints(&unpack(&bytes[p_at..p_at + plen]));
            let mut first = 0i64;
            for j in 0..r[0] as usize {
                first += r[1 + 2 * j] as i64;
                let len = r[2 + 2 * j] as usize;
                let n = varints(&unpack(&bytes[b_at..b_at + len]));
                let mut id = first;
                for e in n.chunks(3) {
                    id += e[0] as i64;
                    got.push((id, e[1], e[2] as u32));
                }
                b_at += len;
            }
            p_at += plen;
            assert_eq!(b_at - blocks_at, (t[3] + if p == 1 { t[6] } else { 0 }) as usize);
        }
        assert_eq!(b_at, bytes.len());
        assert_eq!(got, want);
        std::fs::remove_dir_all(&dir).unwrap();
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
        let (pieces, m) = encode(sample(), 2);
        let bytes = pieces.concat();
        assert_eq!((m["count"].as_u64(), m["blocks"].as_u64(), m["block"].as_bool()), (Some(4), Some(2), Some(true)));
        let k = m["root"].as_u64().unwrap() as usize;
        let r = varints(&unpack(&bytes[..k]));
        assert_eq!((r[0], r[1], r[3]), (2, 3, 6));
        let (l0, l1) = (r[2] as usize, r[4] as usize);
        assert_eq!(k + l0 + l1, bytes.len());
        assert_eq!(unpack(&bytes[k..k + l0]), blocks[0]);
        assert_eq!(unpack(&bytes[k + l0..]), blocks[1]);
    }

    // Pieces into parts: a piece in one part, a new one where it wouldn't fit, one bigger
    // than a part alone; an earlier build's parts, more than these, gone.
    #[test]
    fn parts_cut_between_pieces() {
        let dir = std::env::temp_dir().join(format!("parts-test-{}", std::process::id()));
        let d = dir.to_str().unwrap().to_string();
        std::fs::create_dir_all(&d).unwrap();
        for i in 0..6 {
            std::fs::write(format!("{d}/x.{i}.bin"), b"old").unwrap();
        }
        let mut p = Parts::new(&d, "x", 10);
        for piece in [&b"aaaa"[..], b"bbbb", b"cc", b"dddddddddddddd", b"e"] {
            p.add(piece);
        }
        let (starts, size) = p.finish();
        assert_eq!((starts, size), (vec![0, 10, 24], 25));
        let got: Vec<Vec<u8>> = (0..3).map(|i| std::fs::read(format!("{d}/x.{i}.bin")).unwrap()).collect();
        assert_eq!(got, vec![b"aaaabbbbcc".to_vec(), b"dddddddddddddd".to_vec(), b"e".to_vec()]);
        assert!(!std::path::Path::new(&format!("{d}/x.3.bin")).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
