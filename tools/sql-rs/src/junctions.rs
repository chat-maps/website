// SPDX-License-Identifier: AGPL-3.0-only
//! junctions: a row for each arm of a way at each of its
//! junctions, of the ways with a tag, or every way in a box.
use crate::lately::Lately;
use crate::geometry::Pt;
use crate::jsmath::{cos, hypot, round};
use crate::shapes::{R, RAD};
use crate::table::{pois_column, Asked, Engine, Shape, Tagged};
use crate::tiledec::{self, Geom};
use crate::tiles::{Area, Row, Tag};
use crate::vtab::{hash, placed, result_said, binary, bounds, result_text, take_in, text, Bounds, Ctx, Value, EQ, HAS_TAG, WITHIN};
use crate::Res;
use rusqlite::ffi;
use std::collections::{HashMap, HashSet};
use std::ffi::{c_int, CStr};
use std::sync::{Arc, OnceLock};

const NEEDS: &str = "junctions needs a tag, a box or both: tags ->> 'highway' = 'residential' (or has_tag(tags, 'highway') for any value), within(geom, 'Kitchener'), lon and lat ranges";
/// How far along its way an arm's bearing is taken, at least, where the way goes that far.
const AIM: f64 = 25.0;

struct Arm {
    way: usize,
    node: i64,
    at: Pt,
    end: bool,
    forward: bool,
    bearing: f64,
    /// Which of the arms alike in all that, for a way through one node twice.
    nth: u32,
}
pub struct Arms {
    ways: Vec<Row>,
    arms: Vec<Arm>,
    by_node: OnceLock<HashMap<i64, Vec<u32>>>,
}

/// A way's arms: at an end, one; at a point along it two, back and ahead. A closed way has no
/// ends: its first point is a point along it. (`junctions`: each one's place in it, and its node.)
fn arms_of(way: usize, junctions: &[(u32, i64)], c: &[Pt], out: &mut Vec<Arm>) {
    let n = c.len();
    if n < 2 {
        return;
    }
    let closed = c[0] == c[n - 1];
    let metres = |a: &Pt, b: &Pt| hypot((b[0] - a[0]) * cos(a[1] * RAD), b[1] - a[1]) * RAD * R;
    let toward = |k: usize, ahead: bool| {
        let (mut best, mut q) = (None, k);
        for _ in 0..n {
            q = match (ahead, q) {
                (true, q) if q + 1 < n => q + 1,
                (false, q) if q > 0 => q - 1,
                _ if !closed => break,
                (true, _) => 0,
                (false, _) => n - 1,
            };
            if q == k {
                break;
            }
            if c[q] == c[k] {
                continue;
            }
            best = Some(q);
            if metres(&c[k], &c[q]) >= AIM {
                break;
            }
        }
        best
    };
    let mut seen = HashSet::new();
    let e7 = |v: f64| round(v * 1e7) / 1e7;
    for &(index, node) in junctions {
        let k = if closed && index as usize == n - 1 { 0 } else { index as usize };
        if k >= n || !seen.insert((node, k)) {
            continue;
        }
        let [x, y] = c[k];
        for forward in [false, true] {
            let Some(q) = toward(k, forward) else { continue };
            let (dx, dy) = ((c[q][0] - x) * cos(y * RAD), c[q][1] - y);
            let bearing = round(((libm::atan2(dx, dy) / RAD + 360.0) % 360.0) * 10.0) / 10.0;
            out.push(Arm { way, node, at: [e7(x), e7(y)], end: !closed && (k == 0 || k == n - 1), forward, bearing, nth: 0 });
        }
    }
}

type Key = (Vec<Tag>, Option<[u64; 4]>, Option<String>);
/// The last reads: a join's inner table is asked the same again, but for its node.
#[derive(Default)]
pub struct Kept(Lately<Key, Arc<Arms>>);

fn read(e: &'static Engine, tags: Vec<Tag>, bbox: Option<[f64; 4]>, place: Option<String>) -> Res<Arc<Arms>> {
    let key: Key = (tags, bbox.map(|b| b.map(f64::to_bits)), place);
    if let Some(a) = e.arms.0.get(&key) {
        return Ok(a);
    }
    let mut b = bbox.unwrap_or([-180.0, -90.0, 180.0, 90.0]);
    let o = key.2.as_deref().map(|p| e.outline(p)).transpose()?;
    if let Some(o) = &o {
        b = [b[0].max(o.bbox[0]), b[1].max(o.bbox[1]), b[2].min(o.bbox[2]), b[3].min(o.bbox[3])];
    }
    // (Every way whose box meets it, wherever its own point is: a junction in it is on one of those.)
    let area = Area { bbox: Area::round(b), outline: o.clone(), ring: false, ways: true };
    let ways: Vec<Row> = e.data()?.query(&key.0, area, [-180.0, -90.0, 180.0, 90.0])?.into_iter().filter(|r| r.rec().t == 1 && !r.rec().links.junctions.is_empty()).collect();
    e.data()?.bigs_ahead(&ways)?;
    use rayon::prelude::*;
    let arms = ways.par_iter().enumerate().map(|(i, r)| {
        let mut out = Vec::new();
        let g = e.shape(r)?;
        let line = match g.as_ref().map(Shape::geom) {
            Some(Geom::Line(tiledec::LINESTRING, l)) => &l[..],
            Some(Geom::Lines(tiledec::POLYGON, l)) if !l.is_empty() => &l[0][..],
            _ => return Ok(out),
        };
        let at: Vec<(u32, i64)> = r.rec().links.junctions.iter().map(|&(k, id)| (k as u32, id as i64)).collect();
        arms_of(i, &at, line, &mut out);
        out.retain(|a| a.at[0] >= b[0] && a.at[0] <= b[2] && a.at[1] >= b[1] && a.at[1] <= b[3] && o.as_ref().is_none_or(|o| o.has(a.at)));
        for j in 1..out.len() {
            out[j].nth = out[..j].iter().filter(|a| (a.node, a.end, a.forward, a.bearing.to_bits()) == (out[j].node, out[j].end, out[j].forward, out[j].bearing.to_bits())).count() as u32;
        }
        Ok(out)
    }).collect::<Res<Vec<_>>>()?.into_iter().flatten().collect();
    let arms: Vec<Arm> = arms;
    let n = ways.len() + arms.len();
    let a = Arc::new(Arms { ways, arms, by_node: OnceLock::new() });
    e.arms.0.put(key, a.clone(), n);
    Ok(a)
}

#[derive(Default)]
pub struct Cursor {
    /// Its place, as asked: _place's value, which SQLite may test again.
    place: Option<String>,
    /// Each read's (an in's: one a value): its arms, which of them, and the tag it's by.
    reads: Vec<(Arc<Arms>, Option<Vec<u32>>, Option<String>)>,
    /// Ways an earlier read had, and this one's.
    seen: HashSet<i64>,
    read: usize,
    i: usize,
}
impl Cursor {
    fn arm(&self) -> Option<&Arm> {
        let (a, sel, _) = self.reads.get(self.read)?;
        match sel {
            Some(s) => s.get(self.i).map(|&j| &a.arms[j as usize]),
            None => a.arms.get(self.i),
        }
    }
    fn settle(&mut self) {
        while self.read < self.reads.len() {
            match self.arm().map(|a| a.way) {
                None => {
                    let (a, sel, _) = &self.reads[self.read];
                    let id = |w: usize| a.ways[w].rec().id;
                    match sel {
                        _ if self.read + 1 == self.reads.len() => {}
                        // (A node's: its own ways, not all of them for each node a join asks for.)
                        Some(s) => self.seen.extend(s.iter().map(|&j| id(a.arms[j as usize].way))),
                        None => self.seen.extend((0..a.ways.len()).map(id)),
                    }
                    (self.read, self.i) = (self.read + 1, 0);
                }
                // (A way of two of the tags: its arms once.)
                Some(w) if self.read > 0 && self.seen.contains(&self.reads[self.read].0.ways[w].rec().id) => self.i += 1,
                _ => return,
            }
        }
    }
}

#[derive(Clone, Copy)]
pub struct Junctions;
impl crate::vtab::Table for Junctions {
    type Cursor = Cursor;
    fn name(self) -> &'static CStr {
        c"junctions"
    }
    fn schema(self) -> &'static CStr {
        c"CREATE TABLE x(node TEXT, lon REAL, lat REAL, geom TEXT, way TEXT, name TEXT, tags TEXT, is_end INTEGER, forward INTEGER, bearing REAL, _tag TEXT HIDDEN, _place TEXT HIDDEN)"
    }
    fn takes(self, op: c_int) -> bool {
        op == WITHIN || op == HAS_TAG
    }
    /// n node =, t, T and h tags (Tagged), w within, and Bounds'.
    unsafe fn plan(self, _: &'static Engine, info: *mut ffi::sqlite3_index_info) -> String {
        let ii = &mut *info;
        let mut plan = String::new();
        let placed = placed(ii, 11);
        for i in 0..ii.nConstraint as usize {
            let c = &*ii.aConstraint.add(i);
            if c.usable == 0 {
                continue;
            }
            let op = c.op as c_int;
            let (up, down) = bounds(op);
            let (l, ours) = match c.iColumn {
                0 if op == EQ && !plan.contains('n') => ('n', false),
                1 if up => ('x', false),
                1 if down => ('X', false),
                2 if up => ('y', false),
                2 if down => ('Y', false),
                3 if op == WITHIN && !plan.contains('w') && !placed => ('w', true),
                11 if op == EQ && binary(info, i) && !plan.contains('w') => ('w', true),
                6 if op == HAS_TAG => ('h', true),
                10 if op == EQ && binary(info, i) => (if take_in(info, i) { 'T' } else { 't' }, true),
                _ => continue,
            };
            plan.push(l);
            let u = &mut *ii.aConstraintUsage.add(i);
            u.argvIndex = plan.len() as c_int;
            u.omit = ours as u8;
        }
        let (one, tagged) = (plan.contains('n'), plan.contains(['t', 'T', 'h']));
        let enough = plan.contains(['w', 'x', 'X', 'y', 'Y']);
        ii.estimatedCost = if !enough { if tagged { 1e9 } else { 1e12 } } else { (if one { 1.0 } else if tagged { 100.0 } else { 1e6 }) / (1.0 + plan.len() as f64) };
        if enough {
            ii.estimatedRows = if one { 4 } else { 10000 };
        }
        plan
    }
    unsafe fn filter(self, e: &'static Engine, c: &mut Cursor, _: c_int, plan: &[u8], args: &[Value]) -> Res<()> {
        *c = Cursor::default();
        let (mut asked, mut place, mut node, mut b) = (Tagged::default(), None, None, Bounds::default());
        for (l, &v) in plan.iter().zip(args) {
            // (= NULL: no rows.)
            if ffi::sqlite3_value_type(v) == ffi::SQLITE_NULL && *l != b'T' {
                return Ok(());
            }
            match l {
                b'n' => node = text(v),
                b'w' => { place = text(v); c.place = place.clone() }
                b't' | b'h' | b'T' => asked.and(*l, v),
                _ => b.and(*l, v),
            }
        }
        let boxed = place.is_some() || b.0.is_some();
        if !boxed {
            // (Not every way there is: their arms, all in memory, are 11 GB in Ontario's cut.)
            if asked.none() {
                return Err(NEEDS.into());
            }
            b.0 = Some([-180.0, -90.0, 180.0, 90.0]);
        }
        let each = asked.each();
        e.asks("junctions", crate::log::key_of(&each), boxed && b.0.is_some(), place.as_deref(), None);
        let said = Asked::new(&each, boxed, "tags ->> 'highway' = 'residential'");
        for (tags, by) in each {
            let a = read(e, tags, b.0, place.clone()).map_err(|err| said.advise(e, err))?;
            let sel = node.as_ref().map(|n| {
                let by = a.by_node.get_or_init(|| {
                    let mut m: HashMap<i64, Vec<u32>> = HashMap::new();
                    a.arms.iter().enumerate().for_each(|(j, x)| m.entry(x.node).or_default().push(j as u32));
                    m
                });
                n.strip_prefix('n').and_then(|n| by.get(&n.parse().ok()?)).cloned().unwrap_or_default()
            });
            c.reads.push((a, sel, by));
        }
        c.settle();
        Ok(())
    }
    fn next(self, _: &'static Engine, c: &mut Cursor) -> Res<()> {
        c.i += 1;
        c.settle();
        Ok(())
    }
    fn eof(self, c: &Cursor) -> bool {
        c.read >= c.reads.len()
    }
    fn rowid(self, c: &Cursor) -> i64 {
        let Some(a) = c.arm() else { return 0 };
        hash((a.node, c.reads[c.read].0.ways[a.way].rec().id, a.end, a.forward, a.bearing.to_bits(), a.nth)) as i64
    }
    unsafe fn column(self, e: &'static Engine, c: &mut Cursor, ctx: Ctx, col: c_int) -> Res<()> {
        if col == 11 {
            result_said(ctx, c.place.as_deref().unwrap_or(""));
            return Ok(());
        }
        let Some(a) = c.arm() else { return Ok(()) };
        let (arms, _, by) = &c.reads[c.read];
        let way = |col| pois_column(e, &arms.ways[a.way], ctx, col);
        match col {
            0 => result_text(ctx, &format!("n{}", a.node)),
            1 => ffi::sqlite3_result_double(ctx, a.at[0]),
            2 => ffi::sqlite3_result_double(ctx, a.at[1]),
            3 => result_text(ctx, &crate::shapes::Shape::Point(a.at).json()),
            4 => way(1)?,
            5 => way(0)?,
            6 => way(2)?,
            7 => ffi::sqlite3_result_int(ctx, a.end as c_int),
            8 => ffi::sqlite3_result_int(ctx, a.forward as c_int),
            9 => ffi::sqlite3_result_double(ctx, a.bearing),
            _ => result_said(ctx, by.as_deref().unwrap_or("")),
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn said(junctions: &[(u32, i64)], c: &[Pt]) -> Vec<(i64, bool, bool, f64)> {
        let mut out = Vec::new();
        arms_of(0, junctions, c, &mut out);
        out.iter().map(|a| (a.node, a.end, a.forward, a.bearing)).collect()
    }
    #[test]
    fn a_ways_arms() {
        // (East, then north, about 110 m each.)
        let c = [[0.0, 0.0], [0.001, 0.0], [0.001, 0.001]];
        assert_eq!(said(&[(0, 1), (1, 2), (2, 3)], &c), [(1, true, true, 90.0), (2, false, false, 270.0), (2, false, true, 0.0), (3, true, false, 180.0)]);
        // (A ring has no ends: its first point, once, both ways.)
        let c = [[0.0, 0.0], [0.001, 0.0], [0.001, 0.001], [0.0, 0.0]];
        assert_eq!(said(&[(0, 1), (3, 1)], &c), [(1, false, false, 45.0), (1, false, true, 90.0)]);
        assert_eq!(said(&[(0, 1)], &c[..1]), []);
    }
}
