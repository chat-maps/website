// SPDX-License-Identifier: AGPL-3.0-only
// What a layer's GOB is written of (layer.rs's Parts), in files: several made one, and the GOB written, without holding them (#1578).
// A week's edits to the planet are some 5 GB, and seven times that as maps.
//   OUT.parts     each kind's (KINDS), in order of their ids, as since.rs's `each` puts them: how many; of each its id's gap from the
//                 last's, 1, and it. In zstd frames of about FRAME bytes, each of whole records.
//   OUT.parts.at  of each kind: how many, its frames; of each frame: the id before its first, where it is, its size
use crate::archive::Archive;
use crate::layer::{bare, boxed, homes, seal, tile, Rel, F};
use crate::replay::{Tags, Way};
use crate::since::{get_node, get_way, members, past_node, past_rel, past_way, put_node, put_way, skip_strs};
use crate::state::{get, get_rel_of, put, put_rel};
use crate::tile::Str;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::os::unix::fs::FileExt;

const T: u32 = 60;
const LOW: u64 = (1 << T) - 1;
const FRAME: usize = 1 << 20;
/// Nodes, ways, relations; the relations written whole; what changed, and what's hidden (type << 60 | id).
const KINDS: usize = 6;
const NODES: usize = 0;
const WAYS: usize = 1;
const RELS: usize = 2;
const WHOLE: usize = 3;
/// Frames read at once; fewer of each of many files.
const AHEAD: usize = 16;
/// Features held till they're written to files by where they go, in bytes; and how many files.
const HELD: usize = 256 << 20;
const PLACES: usize = 64;

fn past(kind: usize, b: &[u8], p: &mut usize) { match kind { NODES => past_node(b, p), WAYS => past_way(b, p), RELS => past_rel(b, p), _ => {} } }
/// A frame's records: of each its id, and where it is.
fn records(kind: usize, mut id: u64, b: &[u8], mut f: impl FnMut(u64, &[u8])) {
    let mut p = 0;
    while p < b.len() { id += get(b, &mut p); p += 1; let s = p; past(kind, b, &mut p); f(id, &b[s..p]) }
}

/// A file being written: each kind's in turn.
pub struct Out { path: String, f: BufWriter<File>, at: u64, kinds: Vec<(u64, u64, Vec<[u64; 3]>)>, raw: Vec<u8>, before: u64, last: u64, held: Vec<(u64, Vec<u8>)> }
impl Out {
    pub fn new(path: &str) -> Out { Out { path: path.into(), f: BufWriter::with_capacity(1 << 20, File::create(path).unwrap()), at: 0, kinds: vec![], raw: vec![], before: 0, last: 0, held: vec![] } }
    /// How many of a kind, known at its end: as a varint of ten bytes, in a zstd frame that's stored, so that its size is always this.
    fn count(n: u64) -> Vec<u8> {
        let mut b = vec![0x28, 0xb5, 0x2f, 0xfd, 0x20, 10, 10 << 3 | 1, 0, 0];
        b.extend((0..10).map(|i| (n >> (7 * i).min(63)) as u8 & if i == 9 { 1 } else { 127 } | if i < 9 { 128 } else { 0 }));
        b
    }
    pub fn kind(&mut self) {
        self.end();
        self.kinds.push((0, self.at, vec![]));
        let b = Out::count(0);
        self.f.write_all(&b).unwrap();
        self.at += b.len() as u64;
        (self.before, self.last) = (0, 0);
    }
    pub fn add(&mut self, id: u64, body: &[u8]) { self.with(id, |o| o.extend(body)) }
    fn with(&mut self, id: u64, f: impl FnOnce(&mut Vec<u8>)) {
        put(&mut self.raw, id - self.last);
        self.raw.push(1);
        f(&mut self.raw);
        self.last = id;
        self.kinds.last_mut().unwrap().0 += 1;
        if self.raw.len() >= FRAME { self.frame() }
    }
    fn frame(&mut self) {
        if self.raw.is_empty() { return }
        self.held.push((self.before, std::mem::take(&mut self.raw)));
        self.before = self.last;
        if self.held.len() == 32 { self.pack() }
    }
    fn pack(&mut self) {
        let packed: Vec<Vec<u8>> = self.held.par_iter().map(|b| zstd::bulk::compress(&b.1, 1).unwrap()).collect();
        for ((before, _), b) in self.held.drain(..).zip(packed) {
            self.kinds.last_mut().unwrap().2.push([before, self.at, b.len() as u64]);
            self.f.write_all(&b).unwrap();
            self.at += b.len() as u64;
        }
    }
    fn end(&mut self) { self.frame(); self.pack() }
    pub fn ids(&mut self, ids: &[u64]) { self.kind(); for i in ids { self.add(*i, &[]) } }
    pub fn rels(&mut self, Rels { rels, whole }: &Rels) {
        self.kind();
        for (i, r) in by_id(rels) { self.add(i, r) }
        self.ids(&sorted(whole.iter().copied()));
    }
    pub fn nodes(&mut self, v: &FxHashMap<u64, ((i32, i32), Tags)>) { self.kind(); for (i, v) in by_id(v) { self.with(i, |o| put_node(o, v)) } }
    pub fn ways(&mut self, v: &FxHashMap<u64, Way>) { self.kind(); for (i, v) in by_id(v) { self.with(i, |o| put_way(o, v)) } }
    pub fn done(mut self) {
        self.end();
        assert_eq!(self.kinds.len(), KINDS);
        self.f.flush().unwrap();
        let mut b: Vec<u8> = vec![];
        for (n, at, frames) in &self.kinds {
            self.f.get_ref().write_all_at(&Out::count(*n), *at).unwrap();
            for v in [*n, frames.len() as u64].iter().chain(frames.iter().flatten()) { b.extend(v.to_le_bytes()) }
        }
        std::fs::write(format!("{}.at", self.path), b).unwrap();
    }
}
pub fn sorted(ids: impl Iterator<Item = u64>) -> Vec<u64> { let mut v: Vec<u64> = ids.collect(); v.par_sort_unstable(); v.dedup(); v }
fn by_id<V>(m: &FxHashMap<u64, V>) -> Vec<(u64, &V)> { let mut v: Vec<(u64, &V)> = m.iter().map(|(i, v)| (*i, v)).collect(); v.sort_unstable_by_key(|v| v.0); v }

/// One that's there.
pub struct In { f: File, kinds: Vec<(u64, Vec<[u64; 3]>)> }
impl In {
    pub fn open(path: &str) -> In {
        // (One from before they had frames: written again, once.)
        if !std::path::Path::new(&format!("{path}.at")).exists() {
            let b = zstd::decode_all(File::open(path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap();
            let (mut o, mut p) = (Out::new(&format!("{path}.new")), 0);
            for k in 0..KINDS { o.kind(); let mut id = 0; for _ in 0..get(&b, &mut p) { id += get(&b, &mut p); p += 1; let s = p; past(k, &b, &mut p); o.add(id, &b[s..p]) } }
            assert_eq!(p, b.len(), "{path}");
            o.done();
            std::fs::rename(format!("{path}.new"), path).unwrap();
            std::fs::rename(format!("{path}.new.at"), format!("{path}.at")).unwrap();
        }
        let b: Vec<u64> = ids_in(&format!("{path}.at"));
        let mut b = b.into_iter();
        let mut next = || b.next().unwrap();
        let kinds = (0..KINDS).map(|_| { let (n, frames) = (next(), next()); (n, (0..frames).map(|_| [next(), next(), next()]).collect()) }).collect();
        In { f: File::open(path).unwrap(), kinds }
    }
    fn frame(&self, [_, at, n]: [u64; 3]) -> Vec<u8> { let mut b = vec![0; n as usize]; self.f.read_exact_at(&mut b, at).unwrap(); zstd::decode_all(&b[..]).unwrap() }
    /// Each frame of a kind, some at a time: what `f` makes of it (from the id before it, and its bytes), in order.
    fn each<A: Send>(&self, kind: usize, f: impl Fn(u64, &[u8]) -> A + Sync, mut g: impl FnMut(A)) {
        for c in self.kinds[kind].1.chunks(AHEAD) { for a in c.par_iter().map(|e| f(e[0], &self.frame(*e))).collect::<Vec<_>>() { g(a) } }
    }
    pub fn ids(&self, kind: usize) -> Vec<u64> { let mut v = vec![]; self.each(kind, |id, b| { let mut v = vec![]; records(kind, id, b, |i, _| v.push(i)); v }, |mut a| v.append(&mut a)); v }
    pub fn rels(&self) -> Rels {
        let mut rels = FxHashMap::default();
        self.each(RELS, |id, b| { let mut v = vec![]; records(RELS, id, b, |i, r| v.push((i, r.into()))); v }, |v| rels.extend(v));
        Rels { rels, whole: self.ids(WHOLE).into_iter().collect() }
    }
    /// Those of a kind among these ids (in order), to `out`.
    fn some(&self, kind: usize, ids: &[u64], out: &mut Out) {
        let all = &self.kinds[kind].1;
        // (Of each frame that may have any.)
        let of: Vec<(usize, &[u64])> = all.iter().enumerate().filter_map(|(i, e)| {
            let from = ids.partition_point(|k| *k <= e[0] && i > 0);
            let to = all.get(i + 1).map_or(ids.len(), |n| ids.partition_point(|k| *k <= n[0]));
            (from < to).then(|| (i, &ids[from..to]))
        }).collect();
        for c in of.chunks(AHEAD) {
            for got in c.par_iter().map(|(i, ids)| {
                let (mut v, mut ids) = (vec![], ids.iter().peekable());
                records(kind, all[*i][0], &self.frame(all[*i]), |id, b| { while ids.next_if(|k| **k < id).is_some() {} if ids.next_if(|k| **k == id).is_some() { v.push((id, b.to_vec())) } });
                v
            }).collect::<Vec<_>>() { for (id, b) in got { out.add(id, &b) } }
        }
    }
}
/// A kind's of a file, one after another.
struct Row<'a> { of: &'a In, kind: usize, next: usize, ahead: usize, frames: std::collections::VecDeque<(u64, Vec<u8>)>, p: usize, id: u64, at: (usize, usize), more: bool }
impl<'a> Row<'a> {
    fn new(of: &'a In, kind: usize, ahead: usize) -> Row<'a> { let mut r = Row { of, kind, next: 0, ahead, frames: Default::default(), p: 0, id: 0, at: (0, 0), more: true }; r.step(); r }
    fn step(&mut self) {
        if self.frames.front().is_some_and(|f| self.p == f.1.len()) { self.frames.pop_front(); self.p = 0; if let Some(f) = self.frames.front() { self.id = f.0 } }
        if self.frames.is_empty() {
            let all = &self.of.kinds[self.kind].1;
            let c = &all[self.next..(self.next + self.ahead).min(all.len())];
            self.next += c.len();
            self.frames = c.par_iter().map(|e| (e[0], self.of.frame(*e))).collect::<Vec<_>>().into();
            match self.frames.front() { Some(f) => self.id = f.0, None => { self.more = false; return } }
        }
        let b = &self.frames[0].1;
        self.id += get(b, &mut self.p);
        self.p += 1;
        let s = self.p;
        past(self.kind, b, &mut self.p);
        self.at = (s, self.p);
    }
    fn body(&self) -> &[u8] { &self.frames[0].1[self.at.0..self.at.1] }
}
/// A kind's of several files, in order: of each id, which has it `pick`s one (of these, in order), or none.
fn merged(of: &[In], kind: usize, out: &mut Out, mut pick: impl FnMut(u64, &[usize]) -> Option<usize>) {
    let mut rows: Vec<Row> = of.iter().map(|f| Row::new(f, kind, (64 / of.len().max(1)).clamp(2, AHEAD))).collect();
    let mut has = vec![];
    out.kind();
    while let Some(id) = rows.iter().filter(|r| r.more).map(|r| r.id).min() {
        has.clear();
        has.extend(rows.iter().enumerate().filter(|(_, r)| r.more && r.id == id).map(|r| r.0));
        if let Some(i) = pick(id, &has) { out.add(id, rows[i].body()) }
        for i in &has { rows[*i].step() }
    }
}

/// Ids in a file, in order.
pub fn ids_in(f: &str) -> Vec<u64> { std::fs::read(f).unwrap_or_else(|e| panic!("{f}: {e}")).chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect() }
/// Whether it has each of some ids, asked in order.
struct Ids { v: Vec<u64>, i: usize }
impl Ids {
    fn of(v: Vec<u64>) -> Ids { Ids { v, i: 0 } }
    fn has(&mut self, k: u64) -> bool { while self.i < self.v.len() && self.v[self.i] < k { self.i += 1 } self.v.get(self.i) == Some(&k) }
}
fn has(v: &[u64], k: u64) -> bool { v.binary_search(&k).is_ok() }
/// Those of its relations, of a list in order.
fn of_rels(v: &[u64]) -> &[u64] { &v[v.partition_point(|k| k >> T < 2)..] }

/// The relations: each as it is now, its members all, here or not; and which are written whole. (As the file has them: a day's are of
/// twenty million members.)
#[derive(Default)]
pub struct Rels { pub rels: FxHashMap<u64, Box<[u8]>>, pub whole: FxHashSet<u64> }
/// A relation's members.
fn members_of(b: &[u8]) -> impl Iterator<Item = u64> + '_ {
    let mut p = 0;
    (0..members(b, &mut p)).map(move |_| { let k = get(b, &mut p); skip_strs(b, &mut p, 1); (k & 3) << T | k >> 2 })
}
impl Rels {
    pub fn of(rels: FxHashMap<u64, Rel>, whole: FxHashSet<u64>) -> Rels { Rels { rels: rels.into_iter().map(|(i, r)| { let mut o = vec![]; put_rel(&mut o, &r); (i, o.into()) }).collect(), whole } }
    /// Those among these ids, and what those are of, and so on down: all that is left. What they're of (type << 60 | id), with the ids.
    pub fn just(&mut self, keep: impl Iterator<Item = u64>) -> FxHashSet<u64> {
        let mut next: Vec<u64> = keep.filter(|k| k >> T == 2).collect();
        let mut has: FxHashSet<u64> = next.iter().copied().collect();
        while let Some(k) = next.pop() { if k >> T == 2 { if let Some(r) = self.rels.get(&(k & LOW)) { next.extend(members_of(r).filter(|m| has.insert(*m))) } } }
        self.rels.retain(|i, _| has.contains(&(2 << T | i)));
        self.whole.retain(|i| has.contains(&(2 << T | i)));
        has
    }
}

/// Layers made one, each over those before it: OUT.gob, and OUT.gob.was, what they replace (as it was before the first that did).
pub fn join(g: &Archive, out: &str, of: &[String]) {
    let p = crate::Phase::start("the layers joined");
    let path = format!("{out}.parts");
    let (rels, only, hide) = joined(&path, of);
    write(&path, rels, &only, &hide, g, out);
    drop((only, hide));
    p.done();
    let p = crate::Phase::start("what they replace joined");
    let path = format!("{out}.was.parts");
    let (rels, only) = replaced(&path, of);
    write(&path, rels, &only, &[], g, &format!("{out}.was"));
    p.done();
}
fn lists(of: &[String], x: &str) -> Vec<Vec<u64>> { of.par_iter().map(|f| ids_in(&format!("{f}.{x}"))).collect() }
/// Layers' .parts made one; its relations, what changed, and what's hidden.
pub fn joined(path: &str, of: &[String]) -> (Rels, Vec<u64>, Vec<u64>) {
    let (mut hide, only) = (lists(of, "hide"), lists(of, "only"));
    let files: Vec<In> = of.iter().map(|f| In::open(&format!("{f}.parts"))).collect();
    let mut o = Out::new(path);
    // (The last that has it; but one that hides it after that, and hasn't it: it's gone.)
    {
        let mut hides: Vec<Ids> = hide.iter_mut().map(|v| Ids::of(std::mem::take(v))).collect();
        for kind in [NODES, WAYS] { merged(&files, kind, &mut o, |id, has| { let (k, last) = ((kind as u64) << T | id, *has.last().unwrap()); (!hides[last + 1..].iter_mut().any(|h| h.has(k))).then_some(last) }) }
        for (v, h) in hide.iter_mut().zip(hides) { *v = h.v }
    }
    let mut all = Rels::default();
    for (f, h) in files.iter().zip(&hide) {
        for k in of_rels(h) { all.rels.remove(&(k & LOW)); all.whole.remove(&(k & LOW)); }
        let b = f.rels();
        all.rels.extend(b.rels);
        all.whole.extend(b.whole);
    }
    o.rels(&all);
    let now = { let mut v: Vec<u64> = vec![]; for (o, h) in only.iter().zip(&hide) { v.retain({ let mut h = h.iter().peekable(); move |k| { while h.next_if(|i| *i < k).is_some() {} h.peek() != Some(&k) } }); v.extend(o); v.par_sort_unstable(); v.dedup() } v };
    o.ids(&now);
    let hidden = sorted(hide.iter().flatten().copied());
    o.ids(&hidden);
    o.done();
    (all, now, hidden)
}
/// The same of what they replace; and what of it is that.
pub fn replaced(path: &str, of: &[String]) -> (Rels, Vec<u64>) {
    // (Of each, those none before it hides or has: new ones too, which aren't what a build before it has.)
    let mut keep: Vec<Vec<u64>> = lists(of, "was.only");
    {
        let mut hides: Vec<(Ids, Ids)> = lists(of, "hide").into_iter().zip(lists(of, "only")).map(|(h, o)| (Ids::of(h), Ids::of(o))).collect();
        for (i, v) in keep.iter_mut().enumerate() { for h in &mut hides[..i] { (h.0.i, h.1.i) = (0, 0); v.retain(|k| !h.0.has(*k) && !h.1.has(*k)) } }
    }
    let files: Vec<In> = of.iter().map(|f| In::open(&format!("{f}.was.parts"))).collect();
    let (mut all, mut with) = (Rels::default(), vec![]);
    for (f, keep) in files.iter().zip(&keep) {
        let mut b = f.rels();
        with.push(b.just(keep.iter().copied()));
        for (i, r) in b.rels { all.rels.entry(i).or_insert(r); }
        all.whole.extend(b.whole);
    }
    let mut o = Out::new(path);
    {
        let mut keeps: Vec<Ids> = keep.iter_mut().map(|v| Ids::of(std::mem::take(v))).collect();
        for kind in [NODES, WAYS] { merged(&files, kind, &mut o, |id, has| { let k = (kind as u64) << T | id; has.iter().copied().find(|&i| keeps[i].has(k) || with[i].contains(&k)) }) }
        for (v, h) in keep.iter_mut().zip(keeps) { *v = h.v }
    }
    drop(with);
    o.rels(&all);
    let now = sorted(keep.into_iter().flatten());
    o.ids(&now);
    o.ids(&[]);
    o.done();
    (all, now)
}

/// What a layer replaces of the build, and of each of the layers it's over (layer.rs's `over`): of what one has, those hidden first
/// by the layer asked of, and what those that are relations are of.
pub fn over(g: &Archive, out: &str, under: &[String]) {
    let p = crate::Phase::start("what's under it");
    let mut left = ids_in(&format!("{out}.hide"));
    let once = |from: &str, only: Vec<u64>, left: &[u64], to: String| {
        let path = format!("{to}.parts");
        let (rels, keep) = taken(from, only, left, &path);
        write(&path, rels, &keep, &[], g, &to);
        for p in [path.clone(), format!("{path}.at")] { std::fs::remove_file(p).unwrap() }
    };
    for (i, f) in under.iter().enumerate().rev() {
        let only = ids_in(&format!("{f}.only"));
        once(&format!("{f}.parts"), only.clone(), &left, format!("{out}.old.{}", i + 1));
        // (What it hides or has: new ones too, which aren't what a build before it has.)
        let (mut h, mut o) = (Ids::of(ids_in(&format!("{f}.hide"))), Ids::of(only));
        left.retain(|k| !h.has(*k) & !o.has(*k));
    }
    let was = format!("{out}.was");
    once(&format!("{was}.parts"), ids_in(&format!("{was}.only")), &left, format!("{out}.old"));
    p.done();
}

/// Of a .parts, what of these it changed, and what those that are relations are of, as another; its relations, and what changed.
pub fn taken(from: &str, only: Vec<u64>, these: &[u64], path: &str) -> (Rels, Vec<u64>) {
    let f = In::open(from);
    let keep: Vec<u64> = { let mut l = Ids::of(these.to_vec()); only.into_iter().filter(|k| l.has(*k)).collect() };
    let mut rels = f.rels();
    let want = sorted(rels.just(keep.iter().copied()).into_iter().chain(keep.iter().copied()));
    let mut o = Out::new(path);
    for kind in [NODES, WAYS] {
        o.kind();
        let ids: Vec<u64> = want.iter().filter(|k| *k >> T == kind as u64).map(|k| k & LOW).collect();
        f.some(kind, &ids, &mut o);
    }
    o.rels(&rels);
    o.ids(&keep);
    o.ids(&[]);
    o.done();
    (rels, keep)
}

/// A node or way that's in a relation: its box, its place, whether it's a way with no tags.
struct Member { bx: [i64; 4], at: (u32, u32), plain: bool, parents: Vec<u64> }
/// Features by where their tiles are in the GOB: held, and in files once there are many.
struct Spool { path: String, held: Vec<Vec<u8>>, bytes: usize, files: FxHashSet<usize> }
impl Spool {
    fn add(&mut self, place: usize, tip: u32, key: u64, body: &[u8]) {
        let h = &mut self.held[place];
        h.extend(tip.to_le_bytes()); h.extend(key.to_le_bytes()); h.extend((body.len() as u32).to_le_bytes()); h.extend(body);
        self.bytes += 16 + body.len();
        if self.bytes > HELD {
            for (i, h) in self.held.iter_mut().enumerate().filter(|h| !h.1.is_empty()) {
                let f = if self.files.insert(i) { File::create(format!("{}.{i}", self.path)) } else { File::options().append(true).open(format!("{}.{i}", self.path)) };
                f.unwrap().write_all(h).unwrap();
                *h = vec![];
            }
            self.bytes = 0;
        }
    }
    /// All of a place's, which are let go.
    fn take(&mut self, place: usize) -> Vec<u8> {
        let h = std::mem::take(&mut self.held[place]);
        if !self.files.remove(&place) { return h }
        let p = format!("{}.{place}", self.path);
        let mut b = std::fs::read(&p).unwrap();
        std::fs::remove_file(&p).unwrap();
        b.extend(h);
        b
    }
}
/// The GOB of a .parts: OUT.gob, and its .only and .hide. (What it has of relations, what changed, and what's hidden, held.)
pub fn write(path: &str, rest: Rels, only: &[u64], hide: &[u64], g: &Archive, out: &str) {
    let Rels { rels, whole: mut seen } = rest;
    let home = homes(g);
    let order: FxHashMap<u32, usize> = g.order.iter().enumerate().map(|(i, t)| (*t, i)).collect();
    let place = |tip: u32| *order.get(&tip).unwrap_or_else(|| panic!("tiles not in the catalog: {tip}")) * PLACES / g.order.len();
    // (Most of the relations' nodes and ways aren't here.)
    let wanted = { let mut v: Vec<u64> = vec![]; for r in rels.values() { v.extend(members_of(r).filter(|m| m >> T < 2)); if v.len() == v.capacity() { v.par_sort_unstable(); v.dedup(); } } v.par_sort_unstable(); v.dedup(); v };
    let mut members: FxHashMap<u64, Member> = FxHashMap::default();
    let none = |b: [i64; 4]| if b[0] > b[2] { [0; 4] } else { b };

    // Nodes and ways, each to the smallest tile that holds it, in order.
    let from = In::open(path);
    let mut count: FxHashMap<u32, u32> = FxHashMap::default();
    let mut spool = Spool { path: format!("{out}.spool"), held: vec![vec![]; PLACES], bytes: 0, files: Default::default() };
    let mut n = 0;
    for kind in [NODES, WAYS] {
        from.each(kind, |id, b| {
            let mut v = vec![];
            records(kind, id, b, |id, r| {
                let key = (kind as u64) << T | id;
                let (bx, plain) = if kind == NODES { (boxed(&[get_node(r, &mut 0).0]), false) } else { let w = get_way(r, &mut 0); (boxed(&w.pts), bare(&w)) };
                v.push((key, home(&none(bx)), has(&wanted, key).then_some((bx, plain)), r.to_vec()));
            });
            v
        }, |v| for (key, tip, member, r) in v {
            let i = count.entry(tip).or_default();
            if let Some((bx, plain)) = member { members.insert(key, Member { bx, at: (tip, *i), plain, parents: vec![] }); }
            *i += 1;
            n += 1;
            spool.add(place(tip), tip, key, &r);
        });
    }
    drop(wanted);

    // (Parents: of the changed ones, and of untagged ways, which are theirs to share. One not here already: with those of its members
    // that are, as a line, which any of an area's ways are.)
    let line = |g: &Tags, area: bool| if area { g.iter().map(|(k, v)| (k.clone(), if &**k == "type" { Str::from("route") } else { v.clone() })).collect() } else { g.clone() };
    let mut lines: FxHashSet<u64> = FxHashSet::default();
    for (i, r) in &rels {
        let mut is = false;
        for m in members_of(r) {
            if has(only, m) { if m >> T < 2 { if let Some(f) = members.get_mut(&m) { f.parents.push(2 << T | i); is = true } } else { is = true } }
            else if members.get(&m).is_some_and(|f| f.plain) { is = true }
        }
        if is && seen.insert(*i) { lines.insert(*i); }
    }
    // (Members that aren't here, a cut's or too far down: so its box is at least what it was.)
    let here = |k: u64| if k >> T < 2 { members.contains_key(&k) } else { seen.contains(&(k & LOW)) };
    let mut fs: FxHashMap<u64, F> = seen.iter().map(|i| {
        let all = members_of(&rels[i]).count();
        let (ms, tags, area, bx) = get_rel_of(&rels[i], &mut 0, here);
        let (key, as_line) = (2 << T | i, lines.contains(i));
        (key, F { key, tags: if as_line { line(&tags, area) } else { tags }, area: area && !as_line, bx: bx.filter(|_| ms.len() < all).unwrap_or([i64::MAX, i64::MAX, i64::MIN, i64::MIN]), pts: vec![], nodes: vec![], members: ms, parents: vec![] })
    }).collect();
    for i in &seen { for m in members_of(&rels[i]) { if m >> T == 2 && has(only, m) { if let Some(f) = fs.get_mut(&m) { f.parents.push(2 << T | i) } } } }
    for f in fs.values_mut() { f.parents.sort(); f.parents.dedup(); }
    for m in members.values_mut() { m.parents.sort(); m.parents.dedup(); }
    // (Relations' boxes: their members', and so on down.)
    for _ in 0..8 {
        let bx = |k: &u64| if k >> T < 2 { members[k].bx } else { fs[k].bx };
        let next: Vec<(u64, [i64; 4])> = fs.values().filter(|f| !f.members.is_empty()).map(|f| (f.key, f.members.iter().map(|m| bx(&m.0)).filter(|b| b[0] <= b[2]).fold(f.bx, |a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]))).collect();
        let mut same = true;
        for (k, b) in next { let f = fs.get_mut(&k).unwrap(); if f.bx != b { f.bx = b; same = false } }
        if same { break }
    }
    drop(rels);
    let mut at: FxHashMap<u64, (u32, u32)> = members.iter().map(|(k, m)| (*k, m.at)).collect();
    let mut lines: FxHashMap<u32, Vec<F>> = FxHashMap::default();
    let mut fs: Vec<F> = fs.into_values().collect();
    fs.sort_unstable_by_key(|f| f.key);
    n += fs.len();
    for mut f in fs {
        f.bx = none(f.bx);
        let tip = home(&f.bx);
        place(tip);
        let i = count.entry(tip).or_default();
        at.insert(f.key, (tip, *i));
        *i += 1;
        lines.entry(tip).or_default().push(f);
    }

    // The tiles, in the GOB's order, those of a place at a time; then its head, which has their sizes.
    let global: FxHashMap<&str, u64> = g.meta.strings.iter().enumerate().map(|(i, s)| (s.as_str(), i as u64)).collect();
    let all = g.header.tile_count as usize;
    let mut head = vec![0u8; 64 + 8 * all + 4 + g.header.metadata_chunk_size as usize];
    g.file.read_exact_at(&mut head, 0).unwrap();
    let mut f = BufWriter::new(File::create(out).unwrap());
    f.write_all(&head).unwrap();
    let mut size = vec![0u32; g.order.len()];
    let mut by_place: Vec<Vec<u32>> = vec![vec![]; PLACES];
    for t in count.keys() { by_place[place(*t)].push(*t) }
    for (i, mut tips) in by_place.into_iter().enumerate() {
        tips.sort_unstable_by_key(|t| order[t]);
        let b = spool.take(i);
        let (mut of, mut p): (FxHashMap<u32, Vec<(u64, &[u8])>>, usize) = (FxHashMap::default(), 0);
        while p < b.len() {
            let n = u32::from_le_bytes(b[p + 12..p + 16].try_into().unwrap()) as usize;
            of.entry(u32::from_le_bytes(b[p..p + 4].try_into().unwrap())).or_default().push((u64::from_le_bytes(b[p + 4..p + 12].try_into().unwrap()), &b[p + 16..p + 16 + n]));
            p += 16 + n;
        }
        let made: Vec<Vec<u8>> = tips.par_iter().map(|t| {
            let its: Vec<F> = of.get(t).map_or(&[][..], |v| v).iter().map(|(key, r)| {
                let parents = members.get(key).map_or(vec![], |m| m.parents.clone());
                if key >> T == 0 { let (p, tags) = get_node(r, &mut 0); return F { key: *key, tags, area: false, bx: [0; 4], pts: vec![p], nodes: vec![], members: vec![], parents } }
                let mut w = get_way(r, &mut 0);
                if w.area { w.pts.pop(); w.nodes.pop(); }
                F { key: *key, tags: w.tags, area: w.area, bx: [0; 4], pts: w.pts, nodes: w.nodes, members: vec![], parents }
            }).collect();
            let v: Vec<&F> = its.iter().chain(lines.get(t).map_or(&[][..], |v| v)).collect();
            let b = g.info[t].bounds;
            seal(&tile(&v, &at, &global, (b.min_x, b.min_y)))
        }).collect();
        for (t, b) in tips.iter().zip(made) { f.write_all(&b).unwrap(); size[order[t]] = b.len() as u32; }
    }
    for (i, n) in size.iter().enumerate() { head[68 + 8 * i..72 + 8 * i].copy_from_slice(&n.to_le_bytes()) }
    let crc = crc32c::crc32c(&head[..64 + 8 * all]); head[64 + 8 * all..68 + 8 * all].copy_from_slice(&crc.to_le_bytes());
    f.flush().unwrap();
    f.get_ref().write_all_at(&head, 0).unwrap();
    for (name, v) in [("only", only), ("hide", hide)] { std::fs::write(format!("{out}.{name}"), v.iter().flat_map(|k| k.to_le_bytes()).collect::<Vec<u8>>()).unwrap() }
    // (As furfle-sql reads it, latest.rs's Hide.)
    let (mut o, mut last) = (vec![], 0);
    for k in hide { put(&mut o, k - last); last = *k }
    std::fs::write(format!("{out}.hide.bin"), zstd::bulk::compress(&o, 19).unwrap()).unwrap();
    println!("{n} features, {} of them changed, in {} tiles: {} bytes", only.len(), count.len(), std::fs::metadata(out).unwrap().len());
}
