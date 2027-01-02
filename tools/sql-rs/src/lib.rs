// SPDX-License-Identifier: AGPL-3.0-only
//! The SQL page's queries in Rust (issue 1056): pois, over a region's cut. SQLite runs the SQL;
//! table.rs is the table it reads, from the map's own files. Reads go through a Host, so that
//! the page can run it too, with its own.
#![allow(dead_code)] // (goblin-rs's files, more than a query needs.)

// (The builder's own decoder: one reader of the format in Rust.)
#[path = "../../goblin-rs/src/blockcols.rs"]
mod blockcols;
/// (What codec.rs's writing asks goblin-rs's nodes.rs and shared.rs, #1283: here, none's shared.)
mod nodes {
    type Cell = (i64, i64);
    pub fn cells_of(_: &[f64; 2], _: &[(i32, i32)]) -> std::iter::Empty<Cell> { std::iter::empty() }
    pub fn fit(_: &[[f64; 2]], _: Vec<Cell>) -> (Vec<bool>, Vec<u64>) { Default::default() }
}
mod shared {
    pub fn marking() -> bool { false }
    pub fn marks(c: &[(i64, i64)]) -> Vec<bool> { vec![false; c.len()] }
}
#[path = "../../goblin-rs/src/codec.rs"]
mod codec;
#[path = "../../goblin-rs/src/geometry.rs"]
pub mod geometry;
#[path = "../../goblin-rs/src/jsmath.rs"]
pub mod jsmath;
#[path = "../../goblin-rs/src/licence.rs"]
pub mod licence;
#[path = "../../goblin-rs/src/mercator.rs"]
pub mod mercator;
#[path = "../../goblin-rs/src/square.rs"]
mod square;
mod shares;
pub mod tempspace;
mod together;
#[path = "../../goblin-rs/src/tiledec.rs"]
pub mod tiledec;
#[path = "../../goblin-rs/src/runs.rs"]
mod runs;
#[path = "../../goblin-rs/src/onefile.rs"]
mod onefile;
#[path = "../../goblin-rs/src/meta.rs"]
pub mod edited;

pub mod hidden;
mod joined;
pub mod hints;
pub mod host;
pub mod ids;
pub mod lastedit;
pub mod about;
#[cfg(not(target_arch = "wasm32"))]
pub mod cli;
#[cfg(not(target_arch = "wasm32"))]
pub mod printed;
#[cfg(not(target_arch = "wasm32"))]
pub mod prompt;
#[cfg(not(target_arch = "wasm32"))]
pub mod live;
#[cfg(target_arch = "wasm32")]
pub mod web;
mod classes;
mod columns;
mod few;
mod inhand;
mod kinds;
mod lately;
pub mod latest;
pub mod log;
mod mistakes;
mod memberat;
mod members;
mod meta;
mod named;
#[path = "../../goblin-rs/src/words.rs"]
mod words;
mod wordsearch;
mod names;
mod nearest;
pub mod outline;
pub mod places;
pub mod reach;
mod scan;
pub mod shapes;
mod table;
mod tagindex;
#[path = "../../goblin-rs/src/tagix.rs"]
#[allow(dead_code)]
mod tagix;
pub mod tagsql;
pub mod tiles;
pub mod unpack;
mod vtab;

use std::sync::atomic::Ordering::Relaxed;
use rusqlite::types::Value;

pub type Res<T> = Result<T, String>;

#[derive(Default)]
pub struct Answer {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    /// The shapes that are outlines: row, column, and whose ("r4039486").
    pub outlines: Vec<(usize, usize, String)>,
}
/// What takes a query's rows, as they come: its columns first, once SQLite has taken it (again,
/// if a statement after it has any too: instead).
pub trait Rows {
    fn columns(&mut self, columns: &[String]);
    /// False: no more are wanted.
    fn row(&mut self, r: Vec<Value>) -> bool;
}
impl Rows for Answer {
    fn columns(&mut self, columns: &[String]) {
        self.columns = columns.to_vec();
        self.rows.clear();
    }
    fn row(&mut self, r: Vec<Value>) -> bool {
        self.rows.push(r);
        true
    }
}
/// (The last: how many letters of a shape are wanted, brief().)
pub struct Sql(rusqlite::Connection, std::sync::Arc<dyn host::Host>, &'static table::Engine, std::sync::atomic::AtomicUsize);

/// Whether shapes are only handed back, but for what's asked of a hidden column instead (hidden.rs).
fn only_given(sql: &str) -> bool {
    tagsql::shapes_only_given(sql) || hidden::hidden(sql).is_some_and(|(s, _)| tagsql::shapes_only_given(&s))
}

impl Sql {
    pub fn open(host: std::sync::Arc<dyn host::Host>) -> Res<Sql> {
        Sql::open_with(host, Vec::new(), None)
    }
    /// With layers over it, of what's changed since (latest.rs), up to a time if that's known.
    pub fn open_with(host: std::sync::Arc<dyn host::Host>, layers: Vec<latest::Layer>, to: Option<String>) -> Res<Sql> {
        let db = match tempspace::vfs() {
            Some(v) => rusqlite::Connection::open_in_memory_with_flags_and_vfs(rusqlite::OpenFlags::default(), v),
            None => rusqlite::Connection::open_in_memory(),
        }.map_err(|e| e.to_string())?;
        // (In a page, what's put aside is in memory: SQLite's own most of that.)
        #[cfg(target_arch = "wasm32")]
        db.query_row(&format!("pragma hard_heap_limit = {}", tempspace::MOST), [], |_| Ok(())).map_err(|e| e.to_string())?;
        // (For the process's life: SQLite holds it by its address.)
        let engine: &'static table::Engine = Box::leak(Box::new(table::Engine::new(host.clone())));
        if !layers.is_empty() {
            latest::Late::put(engine, layers, to);
        }
        table::add(&db, engine)?;
        Ok(Sql(db, host, engine, Default::default()))
    }
    /// How many letters of a shape are wanted, where it's only handed back: a table on a terminal
    /// shows no more. 0: all of it.
    pub fn brief(&self, letters: usize) {
        self.3.store(letters, Relaxed);
    }
    /// What stops a query partway, from another thread.
    pub fn stopper(&self) -> rusqlite::InterruptHandle {
        self.0.get_interrupt_handle()
    }
    /// What's read from the network, and from the cache; None: from a disk.
    pub fn spent(&self) -> Option<crate::host::Spent> {
        let late = self.2.late.get().map(|l| l.spent()).unwrap_or_default();
        let all = self.1.spent()?;
        Some(late.into_iter().fold(all, |all, l| crate::host::Spent { bytes: all.bytes + l.bytes, requests: all.requests + l.requests, kept: all.kept + l.kept, kept_reads: all.kept_reads + l.kept_reads }))
    }
    /// A query begins: nothing's spent.
    pub fn begins(&self) {
        self.1.begins();
        if let Some(l) = self.2.late.get() {
            l.begins();
        }
    }

    /// What the last query asked of each table (whether or not it had an answer).
    pub fn asked(&self) -> Vec<log::Line> {
        self.2.log.lock().unwrap().lines.clone()
    }

    /// The huge shapes the last query read, by what became of them.
    pub fn shapes(&self) -> log::AllShapes {
        self.2.log.lock().unwrap().shapes()
    }

    /// The database as it was opened: what a query made (tables, views, triggers) dropped, and
    /// what it attached detached. (The tables of table.rs are eponymous: in no schema.)
    pub fn fresh(&self) -> Res<()> {
        let db = &self.0;
        let named = |sql: &str| -> rusqlite::Result<Vec<(String, String)>> { db.prepare(sql)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect() };
        let quoted = |n: &str| format!("\"{}\"", n.replace('"', "\"\""));
        let all = || -> rusqlite::Result<()> {
            if !db.is_autocommit() {
                db.execute_batch("rollback")?;
            }
            for (_, n) in named("select '', name from pragma_database_list where name not in ('main', 'temp')")? {
                db.execute_batch(&format!("detach {}", quoted(&n)))?;
            }
            for schema in ["temp", "main"] {
                for (t, n) in named(&format!("select type, name from {schema}.sqlite_schema where type in ('view', 'trigger', 'table') and name not like 'sqlite\\_%' escape '\\' order by type = 'table'"))? {
                    db.execute_batch(&format!("drop {t} if exists {schema}.{}", quoted(&n)))?;
                }
            }
            Ok(())
        };
        all().map_err(|e| e.to_string())
    }

    /// The rows of the SQL's one statement that has any; the others, run in their order.
    pub fn query(&self, sql: &str, params: &[(String, Value)]) -> Res<Answer> {
        let mut a = Answer::default();
        self.each(sql, params, &mut a)?;
        Ok(a)
    }
    /// query(), its rows handed over one at a time, none kept.
    pub fn each(&self, sql: &str, params: &[(String, Value)], to: &mut dyn Rows) -> Res<()> {
        self.answer(sql, params, to).map_err(|e| self.explained(sql, e))
    }
    fn answer(&self, sql: &str, params: &[(String, Value)], to: &mut dyn Rows) -> Res<()> {
        let n = tagsql::result_count(sql);
        if n > 1 {
            return Err(format!("one query at a time: this has {n} that give rows. To show them together, join them with union all (and a layer column, to tell them apart on the map)"));
        }
        self.2.starts(sql);
        // (A statement ends at a semicolon, but those inside a trigger's begin … end: not whole yet.)
        let (mut from, mut any) = (0, false);
        let ends: Vec<usize> = tagsql::tokens(sql).iter().filter(|t| t.t == tagsql::K::Op && t.s == ";").map(|t| t.end).chain([sql.len()]).collect();
        for (i, &end) in ends.iter().enumerate() {
            let one = &sql[from..end];
            if tagsql::tokens(one).iter().all(|t| t.s == ";") && (any || i + 1 < ends.len()) {
                continue;
            }
            if let Some(e) = mistakes::wrong(one, params) {
                return Err(e);
            }
            match self.one(one, params, to, any) {
                Err(e) if e == "incomplete input" && i + 1 < ends.len() => continue,
                a => a?,
            }
            (from, any) = (end, true);
        }
        if any { Ok(()) } else { Err("SQL is empty or comment only".into()) }
    }

    /// query(), but a huge shape that's only handed back is its coarse outline, and said to be;
    /// and how far one may be from its shape, in metres.
    pub fn given(&self, sql: &str, params: &[(String, Value)]) -> Res<(Answer, f64)> {
        self.2.givens.store(only_given(sql), Relaxed);
        let a = self.query(sql, params);
        self.2.givens.store(false, Relaxed);
        let mut a = a?;
        let wide = a.columns.len().max(1);
        let got = self.2.outlines_of(&a.rows.iter().flatten().collect::<Vec<_>>())?;
        for (i, osm, g) in got {
            a.rows[i / wide][i % wide] = Value::Text(g);
            a.outlines.push((i / wide, i % wide, osm));
        }
        let m = if a.outlines.is_empty() { 0.0 } else { self.2.metres() };
        Ok((a, m))
    }

    /// The whole shapes of these features, outlines in given()'s last answer: rows of id and shape.
    pub fn wholes(&self, ids: &[String]) -> Res<Answer> {
        let rows = self.2.wholes(ids)?.into_iter().map(|(id, g)| vec![Value::Text(id), Value::Text(g)]).collect();
        Ok(Answer { columns: vec!["osm".into(), "shape".into()], rows, outlines: Vec::new() })
    }

    /// One statement. (more: there's been another, so one that gives no rows says nothing.)
    fn one(&self, sql: &str, params: &[(String, Value)], to: &mut dyn Rows, more: bool) -> Res<()> {
        // (A join of pois on within() a with's shapes: one read of them all, #1533.)
        let joined = joined::joins_as_one(sql).filter(|s| self.0.prepare(s).is_ok());
        let sql = joined.as_deref().unwrap_or(sql);
        let said = tagsql::not_null_as_said(sql);
        let sql = if said != sql && self.0.prepare(&said).is_ok() { &said } else { sql };
        // (In one place or another: a read of both, not one of each.)
        let places = tagsql::places_as_one(sql);
        let sql = if places != sql && self.0.prepare(&places).is_ok() { &places } else { sql };
        let near = hidden::near_as_circle(sql, |p| params.iter().rev().find(|x| x.0 == p).is_some_and(|x| matches!(x.1, Value::Text(_) | Value::Blob(_)))).filter(|s| self.0.prepare(s).is_ok());
        let sql = near.as_deref().unwrap_or(sql);
        let both = hidden::shares_either_way(sql).filter(|s| self.0.prepare(s).is_ok());
        let sql = both.as_deref().unwrap_or(sql);
        // (An order by a rounded size, as by the size: biggest first, from pois.)
        let sized = hidden::sorted_by_size(sql).filter(|s| self.0.prepare(s).is_ok());
        let sql = sized.as_deref().unwrap_or(sql);
        // (A count of many rows, not a row at a time: but where SQLite wants to see them.)
        let sum = tagsql::count_as_sum(sql).or_else(|| tagsql::counts_by_tags(sql)).filter(|s| self.0.prepare(s).is_ok());
        if let Some(sum) = sum {
            self.2.counts.store(true, Relaxed);
            // (All of it before any's handed over: it may be asked again as it was written.)
            let mut a = Answer::default();
            let r = self.asked_as(&sum, params, &mut a, false);
            self.2.counts.store(false, Relaxed);
            match r {
                Ok(()) => {
                    to.columns(&self.0.prepare(sql).map_err(|e| e.to_string())?.column_names().into_iter().map(String::from).collect::<Vec<_>>());
                    a.rows.into_iter().all(|r| to.row(r));
                    return Ok(());
                }
                Err(e) if e != table::EACH => return Err(e),
                Err(_) => self.2.starts(sql),
            }
        }
        self.asked_as(sql, params, to, more)
    }
    fn asked_as(&self, sql: &str, params: &[(String, Value)], to: &mut dyn Rows, more: bool) -> Res<()> {
        let said = |e: rusqlite::Error| {
            if let Some(s) = tempspace::said(&e) {
                return s;
            }
            match e {
                rusqlite::Error::SqliteFailure(_, Some(m)) => m,
                rusqlite::Error::SqlInputError { msg, .. } => msg,
                e => e.to_string(),
            }
        };
        // (tags ->> 'amenity' = 'cafe' as a condition pois is handed: tagsql.rs. The first that
        // SQLite takes: _tag is pois' alone, not a subquery's of it.)
        // (_place and _reach, pois' hidden columns.)
        let [both, col] = [true, false].map(|places| tagsql::tag_eq_as_tag_is(&tagsql::tag_tests_as_tag_col(sql, places)));
        let tries = [both, col, tagsql::tag_eq_as_tag_is(sql), sql.to_string()];
        // (And simplify(shape, …) as of the hidden _shape: its columns' names as it was written.)
        let handed = tries.iter().filter_map(|s| Some((tagsql::simplify_as_handed(s)?, s))).find_map(|(to, s)| Some((self.0.prepare(&to).ok()?, Some(self.0.prepare(s).ok()?), to)));
        let as_is = || tries.iter().find_map(|s| Some((self.0.prepare(s).ok()?, None, s.clone())));
        let (mut st, named_by, asked) = match handed.or_else(as_is) {
            Some(st) => st,
            None => (self.0.prepare(sql).map_err(said)?, None, sql.to_string()),
        };
        let columns: Vec<String> = named_by.as_ref().unwrap_or(&st).column_names().into_iter().map(String::from).collect();
        self.2.keys(Vec::new());
        *self.2.near_tags.lock().unwrap() = nearest::tags_said(&asked);
        let mut ran = asked.clone();
        // (What it asks of tags and shapes, with no JSON between: hidden.rs. Its columns called as they were.)
        if let Some((sql, keys)) = hidden::hidden(&asked) {
            if let Some(quick) = self.0.prepare(&sql).ok().filter(|q| q.column_count() == columns.len()) {
                self.2.keys(keys);
                st = quick;
                ran = sql;
            }
        }
        self.2.alike.store(tagsql::rows_alike(&ran), Relaxed);
        // (An area(shape) still to be told of a shape: a whole one, then.)
        if self.2.givens.load(Relaxed) && ![&asked, &ran].into_iter().any(|s| tagsql::shapes_only_given(s)) {
            self.2.givens.store(false, Relaxed);
        }
        // (The start of each shape, if that's all that's shown, and it's nothing else's too.)
        let brief = [&asked, &ran].into_iter().any(|s| tagsql::shapes_only_given(s));
        self.2.brief.store(if brief { self.3.load(Relaxed) } else { 0 }, Relaxed);
        // (Each given a value, by name: one that has none would be null, and find nothing.)
        let named: Vec<String> = (1..=st.parameter_count()).map(|i| st.parameter_name(i).unwrap_or("?").to_string()).collect();
        if let Some(n) = named.iter().find(|n| !n.starts_with(':')) {
            return Err(format!("parameters are written :name, not {n}"));
        }
        let mut missing = Vec::new();
        for (i, n) in named.iter().enumerate() {
            match params.iter().rev().find(|(name, _)| *name == n[1..]) {
                Some((_, v)) => st.raw_bind_parameter(i + 1, v).map_err(said)?,
                None => missing.push(n.as_str()),
            }
        }
        if !missing.is_empty() {
            return Err(format!("no value for {}", missing.join(", ")));
        }
        let n = columns.len();
        if n > 0 || !more {
            to.columns(&columns);
        }
        let mut rows = st.raw_query();
        while let Some(r) = rows.next().map_err(said)? {
            if !to.row((0..n).map(|i| r.get(i)).collect::<Result<_, _>>().map_err(said)?) {
                break;
            }
        }
        Ok(())
    }
}
