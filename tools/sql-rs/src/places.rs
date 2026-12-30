// SPDX-License-Identifier: AGPL-3.0-only
//! A place by its name, as within() finds it: the first of js/shared/places.js searchPlaces,
//! over chat-maps/data-places' index (its search.js, places.js and prefixshards).
use crate::{host::Host, Res};
use std::cmp::Ordering;
use std::collections::HashMap;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

const KINDS: [&str; 23] = ["", "country", "dependency", "region", "county", "localadmin", "locality", "megacity", "city", "town", "village", "hamlet", "ski_area", "university", "park", "protected_area", "district", "neighbourhood", "suburb", "quarter", "borough", "ward", "continent"];
const ABBR: &str = include_str!("abbr.txt");
// (Codes that are words too: a region's only after a comma.)
const WORDLIKE: [&str; 21] = ["on", "me", "or", "oh", "ok", "hi", "de", "co", "la", "al", "id", "ne", "ma", "pa", "us", "mo", "mi", "ms", "in", "ar", "nu"];

pub struct Place {
    pub osm: String,
    name: String,
    kind: &'static str,
    context: String,
    pub bbox: [f64; 4],
    q: f64,
    p: f64,
    display: String,
    /// Whether the name is another of the place's (New York's NYC).
    other: bool,
}
impl Place {
    fn parse(line: &str) -> Option<Place> {
        let c: Vec<&str> = line.split('\t').collect();
        let b: Vec<f64> = c.get(4)?.split(',').map(|x| x.parse().unwrap_or(0.0)).collect();
        let round3 = |x: f64| (x * 1e3 + 0.5).floor() / 1e3;
        Some(Place {
            osm: c[0].into(),
            name: c[1].into(),
            kind: c[2].parse().ok().and_then(|k: usize| KINDS.get(k).copied()).unwrap_or(""),
            context: c[3].into(),
            bbox: [b[0], b[1], round3(b[0] + b[2]), round3(b[1] + b[3])],
            q: c.get(5)?.parse().ok()?,
            p: c.get(6)?.parse().ok()?,
            display: c.get(8).copied().unwrap_or("").into(),
            other: c.get(9) == Some(&"1"),
        })
    }
    /// Its name as shown, and the name it was found by, if another.
    fn shown(&self) -> (&str, Option<&str>) {
        if self.display.is_empty() { (&self.name, None) } else { (&self.display, Some(&self.name)) }
    }
    /// js/shared/places.js describePlace.
    pub fn describe(&self) -> String {
        let (name, matched) = self.shown();
        let kind = match self.kind {
            "localadmin" => "municipality",
            "locality" => "place",
            "megacity" => "city",
            "ski_area" => "ski area",
            "protected_area" => "protected area",
            k => k,
        };
        let notes: Vec<&str> = [matched.unwrap_or(""), kind].into_iter().filter(|s| !s.is_empty()).collect();
        let notes = if notes.is_empty() { String::new() } else { format!(" ({})", notes.join(", ")) };
        format!("{name}{notes}{}", if self.context.is_empty() { String::new() } else { format!(" · {}", self.context) })
    }
}

/// Lowercased, decomposed, without Latin, Greek and Cyrillic letters' accents, and with letters of
/// their own (ø, ß) as someone without them types them.
fn fold(s: &str) -> String {
    let lower: String = s.nfkd().collect::<String>().to_lowercase();
    let (mut out, mut after) = (String::new(), false);
    for c in lower.chars() {
        if is_combining_mark(c) {
            if !after {
                out.push(c);
            }
            continue;
        }
        after = c.is_alphabetic() && matches!(c as u32, 0x41..=0x24F | 0x250..=0x2AF | 0x370..=0x52F | 0x1D00..=0x1FFF | 0x2C60..=0x2C7F | 0x2DE0..=0x2DFF | 0xA640..=0xA69F | 0xA720..=0xA7FF | 0xAB30..=0xAB6F);
        match c {
            'ł' => out.push('l'),
            'ø' => out.push('o'),
            'đ' | 'ð' => out.push('d'),
            'ħ' => out.push('h'),
            'ı' => out.push('i'),
            'ŧ' => out.push('t'),
            'ß' => out.push_str("ss"),
            'æ' => out.push_str("ae"),
            'œ' => out.push_str("oe"),
            'þ' => out.push_str("th"),
            c => out.push(c),
        }
    }
    out
}
fn letter(c: char) -> bool {
    // (\p{L}, \p{M} or \p{N}: Rust's alphabetic has a few symbols that aren't letters, ⓐ.)
    is_combining_mark(c) || c.is_numeric() || (c.is_alphabetic() && !matches!(c as u32, 0x24B6..=0x24E9 | 0x1F130..=0x1F189))
}
pub fn normalize(s: &str) -> String {
    fold(s).split(|c| !letter(c)).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}
pub fn compact(s: &str) -> String {
    s.replace(' ', "")
}

struct Rd<'a>(&'a [u8]);
impl<'a> Rd<'a> {
    fn uint(&mut self) -> Res<usize> {
        let (mut v, mut s) = (0, 0);
        loop {
            let (&b, rest) = self.0.split_first().ok_or("the place index: cut short")?;
            self.0 = rest;
            v |= ((b & 127) as usize) << s;
            s += 7;
            if b < 128 {
                return Ok(v);
            }
        }
    }
    fn keys(&mut self, n: usize) -> Res<Vec<String>> {
        (0..n).map(|_| {
            let k = self.uint()?;
            let (a, b) = self.0.split_at_checked(k).ok_or("the place index: cut short")?;
            self.0 = b;
            Ok(String::from_utf8_lossy(a).into_owned())
        }).collect()
    }
}
fn inflate(b: &[u8]) -> Res<Vec<u8>> {
    let mut out = Vec::new();
    std::io::Read::read_to_end(&mut flate2::read::DeflateDecoder::new(b), &mut out).map_err(|e| format!("the place index: {e}"))?;
    Ok(out)
}

pub struct Index {
    file: String,
    firsts: Vec<String>,
    shards: Vec<(u64, usize)>,
    summary: HashMap<String, (u64, usize)>,
}
impl Index {
    pub fn open(h: &dyn Host) -> Res<Index> {
        let p: serde_json::Value = serde_json::from_slice(&h.read("places/latest.json", 0, None)?).map_err(|e| format!("places/latest.json: {e}"))?;
        // (Beside the pointer, whether it says so in full or not.)
        let file = format!("places/{}", p["url"].as_str().and_then(|u| u.rsplit('/').next()).ok_or("places/latest.json: no url")?);
        let head = h.read(&file, 0, Some(16))?;
        let n = |i: usize| u32::from_le_bytes(head[i..i + 4].try_into().unwrap()) as usize;
        if &head[..4] != b"PSHD" || n(4) != 1 {
            return Err(format!("{file}: not a place index this reads"));
        }
        let mut at = (16 + n(8)) as u64;
        let raw = inflate(&h.read(&file, at, Some(n(12)))?)?;
        at += n(12) as u64;
        let mut r = Rd(&raw);
        let mut next = |r: &mut Rd| -> Res<(u64, usize)> { let len = r.uint()?; let was = at; at += len as u64; Ok((was, len)) };
        let k = r.uint()?;
        let blobs = (0..k).map(|_| next(&mut r)).collect::<Res<Vec<_>>>()?;
        let k = r.uint()?;
        let firsts = r.keys(k)?;
        let shards = (0..k).map(|_| next(&mut r)).collect::<Res<Vec<_>>>()?;
        let k = r.uint()?;
        let prefixes = r.keys(k)?;
        let which = (0..k).map(|_| r.uint()).collect::<Res<Vec<_>>>()?;
        let summary = prefixes.into_iter().zip(which).map(|(p, w)| (p, blobs[w])).collect();
        Ok(Index { file, firsts, shards, summary })
    }

    /// The rows whose key starts with the query, or that it starts with.
    fn lookup(&self, h: &dyn Host, query: &str) -> Res<Vec<String>> {
        let query = compact(&normalize(query));
        let blobs = match self.summary.get(&query) {
            Some(&b) => vec![b],
            None => {
                let a = self.firsts.partition_point(|f| f.as_str() <= query.as_str()).max(1) - 1;
                let more = self.firsts.iter().skip(a + 1).take_while(|f| f.starts_with(&query)).count();
                self.shards.get(a..=a + more).unwrap_or(&[]).to_vec()
            }
        };
        let mut out = Vec::new();
        for (i, (at, len)) in blobs.into_iter().enumerate() {
            let raw = inflate(&h.read(&self.file, at, Some(len))?)?;
            let text = String::from_utf8_lossy(&raw);
            let (copies, rows) = columns(&text).ok_or("the place index: a block that doesn't add up")?;
            out.extend(rows.into_iter().skip(if i == 0 { 0 } else { copies }).filter(|l| {
                let key = compact(&normalize(l.split('\t').nth(1).unwrap_or("")));
                key.starts_with(&query) || query.starts_with(&key)
            }));
        }
        Ok(out)
    }

    /// data-places' searchPlaces, with js/shared/places.js's ranking: the first alone.
    fn search(&self, h: &dyn Host, text: &str) -> Res<Option<Place>> {
        let q = normalize(text);
        let c = compact(&q);
        if c.is_empty() || (c.len() == 1 && c.is_ascii()) {
            return Ok(None);
        }
        let queries: Vec<&str> = match q.strip_prefix("the ") {
            Some(rest) if !rest.is_empty() => vec![&q, rest],
            _ => vec![&q],
        };
        let mut hits: Vec<(Place, &str)> = Vec::new();
        for query in queries {
            hits.extend(self.lookup(h, query)?.iter().filter_map(|l| Place::parse(l)).filter(|p| matches(p, query)).map(|p| (p, query)));
        }
        let exact: Vec<bool> = hits.iter().map(|(p, q)| compact(&normalize(&p.name)) == compact(q)).collect();
        // (Too big to map: rarely what's meant before its whole name; and of two about as well
        // known, the other.)
        let adjust = |i: usize| {
            let p = &hits[i].0;
            if !big(p) {
                0.0
            } else if !exact[i] {
                -50.0
            } else if hits.iter().zip(&exact).any(|((o, _), e)| *e && !big(o) && o.q >= p.q - 3.0) {
                -40.0
            } else {
                0.0
            }
        };
        let scores: Vec<f64> = (0..hits.len()).map(|i| score(&hits[i].0, hits[i].1) + adjust(i)).collect();
        // (By osm as JS compares strings; those here are ASCII.)
        let best = (0..hits.len()).min_by(|&a, &b| scores[b].partial_cmp(&scores[a]).unwrap_or(Ordering::Equal).then_with(|| hits[a].0.osm.cmp(&hits[b].0.osm)));
        Ok(best.map(|i| hits.swap_remove(i).0))
    }

    /// The place whose name is a letter or two from one that's none's: of those that begin as it
    /// does, by the index's lists. (A short one has only the best known: so first, of the shortest
    /// beginning that has none, all there are. Each is a small read.)
    pub fn near(&self, h: &dyn Host, text: &str) -> Res<Option<Place>> {
        // (Its name alone: Tornto, of Tornto, Ontario.)
        let name = normalize(text.split(',').next().unwrap_or(""));
        let c: Vec<char> = compact(&name).chars().collect();
        let starts = |n: usize| c[..n].iter().collect::<String>();
        let (short, whole): (Vec<usize>, Vec<usize>) = (2..c.len()).partition(|&n| self.summary.contains_key(&starts(n)));
        for n in whole.into_iter().take(1).chain(short.into_iter().rev()) {
            let starts = starts(n);
            let mut all: Vec<Place> = self.lookup(h, &starts)?.iter().filter_map(|l| Place::parse(l)).collect();
            all.sort_by(|a, b| b.q.total_cmp(&a.q));
            let names: Vec<String> = all.iter().map(|p| normalize(&p.name)).collect();
            if let Some(i) = crate::hints::nearest(&name, names.iter().map(String::as_str)).and_then(|n| names.iter().position(|x| x == n)) {
                return Ok(Some(all.swap_remove(i)));
            }
        }
        Ok(None)
    }

    /// The place a name finds first; an error, one it finds only by a word cut short.
    pub fn called(&self, h: &dyn Host, text: &str) -> Res<Option<Place>> {
        let w = normalize(text);
        let code = if WORDLIKE.contains(&w.as_str()) { None } else { region_of(&w) };
        let found = match code {
            // (A region's code alone, "bc": the region first.)
            Some(code) => self.search(h, code)?.filter(|p| { let (n, m) = p.shown(); normalize(n) == code || m.is_some_and(|m| normalize(m) == code) }),
            None => None,
        };
        let found = match found {
            None => self.search(h, text)?,
            f => f,
        };
        if let Some(p) = found.as_ref().filter(|p| cut_short(text, p)) {
            return Err(format!("no place called \"{text}\" (the nearest name: {}). Its whole name, or its OSM id ('r62149')", p.describe()));
        }
        Ok(found)
    }
}

/// A block's lines, stored by column, and how many are copies of another's (first).
fn columns(text: &str) -> Option<(usize, Vec<String>)> {
    let mut parts = text.split('\n');
    let copies = parts.next()?.parse().ok()?;
    let n: usize = parts.next()?.parse().ok()?;
    let widths = (0..n).map(|_| parts.next()?.parse::<usize>().ok()).collect::<Option<Vec<_>>>()?;
    let mut rows = vec![String::new(); n];
    for i in 0..widths.iter().copied().max().unwrap_or(0) {
        for (r, &w) in widths.iter().enumerate() {
            if i < w {
                if i > 0 {
                    rows[r].push('\t');
                }
                rows[r].push_str(parts.next()?);
            }
        }
    }
    Some((copies, rows))
}

fn region_of(code: &str) -> Option<&'static str> {
    ABBR.trim().split('|').filter_map(|x| x.split_once(' ')).filter(|(c, _)| *c == code).map(|(_, n)| n).last()
}

fn matches(p: &Place, query: &str) -> bool {
    let name = normalize(&p.name);
    if compact(&name).starts_with(&compact(query)) {
        return true;
    }
    let Some(rest) = query.strip_prefix(&name).and_then(|r| r.strip_prefix(' ')) else { return false };
    let context = normalize(&p.context);
    let context: Vec<&str> = context.split(' ').collect();
    rest.split(' ').all(|t| context.iter().any(|w| w.starts_with(t)) || region_of(t).is_some_and(|r| r.split(' ').all(|w| context.contains(&w))))
}

fn score(p: &Place, query: &str) -> f64 {
    let name = normalize(&p.name);
    // (JS's lengths, in UTF-16.)
    let typed = compact(query).encode_utf16().count() as f64;
    let mut s = p.q * 3.0 + p.p * 0.6 + if format!("{name} ").starts_with(&format!("{query} ")) { 1.0 } else { 0.0 };
    if compact(&name) == compact(query) {
        s += (30.0 * (typed - 1.0)).min(120.0);
    }
    if p.other {
        s -= other_name_loss(typed, compact(&name).encode_utf16().count() as f64);
    }
    s
}

/// What a match by another of a place's names loses to one by its own (data-places' otherNameLoss).
fn other_name_loss(typed: f64, length: f64) -> f64 {
    if typed < length { 55.0 + 60.0 * (1.0 - typed / length) } else { (20.0 * (typed - 1.0)).min(55.0) }
}

fn big(p: &Place) -> bool {
    let [w, s, e, n] = p.bbox;
    (e - w) * 111.0 * (((s + n) / 2.0) * std::f64::consts::PI / 180.0).cos() * (n - s) * 111.0 > 20000.0
}

/// Whether a place was found by a query that stops partway through a word of its name (Europe:
/// European Business School).
fn cut_short(query: &str, p: &Place) -> bool {
    let q = normalize(query);
    let q = q.strip_prefix("the ").unwrap_or(&q);
    let (name, matched) = p.shown();
    !q.is_empty() && [Some(name), matched].into_iter().flatten().filter(|n| !n.is_empty()).all(|n| {
        normalize(n).strip_prefix(q).is_some_and(|rest| !rest.is_empty() && !rest.starts_with(' '))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A place by another of its names (the index's last column) comes after one by its own,
    /// unless that one is far less known.
    #[test]
    fn another_name_counts_for_less_than_its_own() {
        let lines = [
            "r304938\tIslamic Republic of Iran\t1\t\t44.032,24.835,19.301,14.947\t73\t79\tQ794\tIran\t1",
            "r299133\tIceland\t1\t\t-25.014,63.086,12.209,4.267\t67\t55\tQ189",
            "r299133\tÍsland\t1\t\t-25.014,63.086,12.209,4.267\t67\t55\tQ189\tIceland",
            "r7485368\tCity of London\t8\tOntario, Canada\t-81.391,42.825,0.284,0.248\t57\t55\tQ92561\tLondon\t1",
            "r51800\tCity of London\t8\tEngland, United Kingdom\t-0.114,51.507,0.041,0.016\t59\t40\tQ23311",
            "r111968\tFrisco\t8\tCalifornia, United States\t-123.174,37.64,0.893,0.29\t64\t59\tQ62\tSan Francisco\t1",
            "r6579857\tFrisco\t8\tTexas, United States\t-96.923,33.081,0.19,0.139\t54\t53\tQ128269",
            "r7888990\tBombay\t8\tMaharashtra, India\t72.776,18.892,0.206,0.377\t64\t70\tQ1156\tMumbai\t1",
            "r175531\tBombay\t9\tNew York, United States\t-74.6,44.9,0.1,0.1\t30\t31\tQ3464892",
        ];
        let first = |query: &str| {
            let of = lines.iter().filter_map(|l| Place::parse(l)).filter(|p| matches(p, query));
            of.max_by(|a, b| score(a, query).total_cmp(&score(b, query))).unwrap().describe()
        };
        assert_eq!(first("isl"), "Iceland (Ísland, country)");
        assert_eq!(first("islamic"), "Iran (Islamic Republic of Iran, country)");
        assert_eq!(first("city of london"), "City of London (city) · England, United Kingdom");
        assert_eq!(first("frisco"), "Frisco (city) · Texas, United States");
        assert_eq!(first("frisco california"), "San Francisco (Frisco, city) · California, United States");
        assert_eq!(first("bombay"), "Mumbai (Bombay, city) · Maharashtra, India");
    }
}
