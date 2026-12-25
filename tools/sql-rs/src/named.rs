// SPDX-License-Identifier: AGPL-3.0-only
//! names, addresses and crossings as tables of SQLite's (js/sql/tables.js): the name index's
//! rows, found by the start of a name, a house number and a street, or a box.
use crate::names::{self, cell_box, cell_of, norm, osm_of, Chunk, Entry, Names, Row, Table};
use crate::shapes::Place;
use crate::table::{caught, result_error, result_text, ret, text, alloc, find_function, Engine, WITHIN};
use crate::Res;
use rusqlite::ffi;
use std::collections::HashSet;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, OnceLock};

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
    pub fn name(self) -> &'static CStr {
        match self { Names => c"names", Addresses => c"addresses", Crossings => c"crossings" }
    }
    fn schema(self) -> &'static CStr {
        match self {
            Names => c"CREATE TABLE x(name TEXT, alias TEXT, alias_key TEXT, osm TEXT, kind TEXT, addr TEXT, town TEXT, region TEXT, country TEXT, popularity INTEGER, size_m2 REAL, lon REAL, lat REAL, geom TEXT)",
            Addresses => c"CREATE TABLE x(number TEXT, street TEXT, city TEXT, osm TEXT, kind TEXT, town TEXT, region TEXT, country TEXT, lon REAL, lat REAL, geom TEXT)",
            Crossings => c"CREATE TABLE x(a TEXT, b TEXT, town TEXT, region TEXT, country TEXT, lon REAL, lat REAL, geom TEXT)",
        }
    }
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
            Addresses => "addresses needs a house number (number = '35'), or a box: within(geom, 'Kitchener') or lon and lat ranges",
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

/// A box of more cells reads a number's addresses from the planet's; one with no number, by
/// cell all the same, if at most CELL_ALL.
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
    /// A crossing's streets, as read under the other's name.
    swapped: bool,
    places: Vec<Arc<Place>>,
    bbox: Option<[f64; 4]>,
    /// Rows once each: a name under each of its words that match, an address under each of its numbers.
    once: Option<HashSet<u64>>,
}
fn hash(v: impl Hash) -> u64 {
    let mut h = rustc_hash::FxHasher::default();
    v.hash(&mut h);
    h.finish()
}
impl Scan {
    fn keeps(&self, w: Which, c: &Chunk, r: &Row) -> bool {
        let p = [r.x as f64 / 1e7, r.y as f64 / 1e7];
        if self.bbox.is_some_and(|b| p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3]) || !self.places.iter().all(|o| o.has(p)) {
            return false;
        }
        let (mut a, mut b) = (c.get(r, names::NAME), c.get(r, names::ALSO));
        if w == Names {
            if self.second.is_none() && !b.is_empty() {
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
}
fn meet(a: Option<[f64; 4]>, b: [f64; 4]) -> [f64; 4] {
    a.map_or(b, |a| [a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])])
}
fn plan(n: &Names, w: Which, q: Asked) -> Res<Option<Scan>> {
    let bbox = q.places.iter().fold(q.bbox, |b, p| Some(meet(b, p.bbox)));
    if bbox.is_some_and(|b| !(b[0] <= b[2] && b[1] <= b[3])) {
        return Ok(None);
    }
    let touches = |a: &[f64; 4]| bbox.is_none_or(|b| b[0] <= a[2] && b[2] >= a[0] && b[1] <= a[3] && b[3] >= a[1]);
    let pre = |id: &str| if id.is_empty() { String::new() } else { format!("{id}~") };
    let areas = |key: &str| n.areas.iter().filter(|a| touches(&a.bbox)).map(|a| format!("{}{key}", pre(&a.id))).collect::<Vec<_>>();
    let start = |c: &Option<(String, bool)>| c.as_ref().map(|(v, like)| Start::new(v, *like, w == Names)).transpose();
    let (first, second) = (start(&q.first), start(&q.second)?);
    let scan = |table, pieces, first, second, swapped, once: bool| Ok(Some(Scan { table, pieces, at: 0, group: 1, rest: Vec::new(), first, second, swapped, places: q.places.clone(), bbox, once: once.then(HashSet::new) }));
    match w {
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
        Addresses => {
            // (Its key as the build writes it: lower case, no spaces, not a name's.)
            let number = q.first.map(|f| f.0.to_lowercase().split_whitespace().collect::<String>()).filter(|n| !n.is_empty());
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
                    let mut pieces = Vec::new();
                    for x in x0..=x1 {
                        for y in y0..=y1 {
                            let c = cell_box(x, y);
                            // (A little more than the cell: its rows' points are the map's grid's.)
                            let wide = [c[0] - 1e-5, c[1] - 1e-5, c[2] + 1e-5, c[3] + 1e-5];
                            if of > 4 && !q.places.iter().all(|p| p.near(&wide)) {
                                continue;
                            }
                            pieces.extend(n.areas.iter().filter(|a| c[0] <= a.bbox[2] && c[2] >= a.bbox[0] && c[1] <= a.bbox[3] && c[3] >= a.bbox[1]).map(|a| format!("{}{}/{x}/{y}|{key}", pre(&a.id), names::ZOOM)));
                        }
                    }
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

#[repr(C)]
struct Vt {
    base: ffi::sqlite3_vtab,
    e: *const Engine,
    w: Which,
}
/// (What a module is given: the engine, and which of its tables.)
pub struct Given(pub &'static Engine, pub Which);
#[repr(C)]
struct Cursor {
    base: ffi::sqlite3_vtab_cursor,
    scan: Option<Scan>,
    rows: Vec<(Arc<Chunk>, u32)>,
    i: usize,
    /// Rows whose towns are known, and how many to ask of next.
    towns: usize,
    ahead: usize,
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

unsafe extern "C" fn connect(db: *mut ffi::sqlite3, aux: *mut c_void, _: c_int, _: *const *const c_char, out: *mut *mut ffi::sqlite3_vtab, _: *mut *mut c_char) -> c_int {
    let g = &*(aux as *const Given);
    let rc = ffi::sqlite3_declare_vtab(db, g.1.schema().as_ptr());
    if rc == ffi::SQLITE_OK {
        *out = Box::into_raw(Box::new(Vt { base: std::mem::zeroed(), e: g.0, w: g.1 })) as *mut ffi::sqlite3_vtab;
    }
    rc
}
unsafe extern "C" fn disconnect(vt: *mut ffi::sqlite3_vtab) -> c_int {
    drop(Box::from_raw(vt as *mut Vt));
    ffi::SQLITE_OK
}
unsafe extern "C" fn open(_: *mut ffi::sqlite3_vtab, out: *mut *mut ffi::sqlite3_vtab_cursor) -> c_int {
    *out = Box::into_raw(Box::new(Cursor { base: std::mem::zeroed(), scan: None, rows: Vec::new(), i: 0, towns: 0, ahead: 64 })) as *mut ffi::sqlite3_vtab_cursor;
    ffi::SQLITE_OK
}
unsafe extern "C" fn close(c: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    drop(Box::from_raw(c as *mut Cursor));
    ffi::SQLITE_OK
}

/// The plan: a letter for each argument filter gets. a the first column's =, A its like, b and
/// B the second's, w within, x and X lon at least and at most, y and Y lat.
unsafe extern "C" fn best_index(vt: *mut ffi::sqlite3_vtab, info: *mut ffi::sqlite3_index_info) -> c_int {
    let w = (*(vt as *mut Vt)).w;
    let ii = &mut *info;
    let of = |i: usize| (&*ii.aConstraint.add(i), ii.aConstraintUsage.add(i));
    const EQ: c_int = ffi::SQLITE_INDEX_CONSTRAINT_EQ as c_int;
    const LIKE: c_int = ffi::SQLITE_INDEX_CONSTRAINT_LIKE as c_int;
    let mut plan = String::new();
    // (='s first: with one, a like of the same column is SQLite's to check, as any past the first.)
    for likes in [false, true] {
        for i in 0..ii.nConstraint as usize {
            let (c, u) = of(i);
            if c.usable == 0 {
                continue;
            }
            let op = c.op as c_int;
            let up = op == ffi::SQLITE_INDEX_CONSTRAINT_GE as c_int || op == ffi::SQLITE_INDEX_CONSTRAINT_GT as c_int;
            let down = op == ffi::SQLITE_INDEX_CONSTRAINT_LE as c_int || op == ffi::SQLITE_INDEX_CONSTRAINT_LT as c_int;
            let (l, ours) = match (c.iColumn, usize::try_from(c.iColumn).ok().and_then(|k| w.cols().get(k))) {
                (0, _) if op == EQ && !likes && !plan.contains('a') => ('a', false),
                (1, _) if op == EQ && !likes && !plan.contains('b') => ('b', false),
                (0, _) if op == LIKE && likes && w != Addresses && !plan.contains(['a', 'A']) => ('A', true),
                (1, _) if op == LIKE && likes && !plan.contains(['b', 'B']) => ('B', true),
                (_, Some(Geom)) if op == WITHIN && !likes => ('w', true),
                (_, Some(Lon)) if up && !likes => ('x', false),
                (_, Some(Lon)) if down && !likes => ('X', false),
                (_, Some(Lat)) if up && !likes => ('y', false),
                (_, Some(Lat)) if down && !likes => ('Y', false),
                _ => continue,
            };
            plan.push(l);
            (*u).argvIndex = plan.len() as c_int;
            (*u).omit = ours as u8;
        }
    }
    let enough = match w {
        Addresses => plan.contains(['a', 'w', 'x', 'X', 'y', 'Y']),
        _ => plan.contains(['a', 'A', 'b', 'B']),
    };
    ii.estimatedCost = if enough { 100.0 / (1.0 + plan.len() as f64) } else { 1e12 };
    ii.idxNum = (w == Addresses && ii.colUsed & 0b10100 != 0) as c_int;
    ii.idxStr = alloc(&plan);
    ii.needToFreeIdxStr = 1;
    ffi::SQLITE_OK
}
unsafe extern "C" fn filter(cur: *mut ffi::sqlite3_vtab_cursor, more: c_int, plan_: *const c_char, _: c_int, argv: *mut *mut ffi::sqlite3_value) -> c_int {
    let c = &mut *(cur as *mut Cursor);
    let vt = &*(c.base.pVtab as *mut Vt);
    let e = &*vt.e;
    (c.scan, c.i, c.towns, c.ahead) = (None, 0, 0, 64);
    c.rows.clear();
    let r = caught(|| {
        let mut q = Asked { more: more != 0, ..Default::default() };
        for (i, l) in CStr::from_ptr(plan_).to_bytes().iter().enumerate() {
            let v = *argv.add(i);
            // (= or like NULL: nothing.)
            let Some(s) = text(v) else { return Ok(()) };
            match l {
                b'a' | b'A' => q.first = Some((s, *l == b'A')),
                b'b' | b'B' => q.second = Some((s, *l == b'B')),
                b'w' => q.places.push(e.outline(&s)?),
                _ => {
                    let b = q.bbox.get_or_insert([-180.0, -90.0, 180.0, 90.0]);
                    // (Text, after every number: SQLite's to test.)
                    if ffi::sqlite3_value_numeric_type(v) == ffi::SQLITE_TEXT {
                        continue;
                    }
                    let n = ffi::sqlite3_value_double(v);
                    match l {
                        b'x' => b[0] = b[0].max(n),
                        b'y' => b[1] = b[1].max(n),
                        b'X' => b[2] = b[2].min(n),
                        _ => b[3] = b[3].min(n),
                    }
                }
            }
        }
        c.scan = plan(e.names()?, vt.w, q)?;
        c.fill(e, vt.w)
    });
    ret(c.base.pVtab, r)
}
unsafe extern "C" fn next(cur: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    let c = &mut *(cur as *mut Cursor);
    let vt = &*(c.base.pVtab as *mut Vt);
    c.i += 1;
    let r = caught(|| c.fill(&*vt.e, vt.w));
    ret(c.base.pVtab, r)
}
unsafe extern "C" fn eof(cur: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    let c = &*(cur as *mut Cursor);
    (c.i >= c.rows.len()) as c_int
}
/// By what a row is, not where: SQLite drops a row that an or's other side had, by its rowid.
unsafe extern "C" fn rowid(cur: *mut ffi::sqlite3_vtab_cursor, out: *mut i64) -> c_int {
    let c = &*(cur as *mut Cursor);
    let w = (*(c.base.pVtab as *mut Vt)).w;
    let (k, i) = &c.rows[c.i];
    let r = &k.rows[*i as usize];
    let (a, b) = (k.get(r, names::NAME), k.get(r, names::ALSO));
    let swapped = c.scan.as_ref().is_some_and(|s| s.swapped);
    *out = match w {
        // (A thing's, under each of its names: an or of two of them has both.)
        Names => hash((a, k.get(r, names::OSM), b, r.x, r.y)),
        _ if swapped => hash((b, a, r.x, r.y)),
        _ => hash((a, b, r.x, r.y)),
    } as i64;
    ffi::SQLITE_OK
}
unsafe extern "C" fn column(cur: *mut ffi::sqlite3_vtab_cursor, ctx: *mut ffi::sqlite3_context, col: c_int) -> c_int {
    let c = &mut *(cur as *mut Cursor);
    let vt = &*(c.base.pVtab as *mut Vt);
    let done = caught(|| {
        let n = (*vt.e).names()?;
        let swapped = c.scan.as_ref().is_some_and(|s| s.swapped);
        let (k, i) = &c.rows[c.i];
        let r = &k.rows[*i as usize];
        // ('': NULL.)
        let say = |s: &str| if s.is_empty() { ffi::sqlite3_result_null(ctx) } else { result_text(ctx, s) };
        let of = |f| k.get(r, f);
        match vt.w.cols()[col as usize] {
            Name => say(of(if swapped { names::ALSO } else { names::NAME })),
            Also if vt.w == Names && of(names::ALSO).is_empty() => say(of(names::NAME)),
            Also => say(of(if swapped { names::NAME } else { names::ALSO })),
            AlsoKey => say(of(names::TAGGED).parse::<usize>().ok().and_then(|i| names::NAME_TAGS.get(i)).unwrap_or(&"")),
            Osm => say(&osm_of(of(names::OSM))),
            Kind => say(if of(names::KIND).is_empty() { "" } else { n.kind(if vt.w == Names { Table::Names } else { Table::AddrAll }, of(names::KIND)) }),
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
    });
    if let Err(e) = done {
        result_error(ctx, &e);
        return ffi::SQLITE_ERROR;
    }
    ffi::SQLITE_OK
}
type Func = unsafe extern "C" fn(*mut ffi::sqlite3_context, c_int, *mut *mut ffi::sqlite3_value);
unsafe extern "C" fn find(vt: *mut ffi::sqlite3_vtab, n: c_int, name: *const c_char, f: *mut Option<Func>, arg: *mut *mut c_void) -> c_int {
    // (within() alone: the rest are pois'.)
    if CStr::from_ptr(name).to_bytes().eq_ignore_ascii_case(b"within") { find_function(vt, n, name, f, arg) } else { 0 }
}

struct Module(ffi::sqlite3_module);
// SAFETY: functions and nulls, never written after it's made.
unsafe impl Sync for Module {}
unsafe impl Send for Module {}
/// The three tables, on a connection.
/// # Safety
/// `db` is open.
pub unsafe fn add(db: *mut ffi::sqlite3, e: &'static Engine) -> c_int {
    static MODULE: OnceLock<Module> = OnceLock::new();
    let m = MODULE.get_or_init(|| Module(ffi::sqlite3_module {
        iVersion: 1,
        xConnect: Some(connect),
        xBestIndex: Some(best_index),
        xDisconnect: Some(disconnect),
        xOpen: Some(open),
        xClose: Some(close),
        xFilter: Some(filter),
        xNext: Some(next),
        xEof: Some(eof),
        xColumn: Some(column),
        xRowid: Some(rowid),
        xFindFunction: Some(find),
        ..std::mem::zeroed()
    }));
    [Names, Addresses, Crossings].into_iter().fold(0, |rc, w| {
        let g: &'static Given = Box::leak(Box::new(Given(e, w)));
        rc | ffi::sqlite3_create_module_v2(db, w.name().as_ptr(), &m.0, g as *const Given as *mut c_void, None)
    })
}
