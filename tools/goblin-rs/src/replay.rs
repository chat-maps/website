// SPDX-License-Identifier: AGPL-3.0-only
// Is a GOB with OSM's diffs applied the same as the GOB made after them (#640)?
//   goblin-rs replay OLD.gob NEW.gob OSC_DIR    (HOURS: of the diffs, the first so many; BOX=w,s,e,n: the cut's)
// What our build reads of a GOB, feature by feature: a node's place and tags; a way's nodes,
// points, tags and whether it's an area; a relation's members, roles, tags and whether it's one.
use crate::archive::Archive;
use crate::tile::{decode_tile, MemberRef, Str};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::io::BufReader;

pub type Tags = Vec<(Str, Str)>;
const T: u32 = 60;
const LOW: u64 = (1 << T) - 1;
/// A cut as we need it: whole, what the diffs touch; the rest as hashes (of its tags, nodes or members, points; its area flag).
#[derive(Default)]
struct State { pos: FxHashMap<u64, (i32, i32)>, nodes: FxHashMap<u64, ((i32, i32), u32)>, tagged: FxHashMap<u64, Tags>, hways: FxHashMap<u64, [u32; 3]>, ways: FxHashMap<u64, Way>, rels: FxHashMap<u64, Rel>, had: FxHashSet<u64> }
#[derive(Clone, Default, PartialEq)]
pub struct Way { pub nodes: Vec<u64>, pub pts: Vec<(i32, i32)>, pub tags: Tags, pub area: bool }
#[derive(Clone, Default, PartialEq)]
struct Rel { members: Vec<(u64, Str)>, tags: Tags, area: bool }
fn hash(t: &impl std::hash::Hash) -> u32 { use std::hash::{BuildHasher, Hasher}; let mut h = rustc_hash::FxBuildHasher.build_hasher(); t.hash(&mut h); (h.finish() >> 20) as u32 }
fn thash(t: &Tags) -> u32 { hash(&t.iter().map(|(k, v)| (&**k, &**v)).collect::<Vec<_>>()) }
type Bad = FxHashMap<String, (u64, u64)>;
struct Diff { nodes: FxHashMap<u64, Option<((i32, i32), Tags)>>, ways: FxHashMap<u64, Option<(Vec<u64>, Tags)>>, rels: FxHashMap<u64, Option<(Vec<(u64, Str)>, Tags)>> }

/// The ids of a cut's ways that are edited.
fn ids(path: &str, d: &Diff) -> FxHashSet<u64> {
    let g = Archive::open(path).unwrap();
    let tips: Vec<u32> = g.order.iter().copied().filter(|t| g.tiles[t].size > 0).collect();
    tips.par_iter().map(|&tip| { let t = decode_tile(g.tile_bytes(tip).unwrap(), &g.info[&tip].bounds).unwrap(); (0..t.count()).filter(|&i| t.type_of(i) == 1 && mine(t.ids[i]) && d.ways.contains_key(&t.ids[i])).map(|i| t.ids[i]).collect::<Vec<_>>() }).collect::<Vec<_>>().into_iter().flatten().collect()
}

pub fn sorted(it: impl Iterator<Item = (Str, Str)>) -> Tags { let mut t: Tags = it.filter(|(k, _)| !k.is_empty() && !k.starts_with("geodesk:")).collect(); t.sort(); t }

fn load(path: &str, d: &Diff, need: &FxHashSet<u64>, closed: &mut (u64, Bad)) -> State {
    let g = Archive::open(path).unwrap();
    let strings: Vec<Str> = g.meta.strings.iter().map(|s| Str::global(s)).collect();
    let tips: Vec<u32> = g.order.iter().copied().filter(|t| g.tiles[t].size > 0).collect();
    let mut s = State::default();
    let mut exp: FxHashMap<u32, Vec<u64>> = FxHashMap::default();
    let mut rels: Vec<(u64, Vec<(u64, Str)>, Tags, bool)> = vec![];
    for c in tips.chunks(64) {
        let got: Vec<_> = c.par_iter().map(|&tip| {
            let t = decode_tile(g.tile_bytes(tip).unwrap(), &g.info[&tip].bounds).unwrap();
            let key = |i: usize| (t.type_of(i) as u64) << T | t.ids[i];
            let tags = |i: usize| t.tags(i, &strings).map_or(vec![], |g| sorted(g.iter().cloned()));
            let ex: Vec<u64> = t.exports.iter().map(|&j| if j >= 0 && (j as usize) < t.count() { key(j as usize) } else { 0 }).collect();
            let (mut n, mut w, mut h, mut p, mut r) = (vec![], vec![], vec![], vec![], vec![]);
            let (mut nclosed, mut bad) = (0u64, Bad::default());
            for i in 0..t.count() { let id = t.ids[i]; match t.type_of(i) {
                0 => { let g = tags(i); if let Some(xy) = t.node_xy(i) { if mine(id) { n.push((id, xy, if g.is_empty() { 0 } else { thash(&g) | 1 }, if d.nodes.contains_key(&id) { g } else { vec![] })) } if need.contains(&id) { p.push((id, xy)) } } }
                1 => {
                    let c = t.way_coords(i).unwrap_or_default();
                    let v = Way { nodes: t.way_node_ids(i).unwrap_or_default(), pts: c.chunks_exact(2).map(|p| (p[0] as i32, p[1] as i32)).collect(), tags: tags(i), area: t.is_area(i) };
                    // (An area is kept without its closing node.)
                    let v = { let mut v = v; if v.area && v.nodes.len() > 2 && v.nodes[0] != v.nodes[v.nodes.len() - 1] { v.nodes.push(v.nodes[0]); v.pts.push(v.pts[0]); } v };
                    if !mine(id) { for (n, q) in v.nodes.iter().zip(&v.pts) { if need.contains(n) { p.push((*n, *q)) } } continue }
                    if v.nodes.len() > 1 && v.nodes[0] == v.nodes[v.nodes.len() - 1] || v.area { nclosed += 1; if flag(&v) != v.area {
                        let k = v.tags.iter().map(|(k, v)| if matches!(&**k, "name" | "ref") || k.starts_with("addr") || k.starts_with("source") || v.len() > 24 { String::new() } else { format!("{}={}", &**k, &**v) }).collect::<Vec<_>>().join(" ");
                        let e = bad.entry(format!("{} nodes: {k}", if v.nodes.len() > 4 { ">4".into() } else { v.nodes.len().to_string() })).or_default(); if v.area { e.0 += 1 } else { e.1 += 1 }
                    } }
                    let mut touched = d.ways.contains_key(&id);
                    for (n, q) in v.nodes.iter().zip(&v.pts) { touched |= d.nodes.contains_key(n); if need.contains(n) { p.push((*n, *q)) } }
                    h.push((id, [thash(&v.tags), hash(&v.nodes) << 1 | v.area as u32, hash(&v.pts)]));
                    if touched { w.push((id, v)) }
                }
                _ => r.push((id, t.members(i, &strings).into_iter().map(|m| (match m.r { MemberRef::Local(l) if (l as usize) < t.count() => key(l as usize), MemberRef::Local(_) => 0, MemberRef::Foreign { tip, tex } => 3 << 62 | (tip as u64) << 32 | tex as u32 as u64 }, m.role)).collect::<Vec<_>>(), tags(i), t.is_area(i))),
            } }
            (tip, ex, n, w, h, p, r, nclosed, bad)
        }).collect();
        for (tip, ex, n, w, h, p, r, c, bad) in got {
            exp.insert(tip, ex);
            for (i, p, t, g) in n { s.nodes.insert(i, (p, t)); if t != 0 && !g.is_empty() { s.tagged.insert(i, g); } }
            s.ways.extend(w); s.hways.extend(h); s.pos.extend(p); rels.extend(r);
            closed.0 += c; for (k, v) in bad { let e = closed.1.entry(k).or_default(); e.0 += v.0; e.1 += v.1 }
        }
    }
    for (i, ms, tags, area) in rels {
        if s.rels.contains_key(&i) { continue }
        let members = ms.into_iter().map(|(k, role)| (if k >> 62 == 3 { exp.get(&((k >> 32) as u32 & 0x3fffffff)).and_then(|e| e.get(k as u32 as usize)).copied().unwrap_or(0) } else { k }, role)).collect();
        s.rels.insert(i, Rel { members, tags, area });
    }
    eprintln!("{path}: {} node features, {} ways ({} touched), {} relations", s.nodes.len(), s.hways.len(), s.ways.len(), s.rels.len());
    s
}
/// PART=k/n: only the nodes and ways with those ids, for less memory.
fn mine(id: u64) -> bool { static P: std::sync::OnceLock<(u64, u64)> = std::sync::OnceLock::new(); let (k, n) = P.get_or_init(|| std::env::var("PART").ok().map_or((0, 1), |v| { let (a, b) = v.split_once('/').unwrap(); (a.parse().unwrap(), b.parse().unwrap()) })); id % n == *k }
pub fn flag(w: &Way) -> bool { w.nodes.len() > 3 && w.nodes[0] == w.nodes[w.nodes.len() - 1] && area_of(&w.tags) }

pub enum Ev { Node(u64, Option<((i32, i32), Tags)>), Way(u64, Option<(Vec<u64>, Tags)>), Rel(u64, Option<(Vec<(u64, Str)>, Tags)>) }
pub fn parse(path: &std::path::Path) -> Vec<Ev> {
    use quick_xml::events::Event;
    let mut x = quick_xml::Reader::from_reader(BufReader::with_capacity(1 << 20, flate2::read::MultiGzDecoder::new(std::fs::File::open(path).unwrap())));
    let (mut buf, mut out, mut del) = (vec![], vec![], false);
    let (mut id, mut at, mut refs, mut ms, mut tags) = (0u64, (0, 0), vec![], vec![], vec![]);
    loop {
        let ev = x.read_event_into(&mut buf).unwrap();
        let alone = matches!(ev, Event::Empty(_));
        let mut end = None;
        match &ev {
            Event::Start(e) | Event::Empty(e) => {
                let get = |k: &[u8]| e.attributes().flatten().find(|a| a.key.as_ref() == k).map(|a| a.unescape_value().unwrap().into_owned());
                let num = |k: &[u8]| get(k).unwrap().parse::<u64>().unwrap();
                match e.name().as_ref() {
                    b"delete" => del = true,
                    b"create" | b"modify" => del = false,
                    n @ (b"node" | b"way" | b"relation") => {
                        id = num(b"id"); refs.clear(); ms.clear(); tags.clear();
                        if n == b"node" && !del { let f = |k: &[u8]| get(k).unwrap().parse::<f64>().unwrap(); at = (crate::mercator::x_from_lon(f(b"lon")).round() as i32, crate::mercator::y_from_lat(f(b"lat")).round() as i32) }
                        if alone { end = Some(n[0]) }
                    }
                    b"nd" => refs.push(num(b"ref")),
                    b"member" => ms.push((match get(b"type").as_deref() { Some("node") => 0u64, Some("way") => 1, _ => 2 } << T | num(b"ref"), Str::from(get(b"role").unwrap_or_default()))),
                    b"tag" => tags.push((Str::from(get(b"k").unwrap()), Str::from(get(b"v").unwrap()))),
                    _ => {}
                }
            }
            Event::End(e) => if matches!(e.name().as_ref(), b"node" | b"way" | b"relation") { end = Some(e.name().as_ref()[0]) },
            Event::Eof => return out,
            _ => {}
        }
        if let Some(c) = end {
            let t = sorted(std::mem::take(&mut tags).into_iter());
            out.push(match c { b'n' => Ev::Node(id, (!del).then_some((at, t))), b'w' => Ev::Way(id, (!del).then(|| (std::mem::take(&mut refs), t))), _ => Ev::Rel(id, (!del).then(|| (std::mem::take(&mut ms), t))) });
        }
        buf.clear();
    }
}

pub fn get<'a>(t: &'a Tags, k: &str) -> Option<&'a str> { t.iter().find(|(a, _)| &**a == k).map(|(_, v)| &**v) }
/// Is a closed way with these an area? (GeoDesk's rules, as a GOB shows them.)
fn area_of(t: &Tags) -> bool {
    match get(t, "area") { Some("no") => return false, Some(_) => return true, None => {} }
    t.iter().any(|(k, v)| {
        let v = &**v;
        // (A number is no value of these: building=3.)
        v != "no" && v.parse::<f64>().is_err() && match &**k {
            "type" => matches!(v, "multipolygon" | "boundary"),
            "amenity" | "area:highway" | "boundary" | "building" | "building:part" | "craft" | "golf" | "historic" | "indoor" | "landuse" | "leisure" | "military" | "office" | "place" | "public_transport" | "ruins" | "shop" | "tourism" => true,
            "aeroway" => v != "taxiway",
            "natural" => !matches!(v, "coastline" | "cliff" | "ridge" | "arete" | "tree_row"),
            "man_made" => !matches!(v, "cutline" | "embankment" | "pipeline"),
            "barrier" => matches!(v, "city_wall" | "ditch" | "hedge" | "retaining_wall" | "wall" | "spikes"),
            "highway" => matches!(v, "services" | "rest_area" | "escape" | "elevator"),
            "power" => matches!(v, "plant" | "substation" | "generator" | "transformer"),
            "railway" => matches!(v, "station" | "turntable" | "roundhouse" | "platform"),
            "waterway" => matches!(v, "riverbank" | "dock" | "boatyard" | "dam"),
            _ => false,
        }
    })
}

/// The ids in a folder of diffs (type << 60 | id): the first HOURS of them.
pub fn read_diffs(osc: &str) -> FxHashMap<u64, ()> {
    let mut f: Vec<_> = std::fs::read_dir(osc).unwrap().map(|e| e.unwrap().path()).collect(); f.sort();
    f.truncate(std::env::var("HOURS").map_or(usize::MAX, |v| v.parse().unwrap()));
    f.par_iter().map(|p| parse(p).into_iter().map(|e| match e { Ev::Node(i, _) => i, Ev::Way(i, _) => 1 << T | i, Ev::Rel(i, _) => 2 << T | i }).collect::<Vec<_>>()).collect::<Vec<_>>().into_iter().flatten().map(|k| (k, ())).collect()
}
pub fn each_tile<A: Send>(path: &str, f: impl Fn(&Archive, &[Str], u32, &crate::tile::Tile) -> A + Sync) -> Vec<A> {
    let g = Archive::open(path).unwrap();
    let strings: Vec<Str> = g.meta.strings.iter().map(|s| Str::global(s)).collect();
    let tips: Vec<u32> = g.order.iter().copied().filter(|t| g.tiles[t].size > 0).collect();
    tips.par_iter().map(|&tip| f(&g, &strings, tip, &decode_tile(g.tile_bytes(tip).unwrap(), &g.info[&tip].bounds).unwrap())).collect()
}
/// A GOB's ways `want` takes, by their id and nodes.
pub fn all_ways_with(path: &str, want: &(dyn Fn(u64, &[u64]) -> bool + Sync)) -> Vec<(u64, Vec<u64>)> {
    each_tile(path, |_, _, _, t| (0..t.count()).filter(|&i| t.type_of(i) == 1).filter_map(|i| { let n = t.way_node_ids(i)?; want(t.ids[i], &n).then_some((t.ids[i], n)) }).collect::<Vec<_>>()).into_iter().flatten().collect()
}
/// A GOB's relations' members (0: not in it).
pub fn members_of(path: &str) -> FxHashMap<u64, Vec<u64>> {
    let got = each_tile(path, |_, strings, tip, t| {
        let key = |i: usize| (t.type_of(i) as u64) << T | t.ids[i];
        let ex: Vec<u64> = t.exports.iter().map(|&j| if j >= 0 && (j as usize) < t.count() { key(j as usize) } else { 0 }).collect();
        let r: Vec<_> = (0..t.count()).filter(|&i| t.type_of(i) == 2).map(|i| (t.ids[i], t.members(i, strings).into_iter().map(|m| match m.r { MemberRef::Local(l) if (l as usize) < t.count() => key(l as usize), MemberRef::Local(_) => 0, MemberRef::Foreign { tip, tex } => 3 << 62 | (tip as u64) << 32 | tex as u32 as u64 }).collect::<Vec<_>>())).collect();
        (tip, ex, r)
    });
    let ex: FxHashMap<u32, &Vec<u64>> = got.iter().map(|g| (g.0, &g.1)).collect();
    got.iter().flat_map(|g| &g.2).map(|(i, ms)| (*i, ms.iter().map(|&k| if k >> 62 == 3 { ex.get(&((k >> 32) as u32 & 0x3fffffff)).and_then(|e| e.get(k as u32 as usize)).copied().unwrap_or(0) } else { k }).collect())).collect()
}

/// Counts, with a few examples of each.
#[derive(Default)]
struct Tally(std::collections::BTreeMap<String, (u64, Vec<String>)>);
impl Tally { fn add(&mut self, what: &str, eg: impl FnOnce() -> String) { let e = self.0.entry(what.into()).or_default(); e.0 += 1; if e.1.len() < 6 { e.1.push(eg()) } }
    fn say(&self) { for (k, (n, eg)) in &self.0 { println!("{n:>10}  {k}"); if k.starts_with("BAD") { for e in eg { println!("              {}", e.chars().take(400).collect::<String>()) } } } } }

pub fn run(old: &str, new: &str, osc: &str) {
    let mut t = Tally::default();
    // The last the diffs say of each.
    let mut f: Vec<_> = std::fs::read_dir(osc).unwrap().map(|e| e.unwrap().path()).collect(); f.sort();
    f.truncate(std::env::var("HOURS").map_or(usize::MAX, |v| v.parse().unwrap()));
    let mut d = Diff { nodes: Default::default(), ways: Default::default(), rels: Default::default() };
    for c in f.chunks(16) { for ev in c.par_iter().map(|p| parse(p)).collect::<Vec<_>>().into_iter().flatten() { match ev { Ev::Node(i, v) => { d.nodes.insert(i, v); } Ev::Way(i, v) => { d.ways.insert(i, v); } Ev::Rel(i, v) => { d.rels.insert(i, v); } } } }
    // Of ways, those in either cut, and those made in the box.
    let bx: Vec<f64> = std::env::var("BOX").unwrap().split(',').map(|v| v.parse().unwrap()).collect();
    let inside = |p: (i32, i32)| { let (x, y) = (crate::mercator::lon_from_x(p.0 as f64), crate::mercator::lat_from_y(p.1 as f64)); x > bx[0] && x < bx[2] && y > bx[1] && y < bx[3] };
    let (a, b) = (ids(old, &d), ids(new, &d));
    let dn = std::mem::take(&mut d.nodes);
    // (Deleted ones too: a cut's way deleted, still in the new GOB, would show.)
    d.ways.retain(|i, v| mine(*i) && (a.contains(i) || b.contains(i) || v.as_ref().is_some_and(|(ns, _)| ns.first().is_some_and(|n| matches!(dn.get(n), Some(Some((p, _))) if inside(*p))))));
    d.nodes = dn;
    let need: FxHashSet<u64> = d.ways.values().flatten().flat_map(|(n, _)| n.iter().copied()).filter(|n| !d.nodes.contains_key(n)).collect();
    eprintln!("the diffs: {} nodes, {} ways of these, {} relations; {} nodes' places to look up", d.nodes.len(), d.ways.len(), d.rels.len(), need.len());
    let mut closed = (0, Bad::default());
    let mut s = load(old, &d, &need, &mut closed);
    let mut b: Vec<_> = closed.1.into_iter().collect(); b.sort_by_key(|x| std::cmp::Reverse(x.1 .0 + x.1 .1));
    println!("area rule, on the old cut: {} closed ways, {} wrong; the most common (area in the GOB, not):", closed.0, b.iter().map(|x| x.1 .0 + x.1 .1).sum::<u64>());
    for (k, n) in b.iter().take(25) { println!("    {n:?} {k}") }
    let relarea: FxHashMap<(String, bool), u64> = s.rels.values().fold(Default::default(), |mut m, r| { *m.entry((get(&r.tags, "type").unwrap_or("").to_string(), r.area)).or_default() += 1; m });
    let mut ra: Vec<_> = relarea.into_iter().collect(); ra.sort_by_key(|x| std::cmp::Reverse(x.1)); println!("relations' (type, area): {:?}", &ra[..ra.len().min(8)]);
    let want = load(new, &d, &need, &mut (0, Bad::default()));
    let (old_rels, old_nodes) = (s.rels.keys().copied().collect::<FxHashSet<u64>>(), s.nodes.keys().copied().collect::<FxHashSet<u64>>());
    let old_ways = |i: &u64| s.hways.contains_key(i);
    let (en, ew, er) = (&d.nodes, &d.ways, &d.rels);
    // Ours: the old, with the diffs over it.
    let place = |n: &u64, o: Option<&Way>, k: usize| -> Option<(i32, i32)> { match en.get(n) { Some(v) => v.as_ref().map(|v| v.0), None => o.map(|w| w.pts[k]).or_else(|| s.pos.get(n).copied()) } };
    for (i, v) in er { match v { None => { s.rels.remove(i); } Some((m, tags)) => { let area = matches!(get(tags, "type"), Some("multipolygon" | "boundary")); s.rels.insert(*i, Rel { members: m.clone(), tags: tags.clone(), area }); } } }

    // Each feature of the new GOB, against ours.
    let dt = |a: &Tags, b: &Tags| format!("ours {:?} | GOB {:?}", a.iter().filter(|x| !b.contains(x)).collect::<Vec<_>>(), b.iter().filter(|x| !a.contains(x)).collect::<Vec<_>>());
    let near = |a: (i32, i32), b: (i32, i32)| (a.0 as i64 - b.0 as i64).abs().max((a.1 as i64 - b.1 as i64).abs());
    let no = Tags::new();
    for (i, (p, h)) in &want.nodes {
        let theirs = want.tagged.get(i).unwrap_or(&no);
        let (e, ours) = match en.get(i) { Some(v) => ("edited", v.as_ref().map(|v| (v.0, if v.1.is_empty() { 0 } else { thash(&v.1) | 1 }))), None => ("not edited", s.nodes.get(i).copied()) };
        let Some((q, g)) = ours else { if *h == 0 { t.add(&format!("node, untagged, {e}: not a feature of ours yet"), String::new) } else if en.contains_key(i) || old_nodes.contains(i) { t.add(&format!("BAD node, {e}: not ours"), || format!("n{i} {theirs:?}")) } else { t.add("node: not in the old cut, nor the diffs (its edge)", String::new) } continue };
        if g != *h { t.add(&format!("BAD node, {e}: tags"), || format!("n{i} {}", en.get(i).and_then(|v| v.as_ref()).map_or(String::new(), |v| dt(&v.1, theirs)))) }
        match near(q, *p) { 0 => t.add(&format!("node, {e}: same place"), String::new), 1 => t.add(&format!("node, {e}: 1 unit off"), String::new), v => t.add(&format!("BAD node, {e}: place"), || format!("n{i} {v} units")) }
    }
    for (i, (p, h)) in &s.nodes { if *h != 0 && !want.nodes.contains_key(i) { match en.get(i) {
        None => if inside(*p) { t.add("BAD node not edited, gone from the new cut, in its box", || format!("n{i}")) } else { t.add("node not edited, gone from the new cut, outside its box", String::new) },
        Some(None) => t.add("node deleted, gone", String::new),
        Some(Some((q, g))) => if g.is_empty() { t.add("node with its tags taken off, gone", String::new) } else if inside(*q) { t.add("BAD node edited, gone from the new cut, though in its box", || format!("n{i} {g:?}")) } else { t.add("node moved out of the cut", || format!("{p:?}")) }
    } } }
    for (i, v) in en { if let Some((p, g)) = v { if !g.is_empty() && mine(*i) && !old_nodes.contains(i) && !want.nodes.contains_key(i) && inside(*p) { t.add("BAD node made in the box, not in the new cut", || format!("n{i} {g:?}")) } } }
    for (i, h) in &want.hways {
        let Some(w) = want.ways.get(i) else {
            // (Not touched by the diffs.)
            match s.hways.get(i) { None => t.add("way: not in the old cut, nor the diffs (its edge)", String::new), Some(o) if o == h => t.add("way, not edited: same", String::new), Some(o) => t.add(&format!("BAD way, not edited: differs in tags {} nodes {} points {}", o[0] != h[0], o[1] != h[1], o[2] != h[2]), || format!("w{i}")) }
            continue;
        };
        let made: Way;
        let (e, o, was) = match ew.get(i) {
            Some(None) => { t.add("BAD way deleted, still in the new cut", || format!("w{i}")); continue }
            Some(Some((n, g))) => { made = { let mut w = Way { nodes: n.clone(), pts: vec![], tags: g.clone(), area: false }; w.area = flag(&w); w }; (if old_ways(i) { "edited" } else { "new" }, &made, None) }
            None => match s.ways.get(i) { Some(o) => ("not edited, a node of it is", o, Some(o)), None => { t.add("way: not in the old cut, nor the diffs (its edge)", String::new); continue } }
        };
        let mut ok = true;
        if o.nodes != w.nodes { ok = false; t.add(&format!("BAD way, {e}: nodes"), || { let gone: Vec<_> = o.nodes.iter().filter(|n| !w.nodes.contains(n)).take(4).map(|n| (*n, matches!(en.get(n), Some(None)))).collect(); format!("w{i} ours {} GOB {}; ours only (deleted?) {gone:?}", o.nodes.len(), w.nodes.len()) }) }
        else {
            let (mut far, mut lost, mut one) = (0, 0, false);
            for (k, n) in w.nodes.iter().enumerate() { match place(n, was, k) { None => lost += 1, Some(p) => { let v = near(p, w.pts[k]); one |= v == 1; far = far.max(v) } } }
            if lost > 0 { ok = false; t.add(&format!("BAD way, {e}: a node's place not known (outside the old cut?)"), || format!("w{i} {lost} of {} in the box {}", w.nodes.len(), w.pts.iter().all(|p| inside(*p)))) }
            else if far > 1 { ok = false; t.add(&format!("BAD way, {e}: points"), || format!("w{i} {far} units")) }
            else if one { t.add(&format!("way, {e}: a point 1 unit off"), String::new) }
        }
        if o.tags != w.tags { ok = false; t.add(&format!("BAD way, {e}: tags"), || format!("w{i} {}", dt(&o.tags, &w.tags))) }
        if o.area != w.area { ok = false; t.add(&format!("BAD way, {e}: area flag"), || format!("w{i} ours {} {:?}", o.area, w.tags)) }
        if ok { t.add(&format!("way, {e}: same"), String::new) }
    }
    let mut gone: FxHashSet<u64> = FxHashSet::default();
    for i in s.hways.keys() { if !want.hways.contains_key(i) { match ew.get(i) { Some(None) => t.add("way deleted, gone", String::new), Some(Some((n, g))) => if n.iter().any(|n| place(n, None, 0).is_some_and(|p| inside(p))) { t.add("BAD way edited, gone from the new cut, with a node in its box", || format!("w{i} {g:?}")) } else { t.add("way edited, gone from the new cut, outside its box", String::new) }, None => { gone.insert(*i); } } } }
    // (Those gone though not edited: where are they?)
    if !gone.is_empty() {
        let g = Archive::open(old).unwrap();
        let tips: Vec<u32> = g.order.iter().copied().filter(|t| g.tiles[t].size > 0).collect();
        let mut per: Vec<(u32, String, usize, Vec<u64>)> = tips.par_iter().map(|&tip| { let b = &g.info[&tip].bounds; let t = decode_tile(g.tile_bytes(tip).unwrap(), b).unwrap(); let (mut n, mut hit) = (0, vec![]); for i in 0..t.count() { if t.type_of(i) == 1 && gone.contains(&t.ids[i]) { n += 1; if t.way_coords(i).unwrap_or_default().chunks_exact(2).any(|p| inside((p[0] as i32, p[1] as i32))) { hit.push(t.ids[i]) } } } (tip, format!("z{} {:.2},{:.2} to {:.2},{:.2}", g.info[&tip].zoom, crate::mercator::lon_from_x(b.min_x as f64), crate::mercator::lat_from_y(b.min_y as f64), crate::mercator::lon_from_x(b.max_x as f64), crate::mercator::lat_from_y(b.max_y as f64)), n, hit) }).filter(|x| x.2 > 0).collect();
        per.sort_by_key(|x| std::cmp::Reverse(x.2));
        println!("ways not edited, gone: {}; by the old cut's tiles (tile, how many, with a point in the box):", gone.len());
        for p in per.iter().take(8) { println!("    {} {} {} {:?}", p.0, p.1, p.2, &p.3[..p.3.len().min(5)]) }
        println!("    in all, with a point in the box: {}", per.iter().flat_map(|p| p.3.iter()).collect::<FxHashSet<_>>().len());
    }
    for (i, v) in ew { if let Some((n, g)) = v { if !old_ways(i) && !want.hways.contains_key(i) { t.add("BAD way made in the box, not in the new cut", || format!("w{i} {} nodes {g:?}", n.len())) } } }
    if let Ok(v) = std::env::var("REL") { let i: u64 = v.parse().unwrap(); let show = |r: Option<&Rel>| r.map(|r| r.members.iter().map(|m| (m.0 >> T, m.0 & LOW, m.1.to_string())).collect::<Vec<_>>()); println!("r{i} ours {:?}\n GOB {:?}\n deleted members: {:?}", show(s.rels.get(&i)), show(want.rels.get(&i)), s.rels.get(&i).map(|r| r.members.iter().filter(|m| match m.0 >> T { 0 => matches!(en.get(&(m.0 & LOW)), Some(None)), 2 => matches!(er.get(&(m.0 & LOW)), Some(None)), _ => false }).count())); }
    for (i, r) in &want.rels {
        let e = if er.contains_key(i) { if old_rels.contains(i) { "edited" } else { "new" } } else { "not edited" };
        let Some(o) = s.rels.get(i) else { t.add(&if er.contains_key(i) || old_rels.contains(i) { format!("BAD relation, {e}: not ours") } else { "relation: not in the old cut, nor the diffs (its edge)".into() }, || format!("r{i} {:?}", r.tags)); continue };
        let mut ok = true;
        // (0: outside the cut, so not known.)
        let same = o.members.len() == r.members.len() && o.members.iter().zip(&r.members).all(|(a, b)| a.1 == b.1 && (a.0 == b.0 || a.0 == 0 || b.0 == 0));
        if !same { ok = false;
            let (mut a, mut b): (Vec<_>, Vec<_>) = (o.members.clone(), r.members.clone()); a.sort(); b.sort();
            let what = if a == b { "members' order" } else { "members" };
            let extra: Vec<_> = o.members.iter().filter(|m| !r.members.contains(m)).take(3).map(|m| (m.0 >> T, m.0 & LOW, m.1.to_string(), match m.0 >> T { 0 => want.nodes.contains_key(&(m.0 & LOW)), 1 => want.hways.contains_key(&(m.0 & LOW)), _ => want.rels.contains_key(&(m.0 & LOW)) })).collect();
            t.add(&format!("BAD relation, {e}: {what}"), || format!("r{i} ours {} GOB {} (not known {}) ours only {extra:?}", o.members.len(), r.members.len(), r.members.iter().filter(|m| m.0 == 0).count())) }
        if o.tags != r.tags { ok = false; t.add(&format!("BAD relation, {e}: tags"), || format!("r{i} {}", dt(&o.tags, &r.tags))) }
        if o.area != r.area { ok = false; t.add(&format!("BAD relation, {e}: area flag"), || format!("r{i} ours {} {:?}", o.area, r.tags)) }
        if ok { t.add(&format!("relation, {e}: same"), String::new) }
    }
    for i in s.rels.keys() { if old_rels.contains(i) && !want.rels.contains_key(i) { t.add("BAD relation of the old cut, not in the new", || format!("r{i} edited {} {:?}", er.contains_key(i), s.rels[i].tags)) } }
    t.say();
}

#[cfg(test)]
mod tests {
    use super::*;
    fn area(t: &[(&str, &str)]) -> bool { area_of(&t.iter().map(|(k, v)| (Str::from(*k), Str::from(*v))).collect()) }
    // As the planet's GOB of 2026-12-25 has them (5 of 58 million closed ways otherwise, in four regions).
    #[test]
    fn which_closed_ways_are_areas() {
        for t in [&[("building", "yes")][..], &[("landuse", "meadow")], &[("natural", "wood")], &[("type", "boundary")], &[("highway", "footway"), ("area", "yes")], &[("barrier", "hedge")], &[("aeroway", "apron")]] {
            assert!(area(t), "{t:?}");
        }
        for t in [&[("highway", "residential")][..], &[("natural", "coastline")], &[("building", "no")], &[("building", "3")], &[("landuse", "grass"), ("area", "no")], &[("aeroway", "taxiway")], &[("barrier", "fence")], &[]] {
            assert!(!area(t), "{t:?}");
        }
    }
    #[test]
    fn a_way_is_one_only_if_closed() {
        let w = |nodes: Vec<u64>| Way { nodes, pts: vec![], tags: vec![(Str::from("building"), Str::from("yes"))], area: false };
        assert!(flag(&w(vec![1, 2, 3, 1])));
        assert!(!flag(&w(vec![1, 2, 3, 4])));
    }
}
