// SPDX-License-Identifier: AGPL-3.0-only
// The features OSM's diffs change since a GOB, as a small GOB of their own (#640), for the same build to read:
//   goblin-rs layer OLD OSC_DIR OUT.gob [SINCE]    (HOURS: of the diffs, the first so many)
// OLD: that GOB, or its state (state.rs), whose lookups read only what's asked.
// (Not routes, borders or groups of relations: fresh, below. A layer leaves those as the full build has them.)
// SINCE: what the layers before this one were of (since.rs): this is of what these diffs change after those, goes over them,
// and is added there.
// OUT.gob.was, with SINCE: the features hidden, as they were just before these diffs: what furfle-sql counts to take away. (Of a build newer
// than OLD too, so, if the layer's diffs begin where that build's end. Over another layer: over, below.)
// OUT.gob: the changed features, and those the build needs to see beside them: a changed relation's
// members, ways that share a node with a changed one (junctions), its parent relations. Each in the
// smallest of the old GOB's tiles that holds it. OUT.gob.only: the changed ones (type << 60 | id, u64s:
// ONLY=… for goblin-rs themed and kinds packs just them); OUT.gob.hide: what of the old build they, or their going, replace.
use crate::replay::{flag, get, parse, Ev, Tags, Way};
use crate::since::{Old, Since};
use crate::tile::Str;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::io::Write;

const T: u32 = 60;
/// Its members, tags, whether it's an area, and its box in the old GOB.
pub type Rel = (Vec<(u64, Str)>, Tags, bool, Option<[i64; 4]>);
pub type Pos = FxHashMap<u64, (i32, i32)>;

use crate::state::put;
fn zz(v: i64) -> u64 { ((v << 1) ^ (v >> 63)) as u64 }
fn wide(d: i64, bits: u32) -> u64 { if crate::bytes::is_wide(d, bits) { 4 } else { 2 } }

/// The old relations asked for so far, and as they are now.
struct Rels<'a> { old: &'a Old, dr: &'a FxHashMap<u64, Option<(Vec<(u64, Str)>, Tags)>>, asked: FxHashSet<u64>, was: FxHashMap<u64, Rel>, now: FxHashMap<u64, Rel> }
impl Rels<'_> {
    fn ask(&mut self, ids: impl IntoIterator<Item = u64>) {
        let new: FxHashSet<u64> = ids.into_iter().filter(|i| self.asked.insert(*i)).collect();
        if new.is_empty() { return }
        for (i, r) in self.old.rels(&new) { if !self.dr.contains_key(&i) { self.now.insert(i, r.clone()); } self.was.insert(i, r); }
    }
    /// Those these are members of.
    fn above(&mut self, of: FxHashSet<u64>) { let ids = self.old.parents(&of); self.ask(ids) }
}
/// The relations among a relation's members.
fn inner(ms: &[(u64, Str)]) -> impl Iterator<Item = u64> + '_ { ms.iter().filter(|m| m.0 >> T == 2).map(|m| m.0 & ((1 << T) - 1)) }

/// Is a relation, by its tags and whether it has others in it, one a layer keeps fresh? Routes, borders and groups of
/// relations aren't: they're as of the full build (#640's exceptions), whose shapes are most of what a planet's layer
/// would read. A park is, whichever way it's mapped.
pub fn fresh<'a>(tag: impl Fn(&str) -> Option<&'a str>, groups: bool) -> bool {
    let park = matches!(tag("boundary"), Some("protected_area" | "national_park"));
    match tag("type") {
        Some("multipolygon") => park || tag("boundary").is_none(),
        Some("boundary") => park,
        Some("route" | "route_master" | "superroute" | "network" | "collection" | "waterway") => false,
        _ => !groups,
    }
}
fn is_fresh(ms: &[(u64, Str)], tags: &Tags) -> bool { fresh(|k| get(tags, k), inner(ms).next().is_some()) }

/// A feature to write.
struct F { key: u64, tags: Tags, area: bool, bx: [i64; 4], pts: Vec<(i32, i32)>, nodes: Vec<u64>, members: Vec<(u64, Str)>, parents: Vec<u64> }

/// A tile's bytes, as decode_tile reads them: its features (by type, then id), each exported at its place among them.
fn tile(fs: &[&F], at: &FxHashMap<u64, (u32, u32)>, global: &FxHashMap<&str, u64>, min: (i64, i64)) -> Vec<u8> {
    let mut o = vec![];
    put(&mut o, fs.len() as u64);
    let (mut ty, mut prev) = (0, 0);
    for f in fs { let id = f.key & ((1 << T) - 1); while ty < f.key >> T { o.push(0); ty += 1; prev = 0; } put(&mut o, (id - prev) << 1 | 1); prev = id; }
    // (Its own strings: any the GOB hasn't.)
    let mut own: FxHashMap<&str, u64> = FxHashMap::default();
    let mut list: Vec<&str> = vec![];
    let is_global = |s: &str| global.get(s).filter(|i| **i < 1 << 14).copied();
    let mut body = vec![];
    let mut local = |s: &'_ Str| -> u64 { let s: &str = unsafe { std::mem::transmute::<&str, &str>(&**s) }; *own.entry(s).or_insert_with(|| { list.push(s); list.len() as u64 - 1 }) };
    let (mut px, mut py) = min;
    for f in fs {
        let t = f.key >> T;
        let geom = t < 2 && !f.pts.is_empty();
        body.push((!f.tags.is_empty()) as u8 | ((!f.parents.is_empty()) as u8) << 2 | (geom as u8) << 3 | ((t == 2) as u8) << 4 | ((t == 2 || t == 1 && geom) as u8) << 5 | (f.area as u8) << 6);
        if !f.tags.is_empty() {
            let mut g: Vec<(u64, &Str)> = vec![]; let mut l: Vec<(&Str, &Str)> = vec![];
            for (k, v) in &f.tags { match is_global(k) { Some(i) => g.push((i, v)), None => l.push((k, v)) } }
            g.sort_by_key(|x| x.0);
            // (A key and value's type: 1, the GOB's string; 3, the tile's.)
            let mut value = |v: &Str| match global.get(&**v) { Some(i) => (1u64, *i), None => (3, local(v)) };
            let g: Vec<(u64, u64, u64)> = g.into_iter().map(|(k, v)| { let (t, v) = value(v); (k, t, v) }).collect();
            let l: Vec<(&Str, u64, u64)> = l.into_iter().map(|(k, v)| { let (t, v) = value(v); (k, t, v) }).collect();
            // (Its size: of both.)
            let size: u64 = g.iter().map(|x| 4 + (x.1 & 2)).sum::<u64>() + l.iter().map(|x| 6 + (x.1 & 2)).sum::<u64>();
            put(&mut body, size | (!l.is_empty()) as u64);
            if !l.is_empty() { put(&mut body, l.iter().map(|x| 6 + (x.1 & 2)).sum::<u64>() / 2); for (k, t, v) in l { put(&mut body, local(k) << 2 | t); put(&mut body, v); } }
            let mut before = 0;
            for (k, t, v) in g { put(&mut body, (k << 2 | t) - before); before = k << 2; put(&mut body, v); }
        }
        if !f.parents.is_empty() {
            let (mut size, mut b, mut tip, mut tex) = (0, vec![], 0x4000i64, 0x800i64);
            let mut ps: Vec<_> = f.parents.iter().map(|p| at[p]).collect(); ps.sort();
            for (p, x) in ps { let (d, e) = (x as i64 - tex, p as i64 - tip); put(&mut b, zz(d) << 1 | (e != 0 || size == 0) as u64); if e != 0 || size == 0 { put(&mut b, zz(e)); size += wide(e, 15) } size += wide(d, 12); tex += d; tip += e; }
            put(&mut body, size); body.extend(b);
        }
        if t == 0 { let (x, y) = f.pts[0]; put(&mut body, zz(x as i64 - px)); put(&mut body, zz(y as i64 - py)); (px, py) = (x as i64, y as i64); }
        else if t == 1 { if geom {
            put(&mut body, f.pts.len() as u64);
            let (mut x, mut y) = (px, py);
            for p in &f.pts { put(&mut body, zz(p.0 as i64 - x)); put(&mut body, zz(p.1 as i64 - y)); (x, y) = (p.0 as i64, p.1 as i64); }
            (px, py) = (f.pts[0].0 as i64, f.pts[0].1 as i64);
            let mut n = 0i64; for v in &f.nodes { put(&mut body, zz(*v as i64 - n)); n = *v as i64; }
        } } else {
            let b = f.bx;
            for v in [zz(b[0] - px), zz(b[1] - py), (b[2] - b[0]) as u64, (b[3] - b[1]) as u64] { put(&mut body, v) }
            (px, py) = (b[0], b[1]);
            let (mut size, mut m, mut tip, mut tex, mut role) = (0, vec![], 0x4000i64, 0x400i64, "");
            for (k, r) in &f.members {
                let (p, x) = at[k]; let (d, e) = (x as i64 - tex, p as i64 - tip); let new = &**r != role;
                put(&mut m, zz(d) << 3 | ((e != 0) as u64) << 2 | (new as u64) << 1 | 1); size += wide(d, 11);
                if e != 0 { put(&mut m, zz(e)); size += wide(e, 15) }
                if new { match global.get(&**r) { Some(i) => { put(&mut m, i << 1 | 1); size += 2 } None => { put(&mut m, local(r) << 1); size += 4 } } role = r; }
                tex += d; tip += e;
            }
            put(&mut body, size); body.extend(m);
        }
    }
    put(&mut o, list.len() as u64);
    for s in list { let n = s.len(); if n < 128 { o.push(n as u8) } else { o.push((n & 127) as u8 | 128); o.push((n >> 7) as u8) } o.extend(s.as_bytes()); }
    o.extend([0, 0]); // (No shared tags or relation tables.)
    o.extend(body);
    o.push(0); // (Nothing removed.)
    put(&mut o, (fs.len() as u64) << 2 | 3);
    for i in 0..fs.len() as u64 { put(&mut o, i + 1) }
    o
}
fn seal(b: &[u8]) -> Vec<u8> {
    let mut o = (b.len() as u32).to_le_bytes().to_vec();
    o.extend(crc32c::crc32c(b).to_le_bytes());
    let mut c = flate2::write::DeflateEncoder::new(o, flate2::Compression::fast());
    c.write_all(b).unwrap(); c.finish().unwrap()
}

type Edits = (FxHashMap<u64, Option<((i32, i32), Tags)>>, FxHashMap<u64, Option<(Vec<u64>, Tags)>>, FxHashMap<u64, Option<(Vec<(u64, Str)>, Tags)>>);
/// Diffs' nodes, ways and relations, each as the last has it.
fn diffs(osc: &str) -> Edits {
    let mut files: Vec<_> = std::fs::read_dir(osc).unwrap().map(|e| e.unwrap().path()).collect(); files.sort();
    files.truncate(std::env::var("HOURS").map_or(usize::MAX, |v| v.parse().unwrap()));
    let (mut dn, mut dw, mut dr) = (FxHashMap::default(), FxHashMap::default(), FxHashMap::default());
    for c in files.chunks(16) { for ev in c.par_iter().map(|p| parse(p)).collect::<Vec<_>>().into_iter().flatten() { match ev { Ev::Node(i, v) => { dn.insert(i, v); } Ev::Way(i, v) => { dw.insert(i, v); } Ev::Rel(i, v) => { dr.insert(i, v); } } } }
    (dn, dw, dr)
}
/// The edits alone, to SINCE, and no layer: to catch up to a build, whose edits are in it.
///   goblin-rs layer edits OLD OSC_DIR SINCE    (OLD: a whole planet's)
pub fn edits(old: &str, osc: &str, since: &str) {
    let p = crate::Phase::start("diffs read");
    let (dn, dw, mut dr) = diffs(osc);
    p.done();
    let p = crate::Phase::start("where their nodes are");
    let old = Old::open(old, Some(since));
    let had: FxHashMap<u64, Rel> = old.rels(&dr.keys().copied().collect()).into_iter().collect();
    dr.retain(|i, v| had.get(i).is_some_and(|r| is_fresh(&r.0, &r.1)) || v.as_ref().is_some_and(|v| is_fresh(&v.0, &v.1)));
    let pos = old.places(&dw.values().flatten().flat_map(|v| &v.0).filter(|n| !dn.contains_key(n)).copied().collect());
    let place = |n: &u64| match dn.get(n) { Some(v) => v.as_ref().map(|v| v.0), None => pos.get(n).copied() };
    let mut all = Since::default();
    all.ways = dw.into_par_iter().map(|(i, v)| (i, v.and_then(|(ns, tags)| {
        let mut w = Way { nodes: ns, pts: vec![], tags, area: false };
        w.area = flag(&w);
        (w.nodes, w.pts) = w.nodes.iter().filter_map(|n| Some((*n, place(n)?))).unzip();
        (!w.pts.is_empty()).then_some(w)
    }))).collect();
    all.rels = dr.into_iter().map(|(i, v)| (i, v.map(|(ms, tags)| { let area = area_rel(&tags); (ms, tags, area, had.get(&i).and_then(|r| r.3)) }))).collect();
    all.nodes = dn;
    all.add_to(since);
    p.done();
    old.said();
}
fn area_rel(tags: &Tags) -> bool { matches!(get(tags, "type"), Some("multipolygon" | "boundary")) }

pub fn run(old: &str, osc: &str, out: &str, since: Option<&str>) {
    let p = crate::Phase::start("diffs read");
    let (dn, dw, mut dr) = diffs(osc);
    p.done();
    let p = crate::Phase::start("what changed found");
    let old = &Old::open(old, since);
    let none_of = FxHashSet::default();
    // (A relation edited to be one that's kept fresh, or no more one: that too.)
    let had: FxHashMap<u64, Rel> = old.rels(&dr.keys().copied().collect()).into_iter().collect();
    dr.retain(|i, v| had.get(i).is_some_and(|r| is_fresh(&r.0, &r.1)) || v.as_ref().is_some_and(|v| is_fresh(&v.0, &v.1)));
    let mut rs = Rels { old, dr: &dr, asked: Default::default(), was: Default::default(), now: Default::default() };
    rs.ask(dr.iter().flat_map(|(i, v)| std::iter::once(*i).chain(v.iter().flat_map(|v| inner(&v.0)))));
    // Ways edited, or with a node edited: as they were.
    let was = old.ways(&dw.keys().copied().collect(), &dn.keys().copied().collect(), |_| false);
    // (A cut: only the diffs' things that are of it; new ones, by a node of it or in the diffs beside them.)
    // (By its smallest tile: is it one the cut has?)
    let g = old.head();
    let home = homes(&g);
    let whole = g.order.iter().all(|t| g.tiles[t].size > 0);
    let here = |p: (i32, i32)| whole || { let b = [p.0 as i64, p.1 as i64, p.0 as i64, p.1 as i64]; let t = home(&b); g.info[&t].zoom > 6 && g.tiles.get(&t).is_some_and(|e| e.size > 0) };
    // (New ways of old nodes alone, new relations' nodes: are those here?)
    let ask: FxHashSet<u64> = dw.iter().filter(|(i, _)| !was.contains_key(i)).filter_map(|(_, v)| v.as_ref()?.0.first().copied())
        .chain(dr.iter().filter(|(i, _)| !rs.was.contains_key(i)).filter_map(|(_, v)| v.as_ref()).flat_map(|v| v.0.iter().filter(|m| m.0 >> T == 0).map(|m| m.0))).filter(|n| !dn.contains_key(n)).collect();
    let (olds, _) = old.nodes(&ask);
    let known = |n: &u64| match dn.get(n) { Some(v) => v.as_ref().is_some_and(|v| here(v.0)), None => olds.get(n).is_some_and(|p| here(*p)) };
    let mut now: FxHashMap<u64, Way> = was.iter().filter(|(i, _)| !dw.contains_key(i)).map(|(i, w)| (*i, w.clone())).collect();
    for (i, v) in &dw { if let Some((ns, tags)) = v {
        if was.contains_key(i) || ns.iter().any(known) { let mut w = Way { nodes: ns.clone(), pts: vec![], tags: tags.clone(), area: false }; w.area = flag(&w); now.insert(*i, w); }
    } }
    let mut only: FxHashSet<u64> = now.keys().map(|i| 1 << T | i).collect();
    // Nodes whose ways changed, or whose way's tags did: the others that have them (their junctions, shared nodes).
    let mut near: FxHashSet<u64> = FxHashSet::default();
    let (none, no) = (vec![], Tags::new());
    for i in dw.keys().filter(|i| was.contains_key(i) || now.contains_key(i)) {
        let (a, b) = (was.get(i), now.get(i));
        let (x, y): (FxHashSet<u64>, FxHashSet<u64>) = (a.map_or(&none, |w| &w.nodes).iter().copied().collect(), b.map_or(&none, |w| &w.nodes).iter().copied().collect());
        if a.map_or(&no, |w| &w.tags) != b.map_or(&no, |w| &w.tags) { near.extend(x.union(&y)) } else { near.extend(x.symmetric_difference(&y)) }
    }
    // Relations as they are now; whose parents change; which change by their members.
    let mut kids: FxHashSet<u64> = FxHashSet::default();
    for (i, v) in &dr {
        let before: FxHashSet<u64> = rs.was.get(i).map_or(Default::default(), |r| r.0.iter().map(|m| m.0).collect());
        let after: FxHashSet<u64> = v.as_ref().map_or(Default::default(), |v| v.0.iter().map(|m| m.0).collect());
        kids.extend(before.symmetric_difference(&after));
        if let Some((ms, tags)) = v { rs.now.insert(*i, (ms.clone(), tags.clone(), area_rel(tags), rs.was.get(i).and_then(|r| r.3))); }
    }
    kids.remove(&0);
    let wanted: FxHashSet<u64> = kids.iter().filter(|k| *k >> T == 1).map(|k| k & ((1 << T) - 1)).collect();
    // (A node that's a feature now, or no more: what has it shares it, or doesn't. And so an untagged way's, in another relation now.)
    near.extend(old.ways(&wanted, &none_of, |_| false).into_values().filter(|w| bare(w)).flat_map(|w| w.nodes));
    let (_, old_tags) = old.nodes(&dn.keys().chain(&near).copied().collect());
    near.extend(dn.iter().filter(|(i, v)| old_tags.contains_key(i) != v.as_ref().is_some_and(|v| !v.1.is_empty())).map(|(i, _)| *i));
    let beside = old.ways(&wanted, &near, |i| dw.contains_key(&i));
    // (An untagged one: the relations whose outline it is.)
    let lines: FxHashSet<u64> = beside.iter().filter(|(_, w)| bare(w)).map(|(i, _)| 1 << T | i).collect();
    for (i, w) in beside { only.insert(1 << T | i); now.entry(i).or_insert(w); }
    let moved = |k: &u64| match k >> T { 0 => dn.contains_key(k), 1 => { let i = k & ((1 << T) - 1); dw.contains_key(&i) || was.contains_key(&i) } _ => false };
    // (Of the old ones, those that may: what's moved or beside is in them, or in what's in them.)
    rs.above(dn.keys().copied().chain(dw.keys().chain(was.keys()).map(|i| 1 << T | i)).chain(lines.iter().copied()).collect());
    rs.ask(kids.iter().filter(|k| *k >> T == 2).map(|k| k & ((1 << T) - 1)));
    let mut changed: FxHashSet<u64> = dr.keys().filter(|i| rs.was.contains_key(i) || rs.now.get(i).is_some_and(|r| r.0.iter().any(|m| m.0 >> T == 0 && known(&m.0) || now.contains_key(&(m.0 & ((1 << T) - 1))) && m.0 >> T == 1 || m.0 >> T == 2 && rs.was.contains_key(&(m.0 & ((1 << T) - 1)))))).copied().collect();
    { let Rels { was, now, .. } = &mut rs; now.retain(|i, _| was.contains_key(i) || changed.contains(i)); }
    changed.extend(rs.now.iter().filter(|(_, r)| r.0.iter().any(|m| moved(&m.0))).map(|(i, _)| *i));
    let keep = |changed: &mut FxHashSet<u64>, rs: &Rels| changed.retain(|i| dr.contains_key(i) || rs.now.get(i).is_some_and(|r| is_fresh(&r.0, &r.1)));
    keep(&mut changed, &rs);
    // (And those they're in, as far up as a shape reaches down: LEVELS.)
    for _ in 0..crate::build::LEVELS { rs.above(changed.iter().map(|i| 2 << T | i).collect()); let more: Vec<u64> = rs.now.iter().filter(|(i, r)| !changed.contains(i) && inner(&r.0).any(|m| changed.contains(&m))).map(|(i, _)| *i).collect(); changed.extend(more); keep(&mut changed, &rs); }
    changed.extend(kids.iter().filter(|k| *k >> T == 2).map(|k| k & ((1 << T) - 1)));
    changed.extend(rs.now.iter().filter(|(_, r)| r.0.iter().any(|m| lines.contains(&m.0))).map(|(i, _)| *i));
    keep(&mut changed, &rs);
    changed.retain(|i| rs.now.contains_key(i));
    only.extend(changed.iter().map(|i| 2 << T | i));
    let node_keys: Vec<u64> = dn.iter().filter(|(_, v)| v.as_ref().is_some_and(|(p, t)| !t.is_empty() && here(*p))).map(|(i, _)| *i).chain(kids.iter().filter(|k| *k >> T == 0).copied())
        .chain(near.iter().filter(|n| !dn.contains_key(n) && old_tags.contains_key(n)).copied()).collect();
    only.extend(&node_keys);
    // Beside them: what the relations are made of, and the ways that meet the changed ones.
    let mut need: FxHashSet<u64> = FxHashSet::default();
    // (Down to where a shape reaches: a network of networks may be a country's every bus route.)
    let (mut seen, mut level) = (changed.clone(), changed.iter().copied().collect::<Vec<u64>>());
    for l in 0..=crate::build::LEVELS {
        need.extend(level.iter().flat_map(|i| rs.now[i].0.iter().map(|m| m.0)).filter(|m| m >> T < 2));
        if l == crate::build::LEVELS { break }
        let next: FxHashSet<u64> = level.iter().flat_map(|i| inner(&rs.now[i].0)).filter(|i| !seen.contains(i)).collect();
        rs.ask(next.iter().copied());
        level = next.into_iter().filter(|i| rs.now.contains_key(i)).collect();
        seen.extend(&level);
    }
    // (And that meet a changed relation's own lines: its ways with no tags.)
    let needed: FxHashSet<u64> = need.iter().filter(|k| *k >> T == 1).map(|k| k & ((1 << T) - 1)).collect();
    let more = old.ways(&needed, &none_of, |i| now.contains_key(&i) || dw.contains_key(&i));
    now.extend(more);
    let touch: FxHashSet<u64> = now.iter().filter(|(i, w)| need.contains(&(1 << T | **i)) && bare(w)).flat_map(|(_, w)| w.nodes.iter().copied()).chain(only.iter().filter(|k| *k >> T == 1).flat_map(|k| now[&(k & ((1 << T) - 1))].nodes.iter().copied())).collect();
    // Where every node is.
    let mut ask: FxHashSet<u64> = dw.keys().filter_map(|i| now.get(i)).flat_map(|w| w.nodes.iter().copied()).filter(|n| !dn.contains_key(n)).collect();
    // (And the tagged ones of the changed ways: junctions, #768.)
    ask.extend(touch.iter().filter(|n| !dn.contains_key(n)));
    ask.extend(node_keys.iter().chain(need.iter().filter(|k| *k >> T == 0)).filter(|n| !dn.contains_key(n)));
    // (Asked while its tiles are held.)
    let mut hide = FxHashSet::default();
    if since.is_some() {
        hide.extend(only.iter().chain(&node_keys)); hide.extend(dn.keys()); hide.extend(dw.keys().map(|i| 1 << T | i)); hide.extend(dr.keys().map(|i| 2 << T | i));
    }
    let (more, pos, tags) = old.both(&touch, &ask, |i| now.contains_key(&i) || dw.contains_key(&i));
    now.extend(more);
    let replaced = since.map(|_| old.whole(&hide));
    old.rest();
    p.done();

    let p = crate::Phase::start("the GOB written");
    let place = |n: &u64| match dn.get(n) { Some(v) => v.as_ref().map(|v| v.0), None => pos.get(n).copied() };
    let mut ways: FxHashMap<u64, Way> = FxHashMap::default();
    // (Its ways are moved, not copied: there may be millions.)
    for (i, mut w) in now {
        let edited = dw.contains_key(&i);
        let (mut pts, mut ns) = (vec![], vec![]);
        for (k, n) in w.nodes.iter().enumerate() { let p = if dn.contains_key(n) || edited { place(n) } else { Some(w.pts[k]) }; if let Some(p) = p { pts.push(p); ns.push(*n); } }
        if pts.is_empty() { only.remove(&(1 << T | i)); continue }
        (w.nodes, w.pts) = (ns, pts);
        ways.insert(i, w);
    }
    if let Some(d) = since {
        let mut edits = Since::default();
        // (A way that isn't here, now or before: another place's, of a cut.)
        edits.ways.extend(dw.keys().filter(|i| ways.contains_key(i) || was.contains_key(i)).map(|i| (*i, ways.get(i).cloned())));
        edits.rels.extend(dr.iter().filter_map(|(i, v)| if v.is_none() { Some((*i, None)) } else { Some((*i, Some(rs.now.get(i)?.clone()))) }));
        edits.nodes = dn.clone();
        edits.add_to(d);
    }
    let on: FxHashSet<u64> = touch.iter().filter(|n| match dn.get(n) { Some(v) => v.as_ref().is_some_and(|v| !v.1.is_empty()), None => tags.get(n).is_some_and(|t| !t.is_empty()) }).copied().collect();
    let mut nodes = FxHashMap::default();
    for n in node_keys.iter().chain(need.iter().filter(|k| *k >> T == 0)).chain(&on) {
        let Some(p) = place(n).filter(|p| need.contains(n) || on.contains(n) || here(*p)) else { only.remove(n); continue };
        let g = match dn.get(n) { Some(v) => v.as_ref().map(|v| v.1.clone()).unwrap_or_default(), None => tags.get(n).cloned().unwrap_or_default() };
        nodes.insert(*n, (p, g));
    }
    // (Its parents: of the changed ones, and of untagged ways.)
    rs.above(only.iter().copied().chain(ways.iter().filter(|(_, w)| bare(w)).map(|(i, _)| 1 << T | i)).collect());
    hide = only.clone();
    hide.extend(dn.keys().filter(|i| old_tags.contains_key(i))); hide.extend(dw.keys().filter(|i| was.contains_key(i)).map(|i| 1 << T | i)); hide.extend(dr.keys().filter(|i| rs.was.contains_key(i)).map(|i| 2 << T | i));
    let parts = Parts { ways, nodes, rels: rs.now, whole: seen, only, hide };
    if let Some(mut w) = replaced {
        parts.save(&format!("{out}.parts"));
        // (A cut's: not another place's nodes, which are among the edits since.)
        w.only.retain(|k| parts.hide.contains(k) && (k >> T > 0 || here(w.nodes[k].0)));
        let only = w.only.clone();
        let w = w.just(only);
        w.save(&format!("{out}.was.parts"));
        w.write(&g, &format!("{out}.was"));
    }
    parts.write(&g, out);
    p.done();
    old.said();
}

/// A way with no tags but GeoDesk's own.
fn bare(w: &Way) -> bool { w.tags.iter().all(|t| !crate::junctions::is_tag(&t.0)) }
fn boxed(ps: &[(i32, i32)]) -> [i64; 4] { ps.iter().fold([i64::MAX, i64::MAX, i64::MIN, i64::MIN], |b, p| [b[0].min(p.0 as i64), b[1].min(p.1 as i64), b[2].max(p.0 as i64), b[3].max(p.1 as i64)]) }
/// The smallest of a GOB's tiles that holds a box.
fn homes(g: &crate::archive::Archive) -> impl Fn(&[i64; 4]) -> u32 {
    let by: FxHashMap<(u32, i64, i64), u32> = g.info.values().map(|t| ((t.zoom, t.col, t.row), t.tip)).collect();
    let mut zooms: Vec<u32> = by.keys().map(|k| k.0).collect(); zooms.sort_unstable(); zooms.dedup(); zooms.reverse();
    move |b| { for &z in &zooms { let c = (crate::mercator::column_from_x(b[0], z), crate::mercator::row_from_y(b[3], z)); if c == (crate::mercator::column_from_x(b[2], z), crate::mercator::row_from_y(b[1], z)) { if let Some(t) = by.get(&(z, c.0, c.1)) { return *t } } } 1 }
}

/// What a layer's GOB is written of, kept (OUT.gob.parts) so that several can be made one:
///   goblin-rs layer join OLD OUT.gob A.gob B.gob …    (in order, each made with SINCE over those before)
#[derive(Default)]
pub struct Parts {
    /// The features, those that changed and those beside them, as they are now; a relation's members all, here or not.
    pub ways: FxHashMap<u64, Way>, pub nodes: FxHashMap<u64, ((i32, i32), Tags)>, pub rels: FxHashMap<u64, Rel>,
    /// The relations written whole. (Another: as a line, of the members that are here.)
    pub whole: FxHashSet<u64>,
    pub only: FxHashSet<u64>, pub hide: FxHashSet<u64>,
}
impl Parts {
    /// A later layer's over it: what that one hides is gone, and what it has is as it has it.
    fn over(&mut self, b: Parts) {
        for k in &b.hide {
            let i = k & ((1 << T) - 1);
            match k >> T { 0 => { self.nodes.remove(&i); } 1 => { self.ways.remove(&i); } _ => { self.rels.remove(&i); self.whole.remove(&i); } }
            self.only.remove(k);
        }
        self.ways.extend(b.ways); self.nodes.extend(b.nodes); self.rels.extend(b.rels);
        self.whole.extend(b.whole); self.only.extend(b.only); self.hide.extend(b.hide);
    }
    /// These of what changed, and what those that are relations are of; nothing else beside them.
    fn just(mut self, keep: FxHashSet<u64>) -> Parts {
        let (mut has, mut next): (_, Vec<u64>) = (keep.clone(), keep.iter().copied().collect());
        while let Some(k) = next.pop() {
            if k >> T == 2 { if let Some(r) = self.rels.get(&(k & ((1 << T) - 1))) { next.extend(r.0.iter().map(|m| m.0).filter(|m| has.insert(*m))) } }
        }
        self.nodes.retain(|i, _| has.contains(i)); self.ways.retain(|i, _| has.contains(&(1 << T | i))); self.rels.retain(|i, _| has.contains(&(2 << T | i)));
        self.whole.retain(|i| has.contains(&(2 << T | i)));
        Parts { only: keep, hide: FxHashSet::default(), ..self }
    }
    /// An earlier layer's stays as it is: this adds what it hasn't.
    fn under(&mut self, b: Parts) {
        for (i, v) in b.ways { self.ways.entry(i).or_insert(v); }
        for (i, v) in b.nodes { self.nodes.entry(i).or_insert(v); }
        for (i, v) in b.rels { self.rels.entry(i).or_insert(v); }
        self.whole.extend(b.whole); self.only.extend(b.only);
    }
    fn save(&self, path: &str) {
        let some = |ids: &FxHashSet<u64>| ids.iter().map(|i| (*i, Some(()))).collect::<FxHashMap<_, _>>();
        let mut o = vec![];
        crate::since::each(&mut o, self.nodes.iter().map(|(i, v)| (*i, Some(v))), |o, v| crate::since::put_node(o, v));
        crate::since::each(&mut o, self.ways.iter().map(|(i, v)| (*i, Some(v))), |o, v| crate::since::put_way(o, v));
        crate::since::each(&mut o, self.rels.iter().map(|(i, v)| (*i, Some(v))), |o, v| crate::state::put_rel(o, v));
        for s in [&self.whole, &self.only, &self.hide] { crate::since::each(&mut o, some(s).iter().map(|(i, v)| (*i, v.as_ref())), |_, _| {}) }
        std::fs::write(path, zstd::bulk::compress(&o, 1).unwrap()).unwrap();
    }
    fn open(path: &str) -> Parts {
        let b = zstd::decode_all(std::fs::File::open(path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap();
        let (b, p) = (&b[..], &mut 0);
        fn all<V>(b: &[u8], p: &mut usize, f: impl Fn(&[u8], &mut usize) -> V) -> FxHashMap<u64, V> { crate::since::read(b, p, f).into_iter().filter_map(|(i, v)| Some((i, v?))).collect() }
        let (nodes, ways, rels) = (all(b, p, crate::since::get_node), all(b, p, crate::since::get_way), all(b, p, crate::state::get_rel));
        let mut ids = || all(b, p, |_, _| ()).into_keys().collect();
        Parts { nodes, ways, rels, whole: ids(), only: ids(), hide: ids() }
    }
    /// The GOB: OUT.gob, and its .only and .hide.
    fn write(self, g: &crate::archive::Archive, out: &str) {
        let Parts { ways, nodes, rels, whole: mut seen, only, hide } = self;
        let home = homes(g);
        let mut fs: FxHashMap<u64, F> = FxHashMap::default();
        let plain: FxHashSet<u64> = ways.iter().filter(|(_, w)| bare(w)).map(|(i, _)| 1 << T | i).collect();
        for (i, mut w) in ways {
            let b = boxed(&w.pts);
            if w.area { w.pts.pop(); w.nodes.pop(); }
            fs.insert(1 << T | i, F { key: 1 << T | i, tags: w.tags, area: w.area, bx: b, pts: w.pts, nodes: w.nodes, members: vec![], parents: vec![] });
        }
        for (n, (p, g)) in nodes { fs.insert(n, F { key: n, tags: g, area: false, bx: boxed(&[p]), pts: vec![p], nodes: vec![], members: vec![], parents: vec![] }); }
        // (Parents: of the changed ones, and of untagged ways, which are theirs to share. One not here already: with those of its members
        // that are, as a line, which any of an area's ways are.)
        let line = |g: &Tags, area: bool| if area { g.iter().map(|(k, v)| (k.clone(), if &**k == "type" { Str::from("route") } else { v.clone() })).collect() } else { g.clone() };
        for (i, r) in &rels { let k = 2 << T | i; let mut is = false; for (m, _) in &r.0 { if only.contains(m) { if m >> T < 2 { if let Some(f) = fs.get_mut(m) { f.parents.push(k); is = true } } else { is = true } } else if plain.contains(m) { is = true } } if is && !seen.contains(i) { seen.insert(*i); fs.insert(k, F { key: k, tags: line(&r.1, r.2), area: false, bx: [i64::MAX, i64::MAX, i64::MIN, i64::MIN], pts: vec![], nodes: vec![], members: r.0.clone(), parents: vec![] }); } }
        for i in &seen { let r = &rels[i]; let k = 2 << T | i; let whole = !fs.contains_key(&k); fs.entry(k).or_insert(F { key: k, tags: r.1.clone(), area: r.2, bx: [i64::MAX, i64::MAX, i64::MIN, i64::MIN], pts: vec![], nodes: vec![], members: if whole { r.0.clone() } else { vec![] }, parents: vec![] }); }
        let inside: Vec<u64> = seen.iter().filter(|i| only.contains(&(2 << T | **i))).copied().collect();
        let mut up: FxHashMap<u64, Vec<u64>> = FxHashMap::default();
        for (i, r) in &rels { for (m, _) in &r.0 { if m >> T == 2 { up.entry(*m).or_default().push(2 << T | i) } } }
        for i in inside { if let Some(ps) = up.get(&(2 << T | i)) { let ps: Vec<u64> = ps.iter().filter(|p| fs.contains_key(p)).copied().collect(); fs.get_mut(&(2 << T | i)).unwrap().parents = ps; } }
        let keys: FxHashSet<u64> = fs.keys().copied().collect();
        // (Members that aren't here, a cut's or too far down: so its box is at least what it was.)
        for f in fs.values_mut() { if f.key >> T == 2 && (only.contains(&f.key) || seen.contains(&(f.key & ((1 << T) - 1)))) && f.members.iter().any(|m| !keys.contains(&m.0)) { if let Some(b) = rels[&(f.key & ((1 << T) - 1))].3 { f.bx = b } } }
        for f in fs.values_mut() { f.members.retain(|m| keys.contains(&m.0)); f.parents.sort(); f.parents.dedup(); }
        // (Relations' boxes: their members', and so on down.)
        for _ in 0..8 { let next: Vec<(u64, [i64; 4])> = fs.values().filter(|f| f.key >> T == 2 && !f.members.is_empty()).map(|f| (f.key, f.members.iter().map(|m| fs[&m.0].bx).filter(|b| b[0] <= b[2]).fold(f.bx, |a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]))).collect(); let mut same = true; for (k, b) in next { let f = fs.get_mut(&k).unwrap(); if f.bx != b { f.bx = b; same = false } } if same { break } }
        for f in fs.values_mut() { if f.bx[0] > f.bx[2] { f.bx = [0; 4] } }

        // Each to the smallest tile that holds it.
        let mut tiles: FxHashMap<u32, Vec<&F>> = FxHashMap::default();
        for f in fs.values() { tiles.entry(home(&f.bx)).or_default().push(f) }
        let mut at: FxHashMap<u64, (u32, u32)> = FxHashMap::default();
        for (t, v) in &mut tiles { v.sort_by_key(|f| f.key); for (i, f) in v.iter().enumerate() { at.insert(f.key, (*t, i as u32)); } }
        let global: FxHashMap<&str, u64> = g.meta.strings.iter().enumerate().map(|(i, s)| (s.as_str(), i as u64)).collect();
        let made: FxHashMap<u32, Vec<u8>> = tiles.par_iter().map(|(t, v)| { let b = g.info[t].bounds; (*t, seal(&tile(v, &at, &global, (b.min_x, b.min_y)))) }).collect();
        let n = g.header.tile_count as usize;
        let mut head = vec![0u8; 64 + 8 * n + 4 + g.header.metadata_chunk_size as usize];
        std::os::unix::fs::FileExt::read_exact_at(&g.file, &mut head, 0).unwrap();
        for (i, t) in g.order.iter().enumerate() { head[68 + 8 * i..72 + 8 * i].copy_from_slice(&(made.get(t).map_or(0, |b| b.len() as u32)).to_le_bytes()) }
        let crc = crc32c::crc32c(&head[..64 + 8 * n]); head[64 + 8 * n..68 + 8 * n].copy_from_slice(&crc.to_le_bytes());
        let mut f = std::io::BufWriter::new(std::fs::File::create(out).unwrap());
        f.write_all(&head).unwrap();
        for t in &g.order { if let Some(b) = made.get(t) { f.write_all(b).unwrap() } }
        f.flush().unwrap();
        let lost: usize = made.keys().filter(|t| !g.tiles.contains_key(t)).count(); assert_eq!(lost, 0, "tiles not in the catalog");
        for (name, set) in [("only", &only), ("hide", &hide)] { let mut v: Vec<u64> = set.iter().copied().collect(); v.sort_unstable(); std::fs::write(format!("{out}.{name}"), v.iter().flat_map(|k| k.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
            // (As furfle-sql reads it, latest.rs's Hide.)
            if name == "hide" { let (mut o, mut last) = (vec![], 0); for k in v { put(&mut o, k - last); last = k } std::fs::write(format!("{out}.hide.bin"), zstd::bulk::compress(&o, 19).unwrap()).unwrap() }
        }
        println!("{} features, {} of them changed, in {} tiles: {} bytes", fs.len(), only.len(), made.len(), std::fs::metadata(out).unwrap().len());
    }
}
pub fn join(old: &str, out: &str, of: &[String]) {
    let g = Old::open(old, None).head();
    let write = |parts: Parts, out: &str| { parts.save(&format!("{out}.parts")); parts.write(&g, out) };
    // (One, then the other: a day's of the planet are 3 GB each.)
    let p = crate::Phase::start("the layers joined");
    let mut all = Parts::default();
    for f in of { all.over(Parts::open(&format!("{f}.parts"))) }
    write(all, out);
    p.done();
    // (What they replace: as it was before the first that did.)
    let p = crate::Phase::start("what they replace joined");
    let (mut was, mut done) = (Parts::default(), FxHashSet::default());
    for f in of {
        let b = Parts::open(&format!("{f}.was.parts"));
        let keep = b.only.difference(&done).copied().collect();
        was.under(b.just(keep));
        done.extend(touched(f));
    }
    write(was, &format!("{out}.was"));
    p.done();
}

fn ids(f: &str) -> FxHashSet<u64> { std::fs::read(f).unwrap_or_else(|e| panic!("{f}: {e}")).chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect() }
/// What a layer hides or has: new ones too, which aren't what a build before it has.
fn touched(f: &str) -> FxHashSet<u64> { let mut v = ids(&format!("{f}.hide")); v.extend(ids(&format!("{f}.only"))); v }

/// What a layer replaces of the build, and of each of the layers it's over, as they were there: OUT.gob.old, OUT.gob.old.1, ….
/// Not what a layer between has replaced already: furfle-sql takes each away once.
///   goblin-rs layer over OLD OUT.gob A.gob [B.gob …]    (each over those before it, OUT.gob over them all)
pub fn over(old: &str, out: &str, under: &[String]) {
    let p = crate::Phase::start("what's under it read");
    let g = Old::open(old, None).head();
    let mut left = ids(&format!("{out}.hide"));
    let mut made = vec![];
    for (i, f) in under.iter().enumerate().rev() {
        let parts = Parts::open(&format!("{f}.parts"));
        made.push((format!("{out}.old.{}", i + 1), once(parts, &left)));
        for k in touched(f) { left.remove(&k); }
    }
    made.push((format!("{out}.old"), once(Parts::open(&format!("{out}.was.parts")), &left)));
    p.done();
    for (out, parts) in made { parts.write(&g, &out) }
}
/// Of what a build or layer has, those hidden first by the layer asked of.
fn once(parts: Parts, left: &FxHashSet<u64>) -> Parts {
    let keep = parts.only.intersection(left).copied().collect();
    parts.just(keep)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::sorted;
    use crate::tile::{decode_tile, MemberRef};

    /// What a layer takes from one under it: what it hides that's there, with a relation's members and not what was beside it.
    #[test]
    fn what_is_taken_once() {
        let ids = |s: &mut dyn Iterator<Item = &u64>| { let mut v: Vec<u64> = s.copied().collect(); v.sort(); v };
        let rel = |of: &[u64]| -> Rel { (of.iter().map(|m| (*m, Str::from(""))).collect(), vec![], true, None) };
        let mut p = Parts::default();
        for i in 1..=5 { p.nodes.insert(i, ((0, 0), vec![])); }
        p.rels.insert(7, rel(&[2, 2 << T | 8])); p.rels.insert(8, rel(&[3])); p.rels.insert(9, rel(&[4]));
        p.whole = [7, 8, 9].into_iter().collect();
        p.only = [1, 5, 2 << T | 7].into_iter().collect();
        // (4's hidden, but only beside: not this layer's own.)
        let p = once(p, &[1, 4, 2 << T | 7].into_iter().collect());
        assert_eq!(ids(&mut p.nodes.keys()), [1, 2, 3]);
        assert_eq!(ids(&mut p.rels.keys()), [7, 8]);
        assert_eq!(ids(&mut p.whole.iter()), [7, 8]);
        assert_eq!(ids(&mut p.only.iter()), [1, 2 << T | 7]);
    }

    /// What's kept fresh between builds, and what isn't.
    #[test]
    fn what_is_fresh() {
        let f = |tags: &[(&str, &str)], groups| fresh(|k| tags.iter().find(|t| t.0 == k).map(|t| t.1), groups);
        assert!(f(&[("type", "multipolygon"), ("leisure", "park")], false));
        assert!(f(&[("type", "boundary"), ("boundary", "national_park")], false) && f(&[("type", "multipolygon"), ("boundary", "protected_area")], false));
        assert!(f(&[("type", "site")], false) && f(&[], false));
        assert!(!f(&[("type", "boundary"), ("boundary", "administrative")], false) && !f(&[("type", "multipolygon"), ("boundary", "administrative")], false));
        assert!(!f(&[("type", "route"), ("route", "bus")], false) && !f(&[("type", "network")], false) && !f(&[("type", "site")], true));
    }

    /// Two layers' made one: what the later hides is gone, what it has is as it has it, and the rest stays; saved, and read back.
    #[test]
    fn one_layer_over_another() {
        let way = |v: &str| Way { nodes: vec![1, 2], pts: vec![(1, 2), (3, 4)], tags: vec![(Str::from("name"), Str::from(v))], area: false };
        let rel = |m: u64| -> Rel { (vec![(1 << T | m, Str::from("outer"))], vec![], true, None) };
        let set = |v: &[u64]| v.iter().copied().collect::<FxHashSet<u64>>();
        let (w, r) = (|i: u64| 1 << T | i, |i: u64| 2 << T | i);
        // (Way 1 edited in both, 2 in the first alone, 3 gone in the second, 4 beside both; relation 1 gone, 2 made.)
        let mut a = Parts { only: set(&[7, w(1), w(2), w(3), r(1)]), hide: set(&[w(1), w(2), w(3), w(9), r(1)]), whole: set(&[1]), ..Default::default() };
        a.ways.extend([(1, way("a")), (2, way("a")), (3, way("a")), (4, way("a"))]);
        a.nodes.extend([(7, ((5, 6), vec![])), (8, ((5, 6), vec![]))]);
        a.rels.insert(1, rel(1));
        let mut b = Parts { only: set(&[8, w(1), r(2)]), hide: set(&[8, w(1), w(3), r(1)]), whole: set(&[2]), ..Default::default() };
        b.ways.extend([(1, way("b")), (4, way("b"))]);
        b.nodes.insert(8, ((7, 8), vec![]));
        b.rels.insert(2, rel(4));
        a.over(b);
        let path = std::env::temp_dir().join(format!("parts-{}", std::process::id()));
        let path = path.to_str().unwrap();
        a.save(path);
        let c = Parts::open(path);
        std::fs::remove_file(path).unwrap();
        for p in [a, c] {
            assert!(p.ways == FxHashMap::from_iter([(1, way("b")), (2, way("a")), (4, way("b"))]));
            assert!(p.nodes == FxHashMap::from_iter([(7, ((5, 6), vec![])), (8, ((7, 8), vec![]))]) && p.rels == FxHashMap::from_iter([(2, rel(4))]));
            assert_eq!((p.only, p.hide, p.whole), (set(&[7, 8, w(1), w(2), r(2)]), set(&[8, w(1), w(2), w(3), w(9), r(1)]), set(&[2])));
        }
    }

    /// A tile as written, read back: each kind of feature, tag and reference.
    #[test]
    fn a_tile_read_back() {
        let s = |v: &str| Str::from(v);
        let (n, w, r) = (|i: u64| i, |i: u64| 1 << T | i, |i: u64| 2 << T | i);
        let f = |key, tags: &[(&str, &str)]| F { key, tags: tags.iter().map(|(k, v)| (s(k), s(v))).collect(), area: false, bx: [0; 4], pts: vec![], nodes: vec![], members: vec![], parents: vec![] };
        let long = "é".repeat(90);
        let fs = [
            F { pts: vec![(-7, 9)], parents: vec![r(5), r(9)], ..f(n(3), &[("name", "Yes"), ("zz", "shop"), ("note", &long)]) },
            F { pts: vec![(100, -100)], ..f(n(4), &[]) },
            F { pts: vec![(0, 0), (5, 5), (5, 0)], nodes: vec![11, 3, 12_000_000_000], area: true, parents: vec![r(9)], ..f(w(3), &[("building", "yes"), ("name", "A")]) },
            F { pts: vec![(2_000_000_000, -2_000_000_000), (1, 1)], nodes: vec![4, 5], ..f(w(8), &[("name", "yes")]) },
            F { bx: [-7, 0, 5, 9], members: vec![(n(3), s("stop")), (w(3), s("outer")), (w(3), s("outer")), (r(9), s(""))], ..f(r(5), &[]) },
            F { area: true, parents: vec![r(5)], members: vec![(w(8), s("shop"))], ..f(r(9), &[("type", "multipolygon")]) },
        ];
        // (Two of them in another tile, with far places in it.)
        let mut at: FxHashMap<u64, (u32, u32)> = fs.iter().enumerate().map(|(i, f)| (f.key, (70, i as u32))).collect();
        at.insert(n(3), (90_000, 5000)); at.insert(r(9), (3, 0));
        let global: FxHashMap<&str, u64> = [("", 0), ("building", 1), ("yes", 2), ("name", 3), ("type", 4), ("shop", 5), ("outer", 700)].into_iter().collect();
        let mut g = vec![s("-"); 701];
        for (k, i) in &global { g[*i as usize] = s(k) }
        let b = crate::mercator::Box { min_x: -5000, min_y: 7000, max_x: 0, max_y: 0 };
        let t = decode_tile(tile(&fs.iter().collect::<Vec<_>>(), &at, &global, (b.min_x, b.min_y)), &b).unwrap();
        assert_eq!((t.count(), t.node_count, t.way_count), (6, 2, 2));
        assert_eq!(t.exports, [0, 1, 2, 3, 4, 5]);
        let place = |m: MemberRef| match m { MemberRef::Foreign { tip, tex } => (tip as u32, tex as u32), m => panic!("{m:?}") };
        for (i, f) in fs.iter().enumerate() {
            assert_eq!((t.type_of(i) as u64) << T | t.ids[i], f.key);
            assert_eq!(t.is_area(i), f.area, "{i}");
            let mut want = f.tags.clone(); want.sort();
            assert_eq!(sorted(t.tags(i, &g).map_or(vec![], |g| g.to_vec()).into_iter()), want, "{i}");
            let mut ps: Vec<_> = f.parents.iter().map(|p| at[p]).collect(); ps.sort();
            assert_eq!(t.parent_relations(i).into_iter().map(place).collect::<Vec<_>>(), ps, "{i}");
            match f.key >> T {
                0 => assert_eq!(t.node_xy(i), Some(f.pts[0])),
                1 => { assert_eq!(t.way_node_ids(i).unwrap(), f.nodes); assert_eq!(t.way_coords(i).unwrap(), f.pts.iter().flat_map(|p| [p.0 as f64, p.1 as f64]).collect::<Vec<_>>()) }
                _ => {
                    let b = t.relation(i).unwrap().bounds.unwrap();
                    assert_eq!([b.min_x, b.min_y, b.max_x, b.max_y], f.bx);
                    assert_eq!(t.members(i, &g).into_iter().map(|m| (place(m.r), m.role)).collect::<Vec<_>>(), f.members.iter().map(|m| (at[&m.0], m.1.clone())).collect::<Vec<_>>());
                }
            }
        }
    }
}
