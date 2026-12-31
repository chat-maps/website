// SPDX-License-Identifier: AGPL-3.0-only
// What's been edited since a GOB, up to the last layer made (#640): so that the next layer is of the newest diffs alone.
//   goblin-rs layer OLD OSC_DIR OUT.gob SINCE    (layer.rs: SINCE, a folder, has these; the run adds its own diffs')
// To layer.rs the GOB with these over it is as a GOB made just then would be: Old. A file for each run, zstd'd, the later's
// over the earlier's: each node, way and relation edited, as it then was; a way's with where its nodes are.
use crate::archive::Archive;
use crate::layer::{Parts, Pos, Rel};
use crate::replay::{Tags, Way};
use crate::state::{get, get_rel, get_tags, put, put_rel, put_tags, uz, zz, Base};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};

const T: u32 = 60;
/// (None: it's gone.)
#[derive(Default)]
pub struct Since { pub nodes: FxHashMap<u64, Option<((i32, i32), Tags)>>, pub ways: FxHashMap<u64, Option<Way>>, pub rels: FxHashMap<u64, Option<Rel>> }
impl Since {
    fn files(dir: &str) -> Vec<std::path::PathBuf> {
        let mut v: Vec<_> = std::fs::read_dir(dir).into_iter().flatten().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|e| e == "since")).collect();
        v.sort();
        v
    }
    pub fn open(dir: &str) -> Since {
        let each: Vec<Since> = Since::files(dir).par_iter().map(|p| Since::read(&zstd::decode_all(std::fs::File::open(p).unwrap()).unwrap())).collect();
        let mut all = Since::default();
        for s in each { all.nodes.extend(s.nodes); all.ways.extend(s.ways); all.rels.extend(s.rels) }
        all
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
    fn read(b: &[u8]) -> Since { let p = &mut 0; Since { nodes: read(b, p, get_node), ways: read(b, p, get_way), rels: read(b, p, get_rel) } }
}
/// These, by their ids: how many, then of each its id's gap from the last's, whether there's one, and it.
pub fn each<'a, V: 'a>(o: &mut Vec<u8>, of: impl Iterator<Item = (u64, Option<&'a V>)>, f: impl Fn(&mut Vec<u8>, &V)) {
    let mut of: Vec<(u64, Option<&V>)> = of.collect();
    of.sort_unstable_by_key(|v| v.0);
    put(o, of.len() as u64);
    let mut last = 0;
    for (i, v) in of { put(o, i - last); last = i; o.push(v.is_some() as u8); if let Some(v) = v { f(o, v) } }
}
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

/// What a layer is of: a GOB (or its state), as edited since.
pub struct Old { base: Base, since: Since }
impl Old {
    pub fn open(path: &str, since: Option<&str>) -> Old { Old { base: Base::open(path), since: since.map(Since::open).unwrap_or_default() } }
    /// The GOB's header, tiles' places and strings.
    pub fn head(&self) -> Archive { self.base.head() }
    /// The GOB's, those edited not among them, their nodes where they are now; and those edited.
    fn over(&self, mut got: FxHashMap<u64, Way>, ids: &FxHashSet<u64>, nodes: &FxHashSet<u64>, skip: impl Fn(u64) -> bool + Sync) -> FxHashMap<u64, Way> {
        got.par_extend(self.since.ways.par_iter().filter(|(i, _)| !skip(**i)).filter_map(|(i, w)| { let w = w.as_ref()?; (ids.contains(i) || !nodes.is_empty() && w.nodes.iter().any(|n| nodes.contains(n))).then(|| (*i, w.clone())) }));
        if !self.since.nodes.is_empty() { got.par_iter_mut().for_each(|(_, w)| for (n, p) in w.nodes.iter().zip(&mut w.pts) { if let Some(Some((q, _))) = self.since.nodes.get(n) { *p = *q } }) }
        got
    }
    /// The ways of these ids, and those with any of these nodes; but `skip`'s.
    pub fn ways(&self, ids: &FxHashSet<u64>, nodes: &FxHashSet<u64>, skip: impl Fn(u64) -> bool + Sync) -> FxHashMap<u64, Way> {
        self.over(self.base.ways(ids, nodes, |i| skip(i) || self.since.ways.contains_key(&i)), ids, nodes, skip)
    }
    /// Where these nodes are; and of those that are features (tagged, or in a relation), their tags.
    pub fn nodes(&self, want: &FxHashSet<u64>) -> (Pos, FxHashMap<u64, Tags>) {
        let (pos, tags) = self.base.nodes(&self.asked(want));
        self.placed(want, pos, tags)
    }
    /// Where these nodes are.
    pub fn places(&self, want: &FxHashSet<u64>) -> Pos {
        let mut pos = self.base.nodes(&self.asked(want)).0;
        for n in want { if let Some(Some((p, _))) = self.since.nodes.get(n) { pos.insert(*n, *p); } }
        pos
    }
    /// (Those edited needn't be looked for.)
    fn asked(&self, want: &FxHashSet<u64>) -> FxHashSet<u64> { want.iter().filter(|n| !self.since.nodes.contains_key(n)).copied().collect() }
    fn placed(&self, want: &FxHashSet<u64>, mut pos: Pos, mut tags: FxHashMap<u64, Tags>) -> (Pos, FxHashMap<u64, Tags>) {
        let s = &self.since;
        for n in want { if let Some(Some((p, g))) = s.nodes.get(n) { pos.insert(*n, *p); if !g.is_empty() { tags.insert(*n, g.clone()); } } }
        if s.nodes.is_empty() && s.rels.is_empty() { return (pos, tags) }
        // (One with no tags is one while it's in a relation.)
        let bare: FxHashSet<u64> = want.iter().filter(|n| pos.contains_key(n) && tags.get(n).is_none_or(|g| g.is_empty())).copied().collect();
        let held = self.held(&bare);
        for n in bare { if held.contains(&n) { tags.entry(n).or_default(); } else { tags.remove(&n); } }
        (pos, tags)
    }
    /// The ways with any of `on` but `skip`'s, and `want` as nodes has them: in one read.
    pub fn both(&self, on: &FxHashSet<u64>, want: &FxHashSet<u64>, skip: impl Fn(u64) -> bool + Sync) -> (FxHashMap<u64, Way>, Pos, FxHashMap<u64, Tags>) {
        let (ways, pos, tags) = self.base.both(on, &self.asked(want), |i| skip(i) || self.since.ways.contains_key(&i));
        let (pos, tags) = self.placed(want, pos, tags);
        (self.over(ways, &Default::default(), on, skip), pos, tags)
    }
    pub fn rels(&self, ids: &FxHashSet<u64>) -> Vec<(u64, Rel)> {
        let mut got = self.base.rels(&ids.iter().filter(|i| !self.since.rels.contains_key(i)).copied().collect());
        got.extend(ids.iter().filter_map(|i| Some((*i, self.since.rels.get(i)?.clone()?))));
        got
    }
    /// The relations with any of these (type << 60 | id) as a member.
    pub fn parents(&self, of: &FxHashSet<u64>) -> FxHashSet<u64> {
        let mut got: FxHashSet<u64> = self.base.parents(of).into_iter().flat_map(|p| p.1).filter(|i| !self.since.rels.contains_key(i)).collect();
        got.extend(self.edited().filter(|(_, r)| r.0.iter().any(|m| of.contains(&m.0))).map(|(i, _)| i));
        got
    }
    fn edited(&self) -> impl Iterator<Item = (u64, &Rel)> { self.since.rels.iter().filter_map(|(i, r)| Some((*i, r.as_ref()?))) }
    /// Which of these are in a relation.
    fn held(&self, of: &FxHashSet<u64>) -> FxHashSet<u64> {
        let mut got: FxHashSet<u64> = self.base.parents(of).into_iter().filter(|p| p.1.iter().any(|i| !self.since.rels.contains_key(i))).map(|p| p.0).collect();
        got.extend(self.edited().flat_map(|(_, r)| r.0.iter().map(|m| m.0)).filter(|m| of.contains(m)));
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
    pub fn said(&self) { self.base.said() }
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
        let got = Since::open(dir);
        assert!(got.nodes[&1].is_none() && got.nodes[&2].is_none() && got.nodes[&12_000_000_000] == Some(((3, 4), vec![])));
        assert!(got.ways[&1].as_ref() == Some(&way(1)) && got.ways[&2].is_none());
        assert!(got.rels[&7].as_ref() == Some(&rel) && got.rels[&8].is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
