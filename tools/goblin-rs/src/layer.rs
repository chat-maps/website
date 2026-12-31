// SPDX-License-Identifier: AGPL-3.0-only
// The features OSM's diffs change since a GOB, as a small GOB of their own (#640), for the same build to read:
//   goblin-rs layer OLD.gob OSC_DIR OUT.gob    (HOURS: of the diffs, the first so many)
// OUT.gob: the changed features, and those the build needs to see beside them: a changed relation's
// members, ways that share a node with a changed one (junctions), its parent relations. Each in the
// smallest of the old GOB's tiles that holds it. OUT.gob.only: the changed ones (type << 60 | id, u64s:
// ONLY=… for goblin-rs themed and kinds packs just them); OUT.gob.hide: what of the old build they, or their going, replace.
use crate::archive::Archive;
use crate::replay::{each_tile, flag, get, parse, sorted, Ev, Tags, Way};
use crate::tile::{MemberRef, Str};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::io::Write;

const T: u32 = 60;
/// Its members, tags, whether it's an area, and its box in the old GOB.
type Rel = (Vec<(u64, Str)>, Tags, bool, Option<[i64; 4]>);
type Pos = FxHashMap<u64, (i32, i32)>;

fn put(o: &mut Vec<u8>, mut v: u64) { while v > 127 { o.push(v as u8 | 128); v >>= 7 } o.push(v as u8) }
fn zz(v: i64) -> u64 { ((v << 1) ^ (v >> 63)) as u64 }
fn wide(d: i64, bits: u32) -> u64 { if crate::bytes::is_wide(d, bits) { 4 } else { 2 } }

/// The old GOB's ways `want` takes, as their Way (an area's nodes closed again).
fn ways(gob: &str, want: &(dyn Fn(u64, &[u64]) -> bool + Sync)) -> FxHashMap<u64, Way> {
    each_tile(gob, |_, strings, _, t| (0..t.count()).filter(|&i| t.type_of(i) == 1).filter_map(|i| {
        let nodes = t.way_node_ids(i)?;
        if !want(t.ids[i], &nodes) { return None }
        let c = t.way_coords(i).unwrap_or_default();
        let mut w = Way { nodes, pts: c.chunks_exact(2).map(|p| (p[0] as i32, p[1] as i32)).collect(), tags: t.tags(i, strings).map_or(vec![], |g| sorted(g.iter().cloned())), area: t.is_area(i) };
        if w.area && w.nodes.len() > 2 && w.nodes[0] != w.nodes[w.nodes.len() - 1] { w.nodes.push(w.nodes[0]); w.pts.push(w.pts[0]); }
        Some((t.ids[i], w))
    }).collect::<Vec<_>>()).into_iter().flatten().collect()
}
/// Its nodes `want` takes: where, and their tags if they've any.
fn nodes(gob: &str, want: &FxHashSet<u64>) -> (Pos, FxHashMap<u64, Tags>) {
    let (mut pos, mut tags) = (Pos::default(), FxHashMap::default());
    for (p, g) in each_tile(gob, |_, strings, _, t| {
        let (mut p, mut g) = (vec![], vec![]);
        for i in 0..t.count() { match t.type_of(i) {
            0 if want.contains(&t.ids[i]) => if let Some(xy) = t.node_xy(i) { p.push((t.ids[i], xy)); g.push((t.ids[i], t.tags(i, strings).map_or(vec![], |g| sorted(g.iter().cloned())))) },
            1 => if let Some(n) = t.way_node_ids(i) { if n.iter().any(|n| want.contains(n)) { let c = t.way_coords(i).unwrap(); for (k, n) in n.iter().enumerate() { if want.contains(n) { p.push((*n, (c[2 * k] as i32, c[2 * k + 1] as i32))) } } } },
            _ => {}
        } }
        (p, g)
    }) { pos.extend(p); tags.extend(g) }
    (pos, tags)
}
/// Its relations, all.
fn relations(gob: &str) -> FxHashMap<u64, Rel> {
    let got = each_tile(gob, |_, strings, tip, t| {
        let key = |i: usize| (t.type_of(i) as u64) << T | t.ids[i];
        let ex: Vec<u64> = t.exports.iter().map(|&j| if j >= 0 && (j as usize) < t.count() { key(j as usize) } else { 0 }).collect();
        let r: Vec<_> = (0..t.count()).filter(|&i| t.type_of(i) == 2).map(|i| (t.ids[i], t.members(i, strings).into_iter().map(|m| (match m.r { MemberRef::Local(l) if (l as usize) < t.count() => key(l as usize), MemberRef::Local(_) => 0, MemberRef::Foreign { tip, tex } => 3 << 62 | (tip as u64) << 32 | tex as u32 as u64 }, m.role)).collect::<Vec<_>>(), t.tags(i, strings).map_or(vec![], |g| sorted(g.iter().cloned())), t.is_area(i), t.relation(i).and_then(|r| r.bounds).map(|b| [b.min_x, b.min_y, b.max_x, b.max_y]))).collect();
        (tip, ex, r)
    });
    let ex: FxHashMap<u32, Vec<u64>> = got.iter().map(|g| (g.0, g.1.clone())).collect();
    got.into_iter().flat_map(|g| g.2).map(|(i, ms, tags, area, bx)| (i, (ms.into_iter().map(|(k, r)| (if k >> 62 == 3 { ex.get(&((k >> 32) as u32 & 0x3fffffff)).and_then(|e| e.get(k as u32 as usize)).copied().unwrap_or(0) } else { k }, r)).collect(), tags, area, bx))).collect()
}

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

pub fn run(old: &str, osc: &str, out: &str) {
    let p = crate::Phase::start("diffs read");
    let mut files: Vec<_> = std::fs::read_dir(osc).unwrap().map(|e| e.unwrap().path()).collect(); files.sort();
    files.truncate(std::env::var("HOURS").map_or(usize::MAX, |v| v.parse().unwrap()));
    let (mut dn, mut dw, mut dr) = (FxHashMap::default(), FxHashMap::default(), FxHashMap::default());
    for c in files.chunks(16) { for ev in c.par_iter().map(|p| parse(p)).collect::<Vec<_>>().into_iter().flatten() { match ev { Ev::Node(i, v) => { dn.insert(i, v); } Ev::Way(i, v) => { dw.insert(i, v); } Ev::Rel(i, v) => { dr.insert(i, v); } } } }
    p.done();
    let p = crate::Phase::start("what changed found");
    let old_rels = relations(old);
    // Ways edited, or with a node edited: as they were.
    let was = ways(old, &|i, ns| dw.contains_key(&i) || ns.iter().any(|n| dn.contains_key(n)));
    // (A cut: only the diffs' things that are of it; new ones, by a node of it or in the diffs beside them.)
    // (By its smallest tile: is it one the cut has?)
    let g = Archive::open(old).unwrap();
    let by: FxHashMap<(u32, i64, i64), u32> = g.info.values().map(|t| ((t.zoom, t.col, t.row), t.tip)).collect();
    let mut zooms: Vec<u32> = by.keys().map(|k| k.0).collect(); zooms.sort_unstable(); zooms.dedup(); zooms.reverse();
    let home = |b: &[i64; 4]| { for &z in &zooms { let c = (crate::mercator::column_from_x(b[0], z), crate::mercator::row_from_y(b[3], z)); if c == (crate::mercator::column_from_x(b[2], z), crate::mercator::row_from_y(b[1], z)) { if let Some(t) = by.get(&(z, c.0, c.1)) { return *t } } } 1 };
    let whole = g.order.iter().all(|t| g.tiles[t].size > 0);
    let here = |p: (i32, i32)| whole || { let b = [p.0 as i64, p.1 as i64, p.0 as i64, p.1 as i64]; let t = home(&b); g.info[&t].zoom > 6 && g.tiles.get(&t).is_some_and(|e| e.size > 0) };
    // (New ways of old nodes alone, new relations' nodes: are those here?)
    let ask: FxHashSet<u64> = dw.iter().filter(|(i, _)| !was.contains_key(i)).filter_map(|(_, v)| v.as_ref()?.0.first().copied())
        .chain(dr.iter().filter(|(i, _)| !old_rels.contains_key(i)).filter_map(|(_, v)| v.as_ref()).flat_map(|v| v.0.iter().filter(|m| m.0 >> T == 0).map(|m| m.0))).filter(|n| !dn.contains_key(n)).collect();
    let (olds, _) = nodes(old, &ask);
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
    let mut rels: FxHashMap<u64, Rel> = old_rels.iter().filter(|(i, _)| !dr.contains_key(i)).map(|(i, r)| (*i, r.clone())).collect();
    let mut kids: FxHashSet<u64> = FxHashSet::default();
    for (i, v) in &dr {
        let before: FxHashSet<u64> = old_rels.get(i).map_or(Default::default(), |r| r.0.iter().map(|m| m.0).collect());
        let after: FxHashSet<u64> = v.as_ref().map_or(Default::default(), |v| v.0.iter().map(|m| m.0).collect());
        kids.extend(before.symmetric_difference(&after));
        if let Some((ms, tags)) = v { rels.insert(*i, (ms.clone(), tags.clone(), matches!(get(tags, "type"), Some("multipolygon" | "boundary")), old_rels.get(i).and_then(|r| r.3))); }
    }
    kids.remove(&0);
    let wanted: FxHashSet<u64> = kids.iter().filter(|k| *k >> T == 1).map(|k| k & ((1 << T) - 1)).collect();
    // (A node that's a feature now, or no more: what has it shares it, or doesn't. And so an untagged way's, in another relation now.)
    let bare = |w: &Way| w.tags.iter().all(|t| !crate::junctions::is_tag(&t.0));
    near.extend(ways(old, &|i, _| wanted.contains(&i)).into_values().filter(|w| bare(w)).flat_map(|w| w.nodes));
    let (_, old_tags) = nodes(old, &dn.keys().chain(&near).copied().collect());
    near.extend(dn.iter().filter(|(i, v)| old_tags.contains_key(i) != v.as_ref().is_some_and(|v| !v.1.is_empty())).map(|(i, _)| *i));
    let beside = ways(old, &|i, ns| !dw.contains_key(&i) && (wanted.contains(&i) || ns.iter().any(|n| near.contains(n))));
    // (An untagged one: the relations whose outline it is.)
    let lines: FxHashSet<u64> = beside.iter().filter(|(_, w)| bare(w)).map(|(i, _)| 1 << T | i).collect();
    for (i, w) in beside { only.insert(1 << T | i); now.entry(i).or_insert(w); }
    let moved = |k: &u64| match k >> T { 0 => dn.contains_key(k), 1 => { let i = k & ((1 << T) - 1); dw.contains_key(&i) || was.contains_key(&i) } _ => false };
    let mut changed: FxHashSet<u64> = dr.keys().filter(|i| old_rels.contains_key(i) || rels.get(i).is_some_and(|r| r.0.iter().any(|m| m.0 >> T == 0 && known(&m.0) || now.contains_key(&(m.0 & ((1 << T) - 1))) && m.0 >> T == 1 || m.0 >> T == 2 && old_rels.contains_key(&(m.0 & ((1 << T) - 1)))))).copied().collect();
    rels.retain(|i, _| old_rels.contains_key(i) || changed.contains(i));
    changed.extend(rels.iter().filter(|(_, r)| r.0.iter().any(|m| moved(&m.0))).map(|(i, _)| *i));
    loop { let more: Vec<u64> = rels.iter().filter(|(i, r)| !changed.contains(i) && r.0.iter().any(|m| m.0 >> T == 2 && changed.contains(&(m.0 & ((1 << T) - 1))))).map(|(i, _)| *i).collect(); if more.is_empty() { break } changed.extend(more); }
    changed.extend(kids.iter().filter(|k| *k >> T == 2).map(|k| k & ((1 << T) - 1)));
    changed.extend(rels.iter().filter(|(_, r)| r.0.iter().any(|m| lines.contains(&m.0))).map(|(i, _)| *i));
    changed.retain(|i| rels.contains_key(i));
    only.extend(changed.iter().map(|i| 2 << T | i));
    let node_keys: Vec<u64> = dn.iter().filter(|(_, v)| v.as_ref().is_some_and(|(p, t)| !t.is_empty() && here(*p))).map(|(i, _)| *i).chain(kids.iter().filter(|k| *k >> T == 0).copied())
        .chain(near.iter().filter(|n| !dn.contains_key(n) && old_tags.contains_key(n)).copied()).collect();
    only.extend(&node_keys);
    // Beside them: what the relations are made of, and the ways that meet the changed ones.
    let mut need: FxHashSet<u64> = FxHashSet::default();
    let mut todo: Vec<u64> = changed.iter().copied().collect(); let mut seen = changed.clone();
    while let Some(i) = todo.pop() { for (m, _) in &rels[&i].0 { let id = m & ((1 << T) - 1); match m >> T { 2 => if rels.contains_key(&id) && seen.insert(id) { todo.push(id) }, _ => { need.insert(*m); } } } }
    // (And that meet a changed relation's own lines: its ways with no tags.)
    let own: Vec<u64> = ways(old, &|i, _| !now.contains_key(&i) && need.contains(&(1 << T | i))).into_iter().filter(|(_, w)| bare(w)).flat_map(|(_, w)| w.nodes).collect();
    let own: Vec<u64> = own.into_iter().chain(now.iter().filter(|(i, w)| need.contains(&(1 << T | **i)) && bare(w)).flat_map(|(_, w)| w.nodes.iter().copied())).collect();
    let touch: FxHashSet<u64> = own.into_iter().chain(only.iter().filter(|k| *k >> T == 1).flat_map(|k| now[&(k & ((1 << T) - 1))].nodes.iter().copied())).collect();
    for (i, w) in ways(old, &|i, ns| !dw.contains_key(&i) && (need.contains(&(1 << T | i)) || ns.iter().any(|n| touch.contains(n)))) { now.entry(i).or_insert(w); }
    // Where every node is.
    let mut ask: FxHashSet<u64> = dw.keys().filter_map(|i| now.get(i)).flat_map(|w| w.nodes.iter().copied()).filter(|n| !dn.contains_key(n)).collect();
    // (And the tagged ones of the changed ways: junctions, #768.)
    ask.extend(touch.iter().filter(|n| !dn.contains_key(n)));
    ask.extend(node_keys.iter().chain(need.iter().filter(|k| *k >> T == 0)).filter(|n| !dn.contains_key(n)));
    let (pos, tags) = nodes(old, &ask);
    p.done();

    let p = crate::Phase::start("the GOB written");
    let place = |n: &u64| match dn.get(n) { Some(v) => v.as_ref().map(|v| v.0), None => pos.get(n).copied() };
    let mut fs: FxHashMap<u64, F> = FxHashMap::default();
    let bx = |ps: &[(i32, i32)]| ps.iter().fold([i64::MAX, i64::MAX, i64::MIN, i64::MIN], |b, p| [b[0].min(p.0 as i64), b[1].min(p.1 as i64), b[2].max(p.0 as i64), b[3].max(p.1 as i64)]);
    for (i, w) in &now {
        let edited = dw.contains_key(i);
        let mut pts = vec![]; let mut ns = vec![];
        for (k, n) in w.nodes.iter().enumerate() { let p = if dn.contains_key(n) || edited { place(n) } else { Some(w.pts[k]) }; if let Some(p) = p { pts.push(p); ns.push(*n); } }
        if pts.is_empty() { only.remove(&(1 << T | i)); continue }
        let b = bx(&pts);
        if w.area { pts.pop(); ns.pop(); }
        fs.insert(1 << T | i, F { key: 1 << T | i, tags: w.tags.clone(), area: w.area, bx: b, pts, nodes: ns, members: vec![], parents: vec![] });
    }
    let on: Vec<u64> = touch.iter().filter(|n| match dn.get(n) { Some(v) => v.as_ref().is_some_and(|v| !v.1.is_empty()), None => tags.get(n).is_some_and(|t| !t.is_empty()) }).copied().collect();
    let on: FxHashSet<u64> = on.into_iter().collect();
    for n in node_keys.iter().chain(need.iter().filter(|k| *k >> T == 0)).chain(&on) {
        let Some(p) = place(n).filter(|p| need.contains(n) || on.contains(n) || here(*p)) else { only.remove(n); continue };
        let g = match dn.get(n) { Some(v) => v.as_ref().map(|v| v.1.clone()).unwrap_or_default(), None => tags.get(n).cloned().unwrap_or_default() };
        fs.insert(*n, F { key: *n, tags: g, area: false, bx: bx(&[p]), pts: vec![p], nodes: vec![], members: vec![], parents: vec![] });
    }
    // (Parents: of the changed ones, and of untagged ways, which are theirs to share. One not here already: with those of its members
    // that are, as a line, which any of an area's ways are.)
    let line = |g: &Tags, area: bool| if area { g.iter().map(|(k, v)| (k.clone(), if &**k == "type" { Str::from("route") } else { v.clone() })).collect() } else { g.clone() };
    let plain: FxHashSet<u64> = now.iter().filter(|(_, w)| bare(w)).map(|(i, _)| 1 << T | i).collect();
    for (i, r) in &rels { let k = 2 << T | i; let mut is = false; for (m, _) in &r.0 { if only.contains(m) { if m >> T < 2 { if let Some(f) = fs.get_mut(m) { f.parents.push(k); is = true } } else { is = true } } else if plain.contains(m) { is = true } } if is && !seen.contains(i) { seen.insert(*i); fs.insert(k, F { key: k, tags: line(&r.1, r.2), area: false, bx: [i64::MAX, i64::MAX, i64::MIN, i64::MIN], pts: vec![], nodes: vec![], members: r.0.clone(), parents: vec![] }); } }
    for i in &seen { let r = &rels[i]; let k = 2 << T | i; let whole = !fs.contains_key(&k); fs.entry(k).or_insert(F { key: k, tags: r.1.clone(), area: r.2, bx: [i64::MAX, i64::MAX, i64::MIN, i64::MIN], pts: vec![], nodes: vec![], members: if whole { r.0.clone() } else { vec![] }, parents: vec![] }); }
    let inside: Vec<u64> = seen.iter().filter(|i| only.contains(&(2 << T | **i))).copied().collect();
    let mut up: FxHashMap<u64, Vec<u64>> = FxHashMap::default();
    for (i, r) in &rels { for (m, _) in &r.0 { if m >> T == 2 { up.entry(*m).or_default().push(2 << T | i) } } }
    for i in inside { if let Some(ps) = up.get(&(2 << T | i)) { let ps: Vec<u64> = ps.iter().filter(|p| fs.contains_key(p)).copied().collect(); fs.get_mut(&(2 << T | i)).unwrap().parents = ps; } }
    let keys: FxHashSet<u64> = fs.keys().copied().collect();
    // (A cut's: members that aren't here, so its box is at least what it was.)
    for f in fs.values_mut() { if f.key >> T == 2 && only.contains(&f.key) && f.members.iter().any(|m| !keys.contains(&m.0)) { if let Some(b) = rels[&(f.key & ((1 << T) - 1))].3 { f.bx = b } } }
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
    let mut hide: FxHashSet<u64> = only.clone();
    let had: FxHashSet<u64> = each_tile(old, |_, _, _, t| (0..t.node_count as usize).map(|i| t.ids[i]).filter(|i| dn.contains_key(i)).collect::<Vec<_>>()).into_iter().flatten().collect();
    hide.extend(had); hide.extend(dw.keys().filter(|i| was.contains_key(i)).map(|i| 1 << T | i)); hide.extend(dr.keys().filter(|i| old_rels.contains_key(i)).map(|i| 2 << T | i));
    for (name, set) in [("only", &only), ("hide", &hide)] { let mut v: Vec<u64> = set.iter().copied().collect(); v.sort_unstable(); std::fs::write(format!("{out}.{name}"), v.iter().flat_map(|k| k.to_le_bytes()).collect::<Vec<u8>>()).unwrap(); }
    p.done();
    println!("{} features, {} of them changed, in {} tiles: {} bytes", fs.len(), only.len(), made.len(), std::fs::metadata(out).unwrap().len());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tile::decode_tile;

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
