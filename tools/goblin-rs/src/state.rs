// SPDX-License-Identifier: AGPL-3.0-only
// What OSM was when a build was made, looked up by id (#640): what a layer (layer.rs) needs of it, without reading all of
// the GOB again.
//   goblin-rs state GOB DIR
//   goblin-rs state check GOB DIR    is each lookup the same of both? (All of a cut's; it's held in memory.)
// It's never written to again: what's changed since is in the diffs. Nodes and ways are read from the GOB itself, a tile
// at a time, which has them by place; the state says which tiles. Its files, each a store (Store): records by id, in zstd
// blocks of about BLOCK bytes, and NAME.idx, where each block is and its first id (held in memory).
//   nodes  runs of ids: the smallest tile that holds where each is. What's there is in it, or in one above it; or not:
//   far    of a node with ways in others (GeoDesk keeps some of those that cross tiles in one beside it): which
//   ways   runs of ids: the tile each is in
//   rels   relations: their members, tags, whether an area, box
//   ups    of a member (type << 60 | id): the relations it's in
//   gob    the GOB's path
// Made in one read of the GOB: what's of each goes to files by its id's high bits, each then sorted alone.
use crate::archive::Archive;
use crate::layer::{Pos, Rel};
use crate::replay::{each_tile, sorted, Tags, Way};
use crate::tile::{decode_tile, MemberRef, Str, Tile};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::os::unix::fs::FileExt;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex, OnceLock};

const T: u32 = 60;
const LOW: u64 = (1 << T) - 1;
/// A block, before it's packed.
const BLOCK: usize = 32 << 10;
const LEVEL: i32 = 3;
/// Ids to a file, as a power of two: the planet's 14 billion nodes in about 400.
const BITS: u32 = 25;
/// The same of relations, far fewer but bigger.
const REL_BITS: u32 = 16;
/// Ids that aren't there, this many or fewer, between two of a tile are in its run too.
const GAP: usize = 64;
/// Tiles held unpacked, in bytes.
const HELD: usize = 3 << 30;

pub fn put(o: &mut Vec<u8>, mut v: u64) { while v > 127 { o.push(v as u8 | 128); v >>= 7 } o.push(v as u8) }
pub fn get(b: &[u8], p: &mut usize) -> u64 { let (mut v, mut s) = (0, 0); loop { let c = b[*p]; *p += 1; v |= ((c & 127) as u64) << s; if c < 128 { return v } s += 7 } }
pub fn zz(v: i64) -> u64 { ((v << 1) ^ (v >> 63)) as u64 }
pub fn uz(v: u64) -> i64 { (v >> 1) as i64 ^ -((v & 1) as i64) }
fn puts(o: &mut Vec<u8>, s: &str) { put(o, s.len() as u64); o.extend(s.as_bytes()) }
fn gets(b: &[u8], p: &mut usize) -> Str { let n = get(b, p) as usize; *p += n; Str::from(std::str::from_utf8(&b[*p - n..*p]).unwrap()) }

pub fn put_tags(o: &mut Vec<u8>, t: &Tags) { put(o, t.len() as u64); for (k, v) in t { puts(o, k); puts(o, v) } }
pub fn get_tags(b: &[u8], p: &mut usize) -> Tags { (0..get(b, p)).map(|_| (gets(b, p), gets(b, p))).collect() }
pub fn put_rel(o: &mut Vec<u8>, (ms, tags, area, bx): &Rel) {
    put(o, (ms.len() as u64) << 2 | (bx.is_some() as u64) << 1 | *area as u64);
    if let Some(b) = bx { for v in b { put(o, zz(*v)) } }
    for (k, r) in ms { put(o, (k & LOW) << 2 | k >> T); puts(o, r) }
    put_tags(o, tags);
}
pub fn get_rel(b: &[u8], p: &mut usize) -> Rel { get_rel_of(b, p, |_| true) }
/// One with these of its members alone.
pub fn get_rel_of(b: &[u8], p: &mut usize, keep: impl Fn(u64) -> bool) -> Rel {
    let h = get(b, p);
    let bx = (h & 2 != 0).then(|| [0; 4].map(|_: i64| uz(get(b, p))));
    let mut ms = vec![];
    for _ in 0..h >> 2 { let k = get(b, p); let k = (k & 3) << T | k >> 2; if keep(k) { ms.push((k, gets(b, p))) } else { let n = get(b, p) as usize; *p += n } }
    (ms, get_tags(b, p), h & 1 == 1, bx)
}

pub fn get_ups(b: &[u8]) -> Vec<u64> { let (mut p, mut id, mut out) = (0, 0, vec![]); while p < b.len() { id += get(b, &mut p); out.push(id) } out }

/// A store being written: its records in order of their ids.
pub struct Out { bin: BufWriter<File>, idx: Vec<u64>, at: u64, held: Vec<(u64, Vec<u8>)>, first: u64, raw: Vec<u8>, last: u64, path: String }
impl Out {
    pub fn new(dir: &str, name: &str) -> Out {
        let path = format!("{dir}/{name}");
        Out { bin: BufWriter::with_capacity(1 << 20, File::create(format!("{path}.bin")).unwrap()), idx: vec![], at: 0, held: vec![], first: 0, raw: vec![], last: 0, path }
    }
    /// (Its id is said, from the last's; the first of a block's from 0.)
    fn id(&mut self, id: u64) {
        if self.raw.len() >= BLOCK { self.block() }
        if self.raw.is_empty() { (self.first, self.last) = (id, 0) }
        put(&mut self.raw, id - self.last);
        self.last = id;
    }
    pub fn add(&mut self, id: u64, body: &[u8]) { self.id(id); put(&mut self.raw, body.len() as u64); self.raw.extend(body) }
    fn block(&mut self) {
        self.held.push((self.first, std::mem::take(&mut self.raw)));
        if self.held.len() == 256 { self.pack() }
    }
    fn pack(&mut self) {
        let packed: Vec<Vec<u8>> = self.held.par_iter().map(|b| zstd::bulk::compress(&b.1, LEVEL).unwrap()).collect();
        for ((first, _), b) in self.held.drain(..).zip(packed) { self.idx.extend([first, self.at]); self.at += b.len() as u64; self.bin.write_all(&b).unwrap() }
    }
    pub fn done(mut self) -> u64 {
        if !self.raw.is_empty() { self.block() }
        self.pack();
        self.idx.extend([u64::MAX, self.at]);
        self.bin.flush().unwrap();
        std::fs::write(format!("{}.idx", self.path), self.idx.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
        self.at
    }
}
/// One to look things up in.
pub struct Store { name: &'static str, f: File, idx: Vec<[u64; 2]>, reads: AtomicU64, bytes: AtomicU64 }
impl Store {
    pub fn open(dir: &str, name: &'static str) -> Store {
        let b = std::fs::read(format!("{dir}/{name}.idx")).unwrap_or_else(|e| panic!("{dir}/{name}.idx: {e}"));
        let v = |b: &[u8]| u64::from_le_bytes(b.try_into().unwrap());
        Store { name, f: File::open(format!("{dir}/{name}.bin")).unwrap(), idx: b.chunks_exact(16).map(|c| [v(&c[..8]), v(&c[8..])]).collect(), reads: 0.into(), bytes: 0.into() }
    }
    /// Of the blocks these ids may be in: each unpacked, with those of them it may have, in order.
    fn blocks<A: Send>(&self, ids: impl Iterator<Item = u64>, f: impl Fn(&[u8], &[u64]) -> A + Sync) -> Vec<A> {
        let mut ids: Vec<u64> = ids.collect();
        ids.sort_unstable(); ids.dedup();
        let of = |id: u64| self.idx.partition_point(|b| b[0] <= id);
        let mut each: Vec<(usize, &[u64])> = vec![];
        let mut rest = &ids[..];
        while let Some(&id) = rest.first() {
            let b = of(id);
            let n = rest.partition_point(|&i| b >= self.idx.len() || i < self.idx[b][0]);
            if b > 0 { each.push((b - 1, &rest[..n])) }
            rest = &rest[n..];
        }
        self.reads.fetch_add(each.len() as u64, Relaxed);
        each.into_par_iter().map(|(b, ids)| {
            let mut p = vec![0; (self.idx[b + 1][1] - self.idx[b][1]) as usize];
            self.f.read_exact_at(&mut p, self.idx[b][1]).unwrap();
            self.bytes.fetch_add(p.len() as u64, Relaxed);
            f(&zstd::decode_all(&p[..]).unwrap(), ids)
        }).collect()
    }
    pub fn get<V: Send>(&self, ids: impl Iterator<Item = u64>, f: impl Fn(&[u8]) -> V + Sync) -> Vec<(u64, V)> {
        self.blocks(ids, |b, ids| {
            let (mut p, mut id, mut out, mut ids) = (0, 0, vec![], ids.iter().peekable());
            while p < b.len() {
                id += get(b, &mut p);
                let n = get(b, &mut p) as usize;
                while ids.next_if(|i| **i < id).is_some() {}
                if ids.next_if(|i| **i == id).is_some() { out.push((id, f(&b[p..p + n]))) }
                if ids.peek().is_none() { break }
                p += n;
            }
            out
        }).into_iter().flatten().collect()
    }
    /// Every record, in order: a few of its blocks at a time.
    pub fn each(&self, mut f: impl FnMut(u64, &[u8])) {
        for c in (0..self.idx.len() - 1).collect::<Vec<_>>().chunks(256) {
            let mut b = vec![0; (self.idx[c[0] + c.len()][1] - self.idx[c[0]][1]) as usize];
            self.f.read_exact_at(&mut b, self.idx[c[0]][1]).unwrap();
            let at = |i: usize| (self.idx[i][1] - self.idx[c[0]][1]) as usize;
            for b in c.par_iter().map(|&i| zstd::decode_all(&b[at(i)..at(i + 1)]).unwrap()).collect::<Vec<_>>() {
                let (mut p, mut id) = (0, 0);
                while p < b.len() { id += get(&b, &mut p); let n = get(&b, &mut p) as usize; f(id, &b[p..p + n]); p += n }
            }
        }
    }
    pub fn said(&self) -> String { format!("{} {} ({:.1} MB)", self.name, self.reads.load(Relaxed), self.bytes.load(Relaxed) as f64 / 1e6) }
}

/// What's to be sorted, in files by its id's high bits, their ends held till there's enough to write.
struct Spill { dir: String, name: &'static str, held: Vec<Mutex<Vec<u8>>> }
impl Spill {
    fn new(dir: &str, name: &'static str) -> Spill { Spill { dir: dir.into(), name, held: (0..1024).map(|_| Default::default()).collect() } }
    fn path(&self, i: usize) -> String { format!("{}/{}.{i}.tmp", self.dir, self.name) }
    fn add(&self, i: usize, b: &[u8]) {
        let mut h = self.held[i].lock().unwrap();
        h.extend(b);
        if h.len() >= 1 << 20 { self.flush(i, &mut h) }
    }
    fn flush(&self, i: usize, h: &mut Vec<u8>) {
        if h.is_empty() { return }
        File::options().append(true).create(true).open(self.path(i)).unwrap().write_all(h).unwrap();
        h.clear();
    }
    /// Each file's, in turn, the file then deleted.
    fn each(self, mut f: impl FnMut(usize, Vec<u8>)) {
        for i in 0..self.held.len() {
            self.flush(i, &mut self.held[i].lock().unwrap());
            if let Ok(b) = std::fs::read(self.path(i)) { std::fs::remove_file(self.path(i)).unwrap(); f(i, b) }
        }
    }
}

/// A way of a GOB's tile, an area's nodes closed again.
fn way_of(t: &Tile, i: usize, nodes: Vec<u64>, strings: &[Str]) -> Way {
    let c = t.way_coords(i).unwrap_or_default();
    let mut w = Way { nodes, pts: c.chunks_exact(2).map(|p| (p[0] as i32, p[1] as i32)).collect(), tags: t.tags(i, strings).map_or(vec![], |g| sorted(g.iter().cloned())), area: t.is_area(i) };
    if w.area && w.nodes.len() > 2 && w.nodes[0] != w.nodes[w.nodes.len() - 1] { w.nodes.push(w.nodes[0]); w.pts.push(w.pts[0]); }
    w
}
/// A tile's relations; a member in another tile: 3 << 60 | tip << 32 | its place among that one's exports.
type Raw = (u32, Vec<u64>, Vec<(u64, Rel)>);
fn rels_of(t: &Tile, tip: u32, strings: &[Str]) -> Raw {
    let key = |i: usize| (t.type_of(i) as u64) << T | t.ids[i];
    let ex: Vec<u64> = t.exports.iter().map(|&j| if j >= 0 && (j as usize) < t.count() { key(j as usize) } else { 0 }).collect();
    let r = (0..t.count()).filter(|&i| t.type_of(i) == 2).map(|i| (t.ids[i], (t.members(i, strings).into_iter().map(|m| (match m.r { MemberRef::Local(l) if (l as usize) < t.count() => key(l as usize), MemberRef::Local(_) => 0, MemberRef::Foreign { tip, tex } => 3 << T | (tip as u64) << 32 | tex as u32 as u64 }, m.role)).collect(), t.tags(i, strings).map_or(vec![], |g| sorted(g.iter().cloned())), t.is_area(i), t.relation(i).and_then(|r| r.bounds).map(|b| [b.min_x, b.min_y, b.max_x, b.max_y])))).collect();
    (tip, ex, r)
}
/// Members that aren't in the GOB. (Of a relation in two tiles, one copy may lack a member the other has: the fuller is taken.)
fn gone(ms: &[u64]) -> usize { ms.iter().filter(|m| **m == 0).count() }
/// What a member is, by each tile's exports (0: it isn't in the GOB).
fn real(k: u64, ex: &FxHashMap<u32, Vec<u64>>) -> u64 { if k >> T == 3 { ex.get(&(((k & LOW) >> 32) as u32)).and_then(|e| e.get(k as u32 as usize)).copied().unwrap_or(0) } else { k } }
fn resolved(got: Vec<Raw>) -> FxHashMap<u64, Rel> {
    let (mut ex, mut all) = (FxHashMap::default(), vec![]);
    for (tip, e, r) in got { ex.insert(tip, e); all.push(r) }
    let mut out: FxHashMap<u64, Rel> = FxHashMap::default();
    for (i, mut r) in all.into_iter().flatten() {
        for m in &mut r.0 { m.0 = real(m.0, &ex) }
        let missing = |r: &Rel| r.0.iter().filter(|m| m.0 == 0).count();
        if out.get(&i).is_none_or(|had| missing(&r) < missing(had)) { out.insert(i, r); }
    }
    out
}

/// A GOB's tiles by place.
struct Places { at: FxHashMap<(u32, i64, i64), u32>, zooms: Vec<u32> }
impl Places {
    fn of(g: &Archive) -> Places {
        let at: FxHashMap<_, _> = g.info.values().map(|t| ((t.zoom, t.col, t.row), t.tip)).collect();
        let mut zooms: Vec<u32> = at.keys().map(|k| k.0).collect();
        zooms.sort_unstable(); zooms.dedup(); zooms.reverse();
        Places { at, zooms }
    }
    /// Those that hold this point, the smallest first.
    fn over(&self, x: i32, y: i32) -> impl Iterator<Item = u32> + '_ { self.zooms.iter().filter_map(move |&z| self.at.get(&(z, crate::mercator::column_from_x(x as i64, z), crate::mercator::row_from_y(y as i64, z))).copied()) }
}

/// The tiles read, and those unpacked and held.
#[derive(Default)]
struct Held { tiles: FxHashMap<u32, (Arc<Tile>, usize, u64)>, bytes: usize, clock: u64, read: FxHashSet<u32>, reads: usize, sum: u64 }
/// A GOB with its state.
pub struct State { path: String, gob: Archive, strings: Vec<Str>, above: FxHashMap<u32, Vec<u32>>, nodes: Store, far: Store, ways: Store, rels: Store, ups: Store, held: Mutex<Held> }
impl State {
    fn open(dir: &str) -> State {
        let path = std::fs::read_to_string(format!("{dir}/gob")).unwrap();
        let gob = Archive::open(&path).unwrap();
        let p = Places::of(&gob);
        // (Of each tile, it and those it's in, that have anything.)
        let above = gob.info.values().map(|t| { let b = t.bounds; let (x, y) = (((b.min_x + b.max_x) / 2) as i32, ((b.min_y + b.max_y) / 2) as i32); (t.tip, p.over(x, y).filter(|o| gob.info[o].zoom <= t.zoom && gob.tiles.get(o).is_some_and(|e| e.size > 0)).collect()) }).collect();
        let s = |n| Store::open(dir, n);
        State { path, strings: gob.meta.strings.iter().map(|s| Str::global(s)).collect(), above, nodes: s("nodes"), far: s("far"), ways: s("ways"), rels: s("rels"), ups: s("ups"), held: Default::default(), gob }
    }
    fn tiles(&self, of: &Store, ids: impl Iterator<Item = u64>) -> Vec<(u64, u32)> { let mut v = tiles_in(of, ids); for t in &mut v { t.1 = self.gob.order[t.1 as usize] } v }
    /// Each of these tiles: read in the file's order, the next while the last are looked in.
    fn each<A: Send>(&self, tips: FxHashSet<u32>, f: impl Fn(u32, &Tile) -> A + Sync) -> Vec<A> {
        let mut tips: Vec<u32> = tips.into_iter().collect();
        // (Those held first, before others take their place; and if there are far more than can be held, those that are stay.)
        { let h = self.held.lock().unwrap(); tips.sort_unstable_by_key(|t| (!h.tiles.contains_key(t), self.gob.tiles[t].offset)); }
        let keep = tips.iter().map(|t| self.gob.tiles[t].size as usize).sum::<usize>() < HELD;
        let get = |tips: &[u32]| -> Vec<(u32, Result<Arc<Tile>, Vec<u8>>)> { tips.iter().map(|&t| {
            { let mut h = self.held.lock().unwrap(); h.clock += 1; let c = h.clock; if let Some(e) = h.tiles.get_mut(&t) { e.2 = c; return (t, Ok(e.0.clone())) } }
            let e = self.gob.tiles[&t];
            let mut b = vec![0; e.size as usize];
            self.gob.file.read_exact_at(&mut b, e.offset).unwrap();
            let mut h = self.held.lock().unwrap();
            h.reads += 1;
            if h.read.insert(t) { h.sum += e.size as u64 }
            (t, Err(b))
        }).collect() };
        let look = |got: Vec<(u32, Result<Arc<Tile>, Vec<u8>>)>| -> Vec<A> { got.into_par_iter().map(|(t, b)| {
            let tile = match b { Ok(tile) => tile, Err(b) => {
                let tile = Arc::new(decode_tile(crate::bytes::unseal_chunk(&b, true).unwrap(), &self.gob.info[&t].bounds).unwrap());
                if !keep { return f(t, &tile) }
                let n = tile.heap_bytes();
                let mut h = self.held.lock().unwrap();
                h.bytes += n; let c = h.clock;
                h.tiles.insert(t, (tile.clone(), n, c));
                // (The tenth of them longest unused go.)
                if h.bytes > HELD { let mut by: Vec<(u64, u32)> = h.tiles.iter().map(|(t, e)| (e.2, *t)).collect(); by.sort_unstable(); for (_, t) in &by[..by.len().div_ceil(10)] { let n = h.tiles.remove(t).unwrap().1; h.bytes -= n } }
                tile
            } };
            f(t, &tile)
        }).collect() };
        let (mut out, mut next) = (vec![], None);
        for c in tips.chunks(32) { let (o, n) = rayon::join(|| next.take().map(look), || get(c)); out.extend(o.into_iter().flatten()); next = Some(n) }
        out.extend(next.map(look).into_iter().flatten());
        out
    }
    /// Of each tile that may have any of these nodes: which.
    fn by_tile(&self, nodes: &FxHashSet<u64>) -> FxHashMap<u32, FxHashSet<u64>> {
        let mut by: FxHashMap<u32, FxHashSet<u64>> = FxHashMap::default();
        for (n, t) in self.tiles(&self.nodes, nodes.iter().copied()) { for a in &self.above[&t] { by.entry(*a).or_default().insert(n); } }
        for (n, ts) in self.far.get(nodes.iter().copied(), get_ups) { for t in ts { by.entry(self.gob.order[t as usize]).or_default().insert(n); } }
        by
    }
}

/// Of a tile: the ways of these ids, and those with any of these nodes; but `skip`'s.
fn ways_in(t: &Tile, strings: &[Str], ids: &FxHashSet<u64>, nodes: &FxHashSet<u64>, skip: &(impl Fn(u64) -> bool + Sync)) -> Vec<(u64, Way)> {
    (0..t.count()).filter(|&i| t.type_of(i) == 1 && !skip(t.ids[i])).filter_map(|i| {
        let is = ids.contains(&t.ids[i]);
        if !is && nodes.is_empty() { return None }
        let ns = t.way_node_ids(i)?;
        (is || ns.iter().any(|n| nodes.contains(n))).then(|| (t.ids[i], way_of(t, i, ns, strings)))
    }).collect()
}
/// Of a tile: where these nodes are, by themselves or its ways; and of those that are features, their tags.
fn nodes_in(t: &Tile, strings: &[Str], want: &FxHashSet<u64>) -> (Vec<(u64, (i32, i32))>, Vec<(u64, Tags)>) {
    let (mut p, mut g) = (vec![], vec![]);
    if want.is_empty() { return (p, g) }
    for i in 0..t.count() { match t.type_of(i) {
        0 if want.contains(&t.ids[i]) => if let Some(xy) = t.node_xy(i) { p.push((t.ids[i], xy)); g.push((t.ids[i], t.tags(i, strings).map_or(vec![], |g| sorted(g.iter().cloned())))) },
        1 => if let Some(n) = t.way_node_ids(i) { if n.iter().any(|n| want.contains(n)) { let c = t.way_coords(i).unwrap(); for (k, n) in n.iter().enumerate() { if want.contains(n) { p.push((*n, (c[2 * k] as i32, c[2 * k + 1] as i32))) } } } },
        _ => {}
    } }
    (p, g)
}

/// A GOB: all of it read at each asking; or its state.
pub enum Base { Gob { path: String, rels: OnceLock<FxHashMap<u64, Rel>> }, State(Box<State>) }
impl Base {
    pub fn open(path: &str) -> Base {
        if std::path::Path::new(path).is_dir() { Base::State(Box::new(State::open(path))) } else { Base::Gob { path: path.into(), rels: OnceLock::new() } }
    }
    /// Its header, tiles' places and strings.
    pub fn head(&self) -> Archive { Archive::open(&match self { Base::Gob { path, .. } => path.clone(), Base::State(s) => s.path.clone() }).unwrap() }
    /// The ways of these ids, and those with any of these nodes; but `skip`'s.
    pub fn ways(&self, ids: &FxHashSet<u64>, nodes: &FxHashSet<u64>, skip: impl Fn(u64) -> bool + Sync) -> FxHashMap<u64, Way> {
        let of = |t: &Tile, strings: &[Str], nodes: &FxHashSet<u64>| ways_in(t, strings, ids, nodes, &skip);
        match self {
            Base::Gob { path, .. } => each_tile(path, |_, strings, _, t| of(t, strings, nodes)).into_iter().flatten().collect(),
            Base::State(s) => {
                let by = s.by_tile(nodes);
                let tips = s.tiles(&s.ways, ids.iter().copied().filter(|i| !skip(*i))).into_iter().map(|t| t.1).chain(by.keys().copied()).collect();
                let none = FxHashSet::default();
                s.each(tips, |tip, t| of(t, &s.strings, by.get(&tip).unwrap_or(&none))).into_iter().flatten().collect()
            }
        }
    }
    /// Where these nodes are; and of those that are features, their tags.
    pub fn nodes(&self, want: &FxHashSet<u64>) -> (Pos, FxHashMap<u64, Tags>) {
        let got = match self {
            Base::Gob { path, .. } => each_tile(path, |_, strings, _, t| nodes_in(t, strings, want)),
            Base::State(s) => { let by = s.by_tile(want); s.each(by.keys().copied().collect(), |tip, t| nodes_in(t, &s.strings, &by[&tip])) }
        };
        let (mut pos, mut tags) = (Pos::default(), FxHashMap::default());
        for (p, g) in got { pos.extend(p); tags.extend(g) }
        (pos, tags)
    }
    /// The ways with any of `on` but `skip`'s, and `want` as nodes has them: in one read, which of a planet's may be half of it.
    pub fn both(&self, on: &FxHashSet<u64>, want: &FxHashSet<u64>, skip: impl Fn(u64) -> bool + Sync) -> (FxHashMap<u64, Way>, Pos, FxHashMap<u64, Tags>) {
        let Base::State(s) = self else { let (pos, tags) = self.nodes(want); return (self.ways(&Default::default(), on, skip), pos, tags) };
        let none = FxHashSet::default();
        let by = s.by_tile(&on.union(want).copied().collect());
        let (mut ways, mut pos, mut tags) = (FxHashMap::default(), Pos::default(), FxHashMap::default());
        for (w, (p, g)) in s.each(by.keys().copied().collect(), |tip, t| {
            let (mut o, mut n) = (FxHashSet::default(), FxHashSet::default());
            for i in &by[&tip] { if on.contains(i) { o.insert(*i); } if want.contains(i) { n.insert(*i); } }
            (ways_in(t, &s.strings, &none, &o, &skip), nodes_in(t, &s.strings, &n))
        }) { ways.extend(w); pos.extend(p); tags.extend(g) }
        (ways, pos, tags)
    }
    fn all_rels<'a>(path: &str, rels: &'a OnceLock<FxHashMap<u64, Rel>>) -> &'a FxHashMap<u64, Rel> { rels.get_or_init(|| resolved(each_tile(path, |_, strings, tip, t| rels_of(t, tip, strings)))) }
    pub fn rels(&self, ids: &FxHashSet<u64>) -> Vec<(u64, Rel)> {
        match self {
            Base::Gob { path, rels } => { let all = Self::all_rels(path, rels); ids.iter().filter_map(|i| Some((*i, all.get(i)?.clone()))).collect() }
            Base::State(s) => s.rels.get(ids.iter().copied(), |b| get_rel(b, &mut 0)),
        }
    }
    /// Of each of these (type << 60 | id) that's a member of any: the relations it's in.
    pub fn parents(&self, of: &FxHashSet<u64>) -> Vec<(u64, Vec<u64>)> {
        match self {
            Base::Gob { path, rels } => {
                let mut by: FxHashMap<u64, Vec<u64>> = FxHashMap::default();
                for (i, r) in Self::all_rels(path, rels) { for m in &r.0 { if of.contains(&m.0) { by.entry(m.0).or_default().push(*i) } } }
                by.into_iter().collect()
            }
            Base::State(s) => s.ups.get(of.iter().copied(), get_ups),
        }
    }
    /// Nothing more will be asked of its tiles: those held are let go.
    pub fn rest(&self) { if let Base::State(s) = self { let mut h = s.held.lock().unwrap(); h.tiles = Default::default(); h.bytes = 0 } }
    /// What was read: tiles, and blocks of each store.
    pub fn said(&self) {
        if let Base::State(s) = self {
            let h = s.held.lock().unwrap();
            println!("read: {} tiles of {}, {} MB ({} times), {}", h.read.len(), s.gob.tiles.values().filter(|t| t.size > 0).count(), h.sum / 1_000_000, h.reads, [&s.nodes, &s.far, &s.ways, &s.rels, &s.ups].map(Store::said).join(", "));
        }
    }
}

/// The tile each of these ids is in (or its run is, if it isn't there), by its place in the GOB.
fn tiles_in(of: &Store, ids: impl Iterator<Item = u64>) -> Vec<(u64, u32)> {
    of.blocks(ids, |b, ids| {
        let (mut p, mut at, mut tile, mut out, mut ids) = (0, 0, 0i64, vec![], ids.iter().peekable());
        while p < b.len() && ids.peek().is_some() {
            at += get(b, &mut p);
            let n = get(b, &mut p); tile += uz(get(b, &mut p));
            while ids.next_if(|i| **i < at).is_some() {}
            while let Some(i) = ids.next_if(|i| **i < at + n) { out.push((*i, tile as u32)) }
        }
        out
    }).into_iter().flatten().collect()
}
/// A file's ids and their tiles, as runs.
fn runs(o: &mut Out, first: u64, of: &[u32], last: &mut i64) {
    let mut i = 0;
    while i < of.len() {
        let t = of[i];
        if t == NONE { i += 1; continue }
        let (mut end, mut k) = (i + 1, i + 1);
        while k < of.len() && k <= end + GAP { if of[k] == t { end = k + 1 } else if of[k] != NONE { break } k += 1 }
        let id = first + i as u64;
        o.id(id);
        if o.first == id { *last = 0 }
        put(&mut o.raw, (end - i) as u64); put(&mut o.raw, zz(t as i64 - *last));
        *last = t as i64;
        i = end;
    }
}
const NONE: u32 = u32::MAX;

pub fn run(gob: &str, dir: &str) {
    std::fs::create_dir_all(dir).unwrap();
    let p = crate::Phase::start("the GOB read");
    let g = Archive::open(gob).unwrap();
    let strings: Vec<Str> = g.meta.strings.iter().map(|s| Str::global(s)).collect();
    let tips: Vec<u32> = g.order.iter().copied().filter(|t| g.tiles[t].size > 0).collect();
    // (A tile: its place in the GOB, where those near each other mostly are too.)
    let nth: FxHashMap<u32, u32> = g.order.iter().enumerate().map(|(i, t)| (*t, i as u32)).collect();
    let places = Places::of(&g);
    let (nodes, ways, far) = (Spill::new(dir, "nodes"), Spill::new(dir, "ways"), Spill::new(dir, "far"));
    let (rels, exports, members) = (Spill::new(dir, "rels"), Mutex::new(FxHashMap::default()), AtomicU64::new(0));
    // (Is one in, or above, the other?)
    let over: FxHashMap<u32, FxHashSet<u32>> = g.info.values().map(|t| { let b = t.bounds; (nth.get(&t.tip).copied().unwrap_or(NONE), places.over(((b.min_x + b.max_x) / 2) as i32, ((b.min_y + b.max_y) / 2) as i32).filter(|o| g.info[o].zoom <= t.zoom).filter_map(|o| nth.get(&o).copied()).collect()) }).collect();
    // (Those with smaller ones in them.)
    let split: FxHashSet<u32> = over.iter().flat_map(|(t, o)| o.iter().filter(move |o| *o != t).copied()).collect();
    tips.par_iter().for_each(|&tip| {
        let t = decode_tile(g.tile_bytes(tip).unwrap(), &g.info[&tip].bounds).unwrap();
        let (mut ns, mut ws, mut fs): (Vec<(u64, u32)>, Vec<(u64, u32)>, Vec<(u64, u32)>) = Default::default();
        let here = nth[&tip];
        let mut near = (NONE, false);
        // (The last's, if this is well inside it too, and nothing smaller is.)
        let mut last = (crate::mercator::Box { min_x: 1, min_y: 1, max_x: 0, max_y: 0 }, 0);
        let mut place = |x: i32, y: i32| {
            let b = &last.0; let (i, j) = (x as i64, y as i64);
            if !(b.min_x < i && i < b.max_x && b.min_y < j && j < b.max_y) { let t = places.over(x, y).next().unwrap(); let n = nth[&t]; if split.contains(&n) { return n } last = (g.info[&t].bounds, n) }
            last.1
        };
        for i in 0..t.count() { match t.type_of(i) {
            0 => if let Some((x, y)) = t.node_xy(i) { ns.push((t.ids[i], place(x, y))) },
            1 => if let Some(n) = t.way_node_ids(i) {
                let c = t.way_coords(i).unwrap();
                for (n, p) in n.iter().zip(c.chunks_exact(2)) {
                    let l = place(p[0] as i32, p[1] as i32);
                    if near.0 != l { near = (l, over[&l].contains(&here)) }
                    ns.push((*n, l));
                    if !near.1 { fs.push((*n, here)) }
                }
                ws.push((t.ids[i], here));
            },
            _ => {}
        } }
        for (mut v, to) in [(ns, &nodes), (ws, &ways), (fs, &far)] {
            v.sort_unstable(); v.dedup();
            // (Each file's part: how many bytes, then each from the one before.)
            for c in v.chunk_by(|a, b| a.0 >> BITS == b.0 >> BITS) {
                let (mut b, mut l) = (vec![], (c[0].0 >> BITS << BITS, 0));
                for &n in c { put(&mut b, n.0 - l.0); put(&mut b, zz(n.1 as i64 - l.1 as i64)); l = n }
                let mut o = vec![]; put(&mut o, b.len() as u64); o.extend(b);
                to.add((c[0].0 >> BITS) as usize, &o);
            }
        }
        let (_, ex, rs) = rels_of(&t, tip, &strings);
        if !ex.is_empty() { exports.lock().unwrap().insert(tip, ex); }
        for (id, r) in rs {
            members.fetch_add(r.0.len() as u64, Relaxed);
            let (mut b, mut o) = (vec![], vec![]);
            put_rel(&mut b, &r);
            put(&mut o, id); put(&mut o, b.len() as u64); o.extend(b);
            rels.add((id >> REL_BITS) as usize, &o);
        }
    });
    p.done();
    let mut sizes = vec![];
    for (name, spill) in [("nodes", nodes), ("ways", ways)] {
        let p = crate::Phase::start(name);
        let (mut o, mut last) = (Out::new(dir, name), 0);
        let mut of = vec![];
        spill.each(|i, b| {
            of.clear(); of.resize(1 << BITS, NONE);
            let mut p = 0;
            while p < b.len() {
                let end = get(&b, &mut p) as usize + p;
                let mut l = (0, 0);
                while p < end { l = (l.0 + get(&b, &mut p) as usize, l.1 + uz(get(&b, &mut p))); of[l.0] = of[l.0].min(l.1 as u32) }
            }
            runs(&mut o, (i as u64) << BITS, &of, &mut last);
        });
        sizes.push((name, o.done()));
        p.done();
    }
    let p = crate::Phase::start("far");
    let mut o = Out::new(dir, "far");
    far.each(|i, b| {
        let (mut p, mut all) = (0, vec![]);
        while p < b.len() {
            let end = get(&b, &mut p) as usize + p;
            let mut l = ((i as u64) << BITS, 0i64);
            while p < end { l = (l.0 + get(&b, &mut p), l.1 + uz(get(&b, &mut p))); all.push(l) }
        }
        all.par_sort_unstable();
        for c in all.chunk_by(|a, b| a.0 == b.0) { let (mut b, mut l) = (vec![], 0); for (_, t) in c { put(&mut b, *t as u64 - l); l = *t as u64 } o.add(c[0].0, &b) }
    });
    sizes.push(("far", o.done()));
    p.done();
    let p = crate::Phase::start("relations");
    let ex = exports.into_inner().unwrap();
    let (mut o, mut ups) = (Out::new(dir, "rels"), Vec::with_capacity(members.into_inner() as usize));
    rels.each(|_, b| {
        let (mut p, mut all) = (0, vec![]);
        while p < b.len() { let id = get(&b, &mut p); let n = get(&b, &mut p) as usize; all.push((id, &b[p..p + n])); p += n }
        // (Its members in other tiles, now that all tiles are read.)
        let mut all: Vec<(u64, Vec<u8>, Vec<u64>)> = all.into_par_iter().map(|(id, b)| {
            let mut r = get_rel(b, &mut 0);
            for m in &mut r.0 { m.0 = real(m.0, &ex) }
            let mut b = vec![];
            put_rel(&mut b, &r);
            (id, b, r.0.iter().map(|m| m.0).collect())
        }).collect();
        // (One across tiles may be in two of them.)
        all.par_sort_unstable_by(|a, b| (a.0, gone(&a.2), &a.1).cmp(&(b.0, gone(&b.2), &b.1)));
        all.dedup_by_key(|r| r.0);
        for (id, b, ms) in all { o.add(id, &b); ups.extend(ms.into_iter().map(|m| (m, id))) }
    });
    drop(ex);
    sizes.push(("rels", o.done()));
    ups.par_sort_unstable(); ups.dedup();
    let mut o = Out::new(dir, "ups");
    for c in ups.chunk_by(|a, b| a.0 == b.0) { let (mut b, mut l) = (vec![], 0); for (_, r) in c { put(&mut b, r - l); l = *r } o.add(c[0].0, &b) }
    sizes.push(("ups", o.done()));
    std::fs::write(format!("{dir}/gob"), std::fs::canonicalize(gob).unwrap().to_str().unwrap()).unwrap();
    p.done();
    println!("{}: {:.0} MB of {:.0}", sizes.iter().map(|(n, b)| format!("{n} {:.1}", *b as f64 / 1e6)).collect::<Vec<_>>().join(", "), sizes.iter().map(|s| s.1).sum::<u64>() as f64 / 1e6, g.total_size as f64 / 1e6);
}

/// Every way, node and relation of the GOB, looked up in its state.
pub fn check(gob: &str, dir: &str) {
    let (g, s) = (Base::open(gob), Base::open(dir));
    let p = crate::Phase::start("checked");
    let none = FxHashSet::default();
    let ids = each_tile(gob, |_, _, _, t| (0..t.count()).filter(|&i| t.type_of(i) < 2).map(|i| (t.type_of(i), t.ids[i], if t.type_of(i) == 1 { t.way_node_ids(i).unwrap_or_default() } else { vec![] })).collect::<Vec<_>>());
    let ways: FxHashSet<u64> = ids.iter().flatten().filter(|i| i.0 == 1).map(|i| i.1).collect();
    let mut nodes: FxHashSet<u64> = ids.iter().flatten().filter(|i| i.0 == 0).map(|i| i.1).collect();
    nodes.extend(ids.iter().flatten().flat_map(|i| i.2.iter().copied()));
    drop(ids);
    let mut bad = 0;
    let mut say = |what: &str, n: usize, b: Vec<String>| { println!("{what}: {n} looked up, {} differ {}", b.len(), b.iter().take(5).cloned().collect::<Vec<_>>().join("; ")); bad += b.len() };
    // (By parts, so that not every way is held twice.)
    let part = |all: &FxHashSet<u64>, k: u64| -> FxHashSet<u64> { all.iter().copied().filter(|i| i % 4 == k).collect() };
    let (mut b, mut d) = (vec![], vec![]);
    for k in 0..4 {
        let (w, n) = (part(&ways, k), part(&nodes, k));
        let (x, y) = (g.ways(&w, &none, |_| false), s.ways(&w, &none, |_| false));
        b.extend(w.iter().filter(|i| x.get(i) != y.get(i)).map(|i| format!("way {i}: {:?}", y.get(i).map(|w| w.nodes.len()))));
        let (x, y) = (g.nodes(&n), s.nodes(&n));
        d.extend(n.iter().filter(|i| x.0.get(i) != y.0.get(i) || x.1.get(i) != y.1.get(i)).map(|i| format!("node {i}: {:?} {:?}, {:?} {:?}", x.0.get(i), x.1.get(i), y.0.get(i), y.1.get(i))));
    }
    say("ways", ways.len(), b);
    say("nodes", nodes.len(), d);
    // (Their ways: of one in 64.)
    let some: FxHashSet<u64> = nodes.iter().copied().filter(|n| n % 64 == 0).collect();
    let (x, y) = (g.ways(&none, &some, |_| false), s.ways(&none, &some, |_| false));
    say("ways of nodes", some.len(), x.keys().chain(y.keys()).filter(|i| x.contains_key(i) != y.contains_key(i)).map(|i| format!("way {i}")).collect());
    let Base::Gob { path, rels } = &g else { unreachable!() };
    let all = Base::all_rels(path, rels);
    let y: FxHashMap<u64, Rel> = s.rels(&all.keys().copied().collect()).into_iter().collect();
    say("relations", all.len(), all.iter().filter(|(i, r)| y.get(i) != Some(r)).map(|(i, _)| format!("relation {i}")).collect());
    let ms: FxHashSet<u64> = all.values().flat_map(|r| r.0.iter().map(|m| m.0)).collect();
    let mut up: FxHashMap<u64, FxHashSet<u64>> = FxHashMap::default();
    for (i, r) in all { for m in &r.0 { up.entry(m.0).or_default().insert(*i); } }
    let Base::State(st) = &s else { panic!("{dir} is no state") };
    let y: FxHashMap<u64, FxHashSet<u64>> = st.ups.get(ms.iter().copied(), get_ups).into_iter().map(|(i, v)| (i, v.into_iter().collect())).collect();
    say("members' relations", ms.len(), ms.iter().filter(|m| up.get(m) != y.get(m)).map(|m| format!("{} {}", m >> T, m & LOW)).collect());
    p.done();
    assert_eq!(bad, 0);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A relation in two tiles, one copy without a member the other has: the fuller, whichever is first.
    #[test]
    fn the_fuller_copy() {
        let far = |tip: u64, at: u64| 3 << T | tip << 32 | at;
        let r = |k: u64| (5, (vec![(1 << T | 8, Str::from("")), (k, Str::from("outer"))], vec![], true, None));
        let (a, b) = (|| (1, vec![], vec![r(far(2, 9))]), || (2, vec![1 << T | 4, 1 << T | 6], vec![r(far(2, 1))]));
        for got in [vec![a(), b()], vec![b(), a()]] { assert_eq!(resolved(got)[&5].0[1].0, 1 << T | 6) }
        assert_eq!(resolved(vec![a()])[&5].0[1].0, 0);
    }

    /// Records and runs over many blocks, found again, and those that aren't there not.
    #[test]
    fn a_store_read_back() {
        let dir = std::env::temp_dir().join(format!("state-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dir = dir.to_str().unwrap();
        let s = |v: &str| Str::from(v);
        // (Relations: one of no members, one bigger than a block, far places and ids.)
        let rel = |i: u64| -> Rel { ((0..if i == 7 { 40_000 } else { i % 5 }).map(|k| (k % 3 << T | i * 1000 + k, s(["", "outer", "é"][(k % 3) as usize]))).collect(), if i % 3 == 0 { vec![(s("name"), s("é")), (s("note"), s(""))] } else { vec![] }, i % 2 == 1, (i % 4 > 0).then_some([-5, 0, i32::MAX as i64, i as i64])) };
        let n = 60_000u64;
        let mut o = Out::new(dir, "rels");
        for i in 0..n { let mut b = vec![]; put_rel(&mut b, &rel(i)); o.add(3 + i * 3, &b) }
        o.done();
        let r = Store::open(dir, "rels");
        assert!(r.idx.len() > 40);
        let got = r.get((0..n * 3 + 100).filter(|i| i % 7 < 3), |b| get_rel(b, &mut 0));
        assert_eq!(got.iter().map(|g| g.0).collect::<Vec<_>>(), (0..n).map(|i| 3 + i * 3).filter(|i| i % 7 < 3).collect::<Vec<_>>());
        for (id, g) in got { assert!(g == rel((id - 3) / 3), "{id}") }
        // (Tiles of ids, in two files: a block goes from one into the next.)
        let tile = |i: u64| if i % 1000 < 900 && i % 11 > 0 { (i * 2_654_435_761 >> 7) as u32 % 7 * (i as u32 / 50 % 9) } else { NONE };
        let of: Vec<u32> = (0..200_000).map(tile).collect();
        let (mut o, mut last) = (Out::new(dir, "ways"), 0);
        runs(&mut o, 0, &of[..100_000], &mut last); runs(&mut o, 100_000, &of[100_000..], &mut last);
        o.done();
        let w = Store::open(dir, "ways");
        assert!(w.idx.len() > 5);
        let got: FxHashMap<u64, u32> = tiles_in(&w, 0..200_100).into_iter().collect();
        for (i, t) in of.iter().enumerate() { let g = got.get(&(i as u64)); if *t != NONE { assert_eq!(g, Some(t), "{i}") } else if i % 1000 > 970 { assert_eq!(g, None, "{i}") } }
        assert!(got.keys().all(|i| *i < 200_000));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
