// SPDX-License-Identifier: AGPL-3.0-only
//! What to write instead, of an error or of a query that found nothing: the nearest name to one
//! that's no table's, column's, function's, key's or value's (#1213, #1214).
use crate::tagsql::{self, is_name, is_word, tokens, unquote, Token, K};
use crate::table::WHY;
use crate::{hidden, mistakes, Sql};

/// The functions here beside SQLite's own, how each is called, and what it gives.
pub const FUNCTIONS: &[(&str, &str, &str)] = &[
    ("within", "within(geom, place)", "whether a point is in a place: 'Kitchener', 'r2062153', a circle or a shape"),
    ("around", "around(geom, metres)", "a circle, or what's near a shape, for within()"),
    ("outline", "outline(place)", "a place's outline"),
    ("osm_id", "osm_id(place)", "a place's OSM id"),
    ("has_tag", "has_tag(tags, 'key=value')", "whether it has a tag; 'key' for any value"),
    ("intersects", "intersects(shape, place or shape)", "whether they touch"),
    ("shared_node_count", "shared_node_count(osm, osm)", "how many OSM nodes two features share"),
    ("distance", "distance(a, b)", "metres between two points or shapes"),
    ("dwithin", "dwithin(a, b, metres)", "whether they're that near"),
    ("line_length", "line_length(shape)", "a line's metres"),
    ("road_length", "road_length(collect(shape))", "the same, a divided road's two sides counted once"),
    ("area", "area(shape)", "square metres"),
    ("centroid", "centroid(shape)", "its middle, a point"),
    ("hull", "hull(shape)", "the smallest convex shape round it"),
    ("simplify", "simplify(shape, metres)", "without detail finer than that"),
    ("collect", "collect(shape)", "a group's shapes as one"),
    ("shape_type", "shape_type(shape)", "Point, LineString, Polygon, …"),
    ("osm_summary", "osm_summary(tags)", "what it is, in a word: amenity=cafe"),
];
/// The tables there are to ask, as said: crossings (named.rs) isn't, though a query of it runs.
pub const TABLES: &[&str] = &["pois", "nearest", "meta"];
const UNSAID: &[&str] = &["crossings"];
fn is_table(t: &str) -> bool {
    TABLES.contains(&t) || UNSAID.contains(&t)
}
/// Columns, and functions, by what they're called elsewhere.
const ELSEWHERE: &[(&str, &str)] = &[
    ("id", "osm"), ("osm_id", "osm"), ("latitude", "lat"), ("longitude", "lon"), ("lng", "lon"), ("long", "lon"),
    ("geometry", "geom"), ("the_geom", "geom"), ("way", "shape"),
];
const ELSEWHERE_FN: &[(&str, &str)] = &[("st_buffer", "around"), ("st_convexhull", "hull"), ("st_length", "line_length"), ("st_union", "collect"), ("st_collect", "collect"), ("st_geometrytype", "shape_type"), ("st_contains", "within")];
/// Keys often asked for that aren't kinds of thing (kinds.js's KEYS are).
const ALSO: &[&str] = &["cuisine", "opening_hours", "brand", "operator", "website", "phone", "surface", "maxspeed", "ref", "wheelchair", "wikidata", "addr:street", "addr:housenumber", "addr:city", "addr:postcode", "bicycle", "foot", "lanes", "oneway", "access", "religion", "height"];
/// Of a key with more records or values than this, its values aren't all looked through.
const LOOKED: (u64, u64) = (3_000_000, 20_000);

/// How many letters are to be put in, left out, changed, or swapped with the next, to make one
/// of the other; None: more than `most`.
fn apart(a: &str, b: &str, most: usize) -> Option<usize> {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    if a.len().abs_diff(b.len()) > most {
        return None;
    }
    let mut rows = vec![(0..=b.len()).collect::<Vec<_>>()];
    for i in 1..=a.len() {
        let mut row = vec![i];
        for j in 1..=b.len() {
            let mut n = (rows[i - 1][j] + 1).min(row[j - 1] + 1).min(rows[i - 1][j - 1] + (a[i - 1] != b[j - 1]) as usize);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                n = n.min(rows[i - 2][j - 2] + 1);
            }
            row.push(n);
        }
        rows.push(row);
    }
    Some(rows[a.len()][b.len()]).filter(|n| *n <= most)
}
/// The nearest of some names to one mistyped, the first of those as near; None: none's near.
pub fn nearest<'a>(name: &str, of: impl IntoIterator<Item = &'a str>) -> Option<&'a str> {
    let plain = |s: &str| s.trim().to_lowercase().replace([' ', '-'], "_");
    let name = plain(name);
    let most = match name.chars().count() { 0..=3 => 0, 4..=5 => 1, _ => 2 };
    of.into_iter().filter_map(|o| Some((apart(&name, &plain(o), most)?, o))).min_by_key(|n| n.0).map(|n| n.1)
}

/// What's to be said of a name that's no table's.
pub fn no_table(t: &str) -> String {
    let plural = format!("{}s", t.to_lowercase());
    match TABLES.iter().find(|x| **x == plural).copied().or_else(|| nearest(t, TABLES.iter().copied())) {
        Some(t) => format!("Did you mean {t}?"),
        None => format!("The tables are {} and {}", TABLES[..TABLES.len() - 1].join(", "), TABLES[TABLES.len() - 1]),
    }
}
/// What's to be said of a column of something that's not there: others.shape, where there's other.
fn no_source(table: &str, name: &str, all: &[(String, String)]) -> String {
    let mut names: Vec<&str> = all.iter().map(|s| &*s.0).collect();
    names.dedup();
    let said = format!("No table here is called {table}");
    // (Its own name, where it has another: pois.osm, from pois p.)
    let (mut own, table) = (all.iter().filter(|s| s.1 == table.to_lowercase()), table);
    let near = own.next().filter(|_| own.next().is_none()).map(|s| &*s.0).or_else(|| nearest(table, names.iter().copied()));
    match (near, &names[..]) {
        (Some(n), _) | (_, &[n]) => format!("{said}. Did you mean {n}.{name}?"),
        (_, []) => said,
        (_, [some @ .., last]) => format!("{said}: there's {} and {last}", some.join(", ")),
    }
}
/// An OSM id as pois' osm says it, of one written another way.
fn as_osm(s: &str) -> Option<String> {
    let l = s.trim().to_lowercase();
    let digits = l.trim_start_matches(|c: char| !c.is_ascii_digit());
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let what = l[..l.len() - digits.len()].trim_end_matches(['/', ' ', ':', '=']);
    match what {
        "" => Some(format!("'n{digits}', 'w{digits}' or 'r{digits}'")),
        "n" | "node" | "w" | "way" | "r" | "rel" | "relation" => Some(format!("'{}{digits}'", &what[..1])).filter(|o| o[1..o.len() - 1] != *s),
        _ => None,
    }
}
/// The ids a query asks osm to be that can be none's.
fn ids_not_ids(ks: &[Token]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for i in 0..ks.len() {
        let is = |j: usize, s: &str| ks.get(j).is_some_and(|k| k.s == s);
        if !is_word(ks.get(i), &["osm"]) || !(is(i + 1, "=") || is(i + 1, "==") || is_word(ks.get(i + 1), &["in"]) && is(i + 2, "(")) {
            continue;
        }
        let mut j = if is_word(ks.get(i + 1), &["in"]) { i + 3 } else { i + 2 };
        while let Some(k) = ks.get(j).filter(|k| matches!(k.t, K::Str | K::Num)) {
            let said = if k.t == K::Str { unquote(k.s) } else { k.s.to_string() };
            // (osm = 9940 || '': not all of it.)
            if ks.get(j + 1).is_none_or(|n| n.t != K::Op || n.s == "," || n.s == ")" || n.s == ";") {
                out.extend(as_osm(&said).map(|o| (k.s.to_string(), o)));
            }
            if !is(j + 1, ",") {
                break;
            }
            j += 2;
        }
    }
    out
}

impl Sql {
    fn names_of(&self, sql: &str) -> Vec<String> {
        let all = || self.0.prepare(sql)?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>();
        all().unwrap_or_default()
    }
    /// The columns of the tables a query names.
    fn columns(&self, ks: &[Token]) -> Vec<String> {
        TABLES.iter().chain(UNSAID).filter(|t| is_named(ks, t)).flat_map(|t| self.columns_of(t)).collect()
    }
    fn columns_of(&self, t: &str) -> Vec<String> {
        self.names_of(&format!("select name from pragma_table_xinfo('{t}') where hidden = 0 or name in ('shared_nodes', 'edited', 'version')"))
    }

    /// Every table's.
    pub fn column_names(&self) -> Vec<String> {
        TABLES.iter().flat_map(|t| self.columns_of(t)).collect()
    }

    /// An error, and what to write instead, if that's likely plain.
    pub(crate) fn explained(&self, sql: &str, e: String) -> String {
        let mut e = if e.contains(WHY) { e.replacen(WHY, &self.whys(sql, &e), 1).replace(WHY, "") } else { e };
        // (A join's: each of the other's, one after another.)
        if e.starts_with("over budget") && tokens(sql).iter().any(|k| is_word(Some(k), &["join"])) {
            e = e.replace("that meets that area", "near each row of the other table").replace("in that area", "near each row of the other table");
        }
        // (Of what it has, if that's what's wrong: in place of what else to add.)
        if let Some(more) = Some(&e).filter(|e| e.starts_with("over budget")).and_then(|_| mistakes::reads_all(sql)) {
            let said = [". It reads ", ". Add ", ". The tag index"].iter().filter_map(|s| e.find(s)).min().map_or(&*e, |at| &e[..at]);
            return format!("{}. {more}", said.replace("with no tag and no box, ", ""));
        }
        match self.instead(sql, &e) {
            Some(more) => format!("{e}. {more}"),
            None => e,
        }
    }
    /// Of a query over its budget: what in it looks as if it'd make it read less, but doesn't, a
    /// sentence each.
    fn whys(&self, sql: &str, e: &str) -> String {
        let mut out = String::new();
        let asked = self.asked();
        let (key, ks) = (asked.last().map_or("", |l| &l.key), tokens(sql));
        // (Of one read alone: of a join's, which it's of isn't known here.)
        if ks.iter().filter(|k| is_word(Some(k), &["from", "join"])).count() == 1 {
            let late = mistakes::checked_late(&ks, |k| key.split(" and ").any(|t| t.split('=').next() == Some(k)));
            if let Some((last, rest)) = late.split_last() {
                let (all, is) = if rest.is_empty() { (last.clone(), "is") } else { (format!("{} and {last}", rest.join(", ")), "are") };
                out += &format!(". {all} {is} only checked after reading");
            }
            if let Some((by, early)) = mistakes::sorted_late(sql, &ks).filter(|_| !e.contains("(With the limit")) {
                out += &format!(". The limit doesn't help, as it's sorted by {by} after reading");
                if early && key == "every kind" {
                    out += " (with a tag, it can stop early)";
                }
            }
        }
        out
    }
    fn instead(&self, sql: &str, e: &str) -> Option<String> {
        let mean = |s: &str| format!("Did you mean {s}?");
        if e.starts_with("over budget") {
            // (It was a read of anywhere: which that shape's are.)
            self.asked().last().filter(|l| l.table == "pois" && l.places.is_empty() && l.crossing.is_empty())?;
            return hidden::shapes_round_a_point(sql).map(|(point, shape)| format!("Or, for the shapes a point is in, write intersects({shape}, {point}), not within({point}, {shape})"));
        }
        let ks = tokens(sql);
        if let Some(col) = e.strip_prefix("no such column: ") {
            // (What it's of, p. or "p".: kept, before what's to be written.)
            let (of, name) = col.rsplit_once('.').map_or(("", col), |(t, _)| col.split_at(t.len() + 1));
            // (Of a "quoted" one SQLite says more itself.)
            if name.contains(" - ") {
                return None;
            }
            let tag = |k: &str| format!("{of}tags->>'{}'", k.replace('\'', "''"));
            let mut cols = self.columns(&ks);
            let table = of.trim_end_matches('.');
            if let Some(all) = Some(table).filter(|t| !t.is_empty()).and_then(|t| hidden::in_scope(sql, t, name)) {
                let Some((_, own)) = all.iter().find(|s| s.0 == table.to_lowercase()) else {
                    return Some(no_source(table, name, &all));
                };
                if is_table(own) {
                    cols = self.columns_of(own);
                }
                // (Another's here, and only its.)
                let has: Vec<&str> = all.iter().filter(|s| is_table(&s.1) && self.columns_of(&s.1).iter().any(|c| c.eq_ignore_ascii_case(name))).map(|s| &*s.0).collect();
                if let &[other] = &has[..] {
                    return Some(mean(&format!("{other}.{name}")));
                }
            }
            // (What was written is no better: it's a column, but not of what's read there.)
            if cols.iter().any(|c| c.eq_ignore_ascii_case(name)) {
                return None;
            }
            let has_tags = cols.iter().any(|c| c == "tags");
            let keys = if has_tags { self.keys() } else { Vec::new() };
            let l = name.to_lowercase();
            if keys.contains(&l) {
                return Some(format!("A tag is written {}", tag(&l)));
            }
            if let Some((_, c)) = ELSEWHERE.iter().find(|(o, c)| *o == l && cols.iter().any(|x| x == c)) {
                return Some(mean(&format!("{of}{c}")));
            }
            if let Some(c) = nearest(name, cols.iter().map(String::as_str)) {
                return Some(mean(&format!("{of}{c}")));
            }
            // (Of the best known: of all, there's one near any word.)
            return nearest(name, known().filter(|_| has_tags)).map(|k| mean(&tag(k)));
        }
        if let Some(t) = e.strip_prefix("no such table: ") {
            return Some(no_table(t));
        }
        let usage = |f: &str| FUNCTIONS.iter().find(|x| x.0 == f).map(|x| x.1);
        if let Some(f) = e.strip_prefix("no such function: ") {
            let l = f.to_lowercase();
            let bare = l.strip_prefix("st_").unwrap_or(&l);
            let ours = ELSEWHERE_FN.iter().find(|x| x.0 == l).map(|x| x.1).or_else(|| nearest(bare, FUNCTIONS.iter().map(|f| f.0)));
            if let Some(u) = ours.and_then(usage) {
                return Some(mean(u));
            }
            let all = self.names_of("select distinct name from pragma_function_list where name glob '[a-z]*'");
            return nearest(&l, all.iter().map(String::as_str)).map(|n| mean(&format!("{n}()")));
        }
        let f = e.strip_prefix("wrong number of arguments to function ")?.strip_suffix("()")?;
        usage(&f.to_lowercase()).map(|u| format!("It's {u}"))
    }

    /// The tags' keys, those with the most records first: all of a cut's; else those best known,
    /// unless they've been read.
    fn keys(&self) -> Vec<String> {
        if let Some(keys) = self.2.data().ok().and_then(|d| d.keys(self.1.local())) {
            let mut l: Vec<_> = keys.into_iter().map(|(k, records, _)| (std::cmp::Reverse(records), k.to_string())).collect();
            l.sort_unstable();
            return l.into_iter().map(|k| k.1).collect();
        }
        known().map(String::from).collect()
    }

    /// Of a query that found nothing: what it asks for that nothing has, and what's near it.
    /// (Nothing more is read for it, but from a disk.)
    pub fn nothing(&self, sql: &str) -> Vec<String> {
        let mut out: Vec<String> = ids_not_ids(&tokens(sql)).into_iter().map(|(was, is)| format!("osm = {was} is no id: {is}")).collect();
        let local = self.1.local();
        let Some(keys) = self.2.data().ok().and_then(|d| d.keys(local)) else { return out };
        for tag in tagsql::tags_asked(sql) {
            let (k, v) = tag.split_once('=').unwrap_or((&tag, "*"));
            let quoted = |s: &str| s.replace('\'', "''");
            let some = |k: &str, v: Option<&str>| {
                let q = v.map_or(format!("tags ->> '{}' is not null", quoted(k)), |v| format!("tags ->> '{}' = '{}'", quoted(k), quoted(v)));
                self.query(&format!("select 1 from pois where {q} limit 1"), &[]).map_or(true, |a| !a.rows.is_empty())
            };
            let said = match keys.iter().find(|x| x.0 == k) {
                None => {
                    // (Not in the index, but it may leave some out.)
                    if !local || some(k, None) {
                        continue;
                    }
                    let near = nearest(k, self.keys().iter().map(String::as_str)).map(String::from);
                    format!("nothing here has the key {k}{}", near.map_or(String::new(), |n| format!(": did you mean {n}?")))
                }
                Some(&(_, records, values)) => {
                    if !local || v == "*" || some(k, Some(v)) {
                        continue;
                    }
                    let near = if records <= LOOKED.0 && values <= LOOKED.1 {
                        let k = quoted(k);
                        let all = self.query(&format!("select tags ->> '{k}', count(*) from pois where tags ->> '{k}' is not null group by 1 order by 2 desc"), &[]);
                        let all: Vec<String> = all.map_or(Vec::new(), |a| a.rows.into_iter().filter_map(|mut r| match r.swap_remove(0) { rusqlite::types::Value::Text(s) => Some(s), _ => None }).collect());
                        nearest(v, all.iter().map(String::as_str)).map(String::from)
                    } else {
                        let l = v.to_lowercase();
                        [l.replace(' ', "_"), l].into_iter().find(|l| l != v && some(k, Some(l)))
                    };
                    format!("nothing here has {k}={v}{}", near.map_or(String::new(), |n| format!(": did you mean {n}?")))
                }
            };
            if !out.contains(&said) {
                out.push(said);
            }
        }
        out
    }
}
/// The keys best known.
fn known() -> impl Iterator<Item = &'static str> {
    crate::table::kinds().iter().chain(ALSO).copied()
}
fn is_named(ks: &[Token], t: &str) -> bool {
    ks.iter().any(|k| is_name(Some(k)) && (if k.t == K::Ident { unquote(k.s) } else { k.s.into() }).eq_ignore_ascii_case(t))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_nearest_is_a_letter_or_two_away() {
        let near = |s| nearest(s, ["amenity", "shop", "name", "ship", "fast_food"]);
        for (s, to) in [("amneity", "amenity"), ("Amenity", "amenity"), ("amenitys", "amenity"), ("shp", ""), ("shope", "shop"), ("nmae", "name"), ("Fast Food", "fast_food"), ("tourism", "")] {
            assert_eq!(near(s).unwrap_or(""), to, "{s}");
        }
    }
    #[test]
    fn an_id_written_another_way() {
        for (s, to) in [("9940", "'n9940', 'w9940' or 'r9940'"), ("R324211", "'r324211'"), ("way/12", "'w12'"), ("Relation 5", "'r5'"), ("r5", ""), ("x5", ""), ("way", ""), ("", ""), ("r5x", "")] {
            assert_eq!(as_osm(s).unwrap_or_default(), to, "{s}");
        }
        let ids = |s| ids_not_ids(&tokens(s)).into_iter().map(|i| i.0).collect::<Vec<_>>();
        assert_eq!(ids("select 1 from pois p where p.osm in ('n1', 'W2', 3) and osm = '4'"), ["'W2'", "3", "'4'"]);
        assert!(ids("select 1 from pois where osm = 'n1' or osm = :id or osm = 4 || ''").is_empty());
    }
}
