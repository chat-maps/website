// SPDX-License-Identifier: AGPL-3.0-only
//! The build's by-kind copy (js/goblin/kindsroot.js, and index.js copyRefs and fromKinds): its
//! records again, each kind's (amenity=cafe) side by side. In a big area, far less to read than
//! every tile. A tree: a root's refs, each a box, a range of kinds and what's under it.
use crate::few::By;
use crate::geometry::from_cell;
use crate::tiles::{Area, Tag, Want};
use crate::{host, Res};
use serde::Deserialize;
use serde::de::{IgnoredAny, SeqAccess, Visitor};
use serde_json::{value::RawValue, Value};
use std::collections::HashMap;

/// (All of these themes' records are in it, whatever their kinds. js/goblin/kinds.js KINDS_IN.
/// And of addresses' none has a kind.)
const ALL_OF: [&str; 4] = ["poi", "land", "routes", "addresses"];

#[derive(Deserialize)]
struct Said {
    keys: Vec<String>,
    /// What it has of the other themes: a key ("railway"), or all of one's values but some ("highway!residential").
    #[serde(default)]
    covers: HashMap<String, Vec<String>>,
    /// Its top refs' pieces' file: none since #1549 (the split has it all).
    #[serde(default)]
    file: String,
    /// Each top ref's first and last names: before #1549 (since, the split's firsts).
    #[serde(default)]
    ends: Vec<(String, String)>,
    #[serde(default)]
    most: bool,
    #[serde(default)]
    pop: bool,
    #[serde(default)]
    long: bool,
    /// The huge shapes of the refs that are blocks themselves (a small cut's), by the ref's place.
    #[serde(default)]
    big: HashMap<usize, Value>,
    /// The pieces split (tools/goblin/kindssplit.mjs, #1512): the kinds' names, `every` a
    /// piece, and the summaries by key. (Where each piece is: after the root's own.)
    split: Option<SplitSaid>,
    #[serde(default)]
    count: u64,
}
#[derive(Deserialize)]
struct SplitSaid {
    names: String,
    sums: String,
    every: u64,
    /// Its summaries' (kindssplit.mjs): 2, each entry whole (#1549); 1, its value alone.
    #[serde(default = "one")]
    version: u64,
    /// Each piece of names' first (#1549).
    #[serde(default)]
    firsts: Vec<String>,
}
fn one() -> u64 {
    1
}
/// The split's pieces: where each is, and which names are where.
struct Split {
    names: String,
    sums: String,
    every: u64,
    version: u64,
    name_at: Vec<(u64, u64)>,
    bucket_at: Vec<(u64, u64)>,
    rest_at: (u64, u64),
    /// The top refs' first and last names and their places among the names, in order.
    anchors: Vec<(String, u64)>,
}
/// What the top refs have of a key, by their place: their values (None: some value not named).
type Has = HashMap<u32, Vec<Option<String>>>;
pub struct Root {
    said: Said,
    pub starts: Vec<u64>,
    refs: Vec<Ref>,
    /// Each root ref's piece: its start and length.
    pieces: Vec<(u64, u64)>,
    /// Pieces read already, parsed: each nearest() of a grid's cells asks again.
    parsed: std::sync::Mutex<HashMap<usize, Piece>>,
    /// And the split (#1512), and its pieces parsed: names', buckets' (usize::MAX: the rest's).
    split: Option<Split>,
    names: std::sync::Mutex<HashMap<usize, std::sync::Arc<Vec<String>>>>,
    sums: std::sync::Mutex<HashMap<usize, std::sync::Arc<HashMap<String, Has>>>>,
}
/// A root ref's piece, parsed: its rows' summary, and its kinds' names.
type Piece = std::sync::Arc<(Value, Vec<String>)>;
/// What's under it: a block of records (level 0), or a list of more refs.
#[derive(Clone)]
pub struct Ref {
    pub bbox: [f64; 4],
    pub at: u64,
    pub len: u64,
    pub level: u64,
    pub big: Value,
    base: u64,
    dirs: u64,
    names: Option<(u64, u64)>,
    /// The most its rows' area can be, as an area code, and their popularity, if the build says.
    pub most: Option<u32>,
    /// And their line_length() (#1267), as an area code too.
    pub long: Option<u32>,
    pub pop: Option<u64>,
}

struct Rd<'a>(&'a [u8]);
impl Rd<'_> {
    fn u(&mut self) -> Res<u64> {
        let (mut v, mut s) = (0, 0);
        loop {
            let (&b, rest) = self.0.split_first().ok_or("kinds.root.bin: cut short")?;
            self.0 = rest;
            v |= ((b & 127) as u64) << s;
            s += 7;
            if b < 128 {
                return Ok(v);
            }
        }
    }
    fn s(&mut self) -> Res<i64> {
        let n = self.u()?;
        Ok(if n % 2 == 1 { -((n / 2) as i64) - 1 } else { (n / 2) as i64 })
    }
}

impl Root {
    /// Whether every ref says the most its rows have.
    pub fn says(&self, by: By) -> bool {
        match by { By::Area => self.said.most, By::Popularity => self.said.pop, By::Length => self.said.long, By::Edited => false }
    }
    pub fn read(raw: &[u8]) -> Res<Root> {
        let mut r = Rd(raw);
        let n = r.u()? as usize;
        let (json, rest) = r.0.split_at_checked(n).ok_or("kinds.root.bin: cut short")?;
        r.0 = rest;
        let mut said: Said = serde_json::from_slice(json).map_err(|e| format!("kinds.root.bin: {e}"))?;
        let (n, most, mut at) = (r.u()?, r.u()?, 0);
        let starts = (0..n).map(|_| { at += most - r.u()?; Ok(at) }).collect::<Res<_>>()?;
        let (mut b, mut end, mut last) = ([0i64; 4], 0i64, 0i64);
        let refs = (0..r.u()?).map(|i| {
            for v in &mut b {
                *v += r.s()?;
            }
            let ([w, s], [e, n]) = (from_cell(b[0], b[1]), from_cell(b[2], b[3]));
            let at = end + r.s()?;
            let (len, level, base, dirs) = (r.u()?, r.u()?, r.u()?, r.u()?);
            end = at + len as i64;
            let lo = last + r.s()?;
            last = lo + r.u()? as i64;
            let most = said.most.then(|| r.u()).transpose()?.map(|k| k as u32);
            let pop = said.pop.then(|| r.u()).transpose()?;
            let long = said.long.then(|| r.u()).transpose()?.map(|k| k as u32);
            let at = at as u64 + if level > 0 { dirs } else { base };
            Ok(Ref { bbox: [w, s, e, n], at, len, level, big: said.big.remove(&(i as usize)).unwrap_or(Value::Null), base, dirs, names: Some((lo as u64, last as u64)), most, pop, long })
        }).collect::<Res<Vec<_>>>()?;
        let mut at = 0;
        let pieces = (0..r.u()?).map(|_| { let n = r.u()?; at += n; Ok((at - n, n)) }).collect::<Res<_>>()?;
        let split = match &said.split {
            None => None,
            Some(s) => {
                let mut list = |at: &mut u64| -> Res<Vec<(u64, u64)>> { (0..r.u()?).map(|_| { let n = r.u()?; *at += n; Ok((*at - n, n)) }).collect() };
                let (mut a, mut b) = (0, 0);
                let (name_at, bucket_at) = (list(&mut a)?, list(&mut b)?);
                let n = r.u()?;
                // (Which names are where: each piece's first, #1549, or, before, the top refs' first and last.)
                let mut anchors: Vec<(String, u64)> = if said.ends.is_empty() {
                    s.firsts.iter().enumerate().map(|(i, f)| (f.clone(), i as u64 * s.every.max(1))).collect()
                } else {
                    said.ends.iter().zip(&refs).flat_map(|((x, y), r)| { let (lo, hi) = r.names.unwrap_or_default(); [(x.clone(), lo), (y.clone(), hi)] }).collect()
                };
                anchors.sort_unstable_by_key(|a| a.1);
                anchors.dedup();
                Some(Split { names: s.names.clone(), sums: s.sums.clone(), every: s.every.max(1), version: s.version, name_at, bucket_at, rest_at: (b, n), anchors })
            }
        };
        Ok(Root { said, starts, refs, pieces, parsed: Default::default(), split, names: Default::default(), sums: Default::default() })
    }

    /// Whether it has every record with a tag, whatever its theme (js/goblin/kinds.js coveredBy).
    /// (keys: the keys of each theme's records, as the build counted them.)
    pub fn has_all(&self, t: &Tag, themes: &[String], keys: &HashMap<String, Keys>) -> bool {
        self.said.keys.contains(&t.key) && themes.iter().filter(|th| !ALL_OF.contains(&th.as_str())).all(|th| {
            let held = self.said.covers.get(th).map_or(&[][..], |h| h);
            let but = format!("{}!", t.key);
            held.contains(&t.key)
                || keys.get(th).is_some_and(|k| !k.keys.contains_key(&t.key))
                || matches!(&t.want, Want::Is(v) if held.iter().any(|h| h.starts_with(&but)) && !held.contains(&format!("{but}{v}")))
        })
    }

    fn pick(&self, t: &Tag, area: &Area) -> Vec<usize> {
        let (from, to) = (format!("{}=", t.key), format!("{}>", t.key));
        // (Without ends, #1549: those whose names meet the pieces of names its key's are in. More,
        // maybe, than by ends: the names read then say which, refs_split.)
        let span = match (&self.split, self.said.ends.is_empty()) {
            (Some(s), true) => {
                let p = self.name_pieces(&Tag { key: t.key.clone(), want: Want::Any });
                Some(p.first().map_or((1, 0), |&a| (a as u64 * s.every, (*p.last().unwrap() as u64 + 1) * s.every - 1)))
            }
            _ => None,
        };
        (0..self.refs.len())
            .filter(|&i| area.meets(&self.refs[i].bbox))
            .filter(|&i| match span {
                Some((lo, hi)) => self.refs[i].names.is_none_or(|(a, b)| a <= hi && b >= lo),
                None => self.said.ends.get(i).is_none_or(|(a, b)| *a < to && *b >= from),
            })
            .collect()
    }
    /// The pieces `refs` reads: where each starts, and its length. (Split: of its names'.)
    pub fn picked(&self, t: &Tag, area: &Area) -> Vec<(u64, u64)> {
        match &self.split {
            Some(s) => self.name_pieces(t).into_iter().map(|i| s.name_at[i]).collect(),
            None => self.pick(t, area).into_iter().map(|i| self.pieces[i]).collect(),
        }
    }
    /// How many of the root's refs may have a tag's key in the area. (Without ends, #1549: its
    /// key's names read, to say as exactly as they did.)
    pub fn picks(&self, t: &Tag, area: &Area, read: impl Fn(&[host::Want]) -> Res<Vec<Vec<u8>>>) -> Res<usize> {
        let Some(s) = self.split.as_ref().filter(|_| self.said.ends.is_empty()) else { return Ok(self.pick(t, area).len()) };
        let key = Tag { key: t.key.clone(), want: Want::Any };
        let pieces = self.name_pieces(&key);
        let new: Vec<usize> = { let n = self.names.lock().unwrap(); pieces.iter().copied().filter(|i| !n.contains_key(i)).collect() };
        if !new.is_empty() {
            let got = read(&new.iter().map(|&i| host::Want { file: s.names.clone(), at: s.name_at[i].0, n: Some(s.name_at[i].1 as usize) }).collect::<Vec<_>>())?;
            let parsed = new.iter().zip(&got).map(|(&i, b)| Ok((i, std::sync::Arc::new(String::from_utf8(b.to_vec()).map_err(|e| format!("{}: {e}", s.names))?.split('\n').map(String::from).collect::<Vec<_>>())))).collect::<Res<Vec<_>>>()?;
            self.names.lock().unwrap().extend(parsed);
        }
        let n = self.names.lock().unwrap();
        let from = format!("{}=", t.key);
        let places: Vec<u64> = pieces.iter().flat_map(|&p| (p as u64 * s.every..).zip(n[&p].iter())).filter(|(_, k)| k.starts_with(&from)).map(|(i, _)| i).collect();
        let (Some(&lo), Some(&hi)) = (places.first(), places.last()) else { return Ok(0) };
        Ok(self.pick(t, area).into_iter().filter(|&i| self.refs[i].names.is_none_or(|(a, b)| a <= hi && b >= lo)).count())
    }
    /// Split: the pieces of names a tag's are in: its own value's, or every one of its key's.
    /// (From the top refs' names whose places are known: the last at or before, to the first after.)
    fn name_pieces(&self, t: &Tag) -> Vec<usize> {
        let Some(s) = &self.split else { return Vec::new() };
        let (from, to) = match &t.want {
            Want::Is(v) => { let n = format!("{}={v}", t.key); (n.clone(), n) }
            _ => (format!("{}=", t.key), format!("{}>", t.key)),
        };
        let a = s.anchors.partition_point(|x| x.0 <= from);
        let lo = if a == 0 { 0 } else { s.anchors[a - 1].1 };
        let b = s.anchors.partition_point(|x| x.0 <= to);
        let hi = s.anchors.get(b).map_or(self.said.count.max(1) - 1, |x| x.1.saturating_sub(1)).max(lo);
        ((lo / s.every) as usize..=((hi / s.every) as usize).min(s.name_at.len().saturating_sub(1))).collect()
    }
    /// Of each (a tag, and it with the others asked for), the root's refs in the area with its
    /// kinds, and those kinds' places among the root's names.
    pub fn refs(&self, each: &[(&Tag, &[Tag])], area: &Area, read: impl Fn(&[host::Want]) -> Res<Vec<Vec<u8>>>) -> Res<Vec<(Vec<Ref>, Vec<u64>)>> {
        if let Some(s) = &self.split {
            return self.refs_split(s, each, area, read);
        }
        let picks: Vec<Vec<usize>> = each.iter().map(|e| self.pick(e.0, area)).collect();
        let mut all = picks.concat();
        all.sort_unstable();
        all.dedup();
        // (Those not parsed yet read, and parsed once.)
        let had: Vec<_> = { let p = self.parsed.lock().unwrap(); all.iter().map(|i| p.get(i).cloned()).collect() };
        let new: Vec<usize> = all.iter().zip(&had).filter(|(_, h)| h.is_none()).map(|(&i, _)| i).collect();
        let want: Vec<_> = new.iter().map(|&i| host::Want { file: self.said.file.clone(), at: self.pieces[i].0, n: Some(self.pieces[i].1 as usize) }).collect();
        // (Asked even with none to read: it may read the edits' top with them, tiles.rs refs.)
        let read = read(&want)?;
        let mut fresh = read.iter().map(|raw| serde_json::from_slice(raw).map(std::sync::Arc::new).map_err(|e| format!("{}: {e}", self.said.file))).collect::<Res<Vec<Piece>>>()?.into_iter();
        {
            let mut p = self.parsed.lock().unwrap();
            for (i, g) in new.iter().zip(fresh.clone()) {
                p.insert(*i, g);
            }
        }
        let got: Vec<Piece> = had.into_iter().map(|h| h.unwrap_or_else(|| fresh.next().unwrap())).collect();
        Ok(each.iter().zip(picks).map(|((t, tags), pick)| {
            let from = format!("{}=", t.key);
            let of: Vec<_> = pick.into_iter().map(|i| (&self.refs[i], &*got[all.binary_search(&i).unwrap()])).collect();
            let mut kinds: Vec<u64> = of.iter().flat_map(|(r, (_, names))| (r.names.map_or(0, |n| n.0)..).zip(names)).filter(|(_, n)| n.strip_prefix(&from).is_some_and(|v| t.fits(v))).map(|(i, _)| i).collect();
            kinds.sort_unstable();
            kinds.dedup();
            (of.into_iter().filter(|(r, (s, _))| r.here(&kinds, area) && summed(s, tags)).map(|(r, _)| r.clone()).collect(), kinds)
        }).collect())
    }
    /// refs, split (#1512): the names of a tag's own pieces, and of the summaries only the
    /// other tags' keys' (tags: it among them), read together, each once.
    fn refs_split(&self, s: &Split, each: &[(&Tag, &[Tag])], area: &Area, read: impl Fn(&[host::Want]) -> Res<Vec<Vec<u8>>>) -> Res<Vec<(Vec<Ref>, Vec<u64>)>> {
        const REST: usize = usize::MAX;
        let picks: Vec<Vec<usize>> = each.iter().map(|e| self.pick(e.0, area)).collect();
        let others = |(t, tags): &(&Tag, &[Tag])| tags.iter().filter(|x| x != t).cloned().collect::<Vec<Tag>>();
        let mut names: Vec<usize> = each.iter().flat_map(|e| self.name_pieces(e.0)).collect();
        let mut sums: Vec<usize> = each.iter().flat_map(|e| others(e).into_iter().map(|x| bucket_of(&x.key, s.bucket_at.len())).collect::<Vec<_>>()).collect();
        if !sums.is_empty() {
            sums.push(REST);
        }
        for l in [&mut names, &mut sums] {
            l.sort_unstable();
            l.dedup();
        }
        {
            let (n, m) = (self.names.lock().unwrap(), self.sums.lock().unwrap());
            names.retain(|i| !n.contains_key(i));
            sums.retain(|i| !m.contains_key(i));
        }
        let at = |i: usize| if i == REST { s.rest_at } else { s.bucket_at[i] };
        let want: Vec<_> = names.iter().map(|&i| host::Want { file: s.names.clone(), at: s.name_at[i].0, n: Some(s.name_at[i].1 as usize) })
            .chain(sums.iter().map(|&i| host::Want { file: s.sums.clone(), at: at(i).0, n: Some(at(i).1 as usize) })).collect();
        // (Asked even with none to read: it may read the edits' top with them, tiles.rs refs.)
        let got = read(&want)?;
        let text = |b: &[u8], f: &str| String::from_utf8(b.to_vec()).map_err(|e| format!("{f}: {e}"));
        let parsed_names = names.iter().zip(&got).map(|(&i, b)| Ok((i, std::sync::Arc::new(text(b, &s.names)?.split('\n').map(String::from).collect::<Vec<_>>())))).collect::<Res<Vec<_>>>()?;
        let parsed_sums = sums.iter().zip(&got[names.len()..]).map(|(&i, b)| Ok((i, std::sync::Arc::new(sums_of(b, i == REST, s.version).map_err(|e| format!("{}: {e}", s.sums))?)))).collect::<Res<Vec<_>>>()?;
        let (mut n, mut m) = (self.names.lock().unwrap(), self.sums.lock().unwrap());
        n.extend(parsed_names);
        m.extend(parsed_sums);
        Ok(each.iter().zip(picks).map(|(e, pick)| {
            let (t, others) = (e.0, others(e));
            let from = format!("{}=", t.key);
            let mut kinds: Vec<u64> = self.name_pieces(t).into_iter().flat_map(|p| (p as u64 * s.every..).zip(n[&p].iter())).filter(|(_, k)| k.strip_prefix(&from).is_some_and(|v| t.fits(v))).map(|(i, _)| i).collect();
            kinds.sort_unstable();
            kinds.dedup();
            // (Each other tag: a value of it that fits, in what the ref has of its key, else of the rest.)
            let has = |i: usize, x: &Tag| {
                let of = m.get(&bucket_of(&x.key, s.bucket_at.len())).and_then(|b| b.get(&x.key)).and_then(|h| h.get(&(i as u32)));
                of.or_else(|| m.get(&REST).and_then(|b| b.get("")).and_then(|h| h.get(&(i as u32)))).is_some_and(|vs| vs.iter().any(|v| v.as_ref().is_none_or(|v| x.fits(v))))
            };
            (pick.into_iter().filter(|&i| self.refs[i].here(&kinds, area) && others.iter().all(|x| has(i, x))).map(|i| self.refs[i].clone()).collect(), kinds)
        }).collect())
    }
}
/// A key's bucket of n (tools/goblin/kindssplit.mjs bucketOf): its FNV-1a hash mod n.
fn bucket_of(key: &str, n: usize) -> usize {
    let h = key.bytes().fold(0x811c9dc5u32, |h, b| (h ^ b as u32).wrapping_mul(0x01000193));
    (h as usize) % n.max(1)
}
/// A piece of the split's summaries (kindssplit.mjs): a bucket's, by key, or the rest's (its key "").
/// (Version 2, #1549: each entry whole, its value (0: none, 1: some value not named, else the
/// value's place from 2), types, themes and which "if not"s it has, and them; of these, the
/// values alone. The rest's, then each ref's types and themes: not read here.)
fn sums_of(raw: &[u8], rest: bool, version: u64) -> Res<HashMap<String, Has>> {
    let mut r = Bin(raw);
    let list = |r: &mut Bin| -> Res<Has> {
        let values = (0..r.u()?).map(|_| r.str().map(String::from)).collect::<Res<Vec<_>>>()?;
        let (mut out, mut last) = (Has::new(), 0u64);
        let value = |k: u64, from: u64| -> Res<String> { Ok(values.get((k - from) as usize).ok_or("a value past the piece's")?.clone()) };
        for _ in 0..r.u()? {
            last += r.u()?;
            let mut vs = Vec::new();
            for _ in 0..r.u()? {
                let k = r.u()?;
                if version >= 2 {
                    let (_, _, f) = (r.u()?, r.u()?, r.u()?);
                    for bit in [1, 2] {
                        if f & bit != 0 {
                            r.u()?;
                        }
                    }
                    match k {
                        0 => {}
                        1 => vs.push(None),
                        k => vs.push(Some(value(k, 2)?)),
                    }
                } else {
                    vs.push(match k { 0 => None, k => Some(value(k, 1)?) });
                }
            }
            out.insert(last as u32, vs);
        }
        Ok(out)
    };
    if rest {
        return Ok(HashMap::from([(String::new(), list(&mut r)?)]));
    }
    (0..r.u()?).map(|_| { let k = r.str()?.to_string(); Ok((k, list(&mut r)?)) }).collect()
}
#[derive(Deserialize)]
pub struct Keys {
    #[serde(default)]
    keys: HashMap<String, IgnoredAny>,
}

impl Ref {
    /// A block that the tag index finds: with nothing said of its rows.
    pub fn block(((at, len), big): ((u64, u64), Value)) -> Ref {
        Ref { bbox: [-180.0, -90.0, 180.0, 90.0], at, len, level: 0, big, base: 0, dirs: 0, names: None, most: None, long: None, pop: None }
    }
    /// Whether it may have a record of these kinds in the area.
    fn here(&self, kinds: &[u64], area: &Area) -> bool {
        let named = self.names.is_none_or(|(lo, hi)| kinds.get(kinds.partition_point(|&k| k < lo)).is_some_and(|&k| k <= hi));
        named && area.meets(&self.bbox)
    }
    /// The refs in its list that may have a record of these kinds with all the tags, in the area.
    pub fn under(&self, raw: &[u8], tags: &[Tag], kinds: &[u64], area: &Area) -> Res<Vec<Ref>> {
        if raw.first() == Some(&LIST_BIN) {
            return self.under_bin(&raw[1..], tags, kinds, area).map_err(|e| format!("the by-kind copy: {e}"));
        }
        let bad = |e| format!("the by-kind copy: {e}");
        let list: Vec<Listed> = serde_json::from_slice(raw).map_err(bad)?;
        let mut out = Vec::new();
        for l in list {
            let (base, dirs) = (l.base.unwrap_or(self.base), l.dirs.unwrap_or(self.dirs));
            let at = l.at + if l.level > 0 { dirs } else { base } as i64;
            let code = |k: Option<u64>| k.map(|k| k as u32);
            let r = Ref { bbox: l.bbox, at: at as u64, len: l.len, level: l.level, base, dirs, names: l.names, most: code(l.most), pop: l.pop, long: code(l.long), big: Value::Null };
            // (Its summary, most of a list, read only if it's here.)
            if r.here(kinds, area) && (tags.is_empty() || summed(&serde_json::from_str(l.summary.get()).map_err(bad)?, tags)) {
                out.push(Ref { big: serde_json::from_str(l.big.get()).map_err(bad)?, ..r });
            }
        }
        Ok(out)
    }
}

impl Ref {
    /// under's, of a list in binary (goblin-rs kinds.rs ref_bin): a ref's summary and huge
    /// shapes passed over by their lengths, unless it's here.
    fn under_bin(&self, raw: &[u8], tags: &[Tag], kinds: &[u64], area: &Area) -> Res<Vec<Ref>> {
        let mut r = Bin(raw);
        let n = r.u()?;
        let mut out = Vec::new();
        let (mut last, mut end) = ([0i64; 4], 0i64);
        for _ in 0..n {
            // (Its box on OSM's grid: west and south from the ref before's, east and north from
            // them; at from where the ref before ends.)
            let (w, s) = (last[0] + r.z()?, last[1] + r.z()?);
            last = [w, s, w + r.z()?, s + r.z()?];
            let bbox = last.map(|v| v as f64 / 1e7);
            let at = (end + r.z()?) as u64;
            let (len, level, bits) = (r.u()?, r.u()?, r.u()?);
            end = (at + len) as i64;
            let (base, dirs) = if bits & 1 != 0 { (r.u()?, r.u()?) } else { (self.base, self.dirs) };
            let names = if bits & 2 != 0 { Some((r.u()?, r.u()?)) } else { None };
            let most = Some(r.u()? as u32);
            let pop = if bits & 4 != 0 { Some(r.u()?) } else { None };
            if bits & 8 != 0 {
                (r.u()?, r.u()?);
            }
            let long = if bits & 16 != 0 { Some(r.u()? as u32) } else { None };
            let sum = r.part()?;
            let big = r.part()?;
            let at = at + if level > 0 { dirs } else { base };
            let x = Ref { bbox, at, len, level, base, dirs, names, most, pop, long, big: Value::Null };
            if x.here(kinds, area) && (tags.is_empty() || summed_bin(sum, tags)?) {
                let big = if big.is_empty() { Value::Array(Vec::new()) } else { serde_json::from_slice(big).map_err(|e| e.to_string())? };
                out.push(Ref { big, ..x });
            }
        }
        Ok(out)
    }
}
/// A list's first byte if it's in binary (goblin-rs kinds.rs LIST_BIN); JSON's is '['.
const LIST_BIN: u8 = 1;
/// A list in binary, as it's read: varints, and bytes.
struct Bin<'a>(&'a [u8]);
impl<'a> Bin<'a> {
    fn u(&mut self) -> Res<u64> {
        let (mut n, mut shift) = (0u64, 0);
        loop {
            let (&b, rest) = self.0.split_first().ok_or("a list cut short")?;
            self.0 = rest;
            n |= ((b & 127) as u64) << shift;
            if b < 128 {
                return Ok(n);
            }
            shift += 7;
        }
    }
    /// A zigzag varint.
    fn z(&mut self) -> Res<i64> {
        let n = self.u()?;
        Ok(if n & 1 != 0 { -((n >> 1) as i64) - 1 } else { (n >> 1) as i64 })
    }
    fn bytes(&mut self, n: usize) -> Res<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n).ok_or("a list cut short")?;
        self.0 = b;
        Ok(a)
    }
    /// Its length, then it.
    fn part(&mut self) -> Res<&'a [u8]> {
        let n = self.u()? as usize;
        self.bytes(n)
    }
    fn str(&mut self) -> Res<&'a str> {
        std::str::from_utf8(self.part()?).map_err(|e| e.to_string())
    }
}
/// summed's, of a summary in binary (goblin-rs kinds.rs compact_bin): whether it may have
/// each tag, by its key's entries.
fn summed_bin(raw: &[u8], tags: &[Tag]) -> Res<bool> {
    // (Each key's entries, where they start.)
    let mut r = Bin(raw);
    let (_types, _themes) = (r.u()?, r.u()?);
    let mut at: Vec<(&str, &[u8])> = Vec::new();
    let skip = |r: &mut Bin| -> Res<()> {
        for _ in 0..r.u()? {
            let kind = r.bytes(1)?[0];
            if kind & 3 == 2 {
                r.part()?;
            }
            for _ in 0..if kind & 4 != 0 { 4 } else { 2 } {
                r.u()?;
            }
        }
        Ok(())
    };
    for _ in 0..r.u()? {
        let k = r.str()?;
        let from = r.0;
        skip(&mut r)?;
        at.push((k, from));
    }
    for _ in 0..r.u()? {
        let keys: Vec<&str> = (0..r.u()?).map(|_| r.str()).collect::<Res<_>>()?;
        let from = r.0;
        skip(&mut r)?;
        at.extend(keys.into_iter().map(|k| (k, from)));
    }
    for t in tags {
        let Some(&(_, from)) = at.iter().find(|(k, _)| *k == t.key) else { return Ok(false) };
        let mut r = Bin(from);
        let mut any = false;
        for _ in 0..r.u()? {
            let kind = r.bytes(1)?[0];
            let fits = match kind & 3 {
                0 => false,
                2 => t.fits(r.str()?),
                _ => true,
            };
            for _ in 0..if kind & 4 != 0 { 4 } else { 2 } {
                r.u()?;
            }
            if fits {
                any = true;
                break;
            }
        }
        if !any {
            return Ok(false);
        }
    }
    Ok(true)
}

/// A ref as a list has it (goblin-rs kinds.rs): [bbox, at, length, summary, level, big(, base,
/// dirBase(, names(, most(, pop(, its coarse twin(, long))))))], its summary and big not read yet.
struct Listed<'a> {
    bbox: [f64; 4],
    at: i64,
    len: u64,
    summary: &'a RawValue,
    level: u64,
    big: &'a RawValue,
    base: Option<u64>,
    dirs: Option<u64>,
    names: Option<(u64, u64)>,
    most: Option<u64>,
    pop: Option<u64>,
    long: Option<u64>,
}
impl<'de: 'a, 'a> Deserialize<'de> for Listed<'a> {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Seen;
        impl<'de> Visitor<'de> for Seen {
            type Value = Listed<'de>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a ref")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Listed<'de>, A::Error> {
                fn must<'de, T: Deserialize<'de>, A: SeqAccess<'de>>(a: &mut A) -> Result<T, A::Error> {
                    a.next_element()?.ok_or_else(|| serde::de::Error::custom("a ref cut short"))
                }
                // (null, or not there.)
                fn may<'de, T: Deserialize<'de>, A: SeqAccess<'de>>(a: &mut A) -> Result<Option<T>, A::Error> {
                    Ok(a.next_element::<Option<T>>()?.flatten())
                }
                let a = &mut a;
                let mut l = Listed { bbox: must(a)?, at: must(a)?, len: must(a)?, summary: must(a)?, level: must(a)?, big: must(a)?, base: may(a)?, dirs: may(a)?, names: may(a)?, most: may(a)?, pop: may(a)?, long: None };
                may::<IgnoredAny, _>(a)?;
                l.long = may(a)?;
                while a.next_element::<IgnoredAny>()?.is_some() {}
                Ok(l)
            }
        }
        d.deserialize_seq(Seen)
    }
}

/// Whether a summary says there may be a record with all of these tags.
/// ([types, themes, { key: entries }, [[keys, entries]], the rest's entries]; an entry: [a
/// value, or true: others, or null: none, …].)
fn summed(summary: &Value, tags: &[Tag]) -> bool {
    let Value::Array(s) = summary else { return true };
    let (Some(own), Some(groups)) = (s.get(2), s.get(3).and_then(Value::as_array)) else { return true };
    tags.iter().all(|t| {
        let entries = own.get(&t.key).or_else(|| groups.iter().find(|g| g[0].as_array().is_some_and(|ks| ks.iter().any(|k| k == t.key.as_str()))).map(|g| &g[1])).or(s.get(4));
        entries.and_then(Value::as_array).is_some_and(|es| es.iter().any(|e| match &e[0] {
            Value::Null => false,
            Value::String(v) => t.fits(v),
            _ => true,
        }))
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_bucket_of_version_2_reads_as_version_1s_values() {
        // (kindssplit.mjs: "shop", values ["bakery"], top ref 3: no value, some value not
        // named (one "if not"), and bakery (both).)
        let mut b = vec![1, 4];
        b.extend(b"shop");
        b.extend([1, 6]);
        b.extend(b"bakery");
        b.extend([1, 3, 3, 0, 1, 1, 0, 1, 1, 1, 1, 5, 2, 1, 1, 3, 5, 6]);
        let got = super::sums_of(&b, false, 2).unwrap();
        assert_eq!(got["shop"][&3], vec![None, Some("bakery".to_string())]);
        // (The rest's: its list, then each ref's types and themes, not read.)
        let got = super::sums_of(&[0, 1, 0, 1, 0, 7, 3, 0, 1, 0, 7, 3], true, 2).unwrap();
        assert_eq!(got[""][&0], Vec::<Option<String>>::new());
    }
    #[test]
    fn a_keys_bucket_as_kindssplit_has_it() {
        // (tools/goblin/kindssplit.mjs bucketOf's, for the same.)
        assert_eq!((super::bucket_of("cuisine", 307), super::bucket_of("addr:city", 307), super::bucket_of("é", 7)), (116, 208, 2));
    }

    use super::*;

    /// A list's refs, by their place, kinds and tags; what a ref needn't say, said or not.
    #[test]
    fn a_lists_refs_that_may() {
        let sum = r#"[null,null,{"cuisine":[["ramen"],[null]]},[[["name","brand"],[[true]]]],[[null]]]"#;
        let list = format!(
            r#"[[[0,0,1,1],-5,7,{sum},0,null],[[0,0,1,1],5,8,{sum},1,{{"w1":[[1,2]]}},100,200,[3,4],9,null,[1,2],11,"more"],[[5,5,6,6],0,1,{sum},0,null],[[0,0,1,1],0,2,null,0,null,null,null,[7,8]]]"#
        );
        let dir = Ref { base: 1000, dirs: 2000, level: 1, ..Ref::block(((0, 0), Value::Null)) };
        let area = Area { bbox: [0.5, 0.5, 2.0, 2.0], outline: None, ring: false, bare: false };
        let got = |tags: &[&str], kinds: &[u64]| dir.under(list.as_bytes(), &tags.iter().map(|t| Tag::parse(t)).collect::<Vec<_>>(), kinds, &area).unwrap();
        let ats = |tags: &[&str], kinds: &[u64]| got(tags, kinds).iter().map(|r| (r.at, r.len)).collect::<Vec<_>>();
        assert_eq!(ats(&[], &[4, 7]), [(995, 7), (205, 8), (1000, 2)]);
        assert_eq!(ats(&[], &[5]), [(995, 7)]);
        assert_eq!(ats(&["cuisine=ramen", "brand=x"], &[4]), [(995, 7), (205, 8)]);
        assert!(ats(&["cuisine=pizza"], &[4]).is_empty() && ats(&["surface"], &[4]).is_empty());
        let r = &got(&[], &[4])[1];
        assert_eq!((r.level, r.base, r.dirs, r.names, r.most, r.pop, r.long), (1, 100, 200, Some((3, 4)), Some(9), None, Some(11)));
        assert_eq!(r.big, serde_json::json!({"w1": [[1, 2]]}));
        assert!(dir.under(b"[[[0,0,1,1],1]]", &[], &[], &area).is_err());
    }

    /// The same, of a list in binary (goblin-rs kinds.rs ref_bin), made here.
    #[test]
    fn a_lists_refs_in_binary() {
        fn put(b: &mut Vec<u8>, mut n: u64) {
            while n >= 128 {
                b.push(n as u8 | 128);
                n >>= 7;
            }
            b.push(n as u8);
        }
        let z = |n: i64| if n < 0 { (-2 * n - 1) as u64 } else { 2 * n as u64 };
        let s = |b: &mut Vec<u8>, t: &str| {
            put(b, t.len() as u64);
            b.extend_from_slice(t.as_bytes());
        };
        // ([types, themes, {cuisine: [ramen, null]}, [[[name, brand], [true]]]]: one key's own,
        // a group's; a value's named types and themes said once.)
        let mut sum = Vec::new();
        for n in [0, 0, 1] {
            put(&mut sum, n);
        }
        s(&mut sum, "cuisine");
        put(&mut sum, 2);
        sum.push(2);
        s(&mut sum, "ramen");
        sum.extend([0, 0, 4, 0, 0, 1, 1]);
        put(&mut sum, 1);
        put(&mut sum, 2);
        s(&mut sum, "name");
        s(&mut sum, "brand");
        sum.extend([1, 1, 0, 0]);
        // (Each: its box on the grid, at, length, level, what it says, and that; its summary, its
        // huge shapes.)
        let refs: [([i64; 4], u64, u64, u64, u64, &[u64], &str); 4] = [
            ([0, 0, 10_000_000, 10_000_000], 0, 7, 0, 0, &[3], ""),
            ([0, 0, 10_000_000, 10_000_000], 5, 8, 1, 1 | 2 | 8 | 16, &[100, 200, 3, 4, 9, 1, 2, 11], r#"{"w1":[[1,2]]}"#),
            ([50_000_000, 50_000_000, 60_000_000, 60_000_000], 0, 1, 0, 0, &[3], ""),
            ([0, 0, 10_000_000, 10_000_000], 20, 2, 0, 2, &[7, 8, 3], ""),
        ];
        let mut list = vec![1];
        put(&mut list, refs.len() as u64);
        let (mut last, mut end) = ([0i64; 4], 0i64);
        for (bx, at, len, level, bits, rest, big) in refs {
            for (v, from) in [(bx[0], last[0]), (bx[1], last[1]), (bx[2], bx[0]), (bx[3], bx[1])] {
                put(&mut list, z(v - from));
            }
            last = bx;
            put(&mut list, z(at as i64 - end));
            end = (at + len) as i64;
            for n in [len, level, bits].into_iter().chain(rest.iter().copied()) {
                put(&mut list, n);
            }
            put(&mut list, sum.len() as u64);
            list.extend_from_slice(&sum);
            s(&mut list, big);
        }
        let dir = Ref { base: 1000, dirs: 2000, level: 1, ..Ref::block(((0, 0), Value::Null)) };
        let area = Area { bbox: [0.5, 0.5, 2.0, 2.0], outline: None, ring: false, bare: false };
        let got = |tags: &[&str], kinds: &[u64]| dir.under(&list, &tags.iter().map(|t| Tag::parse(t)).collect::<Vec<_>>(), kinds, &area).unwrap();
        let ats = |tags: &[&str], kinds: &[u64]| got(tags, kinds).iter().map(|r| (r.at, r.len)).collect::<Vec<_>>();
        assert_eq!(ats(&[], &[4, 7]), [(1000, 7), (205, 8), (1020, 2)]);
        assert_eq!(ats(&[], &[5]), [(1000, 7)]);
        assert_eq!(ats(&["cuisine=ramen", "brand=x"], &[4]), [(1000, 7), (205, 8)]);
        assert!(ats(&["cuisine=pizza"], &[4]).is_empty() && ats(&["surface"], &[4]).is_empty());
        let r = &got(&[], &[4])[1];
        assert_eq!((r.level, r.base, r.dirs, r.names, r.most, r.pop, r.long, r.bbox), (1, 100, 200, Some((3, 4)), Some(9), None, Some(11), [0.0, 0.0, 1.0, 1.0]));
        assert_eq!(r.big, serde_json::json!({"w1": [[1, 2]]}));
        assert!(dir.under(&list[..list.len() - 3], &[], &[], &area).is_err());
    }
}
