// SPDX-License-Identifier: AGPL-3.0-only
//! The build's head columns (js/goblin/columns.js): each tile's values of a key, all the tiles'
//! side by side. Of many tiles, which may have a tag, without reading each one's head.
use crate::tiles::Tag;
use crate::{host::Want, Res};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize)]
pub struct Said {
    pieces: Option<Pieces>,
}
#[derive(Deserialize)]
struct Pieces {
    columns: Columns,
}
/// Its directory: of each piece, the first line's key and tile, its first block's number and
/// place in the packs, and its own bytes, in `file`.
#[derive(Deserialize, Clone)]
pub struct Columns {
    file: String,
    pub parts: Vec<u64>,
    root: Vec<(String, u64, u64, u64, u64)>,
}
impl Said {
    pub fn columns(self) -> Option<Columns> {
        self.pieces.map(|p| p.columns).filter(|c| !c.root.is_empty())
    }
}

/// (js/goblin/themes.js DESCRIPTIVE: keys whose values a head doesn't keep.)
const DESCRIPTIVE: [&str; 29] = ["addr:", "name", "alt_name", "old_name", "official_name", "short_name", "loc_name", "source", "check_date", "opening_hours", "note", "description", "website", "phone", "email", "wikidata", "wikipedia", "ref", "operator", "brand", "survey", "fixme", "start_date", "height", "level", "gtfs", "network:wikidata", "operator:wikidata", "building:levels"];

struct Rd<'a>(&'a [u8]);
impl<'a> Rd<'a> {
    fn u(&mut self) -> Res<u64> {
        let (mut v, mut s) = (0u64, 0);
        loop {
            let (&b, rest) = self.0.split_first().filter(|_| s < 64).ok_or("the head columns: cut short")?;
            self.0 = rest;
            v |= ((b & 127) as u64) << s;
            s += 7;
            if b < 128 {
                return Ok(v);
            }
        }
    }
    fn s(&mut self) -> Res<&'a [u8]> {
        let n = self.u()? as usize;
        let (a, b) = self.0.split_at_checked(n).ok_or("the head columns: cut short")?;
        self.0 = b;
        Ok(a)
    }
}

/// The last of a sorted list that's at or before a key's line for a tile.
fn last<T>(list: &[T], key: &str, tile: u64, at: impl Fn(&T) -> (&str, u64)) -> usize {
    list.partition_point(|x| at(x) <= (key, tile)).max(1) - 1
}

impl Columns {
    /// Which of these tiles (by their numbers) may have records with all the tags: None, it
    /// can't say. (blocks: these ranges of the columns' packs, unpacked; read: files' bytes.)
    pub fn may(&self, tiles: &[u64], tags: &[Tag], read: impl Fn(&[Want]) -> Res<Vec<Vec<u8>>>, blocks: impl Fn(&[(u64, u64)]) -> Res<Vec<Vec<u8>>>) -> Res<Option<Vec<bool>>> {
        // (Keys in ASCII: in the same order whatever sorted them.)
        let tags: Vec<&Tag> = tags.iter().filter(|t| t.key.is_ascii() && !DESCRIPTIVE.iter().any(|d| t.key.starts_with(d))).collect();
        if tags.is_empty() {
            return Ok(None);
        }
        let mut pieces: BTreeMap<usize, Vec<(String, u64, u64, u64)>> = BTreeMap::new(); // [key, tile, at, bytes]
        let piece = |t: &Tag, tile| last(&self.root, &t.key, tile, |r| (&r.0, r.1));
        for t in &tags {
            for &tile in tiles {
                pieces.entry(piece(t, tile)).or_default();
            }
        }
        let starts: Vec<u64> = self.root.iter().scan(0, |at, r| { *at += r.4; Some(*at - r.4) }).collect();
        let raw = read(&pieces.keys().map(|&i| Want { file: self.file.clone(), at: starts[i], n: Some(self.root[i].4 as usize) }).collect::<Vec<_>>())?;
        for ((&i, lines), raw) in pieces.iter_mut().zip(raw) {
            let (mut r, mut at) = (Rd(&raw), self.root[i].3);
            while !r.0.is_empty() {
                let key = String::from_utf8_lossy(r.s()?).into_owned();
                let mut tile = 0;
                for _ in 0..r.u()? {
                    tile += r.u()?;
                    let n = r.u()?;
                    lines.push((key.clone(), tile, at, n));
                    at += n;
                }
            }
            if lines.is_empty() {
                return Err(format!("{}: an empty piece", self.file));
            }
        }
        let block = |t: &Tag, tile| {
            let lines = &pieces[&piece(t, tile)];
            let l = &lines[last(lines, &t.key, tile, |l| (&l.0, l.1))];
            (l.2, l.3)
        };
        let mut list: Vec<(u64, u64)> = tags.iter().flat_map(|t| tiles.iter().map(|&i| block(t, i))).collect();
        list.sort_unstable();
        list.dedup();
        let mut can: Vec<HashSet<u64>> = vec![HashSet::new(); tags.len()];
        for raw in blocks(&list)? {
            fits(&raw, &tags, &mut can)?;
        }
        Ok(Some(tiles.iter().map(|i| can.iter().all(|c| c.contains(i))).collect()))
    }
}

/// A block's tiles with a value that fits each tag, or one it doesn't keep, added to `can`.
fn fits(raw: &[u8], tags: &[&Tag], can: &mut [HashSet<u64>]) -> Res<()> {
    let mut r = Rd(raw);
    while !r.0.is_empty() {
        let key = r.s()?;
        let strings = (0..r.u()?).map(|_| r.s()).collect::<Res<Vec<_>>>()?;
        // (Which tags are of the key, and of its strings, those that fit.)
        let of: Vec<(usize, Vec<bool>)> = tags.iter().enumerate().filter(|(_, t)| t.key.as_bytes() == key).map(|(i, t)| (i, strings.iter().map(|s| t.fits(&String::from_utf8_lossy(s))).collect())).collect();
        let mut tile = 0;
        for _ in 0..r.u()? {
            let d = r.u()?;
            tile += d / 4;
            match d % 4 {
                0 => {
                    for _ in 0..r.u()? {
                        let (s, types, _) = (r.u()?, r.u()?, r.u()?);
                        if types % 2 == 1 {
                            (r.u()?, r.u()?);
                        }
                        // (0: none of the key; 1: a value, not kept.)
                        for (i, ok) in &of {
                            if s == 1 || s > 1 && ok.get(s as usize - 2) == Some(&true) {
                                can[*i].insert(tile);
                            }
                        }
                    }
                }
                1 => for _ in 0..r.u()? { r.u()?; },
                // (The huge shapes'.)
                3 => for _ in 0..r.u()? {
                    let (_, _, kind, _, _) = (r.u()?, r.u()?, r.u()?, r.u()?, r.u()?);
                    for _ in 0..r.u()? { (r.u()?, r.u()?); }
                    if kind % 2 == 1 { for _ in 0..4 { r.u()?; } }
                },
                _ => {
                    let v: Vec<Vec<Value>> = serde_json::from_slice(r.s()?).unwrap_or_default();
                    for (i, _) in &of {
                        if v.is_empty() || v.iter().any(|e| match e.first() { Some(Value::Null) => false, Some(Value::String(s)) => tags[*i].fits(s), _ => true }) {
                            can[*i].insert(tile);
                        }
                    }
                }
            }
        }
    }
    Ok(())
}
