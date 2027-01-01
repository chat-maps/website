// SPDX-License-Identifier: AGPL-3.0-only
// Which finished records differ between the builds of two GOBs, and do OSM's diffs say so (#640)?
//   goblin-rs recdiff OLD_SIDECAR NEW_SIDECAR NEW.gob OLD.gob OSC_DIR
use crate::replay::{all_ways_with, members_of, read_diffs};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};

const T: u32 = 60;
const FIELDS: [&str; 8] = ["tags", "box", "point", "shape", "members", "squares", "parents", "junctions"];
fn h(b: &[u8]) -> u32 { xxhash_rust::xxh3::xxh3_64(b) as u32 }

/// Each record of a sidecar: its tiles, its fields' hashes, and whether all of it is in BOX (a cut's).
fn records(dir: &str) -> FxHashMap<u64, (u32, [u32; 8], bool)> {
    let bx: Vec<f64> = std::env::var("BOX").ok().filter(|b| !b.is_empty()).map_or(vec![-180.0, -90.0, 180.0, 90.0], |b| b.split(',').map(|v| v.parse().unwrap()).collect());
    let files: Vec<_> = std::fs::read_dir(format!("{dir}/tiles")).unwrap().map(|e| e.unwrap().path()).collect();
    let all: Vec<Vec<(u64, [u32; 8], bool)>> = files.par_iter().map(|p| {
        crate::recbin::decode(&zstd::decode_all(std::fs::File::open(p).unwrap()).unwrap()).into_iter().map(|r| {
            let mut tags = r.tags.clone(); tags.sort();
            let geom = |g: &Option<crate::geometry::Geom>| { let mut o = vec![]; if let Some(g) = g { crate::recbin::geom(&mut o, g) } h(&o) };
            let sq = { let mut o = vec![]; if let Some(s) = &r.sq { crate::recbin::rings(&mut o, s) } h(&o) };
            ((r.t as u64) << T | r.id as u64, [h(format!("{tags:?}").as_bytes()), h(format!("{:?}", r.b).as_bytes()), h(format!("{:?}", r.p).as_bytes()), geom(&r.g), h(format!("{:?}", r.m).as_bytes()), sq, h(format!("{:?}", r.pa).as_bytes()), h(format!("{:?}", r.j).as_bytes())], { let b = r.b.unwrap_or_else(|| r.p.map_or([0.0; 4], |p| [p[0], p[1], p[0], p[1]])); b[0] >= bx[0] && b[1] >= bx[1] && b[2] <= bx[2] && b[3] <= bx[3] })
        }).collect()
    }).collect();
    let mut m: FxHashMap<u64, (u32, [u32; 8], bool)> = FxHashMap::default();
    for v in all { for (k, f, i) in v { let e = m.entry(k).or_insert((0, f, i)); e.0 += 1; } }
    println!("{dir}: {} records, {} more than once", m.len(), m.values().filter(|v| v.0 > 1).count());
    m
}
/// A sidecar's relations: is each one a layer keeps fresh?
fn relations(dir: &str) -> FxHashMap<u64, bool> {
    let files: Vec<_> = std::fs::read_dir(format!("{dir}/tiles")).unwrap().map(|e| e.unwrap().path()).collect();
    files.par_iter().flat_map_iter(|p| crate::recbin::decode(&zstd::decode_all(std::fs::File::open(p).unwrap()).unwrap()).into_iter().filter(|r| r.t == 2).map(|r| (2 << T | r.id as u64, crate::layer::fresh(|k| r.tags.iter().find(|t| t.0 == k).map(|t| t.1.as_str()), r.m.iter().flatten().any(|m| m.0 == 2))))).collect()
}
fn name(k: u64) -> String { format!("{}{}", ['n', 'w', 'r'][(k >> T) as usize], k & ((1 << T) - 1)) }

pub fn run(a: &str, b: &str, new_gob: &str, old_gob: &str, osc: &str) {
    let (x, y) = (records(a), records(b));
    let mut differ: FxHashMap<u64, String> = FxHashMap::default();
    for (k, v) in &y { match x.get(k) { None => { differ.insert(*k, "new".into()); } Some(o) if o.1 != v.1 => { differ.insert(*k, (0..8).filter(|&i| o.1[i] != v.1[i]).map(|i| FIELDS[i]).collect::<Vec<_>>().join(" ")); } _ => {} } }
    for k in x.keys() { if !y.contains_key(k) { differ.insert(*k, "gone".into()); } }
    drop((x, y));
    let d = read_diffs(osc);
    let mut why: FxHashMap<u64, &str> = FxHashMap::default();
    for k in d.keys() { why.insert(*k, "edited"); }
    // Ways of nodes edited; nodes that came to a way or left it, and their ways.
    let en: FxHashSet<u64> = d.keys().filter(|k| *k >> T == 0).copied().collect();
    let mut near: FxHashSet<u64> = FxHashSet::default();
    for g in [old_gob, new_gob] {
        for (id, nodes) in all_ways_with(g, &|id, ns| d.contains_key(&(1 << T | id)) || ns.iter().any(|n| en.contains(n))) { why.entry(1 << T | id).or_insert("has an edited node"); if d.contains_key(&(1 << T | id)) { near.extend(nodes); } }
    }
    for g in [old_gob, new_gob] { for (id, _) in all_ways_with(g, &|_, ns| ns.iter().any(|n| near.contains(n))) { why.entry(1 << T | id).or_insert("shares a node with an edited way"); } }
    for n in near { why.entry(n).or_insert("a node of an edited way"); }
    // Relations, by their members; members of relations edited.
    let mut kids: FxHashSet<u64> = FxHashSet::default();
    let rels: Vec<_> = [old_gob, new_gob].iter().map(|g| members_of(g)).collect();
    for r in &rels { for (id, ms) in r { if d.contains_key(&(2 << T | id)) { kids.extend(ms) } } }
    for _ in 0..5 { for r in &rels { for (id, ms) in r { if !why.contains_key(&(2 << T | id)) && ms.iter().any(|m| matches!(why.get(m), Some(&"edited" | &"has an edited node" | &"has a changed member"))) { why.insert(2 << T | id, "has a changed member"); } } } }
    for k in kids { why.entry(k).or_insert("a member of an edited relation"); }
    let mut t: std::collections::BTreeMap<(String, String), (u64, Vec<String>)> = Default::default();
    for (k, what) in &differ { let e = t.entry((why.get(k).copied().unwrap_or("NOT EXPLAINED").into(), format!("{} {what}", ["node", "way", "relation"][(k >> T) as usize]))).or_default(); e.0 += 1; if e.1.len() < 5 { e.1.push(name(*k)) } }
    println!("{} records differ", differ.len());
    for ((w, what), (n, eg)) in t { println!("{n:>8}  {w}: {what}  {}", eg.join(" ")) }
    let mut same: std::collections::BTreeMap<&str, u64> = Default::default();
    for (k, w) in &why { if !differ.contains_key(k) { *same.entry(w).or_default() += 1 } }
    println!("explained, but the same (or elsewhere): {same:?}");
}

/// The old build, without what a layer hides, and the layer's: is it the new build?
///   goblin-rs recdiff merged OLD_SIDECAR LAYER_SIDECAR LAYER.gob.hide NEW_SIDECAR    (of more layers: LAYER,…, each over those before)
pub fn merged(old: &str, layer: &str, hide: &str, new: &str) {
    let mut x = records(old);
    let n = x.len();
    // (A layer leaves these to the full build: they're as they were.)
    let (was, will) = (relations(old), relations(new));
    let later = |k: &u64| (was.contains_key(k) || will.contains_key(k)) && was.get(k) != Some(&true) && will.get(k) != Some(&true);
    let mut l: FxHashMap<u64, (u32, [u32; 8], bool)> = FxHashMap::default();
    let ids = |f: &str| -> FxHashSet<u64> { std::fs::read(f).unwrap().chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect() };
    for (layer, hide) in layer.split(',').zip(hide.split(',')) {
        for k in ids(hide) { x.remove(&k); l.remove(&k); }
        // (Its sidecar has those beside the changed ones too: LAYER.gob.only says which are.)
        let only = ids(&hide.replace(".hide", ".only"));
        l.extend(records(layer).into_iter().filter(|(k, _)| only.contains(k)));
    }
    println!("{} hidden", n - x.len());
    let (mut t, mut good) = (std::collections::BTreeMap::<String, (u64, Vec<String>)>::new(), 0);
    let y = records(new);
    for (k, v) in &y {
        let (from, o) = match l.get(k) { Some(o) => ("the layer's", Some(o)), None => ("the old build's", x.get(k)) };
        let what = match o { None => "missing".to_string(), Some(o) if o.1 == v.1 => { good += (from == "the layer's") as u64; continue } Some(o) => format!("{from}, differs in {}", (0..8).filter(|&i| o.1[i] != v.1[i]).map(|i| FIELDS[i]).collect::<Vec<_>>().join(" ")) };
        let e = t.entry(format!("{}{}{} {what}", if later(k) { "(of the full build) " } else { "" }, if v.2 { "" } else { "(reaches out of the box) " }, ["node", "way", "relation"][(k >> T) as usize])).or_default(); e.0 += 1; if e.1.len() < 40 { e.1.push(name(*k)) }
    }
    for k in l.keys().chain(x.keys()) { if !y.contains_key(k) { let e = t.entry(format!("{}{}{} not in the new build, in {}", if later(k) { "(of the full build) " } else { "" }, if l.get(k).or(x.get(k)).unwrap().2 { "" } else { "(reaches out of the box) " }, ["node", "way", "relation"][(k >> T) as usize], if l.contains_key(k) { "the layer" } else { "the old" })).or_default(); e.0 += 1; if e.1.len() < 40 { e.1.push(name(*k)) } } }
    println!("{good} of the layer's {} records as the new build's; the rest, and any of the old's that aren't:", l.len());
    for (w, (n, eg)) in t { println!("{n:>8}  {w}  {}", eg.join(" ")) }
}

/// Records by id (n1,w2,r3), as each sidecar has them:  goblin-rs recdiff show IDS LAYER NEW
pub fn show(ids: &str, a: &str, b: &str) {
    let want: Vec<u64> = ids.split(',').map(|s| (match &s[..1] { "n" => 0u64, "w" => 1, _ => 2 }) << T | s[1..].parse::<u64>().unwrap()).collect();
    let get = |dir: &str| -> FxHashMap<u64, crate::codec::Rec> {
        let files: Vec<_> = std::fs::read_dir(format!("{dir}/tiles")).unwrap().map(|e| e.unwrap().path()).collect();
        files.par_iter().flat_map_iter(|p| crate::recbin::decode(&zstd::decode_all(std::fs::File::open(p).unwrap()).unwrap()).into_iter().map(|r| ((r.t as u64) << T | r.id as u64, r)).filter(|r| want.contains(&r.0))).collect()
    };
    let (x, y) = (get(a), get(b));
    let lines = |g: &Option<crate::geometry::Geom>| -> Vec<Vec<crate::geometry::Pt>> { use crate::geometry::Geom::*; match g { Some(LineString(l) | MultiPoint(l)) => vec![l.clone()], Some(MultiLineString(l) | Polygon(l)) => l.clone(), Some(MultiPolygon(p)) => p.iter().flatten().cloned().collect(), Some(Point(p)) => vec![vec![*p]], _ => vec![] } };
    for k in want {
        println!("{}", name(k)); if let (Some(a), Some(b)) = (x.get(&k), y.get(&k)) { println!("  tags the layer alone has {:?}, the new build alone {:?}", a.tags.iter().filter(|t| !b.tags.contains(t)).collect::<Vec<_>>(), b.tags.iter().filter(|t| !a.tags.contains(t)).collect::<Vec<_>>()) }
        let (Some(a), Some(b)) = (x.get(&k), y.get(&k)) else { for (w, r) in [("layer", x.get(&k)), ("new", y.get(&k))] { println!("  {w}: {:?}", r.map(|r| (&r.p, r.tags.iter().take(5).collect::<Vec<_>>(), r.m.as_ref().map(|m| m.iter().take(6).collect::<Vec<_>>())))) } continue };
        println!("  boxes {:?} {:?} points {:?} {:?} parents {:?} {:?} junctions {:?} {:?}", a.b, b.b, a.p, b.p, a.pa, b.pa, a.j, b.j);
        if let (Some(m), Some(n)) = (&a.m, &b.m) { println!("  members {} {}; the layer's alone {:?}; the new's alone {:?}; first apart {:?}", m.len(), n.len(), m.iter().filter(|v| !n.contains(v)).take(5).collect::<Vec<_>>(), n.iter().filter(|v| !m.contains(v)).take(5).collect::<Vec<_>>(), m.iter().zip(n).position(|(a, b)| a != b)) }
        let (g, h) = (lines(&a.g), lines(&b.g));
        let (p, q): (FxHashSet<_>, FxHashSet<_>) = (g.iter().flatten().map(|p| (p[0].to_bits(), p[1].to_bits())).collect(), h.iter().flatten().map(|p| (p[0].to_bits(), p[1].to_bits())).collect());
        let un = |v: Vec<&(u64, u64)>| v.into_iter().take(3).map(|p| (f64::from_bits(p.0), f64::from_bits(p.1))).collect::<Vec<_>>();
        println!("  lines {} {} points {} {}; the layer's alone {} {:?}; the new's alone {} {:?}", g.len(), h.len(), g.iter().flatten().count(), h.iter().flatten().count(), p.difference(&q).count(), un(p.difference(&q).collect()), q.difference(&p).count(), un(q.difference(&p).collect()));
    }
}
/// What has a way's node (W:K, its K-th), in a GOB:  goblin-rs recdiff node W:K,… GOB
pub fn node(asks: &str, gob: &str) {
    let asks: Vec<(u64, usize)> = asks.split(',').map(|a| { let (w, k) = a.split_once(':').unwrap(); (w.parse().unwrap(), k.parse().unwrap()) }).collect();
    let ws = all_ways_with(gob, &|i, _| asks.iter().any(|a| a.0 == i));
    for (w, k) in asks {
        let Some(n) = ws.iter().find(|x| x.0 == w).map(|x| x.1[k]) else { println!("w{w}: not there"); continue };
        let on: Vec<u64> = all_ways_with(gob, &|_, ns| ns.contains(&n)).into_iter().map(|x| x.0).collect();
        let feature: Vec<_> = crate::replay::each_tile(gob, |_, s, _, t| (0..t.node_count as usize).filter(|&i| t.ids[i] == n).map(|i| t.tags(i, s).map(|g| g.to_vec())).collect::<Vec<_>>()).into_iter().flatten().collect();
        println!("w{w}:{k} n{n} on {on:?}, a feature: {feature:?}");
    }
}
