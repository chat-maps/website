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
const OF_SHAPES: &[&str] = &["area", "line_length", "road_length"];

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
        let before = i.checked_sub(1).map(|p| &ks[p]);
        if op_of(before, TIGHTER) || op_of(before, &["("]) && op_of(ks.get(v.end), &[")"]) {
            continue;
        }
        let tag = text(i, v.end);
        let as_number = format!("cast({tag} as real)");
        // (As text, how a number or a parameter is written.)
        let as_text = |a: usize, b: usize| if ks[b - 1].t == K::Param { format!("cast({} as text)", text(a, b)) } else { format!("'{}'", text(a, b)) };
        let said = |write: String| Some(format!("{tag} is text, so it never equals a number, and counts as more than any. Write {write}"));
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
        let keep = value.map_or(format!("({tag} … or {tag} is null), in brackets"), |k| format!("{tag} is not {}", k.s));
        say(format!("What has no {key} tag at all is left out. To keep it, write {keep}"));
    }
    // name = 'tim hortons'
    for i in (0..ks.len()).filter(|_| none) {
        if !is_word(ks.get(i), &["name"]) || !within[i] || !op_of(ks.get(i + 1), &["=", "=="]) || ks.get(i + 2).is_none_or(|k| k.t != K::Str) || op_of(ks.get(i + 3), TIGHTER) {
            continue;
        }
        let said = unquote(ks[i + 2].s);
        // (With a capital, it's likely as it's written. And like's own signs aren't themselves in it.)
        if !said.chars().any(char::is_uppercase) && said.chars().any(char::is_alphabetic) && !said.contains(['%', '_']) {
            say(format!("name = {0} minds capitals: name like {0} doesn't", ks[i + 2].s));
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
        wrong(sql, &params).map(|w| w.split_once("Write ").unwrap().1.to_string())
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
        let or_none = "(tags->>'wheelchair' … or tags->>'wheelchair' is null), in brackets";
        for (c, keep) in [("tags->>'wheelchair' != 'yes'", is_not), ("lat > 1 and tags->>'wheelchair' <> 'yes'", is_not), ("tags->>'wheelchair' not in ('yes', 'no')", or_none), ("tags->>'wheelchair' not like 'y%'", or_none), ("tags->>'wheelchair' != name", or_none)] {
            assert_eq!(left(c), [format!("What has no wheelchair tag at all is left out. To keep it, write {keep}")], "{c}");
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
        assert_eq!(notes(sql, true), ["name = 'tim hortons' minds capitals: name like 'tim hortons' doesn't"]);
        assert_eq!(notes(sql, false), [""; 0]);
        for c in ["name = 'Tim Hortons'", "name = '7'", "name = 'a_b'", "tags->>'name' = 'tim hortons'"] {
            assert_eq!(notes(&format!("select 1 from pois where {c}"), true), [""; 0], "{c}");
        }
    }
}
