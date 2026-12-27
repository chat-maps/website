// SPDX-License-Identifier: AGPL-3.0-only
//! The build's by-kind copy (js/goblin/kindsroot.js, and index.js copyRefs and fromKinds): its
//! records again, each kind's (amenity=cafe) side by side. In a big area, far less to read than
//! every tile. A tree: a root's refs, each a box, a range of kinds and what's under it.
use crate::few::By;
use crate::geometry::from_cell;
use crate::tiles::{Area, Tag, Want};
use crate::{host, Res};
use serde::Deserialize;
use serde_json::Value;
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
    file: String,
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
}
pub struct Root {
    said: Said,
    pub starts: Vec<u64>,
    refs: Vec<Ref>,
    /// Each root ref's piece: its start and length.
    pieces: Vec<(u64, u64)>,
}
/// What's under it: a block of records (level 0), or a list of more refs.
#[derive(Clone)]
pub struct Ref {
    pub bbox: [f64; 4],
    pub at: u64,
    pub len: u64,
    pub level: u64,
    pub big: Value,
    summary: Value,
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
            Ok(Ref { bbox: [w, s, e, n], at, len, level, big: said.big.remove(&(i as usize)).unwrap_or(Value::Null), summary: Value::Null, base, dirs, names: Some((lo as u64, last as u64)), most, pop, long })
        }).collect::<Res<Vec<_>>>()?;
        let mut at = 0;
        let pieces = (0..r.u()?).map(|_| { let n = r.u()?; at += n; Ok((at - n, n)) }).collect::<Res<_>>()?;
        Ok(Root { said, starts, refs, pieces })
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
        (0..self.refs.len()).filter(|&i| area.meets(&self.refs[i].bbox) && self.said.ends.get(i).is_none_or(|(a, b)| *a < to && *b >= from)).collect()
    }
    /// The pieces `refs` reads: where each starts, and its length.
    pub fn picked(&self, t: &Tag, area: &Area) -> Vec<(u64, u64)> {
        self.pick(t, area).into_iter().map(|i| self.pieces[i]).collect()
    }
    /// The root's refs in the area with a tag's kinds, and those kinds' places among its names.
    pub fn refs(&self, t: &Tag, tags: &[Tag], area: &Area, read: impl Fn(&[host::Want]) -> Res<Vec<Vec<u8>>>) -> Res<(Vec<Ref>, Vec<u64>)> {
        let from = format!("{}=", t.key);
        let pick = self.pick(t, area);
        let want: Vec<_> = pick.iter().map(|&i| host::Want { file: self.said.file.clone(), at: self.pieces[i].0, n: Some(self.pieces[i].1 as usize) }).collect();
        let (mut refs, mut kinds) = (Vec::new(), Vec::new());
        for (i, raw) in pick.into_iter().zip(read(&want)?) {
            let (summary, names): (Value, Vec<String>) = serde_json::from_slice(&raw).map_err(|e| format!("{}: {e}", self.said.file))?;
            let r = Ref { summary, ..self.refs[i].clone() };
            let lo = r.names.map_or(0, |n| n.0);
            kinds.extend((lo..).zip(&names).filter(|(_, n)| n.strip_prefix(&from).is_some_and(|v| t.fits(v))).map(|(i, _)| i));
            refs.push(r);
        }
        kinds.sort_unstable();
        kinds.dedup();
        refs.retain(|r| r.may(tags, &kinds, area));
        Ok((refs, kinds))
    }
}
#[derive(Deserialize)]
pub struct Keys {
    #[serde(default)]
    keys: HashMap<String, serde::de::IgnoredAny>,
}

impl Ref {
    /// A block that the tag index finds: with nothing said of its rows.
    pub fn block(((at, len), big): ((u64, u64), Value)) -> Ref {
        Ref { bbox: [-180.0, -90.0, 180.0, 90.0], at, len, level: 0, big, summary: Value::Null, base: 0, dirs: 0, names: None, most: None, long: None, pop: None }
    }
    /// Whether it may have a record of these kinds with all the tags, in the area.
    fn may(&self, tags: &[Tag], kinds: &[u64], area: &Area) -> bool {
        let named = self.names.is_none_or(|(lo, hi)| kinds.get(kinds.partition_point(|&k| k < lo)).is_some_and(|&k| k <= hi));
        named && area.meets(&self.bbox) && tags.iter().all(|t| self.summed(t))
    }
    /// ([types, themes, { key: entries }, [[keys, entries]], the rest's entries]; an entry: [a
    /// value, or true: others, or null: none, …].)
    fn summed(&self, t: &Tag) -> bool {
        let Value::Array(s) = &self.summary else { return true };
        let (Some(own), Some(groups)) = (s.get(2), s.get(3).and_then(Value::as_array)) else { return true };
        let entries = own.get(&t.key).or_else(|| groups.iter().find(|g| g[0].as_array().is_some_and(|ks| ks.iter().any(|k| k == t.key.as_str()))).map(|g| &g[1])).or(s.get(4));
        entries.and_then(Value::as_array).is_some_and(|es| es.iter().any(|e| match &e[0] {
            Value::Null => false,
            Value::String(v) => t.fits(v),
            _ => true,
        }))
    }
    /// The refs in its list that may.
    pub fn under(&self, raw: &[u8], tags: &[Tag], kinds: &[u64], area: &Area) -> Res<Vec<Ref>> {
        let list: Vec<Vec<Value>> = serde_json::from_slice(raw).map_err(|e| format!("the by-kind copy: {e}"))?;
        let read = |mut r: Vec<Value>| {
            let n = |v: Option<&Value>| v.and_then(Value::as_u64);
            let bbox: Vec<f64> = r.first()?.as_array()?.iter().filter_map(Value::as_f64).collect();
            let (base, dirs) = (n(r.get(6)).unwrap_or(self.base), n(r.get(7)).unwrap_or(self.dirs));
            let level = n(r.get(4))?;
            let names = r.get(8).and_then(|v| Some((v.get(0)?.as_u64()?, v.get(1)?.as_u64()?)));
            let at = r.get(1)?.as_i64()? + if level > 0 { dirs } else { base } as i64;
            Some(Ref { bbox: bbox.try_into().ok()?, at: at as u64, len: n(r.get(2))?, level, base, dirs, names, most: n(r.get(9)).map(|k| k as u32), pop: n(r.get(10)), long: n(r.get(12)).map(|k| k as u32), summary: r[3].take(), big: r[5].take() })
        };
        let refs = list.into_iter().map(read).collect::<Option<Vec<_>>>().ok_or("the by-kind copy: a list this can't read")?;
        Ok(refs.into_iter().filter(|r| r.may(tags, kinds, area)).collect())
    }
}
