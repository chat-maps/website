// SPDX-License-Identifier: AGPL-3.0-only
//! names, addresses and crossings as tables of SQLite's: the name index's
//! rows, found by the start of a name, a house number and a street, or a box.
use crate::names::{self, cell_box, cell_of, norm, osm_of, Chunk, Entry, Names, Row, Table};
use crate::shapes::Place;
use crate::table::Engine;
use crate::vtab::{hash, bounds, result_said, result_text, text, Bounds, Ctx, Value, EQ, LIKE, MATCH, WITHIN};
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

/// What names needs, of an index with a words table.
const NEEDS_WORD: &str = "names needs a word to look up: name match 'church', or name = 'Tim Hortons' (or the same on alias). A like only narrows what those find";

/// A match's words, as SQLite's full-text search has them: each in the name, in any order;
/// those in double quotes side by side in it.
#[derive(Debug, PartialEq)]
struct Match(Vec<String>);
impl Match {
    fn new(v: &str) -> Res<Match> {
        let mut parts = Vec::new();
        for (i, part) in v.split('"').enumerate() {
            if i % 2 == 1 {
                parts.push(norm(part));
                continue;
            }
            for w in part.split_whitespace() {
                if w.contains('*') {
                    return Err(format!("match '{v}': only whole words can be looked up, not the start of one ({w})"));
                }
                if w == "OR" || w == "NOT" {
                    return Err(format!("match '{v}': no {w} in a match: use SQL's ({}), or write {} for the word", if w == "OR" { "name match 'a' or name match 'b'" } else { "name match 'a' and not name match 'b'" }, w.to_lowercase()));
                }
                if w != "AND" {
                    parts.push(norm(w));
                }
            }
        }
        if v.matches('"').count() % 2 == 1 {
            return Err(format!("match '{v}': a \" that isn't closed"));
        }
        parts.retain(|p| !p.is_empty());
        if parts.is_empty() {
            return Err(format!("match '{v}': no word in it to look up"));
        }
        Ok(Match(parts))
    }
    fn fits(&self, name: &str) -> bool {
        let k = format!(" {} ", norm(name));
        self.0.iter().all(|p| k.contains(&format!(" {p} ")))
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

/// The most cells of a box its addresses are read in.
/// (CELL_MAX: of an index from before its addresses were one table.)
const CELL_MAX: usize = 64;
const CELL_ALL: usize = 4096;
/// The most cells a box's names are read by.
const COVER: usize = 16;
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
    /// Names' matches: each, and whether of the alias.
    matches: Vec<(bool, Match)>,
    /// An address's number, lower case: SQLite checks it after, this spares it the rest.
    number: Option<String>,
    /// A crossing's streets, as read under the other's name.
    swapped: bool,
    places: Vec<Arc<Place>>,
    bbox: Option<[f64; 4]>,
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
            if self.second.is_none() && !self.matches.iter().any(|m| m.0) && !b.is_empty() {
                return false;
            }
            b = if b.is_empty() { a } else { b };
            if !self.matches.iter().all(|(alias, m)| m.fits(if *alias { b } else { a })) {
                return false;
            }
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
    /// (Whether of the alias.)
    matches: Vec<(bool, String)>,
    places: Vec<Arc<Place>>,
    bbox: Option<[f64; 4]>,
    /// Whether the query uses an address's city or kind, which the streets' table hasn't.
    more: bool,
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
    let areas = |key: &str| n.areas.iter().filter(|a| touches(&a.bbox)).map(|a| format!("{}{key}", pre(&a.id))).collect::<Vec<_>>();
    let start = |c: &Option<(String, bool)>| c.as_ref().map(|(v, like)| Start::new(v, *like, w == Names)).transpose();
    let (first, second) = (start(&q.first), start(&q.second)?);
    let scan = |table, pieces, first, second, swapped, once: bool| Ok(Some(Scan { table, pieces, at: 0, group: 1, rest: Vec::new(), first, second, matches: Vec::new(), number: None, swapped, places: q.places.clone(), bbox, once: once.then(HashSet::new) }));
    match w {
        Names if n.has(Table::Words) => {
            // (Under the word of its name with the least to read, in a few cells of the box.)
            let first = first?;
            let matches = q.matches.iter().map(|(alias, v)| Ok((*alias, Match::new(v)?))).collect::<Res<Vec<_>>>()?;
            // (Its rows are under the alias's words, where there's one: with an alias asked, by those.)
            let alias = second.is_some() || matches.iter().any(|m| m.0);
            let by = matches.iter().filter(|m| m.0 == alias).flat_map(|m| m.1 .0.iter()).chain(if alias { &second } else { &first }.iter().map(|s| &s.key));
            let mut words: Vec<&str> = by.flat_map(|k| k.split(' ')).filter(|w| !w.is_empty()).collect();
            let cells = bbox.map_or(vec![String::new()], |b| names::cover(b, n.word_zoom(), COVER, |c| q.places.iter().all(|p| p.near(c))));
            words.sort_unstable();
            words.dedup();
            let mut best: Option<(usize, Vec<String>)> = None;
            for word in words {
                let pieces: Vec<String> = cells.iter().map(|c| format!("{word}|{c}")).collect();
                let mut blocks: Vec<Entry> = n.blocks(Table::Words, &pieces)?.into_iter().flatten().collect();
                blocks.sort_by_key(Entry::place);
                blocks.dedup_by_key(|b| b.place());
                let size = blocks.iter().map(|b| b.n).sum();
                if best.as_ref().is_none_or(|b| size < b.0) {
                    best = Some((size, pieces));
                }
            }
            let Some((_, pieces)) = best else { return Err(NEEDS_WORD.into()) };
            Ok(scan(Table::Words, pieces, first, second, false, true)?.map(|s| Scan { matches, ..s }))
        }
        Names => {
            let first = first?;
            let Some(by) = second.as_ref().or(first.as_ref()) else { return Err(w.needs().into()) };
            let (key, once) = (by.key.clone(), [&first, &second].iter().any(|s| s.as_ref().is_some_and(|s| s.words)));
            scan(Table::Names, areas(&key), first, second, false, once)
        }
        Crossings => {
            let first = first?;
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

    /// a the first column's =, A its like, m its matches, b, B and M the second's, w within, and
    /// Bounds'. (With a words table, names' likes are SQLite's alone: they find nothing to read.)
    unsafe fn plan(self, e: &'static Engine, info: *mut ffi::sqlite3_index_info) -> String {
        let ii = &mut *info;
        let mut plan = String::new();
        let words = self == Names && e.names().is_ok_and(|n| n.has(Table::Words));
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
                    (0, _) if op == MATCH && words && !likes => ('m', false),
                    (1, _) if op == MATCH && words && !likes => ('M', false),
                    (0, _) if op == LIKE && likes && !words && self != Addresses && !plan.contains(['a', 'A']) => ('A', false),
                    (1, _) if op == LIKE && likes && !words && !plan.contains(['b', 'B']) => ('B', false),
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
            _ => plan.contains(['a', 'A', 'b', 'B', 'm', 'M']),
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
                b'm' | b'M' => q.matches.push((*l == b'M', s)),
                b'w' => q.places.push(e.outline(&s)?),
                _ => b.and(*l, v),
            }
        }
        q.bbox = b.0;
        let key = [&q.first, &q.second].into_iter().flatten().map(|a| a.0.as_str()).chain(q.matches.iter().map(|m| m.1.as_str())).collect::<Vec<_>>().join(" ");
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

/// match(words, name), on the names tables' columns: Match.
pub unsafe extern "C" fn match_fn(ctx: Ctx, _: c_int, argv: *mut Value) {
    match (text(*argv), text(*argv.add(1))) {
        (Some(p), Some(s)) => match Match::new(&p) {
            Ok(m) => ffi::sqlite3_result_int(ctx, m.fits(&s) as c_int),
            Err(e) => crate::vtab::result_error(ctx, &e),
        },
        _ => ffi::sqlite3_result_null(ctx),
    }
}
/// match on another table's column.
pub unsafe extern "C" fn no_match_fn(ctx: Ctx, _: c_int, _: *mut Value) {
    crate::vtab::result_error(ctx, "match is for the names table (name match 'church'): here, use = or like");
}

#[cfg(test)]
mod like_tests {
    use super::Match;
    #[test]
    fn match_finds_whole_words() {
        for (p, s, is) in [
            ("church", "St. Mark's Church", true), ("church", "Churchill Street", false), ("loma casa", "Casa Loma", true), ("\"loma casa\"", "Casa Loma", false),
            ("\"casa loma\" trail", "Trail to Casa Loma", true), ("marks", "St. Mark's Church", true), ("CAFÉ", "Mud Lake Cafe", true), ("bed AND breakfast", "Bed & Breakfast", true), ("king-street", "King Street", true),
        ] {
            assert_eq!(Match::new(p).unwrap().fits(s), is, "{p:?} match {s:?}");
        }
        for p in ["", "  ", "libr*", "a OR b", "a NOT b", "\"casa", "\"\""] {
            assert!(Match::new(p).is_err(), "{p:?}");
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
