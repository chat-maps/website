// SPDX-License-Identifier: AGPL-3.0-only
//! The edits table (#1188): each OSM object's last edit (seconds) and version, by type and id,
//! for the build's metadata (#1171), which its GOB hasn't got.
//!
//!   goblin-rs edits base OUT INDEX [URL] < planet.osm.pbf   the weekly base, from OSM's planet PBF
//!                                                       (URL: fetched, AT_ONCE range requests at a time)
//!   goblin-rs edits overlay OUT DIFF.osc.gz...          what OSM's hourly diffs change, in order
//!   goblin-rs edits get FILE[,OVERLAY] n1 w2 r3         an object's entry: the overlay's first
//!   goblin-rs edits train TABLE OUT.dict                the blocks' dictionary, from a table (once: src/edits.dict)
//!
//! base reads the PBF as a stream (nothing stored: a GitHub runner can), from stdin or URL, keeping every way and
//! relation and the nodes with tags (no record is an untagged node: Ontario's 4.0 million node
//! records all have tags). INDEX: its index.json: the PBF's replication timestamp and sequence,
//! the counts.
//!
//! The file ("edits-2"): MAGIC, a u32 and that many bytes of zstd dictionary, then blocks, each a
//! u32 (its bytes) and a zstd frame, compressed with the dictionary, of: a type
//! (0 node, 1 way, 2 relation), varint n, the first id and n - 1 gaps (varints), n varints of
//! seconds since EPOCH, n varints of version * 2 + deleted (an overlay's deletions; a base has
//! none). Ascending by type, then id, across blocks. Then a u32 0, a zstd frame of each block's
//! type, first id, last id, offset and count (varints; no dictionary), its offset (u64) and MAGIC.
//! ("edits-1": MAGIC1, no dictionary, frames without one. Still read.)
//! The dictionary is the one built in (DICT, from `edits train`), copied into each file so a file
//! always decodes on its own, whatever goblin-rs is built with later.
//! An overlay's entry, where it has one, is the object's; else the base's.
use rayon::prelude::*;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::sync::mpsc;

pub const MAGIC: &[u8; 8] = b"GOEDITS2";
pub const MAGIC1: &[u8; 8] = b"GOEDITS1";
/// The blocks' zstd dictionary: 16 KB, trained once (`edits train`) on a spread sample of
/// planet-20261221's blocks. 128-entry blocks are 11% smaller with it (planet-261214's table:
/// 2.83 GB, not 3.17), and decode no slower; on a sample, one trained a week earlier did as well
/// (2.740 GB against 2.736), so it needn't be retrained each week, and bigger ones did no better.
pub const DICT: &[u8] = include_bytes!("edits.dict");
/// 2004-01-01: before OSM's first edit.
pub use crate::meta::{format_time, parse_time, EPOCH};
/// Entries a block: small, as the build looks up its records in pack order, all over the table.
/// For Ontario's 12.8 million records against the planet's table: 1.75 million decodes of these,
/// 9 s on a core (8192: 974 thousand, but 158 s); the table 3.17 GB, 2.83 with DICT (8192: 2.14 GB). Readers take
/// any count (a block has its own), so older tables still read.
const BLOCK: usize = 128;
const LEVEL: i32 = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Entry {
    pub t: u8,
    pub id: u64,
    /// Seconds since 1970.
    pub time: i64,
    pub version: u32,
    pub deleted: bool,
}

fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}
fn get(b: &[u8], at: &mut usize) -> Result<u64, String> {
    let (mut v, mut s) = (0u64, 0);
    loop {
        let c = *b.get(*at).ok_or("edits: a block cut short")?;
        *at += 1;
        v |= ((c & 0x7f) as u64) << s;
        if c < 0x80 {
            return Ok(v);
        }
        s += 7;
        if s > 63 {
            return Err("edits: a varint too long".into());
        }
    }
}

/// One block's bytes (before zstd): its entries, of one type, ascending.
pub fn encode_block(es: &[Entry]) -> Vec<u8> {
    let mut out = vec![es[0].t];
    put(&mut out, es.len() as u64);
    put(&mut out, es[0].id);
    for w in es.windows(2) {
        put(&mut out, w[1].id - w[0].id);
    }
    for e in es {
        put(&mut out, (e.time - EPOCH).max(0) as u64);
    }
    for e in es {
        put(&mut out, (e.version as u64) << 1 | e.deleted as u64);
    }
    out
}
pub fn decode_block(b: &[u8]) -> Result<Vec<Entry>, String> {
    let t = *b.first().ok_or("edits: an empty block")?;
    let mut at = 1;
    let n = get(b, &mut at)? as usize;
    let mut es = Vec::with_capacity(n);
    let mut id = 0;
    for i in 0..n {
        id = if i == 0 { get(b, &mut at)? } else { id + get(b, &mut at)? };
        es.push(Entry { t, id, time: 0, version: 0, deleted: false });
    }
    for e in es.iter_mut() {
        e.time = EPOCH + get(b, &mut at)? as i64;
    }
    for e in es.iter_mut() {
        let v = get(b, &mut at)?;
        e.version = (v >> 1) as u32;
        e.deleted = v & 1 == 1;
    }
    Ok(es)
}

/// Writes a table: entries pushed in order (type, then id), blocks compressed on `threads`
/// threads and written in order.
pub struct Writer<W: Write> {
    out: W,
    z: zstd::bulk::Compressor<'static>,
    at: u64,
    block: Vec<Entry>,
    last: Option<(u8, u64)>,
    index: Vec<(u8, u64, u64, u64, u64)>,
    pub counts: [u64; 3],
}
impl<W: Write> Writer<W> {
    pub fn new(mut out: W) -> std::io::Result<Self> {
        out.write_all(MAGIC)?;
        out.write_all(&(DICT.len() as u32).to_le_bytes())?;
        out.write_all(DICT)?;
        let mut z = zstd::bulk::Compressor::with_dictionary(LEVEL, DICT)?;
        z.include_checksum(false)?;
        z.include_dictid(false)?;
        Ok(Writer { out, z, at: (MAGIC.len() + 4 + DICT.len()) as u64, block: Vec::with_capacity(BLOCK), last: None, index: Vec::new(), counts: [0; 3] })
    }
    pub fn push(&mut self, e: Entry) -> Result<(), String> {
        if let Some(l) = self.last {
            if (e.t, e.id) <= l {
                return Err(format!("edits: {}{} after {}{}: not in order", "nwr".as_bytes()[e.t as usize] as char, e.id, "nwr".as_bytes()[l.0 as usize] as char, l.1));
            }
        }
        if self.block.first().is_some_and(|f| f.t != e.t) {
            self.flush().map_err(|x| x.to_string())?;
        }
        self.last = Some((e.t, e.id));
        self.counts[e.t as usize] += 1;
        self.block.push(e);
        if self.block.len() == BLOCK {
            self.flush().map_err(|x| x.to_string())?;
        }
        Ok(())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        if self.block.is_empty() {
            return Ok(());
        }
        let z = self.z.compress(&encode_block(&self.block))?;
        let (f, l) = (self.block[0], self.block[self.block.len() - 1]);
        self.index.push((f.t, f.id, l.id, self.at, self.block.len() as u64));
        self.out.write_all(&(z.len() as u32).to_le_bytes())?;
        self.out.write_all(&z)?;
        self.at += 4 + z.len() as u64;
        self.block.clear();
        Ok(())
    }
    pub fn finish(mut self) -> std::io::Result<W> {
        self.flush()?;
        let mut ix = Vec::new();
        put(&mut ix, self.index.len() as u64);
        for &(t, f, l, at, n) in &self.index {
            ix.push(t);
            put(&mut ix, f);
            put(&mut ix, l - f);
            put(&mut ix, at);
            put(&mut ix, n);
        }
        let z = zstd::bulk::compress(&ix, LEVEL)?;
        self.out.write_all(&0u32.to_le_bytes())?;
        let index_at = self.at + 4;
        self.out.write_all(&(z.len() as u32).to_le_bytes())?;
        self.out.write_all(&z)?;
        self.out.write_all(&index_at.to_le_bytes())?;
        self.out.write_all(MAGIC)?;
        self.out.flush()?;
        Ok(self.out)
    }
}

/// Its blocks' decoder: the file's dictionary, if it has one (edits-2), after its MAGIC.
pub struct Blocks(zstd::bulk::Decompressor<'static>);
impl Blocks {
    /// From a file's start, past its MAGIC and dictionary.
    pub fn open<R: Read>(r: &mut R) -> Result<Blocks, String> {
        let mut m = [0u8; 8];
        r.read_exact(&mut m).map_err(|e| e.to_string())?;
        if &m == MAGIC1 {
            return Ok(Blocks(zstd::bulk::Decompressor::new().map_err(|e| e.to_string())?));
        }
        if &m != MAGIC {
            return Err("edits: not an edits table".into());
        }
        let mut n = [0u8; 4];
        r.read_exact(&mut n).map_err(|e| e.to_string())?;
        let mut d = vec![0; u32::from_le_bytes(n) as usize];
        r.read_exact(&mut d).map_err(|e| e.to_string())?;
        Ok(Blocks(zstd::bulk::Decompressor::with_dictionary(&d).map_err(|e| e.to_string())?))
    }
    /// One block's frame, decoded.
    pub fn decode(&mut self, z: &[u8]) -> Result<Vec<Entry>, String> {
        let n = zstd::zstd_safe::get_frame_content_size(z).ok().flatten().ok_or("edits: a block without its size")?;
        decode_block(&self.0.decompress(z, n as usize).map_err(|e| e.to_string())?)
    }
}

/// A table's blocks, read in order: the whole file, as the build reads it.
pub fn read_all<R: Read>(r: R, mut each: impl FnMut(Entry) -> Result<(), String>) -> Result<(), String> {
    let mut r = BufReader::with_capacity(1 << 20, r);
    let mut blocks = Blocks::open(&mut r)?;
    let mut len = [0u8; 4];
    loop {
        r.read_exact(&mut len).map_err(|e| e.to_string())?;
        let n = u32::from_le_bytes(len) as usize;
        if n == 0 {
            return Ok(());
        }
        let mut z = vec![0; n];
        r.read_exact(&mut z).map_err(|e| e.to_string())?;
        for e in blocks.decode(&z)? {
            each(e)?;
        }
    }
}

/// One object's entry, by the file's index: its block alone read.
pub fn lookup(path: &str, t: u8, id: u64) -> Result<Option<Entry>, String> {
    let mut f = File::open(path).map_err(|e| format!("{path}: {e}"))?;
    let mut blocks = Blocks::open(&mut f).map_err(|e| format!("{path}: {e}"))?;
    let len = f.metadata().map_err(|e| e.to_string())?.len();
    let mut tail = [0u8; 16];
    f.seek(SeekFrom::Start(len - 16)).map_err(|e| e.to_string())?;
    f.read_exact(&mut tail).map_err(|e| e.to_string())?;
    if &tail[8..] != MAGIC && &tail[8..] != MAGIC1 {
        return Err(format!("{path}: not an edits table"));
    }
    let index_at = u64::from_le_bytes(tail[..8].try_into().unwrap());
    let read = |f: &mut File, at: u64| -> Result<Vec<u8>, String> {
        let mut n = [0u8; 4];
        f.seek(SeekFrom::Start(at)).map_err(|e| e.to_string())?;
        f.read_exact(&mut n).map_err(|e| e.to_string())?;
        let mut z = vec![0; u32::from_le_bytes(n) as usize];
        f.read_exact(&mut z).map_err(|e| e.to_string())?;
        Ok(z)
    };
    let ix = zstd::stream::decode_all(&read(&mut f, index_at)?[..]).map_err(|e| e.to_string())?;
    let mut at = 0;
    for _ in 0..get(&ix, &mut at)? {
        let bt = ix[at];
        at += 1;
        let first = get(&ix, &mut at)?;
        let last = first + get(&ix, &mut at)?;
        let off = get(&ix, &mut at)?;
        let _n = get(&ix, &mut at)?;
        if bt == t && (first..=last).contains(&id) {
            return Ok(blocks.decode(&read(&mut f, off)?)?.into_iter().find(|e| e.id == id));
        }
    }
    Ok(None)
}

/// A table opened for many lookups at once (the build's, #1171): its index in memory, each
/// block read when it's wanted (by offset, from any thread) and decoded with the file's own
/// dictionary. The planet's: 12 million blocks, ~200 MB of index.
pub struct Table {
    file: File,
    pub path: String,
    dict: Option<zstd::dict::DecoderDictionary<'static>>,
    /// Each type's blocks' first ids, and where each is.
    firsts: [Vec<u64>; 3],
    offs: [Vec<u64>; 3],
    ends: [Vec<u64>; 3],
}
impl Table {
    pub fn open(path: &str) -> Result<Table, String> {
        use std::os::unix::fs::FileExt;
        let file = File::open(path).map_err(|e| format!("{path}: {e}"))?;
        let at = |n: usize, off: u64| -> Result<Vec<u8>, String> {
            let mut b = vec![0; n];
            file.read_exact_at(&mut b, off).map_err(|e| format!("{path}: {e}"))?;
            Ok(b)
        };
        let m = at(8, 0)?;
        let dict = if m == MAGIC1 {
            None
        } else if m == MAGIC {
            let n = u32::from_le_bytes(at(4, 8)?.try_into().unwrap()) as usize;
            Some(zstd::dict::DecoderDictionary::copy(&at(n, 12)?))
        } else {
            return Err(format!("{path}: not an edits table"));
        };
        let len = file.metadata().map_err(|e| e.to_string())?.len();
        let tail = at(16, len - 16)?;
        let index_at = u64::from_le_bytes(tail[..8].try_into().unwrap());
        let n = u32::from_le_bytes(at(4, index_at)?.try_into().unwrap()) as usize;
        let ix = zstd::stream::decode_all(&at(n, index_at + 4)?[..]).map_err(|e| e.to_string())?;
        let (mut firsts, mut offs): ([Vec<u64>; 3], [Vec<u64>; 3]) = Default::default();
        let mut i = 0;
        for _ in 0..get(&ix, &mut i)? {
            let t = ix[i] as usize;
            i += 1;
            let first = get(&ix, &mut i)?;
            get(&ix, &mut i)?;
            let off = get(&ix, &mut i)?;
            get(&ix, &mut i)?;
            firsts[t].push(first);
            offs[t].push(off);
        }
        // (Each block's end, the next one's start: a block read in one call, not its length first.
        // The by-kind copy's records, each in a block of its own, are millions of reads.)
        let mut ends: [Vec<u64>; 3] = Default::default();
        let mut starts: Vec<u64> = offs.iter().flatten().copied().collect();
        starts.sort_unstable();
        for t in 0..3 {
            ends[t] = offs[t].iter().map(|o| starts.get(starts.partition_point(|s| s <= o)).copied().unwrap_or(index_at - 4)).collect();
        }
        Ok(Table { file, path: path.to_string(), dict, firsts, offs, ends })
    }
    /// Blocks in all.
    pub fn blocks(&self) -> usize {
        self.firsts.iter().map(|f| f.len()).sum()
    }
    fn decompressor(&self) -> Result<zstd::bulk::Decompressor<'_>, String> {
        match &self.dict {
            Some(d) => zstd::bulk::Decompressor::with_prepared_dictionary(d),
            None => zstd::bulk::Decompressor::new(),
        }
        .map_err(|e| e.to_string())
    }
    fn block(&self, d: &mut zstd::bulk::Decompressor<'_>, t: u8, b: usize) -> Result<Vec<Entry>, String> {
        use std::os::unix::fs::FileExt;
        let (off, end) = (self.offs[t as usize][b], self.ends[t as usize][b]);
        let mut buf = vec![0; (end - off) as usize];
        self.file.read_exact_at(&mut buf, off).map_err(|e| format!("{}: {e}", self.path))?;
        let n = u32::from_le_bytes(buf[..4].try_into().unwrap()) as usize;
        let z = buf.get(4..4 + n).ok_or_else(|| format!("{}: a block's length past its end", self.path))?;
        let size = zstd::zstd_safe::get_frame_content_size(z).ok().flatten().ok_or("edits: a block without its size")?;
        decode_block(&d.decompress(z, size as usize).map_err(|e| e.to_string())?)
    }
    /// Many objects' entries: `keys` sorted by type, then id; `each` gets each one found, by its
    /// place in `keys`. A block is read once however many of them it has. Returns blocks read.
    pub fn get_sorted(&self, keys: &[(u8, u64)], mut each: impl FnMut(usize, Entry)) -> Result<usize, String> {
        let (mut cur, mut have, mut read): (Option<(u8, usize)>, Vec<Entry>, usize) = (None, Vec::new(), 0);
        // (One context for them all: making one is most of a small block's decoding.)
        let mut d = None;
        for (i, &(t, id)) in keys.iter().enumerate() {
            let f = &self.firsts[t as usize];
            let b = f.partition_point(|&x| x <= id);
            if b == 0 {
                continue;
            }
            if cur != Some((t, b - 1)) {
                if d.is_none() {
                    d = Some(self.decompressor()?);
                }
                have = self.block(d.as_mut().unwrap(), t, b - 1)?;
                cur = Some((t, b - 1));
                read += 1;
            }
            if let Ok(j) = have.binary_search_by_key(&id, |e| e.id) {
                each(i, have[j]);
            }
        }
        Ok(read)
    }
}

/// The build's edits (#1171): EDITS, a base table and, after a comma, the overlay that brings it up
/// to the GOB's date (edits-catchup.sh's); None without it, the build as before.
pub struct Edits {
    pub base: Table,
    pub overlay: Option<Table>,
}
impl Edits {
    /// Each key's entry, the overlay's where it has one (one it deleted: none), as `get_sorted`.
    pub fn get_sorted(&self, keys: &[(u8, u64)]) -> Result<Vec<Option<Entry>>, String> {
        let mut got: Vec<Option<Entry>> = vec![None; keys.len()];
        let mut seen = vec![false; keys.len()];
        if let Some(o) = &self.overlay {
            o.get_sorted(keys, |i, e| {
                seen[i] = true;
                got[i] = (!e.deleted).then_some(e);
            })?;
        }
        let rest: Vec<usize> = (0..keys.len()).filter(|&i| !seen[i]).collect();
        let want: Vec<(u8, u64)> = rest.iter().map(|&i| keys[i]).collect();
        self.base.get_sorted(&want, |j, e| got[rest[j]] = Some(e))?;
        Ok(got)
    }
}
static EDITS: std::sync::OnceLock<std::sync::RwLock<Option<std::sync::Arc<Edits>>>> = std::sync::OnceLock::new();
static GONE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// EDITS' table and overlay, opened once.
pub fn edits() -> Option<std::sync::Arc<Edits>> {
    assert!(!GONE.load(std::sync::atomic::Ordering::Relaxed), "EDITS: wanted after they were let go");
    EDITS.get_or_init(|| std::sync::RwLock::new(open_edits())).read().unwrap().clone()
}
/// Their index freed (the planet's, some 300 MB), once nothing more is looked up.
pub fn let_go() {
    GONE.store(true, std::sync::atomic::Ordering::Relaxed);
    if let Some(e) = EDITS.get() {
        *e.write().unwrap() = None;
    }
}
fn open_edits() -> Option<std::sync::Arc<Edits>> {
    let v = std::env::var("EDITS").ok().filter(|v| !v.is_empty() && v != "none")?;
    let mut paths = v.split(',');
    let t = std::time::Instant::now();
    let base = Table::open(paths.next().unwrap()).unwrap_or_else(|e| panic!("EDITS: {e}"));
    let overlay = paths.next().map(|p| Table::open(p).unwrap_or_else(|e| panic!("EDITS: {e}")));
    println!("edits: {} blocks{} in {:.1} s", base.blocks(), overlay.as_ref().map_or(String::new(), |o| format!(", and an overlay's {}", o.blocks())), t.elapsed().as_secs_f64());
    Some(std::sync::Arc::new(Edits { base, overlay }))
}

/// An osmChange's objects, in its order: each create, modify and delete.
pub fn read_osc<R: BufRead>(r: R, mut each: impl FnMut(Entry)) -> Result<(), String> {
    use quick_xml::events::Event;
    let mut x = quick_xml::Reader::from_reader(r);
    let mut buf = Vec::new();
    let mut deleting = false;
    loop {
        match x.read_event_into(&mut buf).map_err(|e| format!("osmChange: {e}"))? {
            Event::Start(e) | Event::Empty(e) => {
                let name = e.name();
                let t = match name.as_ref() {
                    b"delete" => { deleting = true; None }
                    b"create" | b"modify" => { deleting = false; None }
                    b"node" => Some(0),
                    b"way" => Some(1),
                    b"relation" => Some(2),
                    _ => None,
                };
                if let Some(t) = t {
                    let (mut id, mut version, mut time) = (None, None, None);
                    for a in e.attributes() {
                        let a = a.map_err(|e| format!("osmChange: {e}"))?;
                        let v = std::str::from_utf8(&a.value).map_err(|e| e.to_string())?;
                        match a.key.as_ref() {
                            b"id" => id = v.parse::<i64>().ok(),
                            b"version" => version = v.parse::<u32>().ok(),
                            b"timestamp" => time = parse_time(v),
                            _ => {}
                        }
                    }
                    match (id, version, time) {
                        (Some(id), Some(version), Some(time)) if id > 0 => each(Entry { t, id: id as u64, time, version, deleted: deleting }),
                        _ => return Err(format!("osmChange: an object without its id, version or timestamp (at byte {})", x.buffer_position())),
                    }
                }
            }
            Event::Eof => return Ok(()),
            _ => {}
        }
        buf.clear();
    }
}

/// A file over HTTPS, read in order from several range requests at once (AT_ONCE, default 6;
/// CHUNK bytes each, tried 8 times). One connection to the planet's mirror fell from 27 MB/s to
/// 3 MB/s part way; six gave ~150 MB/s. Its redirect is followed once, first (planet.openstreetmap.org
/// sends it to a mirror). At most 2 * AT_ONCE pieces held in memory.
pub struct Ranges {
    held: std::sync::Arc<(std::sync::Mutex<RangeState>, std::sync::Condvar)>,
    cur: Vec<u8>,
    at: usize,
    next: usize,
    count: usize,
    pub size: u64,
    pub url: String,
}
#[derive(Default)]
struct RangeState {
    done: BTreeMap<usize, Result<Vec<u8>, String>>,
    taken: usize,
    read: usize,
}
const CHUNK: u64 = 64 << 20;

/// (reqwest, as furfle's other reads: one HTTP client in it, #1307. No limit on a whole
/// request, a chunk's 64 MB; on a connection's, as ureq's read timeout was.)
fn agent() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder().timeout(None).connect_timeout(std::time::Duration::from_secs(120)).user_agent("furfle-edits").build().expect("an HTTP client")
}

impl Ranges {
    pub fn open(url: &str, at_once: usize) -> Result<Ranges, String> {
        let head = agent().head(url).send().and_then(|r| r.error_for_status()).map_err(|e| format!("{url}: {}", e.without_url()))?;
        let url = head.url().to_string();
        let size: u64 = head.headers().get("content-length").and_then(|v| v.to_str().ok()?.parse().ok()).ok_or(format!("{url}: no length"))?;
        let count = size.div_ceil(CHUNK) as usize;
        let held = std::sync::Arc::new((std::sync::Mutex::new(RangeState::default()), std::sync::Condvar::new()));
        for _ in 0..at_once.max(1) {
            let (held, url, agent) = (held.clone(), url.clone(), agent());
            std::thread::spawn(move || loop {
                let i = {
                    let (m, cv) = &*held;
                    let mut s = m.lock().unwrap();
                    while s.taken < count && s.taken >= s.read + 2 * at_once.max(1) {
                        s = cv.wait(s).unwrap();
                    }
                    if s.taken >= count {
                        return;
                    }
                    s.taken += 1;
                    s.taken - 1
                };
                let (start, end) = (i as u64 * CHUNK, ((i as u64 + 1) * CHUNK).min(size) - 1);
                let mut got = Err(String::new());
                for attempt in 1..=8u64 {
                    got = (|| {
                        let mut r = agent.get(&url).header("Range", format!("bytes={start}-{end}")).send().map_err(|e| e.without_url().to_string())?;
                        if r.status() != 206 {
                            return Err(format!("HTTP {}", r.status().as_u16()));
                        }
                        let mut b = Vec::with_capacity((end - start + 1) as usize);
                        r.read_to_end(&mut b).map_err(|e| e.to_string())?;
                        if b.len() as u64 != end - start + 1 {
                            return Err(format!("{} bytes, not {}", b.len(), end - start + 1));
                        }
                        Ok(b)
                    })();
                    match &got {
                        Ok(_) => break,
                        Err(e) => {
                            eprintln!("edits: bytes {start}-{end}: {e}{}", if attempt < 8 { "; again" } else { "" });
                            std::thread::sleep(std::time::Duration::from_secs(2 * attempt));
                        }
                    }
                }
                let got = got.map_err(|e| format!("{url}: bytes {start}-{end}: {e}"));
                let (m, cv) = &*held;
                m.lock().unwrap().done.insert(i, got);
                cv.notify_all();
            });
        }
        Ok(Ranges { held, cur: Vec::new(), at: 0, next: 0, count, size, url })
    }
}
impl Read for Ranges {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at == self.cur.len() {
            if self.next == self.count {
                return Ok(0);
            }
            let (m, cv) = &*self.held;
            let mut s = m.lock().unwrap();
            let got = loop {
                if let Some(g) = s.done.remove(&self.next) {
                    break g;
                }
                s = cv.wait(s).unwrap();
            };
            s.read = self.next + 1;
            cv.notify_all();
            drop(s);
            self.cur = got.map_err(std::io::Error::other)?;
            self.at = 0;
            self.next += 1;
            if self.next % 100 == 1 {
                eprintln!("edits: {:.1} of {:.1} GB", (self.next - 1) as f64 * CHUNK as f64 / 1e9, self.size as f64 / 1e9);
            }
        }
        let n = buf.len().min(self.cur.len() - self.at);
        buf[..n].copy_from_slice(&self.cur[self.at..self.at + n]);
        self.at += n;
        Ok(n)
    }
}

/// The base, from a PBF on stdin: its blocks decoded on every core, their objects written in
/// the file's order (it's sorted by type, then id: Sort.Type_then_ID).
fn base(out: &str, index: &str, url: Option<&str>) -> Result<(), String> {
    use osmpbf::{BlobDecode, BlobReader, Element};
    let (input, source): (Box<dyn Read + Send>, Option<String>) = match url {
        Some(u) => {
            let at_once = std::env::var("AT_ONCE").ok().and_then(|v| v.parse().ok()).unwrap_or(6);
            let r = Ranges::open(u, at_once)?;
            eprintln!("edits: {} ({:.1} GB), {at_once} requests at a time", r.url, r.size as f64 / 1e9);
            let name = u.rsplit('/').next().map(String::from);
            (Box::new(r), name)
        }
        None => (Box::new(std::io::stdin()), None),
    };
    let mut blobs = BlobReader::new(BufReader::with_capacity(1 << 24, input));
    let header = blobs.next().ok_or("edits: an empty PBF")?.map_err(|e| e.to_string())?;
    let header = match header.decode().map_err(|e| e.to_string())? {
        BlobDecode::OsmHeader(h) => h,
        _ => return Err("edits: the PBF's first block isn't its header".into()),
    };
    if !header.optional_features().iter().any(|f| f == "Has_Metadata") {
        return Err("edits: the PBF has no metadata (Has_Metadata): OSM's planet has".into());
    }
    if !header.optional_features().iter().any(|f| f == "Sort.Type_then_ID") {
        return Err("edits: the PBF isn't sorted by type and id (Sort.Type_then_ID)".into());
    }
    let (rep_time, rep_seq) = (header.osmosis_replication_timestamp(), header.osmosis_replication_sequence_number());
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let (tx, rx) = mpsc::sync_channel::<(u64, osmpbf::Blob)>(threads * 4);
    let rx = std::sync::Arc::new(std::sync::Mutex::new(rx));
    let (otx, orx) = mpsc::sync_channel::<(u64, Result<Vec<Entry>, String>)>(threads * 4);
    let workers: Vec<_> = (0..threads)
        .map(|_| {
            let (rx, otx) = (rx.clone(), otx.clone());
            std::thread::spawn(move || loop {
                let Ok((i, blob)) = rx.lock().unwrap().recv() else { break };
                let got = (|| {
                    let mut es = Vec::new();
                    let BlobDecode::OsmData(block) = blob.decode().map_err(|e| e.to_string())? else { return Ok(es) };
                    let mut add = |t: u8, id: i64, ms: Option<i64>, v: Option<i32>| -> Result<(), String> {
                        let (Some(ms), Some(v)) = (ms, v) else { return Err(format!("edits: {}{id} has no timestamp or version", "nwr".as_bytes()[t as usize] as char)) };
                        if id > 0 {
                            es.push(Entry { t, id: id as u64, time: ms.div_euclid(1000), version: v as u32, deleted: false });
                        }
                        Ok(())
                    };
                    for e in block.elements() {
                        match e {
                            Element::DenseNode(n) => {
                                if n.tags().next().is_some() {
                                    let i = n.info().ok_or("edits: a node without metadata")?;
                                    add(0, n.id(), Some(i.milli_timestamp()), Some(i.version()))?;
                                }
                            }
                            Element::Node(n) => {
                                if n.tags().next().is_some() {
                                    let i = n.info();
                                    add(0, n.id(), i.milli_timestamp(), i.version())?;
                                }
                            }
                            Element::Way(w) => { let i = w.info(); add(1, w.id(), i.milli_timestamp(), i.version())?; }
                            Element::Relation(r) => { let i = r.info(); add(2, r.id(), i.milli_timestamp(), i.version())?; }
                        }
                    }
                    Ok(es)
                })();
                if otx.send((i, got)).is_err() {
                    break;
                }
            })
        })
        .collect();
    drop(otx);
    let out_path = out.to_string();
    let writer = std::thread::spawn(move || -> Result<[u64; 3], String> {
        let f: Box<dyn Write> = if out_path == "-" { Box::new(std::io::stdout()) } else { Box::new(File::create(&out_path).map_err(|e| format!("{out_path}: {e}"))?) };
        let mut w = Writer::new(BufWriter::with_capacity(1 << 22, f)).map_err(|e| e.to_string())?;
        let (mut next, mut held) = (0u64, BTreeMap::new());
        for (i, got) in orx {
            held.insert(i, got?);
            while let Some(es) = held.remove(&next) {
                for e in es {
                    w.push(e)?;
                }
                next += 1;
            }
        }
        let counts = w.counts;
        w.finish().map_err(|e| e.to_string())?;
        Ok(counts)
    });
    let mut i = 0u64;
    for b in blobs {
        if tx.send((i, b.map_err(|e| e.to_string())?)).is_err() {
            break; // (The writer stopped: its error says why.)
        }
        i += 1;
        if i % 50_000 == 0 {
            eprintln!("edits: {i} blocks");
        }
    }
    drop(tx);
    for w in workers {
        w.join().map_err(|_| "edits: a worker panicked")?;
    }
    let counts = writer.join().map_err(|_| "edits: the writer panicked")??;
    let ix = serde_json::json!({
        "format": "edits-2",
        "source": source,
        "replication": { "timestamp": rep_time.map(|t| format_time(t)), "sequence": rep_seq },
        "nodes": counts[0], "ways": counts[1], "relations": counts[2],
    });
    std::fs::write(index, serde_json::to_string_pretty(&ix).unwrap() + "\n").map_err(|e| format!("{index}: {e}"))?;
    eprintln!("edits: {} nodes with tags, {} ways, {} relations; replication {:?} (sequence {:?})", counts[0], counts[1], counts[2], rep_time.map(format_time), rep_seq);
    Ok(())
}

/// A dictionary for the blocks, DICT_SIZE bytes, from a spread sample of a table's (every 97th,
/// re-blocked as the writer blocks them): DICT's source. Run once; its result is src/edits.dict.
fn train(table: &str, out: &str) -> Result<(), String> {
    const DICT_SIZE: usize = 16 << 10;
    let (mut block, mut k, mut samples): (Vec<Entry>, usize, Vec<Vec<u8>>) = (Vec::new(), 0, Vec::new());
    let mut take = |b: &[Entry], k: &mut usize| {
        *k += 1;
        if *k % 97 == 50 {
            samples.push(encode_block(b));
        }
    };
    read_all(File::open(table).map_err(|e| format!("{table}: {e}"))?, |e| {
        if block.first().is_some_and(|f| f.t != e.t) || block.len() == BLOCK {
            take(&block, &mut k);
            block.clear();
        }
        block.push(e);
        Ok(())
    })?;
    take(&block, &mut k);
    let d = zstd::dict::from_samples(&samples, DICT_SIZE).map_err(|e| e.to_string())?;
    std::fs::write(out, &d).map_err(|e| format!("{out}: {e}"))?;
    eprintln!("edits: a {} byte dictionary from {} of {k} blocks", d.len(), samples.len());
    Ok(())
}

/// A diff's entry, small: its type and id, its version * 2 + deleted, its seconds since 1970.
#[derive(Clone, Copy)]
struct Late {
    key: u64,
    version: u32,
    time: u32,
}
/// By type and id, each once: its highest version, and of those the last in the list.
fn last_of_each(l: &mut Vec<Late>) {
    l.sort_by_key(|e| (e.key, e.version >> 1));
    l.dedup_by(|b, a| {
        let same = a.key == b.key;
        if same {
            *a = *b;
        }
        same
    });
}
/// The overlay: the diffs' objects, the last of each (the higher version, where they disagree).
fn overlay(out: &str, diffs: &[String]) -> Result<(), String> {
    // (Each diff's on a core, 16 bytes an entry: it runs beside the build, which has most of the
    // memory. A map of them all, read one by one, was 2 GB for six days'.)
    let key = |e: &Entry| (e.t as u64) << 62 | e.id;
    let one = |d: &String| -> Result<Vec<Late>, String> {
        let f = File::open(d).map_err(|e| format!("{d}: {e}"))?;
        let r: Box<dyn BufRead> = if d.ends_with(".gz") { Box::new(BufReader::new(flate2::read::MultiGzDecoder::new(f))) } else { Box::new(BufReader::new(f)) };
        let mut got = Vec::new();
        read_osc(r, |e| got.push(Late { key: key(&e), version: e.version << 1 | e.deleted as u32, time: e.time as u32 })).map_err(|e| format!("{d}: {e}"))?;
        last_of_each(&mut got);
        got.shrink_to_fit();
        Ok(got)
    };
    let lists: Vec<Vec<Late>> = diffs.par_iter().map(one).collect::<Result<_, _>>()?;
    let mut all: Vec<Late> = Vec::with_capacity(lists.iter().map(Vec::len).sum());
    lists.into_iter().for_each(|l| all.extend(l));
    last_of_each(&mut all);
    let f = File::create(out).map_err(|e| format!("{out}: {e}"))?;
    let mut w = Writer::new(BufWriter::new(f)).map_err(|e| e.to_string())?;
    for l in all {
        w.push(Entry { t: (l.key >> 62) as u8, id: l.key & ((1 << 62) - 1), time: l.time as i64, version: l.version >> 1, deleted: l.version & 1 == 1 })?;
    }
    let c = w.counts;
    w.finish().map_err(|e| e.to_string())?;
    eprintln!("edits: overlay of {} diffs: {} nodes, {} ways, {} relations", diffs.len(), c[0], c[1], c[2]);
    Ok(())
}

pub fn run(args: &[String]) {
    let r = match args.first().map(|s| s.as_str()) {
        Some("base") if (3..=4).contains(&args.len()) => base(&args[1], &args[2], args.get(3).map(|s| s.as_str())),
        Some("overlay") if args.len() >= 3 => overlay(&args[1], &args[2..]),
        Some("train") if args.len() == 3 => train(&args[1], &args[2]),
        Some("get") if args.len() >= 3 => (|| {
            // (Each file opened once, however many are asked for.)
            let files: Vec<(&str, Table)> = args[1].split(',').map(|f| Table::open(f).map(|t| (f, t))).collect::<Result<_, _>>()?;
            for want in &args[2..] {
                let t = "nwr".find(want.get(..1).unwrap_or("")).ok_or(format!("{want}: n, w or r and a number"))? as u8;
                let id: u64 = want[1..].parse().map_err(|_| format!("{want}: n, w or r and a number"))?;
                let mut found = None;
                for (f, table) in files.iter().rev() {
                    let mut got = None;
                    table.get_sorted(&[(t, id)], |_, e| got = Some(e))?;
                    if let Some(e) = got {
                        found = Some((e, *f));
                        break;
                    }
                }
                match found {
                    Some((e, f)) => println!("{want}\tversion {}\t{}{}\t({f})", e.version, format_time(e.time), if e.deleted { "\tdeleted" } else { "" }),
                    None => println!("{want}\tnone"),
                }
            }
            Ok(())
        })(),
        _ => Err("usage: goblin-rs edits base OUT INDEX [URL] (or < planet.osm.pbf) | overlay OUT DIFF.osc.gz... | get FILE[,OVERLAY] n1 w2 r3 | train TABLE OUT.dict".into()),
    };
    if let Err(e) = r {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(t: u8, id: u64, time: i64, version: u32) -> Entry {
        Entry { t, id, time, version, deleted: false }
    }

    #[test]
    fn a_block_back() {
        let es = vec![e(1, 5, 1_700_000_000, 3), e(1, 6, EPOCH, 1), e(1, 900_000_000_000, 1_800_000_000, 70_000)];
        assert_eq!(decode_block(&encode_block(&es)).unwrap(), es);
    }

    #[test]
    fn a_file_back_whole_and_by_id() {
        let path = std::env::temp_dir().join(format!("edits-test-{}.bin", std::process::id()));
        let mut want = Vec::new();
        let mut w = Writer::new(File::create(&path).unwrap()).unwrap();
        // (Blocks of BLOCK, and a type's change, mid-block, starts another.)
        for i in 1..=(BLOCK as u64 + 10) {
            let x = e(0, i * 3, 1_600_000_000 + i as i64, (i % 7) as u32 + 1);
            w.push(x).unwrap();
            want.push(x);
        }
        for (t, id) in [(1, 2), (1, 9), (2, 1)] {
            let x = e(t, id, 1_650_000_000, 2);
            w.push(x).unwrap();
            want.push(x);
        }
        assert!(w.push(e(2, 1, 0, 1)).is_err(), "out of order");
        assert_eq!(w.counts, [BLOCK as u64 + 10, 2, 1]);
        w.finish().unwrap();
        let mut got = Vec::new();
        read_all(File::open(&path).unwrap(), |x| Ok(got.push(x))).unwrap();
        assert_eq!(got, want);
        let p = path.to_str().unwrap();
        assert_eq!(lookup(p, 0, 3 * (BLOCK as u64 + 5)).unwrap(), Some(want[BLOCK + 4]));
        assert_eq!(lookup(p, 1, 9).unwrap().unwrap().version, 2);
        assert_eq!(lookup(p, 0, 4).unwrap(), None);
        assert_eq!(lookup(p, 2, 2).unwrap(), None);
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn times() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_time("2026-12-26T01:00:00Z"), Some(1_798_246_800));
        assert_eq!(parse_time("2000-02-29T12:34:56Z").map(format_time).unwrap(), "2000-02-29T12:34:56Z");
        assert_eq!(format_time(EPOCH), "2004-01-01T00:00:00Z");
        assert_eq!(parse_time("2026-12-26"), None);
    }

    #[test]
    fn an_osmchange() {
        let osc = r#"<?xml version="1.0" encoding="UTF-8"?>
<osmChange version="0.6" generator="osmdbt">
<create><node id="10" version="1" timestamp="2026-12-14T01:05:00Z" lat="1" lon="2"><tag k="amenity" v="cafe"/></node></create>
<modify><way id="20" version="4" timestamp="2026-12-14T01:06:00Z"><nd ref="10"/></way>
<relation id="30" version="9" timestamp="2026-12-14T01:07:00Z"><member type="way" ref="20" role=""/></relation></modify>
<delete><node id="11" version="3" timestamp="2026-12-14T01:08:00Z"/></delete>
</osmChange>"#;
        let mut got = Vec::new();
        read_osc(osc.as_bytes(), |x| got.push(x)).unwrap();
        let t = |s| parse_time(s).unwrap();
        assert_eq!(got, vec![
            e(0, 10, t("2026-12-14T01:05:00Z"), 1),
            e(1, 20, t("2026-12-14T01:06:00Z"), 4),
            e(2, 30, t("2026-12-14T01:07:00Z"), 9),
            Entry { deleted: true, ..e(0, 11, t("2026-12-14T01:08:00Z"), 3) },
        ]);
    }

    #[test]
    fn an_overlay_keeps_the_last_and_the_higher_version() {
        let dir = std::env::temp_dir().join(format!("edits-ov-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("1.osc");
        let b = dir.join("2.osc");
        std::fs::write(&a, r#"<osmChange><modify><way id="5" version="3" timestamp="2026-12-14T02:00:00Z"/><way id="6" version="8" timestamp="2026-12-14T02:00:00Z"/></modify></osmChange>"#).unwrap();
        // (The second: way 5 newer; way 6 an older version, as an overlap of diffs can give.)
        std::fs::write(&b, r#"<osmChange><modify><way id="5" version="4" timestamp="2026-12-14T03:00:00Z"/><way id="6" version="7" timestamp="2026-12-14T01:00:00Z"/></modify><delete><way id="7" version="2" timestamp="2026-12-14T03:00:00Z"/></delete></osmChange>"#).unwrap();
        let out = dir.join("o.bin");
        overlay(out.to_str().unwrap(), &[a.to_str().unwrap().into(), b.to_str().unwrap().into()]).unwrap();
        let mut got = Vec::new();
        read_all(File::open(&out).unwrap(), |x| Ok(got.push((x.id, x.version, x.deleted)))).unwrap();
        assert_eq!(got, vec![(5, 4, false), (6, 8, false), (7, 2, true)]);
        // (One version twice, in one diff and across two: the later.)
        let one = |deleted, sec| format!(r#"<{0}><node id="9" version="2" timestamp="2026-12-14T05:00:{sec}Z"/></{0}>"#, if deleted { "delete" } else { "modify" });
        std::fs::write(&a, format!("<osmChange>{}{}</osmChange>", one(false, "01"), one(true, "02"))).unwrap();
        std::fs::write(&b, format!("<osmChange>{}</osmChange>", one(false, "03"))).unwrap();
        for (diffs, want) in [(vec![&a], (true, "02")), (vec![&a, &b], (false, "03")), (vec![&b, &a], (true, "02"))] {
            overlay(out.to_str().unwrap(), &diffs.iter().map(|d| d.to_str().unwrap().into()).collect::<Vec<_>>()).unwrap();
            let mut got = Vec::new();
            read_all(File::open(&out).unwrap(), |x| Ok(got.push((x.deleted, format_time(x.time))))).unwrap();
            assert_eq!(got, vec![(want.0, format!("2026-12-14T05:00:{}Z", want.1))]);
        }
        std::fs::remove_dir_all(dir).ok();
    }
}
