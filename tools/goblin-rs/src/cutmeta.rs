// SPDX-License-Identifier: AGPL-3.0-only
//! A region's cut's metadata (#1263): its records' last edits and versions, as the build's
//! (meta.rs), of its own tiles' blocks and its own by-kind copy's.
//!
//! Its tiles' is the build's, read with them (tools/furfle): CUT/meta.in.json, { from, tiles:
//! [[its place among the build's, where its metadata is in CUT/meta.in.bin, its bytes, whether
//! its poi is in pieces]] }, those of ids.in.json. A trimmed block's has only the records it
//! kept (trim.rs, kept). Its copy's is not read but found by id among its tiles', which have every
//! record its copy has: the build's list of the copy's is by where a block is, and a city's
//! blocks are all over it. So cutids goes first, and leaves them in CUT/edits.tmp.
use crate::edits::Entry;
use crate::meta::{block, block_at, format_time, heads, parse_time, put, read_frame, Block, Counts};
use crate::trim::Kept;
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::os::unix::fs::FileExt;

/// An entry in edits.tmp: its type and id, its edit's seconds since 1970, its version. In order.
const ENTRY: usize = 20;
const TYPE: u32 = 60;
/// (As many ids to a file, before they're in order, as relindex.rs's nodes.)
const BITS: u32 = crate::relindex::NODE_BITS;
/// (The copy's: made on the reader's own computer, each block's at once.)
const LEVEL: i32 = 9;

fn key(t: u8, id: i64) -> u64 {
    (t as u64) << TYPE | id as u64
}

/// A tile: its place in ids.in.json, its themes' parts' lengths; its parts' (those of any
/// length) records, and which each kept.
pub type Of<'a> = (usize, &'a Vec<Vec<u64>>, &'a [Vec<(u8, i64)>], &'a [Kept]);
pub struct Tiles {
    dir: String,
    from: i64,
    tiles: Vec<(u64, u64, u64, bool)>,
    file: File,
    out: BufWriter<File>,
    lens: Vec<u64>,
    spill: BTreeMap<u64, BufWriter<File>>,
}
impl Tiles {
    /// None: the build has none.
    pub fn open(dir: &str) -> Option<Tiles> {
        let said: Value = serde_json::from_slice(&std::fs::read(format!("{dir}/meta.in.json")).ok()?).unwrap();
        let tmp = format!("{dir}/edits.parts.tmp");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        Some(Tiles {
            dir: dir.into(),
            from: said["from"].as_str().and_then(parse_time).expect("meta.in.json: from"),
            tiles: serde_json::from_value(said["tiles"].clone()).unwrap(),
            file: File::open(format!("{dir}/meta.in.bin")).unwrap(),
            out: BufWriter::new(File::create(format!("{dir}/meta.bin")).unwrap()),
            lens: Vec::new(),
            spill: BTreeMap::new(),
        })
    }
    /// The next tiles.
    pub fn add(&mut self, of: &[Of]) {
        let made: Vec<(Vec<u8>, Vec<(u64, Vec<u8>)>)> = of.par_iter().map(|t| {
            let (bytes, mut known) = self.tile(t);
            known.sort_unstable();
            let runs = known.chunk_by(|a, b| a.0 >> BITS == b.0 >> BITS).map(|run| {
                let mut out = Vec::with_capacity(run.len() * ENTRY);
                for (k, time, version) in run {
                    out.extend_from_slice(&k.to_le_bytes());
                    out.extend_from_slice(&time.to_le_bytes());
                    out.extend_from_slice(&version.to_le_bytes());
                }
                (run[0].0 >> BITS, out)
            }).collect();
            (bytes, runs)
        }).collect();
        for (t, (bytes, known)) in of.iter().zip(made) {
            self.lens.resize(self.tiles[t.0].0 as usize, 0);
            self.lens.push(bytes.len() as u64);
            self.out.write_all(&bytes).unwrap();
            for (b, run) in known {
                let f = self.spill.entry(b).or_insert_with(|| BufWriter::new(File::create(format!("{}/edits.parts.tmp/{b}", self.dir)).unwrap()));
                f.write_all(&run).unwrap();
            }
        }
    }
    /// Its metadata, and its records' known. (A block whose records aren't those its metadata is of: none known.)
    fn tile(&self, &(i, parts, recs, kept): &Of) -> (Vec<u8>, Vec<(u64, i64, u32)>) {
        let (_, at, len, pieces) = self.tiles[i];
        let mut b = vec![0; len as usize];
        self.file.read_exact_at(&mut b, at).unwrap();
        let (hs, mut pos) = heads(&b).filter(|_| len > 0).unwrap_or_default();
        let froms: Vec<usize> = hs.iter().map(|h| { pos += h.len; pos - h.len }).collect();
        let (mut head, mut frames, mut known) = (Vec::new(), Vec::new(), Vec::new());
        put(&mut head, hs.len() as u64);
        // (Its blocks as tools/sql-rs counts them, TileAt::src_of; and its parts here, of any length.)
        let (mut k, mut p) = (0, 0);
        for (th, ns) in parts.iter().enumerate() {
            for &n in ns {
                let here = (n > 0).then(|| { p += 1; (&recs[p - 1], &kept[p - 1]) });
                if !(if th == 0 { pieces } else { n > 0 }) {
                    continue;
                }
                let Some(h) = hs.get(k) else { continue };
                let frame = b.get(froms[k]..froms[k] + h.len).unwrap_or_default();
                k += 1;
                let Some((recs, kept)) = here else {
                    none(&mut head);
                    continue;
                };
                let was = read_frame(frame, h.count, self.from).unwrap_or_default();
                let mine: Vec<_> = match kept {
                    Kept::All => was,
                    Kept::Some(kept) if kept.len() == was.len() => was.into_iter().zip(kept).filter(|w| *w.1).map(|w| w.0).collect(),
                    _ => Vec::new(),
                };
                let good = mine.len() == recs.len();
                if good {
                    known.extend(recs.iter().zip(&mine).filter_map(|(r, m)| m.map(|m| (key(r.0, r.1), m.time, m.version))));
                }
                let made = if good && *kept == Kept::All {
                    Block { frame: frame.to_vec(), newest: h.newest, oldest: h.oldest }
                } else {
                    let found: Vec<Option<Entry>> = if good { recs.iter().zip(&mine).map(|(r, m)| m.map(|m| Entry { t: r.0, id: r.1 as u64, time: m.time, version: m.version, deleted: false })).collect() } else { vec![None; recs.len()] };
                    block(&found, self.from, &mut Counts::default())
                };
                for v in [made.frame.len() as u64, recs.len() as u64, made.newest, made.oldest] {
                    put(&mut head, v);
                }
                frames.extend(made.frame);
            }
        }
        // (Those said that aren't there: a tile's metadata not of its blocks.)
        for _ in k..hs.len() {
            none(&mut head);
        }
        head.extend(frames);
        (head, known)
    }
    /// What index.json says of it; and edits.tmp made, for the copy's.
    pub fn finish(mut self) -> Value {
        self.out.flush().unwrap();
        let mut lens = Vec::new();
        self.lens.iter().for_each(|n| put(&mut lens, *n));
        std::fs::write(format!("{}/meta.tiles.bin", self.dir), zstd::bulk::compress(&lens, 19).unwrap()).unwrap();
        let mut all = BufWriter::with_capacity(1 << 20, File::create(format!("{}/edits.tmp", self.dir)).unwrap());
        all.write_all(&self.from.to_le_bytes()).unwrap();
        let tmp = format!("{}/edits.parts.tmp", self.dir);
        // (Some files at a time, in order, each on a core: their runs, merged.)
        let files: Vec<u64> = std::mem::take(&mut self.spill).into_iter().map(|(b, f)| { f.into_inner().unwrap(); b }).collect();
        for some in files.chunks(rayon::current_num_threads()) {
            let sorted: Vec<Vec<u8>> = some.par_iter().map(|b| {
                let raw = std::fs::read(format!("{tmp}/{b}")).unwrap();
                let mut list: Vec<(u64, &[u8])> = raw.chunks_exact(ENTRY).map(|e| (at(e, 0), e)).collect();
                list.sort_by_key(|e| e.0);
                list.iter().flat_map(|e| e.1).copied().collect()
            }).collect();
            sorted.iter().for_each(|b| all.write_all(b).unwrap());
        }
        all.flush().unwrap();
        std::fs::remove_dir_all(tmp).unwrap();
        json!({ "format": "meta-1", "from": format_time(self.from), "files": [{ "file": "meta.bin", "tile": 0 }], "tiles": "meta.tiles.bin" })
    }
}
/// A block's head, of no records.
fn none(head: &mut Vec<u8>) {
    head.extend([0; 4]);
}
fn at(b: &[u8], i: usize) -> u64 {
    u64::from_le_bytes(b[i..i + 8].try_into().unwrap())
}

/// edits.tmp.
pub struct Known {
    pub from: i64,
    bytes: memmap2::Mmap,
}
impl Known {
    pub fn open(dir: &str) -> Option<Known> {
        let f = File::open(format!("{dir}/edits.tmp")).ok()?;
        // (Its own, written before this and by nothing since.)
        let bytes = unsafe { memmap2::Mmap::map(&f) }.unwrap();
        Some(Known { from: at(&bytes, 0) as i64, bytes })
    }
    fn get(&self, t: u8, id: i64) -> Option<Entry> {
        let (list, k) = (&self.bytes[8..], key(t, id));
        let (mut lo, mut hi) = (0, list.len() / ENTRY);
        while lo < hi {
            let mid = (lo + hi) / 2;
            if at(list, mid * ENTRY) < k { lo = mid + 1 } else { hi = mid }
        }
        let e = list.get(lo * ENTRY..(lo + 1) * ENTRY).filter(|e| at(e, 0) == k)?;
        Some(Entry { t, id: id as u64, time: at(e, 8) as i64, version: u32::from_le_bytes(e[16..].try_into().unwrap()), deleted: false })
    }
    /// A block's of these records.
    pub fn block(&self, recs: &[(u8, i64)]) -> Block {
        block_at(LEVEL, &recs.iter().map(|r| self.get(r.0, r.1)).collect::<Vec<_>>(), self.from, &mut Counts::default())
    }
}
