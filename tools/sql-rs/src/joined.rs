// SPDX-License-Identifier: AGPL-3.0-only
//! A join of pois on within() as one read (#1533): SQL in, SQL out, the same rows.
//!   with c as (…) select … from c u join pois p on <p's own> and within(p.geom, u.shape) …
//! as
//!   with c as materialized (…), _in_c as materialized (select <p's columns> from pois p
//!     where <p's own> and within(p.geom, (select collect(shape) from c)))
//!   select … from c u join _in_c p on within(p.geom, u.shape) …
//! SQLite hands pois one of c's rows at a time, so each is a read of its own, one after another;
//! this way it's one read of them all, and each row's matched in memory. Only that: anything
//! else, or anything it isn't sure of, is left as it is.
use crate::tagsql::{is_name, is_word, tokens, unquote, Token, K};

/// What ends an on: the next join, clause, or the end of its select.
const ENDS: &[&str] = &["join", "inner", "left", "right", "full", "cross", "natural", "where", "group", "order", "limit", "having", "window", "union", "except", "intersect", "returning"];

fn is(k: Option<&Token>, s: &str) -> bool {
    k.is_some_and(|k| k.s == s)
}
fn opens(k: &Token) -> bool {
    k.s == "(" || is_word(Some(k), &["case"])
}
fn shuts(k: &Token) -> bool {
    k.s == ")" || is_word(Some(k), &["end"])
}
/// A name as SQLite compares it: unquoted, in lower case.
fn bare(k: &Token) -> String {
    if k.t == K::Ident { unquote(k.s) } else { k.s.to_string() }.to_lowercase()
}
/// Where the bracket that opens at i shuts.
fn shut(ks: &[Token], i: usize) -> Option<usize> {
    let mut d = 0;
    for (j, k) in ks.iter().enumerate().skip(i) {
        d += opens(k) as i32 - shuts(k) as i32;
        if d == 0 {
            return Some(j);
        }
    }
    None
}

struct Cte {
    name: String,
    /// Its as's token, and whether it says materialized (or not materialized) already.
    at_as: usize,
    said: bool,
}

/// The with's tables, and where its select starts. None: no with, or one it doesn't follow.
fn ctes(ks: &[Token]) -> Option<(Vec<Cte>, usize)> {
    if !is_word(ks.first(), &["with"]) || is_word(ks.get(1), &["recursive"]) {
        return None;
    }
    let (mut out, mut i) = (Vec::new(), 1);
    loop {
        if !is_name(ks.get(i)) {
            return None;
        }
        let name = bare(&ks[i]);
        i += 1;
        if is(ks.get(i), "(") {
            i = shut(ks, i)? + 1;
        }
        if !is_word(ks.get(i), &["as"]) {
            return None;
        }
        let at_as = i;
        i += 1;
        let said = is_word(ks.get(i), &["materialized", "not"]);
        if is_word(ks.get(i), &["not"]) {
            i += 1;
        }
        if is_word(ks.get(i), &["materialized"]) {
            i += 1;
        }
        if !is(ks.get(i), "(") {
            return None;
        }
        i = shut(ks, i)? + 1;
        out.push(Cte { name, at_as, said });
        if !is(ks.get(i), ",") {
            return Some((out, i));
        }
        i += 1;
    }
}

/// The join of pois on within() as one read, or None: not one of those, or not sure.
pub fn joins_as_one(sql: &str) -> Option<String> {
    let ks = tokens(sql);
    let (ctes, main) = ctes(&ks)?;
    let body = &ks[main..];
    // (A limit may end it before all of c's rows are read: then one read of them all may be more.)
    let has = |ws: &[&str]| body.iter().any(|k| is_word(Some(k), ws));
    if has(&["exists"]) || has(&["limit"]) && !has(&["order", "group", "count", "sum", "avg", "min", "max", "total", "group_concat"]) {
        return None;
    }
    // Its select's depth, at each token.
    let mut depth = vec![0i32; body.len()];
    let mut d = 0;
    for (i, k) in body.iter().enumerate() {
        if shuts(k) {
            d -= 1;
        }
        depth[i] = d;
        if opens(k) {
            d += 1;
        }
    }
    // join pois [as] p on …, in the select itself (not a bracket of it).
    let j = (0..body.len()).find(|&i| depth[i] == 0 && is_word(body.get(i), &["join"]) && is_word(body.get(i + 1), &["pois"]))?;
    let mut a = j + 2;
    a += is_word(body.get(a), &["as"]) as usize;
    if !is_name(body.get(a)) || is_word(body.get(a), &["on", "using"]) {
        return None;
    }
    let p = bare(&body[a]);
    let on = a + 1;
    if !is_word(body.get(on), &["on"]) {
        return None;
    }
    let mut end = on + 1;
    while end < body.len() && !(depth[end] == 0 && (is_word(body.get(end), ENDS) || body[end].s == "," || body[end].s == ";")) && depth[end] >= 0 {
        end += 1;
    }
    // Its and's parts: no or among them.
    let mut parts = Vec::new();
    let mut from = on + 1;
    for i in on + 1..=end {
        if i == end || depth[i] == 0 && is_word(body.get(i), &["and"]) {
            parts.push((from, i));
            from = i + 1;
        } else if depth[i] == 0 && is_word(body.get(i), &["or", "between"]) {
            return None;
        }
    }
    // within ( p . geom , u . col ): u one of the with's, by its name or an alias.
    let within = |x: usize, y: usize| -> Option<(String, String)> {
        let t = &body[x..y];
        let ok = t.len() == 10 && is_word(t.first(), &["within"]) && t[1].s == "(" && bare(&t[2]) == p && t[3].s == "." && is_word(t.get(4), &["geom"]) && t[5].s == "," && is_name(t.get(6)) && t[7].s == "." && is_name(t.get(8)) && t[9].s == ")";
        ok.then(|| (bare(&t[6]), t[8].s.to_string()))
    };
    let mut found = None;
    for (n, &(x, y)) in parts.iter().enumerate() {
        if let Some(w) = within(x, y) {
            if found.is_some() {
                return None;
            }
            found = Some((n, w));
        }
    }
    let (n, (u, col)) = found?;
    if u == p {
        return None;
    }
    // u: a with's table, in the select's from as itself or [as] u.
    let named = |i: usize| -> Option<String> {
        let before = i.checked_sub(1).map(|h| &body[h]);
        if depth[i] != 0 || !is_name(body.get(i)) || !before.is_some_and(|b| b.s == "," || is_word(Some(b), &["from", "join"])) {
            return None;
        }
        let next = body.get(i + 1);
        let alias = if is_word(next, &["as"]) { body.get(i + 2) } else { next.filter(|k| is_name(Some(k)) && !is_word(Some(k), ENDS) && !is_word(Some(k), &["on", "using", "outer", "indexed", "not"])) };
        Some(alias.map_or_else(|| bare(&body[i]), bare))
    };
    let cte = ctes.iter().find(|c| (0..body.len()).any(|i| is_name(body.get(i)) && bare(&body[i]) == c.name && named(i).as_deref() == Some(u.as_str())))?;
    if cte.said {
        return None;
    }
    // The rest of the on: of p alone.
    for (m, &(x, y)) in parts.iter().enumerate() {
        if m == n {
            continue;
        }
        for i in x..y {
            if is(body.get(i + 1), ".") && is_name(body.get(i)) && bare(&body[i]) != p {
                return None;
            }
        }
    }
    // p's columns, as the whole select asks for them: p.* can't be.
    let mut cols: Vec<String> = vec!["geom".into()];
    for i in 0..body.len() {
        if is_name(body.get(i)) && bare(&body[i]) == p && is(body.get(i + 1), ".") {
            let k = body.get(i + 2)?;
            if !is_name(Some(k)) {
                return None;
            }
            let c = bare(k);
            if !cols.contains(&c) {
                cols.push(c);
            }
        }
    }
    let rest: Vec<&str> = parts.iter().enumerate().filter(|(m, _)| *m != n).map(|(_, &(x, y))| &sql[body[x].at..body[y - 1].end]).collect();
    let name = format!("_in_{}", cte.name.replace(|c: char| !c.is_ascii_alphanumeric() && c != '_', "_"));
    if ctes.iter().any(|c| c.name == name) {
        return None;
    }
    let alias = body[a].s;
    let mut wheres = rest.iter().map(|s| format!("({s})")).collect::<Vec<_>>();
    wheres.push(format!("within({alias}.geom, (select collect({col}) from {}))", ks_name(&ks, cte)));
    let cte_sql = format!(", {name} as materialized (select {} from pois {alias} where {})", cols.iter().map(|c| format!("{alias}.{c}")).collect::<Vec<_>>().join(", "), wheres.join(" and "));
    let on_sql = format!("within({alias}.geom, {})", &sql[body[parts[n].0 + 6].at..body[parts[n].1 - 2].end]);
    // (Put together: materialized after c's as; the new table after the with's last; pois p on … as it.)
    let mut out = String::new();
    out += &sql[..ks[cte.at_as].end];
    out += " materialized";
    out += &sql[ks[cte.at_as].end..ks[main - 1].end];
    out += &cte_sql;
    out += &sql[ks[main - 1].end..body[j + 1].at];
    out += &name;
    out += &sql[body[j + 1].end..body[on].end];
    out += " ";
    out += &on_sql;
    out += &sql[body[end - 1].end..];
    Some(out)
}
/// A with's table's name as the query says it.
fn ks_name<'a>(ks: &[Token<'a>], c: &Cte) -> &'a str {
    let mut i = c.at_as - 1;
    if is(ks.get(i), ")") {
        let mut d = 0;
        while i > 0 {
            d += shuts(&ks[i]) as i32 - opens(&ks[i]) as i32;
            if d == 0 {
                break;
            }
            i -= 1;
        }
        i -= 1;
    }
    ks[i].s
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNIS: &str = "with unis as (select name, osm, shape from pois where tags ->> 'amenity' = 'university' order by popularity desc limit 50) ";

    #[test]
    fn a_join_on_within_a_withs_shapes_is_one_read() {
        let sql = format!("{UNIS}select u.name, count(p.osm), group_concat(p.name) from unis u left join pois p on p.tags ->> 'amenity' = 'parking' and within(p.geom, u.shape) group by u.osm order by 2 desc");
        assert_eq!(
            joins_as_one(&sql).unwrap(),
            "with unis as materialized (select name, osm, shape from pois where tags ->> 'amenity' = 'university' order by popularity desc limit 50), _in_unis as materialized (select p.geom, p.osm, p.name, p.tags from pois p where (p.tags ->> 'amenity' = 'parking') and within(p.geom, (select collect(shape) from unis))) select u.name, count(p.osm), group_concat(p.name) from unis u left join _in_unis p on within(p.geom, u.shape) group by u.osm order by 2 desc"
        );
        // (within() first; an inner join; the with's own name, no alias.)
        let sql = format!("{UNIS}select unis.name, p.name from unis join pois as p on within(p.geom, unis.shape) and p.tags ->> 'amenity' = 'parking'");
        assert_eq!(
            joins_as_one(&sql).unwrap(),
            "with unis as materialized (select name, osm, shape from pois where tags ->> 'amenity' = 'university' order by popularity desc limit 50), _in_unis as materialized (select p.geom, p.name, p.tags from pois p where (p.tags ->> 'amenity' = 'parking') and within(p.geom, (select collect(shape) from unis))) select unis.name, p.name from unis join _in_unis as p on within(p.geom, unis.shape)"
        );
    }

    #[test]
    fn anything_else_is_left_as_it_is() {
        for tail in [
            // (No within(); an or; the on asks of u besides; p.*; a limit that may stop it.)
            "select u.name, p.name from unis u join pois p on p.tags ->> 'amenity' = 'parking'",
            "select u.name, p.name from unis u join pois p on p.tags ->> 'amenity' = 'parking' or within(p.geom, u.shape)",
            "select u.name, p.name from unis u join pois p on p.name = u.name and within(p.geom, u.shape)",
            "select u.name, p.* from unis u join pois p on within(p.geom, u.shape)",
            "select u.name, p.name from unis u join pois p on within(p.geom, u.shape) limit 5",
            // (u not a with's: pois itself, read a row at a time as ever.)
            "select u.name, p.name from pois u join pois p on within(p.geom, u.shape) where u.osm = 'r1'",
            // (Two within()s.)
            "select u.name, p.name from unis u join pois p on within(p.geom, u.shape) and within(p.geom, u.shape)",
        ] {
            assert_eq!(joins_as_one(&format!("{UNIS}{tail}")), None, "{tail}");
        }
        assert_eq!(joins_as_one("select name from pois p join pois q on within(p.geom, q.shape)"), None);
        assert_eq!(joins_as_one("with unis as not materialized (select shape from pois) select p.name from unis u join pois p on within(p.geom, u.shape)"), None);
    }
}
