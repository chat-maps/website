// SPDX-License-Identifier: AGPL-3.0-only
//! Each record's last edit and version (#1171), in blocks parallel to the tile pack's: a tile's
//! metadata has a block for each of its pack's blocks, the same records in the same order, so
//! record i of one is record i of the other. From the edits table (EDITS, edits.rs).
//!
//! A tile's blocks, in its pack's order: poi's pieces, then themes 1 to 6, each one block if it
//! isn't in blocks (and has records), else its blocks (t.blocks[i]). Its metadata: varint n,
//! then for each block varints of its frame's bytes, its records, and its newest and oldest
//! edit's day + 1 (0: none known); then the frames, each zstd (LEVEL) of each record's:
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
// (The writer's, goblin-rs's alone; the reader tools/sql-rs's too, #1171's SQL columns.)
#[cfg(not(feature = "one-query"))]
use crate::edits::{Edits, Entry};

/// The edits table's times are from (2004-01-01), and so its days.
pub const EPOCH: i64 = 1_072_915_200;

/// Edits this recent have their second, not just their day: Ontario's 1.1%, for 1% more bytes.
pub const RECENT: i64 = 30 * 86400;
/// (19 was 4% smaller, for a tenth of themed's CPU: a 523 MB sample's 10.00 MB, against 10.37.)
const LEVEL: i32 = 12;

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

#[cfg(not(feature = "one-query"))]
/// FROM, of a build's index.json (its GOB's timestamp less RECENT), with EDITS; else None.
pub fn from_index(index: &serde_json::Value) -> Option<i64> {
    crate::edits::edits()?;
    let ts = index["source"]["timestamp"].as_str().unwrap_or_else(|| panic!("EDITS: the index has no source.timestamp"));
    Some(crate::edits::parse_time(ts).unwrap_or_else(|| panic!("EDITS: its timestamp {ts}")) - RECENT)
}

// (A context per thread, kept: a new one each time costs more than the block.)
#[cfg(not(feature = "one-query"))]
thread_local!(static Z: std::cell::RefCell<Option<(i32, zstd::bulk::Compressor<'static>)>> = const { std::cell::RefCell::new(None) });
#[cfg(not(feature = "one-query"))]
pub fn let_go() {
    Z.with(|z| *z.borrow_mut() = None);
}

#[cfg(not(feature = "one-query"))]
/// One block's metadata: its frame (empty: none of its records known), and its newest and
/// oldest edit's day + 1 (0: none known). `found`: its records', in order.
pub struct Block {
    pub frame: Vec<u8>,
    pub newest: u64,
    pub oldest: u64,
}
#[cfg(not(feature = "one-query"))]
pub fn block(found: &[Option<Entry>], from: i64, c: &mut Counts) -> Block {
    block_at(LEVEL, found, from, c)
}
#[cfg(not(feature = "one-query"))]
/// The same, packed at this level.
pub fn block_at(level: i32, found: &[Option<Entry>], from: i64, c: &mut Counts) -> Block {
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
    let frame = if any { Z.with(|z| {
        let mut z = z.borrow_mut();
        if z.as_ref().is_none_or(|z| z.0 != level) {
            *z = Some((level, zstd::bulk::Compressor::new(level).unwrap()));
        }
        z.as_mut().unwrap().1.compress(&raw).unwrap()
    }) } else { Vec::new() };
    Block { frame, newest, oldest: if any { oldest } else { 0 } }
}
#[cfg(not(feature = "one-query"))]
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

#[cfg(not(feature = "one-query"))]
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
/// "2026-12-14T01:00:04Z", as seconds since 1970.
pub fn parse_time(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[10] != b'T' {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (hh, mm, ss) = (n(11..13)?, n(14..16)?, n(17..19)?);
    // (Days from 1970-01-01: Howard Hinnant's days_from_civil.)
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146097 + doe - 719468) * 86400 + hh * 3600 + mm * 60 + ss)
}
pub fn format_time(t: i64) -> String {
    let (days, secs) = (t.div_euclid(86400), t.rem_euclid(86400));
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + (m <= 2) as i64;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", secs / 3600, secs / 60 % 60, secs % 60)
}

/// A record's edit as the SQL columns say it: to the second, or its day alone.
pub fn time_text(m: &Meta) -> String {
    let t = format_time(m.time);
    if m.exact { t } else { t[..10].to_string() }
}

/// Varints, all of them.
pub fn varints(b: &[u8]) -> Option<Vec<u64>> {
    let (mut at, mut out) = (0, Vec::new());
    while at < b.len() {
        out.push(get(b, &mut at)?);
    }
    Some(out)
}
/// A block's head in a tile's metadata: its frame's bytes, its records, its newest and oldest day + 1.
#[derive(Clone, Copy, Debug)]
pub struct Head {
    pub len: usize,
    pub count: usize,
    pub newest: u64,
    pub oldest: u64,
}
/// A tile's metadata's heads, and where its frames start.
pub fn heads(b: &[u8]) -> Option<(Vec<Head>, usize)> {
    let mut at = 0;
    let n = get(b, &mut at)? as usize;
    let mut out = Vec::with_capacity(n.min(b.len()));
    for _ in 0..n {
        let (len, count, newest, oldest) = (get(b, &mut at)? as usize, get(b, &mut at)? as usize, get(b, &mut at)?, get(b, &mut at)?);
        out.push(Head { len, count, newest, oldest });
    }
    Some((out, at))
}

/// The by-kind copy's (kinds.rs write_kmeta): a block or coarse twin, by where it starts in the
/// pack, and its frame (where in the kmeta files, its bytes), records, newest and oldest day + 1.
#[derive(Clone, Copy, Debug)]
pub struct Listed {
    pub start: u64,
    pub at: u64,
    pub len: u64,
    pub count: usize,
    pub newest: u64,
    pub oldest: u64,
}
/// kmeta.top.bin, unpacked: each page's first block's start and its bytes.
pub fn read_top(raw: &[u8]) -> Option<Vec<(u64, u64)>> {
    let v = varints(raw)?;
    let n = *v.first()? as usize;
    (v.len() == 1 + 2 * n).then(|| (0..n).map(|p| (v[1 + 2 * p], v[2 + 2 * p])).collect())
}
/// A page of kmeta.list.bin, unpacked.
pub fn read_page(raw: &[u8]) -> Option<Vec<Listed>> {
    let v = varints(raw)?;
    if v.len() % 6 != 0 {
        return None;
    }
    let mut start = 0;
    Some(v.chunks(6).enumerate().map(|(i, c)| {
        start = if i == 0 { c[0] } else { start + c[0] };
        Listed { start, at: c[1], len: c[2], count: c[3] as usize, newest: c[4], oldest: c[5] }
    }).collect())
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
    let (heads, mut at) = heads(b)?;
    let mut out = Vec::with_capacity(heads.len());
    for h in heads {
        out.push(read_frame(b.get(at..at + h.len)?, h.count, from)?);
        at += h.len;
    }
    Some(out)
}

#[cfg(all(test, not(feature = "one-query")))]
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
