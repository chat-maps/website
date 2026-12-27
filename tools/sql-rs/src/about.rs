// SPDX-License-Identifier: AGPL-3.0-only
//! What there is to ask, said in a terminal (#1216): the tables, their columns, the functions.
use crate::hints::{no_table, FUNCTIONS};
use crate::{host, Res, Sql};

/// Each table, what it's of, and what a query of it needs.
const TABLES: &[(&str, &str, &str)] = &[
    ("pois", "every feature: cafes, roads, parks, borders", "best with a tag and a place"),
    ("junctions", "where roads, paths and railways meet or end", "best with a tag and a place"),
    ("names", "features by name", "needs a name or an alias"),
    ("addresses", "house numbers", "needs a number, or a place"),
    ("crossings", "where two streets meet", "needs a street: a or b"),
    ("nearest", "the features with a tag nearest a point", "nearest('amenity=cafe', geom, how many, metres)"),
    ("meta", "the data itself: how old it is, and its build", "one row"),
];
/// What a column has, where its name doesn't say.
const COLUMNS: &[(&str, &str)] = &[
    ("osm", "its OSM id: n, w or r, and a number"),
    ("tags", "JSON: tags->>'amenity'"),
    ("popularity", "how well known it is: more is better known"),
    ("size_m2", "its area; 0 for a point"),
    ("geom", "a point, in or on it (GeoJSON)"),
    ("shape", "all of it: a point, a line or an area (GeoJSON)"),
    ("members", "a relation's, as JSON: [{\"osm\": …, \"role\": …}, …]"),
    ("parents", "the relations it's in, as JSON: [\"r123\", …]"),
    ("junctions", "its points that others share, as JSON"),
    ("edited", "when it was last edited: to the second if within 30 days of the data, else the day; null if not known"),
    ("version", "its OSM version, as of that edit"),
    ("distance", "metres"),
    ("node", "the junction's OSM id"),
    ("way", "the OSM id of a way that leaves it"),
    ("is_end", "1 where the way ends"),
    ("forward", "1 if it leaves the way the way is drawn"),
    ("bearing", "which way it leaves, in degrees from north"),
    ("alias", "any of its names"),
    ("alias_key", "the tag that's from: name, alt_name, …"),
    ("kind", "what it is: amenity=cafe"),
    ("a", "a street"),
    ("b", "the other"),
    ("osm_timestamp", "when OpenStreetMap was as it is here"),
    ("cut_made", "when the cut was made"),
];
pub const COMMANDS: &str = ".tables, .schema [table], .functions or .help";

/// (Nothing's read to say what there is.)
struct Nowhere;
impl host::Host for Nowhere {
    fn read_all(&self, _: &[host::Want]) -> Res<Vec<Vec<u8>>> {
        Err("no data".into())
    }
}
fn lined_up(rows: &[[&str; 3]]) -> String {
    let wide = |i: usize| rows.iter().map(|r| r[i].chars().count()).max().unwrap_or(0);
    let (a, b) = (wide(0), wide(1));
    rows.iter().map(|r| format!("  {}\n", format!("{:a$}  {:b$}  {}", r[0], r[1], r[2]).trim_end())).collect()
}
fn tables() -> String {
    lined_up(&TABLES.iter().map(|t| [t.0, t.1, t.2]).collect::<Vec<_>>())
}
fn functions() -> String {
    lined_up(&FUNCTIONS.iter().map(|f| [f.1, f.2, ""]).collect::<Vec<_>>()) + "And SQLite's own: https://sqlite.org/lang_corefunc.html\n"
}
fn schema(of: Option<&str>) -> Res<String> {
    if let Some(t) = of.filter(|t| !TABLES.iter().any(|x| x.0 == *t)) {
        return Err(format!("no such table: {t}. {}", no_table(t)));
    }
    let sql = Sql::open(std::sync::Arc::new(Nowhere))?;
    let mut out = String::new();
    for t in TABLES.iter().filter(|t| of.is_none_or(|o| o == t.0)) {
        let cols = sql.query(&format!("select name, type from pragma_table_info('{}')", t.0), &[])?.rows;
        let cols: Vec<[String; 2]> = cols.into_iter().map(|r| [0, 1].map(|i| match &r[i] { rusqlite::types::Value::Text(s) => s.clone(), _ => String::new() })).collect();
        let what = |c: &str| COLUMNS.iter().find(|x| x.0 == c).map_or("", |x| x.1);
        let rows: Vec<[&str; 3]> = cols.iter().map(|c| [&*c[0], &*c[1], what(&c[0])]).collect();
        out += &format!("{}{}: {} ({})\n{}", if out.is_empty() { "" } else { "\n" }, t.0, t.1, t.2, lined_up(&rows));
    }
    Ok(out)
}
/// What --help says after the options.
pub fn help() -> String {
    format!("\nTables ({COMMANDS} for more):\n{}
Examples:
  \"select osm, name from pois where tags->>'amenity' = 'cafe' and within(geom, 'Kitchener')\"
  \"select tags->>'cuisine', count(*) from pois where within(geom, 'Toronto') group by 1 order by 2 desc\"
  \"select * from names where name = 'Victoria Park'\"
", tables())
}
/// What a command says (.tables). None: it's not one.
pub fn command(s: &str) -> Option<Res<String>> {
    let s = s.trim().trim_end_matches(';');
    if !s.starts_with('.') {
        return None;
    }
    let mut words = s.split_whitespace();
    let (word, of) = (words.next().unwrap_or(""), words.next());
    Some(match word {
        ".tables" => Ok(tables()),
        ".functions" => Ok(functions()),
        ".schema" => schema(of),
        ".help" => Ok(help().trim_start().into()),
        _ => Err(format!("{word}? {COMMANDS}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn whats_said_is_of_what_there_is() {
        let names: Vec<&str> = TABLES.iter().map(|t| t.0).collect();
        let mut all = crate::hints::TABLES.to_vec();
        all.sort_unstable();
        let mut said = names.clone();
        said.sort_unstable();
        assert_eq!(said, all);
        let s = command(".schema").unwrap().unwrap();
        for (c, what) in COLUMNS {
            assert!(s.lines().any(|l| l.trim_start().starts_with(&format!("{c} ")) && l.ends_with(what)), "{c}");
        }
        assert!(command(".schema pois;").unwrap().unwrap().lines().count() > 8);
        assert!(command(".schema poi").unwrap().unwrap_err().ends_with("Did you mean pois?"));
        assert!(command(".what").unwrap().is_err() && command("select .5").is_none());
    }
    #[test]
    fn each_function_said_is_one() {
        let sql = Sql::open(std::sync::Arc::new(Nowhere)).unwrap();
        for f in FUNCTIONS {
            let a = sql.query(&format!("select 1 from pragma_function_list where name = '{}'", f.0), &[]).unwrap();
            assert!(!a.rows.is_empty(), "{}", f.0);
        }
    }
}
