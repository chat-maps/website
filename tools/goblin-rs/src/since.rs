// SPDX-License-Identifier: AGPL-3.0-only
// What's been edited since a GOB, up to the last layer made (#640): so that the next layer is of the newest diffs alone.
//   goblin-rs layer OLD OSC_DIR OUT.gob SINCE    (layer.rs: SINCE, a folder, has these; the run adds its own diffs')
// To layer.rs the GOB with these over it is as a GOB made just then would be: Old. A file for each run, zstd'd, the later's
// over the earlier's: each node, way and relation edited, as it then was; a way's with where its nodes are.
// A month's are too many to hold (#1551): all but the newest are also in SINCE.packed (or PACKED, a folder: looked in here and
// there, it's slow on a disk that spins), made of the files, and again when enough
// more have come. In it, each a store as a GOB's state has (state.rs), and NAME.has (Has), which of them it may have:
//   nodes, ways  by id: as in the files; nothing, if it's gone
//   on           of a node: the ways that had it when they were packed (so each is asked whether it still does)
//   rels         a file as SINCE's, of relations alone: they're few, and held
//   of           how many of the files it's of, and the last one's name and size
use crate::archive::Archive;
use crate::layer::{Parts, Pos, Rel};
use crate::replay::{Tags, Way};
use crate::state::{get, get_rel, get_tags, get_ups, put, put_rel, put_tags, uz, zz, Base, Out, Store};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};

const T: u32 = 60;
/// One run's, to be written. (None: it's gone.)
#[derive(Default)]
pub struct Since { pub nodes: FxHashMap<u64, Option<((i32, i32), Tags)>>, pub ways: FxHashMap<u64, Option<Way>>, pub rels: FxHashMap<u64, Option<Rel>> }
impl Since {
    fn files(dir: &str) -> Vec<std::path::PathBuf> {
        let mut v: Vec<_> = std::fs::read_dir(dir).into_iter().flatten().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|e| e == "since")).collect();
        v.sort();
        v
    }
    /// One more file of the folder's. (Whole or not at all: it's given its name last.)
    pub fn add_to(&self, dir: &str) {
        std::fs::create_dir_all(dir).unwrap();
        let n = Since::files(dir).last().map_or(0, |p| p.file_stem().unwrap().to_str().unwrap().parse::<u64>().unwrap() + 1);
        std::fs::write(format!("{dir}/tmp"), zstd::bulk::compress(&self.bytes(), 3).unwrap()).unwrap();
        std::fs::rename(format!("{dir}/tmp"), format!("{dir}/{n:08}.since")).unwrap();
    }
    fn bytes(&self) -> Vec<u8> {
        let mut o = vec![];
        each(&mut o, self.nodes.iter().map(|(i, v)| (*i, v.as_ref())), put_node);
        each(&mut o, self.ways.iter().map(|(i, v)| (*i, v.as_ref())), put_way);
        each(&mut o, self.rels.iter().map(|(i, v)| (*i, v.as_ref())), put_rel);
        o
    }
}
/// These, by their ids: how many, then of each its id's gap from the last's, whether there's one, and it.
pub fn each<'a, V: 'a>(o: &mut Vec<u8>, of: impl Iterator<Item = (u64, Option<&'a V>)>, f: impl Fn(&mut Vec<u8>, &V)) {
    let mut of: Vec<(u64, Option<&V>)> = of.collect();
    of.sort_unstable_by_key(|v| v.0);
    put(o, of.len() as u64);
    let mut last = 0;
    for (i, v) in of { put(o, i - last); last = i; o.push(v.is_some() as u8); if let Some(v) = v { f(o, v) } }
}
#[cfg(test)]
pub fn read<V>(b: &[u8], p: &mut usize, f: impl Fn(&[u8], &mut usize) -> V) -> FxHashMap<u64, Option<V>> {
    let mut id = 0;
    (0..get(b, p)).map(|_| { id += get(b, p); *p += 1; (id, (b[*p - 1] == 1).then(|| f(b, p))) }).collect()
}
pub fn put_node(o: &mut Vec<u8>, (p, g): &((i32, i32), Tags)) { put(o, zz(p.0 as i64)); put(o, zz(p.1 as i64)); put_tags(o, g) }
pub fn get_node(b: &[u8], p: &mut usize) -> ((i32, i32), Tags) { ((uz(get(b, p)) as i32, uz(get(b, p)) as i32), get_tags(b, p)) }
pub fn put_way(o: &mut Vec<u8>, w: &Way) {
    put(o, (w.nodes.len() as u64) << 1 | w.area as u64);
    let mut l = (0, 0, 0);
    for (n, p) in w.nodes.iter().zip(&w.pts) { let v = (*n as i64, p.0 as i64, p.1 as i64); put(o, zz(v.0 - l.0)); put(o, zz(v.1 - l.1)); put(o, zz(v.2 - l.2)); l = v }
    put_tags(o, &w.tags);
}
pub fn get_way(b: &[u8], p: &mut usize) -> Way {
    let h = get(b, p);
    let (mut l, mut w) = ((0, 0, 0), Way { nodes: vec![], pts: vec![], tags: vec![], area: h & 1 == 1 });
    for _ in 0..h >> 1 { l.0 += uz(get(b, p)); l.1 += uz(get(b, p)); l.2 += uz(get(b, p)); w.nodes.push(l.0 as u64); w.pts.push((l.1 as i32, l.2 as i32)) }
    w.tags = get_tags(b, p);
    w
}

/// Past so many numbers, and past tags.
fn skip(b: &[u8], p: &mut usize, n: u64) { for _ in 0..n { while b[*p] > 127 { *p += 1 } *p += 1 } }
pub fn skip_strs(b: &[u8], p: &mut usize, n: u64) { for _ in 0..n { let l = get(b, p) as usize; *p += l } }
fn skip_tags(b: &[u8], p: &mut usize) { let n = get(b, p); skip_strs(b, p, 2 * n) }
/// Of a relation, past what's before its members: how many those are.
pub fn members(b: &[u8], p: &mut usize) -> u64 { let h = get(b, p); if h & 2 != 0 { skip(b, p, 4) } h >> 2 }

pub fn past_node(b: &[u8], p: &mut usize) { skip(b, p, 2); skip_tags(b, p) }
pub fn past_way(b: &[u8], p: &mut usize) { let n = get(b, p) >> 1; skip(b, p, 3 * n); skip_tags(b, p) }
pub fn past_rel(b: &[u8], p: &mut usize) { for _ in 0..members(b, p) { skip(b, p, 1); skip_strs(b, p, 1) } skip_tags(b, p) }
fn get_place(b: &[u8], p: &mut usize) -> (i32, i32) { (uz(get(b, p)) as i32, uz(get(b, p)) as i32) }
/// A way's nodes.
fn nodes_of(b: &[u8], p: &mut usize) -> Vec<u64> { let (n, mut id) = (get(b, p) >> 1, 0); (0..n).map(|_| { id += uz(get(b, p)); skip(b, p, 2); id as u64 }).collect() }

/// Some files, the later over the earlier, held: as the files have them, and where in them each is.
#[derive(Default)]
struct Files { files: Vec<Vec<u8>>, nodes: At, ways: At, rels: At }
/// id -> file << 40 | where in it; or GONE.
type At = FxHashMap<u64, u64>;
const GONE: u64 = u64::MAX;
impl Files {
    fn open(files: &[std::path::PathBuf]) -> Files {
        let read: Vec<(Vec<u8>, [Vec<(u64, u64)>; 3])> = files.par_iter().map(|p| {
            let mut b = zstd::decode_all(std::fs::File::open(p).unwrap()).unwrap();
            b.shrink_to_fit();
            let p = &mut 0;
            let at = [Files::list(&b, p, past_node), Files::list(&b, p, past_way), Files::list(&b, p, past_rel)];
            assert_eq!(*p, b.len(), "edits since");
            (b, at)
        }).collect();
        let map = |k: usize| {
            let mut m = At::default();
            m.reserve(read.iter().map(|f| f.1[k].len()).max().unwrap_or(0));
            for (f, (_, at)) in read.iter().enumerate() { m.extend(at[k].iter().map(|&(i, o)| (i, if o == GONE { GONE } else { (f as u64) << 40 | o }))) }
            m
        };
        let (nodes, (ways, rels)) = rayon::join(|| map(0), || rayon::join(|| map(1), || map(2)));
        Files { files: read.into_iter().map(|f| f.0).collect(), nodes, ways, rels }
    }
    /// Where each of a kind is in a file, as `each` put them.
    fn list(b: &[u8], p: &mut usize, past: impl Fn(&[u8], &mut usize)) -> Vec<(u64, u64)> {
        let mut id = 0;
        (0..get(b, p)).map(|_| { id += get(b, p); *p += 1; if b[*p - 1] == 1 { let o = *p as u64; past(b, p); (id, o) } else { (id, GONE) } }).collect()
    }
    fn at(&self, o: u64) -> Option<(&[u8], usize)> { (o != GONE).then(|| (&self.files[(o >> 40) as usize][..], (o & ((1 << 40) - 1)) as usize)) }
    /// All of a kind in order: each as the files have it, or nothing if it's gone.
    fn sorted(&self, of: &At, past: impl Fn(&[u8], &mut usize)) -> Vec<(u64, &[u8])> {
        let mut v: Vec<(u64, &[u8])> = of.iter().map(|(&i, &o)| (i, self.at(o).map_or(&[][..], |(b, p)| { let mut e = p; past(b, &mut e); &b[p..e] }))).collect();
        v.par_sort_unstable_by_key(|v| v.0);
        v
    }
}

/// Which ids a store may have, held: of those it hasn't, it says so of all but about one in a hundred. (Ten bits of each, all in the
/// same 64 bytes.)
struct Has(Vec<[u64; 8]>);
impl Has {
    fn of(n: usize) -> Has { Has(vec![[0; 8]; (n * 10).div_ceil(512).max(1)]) }
    fn at(&self, id: u64) -> (usize, [(usize, u64); 6]) {
        let mut h = (id ^ id >> 32).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h = (h ^ h >> 29).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        h ^= h >> 32;
        let low = h.wrapping_mul(0x94d0_49bb_1331_11eb);
        (((h as u128 * self.0.len() as u128) >> 64) as usize, std::array::from_fn(|k| { let b = low >> (10 + 9 * k) & 511; ((b >> 6) as usize, 1 << (b & 63)) }))
    }
    fn add(&mut self, id: u64) { let (i, bits) = self.at(id); for (w, b) in bits { self.0[i][w] |= b } }
    fn may(&self, id: u64) -> bool { let (i, bits) = self.at(id); bits.iter().all(|(w, b)| self.0[i][*w] & b != 0) }
    fn save(&self, path: &str) { std::fs::write(path, self.0.iter().flatten().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap() }
    fn open(path: &str) -> Has { Has(std::fs::read(path).unwrap_or_else(|e| panic!("{path}: {e}")).chunks_exact(64).map(|c| std::array::from_fn(|i| u64::from_le_bytes(c[8 * i..8 * i + 8].try_into().unwrap()))).collect()) }
}

/// A store of edits, and which it may have.
struct Kept { of: Store, has: Has, n: usize }
impl Kept {
    fn open(dir: &str, name: &'static str, n: usize) -> Kept { Kept { of: Store::open(dir, name), has: Has::open(&format!("{dir}/{name}.has")), n } }
    fn get<V: Send>(&self, ids: impl Iterator<Item = u64>, f: impl Fn(&[u8]) -> V + Sync) -> Vec<(u64, V)> { self.of.get(ids.filter(|i| self.has.may(*i)), f) }
    /// One of what an older one has, and of these, in order; of an id both have, `both` says what. How many.
    fn write(dir: &str, name: &str, old: Option<&Kept>, new: &[(u64, impl AsRef<[u8]>)], both: impl Fn(&[u8], &[u8]) -> Vec<u8>) -> usize {
        let (mut out, mut has, mut n, mut i) = (Out::new(dir, name), Has::of(old.map_or(0, |o| o.n) + new.len()), 0, 0);
        let mut add = |id: u64, b: &[u8]| { out.add(id, b); has.add(id); n += 1 };
        if let Some(o) = old { o.of.each(|id, b| {
            while i < new.len() && new[i].0 < id { add(new[i].0, new[i].1.as_ref()); i += 1 }
            if i < new.len() && new[i].0 == id { add(id, &both(b, new[i].1.as_ref())); i += 1 } else { add(id, b) }
        }) }
        for (id, b) in &new[i..] { add(*id, b.as_ref()) }
        out.done();
        has.save(&format!("{dir}/{name}.has"));
        n
    }
}

/// SINCE.packed.
struct Packed { nodes: Kept, ways: Kept, on: Kept, files: usize }
/// Packed again when the files it isn't of are more than this, and so many of them at a time, in bytes.
const MORE: u64 = 24 << 20;
const MOST: u64 = 128 << 20;
impl Packed {
    fn name(files: &[std::path::PathBuf]) -> String { files.last().map_or(String::new(), |p| format!("{} {}", p.file_name().unwrap().to_str().unwrap(), p.metadata().unwrap().len())) }
    /// If it's there, and is of the first of these files.
    fn open(dir: &str, files: &[std::path::PathBuf]) -> Option<Packed> {
        let of = std::fs::read_to_string(format!("{dir}/of")).ok()?;
        let (n, last) = of.split_once('\n')?;
        let n: Vec<usize> = n.split(' ').map(|n| n.parse().ok()).collect::<Option<_>>()?;
        (n.len() == 4 && n[0] <= files.len() && Packed::name(&files[..n[0]]) == last).then(|| Packed { nodes: Kept::open(dir, "nodes", n[1]), ways: Kept::open(dir, "ways", n[2]), on: Kept::open(dir, "on", n[3]), files: n[0] })
    }
    /// This, or nothing, and the next of the files, as `dir`'s: whole or not at all.
    fn more(old: Option<Packed>, dir: &str, files: &[std::path::PathBuf], n: usize) -> Packed {
        let (from, tmp) = (old.as_ref().map_or(0, |o| o.files), format!("{dir}.tmp"));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let rels = format!("{dir}/rels");
        let f = Files::open(&old.iter().map(|_| rels.clone().into()).chain(files[from..n].iter().cloned()).collect::<Vec<_>>());
        let new = |_: &[u8], b: &[u8]| b.to_vec();
        let by = f.sorted(&f.ways, past_way);
        let mut on: Vec<(u64, u64)> = by.par_iter().filter(|w| !w.1.is_empty()).flat_map_iter(|w| nodes_of(w.1, &mut 0).into_iter().map(|n| (n, w.0))).collect();
        on.par_sort_unstable();
        on.dedup();
        let put_all = |ids: &mut dyn Iterator<Item = u64>| { let (mut o, mut last) = (vec![], 0); for i in ids { put(&mut o, i - last); last = i } o };
        let on: Vec<(u64, Vec<u8>)> = on.chunk_by(|a, b| a.0 == b.0).map(|c| (c[0].0, put_all(&mut c.iter().map(|v| v.1)))).collect();
        let (nodes, (ways, on)) = rayon::join(|| Kept::write(&tmp, "nodes", old.as_ref().map(|o| &o.nodes), &f.sorted(&f.nodes, past_node), new), || rayon::join(
            || Kept::write(&tmp, "ways", old.as_ref().map(|o| &o.ways), &by, new),
            || Kept::write(&tmp, "on", old.as_ref().map(|o| &o.on), &on, |a, b| { let mut v = get_ups(a); v.extend(get_ups(b)); v.sort_unstable(); v.dedup(); put_all(&mut v.into_iter()) })));
        let mut b = vec![0, 0];
        let of = f.sorted(&f.rels, past_rel);
        put(&mut b, of.len() as u64);
        let mut last = 0;
        for (i, r) in of { put(&mut b, i - last); last = i; b.push(!r.is_empty() as u8); b.extend(r) }
        std::fs::write(format!("{tmp}/rels"), zstd::bulk::compress(&b, 3).unwrap()).unwrap();
        std::fs::write(format!("{tmp}/of"), format!("{n} {nodes} {ways} {on}\n{}", Packed::name(&files[..n]))).unwrap();
        // (On the disk before it's given its name.)
        for e in std::fs::read_dir(&tmp).unwrap() { std::fs::File::open(e.unwrap().path()).unwrap().sync_all().unwrap() }
        drop(old);
        let _ = std::fs::remove_dir_all(dir);
        std::fs::rename(&tmp, dir).unwrap();
        Packed::open(dir, files).expect("edits packed")
    }
}

/// All of a folder's: packed, and the newest held.
#[derive(Default)]
struct Edits { packed: Option<Packed>, new: Files }
impl Edits {
    fn open(dir: &str) -> Edits { Edits::of(dir, &std::env::var("PACKED").ok().filter(|p| !p.is_empty()).unwrap_or_else(|| format!("{}.packed", dir.trim_end_matches('/'))), MORE, MOST) }
    fn of(dir: &str, to: &str, more: u64, most: u64) -> Edits {
        let files = Since::files(dir);
        let size: Vec<u64> = files.iter().map(|p| p.metadata().unwrap().len()).collect();
        let mut packed = Packed::open(to, &files);
        let mut at = packed.as_ref().map_or(0, |p| p.files);
        if size[at..].iter().sum::<u64>() > more {
            let t = std::time::Instant::now();
            while at < files.len() {
                let (mut n, mut sum) = (at + 1, size[at]);
                while n < files.len() && sum + size[n] <= most { sum += size[n]; n += 1 }
                packed = Some(Packed::more(packed, to, &files, n));
                at = n;
            }
            println!("edits packed: {:.1} s", t.elapsed().as_secs_f64());
        }
        let held: Vec<_> = packed.iter().map(|_| format!("{to}/rels").into()).chain(files[at..].iter().cloned()).collect();
        Edits { new: Files::open(&held), packed }
    }
    fn is_empty(&self) -> bool { self.packed.is_none() && self.new.nodes.is_empty() && self.new.ways.is_empty() && self.new.rels.is_empty() }
    /// Those of these that have been edited: each as it is, or None if it's gone.
    fn find<V: Send>(&self, held: &At, kept: impl Fn(&Packed) -> &Kept, ids: impl Iterator<Item = u64>, f: impl Fn(&[u8], &mut usize) -> V + Sync) -> FxHashMap<u64, Option<V>> {
        let (mut got, mut rest) = (FxHashMap::default(), vec![]);
        for i in ids { match held.get(&i) { Some(&o) => { got.insert(i, self.new.at(o).map(|(b, mut p)| f(b, &mut p))); } None => rest.push(i) } }
        if let Some(p) = &self.packed { got.extend(kept(p).get(rest.into_iter(), |b| (!b.is_empty()).then(|| f(b, &mut 0)))) }
        got
    }
    fn nodes(&self, ids: impl Iterator<Item = u64>) -> FxHashMap<u64, Option<((i32, i32), Tags)>> { self.find(&self.new.nodes, |p| &p.nodes, ids, get_node) }
    fn places(&self, ids: impl Iterator<Item = u64>) -> FxHashMap<u64, Option<(i32, i32)>> { self.find(&self.new.nodes, |p| &p.nodes, ids, get_place) }
    fn ways(&self, ids: impl Iterator<Item = u64>) -> FxHashMap<u64, Option<Way>> { self.find(&self.new.ways, |p| &p.ways, ids, get_way) }
    fn rel(&self, id: u64) -> Option<Rel> { let (b, mut p) = self.new.at(*self.new.rels.get(&id)?)?; Some(get_rel(b, &mut p)) }
    /// The ways with any of these nodes.
    fn on(&self, nodes: &FxHashSet<u64>) -> Vec<(u64, Way)> {
        if nodes.is_empty() { return vec![] }
        let has = |b: &[u8]| nodes_of(b, &mut 0).iter().any(|n| nodes.contains(n));
        let mut got: Vec<(u64, Way)> = self.new.ways.par_iter().filter_map(|(i, &o)| { let (b, mut p) = self.new.at(o)?; has(&b[p..]).then(|| (*i, get_way(b, &mut p))) }).collect();
        if let Some(p) = &self.packed {
            let may: FxHashSet<u64> = p.on.get(nodes.iter().copied(), get_ups).into_iter().flat_map(|v| v.1).filter(|i| !self.new.ways.contains_key(i)).collect();
            got.extend(p.ways.get(may.into_iter(), |b| (!b.is_empty() && has(b)).then(|| get_way(b, &mut 0))).into_iter().filter_map(|(i, w)| Some((i, w?))));
        }
        got
    }
    /// Each relation with any of these (type << 60 | id) as a member, and it.
    fn of_members(&self, of: &FxHashSet<u64>) -> Vec<(u64, u64)> {
        self.new.rels.par_iter().flat_map_iter(|(i, &o)| {
            let mut got = vec![];
            if let Some((b, mut p)) = self.new.at(o) {
                for _ in 0..members(b, &mut p) { let k = get(b, &mut p); let k = (k & 3) << T | k >> 2; skip_strs(b, &mut p, 1); if of.contains(&k) { got.push((*i, k)) } }
            }
            got
        }).collect()
    }
    fn said(&self) { if let Some(p) = &self.packed { println!("edits packed, of {} files, and {} more: {}", p.files, self.new.files.len() - 1, [&p.nodes, &p.ways, &p.on].map(|k| k.of.said()).join(", ")) } }
}

/// What a layer is of: a GOB (or its state), as edited since.
pub struct Old { base: Base, since: Edits }
impl Old {
    pub fn open(path: &str, since: Option<&str>) -> Old { Old { base: Base::open(path), since: since.map(Edits::open).unwrap_or_default() } }
    /// The GOB's header, tiles' places and strings.
    pub fn head(&self) -> Archive { self.base.head() }
    /// The GOB's, those edited not among them, their nodes where they are now; and those edited (`mine`, of the ids asked for).
    fn over(&self, mut got: FxHashMap<u64, Way>, mine: FxHashMap<u64, Option<Way>>, nodes: &FxHashSet<u64>, skip: impl Fn(u64) -> bool + Sync) -> FxHashMap<u64, Way> {
        if self.since.is_empty() { return got }
        for i in self.since.ways(got.keys().copied()).keys() { got.remove(i); }
        got.extend(mine.into_iter().filter_map(|(i, w)| Some((i, w?))).chain(self.since.on(nodes)).filter(|w| !skip(w.0)));
        let of: FxHashSet<u64> = got.values().flat_map(|w| &w.nodes).copied().collect();
        let at = self.since.places(of.into_iter());
        if !at.is_empty() { got.par_iter_mut().for_each(|(_, w)| for (n, p) in w.nodes.iter().zip(&mut w.pts) { if let Some(Some(q)) = at.get(n) { *p = *q } }) }
        got
    }
    /// The ways of these ids, and those with any of these nodes; but `skip`'s.
    pub fn ways(&self, ids: &FxHashSet<u64>, nodes: &FxHashSet<u64>, skip: impl Fn(u64) -> bool + Sync) -> FxHashMap<u64, Way> {
        let mine = self.since.ways(ids.iter().copied().filter(|i| !skip(*i)));
        let rest = ids.iter().filter(|i| !mine.contains_key(i)).copied().collect();
        self.over(self.base.ways(&rest, nodes, &skip), mine, nodes, skip)
    }
    /// Where these nodes are; and of those that are features (tagged, or in a relation), their tags.
    pub fn nodes(&self, want: &FxHashSet<u64>) -> (Pos, FxHashMap<u64, Tags>) {
        let mine = self.since.nodes(want.iter().copied());
        let (pos, tags) = self.base.nodes(&want.iter().filter(|n| !mine.contains_key(n)).copied().collect());
        self.placed(want, mine, pos, tags)
    }
    /// Where these nodes are.
    pub fn places(&self, want: &FxHashSet<u64>) -> Pos {
        let mine = self.since.places(want.iter().copied());
        let mut pos = self.base.nodes(&want.iter().filter(|n| !mine.contains_key(n)).copied().collect()).0;
        pos.extend(mine.into_iter().filter_map(|(n, p)| Some((n, p?))));
        pos
    }
    /// (`mine`: those edited, which the GOB needn't be asked for.)
    fn placed(&self, want: &FxHashSet<u64>, mine: FxHashMap<u64, Option<((i32, i32), Tags)>>, mut pos: Pos, mut tags: FxHashMap<u64, Tags>) -> (Pos, FxHashMap<u64, Tags>) {
        for (n, v) in mine { if let Some((p, g)) = v { pos.insert(n, p); if !g.is_empty() { tags.insert(n, g); } } }
        if self.since.is_empty() { return (pos, tags) }
        // (One with no tags is one while it's in a relation.)
        let bare: FxHashSet<u64> = want.iter().filter(|n| pos.contains_key(n) && tags.get(n).is_none_or(|g| g.is_empty())).copied().collect();
        let held = self.held(&bare);
        for n in bare { if held.contains(&n) { tags.entry(n).or_default(); } else { tags.remove(&n); } }
        (pos, tags)
    }
    /// The ways with any of `on` but `skip`'s, and `want` as nodes has them: in one read.
    pub fn both(&self, on: &FxHashSet<u64>, want: &FxHashSet<u64>, skip: impl Fn(u64) -> bool + Sync) -> (FxHashMap<u64, Way>, Pos, FxHashMap<u64, Tags>) {
        let mine = self.since.nodes(want.iter().copied());
        let (ways, pos, tags) = self.base.both(on, &want.iter().filter(|n| !mine.contains_key(n)).copied().collect(), &skip);
        let (pos, tags) = self.placed(want, mine, pos, tags);
        (self.over(ways, Default::default(), on, skip), pos, tags)
    }
    pub fn rels(&self, ids: &FxHashSet<u64>) -> Vec<(u64, Rel)> {
        let mut got = self.base.rels(&ids.iter().filter(|i| !self.since.new.rels.contains_key(i)).copied().collect());
        got.extend(ids.iter().filter_map(|i| Some((*i, self.since.rel(*i)?))));
        got
    }
    /// The relations with any of these (type << 60 | id) as a member.
    pub fn parents(&self, of: &FxHashSet<u64>) -> FxHashSet<u64> {
        let mut got: FxHashSet<u64> = self.base.parents(of).into_iter().flat_map(|p| p.1).filter(|i| !self.since.new.rels.contains_key(i)).collect();
        got.extend(self.since.of_members(of).into_iter().map(|v| v.0));
        got
    }
    /// Which of these are in a relation.
    fn held(&self, of: &FxHashSet<u64>) -> FxHashSet<u64> {
        let mut got: FxHashSet<u64> = self.base.parents(of).into_iter().filter(|p| p.1.iter().any(|i| !self.since.new.rels.contains_key(i))).map(|p| p.0).collect();
        got.extend(self.since.of_members(of).into_iter().map(|v| v.1));
        got
    }
    /// These features (type << 60 | id), and what those that are relations are of.
    pub fn whole(&self, ids: &FxHashSet<u64>) -> Parts {
        let of = |t: u64| ids.iter().filter(move |k| *k >> T == t).map(|k| k & ((1 << T) - 1));
        let (mut rels, mut level, none) = (FxHashMap::default(), of(2).collect::<FxHashSet<u64>>(), Default::default());
        for _ in 0..=crate::build::LEVELS {
            let got = self.rels(&level);
            level = got.iter().flat_map(|(_, r)| &r.0).filter(|m| m.0 >> T == 2).map(|m| m.0 & ((1 << T) - 1)).filter(|i| !rels.contains_key(i)).collect();
            rels.extend(got);
        }
        let members = |t: u64| rels.values().flat_map(|r: &Rel| &r.0).map(|m| m.0).filter(move |k| k >> T == t).map(|k| k & ((1 << T) - 1));
        let ways = self.ways(&of(1).chain(members(1)).collect(), &none, |_| false);
        let (pos, tags) = self.nodes(&of(0).chain(members(0)).collect());
        let nodes: FxHashMap<_, _> = tags.into_iter().filter_map(|(n, g)| Some((n, (*pos.get(&n)?, g)))).collect();
        let only = ids.iter().filter(|k| { let i = *k & ((1 << T) - 1); match *k >> T { 0 => nodes.contains_key(&i), 1 => ways.contains_key(&i), _ => rels.contains_key(&i) } }).copied().collect();
        Parts { whole: rels.keys().copied().collect(), only, ways, nodes, rels, hide: none }
    }
    /// Nothing more will be asked of its tiles.
    pub fn rest(&self) { self.base.rest() }
    pub fn said(&self) { self.base.said(); self.since.said() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tile::Str;

    /// Edits written and read back, the later over the earlier.
    #[test]
    fn read_back() {
        let dir = std::env::temp_dir().join(format!("since-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let dir = dir.to_str().unwrap();
        let tags = |v: &str| -> Tags { vec![(Str::from("name"), Str::from(v))] };
        let way = |k: u64| Way { nodes: vec![9_000_000_000 + k, 3, 5], pts: vec![(-5, i32::MAX), (i32::MIN, 7), (0, 0)], tags: tags("é"), area: k % 2 == 1 };
        let rel: Rel = (vec![(1 << 60 | 8, Str::from("outer")), (2 << 60 | 4, Str::from(""))], tags("r"), true, Some([-1, 2, -3, 4]));
        let mut a = Since::default();
        a.nodes.extend([(1, Some(((1, -2), tags("a")))), (2, None), (12_000_000_000, Some(((3, 4), vec![])))]);
        a.ways.extend([(1, Some(way(1))), (2, Some(way(2)))]);
        a.rels.extend([(7, Some(rel.clone())), (8, None)]);
        a.add_to(dir);
        let mut b = Since::default();
        b.nodes.insert(1, None);
        b.ways.insert(2, None);
        b.add_to(dir);
        // (Held; each packed on its own, the later into the earlier's; both at once; and the earlier packed, the later held.)
        let (packed, files) = (format!("{dir}.packed"), Since::files(dir));
        for how in 0..4 {
            let _ = std::fs::remove_dir_all(&packed);
            if how == 3 { Packed::more(None, &packed, &files, 1); }
            let got = Edits::of(dir, &packed, if how == 0 || how == 3 { u64::MAX } else { 0 }, if how == 1 { 0 } else { u64::MAX });
            assert_eq!(got.packed.as_ref().map(|p| p.files), [None, Some(2), Some(2), Some(1)][how]);
            let n = got.nodes([1, 2, 5, 12_000_000_000].into_iter());
            assert!(n.len() == 3 && n[&1].is_none() && n[&2].is_none() && n[&12_000_000_000] == Some(((3, 4), vec![])), "{how}");
            assert_eq!(got.places([5, 12_000_000_000].into_iter()).into_iter().collect::<Vec<_>>(), [(12_000_000_000, Some((3, 4)))]);
            let w = got.ways([1, 2, 3].into_iter());
            assert!(w.len() == 2 && w[&1].as_ref() == Some(&way(1)) && w[&2].is_none(), "{how}");
            assert!(got.rel(7).as_ref() == Some(&rel) && got.new.rels[&8] == GONE);
            // (Way 2 had it too, and is gone.)
            assert!(got.on(&[3].into_iter().collect()) == [(1, way(1))] && got.on(&[4].into_iter().collect()).is_empty(), "{how}");
            assert_eq!((got.of_members(&[2 << 60 | 4, 4].into_iter().collect()), got.of_members(&[4].into_iter().collect())), (vec![(7, 2 << 60 | 4)], vec![]));
        }
        // (Of other files than these: not used.)
        std::fs::remove_file(&files[1]).unwrap();
        b.nodes.insert(4, None);
        b.add_to(dir);
        Packed::more(None, &packed, &Since::files(dir), 2);
        std::fs::remove_file(&files[1]).unwrap();
        assert!(Packed::open(&packed, &Since::files(dir)).is_none());
        std::fs::remove_dir_all(&packed).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
