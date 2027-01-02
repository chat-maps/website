// SPDX-License-Identifier: AGPL-3.0-only
//! pois as a table of SQLite's: its conditions on tags, within() and lon and
//! lat say what to read.
use crate::geometry::Pt;
use crate::few::{self, By, Few, Way};
use crate::lastedit::{rank, Dates};
use crate::lately::Lately;
use crate::members::Lists;
use crate::log::{key_of, Fate, Log};
use crate::scan::{grouped, Group, Made, Scan};
use rustc_hash::FxHashMap;
use crate::host::{Host, Once};
use crate::names::Names;
use crate::outline;
use crate::shapes::{list, metres, num, Place, Shape as Any};
use crate::places::Index as Places;
use crate::outline::Square;
use crate::tiledec::{self, Geom, Links, Rec};
use crate::wordsearch::Counted;
use crate::tiles::{box_of, Big, Area, Data, Row, Tag, Want};
use crate::vtab::{binary, bounds, placed, with_number, said, unsaid, caught, each_in, result_error, result_said, result_text, take_in, text, Bounds, Ctx, Value, EQ, HAS_TAG, INTERSECTS, LIKE, SHARES, WITHIN};
use crate::named::Which;
use crate::nearest::Nearest;
use crate::Res;
use rusqlite::ffi;
use std::collections::{HashMap, VecDeque};
use std::ffi::{c_int, c_void, CStr};
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex, OnceLock};

const SCHEMA: &CStr = c"CREATE TABLE x(name TEXT, osm TEXT, tags TEXT, popularity INTEGER, lon REAL, lat REAL, geom TEXT, shape TEXT, members TEXT, parents TEXT, edited TEXT HIDDEN, version INTEGER HIDDEN, _tag TEXT HIDDEN, _place TEXT HIDDEN, _reach TEXT HIDDEN, _count INTEGER HIDDEN, _shape TEXT HIDDEN, _shape_bin HIDDEN, _area HIDDEN, _length HIDDEN, shared_nodes TEXT HIDDEN, alt_name TEXT HIDDEN, loc_name TEXT HIDDEN, short_name TEXT HIDDEN, official_name TEXT HIDDEN, old_name TEXT HIDDEN, brand TEXT HIDDEN, iata TEXT HIDDEN, icao TEXT HIDDEN, faa TEXT HIDDEN, names TEXT HIDDEN, address TEXT HIDDEN, tile TEXT HIDDEN, _t0 HIDDEN, _t1 HIDDEN, _t2 HIDDEN, _t3 HIDDEN, _t4 HIDDEN, _t5 HIDDEN, _t6 HIDDEN, _t7 HIDDEN)";
const OSM: c_int = 1;
const TAGS: c_int = 2;
const POPULARITY: c_int = 3;
/// How many lookups by a name, of one box or place, before a join's reads its box instead (named_rows).
const JOIN_FEW: usize = 3;
const LON: c_int = 4;
const LAT: c_int = 5;
const GEOM: c_int = 6;
const SHAPE: c_int = 7;
const MEMBERS: c_int = 8;
const PARENTS: c_int = 9;
/// Its last edit and version, of the build's metadata (lastedit.rs, #1171). Hidden, so that a
/// select * doesn't read their files (#1376).
pub const EDITED: c_int = 10;
pub const VERSION: c_int = 11;
const TAG: c_int = 12;
const PLACE: c_int = 13;
const REACH: c_int = 14;
/// How many rows it stands for: 1, but in a count (Engine's counts).
const COUNT: c_int = 15;
/// Its shape, for simplify() alone: a huge one with a coarse outline not read, but where simplify
/// finds it (HELD, and its place in Engine's held).
const HANDED: c_int = 16;
const HELD: &str = "\u{1}held:";
/// Its shape, for the other shape functions: Any::bytes.
const SHAPE_AS_BYTES: c_int = 17;
/// area(shape) and line_length(shape) (hidden.rs).
pub const AREA: c_int = 18;
pub const LENGTH: c_int = 19;
/// Where its OSM nodes that another feature has too are (#1283): as in its shape, but a squared ring's its own.
/// Hidden, so that a select * is no longer for it, and a huge shape's still its outline.
pub const NODES: c_int = 20;
/// A feature's other names, each a tag's value (#1331): alt_name to brand, then an airport's codes.
const ALIASES: c_int = 21;
/// All its names, ';' between (wordsearch.rs names_of): for `names match '…'`.
pub const ALL_NAMES: c_int = 30;
/// Its address, "35 Dekay Street Kitchener" (goblin-rs names.rs address_text): for `address match '…'`.
pub const ADDRESS: c_int = 31;
/// Where it was read from (#1461, Data::place_of): its tile, "zoom/column/row", or its block.
/// Hidden, so that a select * is the same.
const TILE: c_int = 32;
/// The first of the _t columns, a tag's value each: of Engine::keys' keys (hidden.rs).
const VALUES: c_int = 33;
/// (A plan's, that SQLite tests rows by a column that isn't one of those.)
const TESTED: c_int = 4;
/// (And that its rows are asked for in the order of their edits.)
const NEWEST: c_int = 8;
/// (An error for lib.rs alone: a count to be asked again as it was written.)
pub const EACH: &str = "each row of a count is wanted";
/// (Tags, a box of points, within()'s place, intersects()', and edited's dates.)
type Key = (Vec<Tag>, Option<[u64; 4]>, Option<String>, Option<String>, Option<Dates>);
/// A plan's: no column asked for says where a row is, or its shape (Area's bare).
const BARE: c_int = 16;
/// A plan's: its rows are asked for the values of tags alone (or for nothing), so those with the
/// same are alike (#1477).
const ALIKE: c_int = 32;
/// And one's: that it's asked how many of each there are (COUNT).
const COUNTED: c_int = 64;
/// The most rows given by the tag index's counts one by one: more are read, or over the budget.
const ALIKE_MOST: u64 = 1 << 20;
/// Those columns; and members and parents, few queries'.
const PLACED: [c_int; 11] = [LON, LAT, GEOM, SHAPE, MEMBERS, PARENTS, HANDED, SHAPE_AS_BYTES, AREA, LENGTH, NODES];
const CALLED_KEPT: usize = 4;
/// The most rows of a Scan that the next query to ask the same keeps, and how many such are known.
const SCAN_KEPT: usize = 200_000;
const SCANNED_KEPT: usize = 64;
const IDS_AT_ONCE: usize = 1024;

/// What a read of many rows was asked by, to say what would make it smaller.
#[derive(Default)]
pub struct Asked {
    tags: Vec<Tag>,
    boxed: bool,
    /// What it reads, to say: "every feature with amenity=cafe in Kitchener".
    what: String,
    /// By a name match's words.
    pub matched: bool,
    /// By the name index, a name's = or in or like.
    pub named: bool,
}
impl Asked {
    pub fn new(each: &[(Vec<Tag>, Option<String>)], boxed: bool) -> Asked {
        Asked { tags: each.first().map_or_else(Vec::new, |e| e.0.clone()), boxed, what: String::new(), matched: false, named: false }
    }
    /// And in what place, or reaching what, as it's written (a shape: that area).
    fn of(mut self, each: &[(Vec<Tag>, Option<String>)], place: Option<&str>, reach: Option<&str>) -> Asked {
        let named = |p: &str| if p.starts_with(['{', '[']) { "that area".into() } else { p.to_string() };
        let key = crate::log::key_of(each);
        let what = if self.tags.is_empty() { "everything".into() } else { format!("every feature with {key}") };
        self.what = match (place, reach) {
            (Some(p), _) => format!("{what} in {}", named(p)),
            (None, Some(p)) => format!("{what} that meets {}", named(p)),
            _ if self.boxed => format!("{what} in that box"),
            _ => format!("{what}, anywhere"),
        };
        self
    }
    /// An error as it is; one that's over the budget, with what to add to the query.
    pub fn advise(&self, e: &Engine, err: String) -> String {
        if !err.starts_with("over budget") {
            return err;
        }
        let (eg, tags) = ("tags ->> 'amenity' = 'cafe'", &self.tags);
        // (What it reads, and where the query's own reasons go: hints.rs, which has its text.)
        let err = if self.what.is_empty() { err } else { format!("{err}. It reads {}{WHY}", self.what) };
        let place = if self.boxed { "a smaller box" } else { "a box: within(geom, 'Kitchener')" };
        let whole = e.data.had().is_none_or(|d| tags.iter().any(|t| d.copy_has(t)));
        if self.matched || self.named {
            // (Read by the name index, or its words, not the whole planet, #1404.)
            let over = err.rsplit_once(", over ").map_or("the budget", |o| o.1.split(". It reads").next().unwrap_or(o.1));
            let add = match (tags.is_empty(), self.boxed) { (true, _) => format!("a tag ({eg}), or {place}"), (false, false) => place.to_string(), (false, true) => format!("another tag, or {place}") };
            let which = if self.matched { "whose names match it" } else { "of that name" };
            format!("over budget: the features {which} are over {over}. Add {add}")
        } else if tags.is_empty() && !self.boxed {
            // (Not what it needs at least: what it found it would read first, of all there is.)
            let over = err.rsplit_once(", over ").map_or("the budget", |o| o.1.split(". It reads").next().unwrap_or(o.1));
            format!("over budget: with no tag and no box, this query reads the whole planet, over {over}{WHY}. Add a tag ({eg}), or {place}")
        } else if tags.is_empty() {
            format!("{err}. Add a tag ({eg}), or {place}")
        } else if !whole && e.data.had().is_some_and(|d| tags.iter().any(|t| d.indexed_all(t))) {
            format!("{err}. The features with {} are spread over many places in the data. Add another tag ({eg}), or {place}", tags[0].key)
        } else if !whole {
            format!("{err}. The tag index doesn't have every feature with {}: some roads, buildings or points have it, and only their tiles do. Add another tag ({eg}), or {place}", tags[0].key)
        } else if !self.boxed {
            format!("{err}. Add {place}")
        } else {
            format!("{err}. Add another tag, or a smaller box")
        }
    }
}
/// Where in an error hints.rs puts what else of the query makes it read so much.
pub const WHY: char = '\u{1}';
const GIVEN_KEPT: usize = 8_000_000;

/// What a read that may stop early, or a sorted one, was asked: each tag-list, a box, a place, an order.
type FewKey = (Vec<(Vec<Tag>, Option<String>)>, Option<[u64; 4]>, Option<String>, Option<By>, Option<Dates>);
type Sorted = Arc<(Arc<Vec<Row>>, Vec<Option<String>>)>;
/// (About what one holds, for how many are kept.)
const FEW_ROWS: usize = 10_000;
const LIMIT: c_int = ffi::SQLITE_INDEX_CONSTRAINT_LIMIT;
const OFFSET: c_int = ffi::SQLITE_INDEX_CONSTRAINT_OFFSET;
/// A read's rows, and which are whose: a join may ask it for each of many ids.
/// A row of the name index alone (Engine::named_bare): its name and id, and (if asked for) its
/// point (1e-7°) and popularity.
#[derive(Clone)]
pub struct Bare {
    pub name: Arc<str>,
    pub t: u8,
    pub id: i64,
    pub x: i32,
    pub y: i32,
    pub pop: i64,
}

pub struct Found {
    pub rows: Arc<Vec<Row>>,
    by_id: OnceLock<FxHashMap<(u8, i64), u32>>,
    by_name: OnceLock<FxHashMap<String, Vec<u32>>>,
    /// From the south.
    by_lat: OnceLock<Vec<u32>>,
}
impl Found {
    pub fn new(rows: Vec<Row>) -> Found {
        Found { rows: Arc::new(rows), by_id: OnceLock::new(), by_name: OnceLock::new(), by_lat: OnceLock::new() }
    }
    fn ids(&self) -> &FxHashMap<(u8, i64), u32> {
        self.by_id.get_or_init(|| self.rows.iter().enumerate().map(|(i, r)| ((r.rec().t, r.rec().id), i as u32)).collect())
    }
    pub fn at(&self, id: (u8, i64)) -> Option<Row> {
        self.ids().get(&id).map(|&i| self.rows[i as usize].clone())
    }
    fn named(&self, name: &str) -> Vec<Row> {
        let by = self.by_name.get_or_init(|| {
            let mut m: FxHashMap<String, Vec<u32>> = FxHashMap::default();
            for (i, r) in self.rows.iter().enumerate() {
                if let Some(n) = r.tile.get(r.rec(), "name") {
                    match m.get_mut(&*n) {
                        Some(v) => v.push(i as u32),
                        None => drop(m.insert(n.into_owned(), vec![i as u32])),
                    }
                }
            }
            m
        });
        by.get(name).into_iter().flatten().map(|&i| self.rows[i as usize].clone()).collect()
    }
    /// Those in a place.
    fn near(&self, place: &Place) -> Vec<Row> {
        let y = |i: &u32| self.rows[*i as usize].y as f64 / 1e7;
        let by = self.by_lat.get_or_init(|| { let mut l: Vec<u32> = (0..self.rows.len() as u32).collect(); l.sort_unstable_by_key(|&i| self.rows[i as usize].y); l });
        let (s, n) = (place.bbox[1] - 1e-7, place.bbox[3] + 1e-7);
        by[by.partition_point(|i| y(i) < s)..].iter().take_while(|i| y(i) <= n).map(|&i| &self.rows[i as usize]).filter(|r| place.has([r.x as f64 / 1e7, r.y as f64 / 1e7])).cloned().collect()
    }
    fn of(&self, ids: &[String]) -> Vec<Row> {
        let by = self.ids();
        ids.iter().filter_map(|id| by.get(&id_of(id)?)).map(|&i| self.rows[i as usize].clone()).collect()
    }
}
/// An id's type and number, as pois' osm says them.
pub fn id_of(osm: &str) -> Option<(u8, i64)> {
    let (t, id) = (LETTER.iter().position(|l| osm.starts_with(l))?, osm.get(1..)?.parse::<i64>().ok()?);
    (is_osm(osm) && osm[1..] == id.to_string()).then_some((t as u8, id))
}

pub struct Engine {
    host: Arc<dyn Host>,
    /// The layers over it, if it's asked for the latest (latest.rs); what they replace of it; and a layer's: the full build it's over.
    pub late: OnceLock<crate::latest::Late>,
    pub gone: OnceLock<Vec<crate::latest::Gone>>,
    pub under: OnceLock<&'static Engine>,
    data: Once<Data>,
    places: Once<Places>,
    outlines: Mutex<HashMap<String, Arc<Place>>>,
    /// Places given as shapes, and how many characters of them: asked again row by row.
    given: Mutex<(HashMap<String, Arc<Place>>, usize)>,
    /// The last reads' rows: a join's inner table is asked the same again, a row at a time.
    kept: Lately<Key, Arc<Found>>,
    /// The same, of rows made without where they are.
    bare: Lately<Key, Arc<Found>>,
    /// What this query has gone through by a Scan, which keeps nothing: asked again, its rows are
    /// kept. And what those before went through to the end, of few enough rows to keep (true).
    scanned: Mutex<Vec<(Key, bool)>>,
    before: Mutex<Before>,
    few: Lately<FewKey, Arc<Mutex<Few>>>,
    sorted: Lately<FewKey, Sorted>,
    /// What this query asked for by dates: asked the same by others (a join's, a row at a time),
    /// it's read whole, once, and kept.
    dated: Mutex<Vec<FewKey>>,
    names: Once<Names>,
    words: Once<crate::wordsearch::Words>,
    /// Whether the query is a count that tagsql.rs made a sum: a Scan's rows are given a part of
    /// them at a time, till a column of one is asked for.
    pub counts: AtomicBool,
    /// Whether nothing in the statement tells one row from another but its columns' values
    /// (tagsql::rows_alike).
    pub alike: AtomicBool,
    limited: AtomicBool,
    /// Whether it may, whatever it joins: lookups by id ahead of those asked for are few.
    careful: AtomicBool,
    lists: Mutex<Lists>,
    /// A query's lookups of names by the name index, by their tags, box and place (#1331): a
    /// join's inner table, looked up for each outer row, is read by its box after a few.
    by_names: Mutex<HashMap<ByName, usize>>,
    /// Whether the query's found no name index to open: not asked for again till the next.
    no_names: AtomicBool,
    stops: AtomicBool,
    held: Mutex<Vec<(Arc<Vec<Big>>, String)>>,
    /// The last huge shape's GeoJSON, by its parts (held: none other's the same) and how brief:
    /// a join's outer row's, asked for again for each inner one's (#1271).
    shaped: Mutex<Option<(Arc<Vec<Big>>, usize, Arc<str>)>>,
    /// The features last looked up by id: a join's inner one, looked up again for each outer row (#1271).
    by_ids: Mutex<std::collections::VecDeque<(String, Option<Row>)>>,
    /// Whether shapes only handed back may be outlines (lib.rs given).
    pub givens: AtomicBool,
    /// Shapes only handed back needn't be more than this many letters: a table shows no more. 0: all.
    pub brief: AtomicUsize,
    /// Of the last answer with outlines: whose each was, and its huge shapes, its whole one among them.
    handed: Mutex<HashMap<String, Arc<Vec<Big>>>>,
    pub log: Mutex<Log>,
    keys: Mutex<Arc<Vec<String>>>,
    /// The last few places asked for in it, and their names.
    called: Mutex<VecDeque<(String, String)>>,
    pub near: crate::nearest::Kept,
    /// The query's nearest() tags, said in it: read together (#1513).
    pub near_tags: Mutex<Vec<String>>,
    pub shares: Mutex<crate::shares::Shares>,
}

type ByName = (Vec<Tag>, Option<[u64; 4]>, Option<String>);
/// As a part of a read began: how many there were `scanned`, and no_names; and what's been added to by_names since.
#[derive(Default)]
struct Before {
    scanned: usize,
    no_names: bool,
    names: Vec<ByName>,
}
impl Engine {
    pub fn new(host: Arc<dyn Host>) -> Engine {
        Engine { host, late: OnceLock::new(), gone: OnceLock::new(), under: OnceLock::new(), careful: AtomicBool::new(false), lists: Default::default(), by_names: Default::default(), no_names: AtomicBool::new(false), data: Once::default(), places: Once::default(), outlines: Default::default(), given: Default::default(), kept: Default::default(), bare: Default::default(), held: Default::default(), shaped: Default::default(), by_ids: Default::default(), givens: AtomicBool::new(false), brief: AtomicUsize::new(0), handed: Default::default(), scanned: Default::default(), before: Default::default(), few: Default::default(), sorted: Default::default(), names: Once::default(), counts: AtomicBool::new(false), alike: AtomicBool::new(false), limited: AtomicBool::new(false), stops: AtomicBool::new(false), log: Default::default(), keys: Default::default(), called: Default::default(), dated: Default::default(), near: Default::default(), near_tags: Default::default(), shares: Default::default(), words: Once::default() }
    }

    /// The name index, read at the first asking.
    pub fn names(&self) -> Res<&Names> {
        self.names.get(|| Names::open(self.host.clone()))
    }
    /// The name index's words (#1331, experimental): `name match`'s.
    pub fn words(&self) -> Res<&crate::wordsearch::Words> {
        self.words.get(|| crate::wordsearch::Words::open(self.host.clone()))
    }
    /// Whether the query may stop before its last row (a limit, exists): so read a little at a time.
    pub fn limited(&self) -> bool {
        self.limited.load(Relaxed)
    }
    pub fn starts(&'static self, sql: &str) {
        let s = sql.to_lowercase();
        let mut scanned = self.scanned.lock().unwrap();
        scanned.retain(|k| k.1);
        let old = scanned.len().saturating_sub(SCANNED_KEPT);
        scanned.drain(..old);
        drop(scanned);
        *self.log.lock().unwrap() = Log::default();
        if let Some(l) = self.late.get() {
            l.starts(sql);
        }
        self.held.lock().unwrap().clear();
        self.dated.lock().unwrap().clear();
        self.shares.lock().unwrap().starts(&s);
        self.limited.store(["limit", "exists"].iter().any(|w| s.contains(w)), Relaxed);
        self.stops.store(crate::tagsql::stops_early(sql), Relaxed);
        self.careful.store(crate::tagsql::may_stop(sql), Relaxed);
        self.lists.lock().unwrap().begins();
        self.by_names.lock().unwrap().clear();
        self.no_names.store(false, Relaxed);
        // (The map's index read while SQLite takes the SQL, and beside a place's outline.)
        if ["pois", "nearest"].iter().any(|t| s.contains(t)) {
            #[cfg(not(target_arch = "wasm32"))]
            std::thread::spawn(|| self.data().is_ok());
        }
    }

    /// A part of a read begins; or (again) does over, as if it hadn't (together.rs): what it said besides what it read, unsaid.
    pub fn tries(&self, again: bool) {
        let (mut before, mut scanned, mut log) = (self.before.lock().unwrap(), self.scanned.lock().unwrap(), self.log.lock().unwrap());
        let mut lists = self.lists.lock().unwrap();
        if again {
            scanned.truncate(before.scanned);
            self.no_names.store(before.no_names, Relaxed);
            let mut by = self.by_names.lock().unwrap();
            before.names.iter().for_each(|k| if let Some(n) = by.get_mut(k) { *n -= 1; });
            lists.again();
            log.unsay();
        }
        lists.part();
        // (What's read weighs in how the rest is: as it did at first.)
        if let Some(d) = self.data.had() {
            d.tries(again);
        }
        *before = Before { scanned: scanned.len(), no_names: self.no_names.load(Relaxed), names: Vec::new() };
        log.said = crate::together::part().then(Vec::new);
    }
    /// The keys that the next statement's _t columns are of.
    pub fn keys(&self, keys: Vec<String>) {
        *self.keys.lock().unwrap() = Arc::new(keys);
    }
    pub fn keys_now(&self) -> Arc<Vec<String>> {
        self.keys.lock().unwrap().clone()
    }

    /// The features of a name (like: of names starting so), in a box and a place if asked, by
    /// where the name index says their blocks are (#1331). None: read them as if there were no
    /// index: there's none that's the data's pair (its rows' blocks of these very packs: of the
    /// same GOB, packed the same), it can't say all of them (named::refs_named), or a box's read
    /// of the place is less.
    /// With a limit, its blocks a few at a time, more each time, till that many rows are kept
    /// (`keep`: of the tags asked), or there are none left.
    /// By popularity (`popular`): the most popular first, as the index says, a few at a time, till
    /// the limit's are kept and none left can be more popular (#1483); the rows then in that order.
    #[allow(clippy::too_many_arguments)]
    pub fn named_rows(&self, name: &str, like: bool, bbox: Option<[f64; 4]>, place: Option<&str>, tags: &[Tag], limit: Option<usize>, popular: bool, keep: &dyn Fn(&Row) -> bool) -> Res<Option<Vec<Row>>> {
        const MOST: usize = 4096; // (blocks)
        // (A box's read cheap enough, it's read, and the name index isn't: kept, it's every
        // other row's of a join too, which a name's blocks aren't.)
        const CHEAP: u64 = 1 << 20;
        if self.no_names.load(Relaxed) {
            return Ok(None);
        }
        let n = match self.names() {
            Ok(n) => n,
            Err(e) if crate::together::later(&e) => return Err(e),
            Err(_) => {
                self.no_names.store(true, Relaxed);
                return Ok(None);
            }
        };
        let d = self.data()?;
        if n.packs.as_deref() != Some(d.packs.as_str()) || !d.about().0.same(&n.source) {
            return Ok(None);
        }
        // (A join's inner table after a few: by its box, kept, and every outer row's then.)
        const FEW: usize = JOIN_FEW;
        let whole = bbox.is_none() && place.is_none();
        if !whole {
            let mut by = self.by_names.lock().unwrap();
            let key: ByName = (tags.to_vec(), bbox.map(|b| b.map(f64::to_bits)), place.map(str::to_string));
            let k = by.entry(key.clone()).or_default();
            *k += 1;
            if crate::together::part() {
                self.before.lock().unwrap().names.push(key);
            }
            if *k > FEW {
                return Ok(None);
            }
        }
        let (b, o) = self.within(bbox, place)?;
        let area = Area { bbox: Area::round(b), outline: o.clone(), ring: false, bare: false };
        let by_box = if whole { u64::MAX } else { d.box_cost(tags, &area)? };
        if by_box <= CHEAP {
            return Ok(None);
        }
        let w = crate::named::STANDS_WITHIN;
        let near = (!whole).then(|| [b[0] - w, b[1] - w, b[2] + w, b[3] + w]);
        // (By popularity, with a limit: only the most popular are read, however many there are, #1521.)
        let most = if popular && limit.is_some() { usize::MAX } else { MOST };
        let Some(refs) = crate::named::refs_named(n, name, like, near, most, false)? else { return Ok(None) };
        // (The index's names are as it looks them up: "Tim Horton's" is one of "Tim Hortons".
        // A limit's rows are those SQLite keeps, of the name as written, #1520.)
        let keep = &|r: &Row| keep(r) && r.tile.get(r.rec(), "name").is_some_and(|v| is_named(&v, name, like));
        if popular {
            return self.popular_by_refs(refs, by_box, whole, b, o, limit, keep);
        }
        let refs: Vec<crate::named::Ref> = refs.into_iter().map(|f| f.0).collect();
        self.rows_by_refs(refs, by_box, whole, b, o, limit, keep)
    }
    /// The features of any of these names (each: whether it's a like's start) that a match is asked
    /// of too, by where the name index says their blocks are, if that's no more than `most` to
    /// read. None: it's more, or the index can't say all of them. (`few`: a name of more than a
    /// few blocks isn't looked up to its end.)
    pub fn named_for_match(&self, names: &[(String, bool)], bbox: Option<[f64; 4]>, place: Option<&str>, most: u64, few: bool, keep: &dyn Fn(&Row) -> bool) -> Res<Option<Vec<Row>>> {
        let blocks = if few { 32 } else { 4096 };
        let (n, d) = (self.names()?, self.data()?);
        if n.packs.as_deref() != Some(d.packs.as_str()) || !d.about().0.same(&n.source) {
            return Ok(None);
        }
        let whole = bbox.is_none() && place.is_none();
        let (b, o) = self.within(bbox, place)?;
        let w = crate::named::STANDS_WITHIN;
        let near = (!whole).then(|| [b[0] - w, b[1] - w, b[2] + w, b[3] + w]);
        let mut refs = Vec::new();
        for (name, like) in names {
            let Some(found) = crate::named::refs_named(n, name, *like, near, blocks, few)? else { return Ok(None) };
            refs.extend(found.into_iter().map(|f| f.0));
        }
        self.rows_by_refs(refs, most, whole, b, o, None, keep)
    }
    /// rows_by_refs's, the most popular first (#1483): their refs by the index's popularity, a
    /// batch at a time (more each time), till `limit` are kept and the next is less popular than
    /// the least of them. Its rows, the most popular first.
    #[allow(clippy::too_many_arguments)]
    fn popular_by_refs(&self, mut refs: Vec<crate::named::Found>, by_box: u64, whole: bool, b: [f64; 4], o: Option<Arc<Place>>, limit: Option<usize>, keep: &dyn Fn(&Row) -> bool) -> Res<Option<Vec<Row>>> {
        let d = self.data()?;
        let Some(limit) = limit else {
            let refs = refs.into_iter().map(|f| f.0).collect();
            let mut rows = self.rows_by_refs(refs, by_box, whole, b, o, None, keep)?;
            if let Some(rows) = &mut rows {
                rows.sort_by_key(|r| std::cmp::Reverse(crate::few::popularity(r)));
            }
            return Ok(rows);
        };
        refs.sort_by_key(|f| std::cmp::Reverse(f.3));
        // (What all of them would cost: more than a box's, it's not by them.)
        let mut blocks: Vec<(u64, u64)> = refs.iter().map(|f| (f.0 .2[0], f.0 .2[1])).collect();
        blocks.sort_unstable();
        blocks.dedup();
        if d.read_cost(&blocks) > by_box {
            return Ok(None);
        }
        let mut seen = rustc_hash::FxHashSet::default();
        let pt = |r: &Row| [r.x as f64 / 1e7, r.y as f64 / 1e7];
        let had = d.had_of(Area::round(b));
        let fits = |r: &Row| keep(r) && (whole || r.in_box(&had, &b) && o.as_ref().is_none_or(|o| o.has(pt(r))));
        let (mut out, mut at, mut step): (Vec<Row>, usize, usize) = (Vec::new(), 0, limit.max(8));
        while at < refs.len() {
            let end = (at + step).min(refs.len());
            let mut batch: Vec<crate::named::Ref> = refs[at..end].iter().map(|f| f.0).collect();
            batch.sort_unstable_by_key(|r| (r.2[0], r.1));
            out.extend(d.by_refs(&batch)?.into_iter().filter(|r| seen.insert((r.rec().t, r.rec().id)) && fits(r)));
            at = end;
            if out.len() >= limit {
                out.sort_by_key(|r| std::cmp::Reverse(crate::few::popularity(r)));
                if refs.get(at).is_none_or(|f| f.3 <= crate::few::popularity(&out[limit - 1])) {
                    break;
                }
            }
            step = step.saturating_mul(4);
        }
        out.sort_by_key(|r| std::cmp::Reverse(crate::few::popularity(r)));
        Ok(Some(out))
    }
    /// The rows of the features these refs say, read block by block (if that's less than
    /// by_box), with the box b and place o's test and keep's.
    #[allow(clippy::too_many_arguments)]
    fn rows_by_refs(&self, refs: Vec<crate::named::Ref>, by_box: u64, whole: bool, b: [f64; 4], o: Option<Arc<Place>>, limit: Option<usize>, keep: &dyn Fn(&Row) -> bool) -> Res<Option<Vec<Row>>> {
        let d = self.data()?;
        let mut blocks: Vec<(u64, u64)> = refs.iter().map(|r| (r.2[0], r.2[1])).collect();
        blocks.sort_unstable();
        blocks.dedup();
        if d.read_cost(&blocks) > by_box {
            return Ok(None);
        }
        let mut seen = rustc_hash::FxHashSet::default();
        // (Where a box's read would have them: their points in it, and the place.)
        let pt = |r: &Row| [r.x as f64 / 1e7, r.y as f64 / 1e7];
        let had = d.had_of(Area::round(b));
        let fits = |r: &Row| keep(r) && (whole || r.in_box(&had, &b) && o.as_ref().is_none_or(|o| o.has(pt(r))));
        // (Its refs block by block, in the packs' order: a batch, its blocks whole.)
        let mut refs = refs;
        refs.sort_unstable_by_key(|r| (r.2[0], r.1));
        let (mut out, mut at, mut step) = (Vec::new(), 0, if limit.is_some() { 8 } else { usize::MAX });
        while at < refs.len() {
            let mut end = at;
            let mut n = 0;
            while end < refs.len() && (n < step || refs[end].2[0] == refs[end - 1].2[0]) {
                if end == at || refs[end].2[0] != refs[end - 1].2[0] {
                    n += 1;
                }
                end += 1;
            }
            out.extend(d.by_refs(&refs[at..end])?.into_iter().filter(|r| seen.insert((r.rec().t, r.rec().id)) && fits(r)));
            at = end;
            if limit.is_some_and(|l| out.len() >= l) {
                break;
            }
            step = step.saturating_mul(4);
        }
        Ok(Some(out))
    }
    /// `name match q` (#1331, experimental): the features whose name has each of q's words, by
    /// the name index's words; then those in the box and place, and keep's.
    /// `name match q and intersects(shape, to)` (#1331): every feature with q's words (where
    /// they are says nothing of what they reach), if their blocks are less to read than what
    /// reaches `to`; then those whose shape meets it, by reaching()'s test. None: they aren't.
    pub fn matched_reaching(&self, q: &str, any: bool, to: &str, tags: &[Tag], keep: &dyn Fn(&Row) -> bool) -> Res<Option<Vec<Row>>> {
        let d = self.data()?;
        let n = self.names()?;
        if n.packs.as_deref() != Some(d.packs.as_str()) || !d.about().0.same(&n.source) {
            return Ok(None);
        }
        let place = self.reached(to)?;
        let Some(blocks) = self.words()?.matched(q, None)? else { return Ok(None) };
        // (What intersects' own read would cost: its tiles'; and the words' blocks.)
        // (Of up to 1024 tiles: what the read would read of them. Not the shapes it reads to
        // test each, which aren't known till then: so the words' read when it's surely less.)
        let area = Area { bbox: place.bbox, outline: Some(place.clone()), ring: true, bare: false };
        let by_reach = d.box_cost_of(tags, &area, 1024)?;
        let parts: Vec<(u64, u64)> = blocks.iter().map(|b| (b[0], b[1])).collect();
        if d.read_cost(&parts) > by_reach {
            return Ok(None);
        }
        let ws = crate::wordsearch::Query::of(q);
        let named = |v: &str| ws.address || ws.fits(v);
        let keys: Vec<&str> = match_keys(&ws, any);
        let mut seen = rustc_hash::FxHashSet::default();
        let rows: Vec<Row> = d.by_named_blocks(&blocks, &keys, &named, false)?.into_iter().filter(|r| seen.insert((r.rec().t, r.rec().id)) && keep(r) && name_fits(&ws, any, r)).collect();
        Ok(Some(self.reaching(rows, &place)?))
    }
    /// `select count(*) from pois where name match q` (any: names match), from the lists
    /// (#1331): of features whose words are all of one name tag's, how many; of the others,
    /// those of their blocks with q's words in a name. Else every row's, as matched_rows.
    pub fn matched_count(&self, q: &str, any: bool) -> Res<i64> {
        // (All there are, then without those a layer replaces, as they were.)
        // (Of what a layer replaces, as it was: how many the lists are sure of, which are taken away; and those to test. It has only its
        // lists, no blocks to test them in: but the full build's have them still, so they're tested there, with the rest, or not.)
        // (All asked at once.)
        let each: Vec<&Engine> = std::iter::once(self).chain(self.gone().iter().filter_map(|g| g.was)).collect();
        let mut counted = crate::latest::all(each.len(), |i| each[i].words()?.counted(q, any))?;
        let own = counted.remove(0);
        let (mut sure, mut unsure) = (0, rustc_hash::FxHashSet::default());
        for c in counted {
            let (n, ids, _) = c.ok_or(EACH)?;
            sure += n as i64;
            unsure.extend(ids);
        }
        Ok(self.matched_count_all(q, any, own, &unsure)? - sure)
    }
    fn gone(&self) -> &[crate::latest::Gone] {
        self.gone.get().map_or(&[], |g| g)
    }
    /// not: those not to count, if the lists aren't sure of them. (If one of those is sure here, as a line's in one block here and in two
    /// there, it was counted, and there's no telling whether it was to be: each row's then asked for.)
    fn matched_count_all(&self, q: &str, any: bool, counted: Option<Counted>, not: &rustc_hash::FxHashSet<(u8, i64)>) -> Res<i64> {
        let d = self.data()?;
        let n = self.names()?;
        if n.packs.as_deref() != Some(d.packs.as_str()) || !d.about().0.same(&n.source) {
            return Err("name match: this name index isn't of these packs".into());
        }
        let late = !self.gone().is_empty();
        let Some((sure, ids, blocks)) = counted else {
            if late {
                return Err(EACH.into());
            }
            return Ok(self.matched_rows(q, any, None, None, None, &|_| true, &|_| Ok(None))?.len() as i64);
        };
        let ws = crate::wordsearch::Query::of(q);
        let named = |v: &str| ws.address || ws.fits(v);
        let keys: Vec<&str> = match_keys(&ws, any);
        let mut ids: rustc_hash::FxHashSet<(u8, i64)> = ids.into_iter().collect();
        if !not.is_subset(&ids) {
            return Err(EACH.into());
        }
        ids.retain(|i| !not.contains(i));
        let mut seen = rustc_hash::FxHashSet::default();
        let tested = d.by_named_blocks(&blocks, &keys, &named, late)?.into_iter().filter(|r| {
            let k = (r.rec().t, r.rec().id);
            ids.contains(&k) && seen.insert(k) && name_fits(&ws, any, r)
        }).count();
        Ok((sure + tested) as i64)
    }
    /// (by_tags: what's read by the tags instead, if it's less than the words' blocks, their
    /// cost said; None: it isn't, #1404.)
    #[allow(clippy::too_many_arguments)]
    pub fn matched_rows(&self, q: &str, any: bool, bbox: Option<[f64; 4]>, place: Option<&str>, limit: Option<usize>, keep: &dyn Fn(&Row) -> bool, by_tags: &dyn Fn(u64) -> Res<Option<Vec<Row>>>) -> Res<Vec<Row>> {
        let d = self.data()?;
        let n = self.names()?;
        if n.packs.as_deref() != Some(d.packs.as_str()) || !d.about().0.same(&n.source) {
            return Err("name match: this name index isn't of these packs".into());
        }
        let ws = crate::wordsearch::Query::of(q);
        let whole = bbox.is_none() && place.is_none();
        let (b, o) = self.within(bbox, place)?;
        // (Of a box or a place, only the features of the tiles its read would read: of the lists,
        // only their chunks of those.)
        const PIECES: usize = 16;
        let tiles = if whole { None } else { d.tiles_bytes(&Area { bbox: Area::round(b), outline: o.clone(), ring: false, bare: false }, PIECES)? };
        let words = self.words()?;
        let Some(nums) = words.matched_numbers(q, tiles.as_deref())? else { return Err("name match: no words in it".into()) };
        // (By the tags, if that's less: first as the words' read is priced without its pages of
        // blocks, which may be much of it; then, if that's less than the tags' and it isn't,
        // as their blocks say. With a limit, below: the words' first blocks may meet it.)
        // (Nor if its pages are read: an or's next tag, its features' blocks maybe read too, #1566.)
        let priced = (limit.is_none() && !words.placed(&nums)).then(|| words.priced(&nums, crate::tiles::REQUEST)).flatten();
        if let Some(most) = priced {
            if let Some(rows) = by_tags(most)? {
                return Ok(rows);
            }
        }
        let named = |v: &str| ws.address || ws.fits(v);
        let keys: Vec<&str> = match_keys(&ws, any);
        let pt = |r: &Row| [r.x as f64 / 1e7, r.y as f64 / 1e7];
        let had = d.had_of(Area::round(b));
        let fits = |r: &Row| keep(r) && (whole || r.in_box(&had, &b) && o.as_ref().is_none_or(|o| o.has(pt(r))));
        let mut seen = rustc_hash::FxHashSet::default();
        // (With a limit: a batch of the features at a time, more each time, their blocks found
        // as they're come to; and by the tags, if what's found so far says the words' read to
        // the limit would be more, #1444: few of a word's features may have the tag.)
        if let Some(l) = limit {
            let (mut out, mut at, mut step) = (Vec::new(), 0, 8);
            while at < nums.len() {
                let end = at.saturating_add(step).min(nums.len());
                let blocks = words.blocks_for(&nums[at..end])?;
                out.extend(d.by_named_blocks(&blocks, &keys, &named, false)?.into_iter().filter(|r| seen.insert((r.rec().t, r.rec().id)) && fits(r) && name_fits(&ws, any, r)));
                at = end;
                if out.len() >= l {
                    break;
                }
                // (After each batch, as what's found so far says: a few features say little.)
                if at < nums.len() {
                    // (Of those so far, how many each feature; none: half of one, of them all.)
                    let rate = (out.len() as f64).max(0.5) / at as f64;
                    let need = (((l - out.len()) as f64 / rate).ceil() as usize).min(nums.len() - at);
                    let rest = &nums[at..at + need];
                    let most = match words.priced(rest, crate::tiles::REQUEST) {
                        Some(p) => p,
                        None => d.read_cost(&words.blocks_for(rest)?.iter().map(|b| (b[0], b[1])).collect::<Vec<_>>()),
                    };
                    if let Some(rows) = by_tags(most)? {
                        return Ok(rows);
                    }
                }
                step = step.saturating_mul(4);
            }
            return Ok(out);
        }
        let blocks = words.blocks_for(&nums)?;
        let cost = d.read_cost(&blocks.iter().map(|b| (b[0], b[1])).collect::<Vec<_>>());
        if priced.is_none_or(|p| cost > p) {
            if let Some(rows) = by_tags(cost)? {
                return Ok(rows);
            }
        }
        Ok(d.by_named_blocks(&blocks, &keys, &named, false)?.into_iter().filter(|r| seen.insert((r.rec().t, r.rec().id)) && fits(r) && name_fits(&ws, any, r)).collect())
    }

    /// Every feature of a name (like: of names starting so), its name and id, from the name
    /// index alone (#1331): those whose name is their name tag's (not an alt_name's, a brand's).
    /// With `points` (#1507), each one's point and popularity too, and of those in `area` (a box
    /// and maybe a place) if asked: from its row, if it's a node or a way and its row's own
    /// feature (its point the tiles' own, to the bit: goblin-rs names' label_of is pois'); else (a
    /// relation, one its row stands for, or a way whose shape may reach a cut's box though its
    /// point's outside it) read from its block. None: as named_rows', or too many blocks to read.
    pub fn named_bare(&self, name: &str, like: bool, points: bool, area: Option<(Option<[f64; 4]>, Option<&str>)>) -> Res<Option<Vec<Bare>>> {
        if self.no_names.load(Relaxed) {
            return Ok(None);
        }
        let n = match self.names() {
            Ok(n) => n,
            Err(e) if crate::together::later(&e) => return Err(e),
            Err(_) => {
                self.no_names.store(true, Relaxed);
                return Ok(None);
            }
        };
        let d = self.data()?;
        if n.packs.as_deref() != Some(d.packs.as_str()) || !d.about().0.same(&n.source) {
            return Ok(None);
        }
        // (A join's inner table after a few, of a box or a place: by named_rows' rule, its box
        // read, kept for every outer row's.)
        if let Some((bbox, place)) = area {
            let mut by = self.by_names.lock().unwrap();
            let key: ByName = (Vec::new(), bbox.map(|b| b.map(f64::to_bits)), place.map(str::to_string));
            let k = by.entry(key.clone()).or_default();
            *k += 1;
            if crate::together::part() {
                self.before.lock().unwrap().names.push(key);
            }
            if *k > JOIN_FEW {
                return Ok(None);
            }
        }
        // (Where, if asked: as named_rows' and rows_by_refs' test it.)
        let within = area.map(|(bbox, place)| self.within(bbox, place)).transpose()?;
        let near = within.as_ref().map(|(b, _)| {
            let w = crate::named::STANDS_WITHIN;
            [b[0] - w, b[1] - w, b[2] + w, b[3] + w]
        });
        let had = within.as_ref().map(|(b, _)| d.had_of(Area::round(*b)));
        let fits = |r: &Row| within.as_ref().is_none_or(|(b, o)| r.in_box(had.as_ref().unwrap(), b) && o.as_ref().is_none_or(|o| o.has([r.x as f64 / 1e7, r.y as f64 / 1e7])));
        // (A row's point, as Row::in_box tests its feature's: in the box, and its shape in the
        // cut's, which a point in it is. Some(false): it isn't; None: a way's, outside the cut's
        // box, its shape not known.)
        let fits_at = |[x, y]: [i32; 2], t: u8| within.as_ref().map_or(Some(true), |(b, o)| {
            let (x, y, h) = (x as f64 / 1e7, y as f64 / 1e7, had.as_ref().unwrap());
            if !(x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && o.as_ref().is_none_or(|o| o.has([x, y]))) {
                return Some(false);
            }
            if x >= h[0] && x <= h[2] && y >= h[1] && y <= h[3] { Some(true) } else if t == 0 { Some(false) } else { None }
        });
        let Some(mut found) = crate::named::refs_named(n, name, like, near, usize::MAX, false)? else { return Ok(None) };
        if d.hide.any() {
            found.retain(|f| !d.hide.has(f.0.0, f.0.1));
        }
        // (An index that doesn't say whose names are as written: read, as it's written.)
        if found.iter().any(|f| f.1 == crate::named::UNSAID) {
            return Ok(None);
        }
        // (Its row says all of it: a name as written, and with points, a node's or a way's own,
        // where it says.)
        let said = |f: &crate::named::Found| f.1 == crate::named::SAME && (!points || f.0.0 < 2 && f.4.is_some_and(|at| fits_at(at, f.0.0).is_some()));
        // (The rest, whose name's written otherwise, or whose point the row hasn't: their blocks
        // read, if they're few.)
        const FEW: usize = 256;
        let other: Vec<crate::named::Ref> = found.iter().filter(|f| !said(f) && (f.1 == crate::named::OTHER || points && f.1 == crate::named::SAME)).map(|f| f.0).collect();
        let blocks: std::collections::HashSet<(u64, u64)> = other.iter().map(|r| (r.2[0], r.2[1])).collect();
        if blocks.len() > FEW {
            return Ok(None);
        }
        let mut seen = rustc_hash::FxHashSet::default();
        let mut out: Vec<Bare> = Vec::new();
        for (r, tag, name, pop, at) in found {
            let f = (r, tag, name, pop, at);
            if said(&f) && (!points || fits_at(at.unwrap_or_default(), r.0) == Some(true)) && seen.insert((r.0, r.1)) {
                let at = at.unwrap_or_default();
                out.push(Bare { name: f.2, t: r.0, id: r.1, x: at[0], y: at[1], pop });
            }
        }
        if !other.is_empty() {
            let mut other = other;
            other.sort_unstable_by_key(|r| (r.2[0], r.1));
            for r in d.by_refs(&other)? {
                if !fits(&r) {
                    continue;
                }
                if let Some(name) = r.tile.get(r.rec(), "name").filter(|_| seen.insert((r.rec().t, r.rec().id))) {
                    out.push(Bare { name: Arc::from(name.as_ref()), t: r.rec().t, id: r.rec().id, x: r.x, y: r.y, pop: crate::few::popularity(&r) });
                }
            }
        }
        Ok(Some(out))
    }

    /// The map's data, its index read at the first asking.
    pub fn data(&self) -> Res<&Data> {
        self.data.get(|| {
            crate::latest::over(self.gone(), &|| Data::open(self.host.clone()))
        })
    }

    /// The place a name finds: its OSM id.
    fn place_id(&self, place: &str) -> Res<Option<(String, String)>> {
        let h = &*self.host;
        Ok(self.places.get(|| Places::open(h))?.called(h, place)?.map(|p| (p.osm.clone(), p.describe())))
    }

    /// What's to be said of a place that isn't: the one it's likely to be.
    fn near_place(&self, place: &str) -> String {
        let near = self.places.had().and_then(|p| p.near(&*self.host, place).ok().flatten());
        near.map_or(String::new(), |p| format!(". Did you mean {}?", p.describe()))
    }

    /// A read begins: what a table is asked, for the query's log.
    pub fn asks(&self, table: &'static str, key: String, bbox: bool, place: Option<&str>, reach: Option<&str>) {
        let called = |p: &str| {
            let mut had = self.called.lock().unwrap();
            if let Some(c) = had.iter().find(|c| c.0 == p) {
                return c.1.clone();
            }
            // (One it can't find: the read's to say.)
            let Ok(o) = self.outline(p) else { return p.to_string() };
            if had.len() >= CALLED_KEPT {
                had.pop_front();
            }
            had.push_back((p.into(), o.label.clone()));
            o.label.clone()
        };
        let mut places: Vec<String> = place.map(called).into_iter().collect();
        if bbox {
            places.push("a box".into());
        }
        let crossing = reach.map(called).into_iter().collect();
        self.log.lock().unwrap().asked(table, key, places, crossing);
    }

    /// within()'s place: an OSM id's outline, or a name's.
    pub fn outline(&self, place: &str) -> Res<Arc<Place>> {
        // (A layer has no places: those of what it's over.)
        if let Some(e) = self.under.get() {
            return e.outline(place);
        }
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
        // (Any of a few, as tagsql.rs says it.)
        if let Some(each) = place.starts_with('[').then(|| serde_json::from_str::<Vec<String>>(place).ok()).flatten() {
            if let Some(o) = self.outlines.lock().unwrap().get(place) {
                return Ok(o.clone());
            }
            let each = each.iter().map(|p| self.outline(p)).collect::<Res<Vec<_>>>()?;
            let o = Arc::new(Place::any(&each).ok_or("within: no place")?);
            self.outlines.lock().unwrap().insert(place.into(), o.clone());
            return Ok(o);
        }
        let k = place.trim().to_lowercase();
        if let Some(o) = self.outlines.lock().unwrap().get(&k) {
            return Ok(o.clone());
        }
        // (The full build's read and the layer's each ask, at once: the second waits for the first's.)
        let _one = self.late.get().map(|l| l.outline.lock().unwrap_or_else(|e| e.into_inner()));
        if let Some(o) = _one.as_ref().and_then(|_| self.outlines.lock().unwrap().get(&k).cloned()) {
            return Ok(o);
        }
        let is_id = is_osm(&k);
        let (id, label, named) = if is_id {
            (k.clone(), String::new(), String::new())
        } else {
            let (id, label) = self.place_id(place).map_err(|e| format!("within: {e}"))?.ok_or_else(|| format!("within: no place called \"{place}\"{}", self.near_place(place)))?;
            (id, format!(" ({label})"), label)
        };
        let own = || if is_id && !id.starts_with('n') { self.own_outline(&id) } else { Ok(None) };
        // (One that's changed since: its own shape now.)
        let (said, late) = match self.late.get().filter(|_| !id.starts_with('n')) {
            Some(l) => crate::latest::both(|| Ok(outline::by_id(&*self.host, &id)), || l.all[1..].iter().rev().find_map(|e| e.own_outline(&id).transpose()).transpose())?,
            None => (outline::by_id(&*self.host, &id), None),
        };
        let o = if late.is_some() { late } else { match said {
            Ok(Some(o)) => Some(o),
            Ok(None) => own()?,
            // (A cut hasn't every place's outline: maybe the feature itself.)
            Err(e) => Some(own()?.ok_or_else(|| format!("within: {e}"))?),
        } }.ok_or_else(|| format!("within: no outline for \"{place}\"{label}{}", if is_id { ": only relations' and ways' ids, and nodes' only if they're places" } else { "" }))?;
        let mut o = Place::new(o).ok_or("within: an outline that isn't an area")?;
        o.label = if is_id { id } else { named };
        let o = Arc::new(o);
        self.outlines.lock().unwrap().insert(k, o.clone());
        Ok(o)
    }

    /// A relation's or way's own shape as a place, if it's an area.
    /// None: there's no such feature, or a cut has it without its shape.
    fn own_outline(&self, id: &str) -> Res<Option<Any>> {
        let Some(row) = self.by_id(id)? else { return Ok(None) };
        let r = row.rec();
        let shape = self.shape(&row)?.and_then(|s| any_of(s.geom()));
        if matches!(shape, Some(Any::Polygon(_) | Any::Polygons(_))) || shape.is_none() && row.huge.is_some() {
            return Ok(shape);
        }
        let ty = row.tile.get(r, "type").unwrap_or_default();
        let what = match r.t {
            1 => "a line".into(),
            _ if ty == "route" || row.tile.get(r, "route").is_some() => "a route".into(),
            _ if ["multipolygon", "boundary"].contains(&&*ty) => format!("a {ty} relation whose members don't close"),
            _ if ty.is_empty() => "a relation".into(),
            _ => format!("a {ty} relation"),
        };
        Err(format!("within: {id} is {what}, not an area: for what meets it, intersects(shape, (select shape from pois where osm = '{id}'))"))
    }

    /// A row's members or parents, handed to the query: which it may look up next.
    fn gives(&self, r: &Row, col: c_int) {
        let (rec, mut lists) = (r.rec(), self.lists.lock().unwrap());
        let role = |i: u32| { let mut h = rustc_hash::FxHasher::default(); r.tile.strings[i as usize].hash(&mut h); h.finish() };
        let whose = (rec.t, rec.id, col == MEMBERS);
        match col {
            MEMBERS => lists.gives(whose, rec.links().members.iter().map(|&(t, id, i)| (id, (t, role(i))))),
            _ => lists.gives(whose, rec.links().parents.iter().map(|&id| (id, (2, 0)))),
        }
    }
    /// A feature by its OSM id. None: there's none, or it's no id.
    fn by_id(&self, osm: &str) -> Res<Option<Row>> {
        const KEPT: usize = 64;
        if let Some(r) = self.by_ids.lock().unwrap().iter().find(|k| k.0 == osm) {
            return Ok(r.1.clone());
        }
        let r = id_of(osm).map_or(Ok(None), |(t, id)| {
            let d = self.data()?;
            if !self.host.local() && !d.at_hand(t, id) {
                // (Failed, or not said: the ids' indexes say.)
                let of = self.lists.lock().unwrap().untold(t, id);
                if let Some((rel, list)) = of {
                    let _ = d.members_ahead(rel, &list);
                }
                let next = self.lists.lock().unwrap().next(t, id, self.careful.load(Relaxed));
                if next.len() > 1 {
                    // (Failed, it may be of those it needn't have read, or over the budget: it alone will say.)
                    let _ = d.ids_ahead(&next);
                }
            }
            d.by_id(t, id)
        })?;
        let mut k = self.by_ids.lock().unwrap();
        if k.len() == KEPT {
            k.pop_front();
        }
        k.push_back((osm.to_string(), r.clone()));
        Ok(r)
    }

    /// The features with these ids, their reads together.
    pub fn by_ids(&self, ids: &[String]) -> Res<Vec<Row>> {
        let mut out = Vec::new();
        for some in ids.chunks(IDS_AT_ONCE) {
            let want: Vec<_> = some.iter().filter_map(|id| id_of(id)).collect();
            if want.len() > 1 && !self.host.local() {
                self.data()?.ids_ahead(&want)?;
            }
            for id in some {
                out.extend(self.by_id(id)?);
            }
        }
        Ok(out)
    }

    /// The first asking of what's too much to hold, or None.
    fn scan(&self, tags: &[Tag], by: &Option<String>, bbox: Option<[f64; 4]>, place: &Option<String>, reach: &Option<String>) -> Res<Option<(Scan, Key)>> {
        let key: Key = (tags.to_vec(), bbox.map(|b| b.map(f64::to_bits)), place.clone(), reach.clone(), None);
        if self.kept.has(&key) || self.sharing() || self.scanned.lock().unwrap().iter().any(|k| k.0 == key) {
            return Ok(None);
        }
        let Some((area, b)) = self.area(bbox, place, reach)? else { return Ok(None) };
        let scan = Scan::new(self.data()?, tags.to_vec(), by.clone(), area, b)?;
        Ok(scan.map(|s| {
            self.scanned.lock().unwrap().push((key.clone(), false));
            (s, key)
        }))
    }
    /// The same place's scan, of only the rows a test of the name may let through: None, all of
    /// one the tag index or the copy has, or few tiles' (as the scan they'd be of was).
    fn scan_named(&self, tags: &[Tag], by: &Option<String>, bbox: Option<[f64; 4]>, (place, reach): (&Option<String>, &Option<String>), want: Want) -> Res<Option<Scan>> {
        let mut tags = tags.to_vec();
        tags.push(Tag { key: "name".into(), want });
        let Some((area, b)) = self.area(bbox, place, reach)? else { return Ok(None) };
        Scan::new(self.data()?, tags, by.clone(), area, b)
    }
    /// Where a scan's rows are, and the box of their points. None: in a place and reaching another.
    fn area(&self, bbox: Option<[f64; 4]>, place: &Option<String>, reach: &Option<String>) -> Res<Option<(Area, [f64; 4])>> {
        let (b, o) = self.within(bbox, place.as_deref())?;
        Ok(match reach {
            None => Some((Area { bbox: Area::round(b), outline: o, ring: false, bare: false }, b)),
            Some(_) if o.is_some() => None,
            Some(p) => {
                let to = self.reached(p)?;
                Some((Area { bbox: Area::round(to.bbox), outline: Some(to), ring: true, bare: false }, b))
            }
        })
    }
    fn reached(&self, place: &str) -> Res<Arc<Place>> {
        self.outline(place).map_err(|e| e.replacen("within:", "intersects:", 1))
    }
    /// A Scan at its end: of few enough rows, the next query to ask the same keeps them.
    fn gone_through(&self, (scan, key): &(Scan, Key)) {
        if scan.done() && scan.had <= SCAN_KEPT {
            self.scanned.lock().unwrap().iter_mut().filter(|k| k.0 == *key).for_each(|k| k.1 = true);
        }
    }
    /// A read that may stop early (few.rs), or None. (The same asked again: as far as it had read.)
    fn few(&self, each: &[(Vec<Tag>, Option<String>)], bbox: Option<[f64; 4]>, place: &Option<String>, by: Option<By>, dates: &Option<Dates>, limit: Option<usize>) -> Res<Option<Arc<Mutex<Few>>>> {
        let key: FewKey = (each.to_vec(), bbox.map(|b| b.map(f64::to_bits)), place.clone(), by, dates.clone());
        if let Some(f) = self.few.get(&key).filter(|f| !f.lock().unwrap().broken) {
            return Ok(Some(f));
        }
        let (b, o) = self.within(bbox, place.as_deref())?;
        let bbox = self.data()?.had_of(Area::round(b));
        if bbox[0] > bbox[2] || bbox[1] > bbox[3] {
            return Ok(None);
        }
        let area = Area { bbox, outline: o, ring: false, bare: false };
        let mut ways = Vec::new();
        for (tags, said) in each {
            let Some((left, kinds)) = self.data()?.few(tags, &area, by, dates)? else { return Ok(None) };
            ways.push(Way { tags: tags.clone(), said: said.clone(), kinds, left });
        }
        let f = Arc::new(Mutex::new(Few::new(self.data()?, ways, area, b, by, dates.clone(), limit)?));
        self.few.put(key, f.clone(), FEW_ROWS);
        Ok(Some(f))
    }
    /// All the rows, the most first, and the tag each was read by.
    fn sorted(&self, each: Vec<(Vec<Tag>, Option<String>)>, bbox: Option<[f64; 4]>, place: &Option<String>, by: By, dates: &Option<Dates>, said: &mut Option<Vec<Option<String>>>) -> Res<Arc<Vec<Row>>> {
        use rayon::prelude::*;
        let key: FewKey = (each.clone(), bbox.map(|b| b.map(f64::to_bits)), place.clone(), Some(by), dates.clone());
        let had = match self.sorted.get(&key) {
            Some(had) => had,
            None => {
                let (mut seen, mut all) = (rustc_hash::FxHashSet::default(), Vec::new());
                for (i, found) in self.rows_each(each.iter().map(|e| e.0.clone()).collect(), bbox, place, &None, dates, false)?.into_iter().enumerate() {
                    all.extend(found.rows.iter().filter(|r| each.len() == 1 || seen.insert((r.rec().t, r.rec().id))).map(|r| (r.clone(), i)));
                }
                if by == By::Edited {
                    let d = self.data()?;
                    let mut srcs: Vec<u64> = all.iter().map(|r| r.0.tile.src).collect();
                    srcs.dedup();
                    d.edits.ready(&*d.host, &srcs)?;
                } else if by != By::Popularity {
                    let unsure: Vec<Row> = all.iter().filter(|r| self.told(by, &r.0).is_none()).map(|r| r.0.clone()).collect();
                    self.bigs_ahead(&unsure, Fate::Used)?;
                }
                let most = |r: &Row| self.most_of(by, r).map(few::or_least);
                let mut all = all.into_par_iter().map(|(r, i)| Ok((most(&r)?, r, i))).collect::<Res<Vec<_>>>()?;
                all.par_sort_by(|a, b| b.0.total_cmp(&a.0));
                let of = all.iter().map(|a| each[a.2].1.clone()).collect();
                let had: Sorted = Arc::new((Arc::new(all.into_iter().map(|a| a.1).collect()), of));
                self.sorted.put(key, had.clone(), had.1.len());
                had
            }
        };
        *said = Some(had.1.clone());
        Ok(had.0.clone())
    }
    /// What a read says of edited, if it's by that: not one the same as another but for its dates,
    /// nor one whose rows are held, all of them.
    fn dates_of(&self, dates: Dates, each: &[(Vec<Tag>, Option<String>)], bbox: Option<[f64; 4]>, place: &Option<String>, reach: &Option<String>) -> Option<Dates> {
        let b = bbox.map(|b| b.map(f64::to_bits));
        if !dates.any() || each.iter().all(|t| self.kept.has(&(t.0.clone(), b, place.clone(), reach.clone(), None))) {
            return None;
        }
        // (A place's and a reach's apart: neither has a line's end.)
        let of = format!("{}\n{}", place.as_deref().unwrap_or(""), reach.as_deref().unwrap_or(""));
        let key: FewKey = (each.to_vec(), b, Some(of), None, Some(dates));
        let mut had = self.dated.lock().unwrap();
        if had.iter().any(|k| (&k.0, &k.1, &k.2) == (&key.0, &key.1, &key.2) && k.4 != key.4) {
            return None;
        }
        if !had.contains(&key) {
            had.push(key.clone());
        }
        key.4
    }
    /// The box that a box and a place leave, and the place.
    fn within(&self, bbox: Option<[f64; 4]>, place: Option<&str>) -> Res<([f64; 4], Option<Arc<Place>>)> {
        let mut b = bbox.unwrap_or([-180.0, -90.0, 180.0, 90.0]);
        let o = place.map(|p| self.outline(p)).transpose()?;
        if let Some(o) = &o {
            b = [b[0].max(o.bbox[0]), b[1].max(o.bbox[1]), b[2].min(o.bbox[2]), b[3].min(o.bbox[3])];
        }
        Ok((b, o))
    }

    fn rows(&self, tags: Vec<Tag>, bbox: Option<[f64; 4]>, place: Option<String>, reach: Option<String>, dates: &Option<Dates>, bare: bool) -> Res<Arc<Found>> {
        Ok(self.rows_each(vec![tags], bbox, &place, &reach, dates, bare)?.remove(0))
    }
    /// The same of each of these lists of tags (an in's values), read together.
    fn rows_each(&self, each: Vec<Vec<Tag>>, bbox: Option<[f64; 4]>, place: &Option<String>, reach: &Option<String>, dates: &Option<Dates>, bare: bool) -> Res<Vec<Arc<Found>>> {
        // (What's shared may be asked for its shape. And a cut's rows are told by where they are.)
        let bare = bare && bbox.is_none() && place.is_none() && reach.is_none() && !self.sharing() && !self.data()?.cut();
        let keys: Vec<Key> = each.into_iter().map(|tags| (tags, bbox.map(|b| b.map(f64::to_bits)), place.clone(), reach.clone(), dates.clone())).collect();
        let mut out: Vec<Option<Arc<Found>>> = keys.iter().map(|k| self.kept.get(k).or_else(|| self.bare.get(k).filter(|_| bare))).collect();
        let left: Vec<usize> = (0..keys.len()).filter(|&i| out[i].is_none()).collect();
        if !left.is_empty() {
            let (b, o) = self.within(bbox, place.as_deref())?;
            let to = reach.as_deref().map(|p| self.reached(p)).transpose()?;
            let area = match &to {
                Some(t) => Area { bbox: Area::round(t.bbox), outline: Some(t.clone()), ring: true, bare: false },
                None => Area { bbox: Area::round(b), outline: o.clone(), ring: false, bare },
            };
            let mut found = self.data()?.query_each(&left.iter().map(|&i| &keys[i].0[..]).collect::<Vec<_>>(), area, b, dates)?;
            if let Some(o) = &o {
                use rayon::prelude::*;
                found = found.into_iter().map(|rows| rows.into_par_iter().filter(|r| o.has([r.x as f64 / 1e7, r.y as f64 / 1e7])).collect()).collect();
            }
            if to.is_some() && found.len() > 1 {
                self.huge_ahead(found.iter().flatten(), to.as_ref().unwrap())?;
            }
            for (i, mut rows) in left.into_iter().zip(found) {
                if let Some(t) = &to {
                    rows = self.reaching(rows, t)?;
                }
                let n = rows.len();
                let f = Arc::new(Found::new(rows));
                if bare { &self.bare } else { &self.kept }.put(keys[i].clone(), f.clone(), n);
                out[i] = Some(f);
            }
        }
        Ok(out.into_iter().flatten().collect())
    }

    /// Those of the rows whose shapes meet a place; with no shape, whose points are in it.
    pub fn reaching(&self, rows: Vec<Row>, place: &Place) -> Res<Vec<Row>> {
        use rayon::prelude::*;
        self.huge_ahead(rows.iter(), place)?;
        let hit = rows.par_iter().map(|r| {
            // (By what its squares say, if they do.)
            match r.parts.as_ref().map_or(Square::Some, |p| crate::reach::told(p, place)) {
                Square::All => return Ok(true),
                Square::None => return Ok(false),
                Square::Some => {}
            }
            // (Most by a point of theirs, in it; or by their boxes, no edge of it near.)
            if let (Some(g), None) = (&r.rec().g, &r.huge) {
                if first_of(g).is_some_and(|p| place.has(p.map(|v| crate::jsmath::round(v * 1e7) / 1e7))) {
                    return Ok(true);
                }
                if box_of(r.rec()).is_some_and(|b| b[0] <= b[2] && place.told(&b) == Square::None) {
                    return Ok(false);
                }
            }
            self.reaches(r.rec(), r.huge.as_ref(), [r.x as f64 / 1e7, r.y as f64 / 1e7], place)
        }).collect::<Res<Vec<bool>>>()?;
        let rows: Vec<Row> = rows.into_iter().zip(hit).filter(|r| r.1).map(|r| r.0).collect();
        self.used(rows.iter());
        Ok(rows)
    }
    /// What tells whether the rows' huge shapes meet a place, read together (tiles.rs), and said in the log.
    pub fn huge_ahead<'a>(&self, rows: impl Iterator<Item = &'a Row>, place: &Place) -> Res<()> {
        let rows: Vec<Row> = rows.filter(|r| r.huge.is_some()).cloned().collect();
        if rows.is_empty() {
            return Ok(());
        }
        let (read, got) = self.data()?.runs_ahead(&rows, place);
        if !read.is_empty() {
            let fate = if got.is_ok() { Fate::Missed } else { Fate::Needed };
            let (mut log, mut said) = (self.log.lock().unwrap(), rustc_hash::FxHashSet::default());
            for r in &rows {
                if let Some((at, (n, runs))) = r.huge_at().and_then(|(at, _)| Some((at, *read.get(&at)?))).filter(|b| said.insert(b.0)) {
                    if runs { log.some_of(at, n, || r.called(), fate) } else { log.shape(at, n, || r.called(), fate) }
                }
            }
        }
        got
    }
    /// The rows' huge shapes, read together (tiles.rs), and said in the query's log.
    pub fn bigs_ahead(&self, rows: &[Row], fate: Fate) -> Res<()> {
        let (new, got) = self.data()?.bigs_ahead(rows);
        if !new.is_empty() {
            let fate = if got.is_ok() { fate } else { Fate::Needed };
            let mut log = self.log.lock().unwrap();
            for r in rows {
                if let Some((at, n)) = r.huge_at().filter(|b| new.binary_search(&b.0).is_ok()) {
                    log.shape(at, n, || r.called(), fate);
                }
            }
        }
        got
    }
    /// These rows' huge shapes were good for something.
    pub fn used<'a>(&self, rows: impl Iterator<Item = &'a Row>) {
        let mut huge = rows.filter_map(|r| Some((r, r.huge_at()?.0))).peekable();
        if huge.peek().is_some() {
            let mut log = self.log.lock().unwrap();
            huge.for_each(|(r, at)| log.used(at, || r.called()));
        }
    }
    /// A row's huge shape is to be read by itself, if it wasn't ahead: said in the log.
    fn reads_alone<T>(&self, r: &Row, read: impl FnOnce() -> Res<T>) -> Res<T> {
        let alone = match r.huge_at() {
            Some(b) if !self.data()?.had_ahead(b.0) => Some(b),
            _ => None,
        };
        let got = read();
        if let Some((at, n)) = alone {
            self.log.lock().unwrap().shape(at, n, || r.called(), if got.is_ok() { Fate::Used } else { Fate::Needed });
        }
        got
    }
    /// Whether a record's shape meets a place; with none, whether its point is in it.
    pub fn reaches(&self, rec: &Rec, huge: Option<&Arc<Vec<Big>>>, at: Pt, place: &Place) -> Res<bool> {
        let left = huge.is_some_and(|h| h.is_empty());
        if let Some(h) = huge.filter(|_| !left) {
            // (By its box; or by the runs of it near there.)
            match rec.b().map_or(Square::Some, |b| place.told(&b)) {
                Square::All => return Ok(true),
                Square::None => return Ok(false),
                Square::Some => {}
            }
            if let Some(is) = self.data()?.runs_meet(rec, h, place)? {
                return Ok(is);
            }
        }
        let read = self.apart(rec, huge, usize::MAX)?;
        Ok(match read.as_ref().or(rec.g.as_ref()).or(rec.o.as_deref()).filter(|_| !left) {
            Some(g) => any_of(g).is_some_and(|g| place.meets(&g)),
            None if rec.t == 0 => place.meets(&Any::Point(at)),
            None => place.has(at),
        })
    }

    /// A record's shape kept apart, read now: a huge one, or its outline. None: there's none.
    fn apart(&self, rec: &Rec, huge: Option<&Arc<Vec<Big>>>, most: usize) -> Res<Option<Geom>> {
        let Some(h) = huge.filter(|h| !h.is_empty()) else { return Ok(None) };
        match self.data()?.big(h, b'g', most)? {
            None if rec.g.is_none() => self.data()?.big(h, b'o', most),
            g => Ok(g),
        }
    }
    /// Where a row's OSM nodes are that another feature has too, each once, as JSON: [[lon,lat],…].
    /// Two features with one in common have the same point here, to the letter. (A squared ring's
    /// corners aren't quite its nodes: square.rs ring_nodes.) None: it has no shape, or the build
    /// doesn't say.
    fn nodes_json(&self, r: &Row) -> Res<Option<String>> {
        Ok(self.shared_cells(r)?.map(|cells| {
            let mut out = String::new();
            list(&mut out, &cells, |o, c| coord(o, &crate::geometry::from_cell(c.0, c.1)));
            out
        }))
    }
    /// The same, as the grid's cells they're in.
    pub fn shared_cells(&self, r: &Row) -> Res<Option<Vec<crate::shares::Cell>>> {
        let rec = r.rec();
        // (One a region's cut hasn't: null.)
        if r.huge.as_ref().is_some_and(|h| h.is_empty()) {
            return Ok(None);
        }
        let whole = r.huge.as_ref().map(|h| self.reads_alone(r, || self.data()?.big_rec(h))).transpose()?.flatten();
        let rec = whole.as_ref().filter(|w| w.g.is_some()).unwrap_or(rec);
        let mut lines: Vec<&[Pt]> = Vec::new();
        fn go<'a>(g: &'a Geom, lines: &mut Vec<&'a [Pt]>) {
            match g {
                Geom::Point(p) => lines.push(std::slice::from_ref(p)),
                Geom::Line(_, l) => lines.push(l),
                Geom::Lines(_, ls) => lines.extend(ls.iter().map(|l| &l[..])),
                Geom::Polygons(ps) => lines.extend(ps.iter().flatten().map(|l| &l[..])),
                Geom::Collection(gs) => gs.iter().for_each(|g| go(g, lines)),
            }
        }
        match (&rec.g, &rec.p) {
            (Some(g), _) => go(g, &mut lines),
            (None, Some(p)) if rec.t == 0 => lines.push(std::slice::from_ref(p)),
            _ => return Ok(None),
        }
        let Some(marks) = &rec.links().nodes else { return Ok(None) };
        let (mut out, mut seen) = (Vec::new(), rustc_hash::FxHashSet::default());
        for (part, mask, nums) in marks {
            let l = lines[*part as usize];
            let l = if l.len() > 1 && l[0] == l[l.len() - 1] { &l[..l.len() - 1] } else { l };
            for (i, c) in crate::square::ring_nodes(l, nums).into_iter().enumerate() {
                if mask[i] && seen.insert(c) {
                    out.push(c);
                }
            }
        }
        Ok(Some(out))
    }
    /// A row's shape, read now if it's kept apart. None: it has only a point.
    pub fn shape(&self, r: &Row) -> Res<Option<Shape<'_>>> {
        self.shape_start(r, usize::MAX)
    }
    /// The same, or if it's kept apart no more than its first so many points.
    fn shape_start(&self, r: &Row, most: usize) -> Res<Option<Shape<'_>>> {
        let rec = r.rec();
        // (One a region's cut hasn't: null.)
        if r.huge.as_ref().is_some_and(|h| h.is_empty()) {
            return Ok(None);
        }
        if let Some(g) = self.reads_alone(r, || self.apart(rec, r.huge.as_ref(), most))? {
            return Ok(Some(Shape::Read(Box::new(g))));
        }
        // (A relation the build could make no shape of, as its members don't close: none, its
        // point its geom, #1090.)
        let which = if rec.g.is_some() { Some(false) } else { rec.o.as_ref().map(|_| true) };
        Ok(which.map(|o| Shape::Row(r.clone(), o, std::marker::PhantomData)))
    }

    pub fn metres(&self) -> f64 {
        self.data().ok().and_then(|d| d.coarse_metres()).unwrap_or(0.0)
    }
    fn coarse(&self) -> bool {
        self.data().is_ok_and(|d| d.coarse_metres().is_some())
    }
    /// Its shape handed to simplify(), if it's a huge one with a coarse outline: what to call it.
    fn hold(&self, r: &Row) -> Option<String> {
        let h = r.huge.as_ref().filter(|h| [b'g', b'c'].iter().all(|k| h.iter().any(|b| b.kind == *k)))?;
        let mut held = self.held.lock().unwrap();
        if held.last().is_none_or(|l| !Arc::ptr_eq(&l.0, h)) {
            let rec = r.rec();
            held.push((h.clone(), format!("{}{}", LETTER[rec.t as usize], rec.id)));
        }
        Some(format!("{HELD}{}", held.len() - 1))
    }
    /// The coarse outlines of the shapes held that these values are, all read together: which
    /// value, whose it is, and its outline.
    pub fn outlines_of(&self, values: &[&rusqlite::types::Value]) -> Res<Vec<(usize, String, String)>> {
        let held = self.held.lock().unwrap();
        let which: Vec<_> = values.iter().enumerate().filter_map(|(i, v)| match v {
            rusqlite::types::Value::Text(s) => s.strip_prefix(HELD).and_then(|n| held.get(n.parse::<usize>().ok()?)).map(|h| (i, h)),
            _ => None,
        }).collect();
        let got = if which.is_empty() { Vec::new() } else { self.data()?.each_big(&which.iter().map(|w| &w.1.0[..]).collect::<Vec<_>>(), b'c')? };
        *self.handed.lock().unwrap() = which.iter().map(|(_, h)| (h.1.clone(), h.0.clone())).collect();
        Ok(which.into_iter().zip(got).filter_map(|((i, h), g)| Some((i, h.1.clone(), any_of(&g?)?.json()))).collect())
    }
    /// The whole shapes of some of the last answer's outlines, read together: whose, and it. (None of
    /// one that wasn't among them.)
    pub fn wholes(&self, ids: &[String]) -> Res<Vec<(String, String)>> {
        let handed = self.handed.lock().unwrap();
        let which: Vec<_> = ids.iter().filter_map(|id| Some((id, handed.get(id)?))).collect();
        let got = self.data()?.each_big(&which.iter().map(|w| &w.1[..]).collect::<Vec<_>>(), b'g')?;
        Ok(which.into_iter().zip(got).filter_map(|((id, _), g)| Some((id.clone(), any_of(&g?)?.json()))).collect())
    }
    /// simplify(): a shape to within so many metres. Of a huge one held: from its coarse outline,
    /// if that's near enough, its own error off what's left.
    fn simplify(&self, shape: &str, m: f64) -> Res<Option<Any>> {
        let Some(i) = shape.strip_prefix(HELD) else { return Ok(Any::parse(shape).map(|g| g.simplify(m))) };
        let Some(h) = i.parse().ok().and_then(|i: usize| self.held.lock().unwrap().get(i).map(|h| h.0.clone())) else { return Ok(None) };
        let d = self.data()?;
        if d.coarse_metres().is_some_and(|c| m >= c) {
            if let Some((g, c)) = d.coarse(&h)? {
                return Ok(any_of(&g).map(|g| g.simplify(m - c)));
            }
        }
        Ok(d.big(&h, b'g', usize::MAX)?.and_then(|g| any_of(&g)).map(|g| g.simplify(m)))
    }

    /// area(shape), if it takes no reading (None: it does): of a huge shape, the area the build
    /// measured, in whole m², or a line's 0. (Some(None): null, as there's no shape.)
    pub fn area_told(&self, r: &Row) -> Option<Option<f64>> {
        let rec = r.rec();
        let Some(h) = &r.huge else {
            let own = rec.g.as_ref().or(rec.o.as_deref()).and_then(any_of).map(|g| g.area());
            return Some(own.or((rec.t == 0).then_some(0.0)));
        };
        if let Some(v) = r.tile.get(rec, "@size").and_then(|v| v.parse().ok()) {
            return Some(Some(v));
        }
        if r.tile.get(rec, "@length").is_some() {
            return Some(Some(0.0));
        }
        // (One a region's cut hasn't.)
        h.is_empty().then_some(None)
    }
    pub fn area_of(&self, r: &Row) -> Res<Option<f64>> {
        match self.area_told(r) {
            Some(a) => Ok(a),
            None => Ok(self.shape(r)?.and_then(|s| any_of(s.geom())).map(|g| g.area())),
        }
    }
    /// line_length(shape), if it takes no reading: of a huge line, the length the build measured,
    /// in whole metres. (A huge area's, round its edge, does.)
    pub fn length_told(&self, r: &Row) -> Option<Option<f64>> {
        let rec = r.rec();
        let Some(h) = &r.huge else {
            let own = rec.g.as_ref().or(rec.o.as_deref()).and_then(any_of).map(|g| g.length());
            return Some(own.or((rec.t == 0).then_some(0.0)));
        };
        if let Some(v) = r.tile.get(rec, "@length").and_then(|v| v.parse().ok()) {
            return Some(Some(v));
        }
        h.is_empty().then_some(None)
    }
    pub fn length_of(&self, r: &Row) -> Res<Option<f64>> {
        match self.length_told(r) {
            Some(m) => Ok(m),
            None => Ok(self.shape(r)?.and_then(|s| any_of(s.geom())).map(|g| g.length())),
        }
    }
    /// What rows are sorted by: a row's, if it takes no reading; and read if it must be.
    pub fn told(&self, by: By, r: &Row) -> Option<Option<f64>> {
        match by {
            By::Popularity => Some(Some(few::popularity(r) as f64)),
            By::Area => self.area_told(r),
            By::Length => self.length_told(r),
            By::Edited => self.data.had()?.edits.of(r.tile.src, r.rec().n).map(|m| m.as_ref().map(rank)),
        }
    }
    pub fn most_of(&self, by: By, r: &Row) -> Res<Option<f64>> {
        match by {
            By::Popularity => Ok(Some(few::popularity(r) as f64)),
            By::Area => self.area_of(r),
            By::Length => self.length_of(r),
            By::Edited => Ok(edit_of(self.data()?, std::iter::empty(), r)?.as_ref().map(rank)),
        }
    }
}

/// A row's shape: its record's own (true: its outline), or one read apart.
pub enum Shape<'a> {
    Row(Row, bool, std::marker::PhantomData<&'a ()>),
    Read(Box<Geom>),
}
impl Shape<'_> {
    pub fn geom(&self) -> &Geom {
        match self {
            Shape::Row(r, false, _) => r.rec().g.as_ref().unwrap(),
            Shape::Row(r, true, _) => r.rec().o.as_deref().unwrap(),
            Shape::Read(g) => g,
        }
    }
}

pub const LETTER: [&str; 3] = ["n", "w", "r"];
fn is_osm(s: &str) -> bool {
    s.len() > 1 && s.starts_with(['n', 'w', 'r']) && s[1..].bytes().all(|b| b.is_ascii_digit())
}

/// A point of a shape's: of an area's, its outside's.
fn first_of(g: &Geom) -> Option<Pt> {
    match g {
        Geom::Point(p) => Some(*p),
        Geom::Line(_, l) => l.first().copied(),
        Geom::Lines(_, l) => l.first()?.first().copied(),
        Geom::Polygons(l) => l.first()?.first()?.first().copied(),
        Geom::Collection(_) => None,
    }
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
/// A shape as GeoJSON, its numbers to 7 decimals.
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
pub fn tags_json(r: &Row) -> String {
    let s = &r.tile.strings;
    let index = |k: &str| (k == "0" || !k.starts_with('0')).then(|| k.parse::<u32>().ok().filter(|n| *n < u32::MAX && k.as_bytes()[0] != b'+')).flatten();
    let mut tags: Vec<_> = r.tile.tags(r.rec()).map(|(k, v)| (&s[k as usize], v)).filter(|(k, _)| !k.starts_with('@')).collect();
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
            tiledec::Val::S(v) => string(&mut out, &s[v as usize]),
            tiledec::Val::N(n) => string(&mut out, &n.to_string()),
        }
    }
    out.push('}');
    out
}

fn links_json(r: &Row, col: c_int) -> String {
    let (rec, mut out) = (r.rec(), String::new());
    let Links { members, parents, .. } = rec.links();
    match col {
        MEMBERS => list(&mut out, members, |o, (t, id, role)| {
            o.push_str(&format!("{{\"osm\":\"{}{id}\",\"role\":", LETTER[*t as usize % 3]));
            string(o, &r.tile.strings[*role as usize]);
            o.push('}');
        }),
        _ => list(&mut out, parents, |o, id| o.push_str(&format!("\"r{id}\""))),
    }
    out
}

// ---- SQLite's side

#[derive(Default)]
pub struct Cursor {
    /// Its places, as asked: _place's and _reach's values, which SQLite may test again.
    place: Option<String>,
    reach: Option<String>,
    /// Each read's rows (an in's: one a value), and the tag they were read by.
    reads: Vec<(Arc<Vec<Row>>, Option<String>)>,
    /// Rows of a read that an earlier one had.
    seen: std::collections::HashSet<(u8, i64)>,
    read: usize,
    i: usize,
    /// Or one gone through, not held.
    scan: Option<Box<(Scan, Key)>>,
    /// Whether each of that's stands for a part's.
    counts: bool,
    /// Or one that may stop early, and whether it has a row at i.
    few: Option<Arc<Mutex<Few>>>,
    more: bool,
    /// Rows by size or popularity, of an in's values: the tag each was read by.
    said: Option<Vec<Option<String>>>,
    asked: Asked,
    limit: Option<usize>,
    /// Its _t columns' keys.
    keys: Arc<Vec<String>>,
    /// Or its rows counted by those: held ones' counts (a scan has its own).
    groups: Option<Vec<Group>>,
    /// Whether SQLite tests something of each row's.
    tested: bool,
    /// Whether it asks nothing of where its rows are (BARE).
    without: bool,
    /// Or rows of only a name and an id (and their points), from the name index (#1331, #1507).
    bare: Option<Vec<Bare>>,
    /// Whether its bare rows have their points and popularity (&, #1507).
    points: bool,
    /// Of a count by the word index's lists (%): its one row's _count.
    counted: Option<i64>,
    /// Of rows by the tag index's counts: the tag they were asked by.
    by: Option<String>,
}
impl Cursor {
    /// What its row has of the order it's read in.
    pub fn most(&self, e: &Engine, by: By) -> Res<Option<f64>> {
        // (Of the name index's rows: their popularity, the one order they're in, #1507.)
        if let Some(b) = &self.bare {
            return Ok((by == By::Popularity && self.points).then(|| b[self.i].pop as f64));
        }
        match &self.few {
            Some(f) => e.most_of(by, &f.lock().unwrap().rows[self.i].0),
            None => e.most_of(by, &self.reads[self.read].0[self.i]),
        }
    }
    /// The count it's at, if its rows are counted.
    fn group(&self) -> Option<&Group> {
        self.groups.as_ref().or(self.scan.as_ref().map(|s| &s.0.groups))?.last()
    }
    /// An error of a read's, with advice (Asked), and how far a limit's got.
    fn advise(&self, e: &Engine, err: String) -> String {
        let said = self.asked.advise(e, err);
        match (&self.few, self.limit) {
            (Some(f), Some(n)) if said.starts_with("over budget") => format!("{said}. (With the limit: {} found, of the {n} asked for)", f.lock().unwrap().rows.len()),
            _ => said,
        }
    }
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

/// Whether a name is one SQLite keeps, of name = NAME or (like) name LIKE NAME: a like the
/// name index looks up (named::has_start), so no wildcard but a last %, ASCII case aside.
fn is_named(v: &str, name: &str, like: bool) -> bool {
    if !like {
        return v == name;
    }
    let (start, open) = name.strip_suffix('%').map_or((name, false), |s| (s, true));
    let head = if open { v.get(..start.len()) } else { Some(v).filter(|v| v.len() == start.len()) };
    head.is_some_and(|h| h.eq_ignore_ascii_case(start))
}

#[derive(Clone, Copy)]
pub struct Pois;
impl crate::vtab::Table for Pois {
    type Cursor = Cursor;
    fn name(self) -> &'static CStr {
        c"pois"
    }
    fn schema(self) -> &'static CStr {
        SCHEMA
    }
    fn takes(self, _: c_int) -> bool {
        true
    }
    /// t a tag (_tag =), T an in of them, h has_tag, w within (or _place =), c another within, of w's, i intersects (or _reach =), and Bounds' (with a
    /// number as written, all there is to test: a query of no more wants no row's point).
    unsafe fn plan(self, e: &'static Engine, info: *mut ffi::sqlite3_index_info) -> String {
        let ii = &mut *info;
        let mut plan = String::new();
        // (A limit is said only if every condition is taken: those that aren't ours, for SQLite
        // to test as it would. Not with an order that isn't kept: all the rows, then.)
        let by = self.by(e, info).or_else(|| self.by_name_popularity(e, info));
        let (by_col, reached) = (placed(ii, PLACE), placed(ii, REACH));
        let placed = by_col;
        let mut each = false;
        let (mut matched, mut others): (Option<usize>, bool) = (None, false);
        let limited = (ii.nOrderBy == 0 || by.is_some()) && (0..ii.nConstraint as usize).any(|i| (*ii.aConstraint.add(i)).op as c_int == LIMIT && (*ii.aConstraint.add(i)).usable != 0);
        // (In a place, and in one round each row of a join's other table: that's looked for in the first's.)
        let placed = placed || (0..ii.nConstraint as usize).any(|i| { let c = &*ii.aConstraint.add(i); c.usable != 0 && c.iColumn == GEOM && c.op as c_int == WITHIN && !unsaid(info, i) });
        let by_id = (0..ii.nConstraint as usize).any(|i| { let c = &*ii.aConstraint.add(i); c.usable != 0 && c.iColumn == OSM && c.op as c_int == EQ && binary(info, i) });
        for i in 0..ii.nConstraint as usize {
            let c = &*ii.aConstraint.add(i);
            if c.usable == 0 {
                continue;
            }
            let op = c.op as c_int;
            let ((up, down), eq) = (bounds(op), op == EQ);
            let past = op == ffi::SQLITE_INDEX_CONSTRAINT_GT as c_int || op == ffi::SQLITE_INDEX_CONSTRAINT_LT as c_int;
            let (l, ours) = match c.iColumn {
                LON | LAT if (up || down) && with_number(info, i) => (match (c.iColumn, up, past) {
                    (LON, true, false) => 'x',
                    (LON, true, _) => 'a',
                    (LON, _, false) => 'X',
                    (LON, ..) => 'A',
                    (_, true, false) => 'y',
                    (_, true, _) => 'b',
                    (_, _, false) => 'Y',
                    _ => 'B',
                }, true),
                _ if op == LIMIT => if limited { ('l', false) } else { continue },
                _ if op == OFFSET => if limited { ('k', false) } else { continue },
                LON if up || (eq && !plan.contains('x')) => ('x', false),
                LON if down => ('X', false),
                LAT if up || (eq && !plan.contains('y')) => ('y', false),
                LAT if down => ('Y', false),
                GEOM if op == WITHIN && !plan.contains('w') && (!placed || !by_col && !unsaid(info, i)) => ('w', true),
                GEOM if op == WITHIN && !plan.contains('c') && unsaid(info, i) => ('c', true),
                PLACE if eq && binary(info, i) && !plan.contains('w') => ('w', true),
                SHAPE | SHAPE_AS_BYTES if op == INTERSECTS && !plan.contains('i') && !reached => ('i', true),
                REACH if eq && binary(info, i) && !plan.contains('i') => ('i', true),
                // (Not one of an id's own: looked up, and SQLite tests it.)
                OSM if op == SHARES && !by_id && !plan.contains('s') => ('s', true),
                TAGS if op == HAS_TAG => ('h', true),
                OSM if eq && binary(info, i) && !plan.contains(['o', 'O']) => (if take_in(info, i) { 'O' } else { 'o' }, false),
                // (SQLite tests it too: an exists' or a join's, found among the rows kept.)
                0 if eq && binary(info, i) && !plan.contains(['n', 'I']) && ffi::sqlite3_vtab_in(info, i as c_int, -1) == 0 => ('n', false),
                // (name in (…): each one by the name index, as one = is; SQLite tests it too.)
                0 if eq && binary(info, i) && !plan.contains(['n', 'I']) && take_in(info, i) => ('I', false),
                // (SQLite tests it: here, that there's one; and a like's start, for the name index, #1331.
                // One with none, '%flight%', isn't by it: said to be, an or of them read all a tag's rows once each.)
                0 if op == LIKE && binary(info, i) && !plan.contains(['N', 'L']) && said(info, i).is_none_or(|l| crate::named::has_start(&l)) => ('L', false),
                // (name match, #1331: by the name index's words; SQLite tests it too, so a read
                // that isn't by them keeps only what it says.)
                0 if op == ffi::SQLITE_INDEX_CONSTRAINT_MATCH as c_int && !plan.contains(['M', 'W', 'D']) => { matched = Some(i); ('M', false) }
                ALL_NAMES if op == ffi::SQLITE_INDEX_CONSTRAINT_MATCH as c_int && !plan.contains(['M', 'W', 'D']) => { matched = Some(i); ('W', false) }
                // (address match: by the lists of its own words, words::address_words; SQLite tests it too.)
                ADDRESS if op == ffi::SQLITE_INDEX_CONSTRAINT_MATCH as c_int && !plan.contains(['M', 'W', 'D']) => { matched = Some(i); ('D', false) }
                0 if [LIKE, ffi::SQLITE_INDEX_CONSTRAINT_GLOB as c_int, ffi::SQLITE_INDEX_CONSTRAINT_ISNOTNULL as c_int].contains(&op) && !plan.contains(['N', 'L']) => ('N', false),
                TAG if eq && binary(info, i) => (if take_in(info, i) { 'T' } else { 't' }, true),
                // (SQLite tests it: here, which blocks may have any then, #1264.)
                EDITED if (up || down || eq) && binary(info, i) && ffi::sqlite3_vtab_in(info, i as c_int, -1) == 0 && e.data().is_ok_and(|d| d.edits.says_days()) => (if eq { 'q' } else if up { 'e' } else { 'E' }, false),
                _ if limited => ('k', false),
                _ => {
                    each |= c.iColumn < VALUES;
                    others = true;
                    continue;
                }
            };
            plan.push(l);
            let u = &mut *ii.aConstraintUsage.add(i);
            u.argvIndex = plan.len() as c_int;
            u.omit = ours as u8;
            each |= !ours && c.iColumn < VALUES && !"lk".contains(l);
        }
        ii.idxNum = if each { TESTED } else { 0 } | if PLACED.iter().all(|c| ii.colUsed & (1 << c) == 0) { BARE } else { 0 }
            // (A has_tag's tags: whether they're asked for besides, rows_alike says, or a count's column().)
            | if ii.colUsed & ((1 << VALUES) - 1) & !(1 << TAG | 1 << COUNT | (plan.contains('h') as u64) << TAGS) == 0 { ALIKE } else { 0 } | if ii.colUsed & (1 << COUNT) != 0 { COUNTED } else { 0 };
        let tag = plan.contains(['t', 'T', 'h']);
        let place = plan.contains(['s', 'w', 'c', 'i', 'x', 'X', 'y', 'Y', 'a', 'A', 'b', 'B']);
        // (By its id: only with no place, whose rows are read once for a join's every id.)
        if !place && plan.contains(['o', 'O']) {
            ii.estimatedCost = 10.0;
            ii.estimatedRows = 1;
            return plan;
        }
        // (Those near another's row are found among a place's, in no order: SQLite's to sort.)
        if let Some(by) = by.filter(|_| !plan.contains(['c', 's'])) {
            ii.orderByConsumed = 1;
            ii.idxNum |= match by { By::Popularity => 1, By::Area => 2, By::Length => 3, By::Edited => NEWEST };
        }
        let named = plan.contains(['n', 'L', 'I']);
        let k = 1.0 + plan.chars().filter(|c| !"nNLlkeEq".contains(*c)).count() as f64;
        ii.estimatedCost = match (tag, place) {
            (true, true) => 100.0 / k,
            (false, true) => 1e6 / k,
            (true, false) => 1e9,
            _ => 1e12,
        };
        ii.estimatedRows = 10000;
        // (Cheaper with a name, so that a join looks its rows up by it; but not by half, or an or of two
        // names is read as two queries, neither with the place: tagsql.rs.)
        // (And so near another table's row.)
        if (named || plan.contains(['c', 's'])) && place {
            ii.estimatedCost /= 1.25;
            ii.estimatedRows = 100;
        }
        // (A count of a match and nothing more: from the word index's lists, %, #1331; SQLite
        // doesn't test it then, there being no row of each.)
        if let Some(m) = matched.filter(|_| (plan == "M" || plan == "W" || plan == "D") && !others && ii.nOrderBy == 0 && ii.colUsed & (1 << COUNT) != 0 && ii.colUsed & !((1 << 0) | (1 << ALL_NAMES) | (1 << ADDRESS) | (1 << COUNT)) == 0) {
            (*ii.aConstraintUsage.add(m)).omit = 1;
            ii.estimatedCost = 1.0;
            ii.estimatedRows = 1;
            plan.push('%');
            return plan;
        }
        // (A match: by the word index, about as cheap as a name, so that an or of one is read a
        // side at a time, #1331.)
        if plan.contains(['M', 'W']) {
            ii.estimatedCost = ii.estimatedCost.min(if place { 1e5 } else { 1e7 });
            ii.estimatedRows = 100;
        }
        // (A name and nowhere: read where the name index says, #1331, if it's the data's pair.)
        if named && !place {
            ii.estimatedCost = ii.estimatedCost.min(1e7);
            ii.estimatedRows = 100;
            // (Of its columns only name and osm: from the name index alone, #, no condition's.)
            // (And a count's _count: one each.)
            if ii.colUsed & !((1 << 0) | (1 << OSM) | (1 << COUNT)) == 0 {
                plan.push('#');
                return plan;
            }
        }
        // (Those and its point (lon, lat, geom: within()'s too) and popularity, of a box or a place
        // or nowhere: from the name index's rows too, &, but those it can't say, #1507.)
        const POINTED: u64 = 1 << 0 | 1 << OSM | 1 << COUNT | 1 << LON | 1 << LAT | 1 << GEOM | 1 << POPULARITY;
        if named && ii.colUsed & !POINTED == 0 && !plan.contains(['s', 'c', 'i', 'a', 'A', 'b', 'B', 'e', 'E', 'q', 't', 'T', 'h', 'M', 'W', 'D']) {
            plan.push('&');
        }
        plan
    }

    unsafe fn filter(self, e: &'static Engine, c: &mut Cursor, order: c_int, plan: &[u8], args: &[Value]) -> Res<()> {
        seek(e, c, order, sought(plan, args))
    }

    fn next(self, e: &'static Engine, c: &mut Cursor) -> Res<()> {
        if c.bare.is_some() {
            c.i += 1;
            return Ok(());
        }
        if let Some(g) = &mut c.groups {
            // (One row of each of its features, if it isn't a count of them.)
            match g.last_mut() {
                Some(last) if !c.counts && last.1 > 1 => last.1 -= 1,
                _ => drop(g.pop()),
            }
            return Ok(());
        }
        if let Some(s) = &mut c.scan {
            if s.0.groups.pop().is_some() {} else if c.counts { s.0.pass() } else { s.0.step() }
            return s.0.settle(e).map(|_| e.gone_through(s)).map_err(|err| c.advise(e, err));
        }
        c.i += 1;
        if let Some(f) = &c.few {
            let more = f.lock().unwrap().at(e, c.i);
            c.more = more.map_err(|err| c.advise(e, err))?;
            return Ok(());
        }
        c.settle();
        Ok(())
    }
    fn eof(self, c: &Cursor) -> bool {
        if let Some(b) = &c.bare {
            return c.i >= b.len();
        }
        if c.few.is_some() {
            return !c.more;
        }
        if let Some(g) = &c.groups {
            return g.is_empty();
        }
        c.scan.as_ref().map_or(c.read >= c.reads.len(), |s| s.0.done())
    }
    fn rowid(self, c: &Cursor) -> i64 {
        if let Some(b) = &c.bare {
            return b[c.i].id * 4 + b[c.i].t as i64;
        }
        if let Some((s, _)) = c.scan.as_deref() {
            return s.id().id * 4 + s.id().t as i64;
        }
        let of = |r: &Row| r.rec().id * 4 + r.rec().t as i64;
        c.few.as_ref().map_or_else(|| of(&c.reads[c.read].0[c.i]), |f| of(&f.lock().unwrap().rows[c.i].0))
    }
    fn stands_for(self, c: &Cursor) -> u64 {
        if let Some(g) = c.group() {
            return if c.counts { g.1 } else { 1 };
        }
        c.scan.as_ref().filter(|_| c.counts).map_or(1, |s| s.0.left() as u64)
    }
    unsafe fn column(self, e: &'static Engine, c: &mut Cursor, ctx: Ctx, col: c_int) -> Res<()> {
        if let Some(b) = &c.bare {
            let r = &b[c.i];
            match col {
                0 => result_text(ctx, &r.name),
                OSM => result_text(ctx, &format!("{}{}", LETTER[r.t as usize], r.id)),
                COUNT => ffi::sqlite3_result_int64(ctx, c.counted.unwrap_or(1)),
                LON if c.points => ffi::sqlite3_result_double(ctx, r.x as f64 / 1e7),
                LAT if c.points => ffi::sqlite3_result_double(ctx, r.y as f64 / 1e7),
                GEOM if c.points => result_text(ctx, &point_json(r.x, r.y)),
                POPULARITY if c.points => ffi::sqlite3_result_int64(ctx, r.pop),
                _ => ffi::sqlite3_result_null(ctx),
            }
            return Ok(());
        }
        if col == PLACE || col == REACH {
            result_said(ctx, if col == PLACE { &c.place } else { &c.reach }.as_deref().unwrap_or(""));
            return Ok(());
        }
        if col == COUNT {
            ffi::sqlite3_result_int64(ctx, self.stands_for(c) as i64);
            return Ok(());
        }
        if let Some(v) = c.group().and_then(|g| g.0.get(usize::try_from(col - VALUES).ok()?)) {
            v.as_ref().map_or_else(|| ffi::sqlite3_result_null(ctx), |v| result_text(ctx, v));
            return Ok(());
        }
        if c.counts {
            return Err(EACH.into());
        }
        if c.groups.is_some() {
            result_said(ctx, c.by.as_deref().unwrap_or(""));
            return Ok(());
        }
        // (Its last edit: its block's read with those of the rows to come.)
        if col == EDITED || col == VERSION {
            let d = e.data()?;
            let m = if !d.edits.any() {
                None
            } else if let Some((s, _)) = c.scan.as_deref_mut() {
                let src = s.row(Made::Tags).tile.src;
                let next: Vec<u64> = if d.edits.of(src, 0).is_some() { Vec::new() } else { s.srcs.iter().copied().skip_while(|&x| x != src).skip(1).collect() };
                edit_of(d, next.into_iter(), s.row(Made::Tags))?
            } else if let Some(f) = &c.few {
                let f = f.lock().unwrap();
                edit_of(d, f.rows[c.i + 1..].iter().map(|r| r.0.tile.src), &f.rows[c.i].0)?
            } else {
                let rows = &c.reads[c.read].0;
                edit_of(d, rows[c.i + 1..].iter().map(|r| r.tile.src), &rows[c.i])?
            };
            give_edit(ctx, col, m);
            return Ok(());
        }
        // (A row's: a tag's value, or its shape; else a column of pois'.)
        let keys = &c.keys;
        let give = |r: &Row| match keys.get(usize::try_from(col - VALUES).unwrap_or(usize::MAX)) {
            Some(k) => { r.tile.get(r.rec(), k).map_or_else(|| ffi::sqlite3_result_null(ctx), |v| result_text(ctx, &v)); Ok(()) }
            None => pois_column(e, r, ctx, col),
        };
        if let Some((s, _)) = c.scan.as_deref_mut() {
            match col {
                TAG => result_said(ctx, s.by.as_deref().unwrap_or("")),
                OSM => result_text(ctx, &format!("{}{}", LETTER[s.id().t as usize], s.id().id)),
                // (name, tags and popularity.)
                0 | 2 | 3 | ALIASES..=TILE | VALUES.. => return give(s.row(Made::Tags)),
                _ => return give(s.row(Made::All)),
            }
            return Ok(());
        }
        if let Some(f) = &c.few {
            let f = f.lock().unwrap();
            let (r, way) = &f.rows[c.i];
            if col == TAG {
                result_said(ctx, f.said(*way));
                return Ok(());
            }
            return give(r);
        }
        let (rows, read_by) = &c.reads[c.read];
        let read_by = c.said.as_ref().map_or(read_by, |s| &s[c.i]);
        if col == TAG {
            result_said(ctx, read_by.as_deref().unwrap_or(""));
            return Ok(());
        }
        give(&rows[c.i])
    }
}

/// What a plan's arguments ask for: SQLite's values, read (on its own thread alone).
#[derive(Clone)]
pub struct Sought {
    asked: Tagged,
    place: Option<String>,
    reach: Option<String>,
    id: Option<Vec<String>>,
    name: Option<String>,
    near: Option<String>,
    shares: Option<String>,
    dates: Dates,
    b: Bounds,
    limit: Option<usize>,
    has_name: bool,
    matching: Option<String>,
    all_names: bool,
    like: Option<String>,
    names_in: Option<Vec<String>>,
    bare: bool,
    /// With its points (&, #1507).
    points: bool,
    counting: bool,
}
/// None: no row can be (= NULL).
/// # Safety
/// The arguments are the plan's.
pub unsafe fn sought(plan: &[u8], args: &[Value]) -> Option<Sought> {
    let (mut asked, mut place, mut reach, mut id, mut name) = (Tagged::default(), None, None, None, None);
    let (mut near, mut shares) = (None, None);
    let mut dates = Dates::default();
    let (mut b, mut limit, mut has_name) = (Bounds::default(), None, false);
    let (mut matching, mut all_names): (Option<String>, bool) = (None, false);
    let mut like = None;
    let mut names_in: Option<Vec<String>> = None;
    // (#, its last: no value of its own.)
    let points = plan.last() == Some(&b'&');
    let bare = points || plan.last() == Some(&b'#');
    let counting = plan.last() == Some(&b'%');
    let plan = if bare || counting { &plan[..plan.len() - 1] } else { plan };
    for (l, &v) in plan.iter().zip(args) {
        // (= NULL: no rows.)
        if ffi::sqlite3_value_type(v) == ffi::SQLITE_NULL && !b"TOIlkNL".contains(l) {
            return None;
        }
        match l {
            b'l' => limit = usize::try_from(ffi::sqlite3_value_int64(v)).ok(),
            b'k' => {}
            b'N' => has_name = true,
            b'M' => matching = text(v),
            b'W' => { matching = text(v); all_names = true }
            b'D' => { matching = text(v).map(|t| format!("{}{t}", crate::words::ADDRESS)); all_names = true }
            b'L' => { has_name = true; like = Some(v).filter(|&v| ffi::sqlite3_value_type(v) == ffi::SQLITE_TEXT).and_then(|v| text(v)) }
            // (Not text: SQLite's to compare.)
            b'e' | b'E' | b'q' => if let Some(s) = Some(v).filter(|&v| ffi::sqlite3_value_type(v) == ffi::SQLITE_TEXT).and_then(|v| text(v)) {
                if *l != b'E' { dates.from(s.clone()) }
                if *l != b'e' { dates.to(s) }
            },
            b'w' => { place = text(v) }
            b's' => shares = text(v),
            b'c' => near = Some(text(v).unwrap_or_default()),
            b'i' => { reach = text(v) }
            b'o' => id = text(v).map(|v| vec![v]),
            b'O' => id = Some(each_in(v)),
            b'n' => name = Some(v).filter(|&v| ffi::sqlite3_value_type(v) == ffi::SQLITE_TEXT).and_then(|v| text(v)).filter(|n| !n.is_empty()),
            b'I' => names_in = Some(each_in(v)),
            b't' | b'h' | b'T' => asked.and(*l, v),
            _ => b.and(*l, v),
        }
    }
    Some(Sought { asked, place, reach, id, name, near, shares, dates, b, limit, has_name, matching, all_names, like, names_in, bare, points, counting })
}
/// The rows of pois sought, in the cursor. (With nothing of SQLite's: on any thread.)
pub fn seek(e: &'static Engine, c: &mut Cursor, order: c_int, sought: Option<Sought>) -> Res<()> {
    let (without, alike, counted) = (order & BARE != 0, order & ALIKE != 0, order & COUNTED != 0);
    let order = order & !(BARE | ALIKE | COUNTED);
    *c = Cursor { without, keys: e.keys.lock().unwrap().clone(), tested: order & TESTED != 0, ..Cursor::default() };
    let Some(Sought { asked, place, reach, id, name, near, shares, dates, mut b, mut limit, mut has_name, mut matching, all_names, like, names_in, bare, points, counting }) = sought else { return Ok(()) };
    (c.place, c.reach) = (place.clone(), reach.clone());
    let mut all = false;
    if let Some(with) = shares {
        let each = asked.each();
        e.asks("pois", key_of(&each), b.0.is_some(), place.as_deref(), reach.as_deref());
        let (tags, by): (Vec<_>, Vec<_>) = each.into_iter().unzip();
        let (area, o) = e.within(b.0, place.as_deref())?;
        let (near, to) = (near.map(|p| e.outline(&p)).transpose()?, reach.map(|p| e.reached(&p)).transpose()?);
        for (mut rows, by) in e.sharing_with(&with, &tags)?.into_iter().zip(by) {
            rows.retain(|r| {
                let p = [r.x as f64 / 1e7, r.y as f64 / 1e7];
                p[0] >= area[0] && p[0] <= area[2] && p[1] >= area[1] && p[1] <= area[3] && [&o, &near].into_iter().flatten().all(|o| o.has(p))
            });
            if let Some(to) = &to {
                rows = e.reaching(rows, to)?;
            }
            c.reads.push((Arc::new(rows), by));
        }
        c.settle();
        return Ok(());
    }
    if let Some(ids) = id.as_ref().filter(|_| place.is_none() && reach.is_none() && b.0.is_none()) {
        e.asks("pois", if ids.len() == 1 { "by its id".into() } else { "by their ids".into() }, false, None, None);
        let rows = e.by_ids(ids)?;
        if e.sharing() {
            e.gave(&Arc::new(Found::new(rows.clone())));
        }
        for (tags, by) in asked.each() {
            let has = |r: &Row| tags.iter().all(|t| r.tile.get(r.rec(), &t.key).is_some_and(|v| t.fits(&v)));
            c.reads.push((Arc::new(rows.iter().filter(|r| has(r)).cloned().collect()), by));
        }
        c.settle();
        return Ok(());
    }
    // (name match, by the name index's words, #1331: experimental.)
    // (Not with what it doesn't test: intersects, another table's place, an id.)
    // (A start of too many words, name match 'air*': read by what else is asked, as if it
    // weren't there, and SQLite tests it of each. So all of them, whatever the limit.)
    // (A layer without a name index: read by what else is asked, and SQLite tests each.)
    let none = || match e.names() {
        Err(why) if crate::together::later(&why) => Err(why),
        n => Ok(n.is_err()),
    };
    if matching.is_some() && e.under.get().is_some() && none()? {
        if counting {
            return Err(EACH.into());
        }
        (matching, limit) = (None, None);
        has_name |= !all_names;
    }
    if let Some(q) = matching.as_deref().map(crate::wordsearch::Query::of) {
        if q.ws.is_empty() && q.prefix.is_some() && e.words()?.too_short(&q)? {
            if counting && e.host.local() {
                return Err(EACH.into());
            }
            if asked.none() && place.is_none() && reach.is_none() && b.0.is_none() && near.is_none() && id.is_none() && !dates.any() && !e.host.local() {
                return Err(crate::wordsearch::too_short(q.prefix.as_deref().unwrap_or("")));
            }
            (matching, limit) = (None, None);
            has_name |= !all_names;
        }
    }
    if matching.is_some() {
        c.asked = Asked::new(&asked.clone().each(), b.0.is_some() || place.is_some() || reach.is_some());
        c.asked.matched = true;
    }
    if let (true, Some(q)) = (counting, matching.as_deref()) {
        let n = e.matched_count(q, all_names).map_err(|err| c.advise(e, err))?;
        e.asks("pois", "a count, by the name index's words".to_string(), false, None, None);
        c.bare = Some(vec![Bare { name: "".into(), t: 0, id: 0, x: 0, y: 0, pop: 0 }]);
        c.counted = Some(n);
        c.i = 0;
        return Ok(());
    }
    // (With intersects: by the words if their features' blocks are less to read than what
    // reaches the place, each one's shape then tested as intersects' read tests it.)
    let reaching = reach.as_deref().filter(|_| place.is_none() && b.0.is_none() && limit.is_none());
    let words_reach = match (matching.as_deref(), reaching) {
        (Some(q), Some(to)) if near.is_none() && id.is_none() => {
            let each = asked.clone().each();
            let tags: Vec<Tag> = each.iter().flat_map(|e| e.0.iter().cloned()).collect();
            let keep = |r: &Row| each.iter().any(|(tags, _)| tags.iter().all(|t| r.tile.get(r.rec(), &t.key).is_some_and(|v| t.fits(&v))));
            e.matched_reaching(q, all_names, to, &tags, &keep).map_err(|err| c.advise(e, err))?
        }
        _ => None,
    };
    if let (Some(rows), Some(to)) = (words_reach, reaching) {
        let each = asked.clone().each();
        e.asks("pois", format!("{} by the name index's words", key_of(&each)), false, None, Some(to));
        for (tags, by) in each {
            let has = |r: &Row| tags.iter().all(|t| r.tile.get(r.rec(), &t.key).is_some_and(|v| t.fits(&v)));
            c.reads.push((Arc::new(rows.iter().filter(|r| has(r)).cloned().collect()), by));
        }
        c.settle();
        return Ok(());
    }
    if let Some(q) = matching.as_deref().filter(|_| reach.is_none() && near.is_none() && id.is_none()) {
        let each = asked.clone().each();
        let keep = |r: &Row| each.iter().any(|(tags, _)| tags.iter().all(|t| r.tile.get(r.rec(), &t.key).is_some_and(|v| t.fits(&v))));
        // (By the tags instead, if the copy's blocks of them are less than the words' and a
        // good deal: SQLite tests the match of each, #1404.)
        const WORTH: u64 = 1 << 20;
        let by_tagged = std::cell::Cell::new(false);
        // (What the tags' read was found to be, if it was more than asked: not walked to again
        // for less.)
        let tags_cost = std::cell::Cell::new(0u64);
        let by_tags = |most: u64| -> Res<Option<Vec<Row>>> {
            if most <= WORTH || asked.none() || dates.any() || most < tags_cost.get() {
                return Ok(None);
            }
            let (bb, o) = e.within(b.0, place.as_deref())?;
            let area = Area { bbox: Area::round(bb), outline: o.clone(), ring: false, bare: false };
            let lists: Vec<&[Tag]> = each.iter().map(|(t, _)| &t[..]).collect();
            let found = e.data()?.by_kind_up_to(&lists, &area, &bb, &None, most, &tags_cost)?;
            if found.iter().any(Option::is_none) {
                return Ok(None);
            }
            let mut seen = rustc_hash::FxHashSet::default();
            let pt = |r: &Row| [r.x as f64 / 1e7, r.y as f64 / 1e7];
            by_tagged.set(true);
            Ok(Some(found.into_iter().flatten().flatten().filter(|r| seen.insert((r.rec().t, r.rec().id)) && o.as_ref().is_none_or(|o| o.has(pt(r))) && keep(r)).collect()))
        };
        // (By a name asked for as well, if it's less: straight away if it's little, before the
        // words' lists are read; else as the words' blocks are priced. 'toronto' is in 200,000
        // addresses, and five features are named 'CN Tower'.)
        let names: Vec<(String, bool)> = match &names_in {
            Some(ns) => ns.iter().filter(|n| !n.is_empty()).map(|n| (n.clone(), false)).collect(),
            None => name.clone().map(|n| (n, false)).or(like.clone().map(|l| (l, true))).into_iter().collect(),
        };
        let ws = crate::wordsearch::Query::of(q);
        let matches = |r: &Row| keep(r) && name_fits(&ws, all_names, r);
        let by_name = |most: u64, few: bool| if names.is_empty() { Ok(None) } else { e.named_for_match(&names, b.0, place.as_deref(), most, few, &matches) };
        let by_named = std::cell::Cell::new(false);
        let less = |most: u64| -> Res<Option<Vec<Row>>> {
            // (A common name's list is itself a few MB: only for words with far more to read.)
            if most > 8 * WORTH {
                if let Some(rows) = by_name(most, false)? {
                    by_named.set(true);
                    return Ok(Some(rows));
                }
            }
            by_tags(most)
        };
        let rows = match by_name(WORTH, true).map_err(|err| c.advise(e, err))? {
            Some(rows) => { by_named.set(true); rows }
            None => e.matched_rows(q, all_names, b.0, place.as_deref(), limit, &keep, &less).map_err(|err| c.advise(e, err))?,
        };
        let how = if by_named.get() { "by its name, not the name index's words: less" } else if by_tagged.get() { "by the tags, not the name index's words: less" } else { "by the name index's words" };
        e.asks("pois", format!("{} {how}", key_of(&each)), b.0.is_some(), place.as_deref(), None);
        if e.sharing() {
            e.gave(&Arc::new(Found::new(rows.clone())));
        }
        for (tags, by) in each {
            let has = |r: &Row| tags.iter().all(|t| r.tile.get(r.rec(), &t.key).is_some_and(|v| t.fits(&v)));
            c.reads.push((Arc::new(rows.iter().filter(|r| has(r)).cloned().collect()), by));
        }
        c.settle();
        return Ok(());
    }
    // (By a name, where the name index says its features are, #1331: if it can say all of
    // them, and that's less to read than the place's. Not in an order of SQLite's to keep.)
    // (Of an in, each of its names: all by the index, or none.)
    let by_name: Option<Vec<(String, bool)>> = match &names_in {
        Some(ns) => Some(ns.iter().filter(|n| !n.is_empty()).map(|n| (n.clone(), false)).collect()),
        None => name.clone().map(|n| vec![(n, false)]).or(like.clone().map(|l| vec![(l, true)])),
    };
    // (Or by popularity, of one name: the index says each one's, #1483.)
    let popular = order & !TESTED == 1 && by_name.as_ref().is_some_and(|ns| ns.len() == 1) && asked.clone().each().len() == 1;
    if let Some(ns) = by_name.filter(|_| id.is_none() && reach.is_none() && near.is_none() && (order & !TESTED == 0 || popular)) {
        // (Its name and osm only, and of every one: the index's rows say them.)
        // (And with points, #1507: of a box or a place, by the popularity they say too.)
        if bare && (points || !popular && b.0.is_none() && place.is_none()) && asked.none() && !dates.any() {
            let area = (b.0.is_some() || place.is_some()).then_some((b.0, place.as_deref()));
            let mut all: Option<Vec<Bare>> = Some(Vec::new());
            for (n, is_like) in &ns {
                match e.named_bare(n, *is_like, points, area).map_err(|err| c.advise(e, err))? {
                    Some(rows) => all.as_mut().unwrap().extend(rows),
                    None => { all = None; break }
                }
            }
            if let Some(mut rows) = all {
                let mut seen = rustc_hash::FxHashSet::default();
                rows.retain(|r| seen.insert((r.t, r.id)));
                if popular {
                    rows.sort_by_key(|r| std::cmp::Reverse(r.pop));
                }
                e.asks("pois", if points { "name, osm, lon, lat and popularity, by the name index alone" } else { "name and osm, by the name index alone" }.to_string(), area.is_some_and(|a| a.0.is_some()), place.as_deref(), None);
                c.bare = Some(rows);
                c.points = points;
                c.i = 0;
                return Ok(());
            }
        }
        let each = asked.clone().each();
        // (What's over the budget here is the name's features, not all there is.)
        c.asked = Asked::new(&each, b.0.is_some() || place.is_some());
        c.asked.named = true;
        let tags: Vec<Tag> = each.iter().flat_map(|e| e.0.iter().cloned()).collect();
        let keep = |r: &Row| each.iter().any(|(tags, _)| tags.iter().all(|t| r.tile.get(r.rec(), &t.key).is_some_and(|v| t.fits(&v))));
        let mut all: Option<Vec<Row>> = Some(Vec::new());
        for (n, is_like) in &ns {
            // (A limit's of them all, not each one's: SQLite stops when it's met.)
            let lim = limit.filter(|_| ns.len() == 1);
            match e.named_rows(n, *is_like, b.0, place.as_deref(), &tags, lim, popular, &keep).map_err(|err| c.advise(e, err))? {
                Some(rows) => all.as_mut().unwrap().extend(rows),
                None => { all = None; break }
            }
        }
        if let Some(mut rows) = all {
            let mut seen = rustc_hash::FxHashSet::default();
            rows.retain(|r| seen.insert((r.rec().t, r.rec().id)));
            e.asks("pois", format!("{} by the name index", key_of(&each)), b.0.is_some(), place.as_deref(), None);
            // (Kept for shared_node_count, as a box's are: not each looked up again by its id, #1487.)
            if e.sharing() {
                e.gave(&Arc::new(Found::new(rows.clone())));
            }
            for (tags, by) in each {
                let has = |r: &Row| tags.iter().all(|t| r.tile.get(r.rec(), &t.key).is_some_and(|v| t.fits(&v)));
                c.reads.push((Arc::new(rows.iter().filter(|r| has(r)).cloned().collect()), by));
            }
            c.settle();
            return Ok(());
        }
    }
    // (What values a tag has, anywhere, and how many features have each: the tag index says, #1477.)
    let counts = e.counts.load(Relaxed);
    let more = id.is_some() || name.is_some() || has_name || like.is_some() || names_in.is_some() || matching.is_some() || near.is_some() || dates.any() || place.is_some() || reach.is_some() || b.0.is_some();
    if alike && !more && order == 0 && c.keys.len() < 2 && !e.sharing() && (counts || e.alike.load(Relaxed)) {
        let each = asked.clone().each();
        if let [(tags, by)] = &each[..] {
            if tags.len() < 2 && (counts || !tags.is_empty() || !c.keys.is_empty()) {
                c.asked = Asked::new(&each, false);
                let found = e.data()?.counted(tags.first(), c.keys.first().map(|k| &**k), counts && !counted).map_err(|err| c.advise(e, err))?;
                if let Some(found) = found.filter(|f| counts || f.iter().map(|v| v.1).sum::<u64>() <= ALIKE_MOST) {
                    e.asks("pois", format!("{} by the tag index's counts", key_of(&each)), false, None, None);
                    // (The last first.)
                    c.groups = Some(found.into_iter().rev().map(|(v, n)| (c.keys.iter().map(|_| v.clone()).collect(), n)).collect());
                    (c.counts, c.by) = (counts, by.clone());
                    return Ok(());
                }
            }
        }
    }
    if asked.none() && place.is_none() && reach.is_none() && b.0.is_none() {
        // (All there is: the read budget says if that's too much.)
        (b.0, all) = (Some([-180.0, -90.0, 180.0, 90.0]), true);
    }
    let each = asked.each();
    e.asks("pois", key_of(&each), !all && b.0.is_some(), place.as_deref(), reach.as_deref());
    c.asked = Asked::new(&each, !all && (b.0.is_some() || place.is_some() || reach.is_some())).of(&each, place.as_deref(), reach.as_deref());
    c.limit = limit;
    let by = order_of(order);
    read(e, c, each, by, limit, b.0, (place, reach), (id, name, has_name), near, dates).map_err(|err| c.advise(e, err))
}
/// The order a plan of pois' keeps, by its number.
pub fn order_of(num: c_int) -> Option<By> {
    [None, Some(By::Popularity), Some(By::Area), Some(By::Length)][(num & 3) as usize].or((num & NEWEST != 0).then_some(By::Edited))
}
/// The rows of pois asked for, in the cursor: held, gone through, or a few at a time.
#[allow(clippy::too_many_arguments)]
fn read(e: &'static Engine, c: &mut Cursor, each: Vec<(Vec<Tag>, Option<String>)>, by: Option<By>, limit: Option<usize>, bbox: Option<[f64; 4]>, (place, reach): (Option<String>, Option<String>), (id, name, has_name): (Option<Vec<String>>, Option<String>, bool), near: Option<String>, dates: Dates) -> Res<()> {
    let near = near.map(|p| e.outline(&p)).transpose()?;
    let dates = e.dates_of(dates, &each, bbox, &place, &reach);
    // (A limit SQLite didn't say, as not all its conditions are ones it hands over: length(name) > 3.)
    if (limit.is_some() || e.stops.load(Relaxed) || by.is_some() && e.limited()) && reach.is_none() && id.is_none() && name.is_none() && near.is_none() {
        if let Some(f) = e.few(&each, bbox, &place, by, &dates, limit)? {
            c.few = Some(f.clone());
            c.more = f.lock().unwrap().at(e, 0)?;
            return Ok(());
        }
    }
    if by.is_some() && near.is_none() {
        c.reads.push((e.sorted(each, bbox, &place, by.unwrap(), &dates, &mut c.said)?, None));
        c.settle();
        return Ok(());
    }
    if let ([(tags, by)], None) = (&each[..], &near) {
        if let Some(mut s) = e.scan(tags, by, bbox, &place, &reach)? {
            // (Those with another name, or none, not made for SQLite to pass over. This once: the
            // next name of a join's is found among the rows, kept. So its key says nothing of them.)
            if let Some(want) = name.clone().map(Want::Is).or(has_name.then_some(Want::Any)) {
                if let Some(named) = e.scan_named(tags, by, bbox, (&place, &reach), want)? {
                    s.0 = named;
                    s.1 .0.push(Tag { key: "name".into(), want: Want::Part(String::new()) });
                }
            }
            c.counts = e.counts.load(Relaxed) && !c.tested;
            if c.counts && !c.keys.is_empty() {
                s.0.count_by(c.keys.clone());
            }
            s.0.settle(e)?;
            e.gone_through(&s);
            c.scan = Some(Box::new(s));
            return Ok(());
        }
    }
    // (Held rows, counted by what's asked of their tags.)
    if each.len() == 1 && near.is_none() && !c.keys.is_empty() && !c.tested && id.is_none() && name.is_none() && e.counts.load(Relaxed) {
        use rayon::prelude::*;
        let found = e.rows(each.into_iter().next().unwrap().0, bbox, place, reach, &dates, c.without)?;
        let values = |r: &Row| c.keys.iter().map(|k| r.tile.get(r.rec(), k).map(|v| v.into_owned())).collect();
        c.groups = Some(grouped(found.rows.par_iter().map(|r| vec![(values(r), 1)])));
        c.counts = true;
        return Ok(());
    }
    let (tags, said): (Vec<_>, Vec<_>) = each.into_iter().unzip();
    for (found, by) in e.rows_each(tags, bbox, &place, &reach, &dates, c.without && near.is_none())?.into_iter().zip(said) {
        let some = match (&id, &name) {
            _ if near.is_some() => Some(found.near(near.as_ref().unwrap())),
            (Some(ids), _) => Some(found.of(ids)),
            (_, Some(n)) => Some(found.named(n)),
            _ => None,
        };
        let found = some.map_or(found, |rows| Arc::new(Found::new(rows)));
        if e.sharing() {
            e.gave(&found);
        }
        c.reads.push((found.rows.clone(), by));
    }
    c.settle();
    Ok(())
}

/// The tags a plan's letters say: t a tag (_tag =), T an in of them, h has_tag.
#[derive(Default, Clone)]
pub struct Tagged {
    tags: Vec<Tag>,
    in_: Option<Vec<String>>,
    by: Option<String>,
}
impl Tagged {
    pub unsafe fn and(&mut self, letter: u8, v: Value) {
        if letter == b'T' {
            let vals = each_in(v);
            self.in_ = Some(match self.in_.take() {
                None => vals,
                Some(was) => was.into_iter().filter(|v| vals.contains(v)).collect(),
            });
            return;
        }
        let s = text(v).unwrap_or_default();
        self.tags.push(Tag::parse(&s));
        if letter == b't' {
            self.by = Some(s);
        }
    }
    pub fn none(&self) -> bool {
        self.tags.is_empty() && self.in_.is_none()
    }
    /// Each read's (an in's: one a value), and the tag it's by.
    pub fn each(self) -> Vec<(Vec<Tag>, Option<String>)> {
        match self.in_ {
            None => vec![(self.tags, self.by)],
            Some(vals) => vals.into_iter().map(|v| {
                let mut tags = self.tags.clone();
                tags.push(Tag::parse(&v));
                (tags, Some(v))
            }).collect(),
        }
    }
}

impl Pois {
    /// By popularity, with one name (= or a like's start), a limit and no tag: the name index
    /// says each one's popularity, so the most popular are read first (#1483). Not by an id,
    /// what it meets or shares, nor near another's row: SQLite sorts those.
    unsafe fn by_name_popularity(self, e: &Engine, info: *mut ffi::sqlite3_index_info) -> Option<By> {
        let ii = &*info;
        if ii.nOrderBy != 1 || !e.limited() || (*ii.aOrderBy).desc == 0 || (*ii.aOrderBy).iColumn != 3 {
            return None;
        }
        let (mut named, mut other) = (false, false);
        for i in 0..ii.nConstraint as usize {
            let c = &*ii.aConstraint.add(i);
            let op = c.op as c_int;
            if c.usable == 0 {
                continue;
            }
            named |= c.iColumn == 0 && binary(info, i) && (op == EQ && ffi::sqlite3_vtab_in(info, i as c_int, -1) == 0 || op == LIKE && said(info, i).is_some_and(|l| crate::named::has_start(&l)));
            other |= (c.iColumn == OSM || c.iColumn == REACH || c.iColumn == TAG) && op == EQ || op == INTERSECTS || c.iColumn == TAGS && op == HAS_TAG || c.iColumn == OSM && op == SHARES || c.iColumn == GEOM && op == WITHIN && unsaid(info, i);
        }
        (named && !other).then_some(By::Popularity)
    }
    /// The order asked for, if it's one to read in: a query's with a limit (SQLite sorts others,
    /// and a region's cut's of tiles alone, whose rows are gone through and not held).
    unsafe fn by(self, e: &Engine, info: *mut ffi::sqlite3_index_info) -> Option<By> {
        let ii = &*info;
        if ii.nOrderBy != 1 || !e.limited() || (*ii.aOrderBy).desc == 0 || e.data().is_ok_and(|d| d.tiles_alone()) {
            return None;
        }
        // (By a tag's kinds: with none, or by an id, a name or what it meets, SQLite sorts.)
        let (mut tag, mut other, mut tags) = (false, false, Vec::new());
        for i in 0..ii.nConstraint as usize {
            let c = &*ii.aConstraint.add(i);
            let op = c.op as c_int;
            if c.usable != 0 {
                let is_tag = c.iColumn == TAG && op == EQ || c.iColumn == TAGS && op == HAS_TAG;
                tag |= is_tag;
                if is_tag {
                    tags.extend(said(info, i).map(|t| Tag::parse(&t)));
                }
                other |= (c.iColumn == OSM || c.iColumn == 0 || c.iColumn == REACH) && op == EQ || op == INTERSECTS;
            }
        }
        if !tag || other {
            return None;
        }
        match (*ii.aOrderBy).iColumn {
            3 => Some(By::Popularity),
            AREA => Some(By::Area),
            LENGTH => Some(By::Length),
            EDITED if e.data().is_ok_and(|d| d.by_edits(&tags)) => Some(By::Edited),
            _ => None,
        }
    }
}

/// A line's or an area's first points, no more than so many.
fn starts(g: &Geom, most: usize) -> Option<Geom> {
    fn some(l: &[Vec<Pt>], left: &mut usize) -> Vec<Vec<Pt>> {
        l.iter().map_while(|l| (*left > 0).then(|| { let n = l.len().min(*left); *left -= n; l[..n].to_vec() })).collect()
    }
    let mut left = most;
    Some(match g {
        Geom::Line(w, l) => Geom::Line(*w, l[..l.len().min(most)].to_vec()),
        Geom::Lines(w, l) => Geom::Lines(*w, some(l, &mut left)),
        Geom::Polygons(l) => Geom::Polygons(l.iter().map_while(|p| (left > 0).then(|| some(p, &mut left))).collect()),
        _ => return None,
    })
}
/// A feature's column, by pois' schema.
/// A row's last edit and version, its block's read if it's not been, with those of the next rows'
/// (at most so many of them; each one's block, in order): a query's are many blocks, each a read.
pub fn edit_of(d: &Data, next: impl Iterator<Item = u64>, r: &Row) -> Res<Option<crate::edited::Meta>> {
    const BLOCKS: usize = 512;
    const ROWS: usize = 200_000;
    let (src, n) = (r.tile.src, r.rec().n);
    if let Some(m) = d.edits.of(src, n) {
        return Ok(m);
    }
    let mut srcs = vec![src];
    for s in next.take(ROWS) {
        if srcs.last() != Some(&s) && !srcs.contains(&s) && d.edits.of(s, 0).is_none() {
            srcs.push(s);
            if srcs.len() == BLOCKS {
                break;
            }
        }
    }
    d.edits.ready(&*d.host, &srcs)?;
    Ok(d.edits.of(src, n).flatten())
}
/// edited: to the second, if it's recent (within 30 days of the build's data), else its day alone.
unsafe fn give_edit(ctx: Ctx, col: c_int, m: Option<crate::edited::Meta>) {
    match m {
        None => ffi::sqlite3_result_null(ctx),
        Some(m) if col == EDITED => result_text(ctx, &crate::edited::time_text(&m)),
        Some(m) => ffi::sqlite3_result_int64(ctx, m.version as i64),
    }
}

/// Whether a row's name (any: its names) fits a match, as SQLite's match_fn would say.
/// Its address, words::address_text's. None: no number and street.
fn address_of(get: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    crate::words::address_text(get)
}
/// The tags by_named_blocks keeps a record for (a match's: an address's number; else the
/// names'), and what it asks of one's value.
fn match_keys(q: &crate::wordsearch::Query, any: bool) -> Vec<&'static str> {
    if q.address { vec!["addr:housenumber"] } else if any { crate::wordsearch::NAMES.iter().chain(crate::wordsearch::CODES.iter()).copied().collect() } else { vec!["name"] }
}
fn name_fits(q: &crate::wordsearch::Query, any: bool, r: &Row) -> bool {
    let get = |k: &str| r.tile.get(r.rec(), k).map(|v| v.to_string());
    if q.address {
        return address_of(&get).is_some_and(|a| q.fits(&a));
    }
    if any { q.fits(&crate::wordsearch::names_of(&get).join(";")) } else { get("name").is_some_and(|n| q.fits(&n)) }
}
pub unsafe fn pois_column(e: &Engine, r: &Row, ctx: Ctx, col: c_int) -> Res<()> {
    let rec = r.rec();
    if col == TILE {
        match e.data()?.place_of(r.tile.at) {
            Some(p) => result_text(ctx, &p),
            None => ffi::sqlite3_result_null(ctx),
        }
        return Ok(());
    }
    if col == EDITED || col == VERSION {
        let d = e.data()?;
        give_edit(ctx, col, if d.edits.any() { edit_of(d, std::iter::empty(), r)? } else { None });
        return Ok(());
    }
    if col == HANDED || col == SHAPE && e.givens.load(Relaxed) && e.coarse() {
        if let Some(h) = e.hold(r) {
            result_text(ctx, &h);
            return Ok(());
        }
    }
    match col {
        0 => match r.tile.get(rec, "name").filter(|n| !n.is_empty()) {
            Some(n) => result_text(ctx, &n),
            None => ffi::sqlite3_result_null(ctx),
        },
        1 => result_text(ctx, &format!("{}{}", LETTER[rec.t as usize], rec.id)),
        ALIASES..ALL_NAMES => {
            let k = crate::wordsearch::NAMES.iter().skip(1).chain(crate::wordsearch::CODES.iter()).nth((col - ALIASES) as usize).unwrap();
            match r.tile.get(rec, k).filter(|n| !n.is_empty()) {
                Some(n) => result_text(ctx, &n),
                None => ffi::sqlite3_result_null(ctx),
            }
        }
        ADDRESS => match address_of(&|k| r.tile.get(rec, k).map(|v| v.to_string())) {
            Some(a) => result_text(ctx, &a),
            None => ffi::sqlite3_result_null(ctx),
        },
        ALL_NAMES => {
            let all = crate::wordsearch::names_of(&|k| r.tile.get(rec, k).map(|v| v.to_string()));
            if all.is_empty() { ffi::sqlite3_result_null(ctx) } else { result_text(ctx, &all.join(";")) }
        }
        2 => result_text(ctx, &tags_json(r)),
        3 => ffi::sqlite3_result_int64(ctx, few::popularity(r)),
        LON => ffi::sqlite3_result_double(ctx, r.x as f64 / 1e7),
        LAT => ffi::sqlite3_result_double(ctx, r.y as f64 / 1e7),
        GEOM => result_text(ctx, &point_json(r.x, r.y)),
        // (A point is 6 letters or more: [0,0],)
        SHAPE | HANDED if r.huge.as_ref().is_some_and(|h| { let k = e.shaped.lock().unwrap(); k.as_ref().is_some_and(|k| Arc::ptr_eq(&k.0, h) && k.1 == e.brief.load(Relaxed)) }) => {
            let s = e.shaped.lock().unwrap().as_ref().unwrap().2.clone();
            result_text(ctx, &s);
        }
        SHAPE | HANDED => match e.shape_start(r, match e.brief.load(Relaxed) { 0 => usize::MAX, most => most / 6 + 1 })? {
            Some(g) => {
                let mut s = String::new();
                let brief = e.brief.load(Relaxed);
                match brief {
                    0 => geojson(&mut s, g.geom()),
                    most => geojson(&mut s, starts(g.geom(), most / 6 + 1).as_ref().unwrap_or(g.geom())),
                }
                result_text(ctx, &s);
                if let Some(h) = r.huge.as_ref().filter(|h| !h.is_empty()) {
                    *e.shaped.lock().unwrap() = Some((h.clone(), brief, s.into()));
                }
            }
            None if rec.t == 0 => {
                let mut s = String::new();
                geojson(&mut s, &Geom::Point(rec.p.unwrap_or([0.0, 0.0])));
                result_text(ctx, &s);
            }
            None => ffi::sqlite3_result_null(ctx),
        },
        SHAPE_AS_BYTES => {
            let g = match e.shape(r)? {
                Some(g) => any_of(g.geom()),
                None => (rec.t == 0).then(|| Any::Point(rec.p.unwrap_or([0.0, 0.0])).neat()),
            };
            match g.map(|g| g.bytes()) {
                Some(b) => ffi::sqlite3_result_blob(ctx, b.as_ptr() as *const c_void, b.len() as c_int, ffi::SQLITE_TRANSIENT()),
                None => ffi::sqlite3_result_null(ctx),
            }
        }
        AREA => number(ctx, e.area_of(r)?),
        LENGTH => number(ctx, e.length_of(r)?),
        MEMBERS | PARENTS => {
            if !e.host.local() {
                e.gives(r, col);
            }
            result_text(ctx, &links_json(r, col))
        }
        NODES => match e.nodes_json(r)? {
            Some(s) => result_text(ctx, &s),
            None => ffi::sqlite3_result_null(ctx),
        },
        _ => ffi::sqlite3_result_null(ctx),
    }
    Ok(())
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
pub fn point_of(geom: &str) -> Option<Pt> {
    let xy = |c: &str| { let (x, y) = c.split_once(',')?; Some([x.parse().ok()?, y.parse().ok()?]) };
    if let Some(p) = geom.strip_prefix("{\"type\":\"Point\",\"coordinates\":[").and_then(|g| g.strip_suffix("]}")).and_then(xy) {
        return Some(p);
    }
    // (A point's is short: a river's, 88 kB, isn't read through to find it's not one, #1271.)
    if geom.len() > 512 {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(geom).ok()?;
    (v["type"] == "Point").then(|| Some([v["coordinates"][0].as_f64()?, v["coordinates"][1].as_f64()?])).flatten()
}

// The same tests row by row, where the table doesn't take them as conditions.
pub unsafe extern "C" fn within_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let (geom, place) = (text(*argv), text(*argv.add(1)));
    let r = caught(|| match (geom.as_deref().and_then(point_of), place) {
        (Some(p), Some(place)) => Ok(e.outline(&place)?.has(p)),
        // (Never so of a line or an area: said, not left out.)
        (None, Some(_)) if geom.as_deref().and_then(Any::parse).is_some_and(|g| !matches!(g, Any::Point(_)) && g.real()) => Err("within: its first argument is a point, as geom is, not a line or an area. For what's in a place, within(geom, …); for what reaches it, intersects(shape, …)".into()),
        _ => Ok(false),
    });
    match r {
        Ok(v) => ffi::sqlite3_result_int(ctx, v as c_int),
        Err(e) => result_error(ctx, &e),
    }
}
pub unsafe extern "C" fn has_tag_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    // (tag_is: its value as it is, no * nor ~.)
    let exact = !ffi::sqlite3_user_data(ctx).is_null();
    let (Some(tags), Some(tag)) = (text(*argv), text(*argv.add(1))) else { return ffi::sqlite3_result_null(ctx) };
    let mut t = Tag::parse(&tag);
    if exact && !matches!(t.want, Want::Folded(_)) {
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
/// A shape given to a function, as pois' _shape_bin has it.
unsafe fn from_bytes(v: *mut ffi::sqlite3_value) -> Option<Any> {
    if ffi::sqlite3_value_type(v) != ffi::SQLITE_BLOB {
        return None;
    }
    let (p, n) = (ffi::sqlite3_value_blob(v) as *const u8, ffi::sqlite3_value_bytes(v) as usize);
    (!p.is_null()).then(|| Any::from_bytes(std::slice::from_raw_parts(p, n))).flatten()
}
/// A shape given to a function, or null.
unsafe fn shape_at(v: *mut ffi::sqlite3_value) -> Option<Any> {
    if let Some(g) = from_bytes(v) {
        return Some(g);
    }
    let s = text(v)?;
    // (The same shape as a call or so before, a join's other row's: parsed once, #1271.)
    if s.len() < 4096 {
        return Any::parse(&s);
    }
    let mut h = rustc_hash::FxHasher::default();
    s.hash(&mut h);
    let key = (h.finish(), s.len());
    thread_local!(static KEPT: std::cell::RefCell<Vec<((u64, usize), Option<Any>)>> = const { std::cell::RefCell::new(Vec::new()) });
    if let Some(g) = KEPT.with(|k| k.borrow().iter().find(|e| e.0 == key).map(|e| e.1.clone())) {
        return g;
    }
    let g = Any::parse(&s);
    KEPT.with(|k| { let mut k = k.borrow_mut(); if k.len() >= 4 { k.remove(0); } k.push((key, g.clone())); });
    g
}
/// A distance, in whole metres (distance(), nearest()'s): to the nearest.
pub unsafe fn whole_metres(ctx: *mut ffi::sqlite3_context, v: Option<f64>) {
    match v.filter(|v| v.is_finite()) {
        Some(v) => ffi::sqlite3_result_int64(ctx, v.round() as i64),
        None => ffi::sqlite3_result_null(ctx),
    }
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
/// line_length, area: which, the function's own data.
unsafe extern "C" fn measure_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let which = ffi::sqlite3_user_data(ctx) as usize;
    let g = shape_at(*argv);
    match caught(|| Ok(g.map(|g| match which { 0 => g.length(), _ => g.area() }))) {
        Ok(v) => number(ctx, v),
        Err(e) => result_error(ctx, &e),
    }
}
/// json_extract(shape, '$.type'), of pois' _shape_bin (hidden.rs).
unsafe extern "C" fn type_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    result(ctx, Ok(shape_at(*argv).map(|g| g.type_name().into())));
}
unsafe extern "C" fn centroid_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let g = shape_at(*argv);
    result(ctx, caught(|| Ok(g.and_then(|g| g.centroid()).map(|p| Any::Point(p).json()))));
}
unsafe extern "C" fn hull_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let g = shape_at(*argv);
    result(ctx, caught(|| Ok(g.and_then(|g| g.hull()).map(|g| g.json()))));
}
unsafe extern "C" fn simplify_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let (shape, by) = (text(*argv), *argv.add(1));
    let Some(shape) = shape.filter(|_| ffi::sqlite3_value_type(by) != ffi::SQLITE_NULL) else { return ffi::sqlite3_result_null(ctx) };
    let m = ffi::sqlite3_value_double(by);
    result(ctx, caught(|| Ok(e.simplify(&shape, m)?.map(|g| g.json()))));
}
/// A point given to distance() or dwithin(), quickly; else its shape.
unsafe fn point_at(v: *mut ffi::sqlite3_value) -> Option<Pt> {
    if let Some(g) = from_bytes(v) {
        return if let Any::Point(p) = g { Some(p) } else { None };
    }
    text(v).as_deref().and_then(point_of)
}
unsafe extern "C" fn distance_fn(ctx: *mut ffi::sqlite3_context, n: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let most = (n == 3).then(|| *argv.add(2));
    if most.is_some_and(|m| ffi::sqlite3_value_type(m) == ffi::SQLITE_NULL) {
        return ffi::sqlite3_result_null(ctx);
    }
    let most = most.map(|m| ffi::sqlite3_value_double(m));
    let is = |d: f64| most.map_or(d, |m| (d <= m) as u8 as f64);
    // (A distance in whole metres: finer than that it isn't known. dwithin's, 0 or 1.)
    let said = |ctx, v: Option<f64>| if most.is_some() { number(ctx, v) } else { whole_metres(ctx, v) };
    if let (Some(a), Some(b)) = (point_at(*argv), point_at(*argv.add(1))) {
        return said(ctx, Some(is(metres(&a, &b))));
    }
    let (Some(a), Some(b)) = (shape_at(*argv), shape_at(*argv.add(1))) else { return ffi::sqlite3_result_null(ctx) };
    match caught(|| Ok(match most { Some(m) => a.dwithin(&b, m).map(|w| w as u8 as f64), None => a.distance(&b) })) {
        Ok(v) => said(ctx, v),
        Err(e) => result_error(ctx, &e),
    }
}
unsafe extern "C" fn around_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    if ffi::sqlite3_value_type(*argv.add(1)) == ffi::SQLITE_NULL {
        return ffi::sqlite3_result_null(ctx);
    }
    let m = ffi::sqlite3_value_double(*argv.add(1));
    // (A point's, a circle; another shape's, what's within so many metres of it, #1269.)
    if let Some(p) = point_at(*argv) {
        return result_text(ctx, &Any::Around(p, m).json());
    }
    match shape_at(*argv).filter(Any::real) {
        Some(Any::Point(p)) => result_text(ctx, &Any::Around(p, m).json()),
        Some(g) => result_text(ctx, &Any::Near(Box::new(g), m).json()),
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
pub unsafe extern "C" fn intersects_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let (Some(g), Some(place)) = (shape_at(*argv).filter(Any::real), text(*argv.add(1))) else { return ffi::sqlite3_result_null(ctx) };
    match caught(|| Ok(e.outline(&place).map_err(|e| e.replacen("within:", "intersects:", 1))?.meets(&g))) {
        Ok(v) => ffi::sqlite3_result_int(ctx, v as c_int),
        Err(e) => result_error(ctx, &e),
    }
}
/// The keys that say what a feature is (js/goblin/kinds.js's own list).
pub fn kinds() -> &'static [&'static str] {
    static KEYS: OnceLock<Vec<&str>> = OnceLock::new();
    KEYS.get_or_init(|| {
        let list = include_str!("../../../js/goblin/kinds.js").split("export const KEYS = [").nth(1).and_then(|l| l.split(']').next()).unwrap_or("");
        list.split('"').skip(1).step_by(2).chain(["route_master"]).collect()
    })
}
/// What a feature is, in a word: the first of its tags that's a kind's.
unsafe extern "C" fn summary_fn(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let keys = kinds();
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

/// _distinct(text): count(distinct text)'s, which tagsql.rs asks for in its place where what's
/// counted is sure to be text or null. (SQLite's own keeps them sorted: of half a million names,
/// a second and a half.)
type Texts = rustc_hash::FxHashSet<Box<[u8]>>;
unsafe extern "C" fn distinct_step(ctx: *mut ffi::sqlite3_context, _: c_int, argv: *mut *mut ffi::sqlite3_value) {
    if ffi::sqlite3_value_type(*argv) == ffi::SQLITE_NULL {
        return;
    }
    let at = ffi::sqlite3_aggregate_context(ctx, size_of::<*mut Texts>() as c_int) as *mut *mut Texts;
    if at.is_null() {
        return ffi::sqlite3_result_error_nomem(ctx);
    }
    if (*at).is_null() {
        *at = Box::into_raw(Box::default());
    }
    let p = ffi::sqlite3_value_text(*argv);
    let n = ffi::sqlite3_value_bytes(*argv) as usize;
    let text = if p.is_null() { &[][..] } else { std::slice::from_raw_parts(p, n) };
    if !(**at).contains(text) {
        (**at).insert(text.into());
    }
}
unsafe extern "C" fn distinct_final(ctx: *mut ffi::sqlite3_context) {
    let at = ffi::sqlite3_aggregate_context(ctx, 0) as *mut *mut Texts;
    let n = if at.is_null() || (*at).is_null() { 0 } else { Box::from_raw(std::mem::replace(&mut *at, std::ptr::null_mut())).len() };
    ffi::sqlite3_result_int64(ctx, n as i64);
}

type Func = unsafe extern "C" fn(Ctx, c_int, *mut Value);
/// pois and its functions, on a connection. The engine lasts as long as the process.
pub fn add(db: &rusqlite::Connection, e: &'static Engine) -> Res<()> {
    let e_ = e;
    let e = e as *const Engine as *mut c_void;
    let det = ffi::SQLITE_UTF8 | ffi::SQLITE_DETERMINISTIC;
    // SAFETY: the engine is static, and each function reads only the arguments it's registered with.
    unsafe {
        let db = db.handle();
        let func = |name: &CStr, n: c_int, data: *mut c_void, f: Func| ffi::sqlite3_create_function_v2(db, name.as_ptr(), n, det, data, Some(f), None, None, None);
        let mut rc = if e_.late.get().is_some() { crate::vtab::add(db, e_, crate::latest::Latest) } else { crate::vtab::add(db, e_, Pois) };
        // (Not names' or addresses': pois has its names and addresses, #1331.)
        rc |= crate::vtab::add(db, e_, Which::Crossings);
        rc |= crate::vtab::add(db, e_, Nearest);
        rc |= crate::vtab::add(db, e_, crate::meta::Meta);
        rc |= func(c"within", 2, e, within_fn);
        rc |= func(c"has_tag", 2, std::ptr::null_mut(), has_tag_fn);
        rc |= func(c"tag_is", 2, 1 as *mut c_void, has_tag_fn);
        rc |= func(c"osm_id", 1, e, osm_id_fn);
        for (which, name) in [c"line_length", c"area"].into_iter().enumerate() {
            rc |= func(name, 1, which as *mut c_void, measure_fn);
        }
        let none = std::ptr::null_mut();
        rc |= func(c"centroid", 1, none, centroid_fn);
        rc |= func(c"shape_type", 1, none, type_fn);
        rc |= func(c"hull", 1, none, hull_fn);
        rc |= func(c"simplify", 2, e, simplify_fn);
        rc |= func(c"distance", 2, none, distance_fn);
        rc |= func(c"dwithin", 3, none, distance_fn);
        rc |= func(c"around", 2, none, around_fn);
        rc |= func(c"outline", 1, e, outline_fn);
        rc |= func(c"intersects", 2, e, intersects_fn);
        rc |= func(c"shared_node_count", 2, e, crate::shares::shared_node_count_fn);
        rc |= func(c"osm_summary", 1, none, summary_fn);
        rc |= ffi::sqlite3_create_function_v2(db, c"collect".as_ptr(), 1, det, none, None, Some(collect_step), Some(collect_final), None);
        rc |= ffi::sqlite3_create_function_v2(db, c"_distinct".as_ptr(), 1, det, none, None, Some(distinct_step), Some(distinct_final), None);
        if rc != ffi::SQLITE_OK {
            return Err(format!("SQLite: {rc}"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod brief {
    use super::*;
    #[test]
    fn a_shape_begun_begins_as_the_whole_of_it() {
        let line = |n: usize, x: f64| (0..n).map(|i| [x + i as f64, 1.0]).collect::<Vec<Pt>>();
        let text = |g: &Geom| { let mut s = String::new(); geojson(&mut s, g); s };
        for g in [Geom::Line(0, line(500, 0.0)), Geom::Lines(1, vec![line(3, 0.0), line(900, 5.0), line(9, 7.0)]), Geom::Polygons(vec![vec![line(4, 0.0), line(5, 2.0)], vec![line(800, 3.0)]]), Geom::Line(0, line(2, 0.0))] {
            let whole = text(&g);
            for most in [1, 40, 100, 1000] {
                let begun = text(&starts(&g, most / 6 + 1).unwrap());
                let n = most.min(whole.len());
                assert!(begun.len() >= n && begun[..n] == whole[..n], "{most}: {begun}");
                assert!(begun.len() <= whole.len());
            }
        }
        assert!(starts(&Geom::Point([0.0, 0.0]), 5).is_none());
    }    /// (The name index's "Tim Horton's" is one of "Tim Hortons": not SQLite's, #1520.)
    #[test]
    fn a_name_is_as_sqlite_compares_it() {
        assert!(is_named("Tim Hortons", "Tim Hortons", false));
        assert!(!is_named("Tim Horton's", "Tim Hortons", false));
        assert!(!is_named("tim hortons", "Tim Hortons", false));
        assert!(is_named("Tim Hortons", "tim horton%", true));
        assert!(!is_named("Tim Horton's", "tim hortons%", true));
        assert!(is_named("TIM HORTONS", "tim hortons", true));
        assert!(!is_named("Tim Hortons Café", "tim hortons", true));
        assert!(!is_named("Tim", "tim horton%", true));
        assert!(!is_named("Éclair", "é%", true));
    }
}

#[cfg(test)]
mod part_tests {
    use super::*;

    struct Nothing;
    impl Host for Nothing {
        fn read_all(&self, _: &[crate::host::Want]) -> Res<Vec<Vec<u8>>> {
            Err("nothing".into())
        }
    }
    /// (A join's count of the times a name's asked for matters only in big places: none in latest.mjs's made-up files.)
    #[test]
    fn a_part_done_over_begins_as_it_did() {
        let e = Engine::new(Arc::new(Nothing));
        let key: ByName = (Vec::new(), None, Some("Kitchener".into()));
        e.by_names.lock().unwrap().insert(key.clone(), 2);
        let now = || (e.by_names.lock().unwrap()[&key], e.scanned.lock().unwrap().len(), e.no_names.load(Relaxed), e.log.lock().unwrap().lines.iter().map(|l| l.times).sum::<u64>());
        for again in [false, true, true] {
            e.tries(again);
            assert_eq!(now(), (2, 0, false, 0));
            *e.by_names.lock().unwrap().get_mut(&key).unwrap() += 1;
            e.before.lock().unwrap().names.push(key.clone());
            e.scanned.lock().unwrap().push(((Vec::new(), None, None, None, None), false));
            e.no_names.store(true, Relaxed);
            let mut log = e.log.lock().unwrap();
            log.said = Some(Vec::new());
            log.asked("pois", "a".into(), Vec::new(), Vec::new());
        }
        // (Done: what it said stays.)
        e.tries(false);
        assert_eq!(now(), (3, 1, true, 1));
    }
}
