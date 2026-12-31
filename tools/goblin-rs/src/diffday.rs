// SPDX-License-Identifier: AGPL-3.0-only
// What OSM's hourly diffs change, once moved nodes, relations and neighbours count (#640): a measurement.
//   goblin-rs diffday scan GOB OSC_DIR OUT    the GOB's ways' nodes, relations' members and tagged nodes, in files
//   goblin-rs diffday count OUT OSC_DIR       what the diffs change of them
use crate::archive::Archive;
use crate::tile::{decode_tile, MemberRef, Str};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::io::{BufReader, BufWriter, Read, Write};
use std::time::Instant;

type Mask = [u64; 3];
fn or(a: &mut Mask, b: &Mask) { for i in 0..3 { a[i] |= b[i] } }
fn set(a: &mut Mask, h: usize) { a[h >> 6] |= 1 << (h & 63) }
fn has(a: &Mask, h: usize) -> bool { a[h >> 6] >> (h & 63) & 1 == 1 }
fn first(a: &Mask) -> usize { for i in 0..3 { if a[i] != 0 { return i * 64 + a[i].trailing_zeros() as usize } } 999 }
fn any(a: &Mask) -> bool { a.iter().any(|v| *v != 0) }

fn put(o: &mut Vec<u8>, mut v: u64) { while v > 127 { o.push(v as u8 | 128); v >>= 7 } o.push(v as u8) }
fn get(b: &[u8], p: &mut usize) -> u64 { let (mut v, mut s) = (0, 0); loop { let c = b[*p]; *p += 1; v |= ((c & 127) as u64) << s; if c < 128 { return v } s += 7 } }
fn zz(v: i64) -> u64 { ((v << 1) ^ (v >> 63)) as u64 }
fn uz(v: u64) -> i64 { (v >> 1) as i64 ^ -((v & 1) as i64) }
const T: u32 = 60;
const FOREIGN: u64 = 3 << 62;

struct Node { hour: u16, id: u64, x: i32, y: i32, del: bool, tagged: bool }
struct Way { hour: u16, id: u64, nodes: Vec<u64>, del: bool, tagged: bool, v1: bool }
struct Rel { hour: u16, id: u64, members: Vec<u64>, del: bool }
#[derive(Default)]
struct Diffs { nodes: Vec<Node>, ways: Vec<Way>, rels: Vec<Rel>, hours: usize }

fn parse(path: &std::path::Path, hour: u16) -> Diffs {
    use quick_xml::events::Event;
    let mut x = quick_xml::Reader::from_reader(BufReader::with_capacity(1 << 20, flate2::read::MultiGzDecoder::new(std::fs::File::open(path).unwrap())));
    let (mut buf, mut d, mut del, mut cur) = (Vec::new(), Diffs::default(), false, 9);
    loop {
        match x.read_event_into(&mut buf).unwrap() {
            Event::Start(e) | Event::Empty(e) => {
                let at = |k: &[u8]| e.attributes().flatten().find(|a| a.key.as_ref() == k).map(|a| String::from_utf8_lossy(&a.value).into_owned());
                let id = |k: &[u8]| at(k).unwrap().parse::<u64>().unwrap();
                match e.name().as_ref() {
                    b"delete" => del = true,
                    b"create" | b"modify" => del = false,
                    b"node" => {
                        cur = 0;
                        let f = |k: &[u8]| at(k).and_then(|v| v.parse::<f64>().ok());
                        let (x, y) = match (f(b"lon"), f(b"lat")) { (Some(o), Some(a)) => (crate::mercator::x_from_lon(o).round() as i32, crate::mercator::y_from_lat(a).round() as i32), _ => (i32::MAX, i32::MAX) };
                        d.nodes.push(Node { hour, id: id(b"id"), x, y, del, tagged: false });
                    }
                    b"way" => { cur = 1; d.ways.push(Way { hour, id: id(b"id"), nodes: vec![], del, tagged: false, v1: at(b"version").as_deref() == Some("1") }) }
                    b"relation" => { cur = 2; d.rels.push(Rel { hour, id: id(b"id"), members: vec![], del }) }
                    b"nd" => d.ways.last_mut().unwrap().nodes.push(id(b"ref")),
                    b"member" => {
                        let t = match at(b"type").as_deref() { Some("node") => 0u64, Some("way") => 1, _ => 2 };
                        d.rels.last_mut().unwrap().members.push(t << T | id(b"ref"));
                    }
                    b"tag" => match cur { 0 => d.nodes.last_mut().unwrap().tagged = true, 1 => d.ways.last_mut().unwrap().tagged = true, _ => {} },
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    d
}
fn diffs(dir: &str) -> Diffs {
    let mut f: Vec<_> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
    f.sort();
    let n: usize = std::env::var("HOURS").ok().map_or(f.len(), |v| v.parse().unwrap());
    f.truncate(n);
    let all: Vec<Diffs> = f.par_iter().enumerate().map(|(i, p)| parse(p, i as u16)).collect();
    let mut o = Diffs { hours: f.len(), ..Default::default() };
    for d in all { o.nodes.extend(d.nodes); o.ways.extend(d.ways); o.rels.extend(d.rels) }
    eprintln!("{} hours: {} node, {} way, {} relation events", o.hours, o.nodes.len(), o.ways.len(), o.rels.len());
    o
}

/// Ids, asked of often, mostly not there.
struct Ids { bloom: Vec<u64>, set: FxHashSet<u64> }
impl Ids {
    fn new(it: impl Iterator<Item = u64>) -> Ids {
        let set: FxHashSet<u64> = it.collect();
        let mut bloom = vec![0u64; 1 << 21];
        for id in &set { let h = id.wrapping_mul(0x9E3779B97F4A7C15) >> 37; bloom[(h >> 6) as usize] |= 1 << (h & 63) }
        Ids { bloom, set }
    }
    #[inline] fn has(&self, id: u64) -> bool { let h = id.wrapping_mul(0x9E3779B97F4A7C15) >> 37; self.bloom[(h >> 6) as usize] >> (h & 63) & 1 == 1 && self.set.contains(&id) }
}

fn frame(o: &mut impl Write, z: &[u8]) { o.write_all(&(z.len() as u32).to_le_bytes()).unwrap(); o.write_all(z).unwrap() }
fn frames(path: &str) -> impl Iterator<Item = Vec<u8>> {
    let mut f = BufReader::with_capacity(1 << 22, std::fs::File::open(path).unwrap());
    std::iter::from_fn(move || { let mut n = [0u8; 4]; f.read_exact(&mut n).ok()?; let mut b = vec![0; u32::from_le_bytes(n) as usize]; f.read_exact(&mut b).unwrap(); Some(b) })
}
/// Each frame of a file, on all cores, folded.
fn fold<A: Send>(path: &str, new: impl Fn() -> A + Sync, f: impl Fn(&mut A, &[u8]) + Sync, mut join: impl FnMut(A)) {
    let t = Instant::now();
    let mut it = frames(path);
    loop {
        let b: Vec<_> = it.by_ref().take(512).collect();
        if b.is_empty() { break }
        let r: Vec<A> = b.par_chunks(16).map(|c| { let mut a = new(); for z in c { f(&mut a, &zstd::decode_all(&z[..]).unwrap()) } a }).collect();
        for a in r { join(a) }
    }
    eprintln!("  read {path} in {:.0} s", t.elapsed().as_secs_f64());
}
fn each_way(b: &[u8], mut f: impl FnMut(u64, u8, &[u64])) {
    let (mut p, mut ns) = (0, Vec::new());
    while p < b.len() {
        let id = get(b, &mut p); let fl = b[p]; p += 1;
        let n = get(b, &mut p); let mut v = 0i64;
        ns.clear();
        for _ in 0..n { v += uz(get(b, &mut p)); ns.push(v as u64) }
        f(id, fl, &ns);
    }
}

fn scan(gob: &str, osc: &str, out: &str) {
    let t0 = Instant::now();
    let d = diffs(osc);
    let want = Ids::new(d.nodes.iter().map(|n| n.id));
    drop(d);
    let g = Archive::open(gob).unwrap();
    let strings: Vec<Str> = g.meta.strings.iter().map(|s| Str::global(s)).collect();
    let mut tips: Vec<u32> = g.order.iter().copied().filter(|t| g.tiles[t].size > 0).collect();
    tips.sort_by_key(|t| g.tiles[t].offset);
    let mk = |n: &str| BufWriter::with_capacity(1 << 22, std::fs::File::create(format!("{out}/{n}")).unwrap());
    let (mut fw, mut fr, mut fe, mut fn_, mut fp) = (mk("ways"), mk("rels"), mk("exports"), mk("nodes"), mk("pos"));
    let (mut done, total) = (0u64, tips.iter().map(|t| g.tiles[t].size as u64).sum::<u64>());
    let mut last = Instant::now();
    let (send, recv) = std::sync::mpsc::sync_channel::<Vec<(u32, Vec<u8>)>>(2);
    std::thread::scope(|sc| {
        // (One reader, in the file's order: it may be on a spinning disk.)
        let (g, tips) = (&g, &tips);
        sc.spawn(move || for c in tips.chunks(192) { send.send(c.iter().map(|&t| (t, g.tile_bytes(t).unwrap())).collect()).unwrap() });
        for batch in recv {
            done += batch.iter().map(|b| g.tiles[&b.0].size as u64).sum::<u64>();
            let r: Vec<[Vec<u8>; 5]> = batch.into_par_iter().map(|(tip, raw)| {
                let t = decode_tile(raw, &g.info[&tip].bounds).unwrap();
                let (mut w, mut r, mut e, mut n, mut p) = (vec![], vec![], vec![], vec![], vec![]);
                let key = |i: usize| (t.type_of(i) as u64) << T | t.ids[i];
                put(&mut e, tip as u64); put(&mut e, t.exports.len() as u64);
                for &j in &t.exports { put(&mut e, if j >= 0 && (j as usize) < t.count() { key(j as usize) + 1 } else { 0 }) }
                let mut before = 0i64;
                for i in 0..t.count() {
                    let id = t.ids[i];
                    let tagged = t.any_key(i, &strings, |_| true);
                    match t.type_of(i) {
                        0 => {
                            put(&mut n, zz(id as i64 - before)); before = id as i64; n.push(tagged as u8);
                            if want.has(id) { if let Some((x, y)) = t.node_xy(i) { for v in [id, zz(x as i64), zz(y as i64)] { put(&mut p, v) } } }
                        }
                        1 => {
                            let ids = t.way_node_ids(i).unwrap_or_default();
                            put(&mut w, id); w.push(tagged as u8 | (t.is_area(i) as u8) << 1); put(&mut w, ids.len() as u64);
                            let (mut b, mut hit) = (0i64, false);
                            for &v in &ids { put(&mut w, zz(v as i64 - b)); b = v as i64; hit |= want.has(v) }
                            if hit { let c = t.way_coords(i).unwrap(); for (k, &v) in ids.iter().enumerate() { if want.has(v) { for q in [v, zz(c[2 * k] as i64), zz(c[2 * k + 1] as i64)] { put(&mut p, q) } } } }
                        }
                        _ => {
                            let ms = t.members(i, &strings);
                            let ty = t.tags(i, &strings).and_then(|g| g.iter().find(|(k, _)| &**k == "type").map(|(_, v)| match &**v { "multipolygon" => 1u8, "boundary" => 2, "route" => 3, _ => 0 })).unwrap_or(0);
                            put(&mut r, id); r.push(ty); put(&mut r, ms.len() as u64);
                            for m in ms { put(&mut r, match m.r { MemberRef::Local(l) if (l as usize) < t.count() => key(l as usize), MemberRef::Local(_) => u64::MAX, MemberRef::Foreign { tip, tex } => FOREIGN | (tip as u64) << 32 | tex as u32 as u64 }) }
                        }
                    }
                }
                [w, r, e, n, p].map(|b| zstd::encode_all(&b[..], 1).unwrap())
            }).collect();
            for [w, r, e, n, p] in &r { frame(&mut fw, w); frame(&mut fr, r); frame(&mut fe, e); frame(&mut fn_, n); frame(&mut fp, p) }
            if last.elapsed().as_secs() >= 30 { last = Instant::now(); eprintln!("{:.1}% in {:.0} s", done as f64 * 100.0 / total as f64, t0.elapsed().as_secs_f64()) }
        }
    });
    for mut f in [fw, fr, fe, fn_, fp] { f.flush().unwrap() }
    eprintln!("scanned in {:.0} s", t0.elapsed().as_secs_f64());
}

struct Tally { hours: usize }
impl Tally {
    /// Of things with the hours each changed in: distinct in all, in the first day, by the end of each day, and an hour's median and most.
    fn say<'a>(&self, what: &str, it: impl Iterator<Item = &'a Mask>) {
        let (mut per, mut new) = (vec![0u64; self.hours], vec![0u64; self.hours]);
        for m in it { if !any(m) { continue } new[first(m)] += 1; for h in 0..self.hours { per[h] += has(m, h) as u64 } }
        let mut sum = 0; let cum: Vec<u64> = new.chunks(24).map(|c| { sum += c.iter().sum::<u64>(); sum }).collect();
        // (Each day by itself needs the masks again: as sums of hours, and distinct by the end of day 1.)
        let mut s = per.clone(); s.sort();
        println!("{what:<58} hour: median {:>9} most {:>9} | by the end of day 1..: {:?}", s[s.len() / 2], s[s.len() - 1], cum);
    }
}

fn count(out: &str, osc: &str) {
    let d = diffs(osc);
    let tl = Tally { hours: d.hours };
    // Old places of the diffs' nodes; which nodes are tagged.
    let mut pos: FxHashMap<u64, (i32, i32)> = FxHashMap::default();
    fold(&format!("{out}/pos"), Vec::new, |a, b| { let mut p = 0; while p < b.len() { a.push((get(b, &mut p), uz(get(b, &mut p)) as i32, uz(get(b, &mut p)) as i32)) } }, |a| for (i, x, y) in a { pos.insert(i, (x, y)); });
    // Edited ways' and their nodes: what each edit adds and takes. The old lists first.
    let edited: FxHashSet<u64> = d.ways.iter().map(|w| w.id).collect();
    let mut old: FxHashMap<u64, Vec<u64>> = FxHashMap::default();
    let (mut nways, mut refs) = (0u64, 0u64);
    fold(&format!("{out}/ways"), || (vec![], 0u64, 0u64), |a, b| each_way(b, |id, _, ns| { a.1 += 1; a.2 += ns.len() as u64; if edited.contains(&id) { a.0.push((id, ns.to_vec())) } }), |a| { nways += a.1; refs += a.2; for (i, n) in a.0 { old.insert(i, n); } });
    println!("GOB: {nways} ways (a few more than once), {refs} nodes of them");
    let created: FxHashSet<u64> = d.ways.iter().filter(|w| w.v1).map(|w| w.id).collect();
    println!("edited ways not new, and not in the GOB: {}", edited.iter().filter(|i| !created.contains(i) && !old.contains_key(i)).count());

    let mut moved: FxHashMap<u64, Mask> = FxHashMap::default();
    let mut node_feat: FxHashMap<u64, Mask> = FxHashMap::default();
    let ev: FxHashSet<u64> = d.nodes.iter().map(|n| n.id).collect();
    let mut was_tagged: FxHashSet<u64> = FxHashSet::default();
    let mut known: FxHashSet<u64> = FxHashSet::default();
    let mut want_tagged: FxHashSet<u64> = ev.clone();
    let (mut now, mut fresh) = (pos.clone(), 0u64);
    // Way edits: shape changed, nodes in or out.
    let mut way_edit: FxHashMap<u64, Mask> = FxHashMap::default();
    let mut way_shape: FxHashMap<u64, Mask> = FxHashMap::default();
    let mut inout: FxHashMap<u64, Mask> = FxHashMap::default();
    let mut inout_by: FxHashMap<u64, u64> = FxHashMap::default();
    let mut cur = old.clone();
    let mut asked: FxHashSet<u64> = FxHashSet::default();
    for w in &d.ways {
        set(way_edit.entry(w.id).or_default(), w.hour as usize);
        let empty = vec![];
        let was = cur.get(&w.id).unwrap_or(&empty);
        let new = if w.del { &empty } else { &w.nodes };
        if was != new {
            set(way_shape.entry(w.id).or_default(), w.hour as usize);
            let (a, b): (FxHashSet<u64>, FxHashSet<u64>) = (was.iter().copied().collect(), new.iter().copied().collect());
            for &n in a.symmetric_difference(&b) { set(inout.entry(n).or_default(), w.hour as usize); inout_by.insert(n, w.id); }
            for &n in b.difference(&a) { if !ev.contains(&n) { asked.insert(n); want_tagged.insert(n); } }
        }
        cur.insert(w.id, new.clone());
    }
    fold(&format!("{out}/nodes"), Vec::new, |a, b| { let (mut p, mut v) = (0, 0i64); while p < b.len() { v += uz(get(b, &mut p)); let t = b[p]; p += 1; if want_tagged.contains(&(v as u64)) { a.push((v as u64, t)) } } }, |a| for (i, t) in a { known.insert(i); if t == 1 { was_tagged.insert(i); } });
    for n in &d.nodes {
        let h = n.hour as usize;
        let was = now.get(&n.id).copied();
        let mv = n.del || was.map_or(true, |(x, y)| (x - n.x).abs() > 3 || (y - n.y).abs() > 3);
        if mv { if was.is_some() || n.del { set(moved.entry(n.id).or_default(), h) } else { fresh += 1 } }
        if n.tagged || was_tagged.contains(&n.id) { set(node_feat.entry(n.id).or_default(), h) }
        if !n.del { now.insert(n.id, (n.x, n.y)); }
    }
    println!("node events that place a node new to us: {fresh}");
    tl.say("nodes moved or deleted", moved.values());
    tl.say("node features edited", node_feat.values());
    tl.say("ways edited", way_edit.values());
    tl.say("  of them, with other nodes than before", way_shape.values());

    // Ways with moved nodes, and who else has the nodes that came or went.
    let mut ask = Ids::new(moved.keys().chain(inout.keys()).chain(asked.iter()).copied());
    let mut reshaped: FxHashMap<u64, Mask> = FxHashMap::default();
    let mut users: FxHashMap<u64, Vec<u64>> = FxHashMap::default();
    fold(&format!("{out}/ways"), || (Vec::<(u64, u8, Mask)>::new(), Vec::<(u64, u64)>::new()), |a, b| each_way(b, |id, fl, ns| {
        let mut m = [0; 3];
        for &n in ns { if ask.has(n) { if let Some(x) = moved.get(&n) { or(&mut m, x) } a.1.push((n, id)); } }
        if any(&m) { a.0.push((id, fl, m)) }
    }), |a| { for (i, _, m) in a.0 { or(reshaped.entry(i).or_default(), &m) } for (n, w) in a.1 { let u = users.entry(n).or_default(); if !u.contains(&w) && u.len() < 4 { u.push(w) } } });
    // (Ways as the diffs have them since.)
    for w in d.ways.iter().filter(|w| !w.del) { let mut m = [0; 3]; for n in &w.nodes { if let Some(x) = moved.get(n) { or(&mut m, x) } } for h in 0..w.hour as usize { m[h >> 6] &= !(1 << (h & 63)) } if any(&m) { or(reshaped.entry(w.id).or_default(), &m) } }
    ask.bloom.clear();
    let missing = asked.iter().filter(|n| !users.contains_key(n) && !known.contains(n)).count();
    println!("old nodes taken on that no way had, but the GOB has: {}", asked.iter().filter(|n| !users.contains_key(n) && known.contains(n)).count());
    println!("old nodes an edited way took on: {}; of them, not in the GOB: {missing}", asked.len());
    let mut ways = way_edit.clone();
    for (i, m) in &reshaped { or(ways.entry(*i).or_default(), m); or(way_shape.entry(*i).or_default(), m) }
    let only = reshaped.keys().filter(|i| !way_edit.contains_key(i)).count();
    tl.say("ways with a node moved", reshaped.values());
    println!("  of them, never edited: {only}");
    tl.say("ways changed (edited or reshaped)", ways.values());
    // Neighbours: a node with one other user as another comes or goes: that one's shared_nodes change.
    let mut near: FxHashMap<u64, Mask> = FxHashMap::default();
    for (n, m) in &inout { if let Some(u) = users.get(n) { let o: Vec<_> = u.iter().filter(|w| **w != inout_by[n]).collect(); if o.len() == 1 { or(near.entry(*o[0]).or_default(), m) } } }
    let only = near.keys().filter(|i| !ways.contains_key(i)).count();
    tl.say("ways whose shared_nodes a neighbour's edit changes", near.values());
    println!("  of them, not changed otherwise: {only}");

    drop((old, cur, users, pos, now, ask, edited, created, ev, want_tagged, asked, inout_by));
    // Relations.
    let mut exp: FxHashMap<u32, Vec<u64>> = FxHashMap::default();
    fold(&format!("{out}/exports"), Vec::new, |a, b| { let mut p = 0; while p < b.len() { let t = get(b, &mut p) as u32; let n = get(b, &mut p); a.push((t, (0..n).map(|_| get(b, &mut p)).collect::<Vec<u64>>())) } }, |a| exp.extend(a));
    // (Their members packed: a list of each, in the piece it came in.)
    let (mut at, mut mem, mut lost, mut nmem): (FxHashMap<u64, (u8, u32, u32, u32)>, Vec<Box<[u8]>>, u64, u64) = (FxHashMap::default(), vec![], 0, 0);
    fold(&format!("{out}/rels"), Vec::new, |a, b| { let mut p = 0; while p < b.len() {
        let i = get(b, &mut p); let ty = b[p]; p += 1; let n = get(b, &mut p);
        let (mut z, mut lost, mut v) = (vec![], 0u64, 0i64);
        for _ in 0..n {
            let k = get(b, &mut p);
            let k = if k == u64::MAX { 0 } else if k & FOREIGN == FOREIGN { exp.get(&((k >> 32) as u32 & 0x3fffffff)).and_then(|e| e.get(k as u32 as usize)).map_or(0, |v| if *v == 0 { 0 } else { v - 1 }) } else { k };
            if k == 0 { lost += 1 }
            // (Its type in the low bits, so a gap's small.)
            let k = ((k & ((1 << T) - 1)) << 2 | k >> T) as i64;
            put(&mut z, zz(k - v)); v = k;
        }
        a.push((i, ty, n as u32, z, lost));
    } }, |a| {
        let mut piece = vec![];
        for (i, ty, n, z, l) in a { if at.contains_key(&i) { continue } at.insert(i, (ty, mem.len() as u32, piece.len() as u32, n)); piece.extend(z); lost += l; nmem += n as u64; }
        mem.push(piece.into_boxed_slice());
    });
    let of = |i: &u64| -> Vec<u64> { at.get(i).map_or(vec![], |a| { let (b, mut p, mut v) = (&mem[a.1 as usize], a.2 as usize, 0i64); (0..a.3).map(|_| { v += uz(get(b, &mut p)); (v as u64 >> 2) | (v as u64 & 3) << T }).collect() }) };
    drop(exp);
    println!("GOB: {} relations, {} members, {lost} not found", at.len(), nmem);
    let mut rels: FxHashMap<u64, Mask> = FxHashMap::default();
    let mut kids: FxHashMap<u64, Mask> = FxHashMap::default();
    let mut rcur: FxHashMap<u64, Vec<u64>> = FxHashMap::default();
    for r in &d.rels {
        let h = r.hour as usize;
        set(rels.entry(r.id).or_default(), h);
        let was: FxHashSet<u64> = rcur.get(&r.id).map(|v| v.iter().copied().collect()).unwrap_or_else(|| of(&r.id).into_iter().collect());
        let new: FxHashSet<u64> = if r.del { Default::default() } else { r.members.iter().copied().collect() };
        for &k in was.symmetric_difference(&new) { if k != 0 { set(kids.entry(k).or_default(), h) } }
        rcur.insert(r.id, if r.del { vec![] } else { r.members.clone() });
    }
    tl.say("relations edited", rels.values());
    let edited_rels = rels.clone();
    let mut shape: FxHashMap<u64, Mask> = way_shape.iter().map(|(k, v)| (1 << T | k, *v)).chain(moved.iter().map(|(k, v)| (*k, *v))).collect();
    for round in 0..4 {
        let got: Vec<(u64, Mask)> = at.par_iter().filter_map(|(i, _)| { let ms = rcur.get(i).cloned().unwrap_or_else(|| of(i)); let mut m = [0; 3]; for k in &ms { if let Some(x) = shape.get(k) { or(&mut m, x) } } any(&m).then_some((*i, m)) }).collect();
        let mut grew = 0;
        for (i, m) in got { let e = shape.entry(2 << T | i).or_default(); let b = *e; or(e, &m); grew += (*e != b) as u64; or(rels.entry(i).or_default(), &m) }
        eprintln!("  round {round}: {grew} relations more");
        if grew == 0 { break }
    }
    tl.say("relations changed (edited, or a member's shape)", rels.values());
    for (ty, name) in [(1, "multipolygons"), (2, "boundaries"), (3, "routes"), (0, "others, and new")] {
        tl.say(&format!("  {name}"), rels.iter().filter(|(i, _)| at.get(i).map_or(0, |a| a.0) == ty).map(|(_, m)| m));
        tl.say(&format!("  {name}, edited themselves"), edited_rels.iter().filter(|(i, _)| at.get(i).map_or(0, |a| a.0) == ty).map(|(_, m)| m));
    }
    tl.say("members whose `parents` a relation's edit changes", kids.values());
    let extra = kids.keys().filter(|k| match *k >> T { 0 => !node_feat.contains_key(k), 1 => !ways.contains_key(&(*k & ((1 << T) - 1))), _ => !rels.contains_key(&(*k & ((1 << T) - 1))) }).count();
    println!("  of them, not changed otherwise: {extra}");

    // What has to be read: blocks of 4096 nodes' places, of 1024 ways' nodes, and the lookups backwards.
    let mut need: FxHashMap<u64, Mask> = FxHashMap::default(); // ways whose nodes relations want
    let mut big = vec![];
    for (i, m) in &rels {
        let ms = rcur.get(i).cloned().unwrap_or_else(|| of(i));
        for k in &ms { if k >> T == 1 { or(need.entry(*k & ((1 << T) - 1)).or_default(), m) } }
        big.push((ms.len(), *i));
    }
    let blocks = |it: &mut dyn Iterator<Item = (u64, Mask)>, bits: u32| { let mut b: FxHashMap<u64, Mask> = FxHashMap::default(); for (i, m) in it { or(b.entry(i >> bits).or_default(), &m) } b };
    let mut nb: FxHashMap<u64, Mask> = FxHashMap::default();
    let mut nbr: FxHashMap<u64, Mask> = FxHashMap::default();
    for w in &d.ways { for n in &w.nodes { let mut m = [0; 3]; set(&mut m, w.hour as usize); or(nb.entry(n >> 12).or_default(), &m) } }
    let mut npts: FxHashMap<u64, u32> = FxHashMap::default();
    fold(&format!("{out}/ways"), || (FxHashMap::<u64, Mask>::default(), FxHashMap::<u64, Mask>::default(), vec![]), |a, b| each_way(b, |id, _, ns| {
        if let Some(m) = reshaped.get(&id) { for n in ns { or(a.0.entry(n >> 12).or_default(), m) } }
        if let Some(m) = need.get(&id) { for n in ns { or(a.1.entry(n >> 12).or_default(), m) } }
        if need.contains_key(&id) || ways.contains_key(&id) { a.2.push((id, ns.len() as u32)) }
    }), |a| { for (k, m) in a.0 { or(nb.entry(k).or_default(), &m) } for (k, m) in a.1 { or(nbr.entry(k).or_default(), &m) } npts.extend(a.2) });
    for w in &d.ways { if !w.del { npts.insert(w.id, w.nodes.len() as u32); } }
    {
        let mut f = BufWriter::new(std::fs::File::create(format!("{out}/changed")).unwrap());
        let all = node_feat.iter().map(|(k, m)| (*k, m)).chain(ways.iter().map(|(k, m)| (1 << T | k, m))).chain(rels.iter().map(|(k, m)| (2 << T | k, m)));
        for (k, m) in all { f.write_all(&(k | (first(m) as u64) << 52).to_le_bytes()).unwrap() }
    }
    println!("--- blocks to read, distinct in an hour, and by each day's end");
    tl.say("node places, for ways (4096 nodes)", nb.values());
    tl.say("node places, for relations", nbr.values());
    tl.say("node -> ways (4096 nodes)", blocks(&mut moved.iter().chain(inout.iter()).map(|(k, m)| (*k, *m)), 12).values());
    tl.say("ways' nodes, for ways (1024 ways)", blocks(&mut ways.iter().map(|(k, m)| (*k, *m)), 10).values());
    tl.say("ways' nodes, for relations", blocks(&mut need.iter().map(|(k, m)| (*k, *m)), 10).values());
    println!("--- points");
    println!("changed ways': {}", ways.keys().map(|w| *npts.get(w).unwrap_or(&0) as u64).sum::<u64>());
    for ty in [1u8, 2, 3, 0] {
        let mut v: Vec<(u64, u64)> = rels.keys().filter(|i| at.get(i).map_or(0, |a| a.0) == ty).map(|i| { let ms = rcur.get(i).cloned().unwrap_or_else(|| of(i)); (ms.iter().filter(|k| *k >> T == 1).map(|k| *npts.get(&(*k & ((1 << T) - 1))).unwrap_or(&0) as u64).sum(), *i) }).collect();
        v.sort_unstable_by(|a, b| b.cmp(a));
        let sum: u64 = v.iter().map(|a| a.0).sum();
        println!("changed relations' (type {ty}): {} relations, {sum} points; the biggest 100: {}, 1000: {}; {:?}", v.len(), v.iter().take(100).map(|a| a.0).sum::<u64>(), v.iter().take(1000).map(|a| a.0).sum::<u64>(), &v[..v.len().min(5)]);
    }
}

pub fn run(args: &[String]) {
    let t = Instant::now();
    match args { [a, g, d, o] if a == "scan" => scan(g, d, o), [a, o, d] if a == "count" => count(o, d), _ => panic!("diffday scan GOB OSC OUT | count OUT OSC") }
    eprintln!("{:.0} s", t.elapsed().as_secs_f64());
}
