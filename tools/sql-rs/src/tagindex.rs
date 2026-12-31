// SPDX-License-Identifier: AGPL-3.0-only
//! The build's tag index (its format: tools/goblin-rs/src/tagindex.rs): every key and value of the by-kind
//! copy's records, and the copy's blocks that have them.
use crate::tiles::{Tag, Want};
use crate::Res;
use serde_json::Value;
use std::collections::HashMap;

type Span = (u64, u64); // (start, bytes)

pub struct Root {
    page: u64,
    pages: Vec<Span>,
    keys: HashMap<String, Key>,
    /// Its values' hashes of them folded (hash 2): else as they are.
    pub folded: bool,
}
struct Key {
    records: u64,
    values: u64,
    /// Its records the copy doesn't hold.
    outside: u64,
    bits: u32,
    blocks: Span,
    table: Option<Span>,
    chunks: Span,
}

struct Rd<'a>(&'a [u8]);
impl<'a> Rd<'a> {
    fn u(&mut self) -> Res<u64> {
        let (mut v, mut s) = (0u64, 0);
        loop {
            let (&b, rest) = self.0.split_first().filter(|_| s < 64).ok_or("the tag index: cut short")?;
            self.0 = rest;
            v |= ((b & 127) as u64) << s;
            s += 7;
            if b < 128 {
                return Ok(v);
            }
        }
    }
    fn bytes(&mut self, n: u64) -> Res<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n as usize).ok_or("the tag index: cut short")?;
        self.0 = b;
        Ok(a)
    }
    fn blocks(&mut self) -> Res<Vec<u64>> {
        let mut at = 0;
        (0..self.u()?).map(|_| { at += self.u()?; self.u()?; Ok(at) }).collect()
    }
}

/// murmur3's 32 bits, seed 0.
fn murmur3(b: &[u8]) -> u32 {
    let mix = |k: u32| k.wrapping_mul(0xcc9e2d51).rotate_left(15).wrapping_mul(0x1b873593);
    let (mut h, each) = (0u32, b.chunks_exact(4));
    let rest = each.remainder();
    for c in each {
        h = (h ^ mix(u32::from_le_bytes([c[0], c[1], c[2], c[3]]))).rotate_left(13).wrapping_mul(5).wrapping_add(0xe6546b64);
    }
    if !rest.is_empty() {
        h ^= mix(rest.iter().rev().fold(0, |k, &x| k << 8 | x as u32));
    }
    h ^= b.len() as u32;
    h = (h ^ (h >> 16)).wrapping_mul(0x85ebca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2ae35);
    h ^ (h >> 16)
}

impl Root {
    /// (len: its bytes in the file, before it was unpacked.)
    pub fn read(raw: &[u8], len: u64) -> Res<Root> {
        let mut r = Rd(raw);
        let (version, hash, _, blocks, page) = (r.u()?, r.u()?, r.u()?, r.u()?, r.u()?);
        if version != 2 || ![1, 2].contains(&hash) || page == 0 {
            return Err(format!("the tag index: version {version}, hash {hash}: not one this can read"));
        }
        let mut at = len;
        let pages = (0..blocks.div_ceil(page)).map(|_| { let n = r.u()?; at += n; Ok((at - n, n)) }).collect::<Res<_>>()?;
        let keys = (0..r.u()?).map(|_| {
            let n = r.u()?;
            let name = String::from_utf8_lossy(r.bytes(n)?).into_owned();
            let (records, outside, values, bits, b, t, v) = (r.u()?, r.u()?, r.u()?, r.u()?, r.u()?, r.u()?, r.u()?);
            let k = Key { records, values, outside, bits: bits as u32, blocks: (at, b), table: (t > 0).then_some((at + b, t)), chunks: (at + b + t, v.checked_sub(t).ok_or("the tag index: cut short")?) };
            at += b + v;
            Ok((name, k))
        }).collect::<Res<_>>()?;
        Ok(Root { page, pages, keys, folded: hash == 2 })
    }

    /// Every key, and how many records and values it has.
    pub fn keys(&self) -> Vec<(&str, u64, u64)> {
        self.keys.iter().map(|(k, v)| (k.as_str(), v.records + v.outside, v.values)).collect()
    }
    /// Whether the copy has every record with a tag's key, and some have it here.
    pub fn has_all(&self, t: &Tag) -> bool {
        self.keys.get(&t.key).is_some_and(|k| k.outside == 0)
    }
    /// The blocks that may have each tag, by their numbers; None: it can't say, not all the key's
    /// records being in the copy. (read: pieces of the index, unpacked: all the tags' together.)
    /// (some: those it has, then, if not all.)
    pub fn blocks(&self, tags: &[&Tag], some: bool, read: impl Fn(&[Span]) -> Res<Vec<Vec<u8>>>) -> Res<Vec<Option<Vec<u64>>>> {
        /// What's to read of a tag's: a key's whole list, or a table that says which chunk has a hash, or that.
        enum Next { All(Span), Table(Span, u64), Chunk(Span, u64) }
        let mut out: Vec<Option<Vec<u64>>> = vec![None; tags.len()];
        let mut left: Vec<(usize, Next)> = tags.iter().enumerate().filter_map(|(i, t)| {
            // (Of a list's part: its key's own list of parts, if it has one; else any value.)
            let parts = format!("{}~", t.key);
            // (Hash 2's values folded: a folded one's found by it, and one as it is, folded.)
            let (key, value) = match &t.want {
                Want::Is(v) => (&t.key, Some(v)),
                Want::Part(v) if self.keys.contains_key(&parts) => (&parts, Some(v)),
                Want::Folded(v) if self.folded => (&t.key, Some(v)),
                _ => (&t.key, None),
            };
            let value = value.map(|v| if self.folded { crate::tagix::fold(v) } else { v.clone() });
            // (A key it hasn't: nothing says that it's nowhere.)
            let (k, whole) = (self.keys.get(key)?, self.keys.get(&t.key)?);
            if !some && (k.outside > 0 || whole.outside > 0) {
                return None;
            }
            let Some(value) = value else { return Some((i, Next::All(k.blocks))) };
            let hash = murmur3(value.as_bytes()).checked_shr(32 - k.bits).unwrap_or(0) as u64;
            Some((i, k.table.map_or(Next::Chunk(k.chunks, hash), |t| Next::Table(t, hash))))
        }).collect();
        while !left.is_empty() {
            let got = read(&left.iter().map(|l| match l.1 { Next::All(s) | Next::Table(s, _) | Next::Chunk(s, _) => s }).collect::<Vec<_>>())?;
            for ((i, next), raw) in std::mem::take(&mut left).into_iter().zip(got) {
                let mut r = Rd(&raw);
                out[i] = Some(match next {
                    Next::All(_) => r.blocks()?,
                    Next::Table((at, n), hash) => {
                        let (mut first, mut at, mut found) = (0, at + n, None);
                        for _ in 0..r.u()? {
                            first += r.u()?;
                            let n = r.u()?;
                            if first <= hash {
                                found = Some((at, n));
                            }
                            at += n;
                        }
                        left.extend(found.map(|c| (i, Next::Chunk(c, hash))));
                        Vec::new()
                    }
                    Next::Chunk(_, hash) => {
                        let (mut h, mut list) = (0, Vec::new());
                        while !r.0.is_empty() && h <= hash {
                            h += r.u()?;
                            let l = r.blocks()?;
                            if h == hash {
                                list = l;
                                break;
                            }
                        }
                        list
                    }
                });
            }
        }
        Ok(out)
    }

    /// No fewer than its blocks.
    pub fn blocks_most(&self) -> u64 {
        self.pages.len() as u64 * self.page
    }
    /// The pages the blocks are on: their numbers, and where each is.
    pub fn pages(&self, blocks: &[u64]) -> Vec<(u64, Span)> {
        let mut p: Vec<u64> = blocks.iter().map(|b| b / self.page).collect();
        p.dedup();
        p.into_iter().filter_map(|p| Some((p, *self.pages.get(p as usize)?))).collect()
    }
    /// A page's blocks that are wanted: where each is in the copy's pack, and its huge shapes.
    pub fn on(&self, page: u64, raw: &[u8], blocks: &[u64]) -> Res<Vec<(Span, Value)>> {
        let (mut r, mut n, mut end, mut out) = (Rd(raw), page * self.page, 0, Vec::new());
        while !r.0.is_empty() {
            let at = end + r.u()?;
            let (len, big) = (r.u()?, r.u()?);
            let big = r.bytes(big)?;
            if blocks.binary_search(&n).is_ok() {
                out.push(((at, len), if big.is_empty() { Value::Null } else { serde_json::from_slice(big).map_err(|e| format!("the tag index: {e}"))? }));
            }
            end = at + len;
            n += 1;
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn murmur3s_known_answers() {
        for (s, h) in [("", 0), ("a", 0x3c2569b2), ("ab", 0x9bbfd75f), ("abc", 0xb3dd93fa), ("abcd", 0x43ed676a), ("Hello, world!", 0xc0363e43)] {
            assert_eq!(super::murmur3(s.as_bytes()), h, "{s}");
        }
    }
}
