// SPDX-License-Identifier: AGPL-3.0-only
//! What a query asks of pois' tags and shape, asked of hidden columns instead (#1173, #1174): a
//! tag's value and a shape's numbers as they are, with no JSON written and parsed for each row.
//!   tags ->> 'key', json_extract(tags, '$.key')   as  (+_t0), of the keys returned
//!   area(shape)                                    as  _area: a column, so one to sort by
//!   line_length(shape)                             as  _length: the same
//!   road_length(shape), hull(shape), …             as  road_length(_shape_bin), …
//!   json_extract(shape, '$.type')                  as  shape_type(_shape_bin)
//! SQLite says which columns a query reads, not what for: hence by its text, and only where that
//! tags or shape can be nothing but pois' own. Any other is left as it is.
use crate::tagsql::{conditions, is_name, is_word, tag_value, tokens, unquote, Token, K};

/// How many _t columns there are.
pub const KEYS: usize = 8;
/// (simplify() has its own, tagsql.rs.)
/// The functions that take a shape in their first argument (FIRST), or in their first two.
const FIRST: &[&str] = &["line_length", "road_length", "area", "centroid", "hull", "collect", "intersects"];
const EITHER: &[&str] = &["distance", "dwithin"];
/// What starts a clause after a from, and what may come after a table that's no alias of it.
const CLAUSES: &[&str] = &["where", "group", "order", "limit", "having", "window", "returning"];
const NO_ALIAS: &[&str] = &["where", "group", "order", "limit", "having", "window", "returning", "join", "inner", "left", "right", "full", "cross", "outer", "natural", "on", "using", "indexed", "not", "union", "except", "intersect"];
/// What may come before a column that's read: anything else may be naming one.
pub const BEFORE: &[&str] = &["select", "distinct", "all", "where", "on", "and", "or", "not", "when", "then", "else", "case", "having", "by", "in", "like", "glob", "between", "is", "limit", "offset", "escape", "from"];

struct Source {
    pois: bool,
    /// nearest(), whose rows are pois' too: of the hidden columns, it has _area and _length alone.
    near: bool,
    /// What it's of, in lower case (none: a select's).
    table: String,
    name: String,
}
pub struct Query<'a> {
    pub ks: Vec<Token<'a>>,
    /// The bracket each token is in.
    up: Vec<Option<usize>>,
}
fn bare(k: &Token) -> String {
    if k.t == K::Ident { unquote(k.s) } else { k.s.to_string() }.to_lowercase()
}
fn op(k: Option<&Token>, s: &str) -> bool {
    k.is_some_and(|k| k.t == K::Op && k.s == s)
}
impl<'a> Query<'a> {
    /// None: a bracket shut that wasn't open.
    pub fn of(sql: &'a str) -> Option<Query<'a>> {
        let ks = tokens(sql);
        let (mut up, mut open) = (Vec::with_capacity(ks.len()), Vec::new());
        for (i, k) in ks.iter().enumerate() {
            // (A bracket's ( and ) are in the one round it.)
            if op(Some(k), ")") {
                open.pop()?;
            }
            up.push(open.last().copied());
            if op(Some(k), "(") {
                open.push(i);
            }
        }
        Some(Query { ks, up })
    }
    /// The table a geom is of (its tokens: geom, or p.geom), and whether it's its own select's, not
    /// one round that. None: not sure.
    fn table_of(&self, from: usize, to: usize) -> Option<(String, bool)> {
        let (mut bracket, mut at) = self.select_of(from);
        if from == to {
            let mut s = self.sources(bracket, at)?;
            return (s.len() == 1).then(|| (s.remove(0).table, true));
        }
        let (name, mut own) = (bare(&self.ks[from]), true);
        loop {
            let mut named: Vec<Source> = self.sources(bracket, at)?.into_iter().filter(|s| s.name == name).collect();
            if !named.is_empty() {
                return (named.len() == 1).then(|| (named.remove(0).table, own));
            }
            (bracket, at) = self.select_of(bracket?);
            own = false;
        }
    }
    /// The bracket of the select a token is in (None: it's in none), and the token, or the bracket
    /// that it's in, straight in that.
    fn select_of(&self, mut i: usize) -> (Option<usize>, usize) {
        while let Some(p) = self.up[i] {
            if is_word(self.ks.get(p + 1), &["select", "with", "values"]) {
                return (Some(p), i);
            }
            i = p;
        }
        (None, i)
    }
    /// The tables of the from of a select, by the bracket it's in and a token straight in that
    /// (of a union's, the one with it). None: not sure what they are.
    fn sources(&self, bracket: Option<usize>, at: usize) -> Option<Vec<Source>> {
        let ks = &self.ks;
        let all: Vec<usize> = (bracket.map_or(0, |b| b + 1)..ks.len()).filter(|&i| self.up[i] == bracket).collect();
        let me = all.iter().position(|&i| i == at)?;
        let joins = |i: &usize| is_word(ks.get(*i), &["union", "except", "intersect"]);
        let from = all[..me].iter().rposition(|i| joins(i)).map_or(0, |n| n + 1);
        let to = all[me..].iter().position(|i| joins(i)).map_or(all.len(), |n| me + n);
        let arm = &all[from..to];
        // (is distinct from: not one.)
        let Some(f) = (0..arm.len()).find(|&n| is_word(ks.get(arm[n]), &["from"]) && !(arm[n] > 0 && is_word(ks.get(arm[n] - 1), &["distinct"]))) else { return Some(Vec::new()) };
        let end = (f + 1..arm.len()).find(|&n| is_word(ks.get(arm[n]), CLAUSES)).unwrap_or(arm.len());
        let list = &arm[f + 1..end];
        let mut out = Vec::new();
        for n in 0..list.len() {
            if n > 0 && !op(ks.get(list[n - 1]), ",") && !is_word(ks.get(list[n - 1]), &["join"]) {
                continue;
            }
            // (A bracket: its ( and ) are straight in this, what's in it isn't.)
            let mut next = n + 1;
            let mut source = Source { pois: false, near: false, table: String::new(), name: String::new() };
            if op(ks.get(list[n]), "(") {
                if !is_word(ks.get(list[n] + 1), &["select", "with", "values"]) {
                    return None;
                }
                next = n + 2;
            } else {
                let k = &ks[list[n]];
                if !is_name(Some(k)) {
                    return None;
                }
                source = Source { pois: bare(k) == "pois", near: false, table: bare(k), name: bare(k) };
                if op(list.get(n + 1).map(|&i| &ks[i]), ".") {
                    source = Source { pois: false, near: false, table: String::new(), name: bare(ks.get(*list.get(n + 2)?)?) };
                    next = n + 3;
                } else if op(list.get(n + 1).map(|&i| &ks[i]), "(") {
                    source.pois = false;
                    source.near = source.name == "nearest";
                    source.table.clear();
                    next = n + 3;
                }
            }
            let token = |n: usize| list.get(n).map(|&i| &ks[i]);
            next += is_word(token(next), &["as"]) as usize;
            if let Some(k) = token(next).filter(|k| (is_name(Some(k)) || k.t == K::Str) && !is_word(Some(k), NO_ALIAS)) {
                source.name = if k.t == K::Str { unquote(k.s).to_lowercase() } else { bare(k) };
            }
            out.push(source);
        }
        Some(out)
    }
    /// Whether a column (its tokens: tags, or p.tags) is surely pois' own.
    pub fn is_ours(&self, from: usize, to: usize) -> bool {
        self.is_of(from, to, |s| s.pois)
    }
    /// Whether a tags (its tokens: tags, or p.tags) is surely pois', or a with's that has them as they
    /// are: JSON whose every value is text.
    pub fn has_text_tags(&self, from: usize, to: usize) -> bool {
        self.is_of(from, to, |s| s.pois || s.near || self.is_with(&s.table)) && self.tags_as_read()
    }
    /// Whether a table is one of the query's withs. (One with its columns named may call anything tags.)
    fn is_with(&self, table: &str) -> bool {
        (1..self.ks.len()).any(|i| {
            bare(&self.ks[i]) == table && (is_word(self.ks.get(i - 1), &["with", "recursive"]) || op(self.ks.get(i - 1), ","))
                && is_word(self.ks.get(i + 1), &["as"]) && (op(self.ks.get(i + 2), "(") || is_word(self.ks.get(i + 2), &["materialized", "not"]))
        })
    }
    /// Nothing else is called tags in it: json_object(…) as tags.
    fn tags_as_read(&self) -> bool {
        let ks = &self.ks;
        (0..ks.len()).filter(|&i| bare(&ks[i]) == "tags" && ks[i].t != K::Str).all(|i| {
            i == 0 || ks[i - 1].t == K::Op && ks[i - 1].s != ")" || is_word(ks.get(i - 1), BEFORE)
        })
    }
    fn is_of(&self, from: usize, to: usize, ours: impl Fn(&Source) -> bool) -> bool {
        let (mut bracket, mut at) = self.select_of(from);
        if from == to {
            // (In its own select's. One that isn't may be another's, or a select's round it.)
            return self.sources(bracket, at).is_some_and(|s| s.iter().any(ours));
        }
        let name = bare(&self.ks[from]);
        loop {
            let Some(sources) = self.sources(bracket, at) else { return false };
            let named: Vec<&Source> = sources.iter().filter(|s| s.name == name).collect();
            if !named.is_empty() {
                return named.len() == 1 && ours(named[0]);
            }
            let Some(b) = bracket else { return false };
            (bracket, at) = self.select_of(b);
        }
    }
}

/// What a column written of.name may be of, where it is: each source of its select, then of those round
/// it, by what it's called there and the table it is (none: a select's), in lower case. None: not sure.
pub fn in_scope(sql: &str, of: &str, name: &str) -> Option<Vec<(String, String)>> {
    let q = Query::of(sql)?;
    let is = |i: usize, s: &str| q.ks.get(i).is_some_and(|k| bare(k) == s.to_lowercase());
    let i = (0..q.ks.len()).find(|&i| is(i, of) && op(q.ks.get(i + 1), ".") && is(i + 2, name) && !op(i.checked_sub(1).map(|p| &q.ks[p]), "."))?;
    let (mut out, (mut bracket, mut at)) = (Vec::new(), q.select_of(i));
    loop {
        out.extend(q.sources(bracket, at)?.into_iter().filter(|s| !s.name.is_empty()).map(|s| (s.name, s.table)));
        let Some(b) = bracket else { return Some(out) };
        (bracket, at) = q.select_of(b);
    }
}

/// Of a within(ss.geom, other.shape) that asks which of pois' shapes a point is in, there being some
/// said of ss, but not where other is: "ss.geom" and "other.shape". (within() looks up the points of a
/// shape alone; intersects(other.shape, ss.geom) the shapes of a point.)
pub fn shapes_round_a_point(sql: &str) -> Option<(&str, &str)> {
    let q = Query::of(sql)?;
    let ks = &q.ks;
    // (A column as p.geom, from here on: what's called p.)
    let col = |i: usize, c: &str| (is_name(ks.get(i)) && op(ks.get(i + 1), ".") && ks.get(i + 2).is_some_and(|k| is_name(Some(k)) && bare(k) == c)).then(|| bare(&ks[i]));
    let conds = conditions(ks);
    // (A function's of a column, f(p.geom, …: what's called p.)
    let of = |a: usize, f: &str, c: &str| if is_word(ks.get(a), &[f]) && op(ks.get(a + 1), "(") && op(ks.get(a + 5), ",") { col(a + 2, c) } else { None };
    conds.iter().find_map(|&(a, b, _)| {
        let point = of(a, "within", "geom")?;
        let shape = col(a + 6, "shape").filter(|s| *s != point && op(ks.get(a + 9), ")") && a + 10 == b)?;
        if !q.table_of(a + 6, a + 8).is_some_and(|t| t.0 == "pois") {
            return None;
        }
        // (A table's all there is, if nothing's said of which: a select's rows are some.)
        let some = !POINTS.contains(&&*q.table_of(a + 2, a + 4)?.0) || conds.iter().any(|&(x, _, _)| {
            let id = col(x, "osm").is_some_and(|p| p == point) && (op(ks.get(x + 3), "=") || op(ks.get(x + 3), "==") || is_word(ks.get(x + 3), &["in"]));
            id || x != a && of(x, "within", "geom").is_some_and(|p| p == point)
        });
        let placed = conds.iter().any(|&(x, _, _)| of(x, "within", "geom").or_else(|| of(x, "intersects", "shape")).is_some_and(|p| p == shape));
        (some && !placed).then(|| (&sql[ks[a + 2].at..ks[a + 4].end], &sql[ks[a + 6].at..ks[a + 8].end]))
    })
}

/// The tables whose geom is a point, or none; and those of them that within() is handed to.
const POINTS: &[&str] = &["pois", "names", "addresses", "crossings"];
const TAKES: &[&str] = &["pois"];
/// Each dwithin(a.geom, b.geom, 100) that a where or an on asks, with a circle round the one that
/// the other is in, a little wider: a join reads what's near, and dwithin still says (#1211).
/// The other may be a shape (b.shape, a river's): what's within so many metres of it (#1271).
/// Or it's what's no row's of that table: a shape as it's written, a parameter, another table's
/// column, a (select …), a function of those (#1452).
/// Of a table's shape, what of its shapes a circle of twice the metres meets (#1453): distance() is by
/// the latitude midway up both, so of a long one it may say as little as half what it is.
/// And each distance(a.geom, b.geom) < 100, <= 100, or 100 > it, the same (#1394). (is_text: whether a
/// parameter's value is text, that every distance is under: no circle for that.)
pub fn near_as_circle(sql: &str, is_text: impl Fn(&str) -> bool) -> Option<String> {
    let q = Query::of(sql)?;
    let ks = &q.ks;
    // (Something else called one of those.)
    if ks.iter().enumerate().any(|(i, k)| is_name(Some(k)) && POINTS.contains(&&*bare(k)) && is_word(ks.get(i + 1), &["as"]) && (op(ks.get(i + 2), "(") || is_word(ks.get(i + 2), &["not", "materialized"]))) {
        return None;
    }
    let (mut out, mut done) = (String::new(), 0);
    for (a, b, _) in conditions(ks) {
        // (A geom or shape column: its text, whether a geom, its table and whether this select's
        // (None: not known), where it ends, and what it's of (none: unqualified).)
        let col = |i: usize| {
            let to = if op(ks.get(i + 1), ".") { i + 2 } else { i };
            let k = ks.get(to).filter(|k| is_name(Some(k)) && ["geom", "shape"].contains(&&*bare(k)))?;
            // (A bare one beside other tables is of the one that has it: another with one too is an error.)
            let of = if to > i { q.table_of(i, to) } else {
                let (bracket, at) = q.select_of(i);
                let has = if bare(k) == "geom" { POINTS } else { TAKES };
                q.sources(bracket, at).and_then(|mut l| { if l.len() > 1 { l.retain(|s| has.contains(&&*s.table)); } (l.len() == 1).then(|| (l.remove(0).table, true)) })
            };
            Some((&sql[ks[i].at..k.end], bare(k) == "geom", of, to + 1, (to > i).then(|| bare(&ks[i]))))
        };
        // (Or what's another's, as a column's said, up to the comma or bracket after it.)
        let side = |i: usize| col(i).filter(|c| op(ks.get(c.3), ",") || op(ks.get(c.3), ")")).or_else(|| {
            // (The bracket that shuts the one it's in is outside it.)
            let end = (i..b).find(|&j| q.up[j] == q.up[i] && op(ks.get(j), ",") || q.up[i].is_some_and(|u| j > u && q.up[j] == q.up[u]) && op(ks.get(j), ")"))?;
            let one = end == i + 1 && (matches!(ks[i].t, K::Str | K::Param) || is_name(ks.get(i)));
            let column = end == i + 3 && is_name(ks.get(i)) && op(ks.get(i + 1), ".") && is_name(ks.get(i + 2));
            let select = op(ks.get(i), "(") && is_word(ks.get(i + 1), &["select"]) && q.up[end - 1] == q.up[i];
            // (around('…', 5): of no column.)
            let made = is_name(ks.get(i)) && op(ks.get(i + 1), "(") && op(ks.get(end - 1), ")") && (i..end).all(|j| !is_name(ks.get(j)) || op(ks.get(j + 1), "("));
            (one || column || select || made).then(|| (&sql[ks[i].at..ks[end - 1].end], false, None, end, column.then(|| bare(&ks[i]))))
        });
        let near = (|| {
            // (100 > distance(…): it's after the >.)
            let turned = op(ks.get(a + 1), ">") || op(ks.get(a + 1), ">=");
            let f = if turned { a + 2 } else { a };
            let by_distance = is_word(ks.get(f), &["distance"]);
            if !(by_distance || !turned && is_word(ks.get(f), &["dwithin"])) || !op(ks.get(f + 1), "(") {
                return None;
            }
            let (x, geom_x, of_x, i, by_x) = side(f + 2)?;
            let (y, geom_y, of_y, j, by_y) = side(i + 1).filter(|_| op(ks.get(i), ","))?;
            // (Its metres, and where the condition ends.)
            let (m, end) = if !by_distance {
                (j + 1, if op(ks.get(j), ",") && op(ks.get(j + 2), ")") { j + 3 } else { return None })
            } else if turned {
                (a, j + 1)
            } else {
                (j + 2, if op(ks.get(j + 1), "<") || op(ks.get(j + 1), "<=") { j + 3 } else { return None })
            };
            let m = ks.get(m).filter(|m| end == b && op(ks.get(if by_distance { j } else { j + 2 }), ")") && matches!(m.t, K::Num | K::Param))?;
            if by_distance && m.t == K::Param && is_text(m.s.trim_start_matches(':')) {
                return None;
            }
            // (One row's own two: none's the other's.)
            if x == y || by_x == by_y && (by_x.is_some() || col(f + 2).is_some() && col(i + 1).is_some()) {
                return None;
            }
            // (A circle round the other, or what's near its shape, for a table of this select's that takes it.)
            let round = |x: &str, geom: bool, of: &Option<(String, bool)>, y: &str| match of {
                Some((t, true)) if TAKES.contains(&&**t) && geom => format!("within({x}, around({y}, {} * 1.001 + 1)) and ", m.s),
                Some((t, true)) if TAKES.contains(&&**t) => format!("intersects({x}, around({y}, {} * 2 + 1)) and ", m.s),
                _ => String::new(),
            };
            Some(round(y, geom_y, &of_y, x) + &round(x, geom_x, &of_x, y))
        })();
        if let Some(near) = near.filter(|n| !n.is_empty()) {
            out += &sql[done..ks[a].at];
            out += &near;
            done = ks[a].at;
        }
    }
    (!out.is_empty()).then(|| out + &sql[done..])
}

/// Each shared_node_count(a.osm, b.osm), or … > 0, >= 2, that a where or an on asks, with a bare one
/// before it of either order: SQLite hands a table a function that's a condition by itself, whose
/// first argument is its column, so either may be the one looked up (#1351, shares.rs).
pub fn shares_either_way(sql: &str) -> Option<String> {
    let q = Query::of(sql)?;
    let ks = &q.ks;
    let (mut out, mut done) = (String::new(), 0);
    for (a, b, _) in conditions(ks) {
        if !is_word(ks.get(a), &[crate::shares::NAME]) || !op(ks.get(a + 1), "(") {
            continue;
        }
        let Some(end) = (a + 2..b).find(|&i| op(ks.get(i), ")") && q.up[i] == q.up[a]) else { continue };
        let commas: Vec<usize> = (a + 2..end).filter(|&i| op(ks.get(i), ",") && q.up[i] == Some(a + 1)).collect();
        let &[comma] = &commas[..] else { continue };
        if comma == a + 2 || comma + 1 == end {
            continue;
        }
        // (At least one: so it shares any.)
        let n = ks.get(end + 2).filter(|k| k.t == K::Num && end + 3 == b).and_then(|k| k.s.parse::<f64>().ok());
        let some = end + 1 == b || n.is_some_and(|n| match ks[end + 1].s { ">" => n >= 0.0, ">=" | "=" | "==" => n > 0.0, "<>" | "!=" => n == 0.0, _ => false });
        if !some {
            continue;
        }
        let said = |x: usize, y: usize| &sql[ks[x].at..ks[y - 1].end];
        let (x, y) = (said(a + 2, comma), said(comma + 1, end));
        let mut before = String::new();
        if end + 1 != b {
            before += &format!("{}({x}, {y}) and ", crate::shares::NAME);
        }
        if is_name(ks.get(comma + 1)) {
            before += &format!("{}({y}, {x}) and ", crate::shares::NAME);
        }
        out += &sql[done..ks[a].at];
        out += &before;
        done = ks[a].at;
    }
    (done > 0).then(|| out + &sql[done..])
}

/// The SQL with those of pois' (as above) of its hidden columns, and the keys its _t columns are
/// of. None: there are none, or it's a query this can't be sure of.
pub fn hidden(sql: &str) -> Option<(String, Vec<String>)> {
    // (What it makes, a view say, is read again by another query, whose keys are others.)
    if !is_word(tokens(sql).first(), &["select", "with", "values"]) {
        return None;
    }
    let q = Query::of(sql)?;
    let ks = &q.ks;
    let col = |k: Option<&Token>, name: &str| k.is_some_and(|k| matches!(k.t, K::Word | K::Ident) && bare(k) == name);
    let odd = ks.iter().enumerate().any(|(i, k)| {
        let (prev, next) = (i.checked_sub(1).map(|p| &ks[p]), ks.get(i + 1));
        let reads = col(Some(k), "tags") || col(Some(k), "shape");
        // (Columns joined by their names; one called by its expression's text.)
        is_word(Some(k), &["natural"])
            || k.t == K::Ident && (k.s.contains("->>") || k.s.contains('('))
            // (Something else called pois.)
            || col(Some(k), "pois") && (op(next, "(") || is_word(next, &["as"]) && (op(ks.get(i + 2), "(") || is_word(ks.get(i + 2), &["not", "materialized"])))
            // (Something else called tags or shape: … as tags, … tags. Or using (tags).)
            || reads && !prev.is_some_and(|p| p.t == K::Op && p.s != ")" || is_word(Some(p), BEFORE))
            || reads && q.up[i].is_some_and(|b| b > 0 && is_word(ks.get(b - 1), &["using"]))
    });
    if odd {
        return None;
    }
    let (mut out, mut from, mut i, mut keys) = (String::new(), 0, 0, Vec::<String>::new());
    while i < ks.len() {
        let prev = i.checked_sub(1).map(|p| &ks[p]);
        let said = (|| {
            // (By a tag's value. What binds as ->> does, or tighter, before it: another expression's. And
            // a collation after it is its operands', which a column isn't.)
            let tight = prev.is_some_and(|p| p.t == K::Op && ["||", "->", "->>", "-", "+", "~", "."].contains(&p.s));
            if !tight && !op(ks.get(i), "(") {
                if let Some(v) = tag_value(ks, i) {
                    let key = v.key.filter(|k| !k.is_empty() && !k.starts_with(['@', '[']) && !k.contains(['"', '\\']))?;
                    if is_word(ks.get(v.end), &["collate"]) || !q.is_ours(v.from, v.to) {
                        return None;
                    }
                    let n = keys.iter().position(|k| *k == key).unwrap_or(keys.len());
                    if n == KEYS {
                        return None;
                    }
                    if n == keys.len() {
                        keys.push(key);
                    }
                    // (+: a value, as ->>'s is, and no column that SQLite would hand pois a condition on.)
                    return Some((ks[i].at, ks[v.end - 1].end, format!("(+{}_t{n})", &sql[ks[v.from].at..ks[v.to].at])));
                }
            }
            if !col(ks.get(i), "shape") {
                return None;
            }
            let start = if op(prev, ".") && i >= 2 && is_name(ks.get(i - 2)) { i - 2 } else { i };
            let open = q.up[i].filter(|&b| b > 0 && ks[b - 1].t == K::Word)?;
            let f = ks[open - 1].s.to_lowercase();
            let (first, next) = (start == open + 1, ks.get(i + 1));
            let whole = first && (op(next, ")") || op(next, ","));
            let commas = (open + 1..start).filter(|&j| q.up[j] == Some(open) && op(ks.get(j), ",")).count();
            let second = commas == 1 && op(ks.get(start - 1), ",") && (op(next, ")") || op(next, ","));
            let of = &sql[ks[start].at..ks[i].at];
            if whole && f == "json_extract" && ks.get(i + 2).is_some_and(|k| k.s == "'$.type'") && op(ks.get(i + 3), ")") && q.is_ours(start, i) {
                return Some((ks[open - 1].at, ks[i + 3].end, format!("shape_type({of}_shape_bin)")));
            }
            let column = match &*f { "area" => "_area", "line_length" => "_length", _ => "" };
            if whole && !column.is_empty() && op(next, ")") && q.is_of(start, i, |s| s.pois || s.near) {
                return Some((ks[open - 1].at, ks[i + 1].end, format!("{of}{column}")));
            }
            // (An argument that's all there is before the next: of the two a distance is between.)
            let takes = whole && (FIRST.contains(&&*f) || EITHER.contains(&&*f)) || second && EITHER.contains(&&*f);
            (takes && q.is_ours(start, i)).then(|| (ks[start].at, ks[i].end, format!("{of}_shape_bin")))
        })();
        let Some((at, end, text)) = said else { i += 1; continue };
        out += &sql[from..at];
        out += &text;
        from = end;
        while i < ks.len() && ks[i].at < end {
            i += 1;
        }
    }
    (from > 0).then(|| (out + &sql[from..], keys))
}

/// An order by a size rounded or scaled (round(area(shape)), line_length(shape) / 1000, or the
/// alias of one in its select), as by the size itself: the same order, and one pois can give,
/// biggest first, so a limit reads less. (Ties of the rounded may come in another order.)
pub fn sorted_by_size(sql: &str) -> Option<String> {
    let ks = tokens(sql);
    let mut depth = Vec::with_capacity(ks.len());
    let mut d = 0i32;
    for k in &ks {
        if op(Some(k), ")") {
            d -= 1;
        }
        depth.push(d);
        if op(Some(k), "(") {
            d += 1;
        }
    }
    let mut out: Vec<(usize, usize, String)> = Vec::new();
    for i in 0..ks.len().saturating_sub(1) {
        if !(is_word(ks.get(i), &["order"]) && is_word(ks.get(i + 1), &["by"])) {
            continue;
        }
        let d = depth[i];
        // (Its select: the nearest before it, at its depth; none of a compound's.)
        let Some(s) = (0..i).rev().take_while(|&j| depth[j] >= d).find(|&j| depth[j] == d && is_word(ks.get(j), &["select"])) else { continue };
        if (s..i).any(|j| depth[j] == d && is_word(ks.get(j), &["union", "except", "intersect"])) {
            continue;
        }
        let from = (s + 1..i).find(|&j| depth[j] == d && is_word(ks.get(j), &["from"])).unwrap_or(i);
        let mut aliases: Vec<(String, &str)> = Vec::new();
        for item in split(&ks, &depth, s + 1, from, d) {
            let t = &ks[item.0..item.1];
            let (expr, name) = match t {
                [e @ .., a, n] if is_word(Some(a), &["as"]) && is_name(Some(n)) => (e, n),
                [e @ .., n] if e.len() > 1 && is_name(Some(n)) && op(e.last(), ")") => (e, n),
                _ => continue,
            };
            if let Some(b) = size_of(expr) {
                aliases.push((bare(name), &sql[expr[b.0].at..expr[b.1].end]));
            }
        }
        let end = (i + 2..ks.len()).find(|&j| depth[j] < d || depth[j] == d && (is_word(ks.get(j), &["limit", "offset"]) || op(ks.get(j), ";"))).unwrap_or(ks.len());
        for item in split(&ks, &depth, i + 2, end, d) {
            let stop = (item.0..item.1).find(|&j| depth[j] == d && is_word(ks.get(j), &["asc", "desc", "nulls", "collate"])).unwrap_or(item.1);
            let t = &ks[item.0..stop];
            let to = match t {
                [n] if is_name(Some(n)) => aliases.iter().filter(|a| a.0 == bare(n)).map(|a| a.1).next().map(String::from),
                _ => size_of(t).map(|b| sql[t[b.0].at..t[b.1].end].to_string()),
            };
            if let (Some(to), Some(first), Some(last)) = (to, t.first(), t.last()) {
                out.push((first.at, last.end, to));
            }
        }
    }
    if out.is_empty() {
        return None;
    }
    let mut sql = sql.to_string();
    for (a, b, to) in out.into_iter().rev() {
        sql.replace_range(a..b, &to);
    }
    Some(sql)
}
/// A list's items, split by its commas at a depth, as token ranges.
fn split(ks: &[Token], depth: &[i32], from: usize, to: usize, d: i32) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut a = from;
    for (j, (k, &at)) in ks.iter().zip(depth).enumerate().take(to).skip(from) {
        if at == d && op(Some(k), ",") {
            out.push((a, j));
            a = j + 1;
        }
    }
    if a < to {
        out.push((a, to));
    }
    out
}
/// If the expression is a pois size, area(shape) or line_length(shape), rounded, cast, or times
/// or over a positive number: that size's call, as its first and last token.
fn size_of(t: &[Token]) -> Option<(usize, usize)> {
    let close = |from: usize| {
        let mut d = 0;
        (from..t.len()).find(|&j| {
            if op(t.get(j), "(") { d += 1 } else if op(t.get(j), ")") { d -= 1 }
            d == 0
        })
    };
    match t {
        [f, o, rest @ .., c] if op(Some(o), "(") && op(Some(c), ")") && close(1) == Some(t.len() - 1) => {
            let name = bare(f);
            if name == "area" || name == "line_length" {
                // (Its shape: shape, or a table's.)
                return matches!(rest, [s] if bare(s) == "shape")
                    .then_some(())
                    .or_else(|| matches!(rest, [q, dot, s] if is_name(Some(q)) && op(Some(dot), ".") && bare(s) == "shape").then_some(()))
                    .map(|_| (0, t.len() - 1));
            }
            let inner = match name.as_str() {
                "round" => match rest {
                    [e @ .., comma, n] if op(Some(comma), ",") && n.t == K::Num => e,
                    e => e,
                },
                "cast" => match rest {
                    [e @ .., a, ty] if is_word(Some(a), &["as"]) && is_word(Some(ty), &["integer", "int", "real"]) => e,
                    _ => return None,
                },
                _ => return None,
            };
            size_of(inner).map(|(a, b)| (a + 2, b + 2))
        }
        [e @ .., o, n] if (op(Some(o), "/") || op(Some(o), "*")) && n.t == K::Num && n.s.parse::<f64>().is_ok_and(|v| v > 0.0) => size_of(e),
        [o, e @ .., c] if op(Some(o), "(") && op(Some(c), ")") => size_of(e).map(|(a, b)| (a + 1, b + 1)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_point_whose_shapes_are_asked_for() {
        let of = |cond: &str| shapes_round_a_point(&format!("select * from pois ss, pois other where {cond}")).is_some();
        for cond in ["ss.osm = 'n1' and within(ss.geom, other.shape)", "within(ss.geom, other.shape) and other.tags ->> 'a' = 'b' and ss.osm in ('n1', 'n2')", "within(ss.geom, 'Kitchener') and within(ss.geom, other.shape)"] {
            assert!(of(cond), "{cond}");
        }
        assert_eq!(shapes_round_a_point("with s as (select geom from pois limit 5) select 1 from s join pois \"P q\" on within(s.geom, \"P q\".shape)"), Some(("s.geom", "\"P q\".shape")));
        for cond in [
            "within(ss.geom, other.shape)", // (All there are, of either.)
            "ss.osm = 'n1' and within(ss.geom, other.shape) and within(other.geom, 'Kitchener')",
            "ss.osm = 'n1' and within(ss.geom, other.shape) and intersects(other.shape, ss.geom)",
            "ss.osm = 'n1' and (within(ss.geom, other.shape) or ss.name is null)",
            "ss.osm = 'n1' and not within(ss.geom, other.shape)",
            "ss.osm = 'n1' and within(ss.geom, ss.shape)",
            "ss.osm = 'n1' and within(ss.geom, 'Kitchener')",
            "other.osm = 'n1' and within(ss.geom, other.shape)",
        ] {
            assert!(!of(cond), "{cond}");
        }
    }
    #[test]
    fn nodes_shared_are_asked_of_either_table() {
        let f = "shared_node_count";
        for (sql, before) in [
            ("select 1 from pois a join pois b on ~F(a.osm, b.osm)", "F(b.osm, a.osm) and "),
            ("select 1 from pois a join pois b on ~F(a.osm, b.osm) >= 2 where a.lat > 1", "F(a.osm, b.osm) and F(b.osm, a.osm) and "),
            ("select 1 from pois where lat > 1 and ~F(osm, 'w1') > 0", "F(osm, 'w1') and "),
            ("select 1 from pois where (~F('w1', osm))", "F(osm, 'w1') and "),
        ] {
            let (sql, before) = (sql.replace('F', f), before.replace('F', f));
            assert_eq!(shares_either_way(&sql.replace('~', "")), Some(sql.replace('~', &before)), "{sql}");
        }
        // (Those of features that share none too, or not a condition by itself.)
        for sql in [
            "select 1 from pois where F(osm, 'w1') >= 0", "select 1 from pois where F(osm, 'w1') = 0", "select 1 from pois where F(osm, 'w1') < 2", "select 1 from pois where F(osm, 'w1') > -1",
            "select 1 from pois where not F('w1', osm)", "select 1 from pois where F('w1', osm) or lat > 1", "select F('w1', osm) from pois", "select 1 from pois where F('w1', osm) + 1 > 0", "select 1 from pois where F(osm)", "select 1 from pois where F(",
        ] {
            assert_eq!(shares_either_way(&sql.replace('F', f)), None, "{sql}");
        }
    }
    #[test]
    fn a_join_by_distance_is_of_what_a_circle_has_too() {
        let (ab, ba) = ("within(b.geom, around(a.geom, 100 * 1.001 + 1)) and ", "within(a.geom, around(b.geom, 100 * 1.001 + 1)) and ");
        for (q, to) in [
            ("select 1 from pois a join pois b on ~dwithin(a.geom, b.geom, 100) where a.lat > 1", format!("{ab}{ba}")),
            ("select 1 from names a, pois b where a.name = 'x' and (~dwithin(a.geom, b.geom, 100))", ab.to_string()),
            // (Of the inner select's alone.)
            ("select 1 from pois a where not exists (select 1 from pois b where ~dwithin(a.geom, b.geom, 100))", ab.to_string()),
            ("select 1 from pois a where exists (select 1 from pois where ~dwithin(a.geom, geom, :m))", "within(geom, around(a.geom, :m * 1.001 + 1)) and ".into()),
            // (Another's shape: what's near it, #1271.)
            ("select 1 from pois a join pois b on ~distance(a.geom, b.geom) < 100 where a.lat > 1", format!("{ab}{ba}")),
            ("select 1 from pois a, pois b where ~distance(a.geom, b.geom) <= 100 and a.lat > 1", format!("{ab}{ba}")),
            ("select 1 from pois a, pois b where a.lat > 1 and ~100 >= distance(a.geom, b.geom)", format!("{ab}{ba}")),
            ("select 1 from names a, pois b where ~100 > distance(a.geom, b.geom)", ab.to_string()),
            ("select 1 from pois a where exists (select 1 from pois where ~distance(a.geom, geom) < :m)", "within(geom, around(a.geom, :m * 1.001 + 1)) and ".into()),
            ("select 1 from pois a, pois b where ~dwithin(a.geom, b.shape, 100)", "intersects(b.shape, around(a.geom, 100 * 2 + 1)) and within(a.geom, around(b.shape, 100 * 1.001 + 1)) and ".into()),
            ("select 1 from pois a where exists (select 1 from pois b where ~dwithin(b.shape, a.geom, 100))", "intersects(b.shape, around(a.geom, 100 * 2 + 1)) and ".into()),
            ("select 1 from pois a, pois b where ~distance(a.shape, b.shape) < 100", "intersects(b.shape, around(a.shape, 100 * 2 + 1)) and intersects(a.shape, around(b.shape, 100 * 2 + 1)) and ".into()),
            ("select 1 from pois where ~dwithin(shape, '…', :m)", "intersects(shape, around('…', :m * 2 + 1)) and ".into()),
            ("with c as (select '…' as g) select 1 from pois, c where ~dwithin(shape, c.g, 100)", "intersects(shape, around(c.g, 100 * 2 + 1)) and ".into()),
            ("select 1 from pois a, (select shape as geom from pois) b where ~dwithin(a.geom, b.geom, 100)", ba.to_string()),
            ("with river as (select shape from pois where osm = 'r1') select d.osm from pois d, river r where d.tags ->> 'waterway' = 'dam' and ~dwithin(d.geom, r.shape, 100)", "within(d.geom, around(r.shape, 100 * 1.001 + 1)) and ".into()),
        ] {
            assert_eq!(near_as_circle(&q.replace('~', ""), |_| false).unwrap(), q.replace('~', &to), "{q}");
        }
        // (Of something fixed, or a column called anything, #1452.)
        for (q, y) in [
            ("select 1 from pois where tags ->> 'a' = 'b' and ~dwithin(geom, Y, 100)", "'{\"type\":\"Point\",\"coordinates\":[1,2]}'"),
            ("select 1 from pois where ~dwithin(Y, geom, 100)", ":at"),
            ("select 1 from pois where ~distance(geom, Y) < 100", ":at"),
            ("select 1 from pois p where ~100 >= distance(Y, p.geom)", "json_object('type', 'Point', 'coordinates', json_array(1, :y))"),
            ("select 1 from pois where ~dwithin(geom, Y, 100)", "(select shape from pois where osm = 'w1')"),
            ("with c as (select '…' as g) select 1 from pois p, c where ~dwithin(p.geom, Y, 100)", "c.g"),
            ("with c as (select '…' as g) select 1 from pois, c where ~dwithin(geom, Y, 100)", "c.g"),
            ("with c as (select '…' as g) select 1 from pois join c on ~dwithin(geom, Y, 100)", "g"),
            ("select 1 from pois where ~dwithin(geom, Y, 100)", "outline('Rome')"),
        ] {
            let x = if q.contains("p.geom") { "p.geom" } else { "geom" };
            assert_eq!(near_as_circle(&q.replace('~', "").replace('Y', y), |_| false), Some(q.replace('~', &format!("within({x}, around(Y, 100 * 1.001 + 1)) and ")).replace('Y', y)), "{q} {y}");
        }
        for q in [
            "select 1 from pois where dwithin(geom, centroid(shape), 100)",
            "select 1 from pois p where dwithin(p.geom, p.tags, 100)",
            "select 1 from names where dwithin(shape, '…', 100)",
            "select 1 from names where dwithin(geom, '…', 100)",
            "select 1 from pois a, pois b where dwithin(geom, '…', 100)",
            "select 1 from pois where dwithin(geom, '…' || '…', 100)",
            "select 1 from pois where dwithin('…', '…', 100)",
            "select 1 from pois where dwithin(geom, 100)",
            "select 1 from pois where dwithin(",
            "select 1 from pois a, pois b where not dwithin(a.geom, b.geom, 100)",
            "select 1 from pois a, pois b where dwithin(a.geom, b.geom, 100) or a.lat > 1",
            "select 1 from pois a, pois b where dwithin(a.geom, b.geom, 100) = 0",
            "select dwithin(a.geom, b.geom, 100) from pois a, pois b",
            // (A row's own two.)
            "select 1 from pois a where dwithin(a.geom, a.shape, 100)",
            "select 1 from pois where dwithin(geom, shape, 100)",
            "with names as (select shape as geom from pois) select 1 from names a, pois b where dwithin(a.geom, b.geom, 100)",
            "select 1 from pois a, pois b where dwithin(a.geom, b.geom, a.lat)",
            "select 1 from names a, names b where dwithin(a.geom, b.geom, 100)",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) > 100",
            "select 1 from pois a, pois b where 100 < distance(a.geom, b.geom)",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) = 100",
            "select 1 from pois a, pois b where not distance(a.geom, b.geom) < 100",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) < 100 or a.lat > 1",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) < 100 + a.lat",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) < a.lat",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) / 1000 < 5",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) < '100'",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) < :text",
            "select 1 from pois a, pois b where distance(a.geom, b.geom) < 100 = 0",
            "select 1 from pois a, pois b where 200 > 100 > distance(a.geom, b.geom)",
            "select 1 from pois a, pois b where distance(a.geom, b.geom)",
        ] {
            assert_eq!(near_as_circle(q, |p| p == "text"), None, "{q}");
        }
    }

    #[test]
    fn a_tags_value_and_a_shapes_numbers_are_asked_of_hidden_columns() {
        for (q, to, keys) in [
            ("select tags ->> 'a', count(*) from pois where lat > 1 group by tags ->> 'a'", "select (+_t0), count(*) from pois where lat > 1 group by (+_t0)", "a"),
            ("select p.tags->>'$.\"addr:street\"' s, json_extract(tags, '$.b') from pois as P where p.tags ->> 'b' is null", "select (+p._t0) s, (+_t1) from pois as P where (+p._t1) is null", "addr:street b"),
            ("select 1 from pois p where exists (select 1 from names n where n.name = p.tags ->> 'a')", "select 1 from pois p where exists (select 1 from names n where n.name = (+p._t0))", "a"),
            ("with c as (select tags ->> 'a' k from pois where lat > 1) select k from c", "with c as (select (+_t0) k from pois where lat > 1) select k from c", "a"),
            ("select 1 from pois where tags ->> 'a' is distinct from 'b'", "select 1 from pois where (+_t0) is distinct from 'b'", "a"),
            ("select 1 from x union select tags ->> 'a' from pois", "select 1 from x union select (+_t0) from pois", "a"),
            ("select 1 from (select 1) x join pois 'q' on q.tags ->> 'a' = x.a", "select 1 from (select 1) x join pois 'q' on (+q._t0) = x.a", "a"),
            ("select sum(area(shape)), hull(collect(p.shape)) from pois p", "select sum(_area), hull(collect(p._shape_bin)) from pois p", ""),
            ("select *, AREA( p.shape ) a from pois p where area(shape) > 5 order by area(\"shape\") desc", "select *, p._area a from pois p where _area > 5 order by _area desc", ""),
            ("select area(n.shape) from pois p join nearest('a=b', p.geom) n on area(p.shape) > 1", "select n._area from pois p join nearest('a=b', p.geom) n on p._area > 1", ""),
            ("select line_length(shape) / 1000 km, road_length(shape) from pois order by line_length(shape) desc", "select _length / 1000 km, road_length(_shape_bin) from pois order by _length desc", ""),
            ("select line_length(p.shape), line_length(n.shape) from pois p join nearest('a=b', p.geom) n", "select p._length, n._length from pois p join nearest('a=b', p.geom) n", ""),
            ("select JSON_EXTRACT(shape, '$.type'), intersects(shape, 'K') from pois", "select shape_type(_shape_bin), intersects(_shape_bin, 'K') from pois", ""),
            ("select distance(a.shape, b.shape), dwithin(a.geom, b.shape, 5) from pois a, pois b", "select distance(a._shape_bin, b._shape_bin), dwithin(a.geom, b._shape_bin, 5) from pois a, pois b", ""),
        ] {
            assert_eq!(hidden(q), Some((to.into(), keys.split_whitespace().map(String::from).collect())), "{q}");
        }
    }
    #[test]
    fn a_rounded_or_scaled_size_is_sorted_by_as_the_size() {
        for (sql, to) in [
            ("select round(area(shape)) as m2 from pois order by m2 desc limit 10", "select round(area(shape)) as m2 from pois order by area(shape) desc limit 10"),
            ("select name, round(area(p.shape) / 1000000, 2) km2 from pois p order by km2 desc", "select name, round(area(p.shape) / 1000000, 2) km2 from pois p order by area(p.shape) desc"),
            ("select line_length(shape) / 1000 as km from pois order by round(line_length(shape) / 1000), name", "select line_length(shape) / 1000 as km from pois order by line_length(shape), name"),
            ("select cast(area(shape) as integer) a from pois order by a", "select cast(area(shape) as integer) a from pois order by area(shape)"),
            ("select area(shape) m2 from pois order by m2", "select area(shape) m2 from pois order by area(shape)"),
        ] {
            assert_eq!(sorted_by_size(sql).as_deref(), Some(to), "{sql}");
        }
        for sql in [
            "select round(area(shape)) m2 from pois order by -m2",
            "select area(shape) * -1 m2 from pois order by m2",
            "select round(distance(geom, geom)) m from pois order by m",
            "with x as (select round(area(shape)) m2 from pois) select * from x order by m2",
            "select round(area(shape)) m2 from pois union select 1 order by m2",
        ] {
            assert_eq!(sorted_by_size(sql), None, "{sql}");
        }
    }
    #[test]
    fn any_other_is_left_as_it_is() {
        for q in [
            "select tags from pois",
            "select shape from pois",
            "create view v as select tags ->> 'a' from pois",
            "explain select tags ->> 'a' from pois",
            "select tags ->> 'a' from (select * from pois)",
            "select c.tags ->> 'a' from (select * from pois) c, pois",
            "with pois as (select 1 tags) select tags ->> 'a' from pois",
            "with pois as materialized (select 1 tags) select tags ->> 'a' from pois",
            "select tags ->> 'a' from temp.pois",
            "select tags ->> 'a' from (pois a join pois b)",
            "select (select tags ->> 'a' from names) from pois",
            "select (select p.tags ->> 'a' from names p) from pois p",
            "select name tags from pois order by tags ->> 'a'",
            "select upper(name) as tags from pois order by tags ->> 'a'",
            "select tags ->> 'a' from pois natural join names",
            "select tags ->> 'a' from pois a join pois b using (tags)",
            "select \"tags ->> 'a'\" from (select tags ->> 'a' from pois)",
            "select 'x' || tags ->> 'a' from pois",
            "select -tags ->> 'a' from pois",
            "select tags ->> 'a' collate nocase from pois",
            "select tags ->> '@size' from pois",
            "select tags ->> '$.a.b' from pois",
            "select tags ->> '[0]' from pois",
            "select tags ->> 5, tags ->> :k from pois",
            "select tags -> 'a' from pois",
            "select area(shape || ''), length(shape), max(shape), area((select shape from pois)) from pois",
            "select distance(1, 2, shape), area(geom, shape) from pois",
            "select area(shape) from (select shape from pois)",
            "select area(shape) from nearest",
            "select hull(shape), tags ->> 'a' from nearest('a', 'b')",
        ] {
            assert_eq!(hidden(q), None, "{q}");
        }
        // (As many keys as there are columns; the rest as they were.)
        let each = |n: usize| (0..n).map(|i| format!("tags ->> 'k{i}'")).collect::<Vec<_>>().join(", ");
        let (sql, keys) = hidden(&format!("select {} from pois", each(KEYS + 2))).unwrap();
        assert_eq!((keys.len(), sql.matches("->>").count()), (KEYS, 2));
    }
}
