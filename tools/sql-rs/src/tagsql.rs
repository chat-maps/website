// SPDX-License-Identifier: AGPL-3.0-only
//! The tag rewrite: SQL in, SQL out, the same rows.
//! tags ->> 'key' = 'value' as tag_is(tags, 'key=value'), which SQLite hands pois as a condition;
//! an in or an or of them as _tag in (…). Anything it doesn't understand: left as it is.
use std::collections::HashSet;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum K {
    Word,
    Ident,
    Str,
    Num,
    Param,
    Op,
}
#[derive(Clone, Copy, Debug)]
pub struct Token<'a> {
    pub t: K,
    pub s: &'a str,
    pub at: usize,
    pub end: usize,
}

pub fn tokens(sql: &str) -> Vec<Token<'_>> {
    let b = sql.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    let name = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let find = |from: usize, what: &str| sql[from.min(sql.len())..].find(what).map(|n| from + n);
    while i < b.len() {
        let (c, at) = (sql[i..].chars().next().unwrap(), i);
        if c.is_whitespace() || c == '\u{feff}' {
            i += c.len_utf8();
            continue;
        }
        if sql[i..].starts_with("--") {
            i = find(i, "\n").map_or(b.len(), |n| n + 1);
            continue;
        }
        if sql[i..].starts_with("/*") {
            i = find(i + 2, "*/").map_or(b.len(), |n| n + 2);
            continue;
        }
        let t = match c {
            '\'' | '"' | '`' | '[' => {
                let close = if c == '[' { "]" } else { &sql[i..i + 1] };
                i += 1;
                loop {
                    let Some(n) = find(i, close) else { i = b.len(); break };
                    i = n + 1;
                    if close != "]" && sql[i..].starts_with(close) {
                        i += 1;
                        continue;
                    }
                    break;
                }
                if c == '\'' { K::Str } else { K::Ident }
            }
            'A'..='Z' | 'a'..='z' | '_' => {
                while i < b.len() && (name(b[i]) || b[i] == b'$') {
                    i += 1;
                }
                K::Word
            }
            _ if c.is_ascii_digit() || (c == '.' && b.get(i + 1).is_some_and(u8::is_ascii_digit)) => {
                while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.') {
                    i += 1;
                }
                if b.get(i).is_some_and(|c| *c | 32 == b'e') {
                    let sign = matches!(b.get(i + 1), Some(b'+' | b'-')) as usize;
                    if b.get(i + 1 + sign).is_some_and(u8::is_ascii_digit) {
                        i += 1 + sign;
                        while i < b.len() && b[i].is_ascii_digit() {
                            i += 1;
                        }
                    }
                }
                K::Num
            }
            '?' | ':' | '@' | '$' => {
                i += 1;
                while i < b.len() && name(b[i]) {
                    i += 1;
                }
                K::Param
            }
            _ => {
                i += ["->>", "->", "||", "==", "!=", "<>", "<=", ">=", "<<", ">>"].iter().find(|o| sql[i..].starts_with(**o)).map_or(c.len_utf8(), |o| o.len());
                K::Op
            }
        };
        out.push(Token { t, s: &sql[at..i], at, end: i });
    }
    out
}

pub fn unquote(s: &str) -> String {
    let q = &s[..1];
    s.get(1..s.len() - 1).unwrap_or("").replace(&q.repeat(2), q)
}
pub fn is_word(k: Option<&Token>, ws: &[&str]) -> bool {
    k.is_some_and(|k| k.t == K::Word && ws.iter().any(|w| w.eq_ignore_ascii_case(k.s)))
}
fn is(k: Option<&Token>, s: &str) -> bool {
    k.is_some_and(|k| k.s == s)
}
pub fn is_name(k: Option<&Token>) -> bool {
    k.is_some_and(|k| matches!(k.t, K::Word | K::Ident))
}
fn is_tags(k: Option<&Token>) -> bool {
    k.is_some_and(|k| match k.t {
        K::Word => k.s.eq_ignore_ascii_case("tags"),
        K::Ident => k.s.starts_with('"') && unquote(k.s).eq_ignore_ascii_case("tags"),
        _ => false,
    })
}

/// How many of the SQL's statements give rows.
pub fn result_count(sql: &str) -> usize {
    let (mut n, mut first) = (0, true);
    for t in tokens(sql) {
        if t.s == ";" && t.t == K::Op {
            first = true;
            continue;
        }
        n += (first && is_word(Some(&t), &["select", "with", "values"])) as usize;
        first = false;
    }
    n
}

/// A count of pois' rows as the sum of its _count, a row of which may stand for many: of SQL that is
/// select count(1) from pois where …, with nothing in it but conditions of the functions pois
/// takes, or None. (Not with an or, whose rows SQLite tells apart itself; and random() is a
/// condition with no column.)
pub fn count_as_sum(sql: &str) -> Option<String> {
    let ks = tokens(sql);
    let end = ks.iter().rposition(|k| k.s != ";")? + 1;
    let ks = &ks[..end];
    let is = |i: usize, w: &str| ks.get(i).is_some_and(|k| k.t != K::Str && k.s.eq_ignore_ascii_case(w));
    if !(is(0, "select") && is(1, "count") && is(2, "(") && (is(3, "1") || is(3, "*")) && is(4, ")")) {
        return None;
    }
    let from = if is(5, "as") { 7 } else { 5 };
    if !(is(from, "from") && is(from + 1, "pois") && is(from + 2, "where")) {
        return None;
    }
    const FUNCTIONS: &[&str] = &["within", "intersects", "has_tag", "tag_is", "and", "in", "where"];
    const NOT: &[&str] = &["select", "or", "group", "order", "limit", "having", "window", "union", "except", "intersect", "values", "exists", "random", "case"];
    let rest = &ks[from + 2..];
    let odd = rest.iter().any(|k| k.s == ";" && k.t == K::Op || is_word(Some(k), NOT))
        || rest.windows(2).any(|w| w[1].s == "(" && w[1].t == K::Op && matches!(w[0].t, K::Word | K::Ident) && !is_word(Some(&w[0]), FUNCTIONS));
    (!odd).then(|| format!("{}coalesce(sum(_count), 0){}", &sql[..ks[1].at], &sql[ks[4].end..]))
}

/// The same of a count for each value of some tags: select tags ->> 'a', count(*) from pois where …
/// group by 1, its rows counted by the tags it reads. Of count(tags ->> 'b') and count(distinct …)
/// too, by themselves or beside those, and of select distinct tags ->> 'a' (#1218). name is a tag's.
/// Only where a row that stands for many, all with the same of those, gives the same: counts, plain
/// functions, and tags that it's grouped by.
/// (What it reads of a row besides, the table says: table.rs EACH.) None: it's not so.
pub fn counts_by_tags(sql: &str) -> Option<String> {
    const FUNCTIONS: &[&str] = &["within", "intersects", "has_tag", "tag_is", "json_extract", "coalesce", "ifnull", "nullif", "iif", "lower", "upper", "length", "substr", "substring", "trim", "ltrim", "rtrim", "replace", "instr", "abs", "round", "cast"];
    const WORDS: &[&str] = &["and", "or", "in", "not", "where", "by", "having", "when", "then", "else", "case", "between", "like", "glob", "is", "limit", "offset", "select", "distinct"];
    const NOT: &[&str] = &["over", "window", "union", "except", "intersect", "values", "exists", "random", "filter", "join", "collate", "rowid", "oid", "_rowid_", "osm", "popularity", "members", "parents", "shared_nodes", "edited", "version"];
    // (Each row's own: asked of a where, at most. An address and a tile are of where it is, and a
    // match's count has no rows to say them, #1562.)
    const OWN: &[&str] = &["lat", "lon", "geom", "shape", "address", "tile"];
    let ks = tokens(sql);
    let ks = &ks[..ks.iter().rposition(|k| k.s != ";")? + 1];
    let named = |k: &Token, l: &[&str]| is_name(Some(k)) && l.iter().any(|w| k.s.trim_matches(['"', '`', '[', ']']).eq_ignore_ascii_case(w));
    if !is_word(ks.first(), &["select"]) || ks.iter().filter(|k| is_word(Some(k), &["select"])).count() != 1 {
        return None;
    }
    // Its totals: count(*), count(this), count(distinct this), min(this) and max(this).
    #[derive(PartialEq)]
    enum Total { Rows, Has, Distinct, AsIs }
    let mut totals: Vec<(usize, usize, Total)> = Vec::new();
    let is_name_at = |a: usize, end: usize| (end == a + 1 || end == a + 3 && is_name(ks.get(a)) && is(ks.get(a + 1), ".")) && named(&ks[end - 1], &["name"]) && !is_str(ks.get(end - 1));
    for i in (0..ks.len()).filter(|&i| is_word(ks.get(i), &["count", "min", "max"]) && is(ks.get(i + 1), "(")) {
        let end = closes(ks, i + 1)?;
        let mut depth = 0;
        let many = ks[i + 2..end].iter().any(|k| { depth += opens(k) as i32 - shuts(k) as i32; depth == 0 && k.s == "," });
        if many || end == i + 2 || totals.last().is_some_and(|t| i < t.1) {
            return None;
        }
        let what = match ks[i + 2].s {
            // (Of a tag's value or a name alone: text, or null.)
            _ if is_word(ks.get(i), &["count"]) && is_word(ks.get(i + 2), &["distinct"]) && (tag_value(ks, i + 3).is_some_and(|v| v.end == end) || is_name_at(i + 3, end)) => Total::Distinct,
            _ if !is_word(ks.get(i), &["count"]) || is_word(ks.get(i + 2), &["distinct"]) => Total::AsIs,
            "1" | "*" if end == i + 3 => Total::Rows,
            _ => Total::Has,
        };
        totals.push((i, end, what));
    }
    let distinct = is_word(ks.get(1), &["distinct"]);
    let odd = (0..ks.len()).any(|i| {
        let k = &ks[i];
        k.s == ";" && k.t == K::Op || named(k, NOT) || is(ks.get(i + 1), "(") && is_name(Some(k)) && !totals.iter().any(|t| t.0 == i) && !is_word(Some(k), FUNCTIONS) && !is_word(Some(k), WORDS)
            || is_word(Some(k), &["distinct"]) && i != 1 && !totals.iter().any(|t| t.0 + 2 == i)
    });
    // Its clauses, each from its word to the next: select, from, where, group, having, order, limit.
    let mut depth = 0;
    let mut at = Vec::new();
    for (i, k) in ks.iter().enumerate() {
        depth += is(Some(k), "(") as i32 - is(Some(k), ")") as i32;
        if depth == 0 && is_word(Some(k), &["select", "from", "where", "group", "having", "order", "limit"]) {
            at.push(i);
        }
    }
    let clause = |w: &str| at.iter().position(|&i| is_word(ks.get(i), &[w])).map(|n| (at[n] + 1, at.get(n + 1).copied().unwrap_or(ks.len())));
    let (from, group, filter) = (clause("from")?, clause("group"), clause("where").unwrap_or((0, 0)));
    let table = &ks[from.0..from.1];
    let alias = match table.len() { 1 => true, 2 => is_name(table.last()), 3 => is_word(table.get(1), &["as"]) && is_name(table.last()), _ => false };
    // (An or's rows SQLite may tell apart by their ids.)
    let or = ks[filter.0..filter.1].iter().any(|k| is_word(Some(k), &["or"]));
    if odd || or || !alias || !is_word(table.first(), &["pois"]) || group.is_some_and(|g| !is_word(ks.get(g.0), &["by"])) {
        return None;
    }
    let asked = |i: usize| i < filter.0 || i >= filter.1;
    // (By itself: totals alone, of more than its rows. Distinct: none; and a limit of it, in no
    // order, needn't read every row.)
    let kind = match (group.is_some(), distinct) {
        (true, false) => totals.iter().any(|t| t.2 != Total::AsIs || is_word(ks.get(t.0), &["count"])),
        (false, false) => totals.iter().any(|t| t.2 != Total::Rows) && clause("having").is_none(),
        (false, true) => totals.is_empty() && (clause("limit").is_none() || clause("order").is_some()),
        _ => false,
    };
    // Its tags that are said: where each starts, its key, and its column's words. And pois' name.
    let tags: Vec<(usize, Value)> = (0..ks.len()).filter_map(|i| Some((i, tag_value(ks, i)?))).collect();
    let names: Vec<usize> = (0..ks.len()).filter(|&i| named(&ks[i], &["name"]) && !is_str(ks.get(i))).collect();
    let start = |i: usize| if is(ks.get(i.wrapping_sub(1)), ".") && is_name(ks.get(i.wrapping_sub(2))) { i - 2 } else { i };
    // (One that's an alias, or a condition of its own, isn't that.)
    let plain_name = |&i: &usize| {
        let before = start(i).checked_sub(1).map(|b| &ks[b]);
        asked(i) && !is(ks.get(i + 1), "(") && before.is_some_and(|k| k.t == K::Op && k.s != ")" || is_word(Some(k), BEFORE) || is_word(Some(k), &["by", "in", "like", "glob", "between", "is"]))
    };
    let tag_of = |i: usize| tags.iter().any(|(_, v)| (v.from..=v.to).contains(&i));
    let own = (0..ks.len()).any(|i| asked(i) && (named(&ks[i], OWN) || is_tags(ks.get(i)) && !tag_of(i)));
    if !kind || own || !names.iter().all(plain_name) {
        return None;
    }
    let list = |(a, b): (usize, usize)| {
        let (mut out, mut depth, mut start) = (Vec::new(), 0, a);
        for (i, k) in ks.iter().enumerate().take(b).skip(a) {
            depth += opens(k) as i32 - shuts(k) as i32;
            if depth == 0 && is(Some(k), ",") {
                out.push((start, i));
                start = i + 1;
            }
        }
        out.push((start, b));
        out
    };
    // What it's grouped by: columns by their place or name, or as they are.
    let columns = list(clause("select").map(|(a, b)| (a + distinct as usize, b))?);
    if columns.iter().any(|c| is(ks.get(c.1 - 1), "*")) || distinct && tags.is_empty() && names.is_empty() {
        return None;
    }
    let mut by = Vec::new();
    for (a, b) in group.map_or(Vec::new(), |g| list((g.0 + 1, g.1))) {
        let k = &ks[a];
        by.push(if b != a + 1 || names.contains(&a) {
            (a, b)
        } else if k.t == K::Num {
            *columns.get(k.s.parse::<usize>().ok()?.checked_sub(1)?)?
        } else {
            *columns.iter().find(|c| c.1 > c.0 + 1 && !is(ks.get(c.1 - 2), ".") && !is(ks.get(c.1 - 2), "->>") && named(&ks[c.1 - 1], &[k.s.trim_matches(['"', '`', '[', ']'])]))?
        });
    }
    if distinct {
        by = columns.clone();
    }
    // (Its tags: those that are all of one it's by. Any other's value is one of many, but in a total.)
    const NAME: &str = "name as pois has it";
    let whole = |end: usize, b: usize| end == b || is_word(ks.get(end), &["as"]) || end + 1 == b && is_name(ks.get(end));
    let sure: Vec<String> = by.iter().filter_map(|&(a, b)| {
        let tag = tags.iter().find(|(i, _)| *i == a).filter(|(_, v)| whole(v.end, b)).and_then(|(_, v)| v.key.clone());
        tag.or_else(|| names.iter().find(|&&i| start(i) == a && whole(i + 1, b)).map(|_| NAME.into()))
    }).collect();
    let rest = columns.iter().copied().filter(|c| !by.contains(c)).chain(clause("having")).chain(clause("order"));
    let said = |i: usize| totals.iter().any(|t| t.0 < i && i < t.1);
    let unsure = rest.into_iter().any(|(a, b)| {
        tags.iter().any(|(i, v)| (a..b).contains(i) && !said(*i) && v.key.as_ref().is_none_or(|k| !sure.contains(k))) || names.iter().any(|&i| (a..b).contains(&i) && !said(i) && !sure.iter().any(|s| s == NAME))
    });
    if unsure || tags.iter().any(|(i, v)| asked(*i) && v.key.is_none()) {
        return None;
    }
    // (A count of no rows is 0, a sum of none null.)
    let sum = |of: &str| if group.is_some() { format!("sum({of})") } else { format!("coalesce(sum({of}), 0)") };
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for &i in &names {
        let at = start(i);
        edits.push((ks[at].at, ks[i].end, format!("nullif({}tags ->> 'name', '')", &sql[ks[at].at..ks[i].at])));
    }
    for (a, b, what) in &totals {
        match what {
            Total::Rows => edits.push((ks[*a].at, ks[*b].end, sum("_count"))),
            // (Round what it's of, which may have edits of its own.)
            Total::Has => {
                let whole = sum("case when (\0) is not null then _count else 0 end");
                let (l, r) = whole.split_once('\0')?;
                edits.push((ks[*a].at, ks[a + 1].end, l.into()));
                edits.push((ks[*b].at, ks[*b].end, r.into()));
            }
            Total::Distinct => edits.push((ks[*a].at, ks[a + 2].end, "_distinct(".into())),
            Total::AsIs => {}
        }
    }
    // (In an order: that of the counts is any.)
    if distinct && clause("order").is_none() {
        let end = ks.last()?.end;
        edits.push((end, end, format!(" order by {}", (1..=columns.len()).map(|n| n.to_string()).collect::<Vec<_>>().join(", "))));
    }
    edits.sort_by_key(|e| e.0);
    let (mut out, mut done) = (String::new(), 0);
    for (at, end, to) in edits {
        out += &sql[done..at];
        out += &to;
        done = end;
    }
    Some(out + &sql[done..])
}

/// Whether it's one select of pois that nothing in it tells one row from another of but its
/// columns' values: no rowid, nor an or, whose rows SQLite tells apart by it. Then rows with the
/// same values may be handed over as a count of them says (#1477). (Its tags column, said of a
/// has_tag's alone: a plan can't tell those from the select's.)
pub fn rows_alike(sql: &str) -> bool {
    const NOT: &[&str] = &["or", "join", "union", "except", "intersect", "values", "with", "exists", "over", "window", "rowid", "oid", "_rowid_"];
    let ks = tokens(sql);
    let named = |k: &Token| NOT.iter().any(|w| k.s.trim_matches(['"', '`', '[', ']']).eq_ignore_ascii_case(w)) && k.t != K::Str;
    let selects = ks.iter().filter(|k| is_word(Some(k), &["select"])).count();
    let Some(from) = ks.iter().position(|k| is_word(Some(k), &["from"])) else { return false };
    // (pois and its name, then a clause or the end: no other table.)
    let after = ks[from + 1..].iter().position(|k| k.s == ";" || is_word(Some(k), &["where", "group", "having", "order", "limit"])).unwrap_or(ks.len() - from - 1);
    let table = &ks[from + 1..from + 1 + after];
    let one = match table { [_] => true, [_, n] => is_name(Some(n)), [_, a, n] => is_word(Some(a), &["as"]) && is_name(Some(n)), _ => false };
    is_word(ks.first(), &["select"]) && selects == 1 && one && is_word(table.first(), &["pois"]) && !ks.iter().any(named)
        && (0..ks.len()).all(|i| {
            let start = if is(ks.get(i.wrapping_sub(1)), ".") { i.wrapping_sub(2) } else { i };
            !is_tags(ks.get(i)) || is(ks.get(start.wrapping_sub(1)), "(") && is_word(ks.get(start.wrapping_sub(2)), &["has_tag", "tag_is"])
        })
}

/// Whether it's one select of one table that a limit may end at any row: none sorted, grouped or
/// counted, which take them all. (SQLite says a limit only where it hands over every condition too.)
pub fn stops_early(sql: &str) -> bool {
    let ks = tokens(sql);
    let n = |ws: &[&str]| ks.iter().filter(|k| is_word(Some(k), ws)).count();
    const ALL: &[&str] = &["join", "order", "group", "distinct", "over", "having", "union", "except", "intersect", "values"];
    const TOTALS: &[&str] = &["avg", "count", "group_concat", "string_agg", "sum", "total", "median", "percentile", "percentile_cont", "percentile_disc", "json_group_array", "json_group_object", "jsonb_group_array", "jsonb_group_object", "min", "max", "collect"];
    let total = ks.windows(2).any(|w| w[1].s == "(" && is_word(w.first(), TOTALS));
    n(&["select"]) == 1 && n(&["limit"]) == 1 && n(ALL) == 0 && !total
}

/// Whether SQLite may end it, or a subquery of it, before its last row: a guess, for how far ahead
/// to read. (A limit of rows sorted, grouped or counted takes them all.)
pub fn may_stop(sql: &str) -> bool {
    let ks = tokens(sql);
    let has = |ws: &[&str]| ks.iter().any(|k| is_word(Some(k), ws));
    has(&["exists"]) || has(&["limit"]) && !has(&["order", "group", "count", "sum", "avg", "min", "max", "total"])
}

/// Whether the rows' shapes are only handed back, as they are: one select, of columns named (or *),
/// with shape nowhere but in its list by itself. Then what's handed back may be an outline.
pub fn shapes_only_given(sql: &str) -> bool {
    let ks = tokens(sql);
    let ks = &ks[..ks.len() - ks.last().is_some_and(|k| k.s == ";") as usize];
    const NOT: &[&str] = &["distinct", "group", "having", "union", "except", "intersect", "natural", "values", "with", "window"];
    // (order by 9: by a column's place, which may be shape's.)
    let by = ks.iter().position(|k| is_word(Some(k), &["order"])).unwrap_or(ks.len());
    let order = ks[by..].windows(2).any(|w| (is(w.first(), ",") || is_word(w.first(), &["by"])) && w[1].t == K::Num);
    if !is_word(ks.first(), &["select"]) || ks.iter().filter(|k| is_word(Some(k), &["select"])).count() != 1 || ks.iter().any(|k| k.s == ";" || is_word(Some(k), NOT)) || order {
        return false;
    }
    let named = |k: &Token, n: &str| is_name(Some(k)) && k.s.trim_matches(['"', '`', '[', ']']).eq_ignore_ascii_case(n);
    let from = ks.iter().position(|k| is_word(Some(k), &["from"])).unwrap_or(ks.len());
    ks.iter().enumerate().filter(|(_, k)| named(k, "shape")).all(|(i, _)| {
        let first = if is(ks.get(i.wrapping_sub(1)), ".") { i.wrapping_sub(2) } else { i };
        let before = ks.get(first.wrapping_sub(1));
        let depth = ks[..i].iter().map(|k| (k.s == "(") as i32 - (k.s == ")") as i32).sum::<i32>();
        if i > from || depth != 0 || !(is(before, ",") || is_word(before, &["select"])) {
            return false;
        }
        let name = i + 1 + is_word(ks.get(i + 1), &["as"]) as usize;
        if name >= from || is(ks.get(name), ",") {
            return name <= from;
        }
        // (Its own name, used nowhere else.)
        let own = ks[name].s.trim_matches(['"', '`', '[', ']']);
        is_name(ks.get(name)) && (name + 1 == from || is(ks.get(name + 1), ",")) && ks.iter().filter(|k| named(k, own)).count() == 1
    })
}

/// The key ->> names, if a label: 'name', '$.name', '$."addr:street"'.
fn key_of(s: &str) -> Option<String> {
    let s = unquote(s);
    if !s.starts_with('$') {
        return Some(s);
    }
    let r = s.strip_prefix("$.")?;
    if let Some(q) = r.strip_prefix('"').and_then(|q| q.strip_suffix('"')) {
        return (!q.contains('"')).then(|| q.into());
    }
    let plain = r.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && r.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_');
    plain.then(|| r.into())
}

/// A tag's value as the SQL says it: the token after it, its key, the tags column's tokens.
pub struct Value {
    pub end: usize,
    pub key: Option<String>,
    pub from: usize,
    pub to: usize,
}
pub fn tag_value(ks: &[Token], i: usize) -> Option<Value> {
    if is(ks.get(i), "(") {
        let e = tag_value(ks, i + 1)?;
        return is(ks.get(e.end), ")").then(|| Value { end: e.end + 1, ..e });
    }
    let col = |j: usize| {
        if is_tags(ks.get(j)) {
            Some(j)
        } else {
            (is_name(ks.get(j)) && is(ks.get(j + 1), ".") && is_tags(ks.get(j + 2))).then_some(j + 2)
        }
    };
    if is_word(ks.get(i), &["json_extract"]) && is(ks.get(i + 1), "(") {
        let t = col(i + 2)?;
        let path = ks.get(t + 2)?;
        if !is(ks.get(t + 1), ",") || path.t != K::Str || !is(ks.get(t + 3), ")") || !unquote(path.s).starts_with('$') {
            return None;
        }
        return Some(Value { end: t + 4, key: key_of(path.s), from: i + 2, to: t });
    }
    let t = col(i)?;
    let k = ks.get(t + 2)?;
    (is(ks.get(t + 1), "->>") && k.t == K::Str).then(|| Value { end: t + 3, key: key_of(k.s), from: i, to: t })
}
fn is_eq(k: Option<&Token>) -> bool {
    is(k, "=") || is(k, "==")
}
fn is_str(k: Option<&Token>) -> bool {
    k.is_some_and(|k| k.t == K::Str)
}
/// (pois' tags say * for any value and ~ for a part of a list: a key or a value with those stays ->>'s.)
fn plain_key(k: &Option<String>) -> Option<&str> {
    // (Nor one ending ^: 'key^=value' is folded.)
    k.as_deref().filter(|k| !k.contains(['=', '~']) && !k.ends_with('^'))
}
fn plain_value(v: &str) -> bool {
    !v.is_empty() && v != "*" && !v.starts_with('~')
}
fn not_null_at(ks: &[Token], j: usize) -> Option<usize> {
    if is_word(ks.get(j), &["is"]) && is_word(ks.get(j + 1), &["not"]) && is_word(ks.get(j + 2), &["null"]) {
        return Some(j + 3);
    }
    if is_word(ks.get(j), &["not"]) && is_word(ks.get(j + 1), &["null"]) {
        return Some(j + 2);
    }
    is_word(ks.get(j), &["notnull"]).then_some(j + 1)
}

// (What may come before and after a test: nothing in it binds tighter than =.)
const BEFORE: &[&str] = &["where", "on", "and", "or", "not", "when", "then", "else", "select", "having", "case", "distinct", "all"];
const AFTER: &[&str] = &["and", "or", "then", "when", "else", "end", "group", "order", "limit", "having", "window", "union", "except", "intersect", "as", "from", "join", "inner", "left", "right", "full", "cross", "natural", "where", "on"];
const ENDS: &[&str] = &["group", "order", "limit", "having", "window", "union", "except", "intersect", "join", "inner", "left", "right", "full", "cross", "natural", "where", "on", "returning"];
fn op_in(k: Option<&Token>, ops: &[&str], words: &[&str]) -> bool {
    k.is_none_or(|k| k.t == K::Op && ops.contains(&k.s)) || is_word(k, words)
}
fn opens(k: &Token) -> bool {
    k.s == "(" || is_word(Some(k), &["case"])
}
fn shuts(k: &Token) -> bool {
    k.s == ")" || is_word(Some(k), &["end"])
}
fn clause_ends(k: &Token) -> bool {
    k.s == ";" || k.s == "," || is_word(Some(k), ENDS)
}

/// Which tokens are in a where or an on (any bracket within it too).
pub fn clauses(ks: &[Token]) -> Vec<bool> {
    let mut out = vec![false; ks.len()];
    for i in 0..ks.len() {
        if !is_word(ks.get(i), &["where", "on"]) {
            continue;
        }
        let mut depth = 0;
        for j in i + 1..ks.len() {
            if opens(&ks[j]) {
                depth += 1;
            } else if shuts(&ks[j]) {
                if depth == 0 {
                    break;
                }
                depth -= 1;
            } else if depth == 0 && clause_ends(&ks[j]) {
                break;
            }
            out[j] = true;
        }
    }
    out
}

/// Each not … is null of a tag's value in a where or an on, as (… is not null), which the read can
/// be by. (In brackets: not binds looser than what may be before it.)
pub fn not_null_as_said(sql: &str) -> String {
    let ks = tokens(sql);
    let within = clauses(&ks);
    let (mut out, mut from) = (String::new(), 0);
    for i in 0..ks.len() {
        if !within[i] || !is_word(ks.get(i), &["not"]) || !op_in(i.checked_sub(1).map(|p| &ks[p]), &["(", ","], BEFORE) {
            continue;
        }
        // (Its value, how it's said and where its null ends.)
        let null = |a: usize| {
            let e = tag_value(&ks, a)?.end;
            if is_word(ks.get(e), &["isnull"]) {
                return Some((a, e, e + 1));
            }
            (is_word(ks.get(e), &["is"]) && is_word(ks.get(e + 1), &["null"])).then_some((a, e, e + 2))
        };
        let shut = |a: usize| null(a).filter(|n| is(ks.get(n.2), ")")).map(|(a, e, end)| (a, e, end + 1));
        let Some((a, e, end)) = null(i + 1).or_else(|| shut(i + 2).filter(|_| is(ks.get(i + 1), "("))) else { continue };
        if op_in(ks.get(end), &[")", ",", ";"], AFTER) {
            out += &format!("{}({} is not null)", &sql[from..ks[i].at], &sql[ks[a].at..ks[e - 1].end]);
            from = ks[end - 1].end;
        }
    }
    out + &sql[from..]
}

/// Each test of a tag's value in a where or an on, as tag_is(tags, 'key=value'), or 'key' for is not null.
pub fn tag_eq_as_tag_is(sql: &str) -> String {
    let ks = tokens(sql);
    let within = clauses(&ks);
    let (mut out, mut from, mut i) = (String::new(), 0, 0);
    while i < ks.len() {
        let test = (|| {
            if !within[i] || !op_in(i.checked_sub(1).map(|p| &ks[p]), &["(", ","], BEFORE) {
                return None;
            }
            if let Some(f) = folded_test(sql, &ks, i) {
                return Some(f);
            }
            let (e, val, end) = match tag_value(&ks, i) {
                Some(e) if is_eq(ks.get(e.end)) && is_str(ks.get(e.end + 1)) => { let at = e.end; (e, Some(at + 1), at + 2) }
                Some(e) if not_null_at(&ks, e.end).is_some() => { let end = not_null_at(&ks, e.end)?; (e, None, end) }
                _ if is_str(ks.get(i)) && is_eq(ks.get(i + 1)) => { let e = tag_value(&ks, i + 2)?; let end = e.end; (e, Some(i), end) }
                _ => return None,
            };
            let key = plain_key(&e.key)?;
            let val = val.map(|v| unquote(ks[v].s));
            if !op_in(ks.get(end), &[")", ",", ";"], AFTER) || val.as_deref().is_some_and(|v| !plain_value(v)) {
                return None;
            }
            let tag = val.map_or(key.to_string(), |v| format!("{key}={v}"));
            Some((format!("tag_is({}, {})", &sql[ks[e.from].at..ks[e.to].end], lit(&tag)), end))
        })();
        let Some((text, end)) = test else { i += 1; continue };
        out += &sql[from..ks[i].at];
        out += &text;
        from = ks[end - 1].end;
        i = end;
    }
    out + &sql[from..]
}

/// lower(tags ->> 'key') = 'value' (or upper's, or the other way round), or tags ->> 'key' like
/// 'value' with no wildcards: as (tag_is(tags, 'key^=value') and it), the value folded
/// (tagix.rs fold): what it is is folded the same, so the complete tag index finds its blocks.
/// (SQLite's lower, upper and like: ASCII's case alone; the test, then, it as well.)
fn folded_test(sql: &str, ks: &[Token], i: usize) -> Option<(String, usize)> {
    let cased = |j: usize| is_word(ks.get(j), &["lower", "upper"]) && is(ks.get(j + 1), "(");
    let inside = |j: usize| tag_value(ks, j).filter(|e| is(ks.get(e.end), ")"));
    let (e, val, end) = if cased(i) {
        let e = inside(i + 2)?;
        (is_eq(ks.get(e.end + 1)) && is_str(ks.get(e.end + 2))).then_some(())?;
        let at = e.end;
        (e, at + 2, at + 3)
    } else if is_str(ks.get(i)) && is_eq(ks.get(i + 1)) && cased(i + 2) {
        let e = inside(i + 4)?;
        let end = e.end + 1;
        (e, i, end)
    } else {
        let e = tag_value(ks, i)?;
        (is_word(ks.get(e.end), &["like"]) && is_str(ks.get(e.end + 1))).then_some(())?;
        if unquote(ks[e.end + 1].s).contains(['%', '_']) {
            return None;
        }
        let at = e.end;
        (e, at + 1, at + 2)
    };
    let key = plain_key(&e.key)?;
    let v = crate::tagix::fold(&unquote(ks[val].s));
    if !op_in(ks.get(end), &[")", ",", ";"], AFTER) || !plain_value(&v) {
        return None;
    }
    let col = &sql[ks[e.from].at..ks[e.to].end];
    Some((format!("(tag_is({col}, {}) and {})", lit(&format!("{key}^={v}")), &sql[ks[i].at..ks[end - 1].end]), end))
}

fn closes(ks: &[Token], i: usize) -> Option<usize> {
    let mut d = 0;
    for (k, t) in ks.iter().enumerate().skip(i) {
        if t.s == "(" {
            d += 1;
        } else if t.s == ")" {
            d -= 1;
            if d == 0 {
                return Some(k);
            }
        }
    }
    None
}

/// A where's or an on's own conditions, and'd at its top: token spans, and the bracket each is in.
/// (With an or beside its ands, it's one: a or b and c is a or (b and c).)
pub fn conditions(ks: &[Token]) -> Vec<(usize, usize, Option<usize>)> {
    let (mut open, mut scope_at) = (Vec::new(), Vec::new());
    for (i, k) in ks.iter().enumerate() {
        scope_at.push(open.last().copied());
        if k.s == "(" {
            open.push(i);
        } else if k.s == ")" {
            open.pop();
        }
    }
    let mut out = Vec::new();
    for i in 0..ks.len() {
        if !is_word(ks.get(i), &["where", "on"]) {
            continue;
        }
        let (mut depth, mut between, mut from, mut j) = (0, 0, i + 1, i + 1);
        let (first, mut or) = (out.len(), false);
        while j < ks.len() {
            let k = &ks[j];
            if opens(k) {
                depth += 1;
            } else if shuts(k) {
                if depth == 0 {
                    break;
                }
                depth -= 1;
            } else if depth == 0 {
                if clause_ends(k) {
                    break;
                } else if is_word(Some(k), &["or"]) {
                    or = true;
                } else if is_word(Some(k), &["between"]) {
                    between += 1;
                } else if is_word(Some(k), &["and"]) {
                    if between > 0 {
                        between -= 1;
                    } else {
                        out.push((from, j, scope_at[i]));
                        from = j + 1;
                    }
                }
            }
            j += 1;
        }
        if or {
            out.truncate(first);
            from = i + 1;
        }
        out.push((from, j, scope_at[i]));
    }
    out.into_iter().map(|(a, b, scope)| { let (a, b) = unwrapped(ks, a, b); (a, b, scope) }).collect()
}
/// A span without the brackets around all of it.
fn unwrapped(ks: &[Token], mut a: usize, mut b: usize) -> (usize, usize) {
    while a < b && is(ks.get(a), "(") && closes(ks, a) == Some(b - 1) {
        a += 1;
        b -= 1;
    }
    (a, b)
}

enum Tests {
    Tags { col: String, tags: Vec<String>, many: bool },
    Param { col: String, param: String, key: String },
}

fn has_tag_test(ks: &[Token], x: usize, y: usize) -> Option<(usize, usize, String)> {
    let n = y.checked_sub(x)?;
    if !is_word(ks.get(x), &["has_tag"]) || !is(ks.get(x + 1), "(") || closes(ks, x + 1) != Some(y - 1) || !(n == 6 || (n == 8 && is_name(ks.get(x + 2)) && is(ks.get(x + 3), "."))) {
        return None;
    }
    if !is_tags(ks.get(y - 4)) || !is(ks.get(y - 3), ",") || !is_str(ks.get(y - 2)) {
        return None;
    }
    let s = unquote(ks[y - 2].s);
    let at = s.find(['=', '~']);
    if at.is_some_and(|at| at > 0 && s[at..].starts_with('~') && s.len() > at + 1) {
        return Some((x + 2, y - 4, s));
    }
    let (key, val) = s.split_once('=').map_or((s.as_str(), None), |(k, v)| (k, Some(v)));
    if key.is_empty() || key.contains('~') || val.is_some_and(|v| !plain_value(v)) {
        return None;
    }
    let tag = if val.is_some() { s.clone() } else { format!("{key}=*") };
    Some((x + 2, y - 4, tag))
}

/// A condition's tags, if it's only tests of one table's tags' values.
fn tag_tests(sql: &str, ks: &[Token], a: usize, b: usize) -> Option<Tests> {
    let (mut parts, mut d, mut from) = (Vec::new(), 0, a);
    for k in a..b {
        if opens(&ks[k]) {
            d += 1;
        } else if shuts(&ks[k]) {
            d -= 1;
        } else if d == 0 && is_word(ks.get(k), &["or"]) {
            parts.push((from, k));
            from = k + 1;
        }
    }
    parts.push((from, b));
    let one = parts.len() == 1;
    let (mut col, mut tags, mut many) = (None::<String>, Vec::new(), !one);
    for (x, y) in parts {
        let (x, y) = unwrapped(ks, x, y);
        if x >= y {
            return None;
        }
        if one {
            if let Some((from, to, tag)) = has_tag_test(ks, x, y) {
                return Some(Tests::Tags { col: sql[ks[from].at..ks[to].end].into(), tags: vec![tag], many: false });
            }
        }
        let (mut vals, mut any, mut param) = (Vec::new(), false, None);
        let e = match tag_value(ks, x) {
            Some(e) => {
                if is_eq(ks.get(e.end)) && e.end + 2 == y && is_str(ks.get(e.end + 1)) {
                    vals.push(e.end + 1);
                } else if not_null_at(ks, e.end) == Some(y) {
                    any = true;
                } else if one && is_eq(ks.get(e.end)) && e.end + 2 == y && ks[e.end + 1].t == K::Param {
                    param = Some(ks[e.end + 1].s.to_string());
                } else if is_word(ks.get(e.end), &["in"]) && is(ks.get(e.end + 1), "(") && closes(ks, e.end + 1) == Some(y - 1) {
                    let mut k = e.end + 2;
                    while k < y - 1 {
                        if !is_str(ks.get(k)) || !(is(ks.get(k + 1), ",") || k + 1 == y - 1) {
                            return None;
                        }
                        vals.push(k);
                        k += 2;
                    }
                    if vals.is_empty() {
                        return None;
                    }
                    many = true;
                } else {
                    return None;
                }
                e
            }
            None => {
                let e = tag_value(ks, x + 2).filter(|e| is_str(ks.get(x)) && is_eq(ks.get(x + 1)) && e.end == y)?;
                vals.push(x);
                e
            }
        };
        let key = plain_key(&e.key)?;
        let vals: Vec<String> = vals.into_iter().map(|v| unquote(ks[v].s)).collect();
        if vals.iter().any(|v| !plain_value(v)) {
            return None;
        }
        let c = &sql[ks[e.from].at..ks[e.to].end];
        if col.as_deref().is_some_and(|was| was != c) {
            return None;
        }
        col = Some(c.into());
        if let Some(param) = param {
            return Some(Tests::Param { col: c.into(), param, key: key.into() });
        }
        if any {
            tags.push(format!("{key}=*"));
        }
        tags.extend(vals.iter().map(|v| format!("{key}={v}")));
    }
    Some(Tests::Tags { col: col?, tags, many })
}

/// The tags that a where or an on asks pois for ("amenity=cafe", or "amenity=*").
pub fn tags_asked(sql: &str) -> Vec<String> {
    let ks = tokens(sql);
    conditions(&ks).into_iter().filter(|(a, b, _)| a < b).filter_map(|(a, b, scope)| match tag_tests(sql, &ks, a, b)? {
        Tests::Tags { col, tags, .. } if is_ours(&ks, a, scope, &col) => Some(tags),
        _ => None,
    }).flatten().collect()
}

/// The subqueries with an or of places among their conditions (within(geom, 'A') or within(geom, 'B')).
fn place_ors(ks: &[Token], conds: &[(usize, usize, Option<usize>)]) -> HashSet<Option<usize>> {
    conds.iter().filter(|&&(a, b, _)| {
        let (mut d, mut or, mut place) = (0, false, false);
        for k in &ks[a.min(b)..b] {
            if opens(k) {
                d += 1;
            } else if shuts(k) {
                d -= 1;
            } else if d == 0 && is_word(Some(k), &["or"]) {
                or = true;
            } else if is_word(Some(k), &["within", "intersects", "lon", "lat"]) {
                place = true;
            }
        }
        or && place
    }).map(|c| c.2).collect()
}
/// The subqueries with an or among their conditions, but one that's only of a table's tags.
fn with_ors(sql: &str, ks: &[Token], conds: &[(usize, usize, Option<usize>)]) -> HashSet<Option<usize>> {
    conds.iter().filter(|&&(a, b, _)| {
        let mut d = 0;
        let or = ks[a.min(b)..b].iter().any(|k| {
            d += opens(k) as i32 - shuts(k) as i32;
            d == 0 && is_word(Some(k), &["or"])
        });
        or && tag_tests(sql, ks, a, b).is_none()
    }).map(|c| c.2).collect()
}
/// A condition that's within([alias.]geom, 'a place' or a parameter), or intersects([alias.]shape, …):
/// its column to be, and the place.
fn place_test<'a>(sql: &str, ks: &[Token<'a>], a: usize, b: usize) -> Option<(String, &'a str)> {
    let n = b.checked_sub(a)?;
    let of = ks.get(b.checked_sub(4)?)?;
    let (arg, col) = if is_word(ks.get(a), &["within"]) { ("geom", "_place") } else { ("shape", "_reach") };
    let whole = is_word(ks.get(a), &["within", "intersects"]) && is(ks.get(a + 1), "(") && is(ks.get(b - 1), ")") && is(ks.get(b - 3), ",") && matches!(ks[b - 2].t, K::Str | K::Param);
    let named = n == 6 || n == 8 && is_name(ks.get(a + 2)) && is(ks.get(a + 3), ".");
    (whole && named && is_word(Some(of), &[arg])).then(|| (format!("{}{col}", &sql[ks[a + 2].at..of.at]), ks[b - 2].s))
}
/// Each condition that's only an or of places, within(geom, 'A') or within(geom, 'B'), as one place:
/// _place = '["A","B"]' (Engine::outline's). Else SQLite reads each's rows, and keeps the ids of
/// all of them to tell those in two.
pub fn places_as_one(sql: &str) -> String {
    let ks = tokens(sql);
    let (mut out, mut from, mut done) = (String::new(), 0, HashSet::new());
    for (a, b, scope) in conditions(&ks) {
        let (mut parts, mut d, mut at) = (Vec::new(), 0, a);
        for k in a..b {
            d += opens(&ks[k]) as i32 - shuts(&ks[k]) as i32;
            if d == 0 && is_word(ks.get(k), &["or"]) {
                parts.push((at, k));
                at = k + 1;
            }
        }
        if parts.is_empty() {
            continue;
        }
        parts.push((at, b));
        // (Each a name or an id: a shape, or a circle, is asked for as it is.)
        let each: Option<Vec<(String, String)>> = parts.into_iter().map(|(x, y)| {
            let (x, y) = unwrapped(&ks, x, y);
            let (col, place) = place_test(sql, &ks, x, y)?;
            let place = place.starts_with('\'').then(|| unquote(place))?;
            (col.ends_with("_place") && !place.trim_start().starts_with(['{', '['])).then_some((col, place))
        }).collect();
        let Some(each) = each else { continue };
        let col = &each[0].0;
        if each.iter().any(|e| e.0 != *col) || !is_ours(&ks, a, scope, col) || !done.insert((scope, col.clone())) {
            continue;
        }
        let places: Vec<&String> = each.iter().map(|e| &e.1).collect();
        out += &format!("{}{col} = {}", &sql[from..ks[a].at], lit(&serde_json::to_string(&places).unwrap_or_default()));
        from = ks[b - 1].end;
    }
    out + &sql[from..]
}
/// Whether a column of a condition's ("tags", "p.tags") is of pois, which has _tag and
/// _place. (Else SQLite takes them for those of a select it's in: other rows' altogether.)
/// a: where the condition is, and scope: the bracket its select is in.
fn is_ours(ks: &[Token], a: usize, scope: Option<usize>, col: &str) -> bool {
    let bare = |s: &str| if s.starts_with(['"', '`', '[']) { unquote(s) } else { s.to_string() };
    let of = col.rsplit_once('.').map(|(q, _)| bare(q.trim()));
    // (The brackets of its select's from, as one each, and it in brackets of its own.)
    let (mut d, mut from, mut top) = (0, None, Vec::new());
    for i in (scope.map_or(0, |s| s + 1)..a).rev() {
        d += (ks[i].s == ")") as i32;
        if d == 0 {
            if is_word(ks.get(i), &["from"]) {
                from = Some(i);
                break;
            }
            top.push(i);
        }
        d = (d - (ks[i].s == "(") as i32).max(0);
    }
    if from.is_none() {
        return false;
    }
    top.push(from.unwrap());
    top.reverse();
    for w in 0..top.len() {
        let k = &ks[top[w]];
        if !(k.s == "," || is_word(Some(k), &["from", "join"])) {
            continue;
        }
        let at = |n: usize| top.get(w + n).map(|&i| &ks[i]);
        let ours = top.get(w + 1) == Some(&(top[w] + 1)) && is_word(at(1), &["pois"]) && !is(at(2), ".");
        let Some(q) = &of else {
            if ours {
                return true;
            }
            continue;
        };
        // (Its alias, or its own name. A bracket's alias comes right after the , or join.)
        let next = if top.get(w + 1) == Some(&(top[w] + 1)) { 2 } else { 1 };
        let alias = at(next + is_word(at(next), &["as"]) as usize).filter(|k| is_name(Some(k)) && !is_word(Some(k), ENDS));
        if alias.or(at(1).filter(|_| next == 2)).is_some_and(|k| bare(k.s).eq_ignore_ascii_case(q)) {
            return ours;
        }
    }
    // (An alias not of its own select: of one it's in, as it says.)
    of.is_some()
}
fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Each condition that tests only a table's tags' values, in (…), or'd, or = a parameter, as
/// that table's _tag in (…): SQLite hands a table each of an in's values.
/// places: and where there's an or besides, within(geom, 'A') as _place = 'A' and intersects(shape, 'A') as _reach = 'A', and has_tag's too:
/// SQLite reads such an or a side at a time, each handed what's asked of columns, but not of functions
/// (though it had counted on them: the place was lost, and the planet read, or nothing).
pub fn tag_tests_as_tag_col(sql: &str, places: bool) -> String {
    let ks = tokens(sql);
    let (mut out, mut from) = (String::new(), 0);
    let conds = conditions(&ks);
    let ors = if places { with_ors(sql, &ks, &conds) } else { HashSet::new() };
    let mut split = place_ors(&ks, &conds);
    split.extend(&ors);
    let mut done = HashSet::new();
    for (a, b, scope) in conds {
        if a >= b {
            continue;
        }
        if let Some((col, place)) = place_test(sql, &ks, a, b).filter(|(col, _)| ors.contains(&scope) && is_ours(&ks, a, scope, col)) {
            if done.insert((scope, col.split_whitespace().collect::<String>().to_lowercase())) {
                out += &format!("{}{col} = {place}", &sql[from..ks[a].at]);
                from = ks[b - 1].end;
            }
            continue;
        }
        let Some(t) = tag_tests(sql, &ks, a, b) else { continue };
        if matches!(&t, Tests::Tags { many: false, .. }) && !split.contains(&scope) {
            continue;
        }
        let (Tests::Tags { col, .. } | Tests::Param { col, .. }) = &t;
        if !is_ours(&ks, a, scope, col) {
            continue;
        }
        // ([alias.]tags: its last word, as _tag.)
        let end = col.trim_end().trim_end_matches('"').len() - 4;
        let start = if col[..end].ends_with('"') { end - 1 } else { end };
        let col = format!("{}_tag", &col[..start]);
        if !done.insert((scope, col.split_whitespace().collect::<String>().to_lowercase())) {
            continue;
        }
        let to = match t {
            Tests::Param { param, key, .. } => format!("({col} = {} || {param} and typeof({param}) = 'text')", lit(&format!("{key}="))),
            Tests::Tags { tags, .. } => {
                let mut seen = HashSet::new();
                format!("{col} in ({})", tags.iter().filter(|t| seen.insert(*t)).map(|t| lit(t)).collect::<Vec<_>>().join(", "))
            }
        };
        out += &sql[from..ks[a].at];
        out += &to;
        from = ks[b - 1].end;
    }
    out + &sql[from..]
}

/// Of a token in a select's list: the bracket the select is in, and the end of its from (where
/// is_ours looks back from). None: it's in no list, or that of a select with no from.
fn list_of(ks: &[Token], i: usize) -> Option<(Option<usize>, usize)> {
    const PARTS: &[&str] = &["select", "from", "where", "on", "group", "order", "limit", "having", "window", "union", "except", "intersect", "values"];
    let (mut d, mut select, mut scope) = (0, None, None);
    for j in (0..i).rev() {
        match ks[j].s {
            ")" => d += 1,
            "(" if d > 0 => d -= 1,
            // (A bracket round it: a function's, or once the select's found, the select's.)
            "(" if select.is_some() => {
                scope = Some(j);
                break;
            }
            ";" if d == 0 => break,
            _ if d == 0 && select.is_none() && is_word(ks.get(j), PARTS) => {
                if !is_word(ks.get(j), &["select"]) {
                    return None;
                }
                select = Some(j);
            }
            _ => {}
        }
    }
    let (mut d, mut from) = (0, false);
    for (j, k) in ks.iter().enumerate().skip(select? + 1) {
        if d == 0 && (k.s == ")" || k.s == ";" || is_word(Some(k), PARTS) && !is_word(Some(k), &["from", "on"])) {
            return from.then_some((scope, j));
        }
        d += (k.s == "(") as i32 - (k.s == ")") as i32;
        from |= d == 0 && is_word(Some(k), &["from"]);
    }
    from.then_some((scope, ks.len()))
}
/// Each simplify(shape, …) in a select's list, of pois' own shape, as simplify(_shape, …): a
/// huge shape handed over unread. None: there's none. (Not in an order by, where shape may be a
/// name the list gives.)
pub fn simplify_as_handed(sql: &str) -> Option<String> {
    let ks = tokens(sql);
    let (mut out, mut from) = (String::new(), 0);
    for i in 0..ks.len() {
        if !is_word(ks.get(i), &["simplify"]) || !is(ks.get(i + 1), "(") {
            continue;
        }
        let col = if is_name(ks.get(i + 2)) && is(ks.get(i + 3), ".") { i + 4 } else { i + 2 };
        if !is_word(ks.get(col), &["shape"]) || !is(ks.get(col + 1), ",") {
            continue;
        }
        let Some((scope, end)) = list_of(&ks, i) else { continue };
        if is_ours(&ks, end, scope, &sql[ks[i + 2].at..ks[col].end]) {
            out += &format!("{}_shape", &sql[from..ks[col].at]);
            from = ks[col].end;
        }
    }
    (from > 0).then(|| out + &sql[from..])
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folded_test_keeps_itself_beside_a_folded_tag_is() {
        let is = |s: &str| tag_eq_as_tag_is(s);
        assert_eq!(is("select 1 from pois where lower(tags ->> 'name') = 'otter  Lake'"), "select 1 from pois where (tag_is(tags, 'name^=otter lake') and lower(tags ->> 'name') = 'otter  Lake')");
        assert_eq!(is("select 1 from pois p where 'X' = upper(p.tags ->> 'ref') and lat > 1"), "select 1 from pois p where (tag_is(p.tags, 'ref^=x') and 'X' = upper(p.tags ->> 'ref')) and lat > 1");
        assert_eq!(is("select 1 from pois where tags ->> 'brand' like 'Tim Hortons'"), "select 1 from pois where (tag_is(tags, 'brand^=tim hortons') and tags ->> 'brand' like 'Tim Hortons')");
        for s in [
            "select 1 from pois where tags ->> 'brand' like 'Tim%'",
            "select 1 from pois where tags ->> 'brand' like 'Tim_Hortons'",
            "select 1 from pois where tags ->> 'brand' like 'x' escape '!'",
            "select 1 from pois where lower(tags ->> 'name') = '  '",
            "select 1 from pois where lower(tags ->> 'name') || 'a' = 'x'",
            "select 1 from pois where lower(tags ->> 'k^') = 'x'",
        ] {
            assert_eq!(is(s), s, "{s}");
        }
    }

    #[test]
    fn a_count_as_a_sum_only_where_each_row_is_just_counted() {
        let sum = |s: &str| count_as_sum(s);
        assert_eq!(sum("select count(1) from pois where lat > 1;").unwrap(), "select coalesce(sum(_count), 0) from pois where lat > 1;");
        assert_eq!(sum("SELECT COUNT(*) AS n FROM pois WHERE within(geom, 'a or b') and lon between :w and 3").unwrap(), "SELECT coalesce(sum(_count), 0) AS n FROM pois WHERE within(geom, 'a or b') and lon between :w and 3");
        for s in [
            "select count(1) from pois",
            "select count(name) from pois where lat > 1",
            "select count(1), 2 from pois where lat > 1",
            "select count(1) from pois p where lat > 1",
            "select count(1) from pois, names where lat > 1",
            "select count(1) from pois where lat > 1 or lon > 1",
            "select count(1) from pois where lat > 1 and random() > 0",
            "select count(1) from pois where lat > 1 and \"random\"() > 0",
            "select count(1) from pois where lat > 1 group by name",
            "select count(1) from pois where lat > (select 1)",
            "select count(1) from pois where lat > 1 limit 0",
            "select count(1) from pois where lat > 1; select 2",
        ] {
            assert_eq!(sum(s), None, "{s}");
        }
    }
    #[test]
    fn a_count_by_tags_only_where_a_row_may_stand_for_many() {
        for (q, to) in [
            ("select tags ->> 'a', count(1) from pois where lat > 1 group by 1;", "select tags ->> 'a', sum(_count) from pois where lat > 1 group by 1;"),
            ("select p.tags ->> 'a' k, COUNT(*) AS n from pois p group by K having count(*) > 5 order by count(*) desc, k limit 5", "select p.tags ->> 'a' k, sum(_count) AS n from pois p group by K having sum(_count) > 5 order by sum(_count) desc, k limit 5"),
            ("select lower(tags ->> 'a') as l, count(*) * 2 from pois where within(geom, 'a or b') group by l", "select lower(tags ->> 'a') as l, sum(_count) * 2 from pois where within(geom, 'a or b') group by l"),
            ("select count(*) from pois group by tags ->> 'a', tags ->> 'b' order by tags ->> 'b'", "select sum(_count) from pois group by tags ->> 'a', tags ->> 'b' order by tags ->> 'b'"),
            ("select name n, count(*) from pois group by name order by p.name", "select nullif(tags ->> 'name', '') n, sum(_count) from pois group by nullif(tags ->> 'name', '') order by nullif(p.tags ->> 'name', '')"),
            ("select tags ->> 'a', count(tags ->> 'b') from pois group by 1", "select tags ->> 'a', sum(case when (tags ->> 'b') is not null then _count else 0 end) from pois group by 1"),
            ("select count(*), count(p.name), count(distinct tags ->> 'b'), max(tags ->> 'c') from pois p where lat > 1", "select coalesce(sum(_count), 0), coalesce(sum(case when (nullif(p.tags ->> 'name', '')) is not null then _count else 0 end), 0), _distinct( tags ->> 'b'), max(tags ->> 'c') from pois p where lat > 1"),
            ("select distinct tags ->> 'a', name from pois where lat > 1; ", "select distinct tags ->> 'a', nullif(tags ->> 'name', '') from pois where lat > 1 order by 1, 2; "),
            ("select count(distinct p.name), count(DISTINCT lower(name)) from pois p", "select _distinct( nullif(p.tags ->> 'name', '')), count(DISTINCT lower(nullif(tags ->> 'name', ''))) from pois p"),
            ("select distinct tags ->> 'a' a from pois order by a limit 5", "select distinct tags ->> 'a' a from pois order by a limit 5"),
        ] {
            assert_eq!(counts_by_tags(q).as_deref(), Some(to), "{q}");
        }
        for q in [
            // (Another's value, one of many: which, SQLite says.)
            "select tags ->> 'a', tags ->> 'b', count(*) from pois group by 1",
            "select lower(tags ->> 'a') l, tags ->> 'a', count(*) from pois group by l",
            "select tags ->> 'a', count(*) from pois group by 1 order by tags ->> 'b'",
            "select tags ->> 'a', count(*) from pois",
            "select tags ->> 'a', count(*), avg(lat) from pois group by 1",
            "select tags ->> 'a', count(tags ->> 'b'), tags ->> 'b' from pois group by 1",
            "select tags ->> 'a', name, count(*) from pois group by 1",
            "select lower(tags ->> 'a') as name, count(*) from pois group by name",
            "select lower(tags ->> 'a') name, count(*) from pois group by 1",
            "select count(name) from pois where name like 'x%'",
            "select tags ->> 'a', max(lat, 5), count(*) from pois group by 1",
            "select tags ->> 'a', min(lat) from pois group by 1",
            "select tags, count(*) from pois group by 1",
            "select tags ->> 'a', count(tags) from pois group by 1",
            "select distinct tags ->> 'a' from pois limit 5",
            "select distinct tags ->> 'a', lat from pois",
            "select distinct tags ->> 'a' from pois order by tags ->> 'b'",
            "select distinct * from pois",
            "select distinct tags ->> 'a', count(*) from pois group by 1",
            "select count(*) from pois",
            "select tags ->> 'a', count(distinct lat) from pois group by 1",
            "select tags ->> 'a', count(*), group_concat('x') from pois group by 1",
            "select tags ->> 'a', count(*), sum(1) from pois group by 1",
            "select tags ->> 'a', count(*) from pois where random() > 0 group by 1",
            "select tags ->> 'a', count(*) from pois where lat > 1 or lon > 1 group by 1",
            "select tags ->> 'a', count(*) from pois where name = 'x' group by 1",
            "select tags ->> 'a', count(*) from pois, names group by 1",
            "select tags ->> 'a', count(*) from pois a join pois b on a.osm = b.osm group by 1",
            "select tags ->> 'a', count(*) from pois where rowid > 5 group by 1",
            "select tags ->> 'a', count(*) from (select * from pois) group by 1",
            "select tags ->> 'a', count(*), sum(count(*)) over () from pois group by 1",
            "select address is null, count(*) from pois where address match 'a b' group by 1",
            "select tags ->> 'a', count(*) from pois group by 1 order by max(tile)",
            "select tags ->> 'a', count(*) filter (where lat > 1) from pois group by 1",
            "select tags ->> 'a', count(*) from pois group by 3",
        ] {
            assert_eq!(counts_by_tags(q), None, "{q}");
        }
    }
    #[test]
    fn rows_are_alike_only_where_nothing_tells_them_apart() {
        for (q, alike) in [
            ("select _t0 from pois where has_tag(tags, 'a')", true),
            ("select (+_t0) from pois where tag_is(tags, 'a=b')", true),
            ("select upper(p._t0) x from pois as p where has_tag(p.tags, 'a') order by 1 limit 5;", true),
            ("select _t0, tags from pois where has_tag(tags, 'a')", false),
            ("select _t0, p.\"tags\" from pois p where has_tag(tags, 'a')", false),
            ("select _t0, rowid from pois", false),
            ("select _t0, \"OID\" from pois", false),
            ("select _t0 from pois where _t0 = 'b' or _t0 = 'c'", false),
            ("select _t0 from pois, names", false),
            ("select _t0 from names", false),
            ("select _t0 from (select * from pois)", false),
            ("select 1", false),
        ] {
            assert_eq!(rows_alike(q), alike, "{q}");
        }
    }
    #[test]
    fn a_limit_may_stop_a_join_but_not_what_takes_every_row() {
        for (q, may) in [
            ("select w.osm from pois r, json_each(r.members) m join pois w on w.osm = m.value ->> 'osm' limit 10", true),
            ("select k.osm from pois k where exists (select 1 from pois w where w.name = k.name) order by 1", true),
            ("select r.osm, sum(line_length(w.shape)) from r join pois w on w.osm = r.m group by 1 limit 10", false),
            ("select w.osm from r join pois w on w.osm = r.m order by 1 limit 10", false),
            ("select w.osm from r join pois w on w.osm = r.m where w.name = 'limit'", false),
        ] {
            assert_eq!(may_stop(q), may, "{q}");
        }
    }
    #[test]
    fn a_limit_ends_one_plain_select() {
        for (q, stops) in [
            ("select * from pois where not name is null limit 10", true),
            ("SELECT osm, area(shape) FROM pois WHERE length(name) > 3 LIMIT 1 offset 2;", true),
            ("select \"order\", count from pois where name = 'group by' limit 3 -- distinct", true),
            ("select * from pois where not name is null", false),
            ("select * from pois order by length(name) limit 10", false),
            ("select count(*) from pois limit 10", false),
            ("select distinct name from pois limit 10", false),
            ("select a.osm from pois a join pois b on a.name = b.name limit 10", false),
            ("select * from (select * from pois limit 10)", false),
        ] {
            assert_eq!(stops_early(q), stops, "{q}");
        }
    }

    #[test]
    fn simplifys_shape_is_handed_over_only_where_its_pois_own() {
        for (q, to) in [
            ("select name, simplify(shape, 500) as shape from pois where osm = 'r1'", Some("select name, simplify(_shape, 500) as shape from pois where osm = 'r1'")),
            ("select area(Simplify( p.shape , :m)) from names n join pois p on p.osm = n.osm", Some("select area(Simplify( p._shape , :m)) from names n join pois p on p.osm = n.osm")),
            ("select 1 from (select simplify(shape, 5), simplify(\"P\".shape, 6) from pois p) x", Some("select 1 from (select simplify(_shape, 5), simplify(\"P\"._shape, 6) from pois p) x")),
            ("select simplify(shape, 5) from x union all select simplify(shape, 5) from pois", Some("select simplify(shape, 5) from x union all select simplify(_shape, 5) from pois")),
            ("with x as (select shape from pois) select simplify(shape, 5) from x", None),
            ("select (select simplify(shape, 5) from x) from pois", None),
            ("select simplify(x.shape, 5) from pois p, x", None),
            ("select simplify(shape, 5) from x where 1 in (select 1 from pois)", None),
            ("select shape from pois where area(simplify(shape, 5)) > 1", None),
            ("select geom as shape from pois order by simplify(shape, 5)", None),
            ("select simplify(geom, 5), simplify(collect(shape), 5), 'simplify(shape, 5)' from pois", None),
            ("select simplify(shape, 5)", None),
        ] {
            assert_eq!(simplify_as_handed(q).as_deref(), to, "{q}");
        }
    }

    #[test]
    fn an_or_beside_an_and_is_not_split_by_it() {
        const OR: &str = "tags ->> 'a' = 'b' or tags ->> 'a' = 'c'";
        for (q, split) in [
            (format!("select 1 from pois where {OR} and lat > 1"), false),
            (format!("select 1 from pois where lat > 1 and {OR}"), false),
            (format!("select 1 from pois where lat between 1 and 2 and {OR}"), false),
            (format!("select 1 from x join pois on {OR} and lat > 1 where x.a = 1"), false),
            (format!("select 1 from pois where ({OR}) and lat > 1"), true),
            (format!("select 1 from pois where {OR}"), true),
            (format!("select 1 from x join pois on {OR} where x.a = 1 and x.b = 2"), true),
        ] {
            assert_eq!(tag_tests_as_tag_col(&q, true).contains("_tag in"), split, "{q}");
        }
    }

    #[test]
    fn an_or_of_places_is_one_place() {
        for (q, to) in [
            ("select 1 from pois where within(geom, 'A') or within(geom, 'B''s')", "select 1 from pois where _place = '[\"A\",\"B''s\"]'"),
            ("select 1 from pois p where (within(p.geom, 'A') or (within(p.geom, 'r5'))) and lat > 3", "select 1 from pois p where (p._place = '[\"A\",\"r5\"]') and lat > 3"),
        ] {
            assert_eq!(places_as_one(q), to);
        }
        for q in [
            "select 1 from pois where within(geom, 'A')",
            "select 1 from pois where within(geom, 'A') or lat > 3",
            "select 1 from pois where within(geom, 'A') or within(geom, :b)",
            "select 1 from pois where within(geom, 'A') or within(geom, '{\"type\":\"Point\"}')",
            "select 1 from pois where within(geom, 'A') or intersects(shape, 'B')",
            "select 1 from pois where not within(geom, 'A') or within(geom, 'B')",
            "select 1 from pois where within(geom, 'A') or within(geom, 'B') and lat > 3",
            "select 1 from names where within(geom, 'A') or within(geom, 'B')",
            "select 1 from pois a, pois b where within(a.geom, 'A') or within(b.geom, 'B')",
            "select within(geom, 'A') or within(geom, 'B') from pois",
        ] {
            assert_eq!(places_as_one(q), q);
        }
    }

    #[test]
    fn shapes_only_handed_back() {
        for q in ["select * from pois where osm = 'r1'", "select name, shape from pois order by _area desc limit 10;", "select p.name, p.shape as s, n.name from pois p join names n on n.osm = p.osm", "select name, \"shape\" x, area_m2 from pois", "select name from pois"] {
            assert!(shapes_only_given(q), "{q}");
        }
        for q in ["select area(shape) from pois", "select shape from pois where length(shape) > 5", "select shape s from pois order by s", "select shape || '' from pois", "select distinct shape from pois", "select * from pois order by 9", "select * from pois order by name, 9 desc", "select * from (select * from pois)", "select shape from pois union select 1", "create table t as select * from pois", "select (shape) from pois", "select * from pois p join names n on intersects(p.shape, n.geom)", "with x as (select 1) select * from pois", "select count(*) from pois group by shape", "select 1; select * from pois"] {
            assert!(!shapes_only_given(q), "{q}");
        }
    }
    #[test]
    fn not_is_null_is_is_not_null() {
        for (cond, to) in [
            ("not tags ->> 'a' is null", "(tags ->> 'a' is not null)"),
            ("NOT p.tags->>'a' IS NULL and lat > 1", "(p.tags->>'a' is not null) and lat > 1"),
            ("lat > 1 and not (tags ->> 'a' is null)", "lat > 1 and (tags ->> 'a' is not null)"),
            ("(not (tags ->> 'a') isnull or not json_extract(tags, '$.b') is null)", "(((tags ->> 'a') is not null) or (json_extract(tags, '$.b') is not null))"),
            ("lat between 0 and not tags ->> 'a' is null", "lat between 0 and (tags ->> 'a' is not null)"),
        ] {
            assert_eq!(not_null_as_said(&format!("select 1 from pois p where {cond}")), format!("select 1 from pois p where {to}"));
        }
        // (Something else asked of it, or of something else; or a column, whose name it is.)
        for q in ["select not tags ->> 'a' is null from pois", "select 1 from pois where not tags ->> 'a' is null = 0", "select 1 from pois where not (tags ->> 'a' is null or lat > 1)", "select 1 from pois where not tags ->> 'a' is not null", "select 1 from pois where not name is null", "select 1 from pois where 1 = not tags ->> 'a' is null"] {
            assert_eq!(not_null_as_said(q), q);
        }
    }

    #[test]
    fn a_hidden_column_is_of_its_own_select() {
        let to = |q: &str| tag_tests_as_tag_col(q, true);
        const T: &str = "tags ->> 'a' in ('b', 'c')";
        for (q, ours) in [
            (format!("select 1 from pois where {T}"), true),
            (format!("select 1 from pois where ({T}) and name = 'x'"), true),
            (format!("select 1 from (select 1) x, pois where {T}"), true),
            (format!("select 1 from x join pois on {T}"), true),
            (format!("select 1 from p where {T}"), false),
            (format!("select (select 1 from p where ({T})) from pois"), false),
            (format!("select 1 from (select * from pois) where {T}"), false),
            (format!("select 1 from pois union all select 1 from p where {T}"), false),
            (format!("select 1 from pois x where x.{T}"), true),
            (format!("select 1 from q, pois as \"X\" where x.{T}"), true),
            (format!("select 1 from pois where pois.{T}"), true),
            (format!("select 1 from pois x where (select 1 from p where x.{T})"), true),
            (format!("select 1 from pois x where (select 1 from p x where x.{T})"), false),
            (format!("select 1 from pois x where (select 1 from (select 2) as x where x.{T})"), false),
            (format!("select 1 from pois p where (select 1 from p where p.{T})"), false),
        ] {
            assert_eq!(to(&q).contains("_tag in"), ours, "{q}\n{}", to(&q));
        }
        assert_eq!(to("select 1 from pois where within(geom, 'K') and (name = 'a' or name = 'b')"), "select 1 from pois where _place = 'K' and (name = 'a' or name = 'b')");
        for q in ["select 1 from pois where within(geom, 'K') and name = 'a'", "select 1 from p where within(geom, 'K') and (name = 'a' or name = 'b')", "select 1 from pois where within(geom, x) and (name = 'a' or name = 'b')"] {
            assert_eq!(to(q), q);
        }
    }
}
