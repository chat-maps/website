// SPDX-License-Identifier: AGPL-3.0-only
//! nearest(tag, point [, k [, metres]]): the k features of a tag nearest a
//! point, nearest first, none further than metres (its distance in whole metres; in order
//! by the exact one). Looks within 250 m, then twice as far and
//! twice again, till it has k in the circle: then no other is nearer.
use crate::geometry::Pt;
use crate::shapes::{metres, R, RAD};
use crate::table::{point_of, pois_column, Engine, ADDRESS, AREA, EDITED, LENGTH, NODES, VERSION};
use crate::tiles::{Area, Row, Tag, Want};
use crate::vtab::{result_said, text, Ctx, Value, EQ};
use crate::Res;
use rusqlite::ffi;
use std::collections::HashMap;
use std::ffi::{c_int, CStr};
use std::sync::{Arc, Mutex};

const DISTANCE: c_int = 10;
/// A cell, in degrees, for a search's first circles; a wider one's are doubled till its box is
/// at most SPAN of them across.
const CELL: f64 = 0.01;
const SPAN: f64 = 8.0;
const ROWS_KEPT: usize = 400_000;

/// A tag's rows by the cell their point is in, at a size of cell: a join's points are near each other.
type Cells = HashMap<(i64, i64), Arc<Vec<Row>>>;
#[derive(Default)]
pub struct Kept(Mutex<(HashMap<(String, i32), Cells>, usize)>);

/// The tags of a query's nearest() that it says as they are: nearest('amenity=cafe', …).
pub fn tags_said(sql: &str) -> Vec<String> {
    use crate::tagsql::{tokens, unquote, K};
    let ks = tokens(sql);
    let mut out: Vec<String> = ks.windows(3).filter(|w| w[0].t != K::Str && w[0].s.eq_ignore_ascii_case("nearest") && w[1].s == "(" && w[2].t == K::Str).map(|w| unquote(w[2].s)).filter(|t| tag_of(t).is_ok()).collect();
    out.sort_unstable();
    out.dedup();
    out
}

/// A tag's rows in a box, by the cells it covers, read if they aren't kept; and with them (in
/// the same read), the same cells of the query's other nearest() tags that haven't them: a
/// row's nearest of several tags, each in turn, then reads once, not once each (#1513).
fn read(e: &'static Engine, tag: &Tag, what: &str, others: &[String], b: [f64; 4], found: &mut impl FnMut(&Row, Pt)) -> Res<()> {
    let level = ((b[2] - b[0]).max(b[3] - b[1]) / (CELL * SPAN)).log2().ceil().max(0.0) as i32;
    let size = CELL * 2f64.powi(level);
    let at = |v: f64| (v / size).floor() as i64;
    let (x0, y0, x1, y1) = (at(b[0]), at(b[1]), at(b[2]), at(b[3]));
    let mut kept = e.near.0.lock().unwrap();
    if kept.1 > ROWS_KEPT {
        *kept = Default::default();
    }
    let (all, held) = &mut *kept;
    let cells = all.entry((what.to_string(), level)).or_default();
    // (Those not read yet, in one read of the box they're in.)
    let mut need: Option<(i64, i64, i64, i64)> = None;
    for x in x0..=x1 {
        for y in y0..=y1 {
            if !cells.contains_key(&(x, y)) {
                need = Some(need.map_or((x, y, x, y), |n| (n.0.min(x), n.1.min(y), n.2.max(x), n.3.max(y))));
            }
        }
    }
    if let Some((a, b, c, d)) = need {
        let bbox = [a as f64 * size, b as f64 * size, (c + 1) as f64 * size, (d + 1) as f64 * size];
        let lacks = |cells: Option<&Cells>| cells.is_none_or(|cells| (a..=c).any(|x| (b..=d).any(|y| !cells.contains_key(&(x, y)))));
        let mut each: Vec<(String, Tag)> = vec![(what.to_string(), tag.clone())];
        for o in others.iter().filter(|o| *o != what && lacks(all.get(&(o.to_string(), level)))) {
            if let Ok((t, _)) = tag_of(o) {
                each.push((o.clone(), t));
            }
        }
        let tags: Vec<&[Tag]> = each.iter().map(|x| std::slice::from_ref(&x.1)).collect();
        let got = e.data()?.query_each(&tags, Area { bbox: Area::round(bbox), outline: None, ring: false, bare: false }, bbox, &None)?;
        for ((w, _), rows) in each.iter().zip(got) {
            let mut into: HashMap<(i64, i64), Vec<Row>> = HashMap::new();
            for r in rows {
                into.entry((at(r.x as f64 / 1e7), at(r.y as f64 / 1e7))).or_default().push(r);
            }
            let cells = all.entry((w.clone(), level)).or_default();
            for x in a..=c {
                for y in b..=d {
                    let rows = into.remove(&(x, y)).unwrap_or_default();
                    *held += rows.len();
                    if let Some(was) = cells.insert((x, y), Arc::new(rows)) {
                        *held -= was.len();
                    }
                }
            }
        }
    }
    let cells = &all[&(what.to_string(), level)];
    for x in x0..=x1 {
        for y in y0..=y1 {
            for r in cells[&(x, y)].iter() {
                found(r, [r.x as f64 / 1e7, r.y as f64 / 1e7]);
            }
        }
    }
    Ok(())
}

/// The tag, and for 'key=start%' the value's start, in lower case.
fn tag_of(what: &str) -> Res<(Tag, String)> {
    let (k, v) = what.split_once('=').unwrap_or((what, ""));
    if !what.contains('%') {
        return if k.is_empty() || v.is_empty() { Err(format!("nearest: tag '{what}': want 'key=value'")) } else { Ok((Tag { key: k.into(), want: Want::Is(v.into()) }, String::new())) };
    }
    match v.strip_suffix('%').filter(|v| !k.is_empty() && !k.contains('%') && !v.contains('%')) {
        Some(v) => Ok((Tag { key: k.into(), want: Want::Any }, v.to_lowercase())),
        None => Err(format!("nearest: tag '{what}': want a key, then = and the start of a value, then % ('amenity=%', 'amenity=ca%')")),
    }
}

#[derive(Default)]
pub struct Cursor {
    /// How far, and which build's: the full one's, 0, or a layer's (latest.rs).
    rows: Vec<(f64, Row, usize)>,
    i: usize,
    args: [Option<String>; 2],
    k: i64,
    most: f64,
}
#[derive(Clone, Copy)]
pub struct Nearest;
impl crate::vtab::Table for Nearest {
    type Cursor = Cursor;
    fn name(self) -> &'static CStr {
        c"nearest"
    }
    fn schema(self) -> &'static CStr {
        c"CREATE TABLE x(name TEXT, osm TEXT, tags TEXT, popularity INTEGER, lon REAL, lat REAL, geom TEXT, shape TEXT, members TEXT, parents TEXT, distance REAL, what HIDDEN, near HIDDEN, k HIDDEN, metres HIDDEN, _area HIDDEN, _length HIDDEN, shared_nodes TEXT HIDDEN, edited TEXT HIDDEN, version INTEGER HIDDEN, address TEXT HIDDEN)"
    }
    fn takes(self, _: c_int) -> bool {
        false
    }
    /// The arguments: t the tag, p the point, k how many, m metres.
    unsafe fn plan(self, _: &'static Engine, info: *mut ffi::sqlite3_index_info) -> String {
        let ii = &mut *info;
        let (mut plan, mut usable) = (String::new(), true);
        for i in 0..ii.nConstraint as usize {
            let c = &*ii.aConstraint.add(i);
            let Some(l) = usize::try_from(c.iColumn - DISTANCE - 1).ok().and_then(|a| ['t', 'p', 'k', 'm'].get(a)) else { continue };
            if c.op as c_int != EQ {
                continue;
            }
            // (An argument from a table not read yet: another order.)
            if c.usable == 0 {
                usable = false;
                continue;
            }
            plan.push(*l);
            let u = &mut *ii.aConstraintUsage.add(i);
            u.argvIndex = plan.len() as c_int;
            u.omit = 1;
        }
        // (Nearest first: by distance, already.)
        if ii.nOrderBy == 1 && (*ii.aOrderBy).iColumn == DISTANCE && (*ii.aOrderBy).desc == 0 {
            ii.orderByConsumed = 1;
        }
        ii.estimatedCost = if usable && plan.contains('t') && plan.contains('p') { 10.0 } else { 1e12 };
        if !usable {
            ii.estimatedRows = 1_000_000_000;
        }
        plan
    }
    unsafe fn filter(self, e: &'static Engine, c: &mut Cursor, _: c_int, plan: &[u8], args: &[Value]) -> Res<()> {
        *c = Cursor { k: 1, most: 2000.0, ..Default::default() };
        let null = |v: Value| ffi::sqlite3_value_type(v) == ffi::SQLITE_NULL;
        let number = |v: Value| if ffi::sqlite3_value_numeric_type(v) == ffi::SQLITE_TEXT { f64::NAN } else { ffi::sqlite3_value_double(v) };
        let (mut k, mut most) = (1.0, 2000.0);
        for (l, &v) in plan.iter().zip(args) {
            match l {
                b't' => c.args[0] = text(v),
                b'p' => c.args[1] = text(v),
                b'k' if !null(v) => k = number(v).floor(),
                b'm' if !null(v) => most = number(v),
                _ => {}
            }
        }
        let [Some(what), Some(near)] = &c.args else { return Err("nearest needs a tag and a point: nearest('highway=bus_stop', h.geom)".into()) };
        // (NaN too.)
        if !(k >= 0.0 && most >= 0.0) {
            return Err("nearest: k and metres, numbers, at least 0".into());
        }
        (c.k, c.most) = (k as i64, most);
        let (tag, start) = tag_of(what)?;
        let Some(p) = point_of(near) else { return Ok(()) };
        if k == 0.0 {
            return Ok(());
        }
        let mut far = String::new();
        crate::shapes::num(&mut far, most);
        e.log.lock().unwrap().asked("nearest", what.clone(), vec![far + " m of a point"], Vec::new());
        let others = e.near_tags.lock().unwrap().clone();
        let mut r = most.min(250.0);
        let mut found: Vec<(f64, Row, usize)> = Vec::new();
        loop {
            found.clear();
            let dy = r / (R * RAD);
            let dx = dy / (p[1] * RAD).cos().max(0.01);
            let of = |e: &'static Engine, late: usize, found: &mut Vec<(f64, Row, usize)>| read(e, &tag, what, &others, [p[0] - dx, p[1] - dy, p[0] + dx, p[1] + dy], &mut |row, q| {
                let d = metres(&p, &q);
                if d.round() <= r && (start.is_empty() || row.tile.get(row.rec(), &tag.key).is_some_and(|v| v.to_lowercase().starts_with(&start))) {
                    found.push((d, row.clone(), late));
                }
            });
            match e.late.get() {
                None => of(e, 0, &mut found)?,
                Some(l) => {
                    let mut new = vec![Vec::new(); l.all.len() - 1];
                    let of = &of;
                    let parts = new.iter_mut().enumerate().map(|(i, found)| {
                        let mut again = false;
                        Box::new(move || {
                            l.all[i + 1].tries(std::mem::replace(&mut again, true));
                            found.clear();
                            of(l.all[i + 1], i + 1, found)
                        }) as crate::latest::Part
                    }).collect();
                    let mut again = false;
                    l.each(|| {
                        e.tries(std::mem::replace(&mut again, true));
                        found.clear();
                        of(e, 0, &mut found)
                    }, parts)?;
                    found.extend(new.into_iter().flatten());
                }
            }
            if found.len() as f64 >= k || r >= most {
                break;
            }
            r = (r * 2.0).min(most);
        }
        found.sort_by(|a, b| a.0.total_cmp(&b.0));
        found.truncate(k as usize);
        c.rows = found;
        Ok(())
    }
    fn next(self, _: &'static Engine, c: &mut Cursor) -> Res<()> {
        c.i += 1;
        Ok(())
    }
    fn eof(self, c: &Cursor) -> bool {
        c.i >= c.rows.len()
    }
    fn rowid(self, c: &Cursor) -> i64 {
        c.i as i64
    }
    unsafe fn column(self, e: &'static Engine, c: &mut Cursor, ctx: Ctx, col: c_int) -> Res<()> {
        let (d, r, late) = &c.rows[c.i];
        let e = e.late.get().map_or(e, |l| l.all[*late]);
        match col - DISTANCE {
            0 => crate::table::whole_metres(ctx, Some(*d)),
            a @ (1 | 2) => result_said(ctx, c.args[a as usize - 1].as_deref().unwrap_or("")),
            3 => ffi::sqlite3_result_int64(ctx, c.k),
            4 => ffi::sqlite3_result_double(ctx, c.most),
            // (After the arguments: SQLite gives those to the hidden ones, in order.)
            5 => pois_column(e, r, ctx, AREA)?,
            6 => pois_column(e, r, ctx, LENGTH)?,
            7 => pois_column(e, r, ctx, NODES)?,
            8 => pois_column(e, r, ctx, EDITED)?,
            9 => pois_column(e, r, ctx, VERSION)?,
            10 => pois_column(e, r, ctx, ADDRESS)?,
            _ => pois_column(e, r, ctx, col)?,
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_querys_nearest_tags_as_said() {
        let sql = "select * from pois g left join nearest('shop=supermarket', g.geom) b left join NEAREST('amenity=cafe', g.geom, 3) c
            left join nearest(:tag, g.geom) d left join nearest('amenity=cafe', g.geom) e where 'nearest' = 'x' and nearest('bad', g.geom)";
        assert_eq!(super::tags_said(sql), ["amenity=cafe", "shop=supermarket"]);
    }
}
