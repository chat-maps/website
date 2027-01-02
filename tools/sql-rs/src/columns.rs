// SPDX-License-Identifier: AGPL-3.0-only
//! The build's head columns (js/goblin/columns.js): each tile's values of a key, all the tiles'
//! side by side. Which parts of which tiles may have a tag, without reading each one's head.
use std::borrow::Cow;
use crate::tiles::Tag;
use crate::{host::Want, Res};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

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
#[derive(Deserialize)]
pub struct Columns {
    file: String,
    pub parts: Vec<u64>,
    root: Vec<(String, u64, u64, u64, u64)>,
    /// Its pieces read before: their lines.
    #[serde(skip)]
    pieces: Mutex<HashMap<usize, Arc<Vec<Line>>>>,
}
/// Where a key's column starts, or goes on from a tile: [key, tile, at, bytes].
type Line = (String, u64, u64, u64);
/// The tiles' huge shapes' column (js/goblin/columns.js BIG): no OSM key.
const BIG: &str = "\0big";
/// A huge shape, as a tile's head lists it: its feature's type and id, its kind, where it is and its length.
pub type Huge = (u8, i64, String, i64, usize);
impl Said {
    pub fn columns(self) -> Option<Columns> {
        self.pieces.map(|p| p.columns).filter(|c| !c.root.is_empty())
    }
}

/// (js/goblin/themes.js DESCRIPTIVE: keys whose values a head doesn't keep.)
const DESCRIPTIVE: [&str; 29] = ["addr:", "name", "alt_name", "old_name", "official_name", "short_name", "loc_name", "source", "check_date", "opening_hours", "note", "description", "website", "phone", "email", "wikidata", "wikipedia", "ref", "operator", "brand", "survey", "fixme", "start_date", "height", "level", "gtfs", "network:wikidata", "operator:wikidata", "building:levels"];

/// Whether the columns say a tag's key. (Keys in ASCII: in the same order whatever sorted them.)
fn own_key(t: &Tag) -> bool {
    t.key.is_ascii() && !DESCRIPTIVE.iter().any(|d| t.key.starts_with(d))
}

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
    /// Which parts of these tiles (by their numbers) may have records with all the tags, of each
    /// list of them, as theme bits: None, it can't say. (blocks: these ranges of the columns' packs, unpacked; read: files' bytes.)
    pub fn needs(&self, tiles: &[u64], each: &[&[Tag]], read: impl Fn(&[Want]) -> Res<Vec<Vec<u8>>>, blocks: impl Fn(&[(u64, u64)]) -> Res<Vec<Vec<u8>>>) -> Res<Vec<Option<Vec<u64>>>> {
        // (Keys in ASCII: in the same order whatever sorted them.)
        let (of, tags): (Vec<usize>, Vec<&Tag>) = each.iter().enumerate().flat_map(|(i, tags)| tags.iter().map(move |t| (i, t))).filter(|(_, t)| own_key(t)).unzip();
        if tags.is_empty() {
            return Ok(vec![None; each.len()]);
        }
        let mut can: Vec<HashMap<u64, u64>> = vec![HashMap::new(); tags.len()];
        for raw in blocks(&self.blocks(&tags.iter().map(|t| &*t.key).collect::<Vec<_>>(), tiles, read)?)? {
            // (Which tags are of the key, and of its strings, those that fit.)
            let mut fit: Vec<(usize, Vec<bool>)> = Vec::new();
            lines(&raw, |x| match x {
                Item::Key(key, strings) => fit = tags.iter().enumerate().filter(|(_, t)| t.key.as_bytes() == key).map(|(i, t)| (i, strings.iter().map(|s| t.fits(&String::from_utf8_lossy(s))).collect())).collect(),
                Item::Entry(tile, e) => for (i, ok) in &fit {
                    let need = match &e {
                        Entry::Kept(s, themes) if *s == 1 || *s > 1 && ok.get(*s as usize - 2) == Some(&true) => *themes,
                        Entry::Json(v) if v.is_empty() => u64::MAX,
                        Entry::Json(v) => v.iter().filter(|e| match e.first() { Some(Value::Null) => false, Some(Value::String(s)) => tags[*i].fits(s), _ => true })
                            .fold(0, |m, e| m | e.get(2).and_then(Value::as_u64).unwrap_or(u64::MAX)),
                        _ => 0,
                    };
                    *can[*i].entry(tile).or_default() |= need;
                },
                Item::Huge(..) => {}
            })?;
        }
        // (Parts with some record of each: maybe not one of them all.)
        Ok((0..each.len()).map(|e| {
            let own: Vec<_> = of.iter().zip(&can).filter(|c| *c.0 == e).map(|c| c.1).collect();
            (!own.is_empty()).then(|| tiles.iter().map(|i| own.iter().fold(u64::MAX, |m, c| m & c.get(i).copied().unwrap_or(0))).collect())
        }).collect())
    }
    /// The blocks with these keys' lines for these tiles.
    pub fn blocks(&self, keys: &[&str], tiles: &[u64], read: impl Fn(&[Want]) -> Res<Vec<Vec<u8>>>) -> Res<Vec<(u64, u64)>> {
        let piece = |k: &str, tile| last(&self.root, k, tile, |r| (&r.0, r.1));
        let mut pieces: BTreeMap<usize, Arc<Vec<Line>>> = BTreeMap::new();
        let mut held = self.pieces.lock().unwrap();
        let mut want: Vec<usize> = keys.iter().flat_map(|k| tiles.iter().map(move |&t| piece(k, t))).collect();
        want.sort_unstable();
        want.dedup();
        let new: Vec<usize> = want.iter().copied().filter(|i| !held.contains_key(i)).collect();
        let raw = read(&new.iter().map(|&i| self.want_of(i)).collect::<Vec<_>>())?;
        for (&i, raw) in new.iter().zip(raw) {
            held.insert(i, Arc::new(self.lines_of(i, &raw)?));
        }
        pieces.extend(want.into_iter().map(|i| (i, held[&i].clone())));
        let mut list: Vec<(u64, u64)> = keys.iter().flat_map(|k| tiles.iter().map(|&tile| {
            let lines = &pieces[&piece(k, tile)];
            let l = &lines[last(lines, k, tile, |l| (&l.0, l.1))];
            (l.2, l.3)
        }).collect::<Vec<_>>()).collect();
        list.sort_unstable();
        list.dedup();
        Ok(list)
    }
    /// A piece of the directory's read.
    fn want_of(&self, i: usize) -> Want {
        let at: u64 = self.root[..i].iter().map(|r| r.4).sum();
        Want { file: self.file.clone(), at, n: Some(self.root[i].4 as usize) }
    }
    /// A piece of the directory, as it's read (unpacked): its lines.
    fn lines_of(&self, i: usize, raw: &[u8]) -> Res<Vec<Line>> {
        let (mut r, mut at, mut lines) = (Rd(raw), self.root[i].3, Vec::new());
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
        Ok(lines)
    }
    /// The directory's pieces of these tags' keys, every tile's, not read yet: to read with the
    /// tiles' list, before it's known which tiles (#1514). None of a key with more than AHEAD.
    pub fn ahead(&self, tags: &[&Tag]) -> Vec<(usize, Want)> {
        const AHEAD: usize = 4;
        let held = self.pieces.lock().unwrap();
        let mut out: Vec<usize> = tags.iter().filter(|t| own_key(t)).flat_map(|t| {
            let (a, b) = (last(&self.root, &t.key, 0, |r| (&r.0, r.1)), last(&self.root, &t.key, u64::MAX, |r| (&r.0, r.1)));
            if b - a < AHEAD { a..b + 1 } else { 0..0 }
        }).filter(|i| !held.contains_key(i)).collect();
        out.sort_unstable();
        out.dedup();
        out.into_iter().map(|i| (i, self.want_of(i))).collect()
    }
    /// Those, read.
    pub fn read_ahead(&self, got: impl Iterator<Item = (usize, Vec<u8>)>) -> Res<()> {
        let mut held = self.pieces.lock().unwrap();
        for (i, raw) in got {
            let lines = self.lines_of(i, &raw)?;
            held.entry(i).or_insert_with(|| Arc::new(lines));
        }
        Ok(())
    }
    /// The blocks with these tiles' huge shapes: for `huge`, once read.
    pub fn huge_blocks(&self, tiles: &[u64], read: impl Fn(&[Want]) -> Res<Vec<Vec<u8>>>) -> Res<Vec<(u64, u64)>> {
        self.blocks(&[BIG], tiles, read)
    }
}
/// The huge shapes a block lists, by their tiles' numbers.
pub fn huge(raw: &[u8], out: &mut HashMap<u64, Vec<Huge>>) -> Res<()> {
    lines(raw, |x| if let Item::Huge(tile, h) = x { out.entry(tile).or_default().push(h) })
}

enum Entry {
    /// Which value (0: none of the key; 1: one, not kept; else 2 and its string's place), and the themes with it.
    Kept(u64, u64),
    Json(Vec<Vec<Value>>),
}
/// What a block has, in order: a key and its strings, then its tiles' entries, or huge shapes.
enum Item<'a> {
    Key(&'a [u8], &'a [&'a [u8]]),
    Entry(u64, Entry),
    Huge(u64, Huge),
}
fn lines(raw: &[u8], mut each: impl FnMut(Item)) -> Res<()> {
    let mut r = Rd(raw);
    while !r.0.is_empty() {
        let key = r.s()?;
        let strings = (0..r.u()?).map(|_| r.s()).collect::<Res<Vec<_>>>()?;
        each(Item::Key(key, &strings));
        let mut tile = 0;
        for _ in 0..r.u()? {
            let d = r.u()?;
            tile += d / 4;
            match d % 4 {
                0 => {
                    for _ in 0..r.u()? {
                        let (s, types, themes) = (r.u()?, r.u()?, r.u()?);
                        if types % 2 == 1 {
                            (r.u()?, r.u()?);
                        }
                        each(Item::Entry(tile, Entry::Kept(s, themes)));
                    }
                }
                1 => for _ in 0..r.u()? { r.u()?; },
                3 => for _ in 0..r.u()? {
                    let (t, id, kind, at, len) = (r.u()?, r.u()?, r.u()?, r.u()?, r.u()?);
                    for _ in 0..r.u()? { (r.u()?, r.u()?); }
                    if kind % 2 == 1 { for _ in 0..4 { r.u()?; } }
                    let kind = strings.get(kind as usize / 2).map(|k| String::from_utf8_lossy(k).into_owned()).ok_or("the head columns: a huge shape of no kind")?;
                    each(Item::Huge(tile, (t as u8, id as i64, kind, at as i64, len as usize)));
                },
                _ => {
                    let raw = r.s()?;
                    if key == BIG.as_bytes() {
                        // (As a head has them: one before its tile, say.)
                        for h in shapes(raw)? {
                            each(Item::Huge(tile, h));
                        }
                    } else {
                        each(Item::Entry(tile, Entry::Json(serde_json::from_slice(raw).unwrap_or_default())));
                    }
                }
            }
        }
    }
    Ok(())
}
/// A head's list of its huge shapes: [type, id, kind, where, length, its tags, its box] each,
/// the last two (most of its bytes) read past.
pub fn shapes(raw: &[u8]) -> Res<Vec<Huge>> {
    let list: Vec<One> = serde_json::from_slice(raw).map_err(|e| format!("a tile's huge shapes: {e}"))?;
    Ok(list.into_iter().map(|b| b.0).collect())
}
struct One(Huge);
impl<'de> Deserialize<'de> for One {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<One, D::Error> {
        struct V;
        impl<'de> serde::de::Visitor<'de> for V {
            type Value = One;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a huge shape")
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut a: A) -> Result<One, A::Error> {
                let short = || serde::de::Error::custom("a huge shape cut short");
                let t: Cow<str> = a.next_element()?.ok_or_else(short)?;
                let id = a.next_element()?.ok_or_else(short)?;
                let kind = a.next_element()?.ok_or_else(short)?;
                let at: Option<i64> = a.next_element()?.ok_or_else(short)?;
                let len = a.next_element()?.ok_or_else(short)?;
                while a.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(One((["n", "w", "r"].iter().position(|x| *x == t).unwrap_or(0) as u8, id, kind, at.unwrap_or(0), len)))
            }
        }
        d.deserialize_seq(V)
    }
}
