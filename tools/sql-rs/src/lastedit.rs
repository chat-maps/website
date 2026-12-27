// SPDX-License-Identifier: AGPL-3.0-only
//! Each row's last edit and version (#1171), pois' `edited` and `version`: the build's metadata
//! (goblin-rs meta.rs), of the tile pack's blocks (index.json's meta) and the by-kind copy's
//! (kinds.meta). A row's block is its decoded tile's `src` (of_tile, of_copy; 0: none known),
//! its record's place in it `n`. None for a build without EDITS,
//! or a region's cut of one or from before #1263.
use crate::edited::{self, Listed, Meta};
use crate::host::{Host, Once, Want};
use crate::Res;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
pub struct TileIx {
    from: String,
    files: Vec<TileFile>,
    tiles: String,
}
#[derive(Deserialize)]
struct TileFile {
    file: String,
    tile: u64,
}
#[derive(Deserialize)]
pub struct KindsIx {
    from: String,
    files: Vec<KindsFile>,
    list: String,
    top: String,
}
#[derive(Deserialize)]
struct KindsFile {
    file: String,
    start: u64,
}

const COPY: u64 = 1 << 63;
/// A tile pack's block's source: its tile's place among the pack's tiles, its own among the tile's.
pub fn of_tile(tile: u64, block: u32) -> u64 {
    1 + (tile << 20 | block as u64)
}
/// The by-kind copy's block's (or coarse twin's): where it starts in the copy's pack.
pub fn of_copy(start: u64) -> u64 {
    COPY | start
}
/// (Of the blocks held, at most this many records: the next read, all of them read again.)
const HELD: usize = 4_000_000;

type Block = Arc<Vec<Option<Meta>>>;
pub struct Edits {
    tiles: Option<(TileIx, i64)>,
    kinds: Option<(KindsIx, i64)>,
    /// Each tile's metadata: its file, where in it, its bytes.
    places: Once<Vec<(usize, u64, u64)>>,
    /// The copy's list's pages: each one's first block's start, where it is, its bytes.
    top: Once<Vec<(u64, u64, u64)>>,
    pages: Mutex<HashMap<usize, Arc<Vec<Listed>>>>,
    blocks: Mutex<(HashMap<u64, Block>, usize)>,
}

impl Edits {
    pub fn new(tiles: Option<TileIx>, kinds: Option<KindsIx>) -> Edits {
        let from = |s: &str| edited::parse_time(s);
        Edits {
            tiles: tiles.and_then(|t| Some((from(&t.from)?, t)).map(|(f, t)| (t, f))),
            kinds: kinds.and_then(|k| Some((from(&k.from)?, k)).map(|(f, k)| (k, f))),
            places: Once::default(),
            top: Once::default(),
            pages: Default::default(),
            blocks: Default::default(),
        }
    }
    /// Whether the build has any.
    pub fn any(&self) -> bool {
        self.tiles.is_some() || self.kinds.is_some()
    }
    /// A record's, if its block's been read (ready).
    pub fn of(&self, src: u64, n: u32) -> Option<Option<Meta>> {
        if src == 0 {
            return Some(None);
        }
        let b = self.blocks.lock().unwrap();
        b.0.get(&src).map(|m| m.get(n as usize).copied().flatten())
    }
    /// These blocks' metadata read, those not yet: together, so that a host far away is asked once.
    pub fn ready(&self, host: &dyn Host, srcs: &[u64]) -> Res<()> {
        let mut want: Vec<u64> = {
            let b = self.blocks.lock().unwrap();
            srcs.iter().copied().filter(|&s| s != 0 && !b.0.contains_key(&s)).collect()
        };
        want.sort_unstable();
        want.dedup();
        let (copy, tiles): (Vec<u64>, Vec<u64>) = want.into_iter().partition(|s| s & COPY != 0);
        let mut got: Vec<(u64, Block)> = Vec::new();
        if !tiles.is_empty() {
            got.extend(self.tiles_ready(host, &tiles)?);
        }
        if !copy.is_empty() {
            got.extend(self.copy_ready(host, &copy)?);
        }
        let mut b = self.blocks.lock().unwrap();
        let n: usize = got.iter().map(|g| g.1.len()).sum();
        if b.1 + n > HELD {
            *b = Default::default();
        }
        b.1 += n;
        // (A block read but not known: none of it, so it's not asked for again.)
        for s in srcs.iter().filter(|&&s| s != 0) {
            b.0.entry(*s).or_default();
        }
        b.0.extend(got);
        Ok(())
    }

    fn tiles_ready(&self, host: &dyn Host, srcs: &[u64]) -> Res<Vec<(u64, Block)>> {
        let Some((ix, from)) = &self.tiles else { return Ok(Vec::new()) };
        let places = self.places.get(|| {
            let lens = edited::varints(&zstd::decode_all(&host.read(&ix.tiles, 0, None)?[..]).map_err(|e| format!("{}: {e}", ix.tiles))?).ok_or_else(|| format!("{}: not varints", ix.tiles))?;
            let (mut out, mut at, mut f) = (Vec::with_capacity(lens.len()), 0, 0);
            for (i, len) in lens.into_iter().enumerate() {
                while ix.files.get(f + 1).is_some_and(|n| n.tile <= i as u64) {
                    (f, at) = (f + 1, 0);
                }
                out.push((f, at, len));
                at += len;
            }
            Ok(out)
        })?;
        let tile = |s: u64| (s - 1) >> 20;
        let mut tiles: Vec<u64> = srcs.iter().map(|&s| tile(s)).filter(|&t| places.get(t as usize).is_some_and(|p| p.2 > 0)).collect();
        tiles.dedup();
        let want: Vec<Want> = tiles.iter().map(|&t| { let (f, at, n) = places[t as usize]; Want { file: ix.files[f].file.clone(), at, n: Some(n as usize) } }).collect();
        let got = host.read_all(&want)?;
        let mut out = Vec::new();
        for (t, b) in tiles.iter().zip(got) {
            let blocks = edited::read_tile(&b, *from).ok_or_else(|| format!("{}: tile {t}'s metadata, not as it should be", ix.files[places[*t as usize].0].file))?;
            out.extend(blocks.into_iter().enumerate().map(|(k, m)| (of_tile(*t, k as u32), Arc::new(m))));
        }
        Ok(out)
    }

    fn copy_ready(&self, host: &dyn Host, srcs: &[u64]) -> Res<Vec<(u64, Block)>> {
        let Some((ix, from)) = &self.kinds else { return Ok(Vec::new()) };
        let top = self.top.get(|| {
            let t = edited::read_top(&zstd::decode_all(&host.read(&ix.top, 0, None)?[..]).map_err(|e| format!("{}: {e}", ix.top))?).ok_or_else(|| format!("{}: not as it should be", ix.top))?;
            let mut at = 0;
            Ok(t.into_iter().map(|(first, len)| { at += len; (first, at - len, len) }).collect())
        })?;
        let page_of = |start: u64| top.partition_point(|p| p.0 <= start).checked_sub(1);
        let mut pages: Vec<usize> = srcs.iter().filter_map(|&s| page_of(s & !COPY)).collect();
        pages.dedup();
        let missing: Vec<usize> = { let p = self.pages.lock().unwrap(); pages.iter().copied().filter(|i| !p.contains_key(i)).collect() };
        let got = host.read_all(&missing.iter().map(|&i| Want { file: ix.list.clone(), at: top[i].1, n: Some(top[i].2 as usize) }).collect::<Vec<_>>())?;
        {
            let mut p = self.pages.lock().unwrap();
            for (i, b) in missing.iter().zip(got) {
                let page = edited::read_page(&zstd::decode_all(&b[..]).map_err(|e| format!("{}: {e}", ix.list))?).ok_or_else(|| format!("{}: a page not as it should be", ix.list))?;
                p.insert(*i, Arc::new(page));
            }
        }
        // (Each block's entry; a twin's frame is its block's, read once.)
        let mut listed: Vec<(u64, Listed)> = Vec::new();
        {
            let p = self.pages.lock().unwrap();
            for &s in srcs {
                let start = s & !COPY;
                let Some(page) = page_of(start).and_then(|i| p.get(&i)) else { continue };
                if let Ok(j) = page.binary_search_by_key(&start, |l| l.start) {
                    listed.push((s, page[j]));
                }
            }
        }
        let mut frames: Vec<(u64, u64)> = listed.iter().filter(|l| l.1.len > 0).map(|l| (l.1.at, l.1.len)).collect();
        frames.sort_unstable();
        frames.dedup();
        let file_of = |at: u64| ix.files.partition_point(|f| f.start <= at).max(1) - 1;
        let got = host.read_all(&frames.iter().map(|&(at, n)| { let f = file_of(at); Want { file: ix.files[f].file.clone(), at: at - ix.files[f].start, n: Some(n as usize) } }).collect::<Vec<_>>())?;
        let bytes: HashMap<u64, Vec<u8>> = frames.iter().map(|f| f.0).zip(got).collect();
        listed.into_iter().map(|(s, l)| {
            let z = if l.len > 0 { &bytes[&l.at][..] } else { &[][..] };
            let m = edited::read_frame(z, l.count, *from).ok_or_else(|| format!("{}: a block's metadata not as it should be", ix.list))?;
            Ok((s, Arc::new(m)))
        }).collect()
    }
}
