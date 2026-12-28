// SPDX-License-Identifier: AGPL-3.0-only
//! The name index (js/goblin/names.js; goblin-rs names writes it): sorted keys in zstd blocks,
//! found by lists of the blocks' first keys, so a name or an address is a block or two.
use crate::classes::{is_in, ACCENTED, MARK, WORD};
use crate::host::{Host, Want};
use crate::jsmath::round;
use crate::mercator::{lat_from_y, lon_from_x};
use crate::unpack::{unpack, Dicts};
use crate::Res;
use rayon::prelude::*;
use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use unicode_normalization::UnicodeNormalization;

/// (names.js NAME_TAGS.)
pub const NAME_TAGS: [&str; 10] = ["name", "alt_name", "loc_name", "short_name", "official_name", "old_name", "brand", "iata", "icao", "faa"];
/// The zoom of the address tables' cells (names.js LOCAL_ZOOM).
pub const ZOOM: u32 = 10;
/// The most characters of blocks kept decoded: a join's inner reads are of the same few.
const KEPT: usize = 256 << 20;

const FINALS: [&str; 27] = ["ᄀ", "ᄁ", "ᄀᄉ", "ᄂ", "ᄂᄌ", "ᄂᄒ", "ᄃ", "ᄅ", "ᄅᄀ", "ᄅᄆ", "ᄅᄇ", "ᄅᄉ", "ᄅᄐ", "ᄅᄑ", "ᄅᄒ", "ᄆ", "ᄇ", "ᄇᄉ", "ᄉ", "ᄊ", "ᄋ", "ᄌ", "ᄎ", "ᄏ", "ᄐ", "ᄑ", "ᄒ"];
/// A name as the index's keys have it (js/shared/filters.js norm, trimmed).
pub fn norm(s: &str) -> String {
    if s.is_ascii() {
        let mut out = String::with_capacity(s.len());
        for c in s.bytes().filter(|&c| c != b'\'' && c != b'`') {
            if c.is_ascii_alphanumeric() {
                out.push(c.to_ascii_lowercase() as char);
            } else if !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
        }
        out.truncate(out.trim_end().len());
        return out;
    }
    let d: String = s.nfkd().collect();
    let mut t = String::with_capacity(d.len());
    // (Accents: the marks right after a Latin, Greek or Cyrillic letter.)
    let mut accents = false;
    for c in d.chars() {
        // (No mark is before U+0300: most characters need no search.)
        if accents && c >= '\u{300}' && is_in(c, &MARK) {
            continue;
        }
        accents = c.is_ascii_alphabetic() || !c.is_ascii() && is_in(c, &ACCENTED);
        match c as u32 {
            n @ 0x11A8..=0x11C2 => t.push_str(FINALS[(n - 0x11A8) as usize]),
            _ => t.push(c),
        }
    }
    let t = t.to_lowercase().replace(['\'', '’', '`'], "");
    let mut out = String::with_capacity(t.len());
    for c in t.chars() {
        if c.is_ascii_alphanumeric() || !c.is_ascii() && is_in(c, &WORD) {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with(' ') {
            out.push(' ');
        }
    }
    out.truncate(out.trim_end().len());
    out
}

/// As JS sorts text, by UTF-16 units: a character past U+FFFF before U+E000 and on.
fn cmp16(a: &str, b: &str) -> Ordering {
    match a.bytes().zip(b.bytes()).find(|(x, y)| x != y) {
        None => a.len().cmp(&b.len()),
        Some((x, y)) if x >= 0xEE && y >= 0xEE && (x >= 0xF0) != (y >= 0xF0) => y.cmp(&x),
        Some((x, y)) => x.cmp(&y),
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Table {
    Names,
    Words,
    Addresses,
    // (Before it, till no build has them:)
    AddrAll,
    AddrCell,
    AddrSt,
    Cross,
    Towns,
}
use Table::*;
impl Table {
    pub fn name(self) -> &'static str {
        match self { Names => "names", Words => "words", Addresses => "addresses", AddrAll => "addrall", AddrCell => "addrcell", AddrSt => "addrst", Cross => "cross", Towns => "towns" }
    }
}

// A row's fields: which is which, by its table's.
pub const NAME: usize = 0; // an address's number, a crossing's a
pub const ALSO: usize = 1; // an address's street, a crossing's b, a town's region
pub const KIND: usize = 2; // a town's country
pub const ADDR: usize = 3; // an address's city
pub const TOWN: usize = 4;
pub const FLAGS: usize = 5;
pub const AREA: usize = 6;
pub const TAGGED: usize = 7;
pub const OSM: usize = 8;
const X: usize = 9;
const Y: usize = 10;
const NUMBERS: usize = 11;
const NOT: usize = 12;
const KINDS: usize = 13;
/// Each field of a row's line after its key, in order (names.js NAME_FIELDS and the rest).
fn fields(t: Table) -> &'static [usize] {
    match t {
        Names | Words => &[NAME, ALSO, KIND, FLAGS, AREA, ADDR, NOT, X, Y, TOWN, TAGGED, OSM],
        AddrAll | AddrCell => &[NAME, ALSO, ADDR, OSM, KIND, X, Y, TOWN],
        AddrSt => &[ALSO, TOWN, NUMBERS],
        Addresses => &[ALSO, ADDR, KINDS, TOWN, NUMBERS],
        Cross => &[NAME, ALSO, X, Y, TOWN],
        Towns => &[NAME, NOT, X, Y, ALSO, KIND],
    }
}

type Span = (u32, u32);
#[derive(Clone, Copy, Default)]
pub struct Row {
    key: Span,
    f: [Span; 9],
    /// 1e-7 degrees.
    pub x: i32,
    pub y: i32,
}
/// A block's rows: their text, and where in it each field is.
pub struct Chunk {
    text: String,
    pub rows: Vec<Row>,
}
impl Chunk {
    pub fn key(&self, r: &Row) -> &str {
        &self.text[r.key.0 as usize..r.key.1 as usize]
    }
    pub fn get(&self, r: &Row, field: usize) -> &str {
        &self.text[r.f[field].0 as usize..r.f[field].1 as usize]
    }

    fn parse(mut text: String, t: Table) -> Res<Chunk> {
        let bad = || format!("the name index: a line of {} that isn't a row", t.name());
        let base = text.len();
        // (Keys whole, and streets as their keys say them: after the block's own text.)
        let mut more = String::new();
        let mut rows = Vec::with_capacity(text.len() / 40);
        let mut prev = (0usize, 0usize);
        let mut at = 0;
        for line in text.split('\n') {
            let start = at;
            at += line.len() + 1;
            let (shared, rest) = line.split_once('\t').ok_or_else(bad)?;
            let mut shared: usize = shared.parse().map_err(|_| bad())?;
            let mut keep = 0;
            if more.is_char_boundary(prev.0 + shared) && more[prev.0..].as_bytes().iter().take(shared).all(u8::is_ascii) {
                keep = shared;
            } else {
                for c in more[prev.0..prev.1].chars() {
                    if shared < c.len_utf16() {
                        break;
                    }
                    shared -= c.len_utf16();
                    keep += c.len_utf8();
                }
            }
            // (1 left: the first half of a pair, which the row's own text has as U+FFFD.)
            if prev.0 + keep > prev.1 || (keep < shared && shared > 1) {
                return Err(bad());
            }
            let k0 = more.len();
            more.extend_from_within(prev.0..prev.0 + keep);
            let mut pos = start + line.len() - rest.len();
            let mut each = rest.split('\t');
            more.push_str(each.next().unwrap_or(""));
            prev = (k0, more.len());
            pos += more.len() - k0 - keep + 1;
            let mut all = [(0u32, 0u32); 14];
            for (&f, v) in fields(t).iter().zip(each) {
                all[f] = (pos as u32, (pos + v.len()) as u32);
                pos += v.len() + 1;
            }
            let of = |f: usize| &text[all[f].0 as usize..all[f].1 as usize];
            let int = |f: usize| of(f).parse::<i64>().ok();
            let (x, y, numbers) = (int(X), int(Y), all[NUMBERS]);
            let key = more[k0..].to_string();
            let mut said = |s: &str, field: &mut Span| {
                if field.0 == field.1 {
                    *field = ((base + more.len()) as u32, (base + more.len() + s.len()) as u32);
                    more.push_str(s);
                }
            };
            // (An area's start, "0a~": not of the key's own.)
            let own = key.split_once('~').map_or(&key[..], |k| k.1);
            let (cell, name) = if t == Words { ("", own) } else if matches!(t, Addresses | AddrCell | AddrSt) { own.split_once('|').ok_or_else(bad)? } else { ("", own) };
            match t {
                AddrAll | AddrCell => {
                    let (number, street) = name.split_once(' ').unwrap_or((name, ""));
                    said(number, &mut all[NAME]);
                    said(&titled(street), &mut all[ALSO]);
                }
                Addresses | AddrSt => said(&titled(name), &mut all[ALSO]),
                Cross => {
                    let (a, b) = name.split_once('|').ok_or_else(bad)?;
                    said(&titled(a), &mut all[NAME]);
                    said(&titled(b), &mut all[ALSO]);
                }
                _ => {}
            }
            let (cx, cy) = if t == Words { quad_corner(own.rsplit_once('|').ok_or_else(bad)?.1).ok_or_else(bad)? } else if cell.is_empty() { (0, 0) } else { corner(cell).ok_or_else(bad)? };
            let mut row = Row { key: ((base + prev.0) as u32, (base + prev.1) as u32), ..Default::default() };
            row.f.copy_from_slice(&all[..9]);
            if matches!(t, Addresses | AddrSt) {
                let mut p = numbers.0;
                // (Its kinds, \x01 between: one for all its numbers, or each one's.)
                let (kinds, mut k) = (&text[..all[KINDS].1 as usize], all[KINDS].0);
                for one in text[numbers.0 as usize..numbers.1 as usize].split(' ').filter(|n| !n.is_empty()) {
                    let end = p + one.len() as u32;
                    let mut parts = one.split(',');
                    let (Some(num), Some(dx), Some(dy)) = (parts.next(), parts.next().and_then(|v| v.parse::<i64>().ok()), parts.next().and_then(|v| v.parse::<i64>().ok())) else { return Err(bad()) };
                    row.f[NAME] = (p, p + num.len() as u32);
                    row.f[OSM] = (end - parts.next().map_or(0, str::len) as u32, end);
                    if t == Addresses {
                        let len = kinds.get(k as usize..).ok_or_else(bad)?.find('\x01');
                        row.f[KIND] = (k, len.map_or(kinds.len() as u32, |n| k + n as u32));
                        k += len.map_or(0, |n| n as u32 + 1);
                    }
                    (row.x, row.y) = (e7_x(dx + cx), e7_y(dy + cy));
                    rows.push(row);
                    p = end + 1;
                }
                continue;
            }
            (row.x, row.y) = (x.map_or(0, |x| e7_x(x + cx)), y.map_or(0, |y| e7_y(y + cy)));
            rows.push(row);
        }
        // (A space or a comma in a number, as they're written.)
        if t == Addresses && text.contains(['\x01', '\x02']) {
            text = text.replace('\x01', " ").replace('\x02', ",");
        }
        text.push_str(&more);
        Ok(Chunk { text, rows })
    }
}
fn e7_x(c: i64) -> i32 {
    round(lon_from_x((c * 64) as f64) * 1e7) as i32
}
fn e7_y(c: i64) -> i32 {
    round(lat_from_y((c * 64) as f64) * 1e7) as i32
}
/// A street as most are written ("dekay street", "Dekay Street"): one that's this isn't said.
fn titled(k: &str) -> String {
    let (mut out, mut first) = (String::with_capacity(k.len()), true);
    for c in k.chars() {
        if first { out.extend(c.to_uppercase()) } else { out.push(c) }
        first = c.is_whitespace();
    }
    out
}
/// A cell's ("z/x/y") west and south, in the map's cells.
fn corner(cell: &str) -> Option<(i64, i64)> {
    let mut p = cell.split('/').map(|n| n.parse::<i64>().ok());
    let (z, x, y) = (p.next()??, p.next()??, p.next()??);
    let side = 1i64 << 26i64.checked_sub(z).filter(|s| (0..=26).contains(s))?;
    Some((x * side - (1 << 25), (1 << 25) - (y + 1) * side))
}

/// A quadkey's cell's west and south, in the map's cells.
fn quad_corner(q: &str) -> Option<(i64, i64)> {
    let (x, y) = q.bytes().try_fold((0i64, 0i64), |(x, y), b| (b'0'..=b'3').contains(&b).then(|| (x << 1 | (b & 1) as i64, y << 1 | (b >> 1 & 1) as i64)))?;
    corner(&format!("{}/{x}/{y}", q.len()))
}
/// The quadkeys of a few cells that cover a box, as fine as they can be: at most `most` of
/// them, none finer than `zoom`, those `near` takes.
pub fn cover(b: [f64; 4], zoom: usize, most: usize, near: impl Fn(&[f64; 4]) -> bool) -> Vec<String> {
    let mut at = vec![(String::new(), 0i64, 0i64)];
    for z in 1..=zoom {
        let lat = |y: i64| (std::f64::consts::PI * (1.0 - 2.0 * y as f64 / (1i64 << z) as f64)).sinh().atan() * 180.0 / std::f64::consts::PI;
        let lon = |x: i64| x as f64 / (1i64 << z) as f64 * 360.0 - 180.0;
        let next: Vec<_> = at.iter().flat_map(|(q, x, y)| (0..4i64).map(move |k| (format!("{q}{k}"), x << 1 | k & 1, y << 1 | k >> 1))).filter(|(_, x, y)| {
            // (A little more than the cell: its rows' points are the map's grid's.)
            let c = [lon(*x) - 1e-5, lat(y + 1) - 1e-5, lon(x + 1) + 1e-5, lat(*y) + 1e-5];
            c[0] <= b[2] && c[2] >= b[0] && c[1] <= b[3] && c[3] >= b[1] && near(&c)
        }).collect();
        if next.len() > most {
            break;
        }
        at = next;
    }
    at.into_iter().map(|c| c.0).collect()
}

/// The cell at ZOOM a point is in.
pub fn cell_of(lon: f64, lat: f64) -> (i64, i64) {
    let n = (1i64 << ZOOM) as f64;
    let r = lat.clamp(-85.0, 85.0) * std::f64::consts::PI / 180.0;
    let at = |v: f64| (v * n).floor().clamp(0.0, n - 1.0) as i64;
    (at((lon + 180.0) / 360.0), at((1.0 - (r.tan() + 1.0 / r.cos()).ln() / std::f64::consts::PI) / 2.0))
}
pub fn cell_box(x: i64, y: i64) -> [f64; 4] {
    let k = (1i64 << ZOOM) as f64;
    let lat = |y: i64| (std::f64::consts::PI * (1.0 - 2.0 * y as f64 / k)).sinh().atan() * 180.0 / std::f64::consts::PI;
    [x as f64 / k * 360.0 - 180.0, lat(y + 1), (x + 1) as f64 / k * 360.0 - 180.0, lat(y)]
}

/// Where a block, or a list of them, is: its first key, and its bytes in its table.
#[derive(Clone, Debug)]
pub struct Entry {
    key: String,
    at: u64,
    pub n: usize,
}
impl Entry {
    /// Where it starts in its table.
    pub fn place(&self) -> u64 {
        self.at
    }
}
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum Listed {
    At(u64),
    One(String, usize),
}
/// A list: its first's offset, then each one's first key and length.
fn entries(list: Vec<Listed>) -> Vec<Entry> {
    let (mut at, mut out) = (0, Vec::with_capacity(list.len()));
    for l in list {
        match l {
            Listed::At(a) => at = a,
            Listed::One(key, n) => {
                out.push(Entry { key, at, n });
                at += n as u64;
            }
        }
    }
    out
}
/// Those that can hold keys that start with `p`: from the last that starts before it.
fn span<'a>(list: &'a [Entry], p: &str) -> &'a [Entry] {
    let end = format!("{p}\u{ffff}");
    let a = list.partition_point(|e| cmp16(&e.key, p).is_lt()).saturating_sub(1);
    let b = list.partition_point(|e| cmp16(&e.key, &end).is_lt()).max(1).min(list.len());
    &list[a.min(b)..b]
}

struct Listing {
    /// Where each of its files starts.
    starts: Vec<u64>,
    levels: usize,
    pages: Vec<Entry>,
}
pub struct Area {
    pub id: String,
    pub bbox: [f64; 4],
}
#[derive(Default)]
struct Kept(HashMap<(Table, u64), Arc<Chunk>>, usize);
pub struct Names {
    host: Arc<dyn Host>,
    tables: HashMap<&'static str, Listing>,
    pub areas: Vec<Area>,
    kinds: Vec<String>,
    addr_kinds: Vec<String>,
    pub area_steps: f64,
    /// Its blocks by columns (names-10).
    columns: bool,
    town_width: usize,
    dicts: Dicts,
    lists: Mutex<HashMap<(Table, u64), Arc<Vec<Entry>>>>,
    chunks: Mutex<Kept>,
    towns: Mutex<HashMap<String, Arc<[String; 3]>>>,
}
impl Names {
    pub fn open(host: Arc<dyn Host>) -> Res<Names> {
        #[derive(serde::Deserialize)]
        struct Index {
            format: String,
            #[serde(default)]
            cells: bool,
            #[serde(default)]
            addrids: bool,
            #[serde(default)]
            kinds: Vec<String>,
            #[serde(default)]
            addrkinds: Vec<String>,
            #[serde(default)]
            areas: Vec<IndexArea>,
            tables: HashMap<String, IndexTable>,
        }
        #[derive(serde::Deserialize)]
        struct IndexArea {
            id: String,
            #[serde(rename = "box")]
            bbox: [f64; 4],
        }
        #[derive(serde::Deserialize)]
        struct IndexTable {
            #[serde(default)]
            starts: Vec<u64>,
            #[serde(default)]
            levels: usize,
            #[serde(default)]
            both: bool,
            #[serde(default)]
            ids: bool,
            pages: Vec<Listed>,
        }
        let b = host.read("names/index.json", 0, None)?;
        #[derive(serde::Deserialize)]
        struct Format {
            format: String,
        }
        let f: Format = serde_json::from_slice(&b).map_err(|e| format!("the name index: {e}"))?;
        let steps = match &f.format[..] {
            "names-8" | "names-9" | "names-10" => 8.0,
            f => return Err(format!("the name index: unknown format {f}: this reads names-8 to names-10")),
        };
        let mut ix: Index = serde_json::from_slice(&b).map_err(|e| format!("the name index: {e}"))?;
        let old = !ix.cells || !ix.addrids || ix.addrkinds.is_empty() || ix.tables.get("names").is_none_or(|t| !t.ids) || !ix.tables.contains_key("towns") || ix.tables.get("cross").is_some_and(|t| !t.both);
        if old {
            return Err(format!("the name index: an older build ({}) than this reads", ix.format));
        }
        let mut tables = HashMap::new();
        for t in [Names, Words, Addresses, AddrAll, AddrCell, AddrSt, Cross, Towns] {
            if let Some(i) = ix.tables.remove(t.name()) {
                let mut at = 0;
                let starts = i.starts.iter().map(|d| { at += d; at }).collect();
                tables.insert(t.name(), Listing { starts, levels: i.levels.max(1), pages: entries(i.pages) });
            }
        }
        let areas = if ix.areas.is_empty() { vec![Area { id: String::new(), bbox: [-180.0, -90.0, 180.0, 90.0] }] } else { ix.areas.into_iter().map(|a| Area { id: a.id, bbox: a.bbox }).collect() };
        let town_width = tables.get("towns").and_then(|t: &Listing| t.pages.first()).map_or(0, |p| p.key.len());
        Ok(Names { host, tables, areas, kinds: ix.kinds, addr_kinds: ix.addrkinds, area_steps: steps, columns: f.format == "names-10", town_width, dicts: Dicts::default(), lists: Default::default(), chunks: Default::default(), towns: Default::default() })
    }

    /// How long the words table's keys' quadkeys are.
    pub fn word_zoom(&self) -> usize {
        self.tables.get("words").and_then(|l| l.pages.first()).and_then(|p| p.key.rsplit_once('|')).map_or(0, |k| k.1.len())
    }
    pub fn has(&self, t: Table) -> bool {
        self.tables.contains_key(t.name())
    }
    fn table(&self, t: Table) -> Res<&Listing> {
        self.tables.get(t.name()).ok_or_else(|| format!("this name index has no {} table (an older build?)", t.name()))
    }
    fn wants(&self, t: Table, l: &Listing, each: &[&Entry]) -> Vec<Want> {
        each.iter().map(|e| {
            let i = l.starts.partition_point(|s| *s <= e.at).saturating_sub(1);
            let file = if i == 0 { format!("names/{}.bin", t.name()) } else { format!("names/{}.{i}.bin", t.name()) };
            Want { file, at: e.at - l.starts.get(i).copied().unwrap_or(0), n: Some(e.n) }
        }).collect()
    }

    /// The blocks that can hold keys starting with each prefix; their lists read together.
    pub fn blocks(&self, t: Table, prefixes: &[String]) -> Res<Vec<Vec<Entry>>> {
        let l = self.table(t)?;
        let mut at: Vec<Vec<Entry>> = prefixes.iter().map(|p| span(&l.pages, p).to_vec()).collect();
        for _ in 0..l.levels {
            let mut had = self.lists.lock().unwrap();
            let mut need: Vec<&Entry> = at.iter().flatten().filter(|e| !had.contains_key(&(t, e.at))).collect();
            need.sort_by_key(|e| e.at);
            need.dedup_by_key(|e| e.at);
            for (e, b) in need.iter().zip(self.host.read_all(&self.wants(t, l, &need))?) {
                let list: Vec<Listed> = serde_json::from_slice(&unpack(&*self.host, &self.dicts, &b)?).map_err(|e| format!("the name index: {e}"))?;
                had.insert((t, e.at), Arc::new(entries(list)));
            }
            at = at.iter().zip(prefixes).map(|(es, p)| {
                // (The lists as one, and of that those that can.)
                let lists: Vec<&Arc<Vec<Entry>>> = es.iter().map(|e| &had[&(t, e.at)]).collect();
                match &lists[..] {
                    [one] => span(one, p).to_vec(),
                    many => span(&many.iter().flat_map(|l| l.iter().cloned()).collect::<Vec<_>>(), p).to_vec(),
                }
            }).collect();
        }
        Ok(at)
    }

    /// Blocks' rows, read together, and decoded on every core.
    pub fn read(&self, t: Table, blocks: &[Entry]) -> Res<Vec<Arc<Chunk>>> {
        let l = self.table(t)?;
        let mut out: Vec<Option<Arc<Chunk>>> = {
            let k = self.chunks.lock().unwrap();
            blocks.iter().map(|b| k.0.get(&(t, b.at)).cloned()).collect()
        };
        // (Each once: cells side by side are often in one.)
        let mut asked = HashMap::new();
        let left: Vec<usize> = (0..blocks.len()).filter(|&i| out[i].is_none() && *asked.entry(blocks[i].at).or_insert(i) == i).collect();
        if !left.is_empty() {
            let each: Vec<&Entry> = left.iter().map(|&i| &blocks[i]).collect();
            let bytes = self.host.read_all(&self.wants(t, l, &each))?;
            let got = bytes.into_par_iter().map(|b| {
                let b = unpack(&*self.host, &self.dicts, &b)?;
                let text = if self.columns { crate::blockcols::decode(&b) } else { String::from_utf8(b).ok() }.ok_or("the name index: a block that isn't one")?;
                Ok(Arc::new(Chunk::parse(text, t)?))
            }).collect::<Res<Vec<_>>>()?;
            let mut k = self.chunks.lock().unwrap();
            for (i, c) in left.into_iter().zip(got) {
                let size = c.text.len() + c.rows.len() * size_of::<Row>();
                if k.1 + size > KEPT {
                    *k = Default::default();
                }
                if k.0.insert((t, blocks[i].at), c.clone()).is_none() {
                    k.1 += size;
                }
                out[i] = Some(c);
            }
            for i in 0..blocks.len() {
                if out[i].is_none() {
                    out[i] = out[asked[&blocks[i].at]].clone();
                }
            }
        }
        Ok(out.into_iter().flatten().collect())
    }

    /// A kind as OSM has it: a common one is written as its number.
    pub fn kind<'a>(&'a self, t: Table, v: &'a str) -> &'a str {
        let of = if matches!(t, Names | Words) { &self.kinds } else { &self.addr_kinds };
        if v.contains('=') { v } else { usize::from_str_radix(v, 36).ok().and_then(|i| of.get(i)).map_or("", String::as_str) }
    }

    /// Towns by their ids: each one's name, region and country.
    pub fn towns(&self, ids: &[&str]) -> Res<()> {
        let mut had = self.towns.lock().unwrap();
        let mut need: Vec<&str> = ids.iter().copied().filter(|i| !i.is_empty() && !had.contains_key(*i)).collect();
        need.sort_unstable();
        need.dedup();
        if need.is_empty() {
            return Ok(());
        }
        let keys: Vec<String> = need.iter().map(|i| format!("{i:0>w$}", w = self.town_width)).collect();
        let mut blocks: Vec<Entry> = self.blocks(Towns, &keys)?.into_iter().flatten().collect();
        blocks.sort_by_key(|b| b.at);
        blocks.dedup_by_key(|b| b.at);
        let chunks = self.read(Towns, &blocks)?;
        for (id, key) in need.iter().zip(&keys) {
            // (Two, where the key starts a block.)
            let i = blocks.partition_point(|b| cmp16(&b.key, key).is_le());
            let found = chunks[i.saturating_sub(2)..i.min(chunks.len())].iter().find_map(|c| {
                let r = &c.rows[c.rows.binary_search_by(|r| cmp16(c.key(r), key)).ok()?];
                Some([NAME, ALSO, KIND].map(|f| c.get(r, f).to_string()))
            });
            had.insert(id.to_string(), Arc::new(found.unwrap_or_default()));
        }
        Ok(())
    }
    pub fn town(&self, id: &str) -> Option<Arc<[String; 3]>> {
        self.towns.lock().unwrap().get(id).cloned()
    }
}

/// An id as pois has it, from the index's ("w1a2b": "w59699").
pub fn osm_of(v: &str) -> Cow<'_, str> {
    let v = v.split(';').next().unwrap_or("");
    match v.get(1..).and_then(|n| u64::from_str_radix(n, 36).ok()) {
        Some(n) => format!("{}{n}", &v[..1]).into(),
        None => "".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_as_keys() {
        for (a, b) in [("McDonald's", "mcdonalds"), ("  Café-Bar  No. 5 ", "cafe bar no 5"), ("バス", "ハ\u{3099}ス"), ("서울", "서울"), ("", ""), ("'", ""), ("ΑΘΉΝΑΣ", "αθηνας"), ("A—B", "a b")] {
            assert_eq!(norm(a), if a == "서울" { "\u{1109}\u{1165}\u{110b}\u{116e}\u{1105}".to_string() } else { b.to_string() }, "{a}");
        }
    }
    #[test]
    fn sorted_as_js_sorts() {
        assert!(cmp16("\u{1F600}", "\u{FF21}").is_lt()); // (as UTF-8: after)
        assert!(cmp16("a", "ab").is_lt());
        assert!(cmp16("b", "ab").is_gt());
    }
    #[test]
    fn a_block() {
        // (Keys share their starts with the row before; a street its key says isn't written.)
        let c = Chunk::parse("0\t00~10/279/371|35 dekay street\t\t\tKitchener\tw1a2b\t1\t5\t7\t3\n20\ta king\t35A\tKing's\t\t\t\t0\t0\t".into(), AddrCell).unwrap();
        let [a, b] = &c.rows[..] else { panic!() };
        assert_eq!((c.get(a, NAME), c.get(a, ALSO), c.get(a, ADDR), c.get(a, TOWN)), ("35", "Dekay Street", "Kitchener", "3"));
        assert_eq!((c.key(b), c.get(b, NAME), c.get(b, ALSO), c.get(b, OSM)), ("00~10/279/371|35 deka king", "35A", "King's", ""));
        assert_eq!(osm_of(c.get(a, OSM)), "w59699");
        let c = Chunk::parse("0\t10/279/371|abbey road\t\tz\t35,1,2,w1 37,3,4,".into(), AddrSt).unwrap();
        assert_eq!(c.rows.iter().map(|r| (c.get(r, NAME), c.get(r, ALSO), c.get(r, OSM))).collect::<Vec<_>>(), [("35", "Abbey Road", "w1"), ("37", "Abbey Road", "")]);
        // (A street's numbers with one kind, and with each its own; a space and a comma in one.)
        let c = Chunk::parse("0\t10/279/371|abbey road\t\tKitchener\t1a\tz\t7\x01b\x02\x018,1,2,w1 37,3,4,w2\n14\tb\tABB\t\t\x01entrance=main\x011a\t\t1,1,1,n1 2,1,1,n2 3,1,1,w3".into(), Addresses).unwrap();
        let of = |r: &Row| [NAME, ALSO, ADDR, KIND, OSM, TOWN].map(|f| c.get(r, f).to_string());
        assert_eq!(c.rows.iter().map(of).collect::<Vec<_>>(), [
            ["7 b, 8", "Abbey Road", "Kitchener", "1a", "w1", "z"], ["37", "Abbey Road", "Kitchener", "1a", "w2", "z"],
            ["1", "ABB", "", "", "n1", ""], ["2", "ABB", "", "entrance=main", "n2", ""], ["3", "ABB", "", "1a", "w3", ""],
        ]);
        assert!(Chunk::parse("9\tx".into(), Names).is_err());
    }
}
