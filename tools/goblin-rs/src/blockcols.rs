// SPDX-License-Identifier: AGPL-3.0-only
// A name index's block by columns (names-10, #1152): its text (names.rs blocks_of: a line a
// row, fields between tabs) as each field's values side by side, numbers as bytes, so zstd
// makes it a sixth smaller; and back to the same text, to the byte. js/goblin/blockcols.js
// reads it too, and tools/sql-rs with this file.
//
// A block: its rows (a varint; all numbers so, unless they say else), its fields, then each
// field's: its place in a line, how it's written, and its values:
//   TEXT   a text (its length, then it): the values, a newline between.
//   NUMS   a list, then a text. Of the list, 0: the text's next line; else 1 more than the
//          number, its sign last (zigzag).
//   FROM_X, FROM_Y  as NUMS, but each less its town's cell's middle (towns' ids say where they
//          are: names.rs town_number), if its town's is a number. The towns come first.
//   IDS    a byte a value: 0 to 2, a node, way or relation, its number in its type's list; 3,
//          the text's next line. Then three lists (nodes', ways', relations'), and the text.
//   TOWNS  how many towns, a list of them (0: the text's next line; else 1 more than the
//          number), a list of each value's place in that, and the text.
//   NAMES  a text, as TEXT's, but of a value, \x01: the rest, then the row's key's name, each
//          word's first letter a capital; \x02 and a character: as many of its first words
//          as that character's more than a space. (The keys come first.)
//   NUMBERS  a street's ("35,120,-40,w1a2b 37,…"): how many each value has (a list), then of
//          them all the numbers (NUMS), xs and ys (NUMS), and ids (IDS). One with none: "".
// Its first byte 0: not by columns: the text, as it was.
// A list of n: a byte, how many bytes each has, plus DELTA if each is less the one before
// (zigzag); then the first (highest) byte of each, then the second of each, and so on.

pub const TEXT: u8 = 0;
pub const NUMS: u8 = 1;
pub const FROM_X: u8 = 2;
pub const FROM_Y: u8 = 3;
pub const IDS: u8 = 4;
pub const TOWNS: u8 = 5;
pub const NAMES: u8 = 6;
pub const NUMBERS: u8 = 7;
const DELTA: u8 = 16;
/// The biggest number a list has: JS's, with room for a zigzag's bit and a difference's.
const BIG: i64 = 1 << 49;

/// How each field of a table's lines is written (the first: the characters shared).
fn fields(table: &str) -> &'static [u8] {
    match table {
        "names" => &[NUMS, TEXT, NAMES, TEXT, TEXT, NUMS, NUMS, TEXT, TEXT, FROM_X, FROM_Y, TOWNS, NUMS, IDS],
        "namesall" => &[NUMS, TEXT, NAMES, TEXT, TEXT, NUMS, NUMS, TEXT, TEXT, FROM_X, FROM_Y, TOWNS],
        "local" => &[NUMS, TEXT, NAMES, TEXT, TEXT, NUMS, NUMS, TEXT, TEXT, NUMS, NUMS, TOWNS],
        "tiers" => &[NUMS, TEXT, TEXT, TEXT, TEXT, NUMS, NUMS, TEXT, TEXT, NUMS, NUMS, TOWNS],
        "cross" => &[NUMS, TEXT, TEXT, TEXT, FROM_X, FROM_Y, TOWNS],
        "addrall" => &[NUMS, TEXT, TEXT, TEXT, TEXT, IDS, TEXT, FROM_X, FROM_Y, TOWNS],
        "addrcell" => &[NUMS, TEXT, TEXT, TEXT, TEXT, IDS, TEXT, NUMS, NUMS, TOWNS],
        "addrst" => &[NUMS, TEXT, TEXT, TOWNS, NUMBERS],
        "towns" => &[NUMS, TEXT, TEXT, TEXT, NUMS, NUMS, TEXT, TEXT],
        _ => &[],
    }
}

fn zig(n: i64) -> u64 {
    ((n << 1) ^ (n >> 63)) as u64
}
fn zag(n: u64) -> i64 {
    (n >> 1) as i64 ^ -((n & 1) as i64)
}
/// A town's id's cell's middle, in the map's cells (codec.rs to_cell's): from its number,
/// 72 (names.rs TOWN_IDS) to a z15 cell, the bits of its column and row by turns.
fn town_at(n: u64) -> (i64, i64) {
    let c = n / 72;
    let half = |c: u64| (0..15).fold(0i64, |a, i| a | ((c >> (2 * i)) as i64 & 1) << i);
    ((half(c) << 11) - (1 << 25) + 1024, (1 << 25) - (half(c >> 1) << 11) - 1024)
}
/// A base 36 number as written: no zero first, in small letters.
fn base36(s: &str) -> Option<u64> {
    let ok = !s.is_empty() && s.len() < 10 && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase());
    ok.then(|| u64::from_str_radix(s, 36).ok()).flatten()
}
fn put36(out: &mut String, mut n: u64) {
    let (mut b, mut i) = ([0u8; 13], 13);
    loop {
        i -= 1;
        b[i] = b"0123456789abcdefghijklmnopqrstuvwxyz"[(n % 36) as usize];
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.push_str(std::str::from_utf8(&b[i..]).unwrap());
}
/// A whole number as written: "-12", not "012" nor "-0".
fn whole(s: &str) -> Option<i64> {
    let d = s.strip_prefix('-').unwrap_or(s);
    if d.is_empty() || d.len() > 14 || !d.bytes().all(|b| b.is_ascii_digit()) || (d.starts_with('0') && s != "0") {
        return None;
    }
    s.parse().ok()
}
/// Where a key's name starts: after its area's and its cell's ("0a~", "10/284/373|").
fn name_at(key: &str) -> usize {
    let a = key.find('~').map_or(0, |i| i + 1);
    key[a..].find('|').map_or(a, |i| a + i + 1)
}
/// Its words' first letters as capitals; None if one's capital isn't sure to be JS's too.
fn put_titled(out: &mut String, k: &str) -> Option<()> {
    let mut first = true;
    for c in k.chars() {
        if first && !c.is_ascii() && !('\u{430}'..='\u{44f}').contains(&c) && !('\u{3b1}'..='\u{3c9}').contains(&c) && c.to_uppercase().ne([c]) {
            return None;
        }
        if first { out.extend(c.to_uppercase()) } else { out.push(c) }
        first = c == ' ';
    }
    Some(())
}

// ---------- writing ----------

fn varint(out: &mut Vec<u8>, mut n: u64) {
    while n > 127 {
        out.push(n as u8 | 128);
        n >>= 7;
    }
    out.push(n as u8);
}
fn put_text(out: &mut Vec<u8>, s: &str) {
    varint(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}
/// A list, the shorter way: about how many bits each would be, compressed (its bytes'
/// entropy, a place at a time).
fn put_list(out: &mut Vec<u8>, v: &[u64]) {
    let width = |v: &[u64]| (64 - v.iter().fold(0, |a, n| a | n).leading_zeros()).div_ceil(8);
    let bits = |v: &[u64]| -> f64 {
        (0..width(v)).map(|p| {
            let mut n = [0u32; 256];
            v.iter().for_each(|x| n[(x >> (8 * p)) as u8 as usize] += 1);
            n.iter().filter(|&&n| n > 0).map(|&n| n as f64 * (v.len() as f64 / n as f64).log2() + 4.0).sum::<f64>()
        }).sum()
    };
    let mut last = 0i64;
    let delta: Vec<u64> = v.iter().map(|&n| zig(n as i64 - std::mem::replace(&mut last, n as i64))).collect();
    let (v, by) = if bits(&delta) < bits(v) { (&delta[..], DELTA) } else { (v, 0) };
    let w = width(v);
    out.push(w as u8 + by);
    for p in (0..w).rev() {
        out.extend(v.iter().map(|n| (n >> (8 * p)) as u8));
    }
}
fn put_nums<'a>(out: &mut Vec<u8>, v: impl Iterator<Item = (&'a str, i64)>) {
    let mut odd = String::new();
    let list: Vec<u64> = v.map(|(s, less)| match whole(s).filter(|n| n.abs() < BIG) {
        Some(n) => zig(n - less) + 1,
        None => {
            odd.push_str(s);
            odd.push('\n');
            0
        }
    }).collect();
    put_list(out, &list);
    put_text(out, &odd);
}
fn put_ids<'a>(out: &mut Vec<u8>, v: impl Iterator<Item = &'a str>) {
    let (mut odd, mut by) = (String::new(), [const { Vec::new() }; 3]);
    for s in v {
        let of = s.get(..1).and_then(|t| "nwr".find(t));
        match (of, s.get(1..).and_then(base36)) {
            (Some(t), Some(n)) if n < BIG as u64 => {
                out.push(t as u8);
                by[t].push(n);
            }
            _ => {
                out.push(3);
                odd.push_str(s);
                odd.push('\n');
            }
        }
    }
    by.iter().for_each(|l| put_list(out, l));
    put_text(out, &odd);
}
/// A name as its key says it (NAMES), if it does.
fn from_key(name: &str, key: &str) -> Option<String> {
    let k = &key[name_at(key)..];
    let mut t = String::with_capacity(k.len());
    put_titled(&mut t, k)?;
    if t.is_empty() {
        return None;
    }
    if let Some(rest) = name.strip_suffix(&t[..]) {
        return Some(format!("\x01{rest}"));
    }
    let words = name.split(' ').count();
    (words < 90 && t.as_bytes().get(name.len()) == Some(&b' ') && t.starts_with(name)).then(|| format!("\x02{}", (b' ' + words as u8) as char))
}

/// A block's text, by columns.
pub fn encode(table: &str, text: &str) -> Vec<u8> {
    by_columns(table, text).filter(|b| decode(b).is_some_and(|t| t == text)).unwrap_or_else(|| {
        let mut out = vec![0];
        out.extend_from_slice(text.as_bytes());
        out
    })
}
fn by_columns(table: &str, text: &str) -> Option<Vec<u8>> {
    let n = text.split('\n').count();
    let width = text.split('\n').next()?.split('\t').count();
    let mut cols: Vec<Vec<&str>> = vec![Vec::with_capacity(n); width];
    for line in text.split('\n') {
        let mut i = 0;
        for v in line.split('\t') {
            cols.get_mut(i)?.push(v);
            i += 1;
        }
        if i != width {
            return None;
        }
    }
    let how = |i: usize| if fields(table).len() == width { fields(table)[i] } else { TEXT };
    let mut out = Vec::with_capacity(text.len() / 2);
    varint(&mut out, n as u64);
    varint(&mut out, width as u64);
    // (Towns first, and keys: the points and names go by them.)
    let mut order: Vec<usize> = (0..width).collect();
    order.sort_by_key(|&i| how(i) != TOWNS);
    let towns: Option<&Vec<&str>> = (0..width).find(|&i| how(i) == TOWNS).map(|i| &cols[i]);
    for i in order {
        let (v, how) = (&cols[i], how(i));
        out.extend([i as u8, how]);
        match how {
            NUMS => put_nums(&mut out, v.iter().map(|s| (*s, 0))),
            FROM_X | FROM_Y => put_nums(&mut out, v.iter().zip(towns?).map(|(s, t)| {
                let at = base36(t).map_or((0, 0), town_at);
                (*s, if how == FROM_X { at.0 } else { at.1 })
            })),
            IDS => put_ids(&mut out, v.iter().copied()),
            TOWNS => {
                let (mut odd, mut each, mut ix) = (String::new(), Vec::new(), std::collections::HashMap::new());
                let places: Vec<u64> = v.iter().map(|s| *ix.entry(*s).or_insert_with(|| {
                    each.push(base36(s).filter(|n| *n < BIG as u64).map_or_else(|| {
                        odd.push_str(s);
                        odd.push('\n');
                        0
                    }, |n| n + 1));
                    each.len() as u64 - 1
                })).collect();
                varint(&mut out, each.len() as u64);
                put_list(&mut out, &each);
                put_list(&mut out, &places);
                put_text(&mut out, &odd);
            }
            NAMES => {
                let mut key = String::new();
                let mut said = Vec::with_capacity(n);
                for ((shared, rest), name) in cols[0].iter().zip(&cols[1]).zip(v) {
                    share(&mut key, shared.parse().ok()?);
                    key.push_str(rest);
                    if name.starts_with(['\x01', '\x02']) {
                        return None;
                    }
                    said.push(from_key(name, &key).unwrap_or_else(|| name.to_string()));
                }
                put_text(&mut out, &said.join("\n"));
            }
            NUMBERS => {
                let each: Vec<Vec<[&str; 4]>> = v.iter().map(|s| s.split(' ').filter(|_| !s.is_empty()).map(|one| {
                    let mut p = one.split(',');
                    let four = [p.next()?, p.next()?, p.next()?, p.next()?];
                    p.next().is_none().then_some(four)
                }).collect()).collect::<Option<_>>()?;
                put_list(&mut out, &each.iter().map(|e| e.len() as u64).collect::<Vec<_>>());
                for k in 0..3 {
                    put_nums(&mut out, each.iter().flatten().map(|e| (e[k], 0)));
                }
                put_ids(&mut out, each.iter().flatten().map(|e| e[3]));
            }
            _ => put_text(&mut out, &v.join("\n")),
        }
    }
    Some(out)
}
/// The first `shared` characters (UTF-16 units) of the key before. (Inside a pair: its first
/// half's in the row's own text, as U+FFFD: only the name's start could tell.)
fn share(key: &mut String, shared: usize) {
    let mut units = 0;
    let at = key.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > shared
    }).map_or(key.len(), |c| c.0);
    key.truncate(at);
}

// ---------- reading ----------

struct Read<'a>(&'a [u8]);
impl<'a> Read<'a> {
    fn bytes(&mut self, n: usize) -> Option<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n)?;
        self.0 = b;
        Some(a)
    }
    fn varint(&mut self) -> Option<usize> {
        let mut n = 0u64;
        for i in 0..9 {
            let b = self.bytes(1)?[0];
            n |= ((b & 127) as u64) << (7 * i);
            if b < 128 {
                return Some(n as usize);
            }
        }
        None
    }
    fn text(&mut self) -> Option<std::str::Split<'a, char>> {
        let n = self.varint()?;
        Some(std::str::from_utf8(self.bytes(n)?).ok()?.split('\n'))
    }
    fn list(&mut self, n: usize) -> Option<Vec<u64>> {
        let how = self.bytes(1)?[0];
        let w = (how & 15) as usize;
        if w > 8 {
            return None;
        }
        let b = self.bytes(n.checked_mul(w)?)?;
        let mut v = vec![0u64; n];
        for plane in b.chunks_exact(n.max(1)) {
            v.iter_mut().zip(plane).for_each(|(v, b)| *v = *v << 8 | *b as u64);
        }
        if how & DELTA != 0 {
            let mut last = 0i64;
            for v in &mut v {
                last = last.wrapping_add(zag(*v));
                *v = last as u64;
            }
        }
        Some(v)
    }
}
/// A field's values, to put on their rows' lines.
enum Col<'a> {
    Text(std::str::Split<'a, char>),
    /// (And if less its town's x, or y.)
    Nums(std::vec::IntoIter<u64>, std::str::Split<'a, char>, Option<bool>),
    Ids(Ids<'a>),
    Towns(Vec<String>, std::vec::IntoIter<u64>),
    Names(std::str::Split<'a, char>),
    Numbers(std::vec::IntoIter<u64>, Box<[Col<'a>; 4]>),
}
struct Ids<'a> {
    of: std::slice::Iter<'a, u8>,
    by: [std::vec::IntoIter<u64>; 3],
    odd: std::str::Split<'a, char>,
}
fn nums<'a>(r: &mut Read<'a>, n: usize) -> Option<Col<'a>> {
    Some(Col::Nums(r.list(n)?.into_iter(), r.text()?, None))
}
fn ids<'a>(r: &mut Read<'a>, n: usize) -> Option<Col<'a>> {
    let of = r.bytes(n)?;
    let count = |t: u8| of.iter().filter(|&&b| b == t).count();
    let by = [r.list(count(0))?.into_iter(), r.list(count(1))?.into_iter(), r.list(count(2))?.into_iter()];
    Some(Col::Ids(Ids { of: of.iter(), by, odd: r.text()? }))
}
fn put_num(out: &mut String, n: i64) {
    if n < 0 {
        out.push('-');
    }
    let (mut b, mut i, mut n) = ([0u8; 20], 20, n.unsigned_abs());
    loop {
        i -= 1;
        b[i] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    out.push_str(std::str::from_utf8(&b[i..]).unwrap());
}
impl Col<'_> {
    fn put(&mut self, out: &mut String, key: &str, less: i64) -> Option<()> {
        match self {
            Col::Text(t) => out.push_str(t.next()?),
            Col::Nums(v, odd, _) => match v.next()? {
                0 => out.push_str(odd.next()?),
                n => put_num(out, zag(n - 1).wrapping_add(less)),
            },
            Col::Ids(i) => match *i.of.next()? {
                t @ 0..=2 => {
                    out.push(b"nwr"[t as usize] as char);
                    put36(out, i.by[t as usize].next()?);
                }
                _ => out.push_str(i.odd.next()?),
            },
            Col::Towns(each, at) => out.push_str(each.get(at.next()? as usize)?),
            Col::Names(t) => {
                let v = t.next()?;
                let k = &key[name_at(key)..];
                if let Some(rest) = v.strip_prefix('\x01') {
                    out.push_str(rest);
                    put_titled(out, k)?;
                } else if let Some(n) = v.strip_prefix('\x02') {
                    let n = n.bytes().next()?.checked_sub(b' ')? as usize;
                    let end = k.match_indices(' ').nth(n.checked_sub(1)?).map_or(k.len(), |s| s.0);
                    put_titled(out, &k[..end])?;
                } else {
                    out.push_str(v);
                }
            }
            Col::Numbers(n, four) => {
                for i in 0..n.next()? {
                    if i > 0 {
                        out.push(' ');
                    }
                    for (k, c) in four.iter_mut().enumerate() {
                        if k > 0 {
                            out.push(',');
                        }
                        c.put(out, "", 0)?;
                    }
                }
            }
        }
        Some(())
    }
}

/// A block's text, from its columns: None if it isn't one.
pub fn decode(b: &[u8]) -> Option<String> {
    if b.first() == Some(&0) {
        return String::from_utf8(b[1..].to_vec()).ok();
    }
    let mut r = Read(b);
    let (n, width) = (r.varint()?, r.varint()?);
    if n > b.len() || width > 32 {
        return None;
    }
    let mut cols: Vec<Option<Col>> = (0..width).map(|_| None).collect();
    let (mut at, mut named): (Vec<(i64, i64)>, bool) = (Vec::new(), false);
    for _ in 0..width {
        let (i, how) = (r.bytes(1)?[0] as usize, r.bytes(1)?[0]);
        let col = match how {
            TEXT => Col::Text(r.text()?),
            NUMS => nums(&mut r, n)?,
            FROM_X | FROM_Y => Col::Nums(r.list(n)?.into_iter(), r.text()?, Some(how == FROM_X)),
            IDS => ids(&mut r, n)?,
            TOWNS => {
                let each = r.varint().filter(|k| *k <= n)?;
                let (each, places, mut odd) = (r.list(each)?, r.list(n)?, r.text()?);
                let where_: Vec<(i64, i64)> = each.iter().map(|&t| if t == 0 { (0, 0) } else { town_at(t - 1) }).collect();
                at = places.iter().map(|&p| where_.get(p as usize).copied()).collect::<Option<_>>()?;
                let each = each.iter().map(|&t| {
                    let mut s = String::new();
                    if t == 0 { s.push_str(odd.next()?) } else { put36(&mut s, t - 1) }
                    Some(s)
                }).collect::<Option<_>>()?;
                Col::Towns(each, places.into_iter())
            }
            NAMES => {
                named = true;
                Col::Names(r.text()?)
            }
            NUMBERS => {
                let counts = r.list(n)?;
                let all = counts.iter().try_fold(0u64, |a, c| a.checked_add(*c)).filter(|a| *a <= b.len() as u64)? as usize;
                Col::Numbers(counts.into_iter(), Box::new([nums(&mut r, all)?, nums(&mut r, all)?, nums(&mut r, all)?, ids(&mut r, all)?]))
            }
            _ => return None,
        };
        *cols.get_mut(i)? = Some(col);
    }
    let mut cols: Vec<Col> = cols.into_iter().collect::<Option<_>>()?;
    let mut out = String::with_capacity(b.len() * 2);
    let mut key = String::new();
    for row in 0..n {
        if row > 0 {
            out.push('\n');
        }
        let mut shared = 0;
        for (i, c) in cols.iter_mut().enumerate() {
            if i > 0 {
                out.push('\t');
            }
            let from = out.len();
            let less = match c {
                Col::Nums(_, _, Some(x)) => at.get(row).map(|a| if *x { a.0 } else { a.1 })?,
                _ => 0,
            };
            c.put(&mut out, &key, less)?;
            if named && i == 0 {
                shared = out[from..].parse().ok()?;
            } else if named && i == 1 {
                share(&mut key, shared);
                key.push_str(&out[from..]);
            }
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }
    /// The blocks js/goblin/blockcols.js is tested on too (test/blockcols.test.mjs): each
    /// written as they say, and read back.
    #[test]
    fn as_the_reader_in_js() {
        let all: Vec<[String; 3]> = serde_json::from_str(include_str!("../../../test/fixtures/blockcols.json")).unwrap();
        assert!(all.len() > 8);
        for [table, text, block] in &all {
            let b = encode(table, text);
            assert_eq!(b.iter().map(|b| format!("{b:02x}")).collect::<String>(), *block, "{table}: {text}");
            assert_eq!(decode(&b).as_ref(), Some(text), "{table}");
        }
    }
    #[test]
    fn a_broken_block_is_refused() {
        let all: Vec<[String; 3]> = serde_json::from_str(include_str!("../../../test/fixtures/blockcols.json")).unwrap();
        for [_, text, block] in &all {
            let b = hex(block);
            for i in 0..b.len() {
                // (Cut short, or a byte of it wrong: another text or none, and no panic.)
                assert_ne!(decode(&b[..i]).as_ref(), Some(text));
                for x in [1, 128, 255] {
                    let mut b = b.clone();
                    b[i] ^= x;
                    let _ = decode(&b);
                }
            }
        }
    }
}
