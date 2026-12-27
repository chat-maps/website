// SPDX-License-Identifier: AGPL-3.0-only
//! A cut without its neighbours: of a tile or a block at the region's edge, only the records
//! whose box meets it. Each piece stays where the build has it, and as long: what's left of it,
//! then a skippable frame (zstd's, which every reader passes over), a hole in the file but for
//! which records were kept (goblin_rs::trim::said: its metadata is of all the build's, #1263). So nothing that
//! says where pieces are is made again; what says what they have (heads, a block's summary) says
//! what they may have, as ever.
use crate::cut::Region;
use crate::net::{each, in_parts, runs, Folder, RUN_MAX};
use goblin_rs::trim::{kept, said, Kept, HEADER, SKIPPED};
use furfle_sql::{tiledec, tiles::{Bigs, Row}, unpack::{unpack, Dicts}, Res};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use zstd::dict::EncoderDictionary;

/// A piece of a pack (where it starts, its bytes), and whether it's at the region's edge.
pub type Piece = (u64, u64, bool);
/// A trimmed piece's own frame, and what the skippable one after it says.
type Trimmed = (Vec<u8>, Vec<u8>);

pub struct Trimmer<'a> {
    pub to: &'a Folder,
    pub region: &'a Region,
    pub dicts: &'a Dicts,
    with: Mutex<HashMap<u32, Arc<EncoderDictionary<'static>>>>,
    /// The bytes skipped, in all.
    pub skipped: AtomicU64,
}
impl<'a> Trimmer<'a> {
    pub fn new(to: &'a Folder, region: &'a Region, dicts: &'a Dicts) -> Trimmer<'a> {
        Trimmer { to, region, dicts, with: Mutex::default(), skipped: AtomicU64::new(0) }
    }
    /// The pieces, kept, those at the edge trimmed: which of them have nothing left. (starts, stem:
    /// the pack's files, STEM.N.pack; done: told of the bytes each read has.)
    pub fn keep(&self, stem: &str, starts: &[u64], mut pieces: Vec<Piece>, part: impl Fn(u64) -> usize, done: impl Fn(u64, usize) + Sync) -> Res<HashSet<u64>> {
        pieces.sort_unstable();
        let list = runs(pieces.iter().map(|p| (p.0, p.1)).collect(), RUN_MAX, part);
        let (empty, count) = (Mutex::new(HashSet::new()), list.len());
        each(&list, |&(s, len)| {
            let files: Vec<(String, u64, u64)> = in_parts(starts, (s, len)).into_iter().map(|(i, at, n)| (format!("{stem}.{i}.pack"), at, n)).collect();
            let edge: Vec<Piece> = pieces[pieces.partition_point(|p| p.0 < s)..pieces.partition_point(|p| p.0 < s + len)].iter().copied().filter(|p| p.2 && p.1 > 0).collect();
            if edge.is_empty() {
                files.iter().try_for_each(|(f, at, n)| self.to.range(f, *at, *n).map(drop))?;
            } else {
                let mut b = files.iter().map(|(f, at, n)| self.to.read(f, *at, *n)).collect::<Res<Vec<_>>>()?.concat();
                let made = edge.par_iter().map(|&(at, n, _)| {
                    let was = &b[(at - s) as usize..(at + n - s) as usize];
                    self.piece(was).map_err(|e| format!("{stem}, at {at}: {e}"))
                }).collect::<Res<Vec<_>>>()?;
                for (&(at, n, _), (new, any)) in edge.iter().zip(made) {
                    if !any {
                        empty.lock().unwrap().insert(at);
                    }
                    if let Some((new, said)) = new {
                        self.skipped.fetch_add(n - (new.len() + said.len()) as u64, Relaxed);
                        let to = &mut b[(at - s) as usize..(at + n - s) as usize];
                        to.fill(0);
                        to[..new.len()].copy_from_slice(&new);
                        let after = &mut to[new.len()..];
                        let left = (after.len() - HEADER) as u32;
                        after[..4].copy_from_slice(&SKIPPED);
                        after[4..HEADER].copy_from_slice(&left.to_le_bytes());
                        after[HEADER..HEADER + said.len()].copy_from_slice(&said);
                    }
                }
                let mut from = 0;
                for (f, at, n) in files {
                    self.to.replace(&f, at, &b[from..from + n as usize])?;
                    from += n as usize;
                }
            }
            done(len, count);
            Ok(())
        })?;
        Ok(empty.into_inner().unwrap())
    }

    /// A piece's own frames, without the records that miss the region (None: as it is), and whether
    /// it has any that don't.
    fn piece(&self, b: &[u8]) -> Res<(Option<Trimmed>, bool)> {
        let raw = unpack(self.to, self.dicts, b)?;
        let tile = tiledec::decode(&raw, &|_, _| true);
        // (Of no box, or a huge shape's: by the box its record says.)
        let none = Bigs::default();
        let keep: Vec<bool> = tile.recs.iter().map(|r| Row::place(r, &none).is_none_or(|(_, _, b)| self.region.meets(&b))).collect();
        let any = keep.iter().any(|k| *k);
        // (Of the build's records, if a run before trimmed it: those it kept, less those not kept now.)
        let before = kept(b);
        let said = match &before {
            Kept::All => said(&keep),
            Kept::Some(were) if were.iter().filter(|k| **k).count() == keep.len() => {
                let mut now = keep.iter();
                said(&were.iter().map(|k| *k && *now.next().unwrap()).collect::<Vec<_>>())
            }
            _ => Vec::new(),
        };
        if keep.iter().all(|k| *k) {
            // (One trimmed by a run before, as it was.)
            let own = zstd::zstd_safe::find_frame_compressed_size(b).unwrap_or(b.len());
            return Ok(((before != Kept::All).then(|| (b[..own].to_vec(), said)), any));
        }
        let raw = goblin_rs::trim::trim(&raw, |i| keep[i]);
        let dict = zstd::zstd_safe::get_dict_id_from_frame(b).map(|id| self.dictionary(id.get())).transpose()?;
        // (Too near its old length for what's after it: at another level it's another length.)
        let fits = |z: &Vec<u8>| z.len() + HEADER + said.len() <= b.len();
        let pack = |level: Option<i32>| match (&dict, level) {
            (Some(d), None) => zstd::bulk::Compressor::with_prepared_dictionary(d)?.compress(&raw),
            (_, level) => zstd::bulk::compress(&raw, level.unwrap_or(LEVEL)),
        };
        for level in std::iter::once(None).chain([19, 12, 9, 3, 1].map(Some)) {
            let z = pack(level).map_err(|e: std::io::Error| format!("zstd: {e}"))?;
            if fits(&z) {
                return Ok((Some((z, said)), any));
            }
        }
        Ok((None, true))
    }
    /// A dictionary, to pack by.
    fn dictionary(&self, id: u32) -> Res<Arc<EncoderDictionary<'static>>> {
        let mut had = self.with.lock().unwrap();
        if let Some(d) = had.get(&id) {
            return Ok(d.clone());
        }
        let d = Arc::new(EncoderDictionary::copy(&self.to.whole(&format!("dicts/{id}.zdict"))?, LEVEL));
        had.insert(id, d.clone());
        Ok(d)
    }
}
/// (The packs' own: goblin-rs pack.rs.)
const LEVEL: i32 = 6;
