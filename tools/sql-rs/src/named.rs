// SPDX-License-Identifier: AGPL-3.0-only
//! names, addresses and crossings as tables of SQLite's: the name index's
//! rows, found by the start of a name, a house number and a street, or a box.
use crate::names::{self, cell_box, cell_of, norm, osm_of, Chunk, Entry, Names, Row, Table};
use crate::shapes::Place;
use crate::table::Engine;
use crate::vtab::{hash, bounds, result_said, result_text, text, Bounds, Ctx, Value, EQ, LIKE, WITHIN};
use crate::Res;
use rusqlite::ffi;
use std::collections::HashSet;
use std::ffi::{c_int, CStr};
use std::sync::Arc;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Which {
    Names,
    Addresses,
    Crossings,
}
use Which::*;
#[derive(Clone, Copy, PartialEq)]
enum Col { Name, Also, AlsoKey, Osm, Kind, Addr, Town(usize), Popularity, Size, Lon, Lat, Geom }
use Col::*;
impl Which {
    fn cols(self) -> &'static [Col] {
        match self {
            Names => &[Name, Also, AlsoKey, Osm, Kind, Addr, Town(0), Town(1), Town(2), Popularity, Size, Lon, Lat, Geom],
            Addresses => &[Name, Also, Addr, Osm, Kind, Town(0), Town(1), Town(2), Lon, Lat, Geom],
            Crossings => &[Name, Also, Town(0), Town(1), Town(2), Lon, Lat, Geom],
        }
    }
    fn needs(self) -> &'static str {
        match self {
            Names => "names needs a name: name = 'Tim Hortons', or name like 'tim hort%' (or the same on alias)",
            Addresses => "addresses needs a box: within(geom, 'Kitchener') or lon and lat ranges",
            Crossings => "crossings needs a street: a like 'king%' (and b like 'weber%', if you know it)",
        }
    }
}

/// The start of the key a column's condition says (tables.js startOf): of an =, which SQLite
/// checks after; or of a like, whose match is ours: a name's start, or a word's in it.
struct Start {
    key: String,
    check: bool,
    words: bool,
}
impl Start {
    fn new(v: &str, like: bool, words: bool) -> Res<Start> {
        if !like {
            return Ok(Start { key: norm(v), check: false, words: false });
        }
        let plain = |s: &str| !s.contains(['%', '_']);
        if let Some(w) = v.strip_prefix('%').and_then(|v| v.strip_suffix('%')).filter(|w| words && !w.is_empty() && plain(w)) {
            let key = norm(w);
            if !key.is_empty() {
                return Ok(Start { key, check: true, words: true });
            }
        }
        let s = v.strip_suffix('%').unwrap_or(v);
        if !plain(s) {
            return Err(format!("like '{v}': only the start of a name, then %, can be looked up ('king%'){}", if words { ", or a word in it, between %s ('%public library%')" } else { "" }));
        }
        Ok(Start { key: norm(s), check: true, words: false })
    }
    fn fits(&self, name: &str) -> bool {
        let k = norm(name);
        k.starts_with(&self.key) || (self.words && k.match_indices(&self.key).any(|(i, _)| i > 0 && k.as_bytes()[i - 1] == b' '))
    }
}

/// The most areas a name is looked up in without first reading which have it (Names::areas_with):
/// that's two reads, about as many as it'd save.
const AREAS_FEW: usize = 6;
/// The most cells of a box its addresses are read in.
/// (CELL_MAX: of an index from before its addresses were one table.)
const CELL_MAX: usize = 64;
const CELL_ALL: usize = 4096;
const FIRST: usize = 2; // (blocks: a limit's few rows)

struct Scan {
    table: Table,
    /// Each piece's start of a key: an area's, or a cell's in one.
    pieces: Vec<String>,
    at: usize,
    group: usize,
    /// Blocks of the piece before `at`, not read yet.
    rest: Vec<Entry>,
    first: Option<Start>,
    second: Option<Start>,
    /// An address's number, lower case: SQLite checks it after, this spares it the rest.
    number: Option<String>,
    /// A crossing's streets, as read under the other's name.
    swapped: bool,
    places: Vec<Arc<Place>>,
    bbox: Option<[f64; 4]>,
    aliases: bool,
    /// Rows once each: a name under each of its words that match, an address under each of its numbers.
    once: Option<HashSet<u64>>,
}
impl Scan {
    fn keeps(&self, w: Which, c: &Chunk, r: &Row) -> bool {
        if self.number.as_ref().is_some_and(|n| c.get(r, names::NAME).to_lowercase() != *n) {
            return false;
        }
        let p = [r.x as f64 / 1e7, r.y as f64 / 1e7];
        if self.bbox.is_some_and(|b| p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3]) || !self.places.iter().all(|o| o.has(p)) {
            return false;
        }
        let (mut a, mut b) = (c.get(r, names::NAME), c.get(r, names::ALSO));
        if w == Names {
            if self.second.is_none() && !b.is_empty() && !self.aliases {
                return false;
            }
            b = if b.is_empty() { a } else { b };
        }
        if self.swapped {
            std::mem::swap(&mut a, &mut b);
        }
        // (Crossings': under a pair's two names, so an = narrows too.)
        let fits = |s: &Option<Start>, v: &str| s.as_ref().is_none_or(|s| !(s.check || w == Crossings) || s.fits(v));
        fits(&self.first, a) && fits(&self.second, b)
    }
    fn done(&self) -> bool {
        self.rest.is_empty() && self.at >= self.pieces.len()
    }
    /// The next rows, in order: of a few blocks first if there's a limit, then of twice as many pieces each time.
    fn next(&mut self, n: &Names, w: Which, limited: bool) -> Res<Vec<(Arc<Chunk>, u32)>> {
        let mut blocks: Vec<(usize, Entry)> = std::mem::take(&mut self.rest).into_iter().map(|b| (self.at - 1, b)).collect();
        if blocks.is_empty() || !limited || self.group > 1 {
            let take = if limited { self.group } else { usize::MAX }.min(self.pieces.len() - self.at);
            let found = n.blocks(self.table, &self.pieces[self.at..self.at + take])?;
            let at = self.at;
            blocks.extend(found.into_iter().enumerate().flat_map(|(i, bs)| bs.into_iter().map(move |b| (at + i, b))));
            if limited && self.at == 0 && blocks.len() > FIRST {
                self.rest = blocks.split_off(FIRST).into_iter().map(|b| b.1).collect();
            } else if self.at > 0 {
                self.group *= 2;
            }
            self.at += take;
        } else {
            self.group *= 2;
        }
        let (of, each): (Vec<usize>, Vec<Entry>) = blocks.into_iter().unzip();
        let chunks = n.read(self.table, &each)?;
        use rayon::prelude::*;
        let kept: Vec<Vec<u32>> = chunks.par_iter().zip(&of).map(|(c, &p)| {
            let p = &self.pieces[p];
            c.rows.iter().enumerate().filter(|(_, r)| c.key(r).starts_with(p) && self.keeps(w, c, r)).map(|(i, _)| i as u32).collect()
        }).collect();
        let mut out = Vec::with_capacity(kept.iter().map(Vec::len).sum());
        for (c, is) in chunks.iter().zip(kept) {
            for i in is {
                if let Some(once) = &mut self.once {
                    let r = &c.rows[i as usize];
                    let of = |f| c.get(r, f);
                    let id = if w == Addresses { hash((of(names::NAME), of(names::ALSO), r.x, r.y)) }
                        else if of(names::OSM).is_empty() { hash((of(names::NAME), of(names::KIND), r.x, r.y, of(names::ALSO))) }
                        else { hash((of(names::OSM), of(names::ALSO))) };
                    if !once.insert(id) {
                        continue;
                    }
                }
                out.push((c.clone(), i));
            }
        }
        Ok(out)
    }
}

#[derive(Default)]
struct Asked {
    /// (Its text, and whether a like.)
    first: Option<(String, bool)>,
    second: Option<(String, bool)>,
    places: Vec<Arc<Place>>,
    bbox: Option<[f64; 4]>,
    /// Whether the query uses an address's city or kind, which the streets' table hasn't.
    more: bool,
    /// Rows under an alias too, with no alias asked for (refs_named's: a list's first value's).
    aliases: bool,
}
fn meet(a: Option<[f64; 4]>, b: [f64; 4]) -> [f64; 4] {
    a.map_or(b, |a| [a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])])
}
/// An area's id as its keys start.
fn pre(id: &str) -> String {
    if id.is_empty() { String::new() } else { format!("{id}~") }
}
/// The starts of the keys in the cells from one to another that `q`'s places are near.
fn in_cells(n: &Names, q: &Asked, (x0, y0): (i64, i64), (x1, y1): (i64, i64), key: &str) -> Vec<String> {
    let few = (x1 - x0 + 1) * (y1 - y0 + 1) <= 4;
    let mut pieces = Vec::new();
    for x in x0..=x1 {
        for y in y0..=y1 {
            let c = cell_box(x, y);
            // (A little more than the cell: its rows' points are the map's grid's.)
            let wide = [c[0] - 1e-5, c[1] - 1e-5, c[2] + 1e-5, c[3] + 1e-5];
            if !few && !q.places.iter().all(|p| p.near(&wide)) {
                continue;
            }
            pieces.extend(n.areas.iter().filter(|a| c[0] <= a.bbox[2] && c[2] >= a.bbox[0] && c[1] <= a.bbox[3] && c[3] >= a.bbox[1]).map(|a| format!("{}{}/{x}/{y}|{key}", pre(&a.id), names::ZOOM)));
        }
    }
    pieces
}
fn plan(n: &Names, w: Which, q: Asked) -> Res<Option<Scan>> {
    let bbox = q.places.iter().fold(q.bbox, |b, p| Some(meet(b, p.bbox)));
    if bbox.is_some_and(|b| !(b[0] <= b[2] && b[1] <= b[3])) {
        return Ok(None);
    }
    let touches = |a: &[f64; 4]| bbox.is_none_or(|b| b[0] <= a[2] && b[2] >= a[0] && b[1] <= a[3] && b[3] >= a[1]);
    // (Of those, with many, only those with a key that starts so: the areas table's, #1484. With a
    // few, as many reads as it'd save.)
    let areas = |key: &str| -> Res<Vec<String>> {
        let near: Vec<(usize, &names::Area)> = n.areas.iter().enumerate().filter(|(_, a)| touches(&a.bbox)).collect();
        let has = if near.len() > AREAS_FEW { n.areas_with(key)? } else { None };
        Ok(near.into_iter().filter(|(i, _)| has.is_none_or(|m| m >> i & 1 != 0)).map(|(_, a)| format!("{}{key}", pre(&a.id))).collect())
    };
    let start = |c: &Option<(String, bool)>| c.as_ref().map(|(v, like)| Start::new(v, *like, w == Names)).transpose();
    let (first, second) = (start(&q.first), start(&q.second)?);
    let scan = |table, pieces, first, second, swapped, once: bool| Ok(Some(Scan { table, pieces, at: 0, group: 1, rest: Vec::new(), first, second, number: None, swapped, places: q.places.clone(), bbox, aliases: q.aliases, once: once.then(HashSet::new) }));
    match w {
        Names => {
            let first = first?;
            let Some(by) = second.as_ref().or(first.as_ref()) else { return Err(w.needs().into()) };
            let (key, once) = (by.key.clone(), [&first, &second].iter().any(|s| s.as_ref().is_some_and(|s| s.words)));
            scan(Table::Names, areas(&key)?, first, second, false, once)
        }
        Crossings => {
            let first = first?;
            // (The areas table has the names table's keys, not crossings'.)
            let areas = |key: &str| n.areas.iter().filter(|a| touches(&a.bbox)).map(|a| format!("{}{key}", pre(&a.id))).collect::<Vec<_>>();
            let (a, b) = (first.as_ref().map(|s| areas(&s.key)), second.as_ref().map(|s| areas(&s.key)));
            // (Under either street: the one with less to read.)
            let size = |p: &Vec<String>| Ok::<_, String>(n.blocks(Table::Cross, p)?.iter().flatten().map(|b| b.n).sum::<usize>());
            let (pieces, swapped) = match (a, b) {
                (Some(a), Some(b)) => if size(&b)? < size(&a)? { (b, true) } else { (a, false) },
                (Some(a), None) => (a, false),
                (None, Some(b)) => (b, true),
                (None, None) => return Err(w.needs().into()),
            };
            scan(Table::Cross, pieces, first, second, swapped, false)
        }
        Addresses if n.has(Table::Addresses) => {
            // (By street, in each cell of the box; a number, of those.)
            let b = bbox.ok_or(w.needs())?;
            let ((x0, y0), (x1, y1)) = (cell_of(b[0], b[3]), cell_of(b[2], b[1]));
            let of = ((x1 - x0 + 1) * (y1 - y0 + 1)) as usize;
            if of > CELL_ALL {
                return Err(format!("addresses: that box is {of} cells, and at most {CELL_ALL} can be read: a smaller one"));
            }
            let pieces = in_cells(n, &q, (x0, y0), (x1, y1), second.as_ref().map_or("", |s| &s.key));
            let number = q.first.as_ref().map(|f| f.0.to_lowercase());
            Ok(scan(Table::Addresses, pieces, None, second, false, false)?.map(|s| Scan { number, ..s }))
        }
        Addresses => {
            // (An older index's, of three tables.)
            // (Its key as the build writes it: lower case, no spaces, not a name's.)
            let number = q.first.as_ref().map(|f| f.0.to_lowercase().split_whitespace().collect::<String>()).filter(|n| !n.is_empty());
            let street = second.as_ref().map_or("", |s| &s.key);
            let rest = number.as_ref().map_or(String::new(), |n| format!("{n} {street}"));
            let (mut table, mut key) = (Table::AddrCell, rest.clone());
            // (A street and no number: the streets' table, not every address in the cells.)
            if number.is_none() && !street.is_empty() && !q.more {
                (table, key) = (Table::AddrSt, street.to_string());
            }
            if let Some(b) = bbox {
                let ((x0, y0), (x1, y1)) = (cell_of(b[0], b[3]), cell_of(b[2], b[1]));
                let of = ((x1 - x0 + 1) * (y1 - y0 + 1)) as usize;
                if of <= CELL_MAX || (number.is_none() && of <= CELL_ALL) {
                    let pieces = in_cells(n, &q, (x0, y0), (x1, y1), &key);
                    return scan(table, pieces, None, second, false, true);
                }
                if number.is_none() {
                    return Err(format!("addresses: that box is {of} cells; without a house number, at most {CELL_ALL}"));
                }
                if street.is_empty() {
                    return Err(format!("addresses: that box is {of} cells; a house number alone needs at most {CELL_MAX}, or a street too: number = '10' and street like 'Downing%'"));
                }
            } else if number.is_none() {
                return Err(if street.is_empty() { w.needs() } else { "addresses: a street needs a box too (or a house number): street = 'Northlake Drive' and within(geom, 'Waterloo, Ontario')" }.into());
            }
            scan(Table::AddrAll, vec![rest], None, second, false, true)
        }
    }
}

/// A feature, and where its block is in the map's packs: its type (0 node, 1 way, 2 relation),
/// its id; the block's start, length and its place as the edits table counts it (tiles.rs src_of).
pub type Ref = (u8, i64, [u64; 3]);
/// A feature refs_named found: where its block is, whether its name tag is its row's name as
/// it's written (goblin-rs names: "=" SAME, "!" OTHER, none NONE: it has no name tag; of an
/// index from before that was said, UNSAID), that name, its row's popularity, and its row's
/// point (1e-7°) if it's the row's own feature (its first block's), not one it stands for (#1507).
pub type Found = (Ref, u8, Arc<str>, i64, Option<[i32; 2]>);
pub const SAME: u8 = 0;
pub const OTHER: u8 = 1;
pub const NONE: u8 = 2;
pub const UNSAID: u8 = u8::MAX;
/// How far from its row's point a feature it stands for may be (goblin-rs names): a line's
/// pieces in its SPAN square (0.02°), then rows within dedupe's 300 1e-5° of it. A little more.
pub const STANDS_WITHIN: f64 = 0.0235;

/// Whether the name index can look up a like's pattern (refs_named): 'king%', or no wildcard; not '%king%'.
pub fn has_start(like: &str) -> bool {
    !like.strip_suffix('%').unwrap_or(like).contains(['%', '_']) && like != "%"
}

/// Every feature of a name (like: of names starting so), and where its block is, by the name
/// index's rows under their whole names (names-11, #1331): each the feature's own block, and
/// those of the features it stands for (goblin-rs names REF_MARK). Of rows whose points are in
/// `bbox` (what it stands for: within STANDS_WITHIN of it, so a box that much bigger). A list,
/// "A;B", by its first value's rows (goblin-rs names has_refs). None: not a name it can say all
/// of (no letters, a like it can't look up), or more than `most` blocks. (`some`: its rows read a
/// few at a time, so that a name with more is given up on soon.)
pub fn refs_named(n: &Names, name: &str, like: bool, bbox: Option<[f64; 4]>, most: usize, some: bool) -> Res<Option<Vec<Found>>> {
    // (A like with no wildcard: an equals but for case, as the index's keys are.)
    let like = like && name.contains(['%', '_']);
    let start = if like { name.strip_suffix('%').unwrap_or(name) } else { name };
    let want = norm(start);
    if want.is_empty() || (like && (!name.ends_with('%') || start.contains(['%', '_']))) {
        return Ok(None);
    }
    // (Its first value's key: its whole name's, if it isn't a list. A like's: of its start.)
    let first = start.split(';').map(str::trim).find(|v| !v.is_empty()).unwrap_or(start);
    let (key, key_like) = if first.len() < start.len() { (format!("{first}%"), true) } else if like { (name.to_string(), true) } else { (name.to_string(), false) };
    if norm(first).is_empty() {
        return Ok(None);
    }
    let Some(mut scan) = plan(n, Names, Asked { first: Some((key, key_like)), bbox, aliases: true, ..Default::default() })? else { return Ok(Some(Vec::new())) };
    let (mut out, mut blocks) = (Vec::new(), HashSet::new());
    while !scan.done() {
        for (c, i) in scan.next(n, Names, some)? {
            let r = &c.rows[i as usize];
            let (got, at) = (norm(c.get(r, names::NAME)), c.get(r, names::REFS));
            if if like { !got.starts_with(&want) } else { got != want } {
                continue;
            }
            // (Without its blocks: under an alias, or a later word of its name, its feature's row
            // under its whole name has them, which this finds too. That row without: it can't
            // say where all are.)
            if at.is_empty() {
                let own = c.key(r).split_once('~').map_or(c.key(r), |k| k.1);
                if !c.get(r, names::ALSO).is_empty() || own != norm(c.get(r, names::NAME)) {
                    continue;
                }
                return Ok(None);
            }
            let mut last = None;
            let said: Arc<str> = c.get(r, names::NAME).into();
            // (Its popularity, as its feature's "@pop": the same QRank, #1483.)
            let pop = c.get(r, names::FLAGS).parse::<i64>().map_or(0, |f| f >> 2);
            for (k, one) in at.split(';').enumerate() {
                let (osm, block) = if k == 0 { (c.get(r, names::OSM), one) } else { one.split_once('@').unwrap_or((one, "")) };
                // (Its name's mark, before its block: none written, an index from before them.)
                let (tag, block) = match block.as_bytes().first() {
                    Some(b'=') => (Some(SAME), &block[1..]),
                    Some(b'!') => (Some(OTHER), &block[1..]),
                    _ if !n.marks => (Some(UNSAID), block),
                    _ => (Some(NONE), block),
                };
                let b = if block.is_empty() { last } else { refs_of(block) };
                let (Some(tag), Some(id), Some(b)) = (tag, id_of(osm), b) else { return Err(format!("the name index: a row's blocks aren't as it writes them: {at}")) };
                last = Some(b);
                blocks.insert((b[0], b[1]));
                out.push(((id.0, id.1, b), tag, said.clone(), pop, (k == 0).then_some([r.x, r.y])));
            }
            if blocks.len() > most {
                return Ok(None);
            }
        }
    }
    Ok(Some(out))
}
/// "start.length.src", base 36.
fn refs_of(s: &str) -> Option<[u64; 3]> {
    let mut it = s.split('.').map(|v| u64::from_str_radix(v, 36).ok());
    let b = [it.next()??, it.next()??, it.next()??];
    it.next().is_none().then_some(b)
}
/// "w1a2b" (base 36, as the index writes it): its type and id.
fn id_of(osm: &str) -> Option<(u8, i64)> {
    let t = "nwr".find(osm.get(..1)?)? as u8;
    Some((t, i64::from_str_radix(osm.get(1..)?, 36).ok()?))
}

// ---- SQLite's side

pub struct Cursor {
    scan: Option<Scan>,
    rows: Vec<(Arc<Chunk>, u32)>,
    i: usize,
    /// Rows whose towns are known, and how many to ask of next.
    towns: usize,
    ahead: usize,
}
impl Default for Cursor {
    fn default() -> Cursor {
        Cursor { scan: None, rows: Vec::new(), i: 0, towns: 0, ahead: 64 }
    }
}
impl Cursor {
    fn fill(&mut self, e: &Engine, w: Which) -> Res<()> {
        while self.i >= self.rows.len() {
            let Some(s) = self.scan.as_mut().filter(|s| !s.done()) else { return Ok(()) };
            self.rows = s.next(e.names()?, w, e.limited())?;
            (self.i, self.towns) = (0, 0);
        }
        Ok(())
    }
}

impl crate::vtab::Table for Which {
    type Cursor = Cursor;
    fn name(self) -> &'static CStr {
        match self { Names => c"names", Addresses => c"addresses", Crossings => c"crossings" }
    }
    fn schema(self) -> &'static CStr {
        match self {
            Names => c"CREATE TABLE x(name TEXT, alias TEXT, alias_key TEXT, osm TEXT, kind TEXT, addr TEXT, town TEXT, region TEXT, country TEXT, popularity INTEGER, size_m2 REAL, lon REAL, lat REAL, geom TEXT)",
            Addresses => c"CREATE TABLE x(number TEXT, street TEXT, city TEXT, osm TEXT, kind TEXT, town TEXT, region TEXT, country TEXT, lon REAL, lat REAL, geom TEXT)",
            Crossings => c"CREATE TABLE x(a TEXT, b TEXT, town TEXT, region TEXT, country TEXT, lon REAL, lat REAL, geom TEXT)",
        }
    }
    fn takes(self, op: c_int) -> bool {
        op == WITHIN
    }
    fn folds(self) -> bool {
        true
    }

    /// a the first column's =, A its like, b and B the second's, w within, and Bounds'.
    unsafe fn plan(self, _: &'static Engine, info: *mut ffi::sqlite3_index_info) -> String {
        let ii = &mut *info;
        let mut plan = String::new();
        // (='s first: with one, a like of the same column is SQLite's to check, as any past the first.)
        for likes in [false, true] {
            for i in 0..ii.nConstraint as usize {
                let c = &*ii.aConstraint.add(i);
                if c.usable == 0 {
                    continue;
                }
                let op = c.op as c_int;
                let (up, down) = bounds(op);
                let (l, ours) = match (c.iColumn, usize::try_from(c.iColumn).ok().and_then(|k| self.cols().get(k))) {
                    (0, _) if op == EQ && !likes && !plan.contains('a') => ('a', false),
                    (1, _) if op == EQ && !likes && !plan.contains('b') => ('b', false),
                    // (A like's start is the index's to find; the whole of it, like_fn's to check, its
                    // pattern a column's too: SQLite leaves an omitted one to us, #1297.)
                    (0, _) if op == LIKE && likes && self != Addresses && !plan.contains(['a', 'A']) => ('A', false),
                    (1, _) if op == LIKE && likes && !plan.contains(['b', 'B']) => ('B', false),
                    (_, Some(Geom)) if op == WITHIN && !likes => ('w', true),
                    (_, Some(Lon)) if up && !likes => ('x', false),
                    (_, Some(Lon)) if down && !likes => ('X', false),
                    (_, Some(Lat)) if up && !likes => ('y', false),
                    (_, Some(Lat)) if down && !likes => ('Y', false),
                    _ => continue,
                };
                plan.push(l);
                let u = &mut *ii.aConstraintUsage.add(i);
                u.argvIndex = plan.len() as c_int;
                u.omit = ours as u8;
            }
        }
        let enough = match self {
            Addresses => plan.contains(['a', 'w', 'x', 'X', 'y', 'Y']),
            _ => plan.contains(['a', 'A', 'b', 'B']),
        };
        // (An address's number with no box: only an older index's can be read so.)
        let far = self == Addresses && !plan.contains(['w', 'x', 'X', 'y', 'Y']);
        ii.estimatedCost = if enough && far { 1e6 } else if enough { 100.0 / (1.0 + plan.len() as f64) } else { 1e12 };
        ii.idxNum = (self == Addresses && ii.colUsed & 0b10100 != 0) as c_int;
        plan
    }

    unsafe fn filter(self, e: &'static Engine, c: &mut Cursor, more: c_int, letters: &[u8], args: &[Value]) -> Res<()> {
        *c = Cursor::default();
        let (mut q, mut b) = (Asked { more: more != 0, ..Default::default() }, Bounds::default());
        for (l, &v) in letters.iter().zip(args) {
            // (= or like NULL: nothing.)
            let Some(s) = text(v) else { return Ok(()) };
            match l {
                b'a' | b'A' => q.first = Some((s, *l == b'A')),
                b'b' | b'B' => q.second = Some((s, *l == b'B')),
                b'w' => q.places.push(e.outline(&s)?),
                _ => b.and(*l, v),
            }
        }
        q.bbox = b.0;
        let key = [&q.first, &q.second].into_iter().flatten().map(|a| a.0.as_str()).collect::<Vec<_>>().join(" ");
        let places = q.places.iter().map(|p| p.label.clone()).chain(b.0.map(|_| "a box".into())).collect();
        e.log.lock().unwrap().asked(self.name().to_str().unwrap_or(""), if key.is_empty() { "all".into() } else { key }, places, Vec::new());
        c.scan = plan(e.names()?, self, q)?;
        c.fill(e, self)
    }
    fn next(self, e: &'static Engine, c: &mut Cursor) -> Res<()> {
        c.i += 1;
        c.fill(e, self)
    }
    fn eof(self, c: &Cursor) -> bool {
        c.i >= c.rows.len()
    }
    /// By what a row is, not where in a read: an or is a read for each side, and SQLite tells
    /// which rows both had by their rowids, so those are ours to get right.
    fn rowid(self, c: &Cursor) -> i64 {
        let (k, i) = &c.rows[c.i];
        let r = &k.rows[*i as usize];
        let (a, b) = (k.get(r, names::NAME), k.get(r, names::ALSO));
        (match self {
            // (A thing at a point is one row to an or, whichever of its names each side found it by:
            // alias = 'UW' or name = 'University of Waterloo'.)
            Names if k.get(r, names::OSM).is_empty() => hash((a, k.get(r, names::KIND), r.x, r.y)),
            Names => hash((k.get(r, names::OSM), r.x, r.y)),
            _ if c.scan.as_ref().is_some_and(|s| s.swapped) => hash((b, a, r.x, r.y)),
            Addresses => hash((a, b, k.get(r, names::OSM), r.x, r.y)),
            _ => hash((a, b, r.x, r.y)),
        }) as i64
    }
    unsafe fn column(self, e: &'static Engine, c: &mut Cursor, ctx: Ctx, col: c_int) -> Res<()> {
        let n = e.names()?;
        let swapped = c.scan.as_ref().is_some_and(|s| s.swapped);
        let (k, i) = &c.rows[c.i];
        let r = &k.rows[*i as usize];
        let say = |s: &str| result_said(ctx, s);
        let of = |f| k.get(r, f);
        match self.cols()[col as usize] {
            Name => say(of(if swapped { names::ALSO } else { names::NAME })),
            Also if self == Names && of(names::ALSO).is_empty() => say(of(names::NAME)),
            Also => say(of(if swapped { names::NAME } else { names::ALSO })),
            AlsoKey => say(of(names::TAGGED).parse::<usize>().ok().and_then(|i| names::NAME_TAGS.get(i)).unwrap_or(&"")),
            Osm => say(&osm_of(of(names::OSM))),
            Kind => say(if of(names::KIND).is_empty() { "" } else { n.kind(if self == Names { Table::Names } else { Table::AddrAll }, of(names::KIND)) }),
            Addr => say(of(names::ADDR)),
            Town(part) => {
                if c.i >= c.towns {
                    // (This row's and the next ones', twice as many each time.)
                    let to = c.rows.len().min(c.i + c.ahead);
                    n.towns(&c.rows[c.i..to].iter().map(|(k, i)| k.get(&k.rows[*i as usize], names::TOWN)).collect::<Vec<_>>())?;
                    (c.towns, c.ahead) = (to, c.ahead * 2);
                }
                match n.town(of(names::TOWN)) {
                    Some(t) => say(&t[part]),
                    None => ffi::sqlite3_result_null(ctx),
                }
            }
            Popularity => match of(names::FLAGS).parse::<i64>() {
                Ok(v) => ffi::sqlite3_result_int64(ctx, v >> 2),
                Err(_) => ffi::sqlite3_result_null(ctx),
            },
            Size => match of(names::AREA).parse::<f64>() {
                Ok(v) => ffi::sqlite3_result_double(ctx, if v == 0.0 { 0.0 } else { crate::jsmath::round(libm::pow(2.0, v / n.area_steps)) }),
                Err(_) => ffi::sqlite3_result_null(ctx),
            },
            Lon => ffi::sqlite3_result_double(ctx, r.x as f64 / 1e7),
            Lat => ffi::sqlite3_result_double(ctx, r.y as f64 / 1e7),
            Geom => result_text(ctx, &crate::table::point_json(r.x, r.y)),
        }
        Ok(())
    }
}

/// Text as like compares it on these tables: lowercase, accents gone (NFKD's marks), so 'rhone'
/// is 'Rhône' (#1297). (Punctuation kept: the index's own key also drops it, norm.)
fn folded(s: &str) -> Vec<char> {
    use unicode_normalization::UnicodeNormalization;
    if s.is_ascii() {
        return s.chars().map(|c| c.to_ascii_lowercase()).collect();
    }
    s.nfkd().filter(|&c| !(c >= '\u{300}' && crate::classes::is_in(c, &crate::classes::MARK))).flat_map(char::to_lowercase).collect()
}
/// Whether a name matches a like's pattern: % any run, _ any one character, as SQLite's,
/// but folded.
fn like_folded(pattern: &str, s: &str) -> bool {
    let (p, s) = (folded(pattern), folded(s));
    // (The last % seen, and where in s it was: on a mismatch, it takes one more.)
    let (mut i, mut j, mut star): (usize, usize, Option<(usize, usize)>) = (0, 0, None);
    while j < s.len() {
        if i < p.len() && (p[i] == '_' || p[i] == s[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '%' {
            star = Some((i, j));
            i += 1;
        } else if let Some((si, sj)) = star {
            i = si + 1;
            j = sj + 1;
            star = Some((si, sj + 1));
        } else {
            return false;
        }
    }
    p[i..].iter().all(|&c| c == '%')
}
/// like(pattern, name), on the names tables' columns: like_folded.
pub unsafe extern "C" fn like_fn(ctx: Ctx, _: c_int, argv: *mut Value) {
    match (text(*argv), text(*argv.add(1))) {
        (Some(p), Some(s)) => ffi::sqlite3_result_int(ctx, like_folded(&p, &s) as c_int),
        _ => ffi::sqlite3_result_null(ctx),
    }
}

#[cfg(test)]
mod like_tests {
    #[test]
    fn a_like_with_a_start_is_looked_up() {
        for (l, is) in [("king%", true), ("king", true), ("%king%", false), ("%king", false), ("ki_g%", false), ("k%g%", false), ("%", false)] {
            assert_eq!(super::has_start(l), is, "{l:?}");
        }
    }
    #[test]
    fn like_ignores_case_and_accents() {
        for (p, s, is) in [
            ("rhone", "Rhône", true), ("Rhône", "rhone", true), ("RHONE", "Rhône", true), ("montreal", "Montréal", true),
            ("rh%", "Rhône Avenue", true), ("%avenue", "Rhône Avenue", true), ("rh_ne", "Rhône", true), ("%ô%", "Rhone", true),
            ("rhone", "Rhône Avenue", false), ("rhône%", "Rhin", false), ("straße", "Strasse", false), ("a%b%c", "aXbYc", true), ("a%b%c", "aXcYb", false),
            ("", "", true), ("%", "", true), ("_", "", false), ("zürich", "Zurich", true), ("кофе", "Кофе", true),
        ] {
            assert_eq!(super::like_folded(p, s), is, "{p:?} like {s:?}");
        }
    }
}
