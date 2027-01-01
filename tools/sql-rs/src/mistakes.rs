// SPDX-License-Identifier: AGPL-3.0-only
//! What a query says that SQLite takes, but that can't be what's meant (#1392): an error, and what to
//! write instead. And what's fair to ask but easily misread: a note beside its answer.
use crate::hidden::{Query, BEFORE};
use crate::tagsql::{self, is_word, unquote, Token, K};
use crate::Sql;
use rusqlite::types::Value;

const ORDER: &[&str] = &["<", ">", "<=", ">="];
const EQUAL: &[&str] = &["=", "==", "!=", "<>"];
/// What binds tighter than a comparison: a side with one isn't just what's beside the comparison.
const TIGHTER: &[&str] = &["+", "-", "*", "/", "%", "||", "&", "|", "<<", ">>", "~", "->", "->>", "."];
/// Functions of a shape that are 0 of a point, and so of any geom.
const OF_SHAPES: &[&str] = &["area", "line_length"];

fn op_of(k: Option<&Token>, ops: &[&str]) -> bool {
    k.is_some_and(|k| k.t == K::Op && ops.contains(&k.s))
}
/// Whether a bracket is a call's: length(…).
fn is_call(ks: &[Token], i: usize) -> bool {
    op_of(ks.get(i), &["("]) && i > 0 && (ks[i - 1].t == K::Ident || ks[i - 1].t == K::Word && !is_word(ks.get(i - 1), BEFORE))
}
/// A number, or a parameter that is one: where it ends.
fn number(ks: &[Token], i: usize, params: &[(String, Value)]) -> Option<usize> {
    let j = i + op_of(ks.get(i), &["-", "+"]) as usize;
    let k = ks.get(j)?;
    let is = match k.t {
        K::Num => true,
        K::Param => params.iter().rev().find(|p| Some(&*p.0) == k.s.strip_prefix(':')).is_some_and(|p| matches!(p.1, Value::Integer(_) | Value::Real(_))),
        _ => false,
    };
    // (50 || '': text.)
    (is && !op_of(ks.get(j + 1), &["||"])).then_some(j + 1)
}

/// What's wrong in it, and what to write instead.
pub fn wrong(sql: &str, params: &[(String, Value)]) -> Option<String> {
    let q = Query::of(sql)?;
    let ks = &q.ks;
    let text = |a: usize, b: usize| &sql[ks[a].at..ks[b - 1].end];
    for i in 0..ks.len() {
        // area(geom)
        if is_word(ks.get(i), OF_SHAPES) && op_of(ks.get(i + 1), &["("]) {
            let col = if op_of(ks.get(i + 3), &["."]) { i + 4 } else { i + 2 };
            if is_word(ks.get(col), &["geom"]) && op_of(ks.get(col + 1), &[")"]) && q.is_ours(i + 2, col) {
                let of = if col > i + 2 { format!("{}.", ks[i + 2].s) } else { String::new() };
                return Some(format!("{} is always 0: geom is a point. Write {}({of}shape)", text(i, col + 2), ks[i].s));
            }
        }
        if is_call(ks, i) {
            continue;
        }
        // (A bracketed one is met at its bracket.)
        let Some(v) = tagsql::tag_value(ks, i).filter(|v| q.has_text_tags(v.from, v.to)) else { continue };
        // tags ->> 'amenity=parking': a key called that, which nothing has. (OSM has a few keys with
        // an = in them, all mistakes.)
        if let Some((k, val)) = v.key.as_deref().and_then(|k| k.split_once('=')).filter(|(k, val)| !k.is_empty() && !val.is_empty() && !k.contains([' ', '=']) && !val.contains('=')) {
            let col = &sql[ks[v.from].at..ks[v.to].end];
            let quote = |s: &str| format!("'{}'", s.replace('\'', "''"));
            return Some(format!("{} is the value of a key called {}, which nothing has. Write {col} ->> {} = {}", text(i, v.end), quote(&format!("{k}={val}")), quote(k), quote(val)));
        }
        let before = i.checked_sub(1).map(|p| &ks[p]);
        if op_of(before, TIGHTER) || op_of(before, &["("]) && op_of(ks.get(v.end), &[")"]) {
            continue;
        }
        let tag = text(i, v.end);
        let as_number = format!("cast({tag} as real)");
        // (As text, how a number or a parameter is written.)
        let as_text = |a: usize, b: usize| if ks[b - 1].t == K::Param { format!("cast({} as text)", text(a, b)) } else { format!("'{}'", text(a, b)) };
        let said = |write: String| Some(format!("{tag} is text. To compare against a number, use {write}"));
        // 50 < tags ->> 'maxspeed'
        if i >= 2 && !op_of(ks.get(v.end), TIGHTER) && op_of(before, &[ORDER, EQUAL].concat()) {
            if number(ks, i - 2, params) == Some(i - 1) && !(i >= 3 && op_of(ks.get(i - 3), &["||"])) {
                let from = i - 2;
                return said(if op_of(before, ORDER) { format!("{} {} {as_number}", text(from, i - 1), ks[i - 1].s) } else { format!("{} {} {tag}", as_text(from, i - 1), ks[i - 1].s) });
            }
        }
        let not = is_word(ks.get(v.end), &["not"]) as usize;
        let at = v.end + not;
        if op_of(ks.get(at), ORDER) {
            if let Some(end) = number(ks, at + 1, params) {
                return said(format!("{as_number} {}", text(at, end)));
            }
        } else if op_of(ks.get(at), EQUAL) || is_word(ks.get(at), &["is"]) {
            let from = at + 1 + is_word(ks.get(at + 1), &["not"]) as usize;
            if let Some(end) = number(ks, from, params) {
                // (40 + 10: no one text.)
                return said(if op_of(ks.get(end), TIGHTER) { format!("{as_number} {}", text(at, end)) } else { format!("{tag} {} {}", text(at, from), as_text(from, end)) });
            }
        } else if is_word(ks.get(at), &["between"]) {
            if let Some(end) = number(ks, at + 1, params) {
                let end = number(ks, end + 1, params).filter(|_| is_word(ks.get(end), &["and"])).unwrap_or(end);
                return said(format!("{as_number} {}", text(v.end, end)));
            }
        } else if is_word(ks.get(at), &["in"]) && op_of(ks.get(at + 1), &["("]) {
            let (mut all, mut j) = (Vec::new(), at + 2);
            while let Some(end) = number(ks, j, params) {
                all.push(as_text(j, end));
                j = end + 1;
                if op_of(ks.get(end), &[")"]) {
                    return said(format!("{tag} {} ({})", text(v.end, at + 1), all.join(", ")));
                }
                if !op_of(ks.get(end), &[","]) {
                    break;
                }
            }
        }
    }
    None
}

/// Where a text compared with a tag as JSON starts, tags -> 'amenity' = 'cafe': it's never that, as
/// a tag's JSON is in quotes, "cafe". What to write instead, each.
fn as_json(sql: &str, q: &Query) -> Vec<String> {
    let ks = &q.ks;
    (1..ks.len()).filter(|&i| op_of(ks.get(i), &["->"]) && ks.get(i + 1).is_some_and(|k| k.t == K::Str)).filter_map(|i| {
        let from = if i >= 3 && op_of(ks.get(i - 2), &["."]) { i - 3 } else { i - 1 };
        if !is_word(ks.get(i - 1), &["tags"]) || !q.has_text_tags(from, i - 1) {
            return None;
        }
        let at = i + 2 + is_word(ks.get(i + 2), &["not"]) as usize;
        let to = if op_of(ks.get(at), EQUAL) || is_word(ks.get(at), &["like"]) { at + 1 } else if is_word(ks.get(at), &["in"]) && op_of(ks.get(at + 1), &["("]) { at + 2 } else { return None };
        let said = ks.get(to).filter(|k| k.t == K::Str && !op_of(ks.get(to + 1), TIGHTER))?.s;
        // (One written as JSON is, or a like that a quote fits.)
        if unquote(said).starts_with('"') || is_word(ks.get(at), &["like"]) && unquote(said).starts_with(['%', '_']) {
            return None;
        }
        let (tags, key) = (&sql[ks[from].at..ks[i - 1].end], ks[i + 1].s);
        Some(format!("`{tags}->{key}` is JSON, with quotes in it, so it never matches {said} -- use `{tags}->>{key}`"))
    }).collect()
}
/// Of a query over its budget: what in it was meant to make it read less, but doesn't, and what to
/// write instead (#1393).
pub fn reads_all(sql: &str) -> Option<String> {
    let q = Query::of(sql)?;
    let ks = &q.ks;
    if let Some(s) = as_json(sql, &q).into_iter().next() {
        return Some(s);
    }
    let calls = |i: usize, f: &str| is_word(ks.get(i), &[f]) && op_of(ks.get(i + 1), &["("]);
    // (A column, geom or p.geom: where it ends.)
    let col = |i: usize, c: &str| { let to = if op_of(ks.get(i + 1), &["."]) { i + 2 } else { i }; (is_word(ks.get(to), &[c]) && q.is_ours(i, to)).then_some(to + 1) };
    let shut = |i: usize| { let mut d = 0; (i..ks.len()).find(|&j| { d += op_of(ks.get(j), &["("]) as i32 - op_of(ks.get(j), &[")"]) as i32; d == 0 }) };
    let placed = (0..ks.len()).any(|i| calls(i, "within") && col(i + 2, "geom").is_some() || calls(i, "intersects"));
    if placed {
        return None;
    }
    // within(shape, 'Kitchener')
    for i in (0..ks.len()).filter(|&i| calls(i, "within")) {
        if let (Some(to), Some(end)) = (col(i + 2, "shape"), shut(i + 1)) {
            let of = &sql[ks[i + 2].at..ks[to - 1].at];
            let place = &sql[ks[to - 1].end..ks[end].end];
            return Some(format!("within() takes a point, not a shape -- use `within({of}geom{place}` for what's in it, or `intersects({of}shape{place}` for what's partly in it too"));
        }
    }
    // order by distance(geom, …) limit 5; or by what it's called: distance(geom, …) as d
    let by = (1..ks.len()).find(|&i| is_word(ks.get(i), &["by"]) && is_word(ks.get(i - 1), &["order"]))? + 1;
    let at = if calls(by, "distance") { by } else {
        let name = ks.get(by).filter(|k| k.t == K::Word)?.s;
        (0..by).find(|&i| calls(i, "distance") && shut(i + 1).is_some_and(|e| { let e = e + 1 + is_word(ks.get(e + 1), &["as"]) as usize; ks.get(e).is_some_and(|k| k.t == K::Word && k.s.eq_ignore_ascii_case(name)) }))?
    };
    let end = shut(at + 1)?;
    let after = if at == by { end + 1 } else { by + 1 };
    if is_word(ks.get(after), &["desc"]) {
        return None;
    }
    let limit = (after..ks.len()).find(|&i| is_word(ks.get(i), &["limit"]))? + 1;
    let n = ks.get(limit).filter(|k| k.t == K::Num || k.t == K::Param)?.s;
    // (The point it's from: whichever isn't the column.)
    let own = |i: usize| col(i, "geom").or_else(|| col(i, "shape"));
    let point = match own(at + 2) {
        Some(c) if op_of(ks.get(c), &[","]) => &sql[ks.get(c + 1)?.at..ks[end - 1].end],
        _ => {
            let c = (at + 2..end).rev().find(|&i| op_of(ks.get(i), &[","]) && own(i + 1) == Some(end))?;
            &sql[ks[at + 2].at..ks[c - 1].end]
        }
    };
    let tag = tagsql::tags_asked(sql).into_iter().next().map(|t| t.trim_end_matches("=*").replace('\'', "''")).unwrap_or("amenity=cafe".into());
    let point = if point.chars().count() > 70 { "…" } else { point };
    Some(format!("Ordering by distance reads every row first. The nearest() table doesn't -- use `select name, distance from nearest('{tag}', {point}, {n})`"))
}

/// What a where tests of each row once it's read, as said to one who's over the budget: a tag's key, a
/// size, a name with no start. (asked: whether a key's what it's read by.)
pub fn checked_late(ks: &[Token], asked: impl Fn(&str) -> bool) -> Vec<String> {
    let within = tagsql::clauses(ks);
    let mut out: Vec<String> = Vec::new();
    for i in (0..ks.len()).filter(|&i| within[i]) {
        let said = if let Some(key) = tagsql::tag_value(ks, i).and_then(|v| v.key) {
            (!asked(&key)).then_some(key)
        } else if is_word(ks.get(i), &["area", "line_length"]) && op_of(ks.get(i + 1), &["("]) && is_word(ks.get(i + 2), &["shape"]) {
            Some(format!("{}(shape)", ks[i].s))
        } else if is_word(ks.get(i), &["name"]) && is_word(ks.get(i + 1), &["like", "not"]) {
            Some("name".into())
        } else {
            None
        };
        out.extend(said.filter(|s| !out.contains(s)));
    }
    out.truncate(3);
    out
}
/// What an order by with a limit after it sorts by; and whether it's one that a read by a tag may be in.
pub fn sorted_late(sql: &str, ks: &[Token]) -> Option<(String, bool)> {
    let by = (1..ks.len()).find(|&i| is_word(ks.get(i), &["by"]) && is_word(ks.get(i - 1), &["order"]))? + 1;
    let limit = (by..ks.len()).find(|&i| is_word(ks.get(i), &["limit"]))?;
    let last = limit.checked_sub(1).filter(|&l| l >= by)?;
    let desc = is_word(ks.get(last), &["desc"]);
    let end = if desc || is_word(ks.get(last), &["asc"]) { last.checked_sub(1).filter(|&l| l >= by)? } else { last };
    let said = &sql[ks[by].at..ks[end].end];
    let early = desc && ["popularity", "edited", "area(shape)", "line_length(shape)"].contains(&&*said.to_lowercase());
    (said.len() <= 40).then(|| (said.to_string(), early))
}
/// What its answer leaves out, or didn't find, that may surprise. (none: it found nothing.) It's said
/// of the query alone: nothing is read for it, or counted.
pub fn notes(sql: &str, none: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let Some(q) = Query::of(sql) else { return out };
    let ks = &q.ks;
    let within = tagsql::clauses(ks);
    let values: Vec<(usize, tagsql::Value)> = (0..ks.len()).filter_map(|i| Some((i, tagsql::tag_value(ks, i)?))).collect();
    let mut say = |s: String| if !out.contains(&s) { out.push(s) };
    for (i, v) in values.iter().filter(|(i, v)| within[*i] && !is_call(ks, *i) && q.has_text_tags(v.from, v.to)) {
        let (Some(key), before) = (&v.key, i.checked_sub(1).map(|p| &ks[p])) else { continue };
        let not = is_word(ks.get(v.end), &["not"]) as usize;
        let differs = op_of(ks.get(v.end), &["!=", "<>"]) || not == 1 && is_word(ks.get(v.end + 1), &["in", "like"]);
        // (Asked for besides, or known to be there: they've thought of it.)
        let known = values.iter().any(|(_, o)| o.key.as_ref() == Some(key) && (is_word(ks.get(o.end), &["is", "notnull", "isnull"]) || op_of(ks.get(o.end), &["=", "=="]) || is_word(ks.get(o.end), &["in"])));
        if !differs || known || op_of(before, TIGHTER) || op_of(before, &["("]) && op_of(ks.get(v.end), &[")"]) {
            continue;
        }
        let tag = &sql[ks[*i].at..ks[v.end - 1].end];
        // (is not takes a missing one for another. Else in brackets: an or by itself would undo the ands beside it.)
        let value = ks.get(v.end + 1).filter(|k| not == 0 && k.t == K::Str && !op_of(ks.get(v.end + 2), TIGHTER));
        let keep = value.map_or(format!("({tag} … or {tag} is null)"), |k| format!("{tag} is not {}", k.s));
        say(format!("NULL values are dropped; prefer `{keep}` to keep unknown values"));
    }
    as_json(sql, &q).into_iter().for_each(&mut say);
    // name = 'tim hortons'
    for i in (0..ks.len()).filter(|_| none) {
        if !is_word(ks.get(i), &["name"]) || !within[i] || !op_of(ks.get(i + 1), &["=", "=="]) || ks.get(i + 2).is_none_or(|k| k.t != K::Str) || op_of(ks.get(i + 3), TIGHTER) {
            continue;
        }
        let said = unquote(ks[i + 2].s);
        // (With a capital, it's likely as it's written. And like's own signs aren't themselves in it.)
        if !said.chars().any(char::is_uppercase) && said.chars().any(char::is_alphabetic) && !said.contains(['%', '_']) {
            say(format!("`name = {0}` is case sensitive -- use `name like {0}` to ignore case", ks[i + 2].s));
        }
    }
    out
}

impl Sql {
    /// Beside a query's answer: what may surprise in it. (none: it found nothing.)
    pub fn notes(&self, sql: &str, none: bool) -> Vec<String> {
        notes(sql, none)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(sql: &str) -> Option<String> {
        let params = [("n".to_string(), Value::Integer(40)), ("s".to_string(), Value::Text("40".into()))];
        wrong(sql, &params).map(|w| w.split_once(" use ").or(w.split_once("Write ")).unwrap().1.to_string())
    }

    #[test]
    fn a_tag_beside_a_number_is_an_error() {
        for (cond, want) in [
            ("tags ->> 'maxspeed' > 50", "cast(tags ->> 'maxspeed' as real) > 50"),
            ("lat > 1 and p.tags->>'maxspeed' <= -5.5", "cast(p.tags->>'maxspeed' as real) <= -5.5"),
            ("json_extract(tags, '$.maxspeed') >= 50", "cast(json_extract(tags, '$.maxspeed') as real) >= 50"),
            ("(tags->>'maxspeed') > 50", "cast((tags->>'maxspeed') as real) > 50"),
            ("not tags->>'maxspeed' > 50", "cast(tags->>'maxspeed' as real) > 50"),
            ("50 < tags->>'maxspeed'", "50 < cast(tags->>'maxspeed' as real)"),
            ("2 = tags->>'lanes'", "'2' = tags->>'lanes'"),
            ("tags->>'lanes' = 2", "tags->>'lanes' = '2'"),
            ("tags->>'lanes' is not 2", "tags->>'lanes' is not '2'"),
            ("tags->>'lanes' != 2", "tags->>'lanes' != '2'"),
            ("tags->>'lanes' in (2, 3)", "tags->>'lanes' in ('2', '3')"),
            ("tags->>'lanes' not in (2)", "tags->>'lanes' not in ('2')"),
            ("tags->>'lanes' between 2 and 4", "cast(tags->>'lanes' as real) between 2 and 4"),
            ("tags->>'lanes' > :n", "cast(tags->>'lanes' as real) > :n"),
            ("tags->>'lanes' = :n", "tags->>'lanes' = cast(:n as text)"),
        ] {
            assert_eq!(write(&format!("select 1 from pois p where {cond}")).as_deref(), Some(want), "{cond}");
        }
        assert_eq!(write("with r as (select osm, tags from pois) select 1 from r where tags->>'lanes' > 2").as_deref(), Some("cast(tags->>'lanes' as real) > 2"));
        assert_eq!(write("select sum(tags->>'lanes' > 2) from pois").as_deref(), Some("cast(tags->>'lanes' as real) > 2"));
    }
    #[test]
    fn what_doesnt_make_it_read_less() {
        let of = |s: &str| reads_all(&format!("select name from pois {s}")).map(|s| s.rsplit_once(" -- use ").unwrap().1.trim_matches('`').to_string());
        for (sql, want) in [
            ("where tags->'amenity' = 'cafe'", "tags->>'amenity'"),
            ("p where p.tags -> 'amenity' in ('cafe', 'bar')", "p.tags->>'amenity'"),
            ("where within(shape, 'Kitchener')", "within(geom, 'Kitchener')` for what's in it, or `intersects(shape, 'Kitchener')` for what's partly in it too"),
            ("p where tags->>'shop' = 'x' and within(p.shape, around(:at, 50))", "within(p.geom, around(:at, 50))` for what's in it, or `intersects(p.shape, around(:at, 50))` for what's partly in it too"),
            ("order by distance(geom, :at) limit 5", "select name, distance from nearest('amenity=cafe', :at, 5)"),
            ("p where tags->>'shop' = 'books' order by distance(:at, p.geom) limit :n", "select name, distance from nearest('shop=books', :at, :n)"),
            // (Nothing better to say.)
            ("where tags->>'amenity' = 'cafe'", ""),
            ("where tags->'amenity' = '\"cafe\"'", ""),
            ("where tags->'amenity' like '%cafe%'", ""),
            ("where tags->'amenity'->>'x' = 'cafe'", ""),
            ("where within(geom, 'Kitchener') order by distance(geom, :at) limit 5", ""),
            ("order by distance(geom, :at) desc limit 5", ""),
            ("order by distance(geom, :at)", ""),
            ("order by name limit 5", ""),
        ] {
            assert_eq!(of(sql).unwrap_or_default(), want, "{sql}");
        }
        assert!(reads_all("select name, distance(shape, :at) as d from pois order by d limit 3").unwrap().ends_with("nearest('amenity=cafe', :at, 3)`"));
        assert_eq!(notes("select 1 from pois where tags->'amenity' = 'cafe' and within(geom, 'Kitchener')", true), ["`tags->'amenity'` is JSON, with quotes in it, so it never matches 'cafe' -- use `tags->>'amenity'`"]);
    }
    #[test]
    fn what_may_be_meant_is_not() {
        for sql in [
            "select 1 from pois where cast(tags->>'maxspeed' as int) > 50",
            "select 1 from pois where tags->>'maxspeed' + 0 > 50",
            "select 1 from pois where 0 + tags->>'maxspeed' > 50",
            "select 1 from pois where 50 < tags->>'maxspeed' + 0",
            "select 1 from pois where tags->>'maxspeed' > '50' and tags->>'a' = :s and tags->>'b' = :other",
            "select 1 from pois where tags->>'maxspeed' = 50 || ''",
            "select 1 from pois where '' || 50 = tags->>'maxspeed'",
            "select 1 from pois where tags->>'lanes' in ('2', 3)",
            "select 1 from pois where length(tags->>'name') > 50 and lat > 5",
            "select 1 from pois where tags->>'name' is null and lat > 50",
            "select tags->>'lanes', 5 from pois limit 5",
            // (Another's tags: numbers, for all that's known.)
            "with t as (select json_object('a', 1) as tags) select 1 from t where tags->>'a' > 0",
            "with t(tags) as (values ('{\"a\":1}')) select 1 from t where tags->>'a' = 1",
            "with t as (select json_object('a', 1) tags from pois) select 1 from t where t.tags->>'a' = 1",
            "select 1 from mine where tags->>'a' = 1",
            "select '{\"a\":1}'->>'a' > 0",
        ] {
            assert_eq!(wrong(sql, &[("s".into(), Value::Text("1".into()))]), None, "{sql}");
        }
    }
    #[test]
    fn a_key_with_its_value_is_an_error() {
        for (cond, want) in [
            ("tags->>'amenity=parking' and within(geom, 'Waterloo')", "tags ->> 'amenity' = 'parking'"),
            ("p.tags ->> 'addr:city=Kitchener' is not null", "p.tags ->> 'addr:city' = 'Kitchener'"),
            ("tags ->> 'name=Tim Horton''s' = 'x'", "tags ->> 'name' = 'Tim Horton''s'"),
        ] {
            assert_eq!(write(&format!("select 1 from pois p where {cond}")).as_deref(), Some(want), "{cond}");
        }
        for ok in ["tags ->> 'amenity' = 'parking'", "tags ->> '=x' is null", "tags ->> 'a b=c' is null", "tag_is(tags, 'amenity=parking')"] {
            assert_eq!(write(&format!("select 1 from pois p where {ok}")), None, "{ok}");
        }
    }
    #[test]
    fn a_points_area_is_an_error() {
        assert_eq!(write("select area(geom) from pois").as_deref(), Some("area(shape)"));
        assert_eq!(write("select 1 from pois p join pois q on dwithin(p.geom, q.geom, 5) where line_length(q.geom) > 5").as_deref(), Some("line_length(q.shape)"));
        for sql in ["select area(shape) from pois", "with p as (select shape as geom from pois) select area(geom) from p", "select area(hull(geom)) from pois", "select area(outline('Kitchener'))"] {
            assert_eq!(wrong(sql, &[]), None, "{sql}");
        }
    }
    #[test]
    fn what_a_tag_is_not_leaves_out_what_has_none() {
        let left = |c: &str| notes(&format!("select 1 from pois where {c}"), false);
        let is_not = "tags->>'wheelchair' is not 'yes'";
        let or_none = "(tags->>'wheelchair' … or tags->>'wheelchair' is null)";
        for (c, keep) in [("tags->>'wheelchair' != 'yes'", is_not), ("lat > 1 and tags->>'wheelchair' <> 'yes'", is_not), ("tags->>'wheelchair' not in ('yes', 'no')", or_none), ("tags->>'wheelchair' not like 'y%'", or_none), ("tags->>'wheelchair' != name", or_none)] {
            assert_eq!(left(c), [format!("NULL values are dropped; prefer `{keep}` to keep unknown values")], "{c}");
        }
        for c in ["tags->>'wheelchair' is not 'yes'", "tags->>'wheelchair' = 'yes'", "tags->>'building' is not null and tags->>'building' != 'no'", "length(tags->>'wheelchair') != 3", "(tags->>'wheelchair' != 'yes' or tags->>'wheelchair' is null)", "tags->>'a' in ('b', 'c') and tags->>'a' != 'c'"] {
            assert_eq!(left(c), [""; 0], "{c}");
        }
        // (Not a condition: each row's there.)
        assert_eq!(notes("select tags->>'a' != 'b' from pois", false), [""; 0]);
    }
    #[test]
    fn a_name_with_no_capital_found_nothing() {
        let sql = "select 1 from pois p where p.name = 'tim hortons' and lat > 1";
        assert_eq!(notes(sql, true), ["`name = 'tim hortons'` is case sensitive -- use `name like 'tim hortons'` to ignore case"]);
        assert_eq!(notes(sql, false), [""; 0]);
        for c in ["name = 'Tim Hortons'", "name = '7'", "name = 'a_b'", "tags->>'name' = 'tim hortons'"] {
            assert_eq!(notes(&format!("select 1 from pois where {c}"), true), [""; 0], "{c}");
        }
    }
}
