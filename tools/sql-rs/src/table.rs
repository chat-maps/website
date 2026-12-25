// SPDX-License-Identifier: AGPL-3.0-only
//! pois as a table of SQLite's (js/sql/tables.js): its conditions on tags, within() and lon and
//! lat say what to read. What the JS engine has and this doesn't yet is an error that says so,
//! never a different answer.
use crate::geometry::{geometry_area, Pt};
use crate::host::Host;
use crate::names::Names;
use crate::outline;
use crate::shapes::{list, metres, num, Place, Shape as Any};
use crate::places::Index as Places;
use crate::tiledec::{self, Geom, Links};
use crate::tiles::{plain, Area, Data, Row, Tag, Want};
use crate::Res;
use rusqlite::ffi;
use std::collections::HashMap;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex, OnceLock};

const SCHEMA: &CStr = c"CREATE TABLE x(name TEXT, osm TEXT, tags TEXT, popularity INTEGER, size_m2 REAL, lon REAL, lat REAL, geom TEXT, shape TEXT, members TEXT, parents TEXT, junctions TEXT, _tag TEXT HIDDEN)";
const TAGS: c_int = 2;
const LON: c_int = 5;
const LAT: c_int = 6;
const GEOM: c_int = 7;
const SHAPE: c_int = 8;
const TAG: c_int = 12;
const NEEDS: &str = "pois needs a tag, a box or both: tags ->> 'amenity' = 'cafe', within(geom, 'Kitchener'), lon and lat ranges. (An id alone, osm = 'r9940': not in the Rust engine yet)";
// (xFindFunction's: conditions of our own, xBestIndex's operators.)
pub const WITHIN: c_int = ffi::SQLITE_INDEX_CONSTRAINT_FUNCTION as c_int;
const HAS_TAG: c_int = WITHIN + 1;
const INTERSECTS: c_int = WITHIN + 2;

/// (Tags, a box of points, within()'s place, intersects()'.)
type Key = (Vec<Tag>, Option<[u64; 4]>, Option<String>, Option<String>);
const SCANS_KEPT: usize = 8;
const GIVEN_KEPT: usize = 8_000_000;

pub struct Engine {
    host: Arc<dyn Host>,
    data: OnceLock<Res<Data>>,
    places: OnceLock<Res<Places>>,
    outlines: Mutex<HashMap<String, Arc<Place>>>,
    /// Places given as shapes, and how many characters of them: asked again row by row.
    given: Mutex<(HashMap<String, Arc<Place>>, usize)>,
    /// The last reads' rows: a join's inner table is asked the same again, a row at a time.
    kept: Mutex<Vec<(Key, Arc<Vec<Row>>)>>,
    names: OnceLock<Res<Names>>,
    limited: AtomicBool,
}

impl Engine {
    pub fn new(host: Arc<dyn Host>) -> Engine {
        Engine { host, data: OnceLock::new(), places: OnceLock::new(), outlines: Default::default(), given: Default::default(), kept: Default::default(), names: OnceLock::new(), limited: AtomicBool::new(false) }
    }

    /// The name index, read at the first asking.
    pub fn names(&self) -> Res<&Names> {
        self.names.get_or_init(|| Names::open(self.host.clone())).as_ref().map_err(Clone::clone)
    }
    /// Whether the query may stop before its last row (a limit, exists): so read a little at a time.
    pub fn limited(&self) -> bool {
        self.limited.load(Relaxed)
    }
    pub fn starts(&'static self, sql: &str) {
        let s = sql.to_lowercase();
        self.limited.store(["limit", "exists"].iter().any(|w| s.contains(w)), Relaxed);
        // (The map's index read while SQLite takes the SQL, and beside a place's outline.)
        if ["pois", "junctions", "nearest"].iter().any(|t| s.contains(t)) {
            std::thread::spawn(|| self.data().is_ok());
        }
    }

    /// The map's data, its index read at the first asking.
    pub fn data(&self) -> Res<&Data> {
        self.data.get_or_init(|| Data::open(self.host.clone())).as_ref().map_err(Clone::clone)
    }

    /// The place a name finds: its OSM id.
    fn place_id(&self, place: &str) -> Res<Option<(String, String)>> {
        let h = &*self.host;
        Ok(self.places.get_or_init(|| Places::open(h)).as_ref()?.called(h, place)?.map(|p| (p.osm.clone(), p.describe())))
    }

    /// within()'s place (js/sql/reader.js outline): an OSM id's outline, or a name's.
    pub fn outline(&self, place: &str) -> Res<Arc<Place>> {
        if place.starts_with('{') {
            let mut given = self.given.lock().unwrap();
            if let Some(p) = given.0.get(place) {
                return Ok(p.clone());
            }
            if let Some(p) = Any::parse(place).and_then(Place::new) {
                if given.1 + place.len() > GIVEN_KEPT {
                    *given = Default::default();
                }
                given.1 += place.len();
                let p = Arc::new(p);
                given.0.insert(place.into(), p.clone());
                return Ok(p);
            }
        }
        let k = place.trim().to_lowercase();
        if let Some(o) = self.outlines.lock().unwrap().get(&k) {
            return Ok(o.clone());
        }
        let is_id = is_osm(&k);
        let (id, label) = if is_id {
            (k.clone(), String::new())
        } else {
            let (id, label) = self.place_id(place).map_err(|e| format!("within: {e}"))?.ok_or_else(|| format!("within: no place called \"{place}\""))?;
            (id, format!(" ({label})"))
        };
        let o = outline::by_id(&*self.host, &id).map_err(|e| format!("within: {e}"))?.ok_or_else(|| match is_id && !id.starts_with('n') {
            true => format!("within: no outline for \"{place}\" in the boundaries: a relation's or way's own shape isn't in the Rust engine yet"),
            false => format!("within: no outline for \"{place}\"{label}"),
        })?;
        let o = Arc::new(Place::new(o).ok_or("within: an outline that isn't an area")?);
        self.outlines.lock().unwrap().insert(k, o.clone());
        Ok(o)
    }

    fn rows(&self, tags: Vec<Tag>, bbox: Option<[f64; 4]>, place: Option<String>, reach: Option<String>) -> Res<Arc<Vec<Row>>> {
        let key: Key = (tags, bbox.map(|b| b.map(f64::to_bits)), place, reach);
        if let Some((_, rows)) = self.kept.lock().unwrap().iter().find(|(k, _)| *k == key) {
            return Ok(rows.clone());
        }
        let mut b = bbox.unwrap_or([-180.0, -90.0, 180.0, 90.0]);
        let o = key.2.as_deref().map(|p| self.outline(p)).transpose()?;
        if let Some(o) = &o {
            b = [b[0].max(o.bbox[0]), b[1].max(o.bbox[1]), b[2].min(o.bbox[2]), b[3].min(o.bbox[3])];
        }
        let to = key.3.as_deref().map(|p| self.outline(p).map_err(|e| e.replacen("within:", "intersects:", 1))).transpose()?;
        let area = match &to {
            Some(t) => Area { bbox: t.bbox, outline: Some(t.clone()), ring: true },
            None => Area { bbox: b, outline: o.clone(), ring: false },
        };
        let mut rows = self.data()?.query(&key.0, area, b)?;
        if let Some(o) = &o {
            use rayon::prelude::*;
            rows = rows.into_par_iter().filter(|r| o.has([r.x as f64 / 1e7, r.y as f64 / 1e7])).collect();
        }
        if let Some(t) = &to {
            rows = self.reaching(rows, t)?;
        }
        let rows = Arc::new(rows);
        let mut kept = self.kept.lock().unwrap();
        if kept.len() >= SCANS_KEPT {
            kept.remove(0);
        }
        kept.push((key, rows.clone()));
        Ok(rows)
    }

    /// Those of the rows whose shapes meet a place; with no shape, whose points are in it.
    fn reaching(&self, rows: Vec<Row>, place: &Place) -> Res<Vec<Row>> {
        use rayon::prelude::*;
        self.data()?.bigs_ahead(&rows)?;
        let hit = rows.par_iter().map(|r| {
            let at = [r.x as f64 / 1e7, r.y as f64 / 1e7];
            Ok(match self.shape(r)? {
                Some(g) => any_of(g.geom()).is_some_and(|g| place.meets(&g)),
                None if r.rec().t == 0 => place.meets(&Any::Point(at)),
                None => place.has(at),
            })
        }).collect::<Res<Vec<bool>>>()?;
        Ok(rows.into_iter().zip(hit).filter(|r| r.1).map(|r| r.0).collect())
    }

    /// A row's shape, read now if it's kept apart. None: it has only a point.
    fn shape(&self, r: &Row) -> Res<Option<Shape<'_>>> {
        let rec = r.rec();
        let osm = || format!("{}{}", LETTER[rec.t as usize], rec.id);
        if let Some(h) = &r.huge {
            // (One a region's cut hasn't: null, as the JS engine has it.)
            if h.is_empty() {
                return Ok(None);
            }
            if let Some(g) = self.data()?.big(r, b'g')? {
                return Ok(Some(Shape::Read(Box::new(g))));
            }
            if rec.g.is_none() {
                if let Some(g) = self.data()?.big(r, b'o')? {
                    return Ok(Some(Shape::Read(Box::new(g))));
                }
            }
        }
        if rec.g.is_none() && rec.o.is_none() && rec.t == 2 && !rec.links.members.is_empty() {
            return Err(format!("the shape of {}, made from its members: not in the Rust engine yet", osm()));
        }
        let which = if rec.g.is_some() { Some(false) } else { rec.o.as_ref().map(|_| true) };
        Ok(which.map(|o| Shape::Row(r.clone(), o, std::marker::PhantomData)))
    }

    fn size(&self, r: &Row) -> Res<f64> {
        let rec = r.rec();
        let own = r.tile.get(rec, "@size").is_some();
        if !own && r.huge.is_some() {
            if let Some(s) = self.shape(r)? {
                if s.geom().is_polygon() {
                    return Ok(crate::jsmath::round(plain(s.geom()).map_or(0.0, |g| geometry_area(&g))));
                }
            }
        }
        Ok(crate::jsmath::round(tiledec::size_of(&r.tile, rec)))
    }
}

/// A row's shape: its record's own (true: its outline), or one read apart.
enum Shape<'a> {
    Row(Row, bool, std::marker::PhantomData<&'a ()>),
    Read(Box<Geom>),
}
impl Shape<'_> {
    fn geom(&self) -> &Geom {
        match self {
            Shape::Row(r, false, _) => r.rec().g.as_ref().unwrap(),
            Shape::Row(r, true, _) => r.rec().o.as_ref().unwrap(),
            Shape::Read(g) => g,
        }
    }
}

const LETTER: [&str; 3] = ["n", "w", "r"];
fn is_osm(s: &str) -> bool {
    s.len() > 1 && s.starts_with(['n', 'w', 'r']) && s[1..].bytes().all(|b| b.is_ascii_digit())
}

/// A row's shape as shapes.rs has them, its numbers as the shape column's.
fn any_of(g: &Geom) -> Option<Any> {
    Some(match g {
        Geom::Point(p) => Any::Point(*p),
        Geom::Line(tiledec::LINESTRING, l) => Any::Line(l.clone()),
        Geom::Line(_, l) => Any::Points(l.clone()),
        Geom::Lines(tiledec::POLYGON, l) => Any::Polygon(l.clone()),
        Geom::Lines(_, l) => Any::Lines(l.clone()),
        Geom::Polygons(l) => Any::Polygons(l.clone()),
        Geom::Collection(gs) => Any::Many(gs.iter().filter_map(any_of).collect()),
    }.neat())
}
fn coord(out: &mut String, p: &Pt) {
    let e7 = |v: f64| crate::jsmath::round(v * 1e7) / 1e7;
    out.push('[');
    num(out, e7(p[0]));
    out.push(',');
    num(out, e7(p[1]));
    out.push(']');
}
/// A shape as GeoJSON, its numbers to 7 decimals (js/sql/shapebin.js neat).
fn geojson(out: &mut String, g: &Geom) {
    let line = |o: &mut String, l: &Vec<Pt>| list(o, l, coord);
    let lines = |o: &mut String, l: &Vec<Vec<Pt>>| list(o, l, line);
    let ty = match g {
        Geom::Point(_) => "Point",
        Geom::Line(t, _) | Geom::Lines(t, _) => match *t {
            tiledec::LINESTRING => "LineString",
            tiledec::POLYGON => "Polygon",
            tiledec::MULTILINESTRING => "MultiLineString",
            _ => "MultiPoint",
        },
        Geom::Polygons(_) => "MultiPolygon",
        Geom::Collection(gs) => {
            out.push_str("{\"type\":\"GeometryCollection\",\"geometries\":");
            list(out, gs, geojson);
            out.push('}');
            return;
        }
    };
    out.push_str("{\"type\":\"");
    out.push_str(ty);
    out.push_str("\",\"coordinates\":");
    match g {
        Geom::Point(p) => coord(out, p),
        Geom::Line(_, l) => line(out, l),
        Geom::Lines(_, l) => lines(out, l),
        Geom::Polygons(ps) => list(out, ps, lines),
        Geom::Collection(_) => {}
    }
    out.push('}');
}
fn string(out: &mut String, s: &str) {
    out.push_str(&serde_json::to_string(s).unwrap_or_default());
}

/// tags as JSON.stringify writes them: without the build's own (@size), and keys that are whole
/// numbers first, in order, as a JS object has them.
fn tags_json(r: &Row) -> String {
    let s = &r.tile.strings;
    let index = |k: &str| (k == "0" || !k.starts_with('0')).then(|| k.parse::<u32>().ok().filter(|n| *n < u32::MAX && k.as_bytes()[0] != b'+')).flatten();
    let mut tags: Vec<_> = r.rec().tags.iter().map(|(k, v)| (s[*k as usize].as_str(), v)).filter(|(k, _)| !k.starts_with('@')).collect();
    if tags.iter().any(|(k, _)| index(k).is_some()) {
        tags.sort_by_key(|(k, _)| index(k).map_or(u64::MAX, u64::from));
    }
    let mut out = String::from("{");
    for (i, (k, v)) in tags.into_iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        string(&mut out, k);
        out.push(':');
        match v {
            tiledec::Val::S(v) => string(&mut out, &s[*v as usize]),
            tiledec::Val::N(n) => string(&mut out, &n.to_string()),
        }
    }
    out.push('}');
    out
}

fn links_json(r: &Row, col: c_int, shape: Option<Shape>) -> String {
    let (rec, mut out) = (r.rec(), String::new());
    let Links { members, parents, junctions } = &rec.links;
    match col {
        9 => list(&mut out, members, |o, (t, id, role)| {
            o.push_str(&format!("{{\"osm\":\"{}{id}\",\"role\":", LETTER[*t as usize % 3]));
            string(o, &r.tile.strings[*role as usize]);
            o.push('}');
        }),
        10 => list(&mut out, parents, |o, id| o.push_str(&format!("\"r{id}\""))),
        _ => {
            let pts = match shape.as_ref().map(Shape::geom) {
                Some(Geom::Line(tiledec::LINESTRING, l)) => Some(l),
                Some(Geom::Lines(tiledec::POLYGON, l)) => l.first(),
                _ => None,
            };
            list(&mut out, junctions, |o, (index, id)| {
                o.push_str(&format!("{{\"osm\":\"n{id}\",\"index\":{index}"));
                if let Some(p) = pts.and_then(|l| l.get(*index as usize)) {
                    let mut c = String::new();
                    coord(&mut c, p);
                    let (x, y) = c[1..c.len() - 1].split_once(',').unwrap();
                    o.push_str(&format!(",\"lon\":{x},\"lat\":{y}"));
                }
                o.push('}');
            });
        }
    }
    out
}

// ---- SQLite's side

#[repr(C)]
struct Table {
    base: ffi::sqlite3_vtab,
    e: *const Engine,
}
#[repr(C)]
struct Cursor {
    base: ffi::sqlite3_vtab_cursor,
    /// Each read's rows (an in's: one a value), and the tag they were read by.
    reads: Vec<(Arc<Vec<Row>>, Option<String>)>,
    /// Rows of a read that an earlier one had.
    seen: std::collections::HashSet<(u8, i64)>,
    read: usize,
    i: usize,
}
impl Cursor {
    /// On to a row that's there, and new.
    fn settle(&mut self) {
        while let Some((rows, _)) = self.reads.get(self.read) {
            match rows.get(self.i) {
                None => {
                    self.read += 1;
                    self.i = 0;
                }
                Some(r) if self.reads.len() > 1 && !self.seen.insert((r.rec().t, r.rec().id)) => self.i += 1,
                Some(_) => return,
            }
        }
    }
}

pub unsafe fn alloc(s: &str) -> *mut c_char {
    let n = s.len();
    let p = ffi::sqlite3_malloc(n as c_int + 1) as *mut u8;
    if !p.is_null() {
        std::ptr::copy_nonoverlapping(s.as_ptr(), p, n);
        *p.add(n) = 0;
    }
    p as *mut c_char
}
pub fn caught<T>(f: impl FnOnce() -> Res<T>) -> Res<T> {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or_else(|_| Err("the engine failed: a bug, or data it can't read".into()))
}
pub unsafe fn ret(vt: *mut ffi::sqlite3_vtab, r: Res<()>) -> c_int {
    match r {
        Ok(()) => ffi::SQLITE_OK,
        Err(e) => {
            ffi::sqlite3_free((*vt).zErrMsg as *mut c_void);
            (*vt).zErrMsg = alloc(&e);
            ffi::SQLITE_ERROR
        }
    }
}
pub unsafe fn text(v: *mut ffi::sqlite3_value) -> Option<String> {
    if ffi::sqlite3_value_type(v) == ffi::SQLITE_NULL {
        return None;
    }
    let p = ffi::sqlite3_value_text(v);
    let n = ffi::sqlite3_value_bytes(v) as usize;
    Some(if p.is_null() { String::new() } else { String::from_utf8_lossy(std::slice::from_raw_parts(p, n)).into_owned() })
}
pub unsafe fn result_text(ctx: *mut ffi::sqlite3_context, s: &str) {
    ffi::sqlite3_result_text(ctx, s.as_ptr() as *const c_char, s.len() as c_int, ffi::SQLITE_TRANSIENT());
}
pub unsafe fn result_error(ctx: *mut ffi::sqlite3_context, s: &str) {
    ffi::sqlite3_result_error(ctx, s.as_ptr() as *const c_char, s.len() as c_int);
}

unsafe extern "C" fn connect(db: *mut ffi::sqlite3, aux: *mut c_void, _: c_int, _: *const *const c_char, out: *mut *mut ffi::sqlite3_vtab, _: *mut *mut c_char) -> c_int {
    let rc = ffi::sqlite3_declare_vtab(db, SCHEMA.as_ptr());
    if rc == ffi::SQLITE_OK {
        *out = Box::into_raw(Box::new(Table { base: std::mem::zeroed(), e: aux as *const Engine })) as *mut ffi::sqlite3_vtab;
    }
    rc
}
unsafe extern "C" fn disconnect(vt: *mut ffi::sqlite3_vtab) -> c_int {
    drop(Box::from_raw(vt as *mut Table));
    ffi::SQLITE_OK
}
unsafe extern "C" fn open(_: *mut ffi::sqlite3_vtab, out: *mut *mut ffi::sqlite3_vtab_cursor) -> c_int {
    *out = Box::into_raw(Box::new(Cursor { base: std::mem::zeroed(), reads: Vec::new(), seen: Default::default(), read: 0, i: 0 })) as *mut ffi::sqlite3_vtab_cursor;
    ffi::SQLITE_OK
}
unsafe extern "C" fn close(c: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    drop(Box::from_raw(c as *mut Cursor));
    ffi::SQLITE_OK
}

/// The plan: a letter for each argument filter gets. t a tag (_tag =), T an in of them, h
/// has_tag, w within, i intersects, x and X lon at least and at most, y and Y lat.
unsafe extern "C" fn best_index(_: *mut ffi::sqlite3_vtab, info: *mut ffi::sqlite3_index_info) -> c_int {
    let ii = &mut *info;
    let n = ii.nConstraint as usize;
    let mut plan = String::new();
    for i in 0..n {
        let c = &*ii.aConstraint.add(i);
        if c.usable == 0 {
            continue;
        }
        let op = c.op as c_int;
        let (up, down) = (op == ffi::SQLITE_INDEX_CONSTRAINT_GE as c_int || op == ffi::SQLITE_INDEX_CONSTRAINT_GT as c_int, op == ffi::SQLITE_INDEX_CONSTRAINT_LE as c_int || op == ffi::SQLITE_INDEX_CONSTRAINT_LT as c_int);
        let eq = op == ffi::SQLITE_INDEX_CONSTRAINT_EQ as c_int;
        let binary = || CStr::from_ptr(ffi::sqlite3_vtab_collation(info, i as c_int)).to_bytes().eq_ignore_ascii_case(b"binary");
        let (l, ours) = match c.iColumn {
            LON if up || (eq && !plan.contains('x')) => ('x', false),
            LON if down => ('X', false),
            LAT if up || (eq && !plan.contains('y')) => ('y', false),
            LAT if down => ('Y', false),
            GEOM if op == WITHIN && !plan.contains('w') => ('w', true),
            SHAPE if op == INTERSECTS && !plan.contains('i') => ('i', true),
            TAGS if op == HAS_TAG => ('h', true),
            TAG if eq && binary() => {
                let many = ffi::sqlite3_vtab_in(info, i as c_int, -1) != 0;
                if many {
                    ffi::sqlite3_vtab_in(info, i as c_int, 1);
                }
                (if many { 'T' } else { 't' }, true)
            }
            _ => continue,
        };
        plan.push(l);
        let u = &mut *ii.aConstraintUsage.add(i);
        u.argvIndex = plan.len() as c_int;
        u.omit = ours as u8;
    }
    let tag = plan.contains(['t', 'T', 'h']);
    let place = plan.contains(['w', 'i', 'x', 'X', 'y', 'Y']);
    let k = 1.0 + plan.len() as f64;
    ii.estimatedCost = match (tag, place) {
        (true, true) => 100.0 / k,
        (false, true) => 1e6 / k,
        (true, false) => 1e9,
        _ => 1e12,
    };
    ii.estimatedRows = 10000;
    ii.idxStr = alloc(&plan);
    ii.needToFreeIdxStr = 1;
    ffi::SQLITE_OK
}

unsafe extern "C" fn filter(cur: *mut ffi::sqlite3_vtab_cursor, _: c_int, plan: *const c_char, _: c_int, argv: *mut *mut ffi::sqlite3_value) -> c_int {
    let c = &mut *(cur as *mut Cursor);
    let vt = c.base.pVtab;
    let e = &*(*(vt as *mut Table)).e;
    c.reads.clear();
    c.seen.clear();
    (c.read, c.i) = (0, 0);
    let plan = CStr::from_ptr(plan).to_string_lossy();
    let r = caught(|| {
        let (mut tags, mut each, mut read_by) = (Vec::new(), None::<Vec<String>>, None);
        let (mut b, mut boxed, mut place, mut reach) = ([-180.0, -90.0, 180.0, 90.0f64], false, None, None);
        for (i, l) in plan.chars().enumerate() {
            let v = *argv.add(i);
            // (= NULL: no rows.)
            if ffi::sqlite3_value_type(v) == ffi::SQLITE_NULL && l != 'T' {
                return Ok(());
            }
            match l {
                't' | 'h' => {
                    let s = text(v).unwrap_or_default();
                    tags.push(Tag::parse(&s));
                    if l == 't' {
                        read_by = Some(s);
                    }
                }
                'T' => {
                    let (mut p, mut vals) = (std::ptr::null_mut(), Vec::new());
                    let mut rc = ffi::sqlite3_vtab_in_first(v, &mut p);
                    while rc == ffi::SQLITE_OK && !p.is_null() {
                        vals.extend(text(p));
                        rc = ffi::sqlite3_vtab_in_next(v, &mut p);
                    }
                    each = Some(match each {
                        None => vals,
                        Some(was) => was.into_iter().filter(|v| vals.contains(v)).collect(),
                    });
                }
                'w' => place = text(v),
                'i' => reach = text(v),
                _ => {
                    // (A number, or text SQLite's compare puts after every number: its to test.)
                    boxed = true;
                    if ffi::sqlite3_value_numeric_type(v) == ffi::SQLITE_TEXT {
                        continue;
                    }
                    let n = ffi::sqlite3_value_double(v);
                    match l {
                        'x' => b[0] = b[0].max(n),
                        'y' => b[1] = b[1].max(n),
                        'X' => b[2] = b[2].min(n),
                        _ => b[3] = b[3].min(n),
                    }
                }
            }
        }
        let bbox = boxed.then_some(b);
        if tags.is_empty() && each.is_none() && place.is_none() && reach.is_none() && !boxed {
            return Err(NEEDS.into());
        }
        match each {
            None => c.reads.push((e.rows(tags, bbox, place, reach)?, read_by)),
            Some(vals) => {
                for v in vals {
                    let mut tags = tags.clone();
                    tags.push(Tag::parse(&v));
                    c.reads.push((e.rows(tags, bbox, place.clone(), reach.clone())?, Some(v)));
                }
            }
        }
        c.settle();
        Ok(())
    });
    ret(vt, r)
}
unsafe extern "C" fn next(cur: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    let c = &mut *(cur as *mut Cursor);
    c.i += 1;
    c.settle();
    ffi::SQLITE_OK
}
unsafe extern "C" fn eof(cur: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    let c = &*(cur as *mut Cursor);
    (c.read >= c.reads.len()) as c_int
}
unsafe extern "C" fn rowid(cur: *mut ffi::sqlite3_vtab_cursor, out: *mut i64) -> c_int {
    let c = &*(cur as *mut Cursor);
    let r = c.reads[c.read].0[c.i].rec();
    *out = r.id * 4 + r.t as i64;
    ffi::SQLITE_OK
}
unsafe extern "C" fn column(cur: *mut ffi::sqlite3_vtab_cursor, ctx: *mut ffi::sqlite3_context, col: c_int) -> c_int {
    let c = &*(cur as *mut Cursor);
    let e = &*(*(c.base.pVtab as *mut Table)).e;
    let (rows, read_by) = &c.reads[c.read];
    let r = &rows[c.i];
    let rec = r.rec();
    let done = caught(|| {
        match col {
            0 => match r.tile.get(rec, "name").filter(|n| !n.is_empty()) {
                Some(n) => result_text(ctx, &n),
                None => ffi::sqlite3_result_null(ctx),
            },
            1 => result_text(ctx, &format!("{}{}", LETTER[rec.t as usize], rec.id)),
            2 => result_text(ctx, &tags_json(r)),
            3 => ffi::sqlite3_result_int64(ctx, r.tile.get(rec, "@pop").and_then(|v| v.parse().ok()).unwrap_or(0)),
            4 => ffi::sqlite3_result_double(ctx, e.size(r)?),
            5 => ffi::sqlite3_result_double(ctx, r.x as f64 / 1e7),
            6 => ffi::sqlite3_result_double(ctx, r.y as f64 / 1e7),
            7 => result_text(ctx, &point_json(r.x, r.y)),
            8 => match e.shape(r)? {
                Some(g) => {
                    let mut s = String::new();
                    geojson(&mut s, g.geom());
                    result_text(ctx, &s);
                }
                None if rec.t == 0 => {
                    let mut s = String::new();
                    geojson(&mut s, &Geom::Point(rec.p.unwrap_or([0.0, 0.0])));
                    result_text(ctx, &s);
                }
                None => ffi::sqlite3_result_null(ctx),
            },
            9 | 10 => result_text(ctx, &links_json(r, col, None)),
            11 => result_text(ctx, &links_json(r, col, if rec.links.junctions.is_empty() { None } else { e.shape(r)? })),
            _ => match read_by {
                Some(t) => result_text(ctx, t),
                None => ffi::sqlite3_result_null(ctx),
            },
        }
        Ok(())
    });
    if let Err(e) = done {
        result_error(ctx, &e);
        return ffi::SQLITE_ERROR;
    }
    ffi::SQLITE_OK
}

/// The GeoJSON of a point in 1e-7 degrees.
pub fn point_json(x: i32, y: i32) -> String {
    let mut s = String::from("{\"type\":\"Point\",\"coordinates\":[");
    num(&mut s, x as f64 / 1e7);
    s.push(',');
    num(&mut s, y as f64 / 1e7);
    s.push_str("]}");
    s
}
/// A point's GeoJSON as [lon, lat].
fn point_of(geom: &str) -> Option<Pt> {
    let xy = |c: &str| { let (x, y) = c.split_once(',')?; Some([x.parse().ok()?, y.parse().ok()?]) };
    if let Some(p) = geom.strip_prefix("{\"type\":\"Point\",\"coordinates\":[").and_then(|g| g.strip_suffix("]}")).and_then(xy) {
        return Some(p);
    }
    let v: serde_json::Value = serde_json::from_str(geom).ok()?;
    (v["type"] == "Point").then(|| Some([v["coordinates"][0].as_f64()?, v["coordinates"][1].as_f64()?])).flatten()
}

// The same tests row by row, where the table doesn't take them as conditions.
unsafe extern "C" fn within_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let (geom, place) = (text(*argv), text(*argv.add(1)));
    let r = caught(|| match (geom.as_deref().and_then(point_of), place) {
        (Some(p), Some(place)) => Ok(e.outline(&place)?.has(p)),
        _ => Ok(false),
    });
    match r {
        Ok(v) => ffi::sqlite3_result_int(ctx, v as c_int),
        Err(e) => result_error(ctx, &e),
    }
}
unsafe extern "C" fn has_tag_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    // (tag_is: its value as it is, no * nor ~.)
    let exact = !ffi::sqlite3_user_data(ctx).is_null();
    let (Some(tags), Some(tag)) = (text(*argv), text(*argv.add(1))) else { return ffi::sqlite3_result_null(ctx) };
    let mut t = Tag::parse(&tag);
    if exact {
        if let Some((k, v)) = tag.split_once('=') {
            t = Tag { key: k.into(), want: Want::Is(v.into()) };
        }
    }
    let o: serde_json::Value = serde_json::from_str(&tags).unwrap_or_default();
    let has = match o.get(&t.key).filter(|v| !v.is_null()) {
        // (tag_is is tags ->> 'key' = 'value': a key that isn't there is null, not false, so not's too.)
        None if exact && t.want != Want::Any => return ffi::sqlite3_result_null(ctx),
        None => false,
        Some(serde_json::Value::String(v)) => t.fits(v),
        Some(v) => t.fits(&v.to_string()),
    };
    ffi::sqlite3_result_int(ctx, has as c_int);
}
unsafe extern "C" fn osm_id_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let Some(place) = text(*argv) else { return ffi::sqlite3_result_null(ctx) };
    let k = place.trim().to_lowercase();
    if is_osm(&k) {
        return result_text(ctx, &k);
    }
    match caught(|| e.place_id(&place)) {
        _ if place.starts_with('{') => ffi::sqlite3_result_null(ctx),
        Ok(Some((id, _))) => result_text(ctx, &id),
        Ok(None) => ffi::sqlite3_result_null(ctx),
        Err(e) => result_error(ctx, &e),
    }
}
/// A shape given to a function, or null.
unsafe fn shape_at(v: *mut ffi::sqlite3_value) -> Option<Any> {
    text(v).and_then(|s| Any::parse(&s))
}
unsafe fn number(ctx: *mut ffi::sqlite3_context, v: Option<f64>) {
    match v {
        Some(v) => ffi::sqlite3_result_double(ctx, v),
        None => ffi::sqlite3_result_null(ctx),
    }
}
unsafe fn result(ctx: *mut ffi::sqlite3_context, v: Res<Option<String>>) {
    match v {
        Ok(Some(s)) => result_text(ctx, &s),
        Ok(None) => ffi::sqlite3_result_null(ctx),
        Err(e) => result_error(ctx, &e),
    }
}
/// line_length, road_length, area: which, the function's own data.
unsafe extern "C" fn measure_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let which = ffi::sqlite3_user_data(ctx) as usize;
    let g = shape_at(*argv);
    match caught(|| Ok(g.map(|g| match which { 0 => g.length(), 1 => g.road_length(), _ => g.area() }))) {
        Ok(v) => number(ctx, v),
        Err(e) => result_error(ctx, &e),
    }
}
unsafe extern "C" fn centroid_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let g = shape_at(*argv);
    result(ctx, caught(|| Ok(g.and_then(|g| g.centroid()).map(|p| Any::Point(p).json()))));
}
unsafe extern "C" fn hull_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let g = shape_at(*argv);
    result(ctx, caught(|| Ok(g.and_then(|g| g.hull()).map(|g| g.json()))));
}
/// A point given to distance() or dwithin(), quickly; else its shape.
unsafe fn point_at(v: *mut ffi::sqlite3_value) -> Option<Pt> {
    text(v).as_deref().and_then(point_of)
}
unsafe extern "C" fn distance_fn(ctx: *mut ffi::sqlite3_context, n: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let most = (n == 3).then(|| *argv.add(2));
    if most.is_some_and(|m| ffi::sqlite3_value_type(m) == ffi::SQLITE_NULL) {
        return ffi::sqlite3_result_null(ctx);
    }
    let most = most.map(|m| ffi::sqlite3_value_double(m));
    let is = |d: f64| most.map_or(d, |m| (d <= m) as u8 as f64);
    if let (Some(a), Some(b)) = (point_at(*argv), point_at(*argv.add(1))) {
        return number(ctx, Some(is(metres(&a, &b))));
    }
    let (Some(a), Some(b)) = (shape_at(*argv), shape_at(*argv.add(1))) else { return ffi::sqlite3_result_null(ctx) };
    match caught(|| Ok(match most { Some(m) => a.dwithin(&b, m).map(|w| w as u8 as f64), None => a.distance(&b) })) {
        Ok(v) => number(ctx, v),
        Err(e) => result_error(ctx, &e),
    }
}
unsafe extern "C" fn around_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    match point_at(*argv).filter(|_| ffi::sqlite3_value_type(*argv.add(1)) != ffi::SQLITE_NULL) {
        Some(p) => result_text(ctx, &Any::Around(p, ffi::sqlite3_value_double(*argv.add(1))).json()),
        None => ffi::sqlite3_result_null(ctx),
    }
}
unsafe extern "C" fn outline_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let place = text(*argv);
    result(ctx, caught(|| match place {
        Some(p) => Ok(e.outline(&p).map_err(|e| e.replacen("within:", "outline:", 1))?.outline().map(|g| g.json())),
        None => Ok(None),
    }));
}
unsafe extern "C" fn intersects_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let (Some(g), Some(place)) = (shape_at(*argv).filter(Any::real), text(*argv.add(1))) else { return ffi::sqlite3_result_null(ctx) };
    match caught(|| Ok(e.outline(&place).map_err(|e| e.replacen("within:", "intersects:", 1))?.meets(&g))) {
        Ok(v) => ffi::sqlite3_result_int(ctx, v as c_int),
        Err(e) => result_error(ctx, &e),
    }
}
/// What a feature is, in a word (js/sql/tables.js osmSummary): the first of its tags that's a kind's.
unsafe extern "C" fn summary_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    static KEYS: OnceLock<Vec<&str>> = OnceLock::new();
    // (js/goblin/kinds.js's own list.)
    let keys = KEYS.get_or_init(|| {
        let list = include_str!("../../../js/goblin/kinds.js").split("export const KEYS = [").nth(1).and_then(|l| l.split(']').next()).unwrap_or("");
        list.split('"').skip(1).step_by(2).chain(["route_master"]).collect()
    });
    let tags: Option<serde_json::Value> = text(*argv).and_then(|t| serde_json::from_str(&t).ok());
    let found = tags.as_ref().and_then(|t| keys.iter().find_map(|k| Some((k, t.get(k).filter(|v| !v.is_null())?))));
    result(ctx, Ok(found.map(|(k, v)| format!("{k}={}", v.as_str().map_or_else(|| v.to_string(), String::from)))));
}
/// collect(shape): a group's shapes as one, gathered in what SQLite keeps for the group.
unsafe extern "C" fn collect_step(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let at = ffi::sqlite3_aggregate_context(ctx, size_of::<*mut Vec<Any>>() as c_int) as *mut *mut Vec<Any>;
    if at.is_null() {
        return ffi::sqlite3_result_error_nomem(ctx);
    }
    if (*at).is_null() {
        *at = Box::into_raw(Box::default());
    }
    (**at).extend(shape_at(*argv));
}
unsafe extern "C" fn collect_final(ctx: *mut ffi::sqlite3_context) {
    let at = ffi::sqlite3_aggregate_context(ctx, 0) as *mut *mut Vec<Any>;
    let gs = if at.is_null() || (*at).is_null() { Vec::new() } else { *Box::from_raw(std::mem::replace(&mut *at, std::ptr::null_mut())) };
    result(ctx, caught(|| Ok(Any::collect(gs).map(|g| g.json()))));
}

type Func = unsafe extern "C" fn(*mut ffi::sqlite3_context, c_int, *mut *mut ffi::sqlite3_value);
pub unsafe extern "C" fn find_function(vt: *mut ffi::sqlite3_vtab, n: c_int, name: *const c_char, f: *mut Option<Func>, arg: *mut *mut c_void) -> c_int {
    if n != 2 {
        return 0;
    }
    let name = CStr::from_ptr(name).to_bytes().to_ascii_lowercase();
    match &name[..] {
        b"within" => {
            *f = Some(within_fn);
            *arg = (*(vt as *mut Table)).e as *mut c_void;
            WITHIN
        }
        b"intersects" => {
            *f = Some(intersects_fn);
            *arg = (*(vt as *mut Table)).e as *mut c_void;
            INTERSECTS
        }
        b"has_tag" | b"tag_is" => {
            *f = Some(has_tag_fn);
            *arg = if name == b"tag_is" { 1 as *mut c_void } else { std::ptr::null_mut() };
            HAS_TAG
        }
        _ => 0,
    }
}

static MODULE: OnceLock<Module> = OnceLock::new();
struct Module(ffi::sqlite3_module);
// SAFETY: functions and nulls, never written after it's made.
unsafe impl Sync for Module {}
unsafe impl Send for Module {}

/// pois and its functions, on a connection. The engine lasts as long as the process.
pub fn add(db: &rusqlite::Connection, e: &'static Engine) -> Res<()> {
    let m = MODULE.get_or_init(|| {
        // SAFETY: a module of nulls is one with no methods.
        let mut m: ffi::sqlite3_module = unsafe { std::mem::zeroed() };
        m.iVersion = 1;
        m.xConnect = Some(connect);
        m.xBestIndex = Some(best_index);
        m.xDisconnect = Some(disconnect);
        m.xOpen = Some(open);
        m.xClose = Some(close);
        m.xFilter = Some(filter);
        m.xNext = Some(next);
        m.xEof = Some(eof);
        m.xColumn = Some(column);
        m.xRowid = Some(rowid);
        m.xFindFunction = Some(find_function);
        Module(m)
    });
    let e_ = e;
    let e = e as *const Engine as *mut c_void;
    let det = ffi::SQLITE_UTF8 | ffi::SQLITE_DETERMINISTIC;
    // SAFETY: the engine and the module are static, and each function reads only the arguments it's registered with.
    unsafe {
        let db = db.handle();
        let func = |name: &CStr, n: c_int, data: *mut c_void, f: Func| ffi::sqlite3_create_function_v2(db, name.as_ptr(), n, det, data, Some(f), None, None, None);
        let mut rc = ffi::sqlite3_create_module_v2(db, c"pois".as_ptr(), &m.0, e, None);
        rc |= crate::named::add(db, e_);
        rc |= func(c"within", 2, e, within_fn);
        rc |= func(c"has_tag", 2, std::ptr::null_mut(), has_tag_fn);
        rc |= func(c"tag_is", 2, 1 as *mut c_void, has_tag_fn);
        rc |= func(c"osm_id", 1, e, osm_id_fn);
        for (which, name) in [c"line_length", c"road_length", c"area"].into_iter().enumerate() {
            rc |= func(name, 1, which as *mut c_void, measure_fn);
        }
        let none = std::ptr::null_mut();
        rc |= func(c"centroid", 1, none, centroid_fn);
        rc |= func(c"hull", 1, none, hull_fn);
        rc |= func(c"distance", 2, none, distance_fn);
        rc |= func(c"dwithin", 3, none, distance_fn);
        rc |= func(c"around", 2, none, around_fn);
        rc |= func(c"outline", 1, e, outline_fn);
        rc |= func(c"intersects", 2, e, intersects_fn);
        rc |= func(c"osm_summary", 1, none, summary_fn);
        rc |= ffi::sqlite3_create_function_v2(db, c"collect".as_ptr(), 1, det, none, None, Some(collect_step), Some(collect_final), None);
        if rc != ffi::SQLITE_OK {
            return Err(format!("SQLite: {rc}"));
        }
    }
    Ok(())
}
