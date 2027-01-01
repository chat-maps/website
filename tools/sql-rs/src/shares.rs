// SPDX-License-Identifier: AGPL-3.0-only
//! shared_node_count(a, b): how many OSM nodes two features both have (#1351). A join by it is
//! one of nodes, not of pairs: what the first table's rows have is gathered, what's near any of
//! it read once, and each row's own found among that by its nodes.
use crate::shapes::{Place, Shape};
use crate::table::{id_of, Engine, Found, LETTER};
use crate::tiles::{Area, Row, Tag, ANYWHERE};
use crate::vtab::{result_error, text, Ctx, Value};
use crate::Res;
use rayon::prelude::*;
use rusqlite::ffi;
use rustc_hash::{FxHashMap, FxHashSet};
use std::ffi::c_int;
use std::sync::Arc;

pub type Cell = (i64, i64);
type Id = (u8, i64);
type Set = Option<Arc<FxHashSet<Cell>>>;
pub const NAME: &str = "shared_node_count";
/// How many nodes are looked round each by itself; of more, squares of so many degrees that have any.
const EACH: usize = 500;
const SQUARE: f64 = 0.002;
/// Metres round a node: a squared building's outline is a little off its nodes.
const ROUND: f64 = 2.0;
/// The most nodes kept of the features compared, and reads for one feature alone.
const NODES_KEPT: usize = 4_000_000;
const KEPT: usize = 64;

/// Rows by the nodes they have, of each list of tags.
struct Index {
    rows: Vec<Vec<Row>>,
    by: FxHashMap<Cell, Vec<(u32, u32)>>,
}
/// What a query with it has read: cleared at the next.
#[derive(Default)]
pub struct Shares {
    on: bool,
    /// The rows pois has given: one of them is what the next table's are asked to share with.
    given: Vec<Arc<Found>>,
    /// By what they're of (some rows given, by where they are; or one feature) and the tags.
    found: Vec<(Of, Vec<Vec<Tag>>, Arc<Index>)>,
    sets: FxHashMap<Id, Set>,
    nodes: usize,
}
#[derive(PartialEq, Clone, Copy)]
enum Of {
    Given(usize),
    One(Id),
}
impl Shares {
    pub fn starts(&mut self, sql: &str) {
        *self = Shares { on: sql.contains(NAME), ..Shares::default() };
    }
}

fn is(r: &Row) -> Id {
    (r.rec().t, r.rec().id)
}
fn want(id: &str) -> Res<Id> {
    id_of(id).ok_or_else(|| format!("{NAME}: \"{id}\" isn't an OSM id, like 'w487703562' (n, w or r, and its number)"))
}

impl Engine {
    /// Whether the query compares nodes, so that its rows are to be held.
    pub fn sharing(&self) -> bool {
        self.shares.lock().unwrap().on
    }
    pub fn gave(&self, f: &Arc<Found>) {
        let mut s = self.shares.lock().unwrap();
        if s.on && !s.given.iter().any(|g| Arc::ptr_eq(g, f)) {
            s.given.push(f.clone());
        }
    }
    /// A feature's row: one given, and by which read, or looked up.
    fn row_of(&self, id: Id) -> Res<Option<(Row, Option<usize>)>> {
        let given = self.shares.lock().unwrap().given.clone();
        if let Some(r) = given.iter().enumerate().find_map(|(i, f)| Some((f.at(id)?, Some(i)))) {
            return Ok(Some(r));
        }
        Ok(self.by_ids(&[format!("{}{}", LETTER[id.0 as usize], id.1)])?.pop().map(|r| (r, None)))
    }
    /// The nodes a feature shares with others. None: there's no such feature, or it has no shape.
    fn set_of(&self, id: Id) -> Res<Set> {
        if let Some(s) = self.shares.lock().unwrap().sets.get(&id) {
            return Ok(s.clone());
        }
        let set = match self.row_of(id)? {
            Some((r, _)) => self.shared_cells(&r)?.map(|c| Arc::new(c.into_iter().collect::<FxHashSet<_>>())),
            None => None,
        };
        let mut s = self.shares.lock().unwrap();
        let n = set.as_ref().map_or(1, |s| s.len() + 1);
        if s.nodes + n > NODES_KEPT {
            s.sets.clear();
            s.nodes = 0;
        }
        s.nodes += n;
        s.sets.insert(id, set.clone());
        Ok(set)
    }
    fn shared_node_count(&self, a: &str, b: &str) -> Res<Option<usize>> {
        let (a, b) = (want(a)?, want(b)?);
        if self.late.get().is_some() {
            return Err(format!("{NAME}: not with --latest yet"));
        }
        let (Some(x), Some(y)) = (self.set_of(a)?, self.set_of(b)?) else { return Ok(None) };
        if a == b {
            return Ok(Some(0));
        }
        let (few, many) = if x.len() < y.len() { (x, y) } else { (y, x) };
        Ok(Some(few.iter().filter(|c| many.contains(c)).count()))
    }

    /// The rows, of each list of tags, that share a node with a feature.
    pub fn sharing_with(&self, id: &str, each: &[Vec<Tag>]) -> Res<Vec<Vec<Row>>> {
        let id = want(id)?;
        let none = || vec![Vec::new(); each.len()];
        let Some((row, from)) = self.row_of(id)? else { return Ok(none()) };
        // (A huge one by itself: its rows' nodes gathered would be mostly its.)
        let from = from.filter(|_| row.huge.is_none());
        let found = match from.map(|i| self.index(Of::Given(i), each, None)).transpose() {
            // (Too much round all of them: round this one, then.)
            Err(e) if e.starts_with("over budget") => None,
            f => f?,
        };
        let found = match found {
            Some(f) => f,
            None => self.index(Of::One(id), each, Some(&row))?,
        };
        let (Some(nodes), mut out) = (self.set_of(id)?, none()) else { return Ok(none()) };
        let mut seen = FxHashSet::default();
        for &(e, r) in nodes.iter().filter_map(|c| found.by.get(c)).flatten() {
            let r = (e, r);
            if seen.insert(r) && is(&found.rows[e as usize][r.1 as usize]) != id {
                out[e as usize].push(found.rows[e as usize][r.1 as usize].clone());
            }
        }
        Ok(out)
    }

    /// What shares a node with any of those rows, by its nodes: read now, if it's not been.
    fn index(&self, of: Of, each: &[Vec<Tag>], one: Option<&Row>) -> Res<Arc<Index>> {
        let given = {
            let s = self.shares.lock().unwrap();
            if let Some(f) = s.found.iter().find(|f| f.0 == of && f.1 == each) {
                return Ok(f.2.clone());
            }
            if let Of::Given(i) = of { Some(s.given[i].clone()) } else { None }
        };
        let mut nodes: FxHashSet<Cell> = FxHashSet::default();
        match (&given, one) {
            (Some(f), _) => {
                let got = f.rows.par_iter().filter(|r| r.huge.is_none()).map(|r| self.shared_cells(r)).collect::<Res<Vec<_>>>()?;
                nodes.extend(got.into_iter().flatten().flatten());
            }
            (_, Some(r)) => nodes.extend(self.set_of(is(r))?.iter().flat_map(|s| s.iter().copied())),
            _ => {}
        }
        let mut ix = Index { rows: vec![Vec::new(); each.len()], by: FxHashMap::default() };
        if let Some(place) = round(&nodes) {
            let area = Area { bbox: Area::round(place.bbox), outline: Some(Arc::new(place)), ring: true, bare: false };
            ix.rows = self.data()?.query_each(&each.iter().map(|t| &t[..]).collect::<Vec<_>>(), area, ANYWHERE, &None)?;
            let huge: Vec<Row> = ix.rows.iter().flatten().filter(|r| r.huge.is_some()).cloned().collect();
            self.bigs_ahead(&huge, crate::log::Fate::Missed)?;
            for (e, rows) in ix.rows.iter().enumerate() {
                let has = rows.par_iter().map(|r| Ok(self.shared_cells(r)?.unwrap_or_default().into_iter().filter(|c| nodes.contains(c)).collect())).collect::<Res<Vec<Vec<Cell>>>>()?;
                self.used(rows.iter().zip(&has).filter(|r| !r.1.is_empty()).map(|r| r.0));
                for (i, cells) in has.into_iter().enumerate() {
                    for c in cells {
                        ix.by.entry(c).or_default().push((e as u32, i as u32));
                    }
                }
            }
        }
        // (Those may be what the next table's are asked to share with.)
        let mut some: Vec<(u32, u32)> = ix.by.values().flatten().copied().collect();
        some.par_sort_unstable();
        some.dedup();
        self.gave(&Arc::new(Found::new(some.into_iter().map(|(e, r)| ix.rows[e as usize][r as usize].clone()).collect())));
        let ix = Arc::new(ix);
        let mut s = self.shares.lock().unwrap();
        if s.found.len() >= KEPT {
            s.found.remove(0);
        }
        s.found.push((of, each.to_vec(), ix.clone()));
        Ok(ix)
    }
}

/// Where the features that have any of these nodes may be. None: there are no nodes.
fn round(nodes: &FxHashSet<Cell>) -> Option<Place> {
    let at = |c: &Cell| crate::geometry::from_cell(c.0, c.1);
    if nodes.len() <= EACH {
        return Place::new(Shape::Near(Box::new(Shape::Points(nodes.iter().map(at).collect())), ROUND));
    }
    let squares: FxHashSet<Cell> = nodes.iter().map(at).map(|p| ((p[0] / SQUARE).floor() as i64, (p[1] / SQUARE).floor() as i64)).collect();
    let middles = squares.into_iter().map(|(x, y)| [(x as f64 + 0.5) * SQUARE, (y as f64 + 0.5) * SQUARE]).collect();
    // (To a square's corner, at the equator.)
    Place::new(Shape::Near(Box::new(Shape::Points(middles)), SQUARE / 2.0 * 111_700.0 * std::f64::consts::SQRT_2 + ROUND))
}

/// # Safety
/// SQLite's xFunc's, its data the engine.
pub unsafe extern "C" fn shared_node_count_fn(ctx: Ctx, _: c_int, argv: *mut Value) {
    let e = &*(ffi::sqlite3_user_data(ctx) as *const Engine);
    let (Some(a), Some(b)) = (text(*argv), text(*argv.add(1))) else { return ffi::sqlite3_result_null(ctx) };
    match crate::vtab::caught(|| e.shared_node_count(&a, &b)) {
        Ok(Some(n)) => ffi::sqlite3_result_int64(ctx, n as i64),
        Ok(None) => ffi::sqlite3_result_null(ctx),
        Err(e) => result_error(ctx, &e),
    }
}
