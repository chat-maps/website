// SPDX-License-Identifier: AGPL-3.0-only
//! The SQL page's queries in Rust (issue 1056): pois, over a region's cut. SQLite runs the SQL;
//! table.rs is the table it reads, from the map's own files. Reads go through a Host, so that
//! the page can run it too, with its own.
#![allow(dead_code)] // (goblin-rs's files, more than a query needs.)

// (The builder's own decoder: one reader of the format in Rust.)
#[path = "../../goblin-rs/src/codec.rs"]
mod codec;
#[path = "../../goblin-rs/src/geometry.rs"]
mod geometry;
#[path = "../../goblin-rs/src/jsmath.rs"]
mod jsmath;
#[path = "../../goblin-rs/src/mercator.rs"]
mod mercator;
#[path = "../../goblin-rs/src/square.rs"]
mod square;
#[path = "../../goblin-rs/src/tiledec.rs"]
mod tiledec;

pub mod host;
pub mod ids;
#[cfg(not(target_arch = "wasm32"))]
pub mod live;
#[cfg(target_arch = "wasm32")]
pub mod web;
mod columns;
mod junctions;
mod kinds;
mod named;
mod names;
mod nearest;
mod outline;
mod places;
mod shapes;
mod table;
mod tagindex;
pub mod tagsql;
mod tiles;
mod unpack;
mod vtab;

use rusqlite::types::Value;

pub type Res<T> = Result<T, String>;

pub struct Answer {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}
pub struct Sql(rusqlite::Connection, std::sync::Arc<dyn host::Host>, &'static table::Engine);

impl Sql {
    pub fn open(host: std::sync::Arc<dyn host::Host>) -> Res<Sql> {
        let db = rusqlite::Connection::open_in_memory().map_err(|e| e.to_string())?;
        // (For the process's life: SQLite holds it by its address.)
        let engine: &'static table::Engine = Box::leak(Box::new(table::Engine::new(host.clone())));
        table::add(&db, engine)?;
        Ok(Sql(db, host, engine))
    }
    /// Bytes read from the network, and from the cache; None: from a disk.
    pub fn spent(&self) -> Option<(u64, u64)> {
        self.1.spent()
    }

    /// The rows of the SQL's one statement that has any.
    pub fn query(&self, sql: &str, params: &[(String, Value)]) -> Res<Answer> {
        if tagsql::result_count(sql) > 1 {
            return Err("one query at a time: this has more than one select".into());
        }
        self.2.starts(sql);
        let said = |e: rusqlite::Error| {
            match e {
                rusqlite::Error::SqliteFailure(_, Some(m)) => m,
                rusqlite::Error::SqlInputError { msg, .. } => msg,
                e => e.to_string(),
            }
        };
        // (tags ->> 'amenity' = 'cafe' as a condition pois is handed: tagsql.rs. The first that
        // SQLite takes: _tag is pois' alone, not a subquery's of it.)
        let col = tagsql::tag_tests_as_tag_col(sql);
        let tries = [tagsql::tag_eq_as_tag_is(&col), tagsql::tag_eq_as_tag_is(sql), sql.to_string()];
        let mut st = match tries.iter().find_map(|s| self.0.prepare(s).ok()) {
            Some(st) => st,
            None => self.0.prepare(sql).map_err(said)?,
        };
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
        let columns: Vec<String> = st.column_names().into_iter().map(String::from).collect();
        let n = columns.len();
        let mut out = Vec::new();
        let mut rows = st.raw_query();
        while let Some(r) = rows.next().map_err(said)? {
            out.push((0..n).map(|i| r.get(i)).collect::<Result<_, _>>().map_err(said)?);
        }
        Ok(Answer { columns, rows: out })
    }
}
