// SPDX-License-Identifier: AGPL-3.0-only
//! `name match '…'` (#1331, experimental): the features whose names have every word asked,
//! by the name index's words (goblin-rs words.rs): each word's list, the rarest first, and of
//! the others only the chunks that may have one of those; then where those features are. Of a
//! box or a place, only its tiles' features: numbered in the packs' order, a few ranges of
//! numbers, and of each list only the chunks in them.

use crate::host::{Host, Want};
use crate::names::norm;
use crate::words;
use crate::Res;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
struct Index {
    format: String,
    dict: Vec<(String, u64, usize, u64)>,
    blocks: Vec<(u64, u64, usize, u64)>,
    /// How many features.
    #[serde(default)]
    docs: u64,
    /// words.check.bin's pages: each its first feature's number, where it is, its length (none:
    /// no feature to check).
    #[serde(default)]
    check: Vec<(u64, u64, usize)>,
    /// Each file's parts' lengths ("post": words.post.0.bin, …), each at most PART_MAX: a server's
    /// cache, missing a range, reads its file from the start (#339). None: each file whole.
    #[serde(default)]
    parts: std::collections::HashMap<String, Vec<u64>>,
    /// Whether an address word's number says if its feature's in more than one block (#1561).
    /// Without it, each address match's feature is looked up to count it once.
    #[serde(default)]
    split_addresses: bool,
}
/// A count (Words::counted): how many are sure; the others, and their blocks.
pub type Counted = (usize, Vec<(u8, i64)>, Vec<[u64; 3]>);
/// A feature to check for a count (goblin-rs words.rs): its number, flags, type and id.
type Check = (u32, u8, u8, i64);

/// A prefix's words: of more, after another word's list, left to the blocks (each one's list
/// is a request or more); of more first, refused.
const PREFIX_WORDS: usize = 32;
const PREFIX_WORDS_FIRST: usize = 512;

/// What's said of such a start with nothing else to go by.
pub fn too_short(start: &str) -> String {
    format!("match '{}*' starts too many words to look up on its own. Add a tag (tags ->> 'tourism' = 'museum'), a box (within(geom, 'Kitchener')), more letters or another word", start.trim_start_matches(words::ADDRESS))
}

pub struct Words {
    host: Arc<dyn Host>,
    ix: Index,
    /// Pages read: the dictionary's, by their place; the blocks', by theirs.
    dict: Mutex<HashMap<usize, Arc<String>>>,
    blocks: Mutex<HashMap<usize, Arc<Vec<([u64; 3], u64)>>>>,
    checks: Mutex<HashMap<usize, Arc<Vec<Check>>>>,
}

/// A name's words, as the index has them.
pub fn words_of(s: &str) -> Vec<String> {
    let mut w: Vec<String> = words::name_words(s, norm);
    w.sort_unstable();
    w.dedup();
    w
}

/// A feature's names (pois' names, the word index's): its name tags', then an airport's codes.
pub const NAMES: [&str; 7] = ["name", "alt_name", "loc_name", "short_name", "official_name", "old_name", "brand"];
pub const CODES: [&str; 3] = ["iata", "icao", "faa"];
/// Its names, as the build has them (names.rs values_of): each value of each tag, split at ';'.
pub fn names_of(get: &dyn Fn(&str) -> Option<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let airport = get("aeroway").as_deref() == Some("aerodrome");
    for k in NAMES.iter().chain(CODES.iter().filter(|_| airport)) {
        for v in get(k).iter().flat_map(|v| v.split(';').map(|s| s.trim().to_string()).collect::<Vec<_>>()) {
            if !v.is_empty() && !out.contains(&v) {
                out.push(v);
            }
        }
    }
    out
}
/// What `match` asks: its words, and its last word's start if it ends in '*' ('tim hort*').
pub struct Query {
    pub ws: Vec<String>,
    pub prefix: Option<String>,
    /// Of an address (pois' `address match`): its words, words::address_words', marked.
    pub address: bool,
}
impl Query {
    pub fn of(q: &str) -> Query {
        // (An address's: marked so, words::ADDRESS first.)
        if let Some(a) = q.strip_prefix(words::ADDRESS) {
            let t = a.trim_end();
            let (body, star) = match t.strip_suffix('*') {
                Some(b) => (b, !b.ends_with(char::is_whitespace)),
                None => (t, false),
            };
            let t = norm(body);
            let (rest, prefix) = match t.rsplit_once(' ').unwrap_or(("", &t)) {
                (r, last) if star && !last.is_empty() => (r.to_string(), Some(format!("{}{last}", words::ADDRESS))),
                _ => (t.clone(), None),
            };
            return Query { ws: words::address_words(&rest), prefix, address: true };
        }
        let t = q.trim_end();
        let (body, star) = match t.strip_suffix('*') {
            Some(b) => (b, !b.ends_with(char::is_whitespace)),
            None => (t, false),
        };
        // (Its last word's start: not of CJK, whose words are any two characters already.)
        let t = norm(body);
        let (rest, prefix) = match t.rsplit_once(' ').unwrap_or(("", &t)) {
            (r, last) if star && !last.is_empty() && !last.chars().any(words::cjk) => (r.to_string(), Some(last.to_string())),
            _ => (t.clone(), None),
        };
        let mut ws = words::tokens(&rest);
        ws.sort_unstable();
        ws.dedup();
        Query { ws, prefix, address: false }
    }
    pub fn is_empty(&self) -> bool {
        self.ws.is_empty() && self.prefix.is_none()
    }
    /// Whether a value (of ';'-separated names) has a name with each word, and one starting so.
    pub fn fits(&self, v: &str) -> bool {
        !self.is_empty() && v.split(';').any(|n| {
            let mine = if self.address { words::address_words_in(n, norm) } else { words_of(n) };
            self.ws.iter().all(|w| mine.binary_search(w).is_ok()) && self.prefix.as_ref().is_none_or(|p| mine.iter().any(|m| m.starts_with(p.as_str())))
        })
    }
}

/// SQLite's match on a name (`name match 'grand river'`, match(q, name)), or on names (each
/// of its names, ';' between): whether one has each of q's words. SQLite tests each row with
/// it, whatever read the row.
/// # Safety
/// SQLite's, with two arguments.
pub unsafe extern "C" fn match_fn(ctx: crate::vtab::Ctx, _: std::ffi::c_int, argv: *mut crate::vtab::Value) {
    match (crate::vtab::text(*argv), crate::vtab::text(*argv.add(1))) {
        (Some(q), Some(v)) => {
            // (An address's column, or a name's: SQLite doesn't say which, so either.)
            let fits = Query::of(&q).fits(&v) || Query::of(&format!("{}{q}", words::ADDRESS)).fits(&v);
            rusqlite::ffi::sqlite3_result_int(ctx, fits as std::ffi::c_int)
        }
        _ => rusqlite::ffi::sqlite3_result_null(ctx),
    }
}

impl Words {
    pub fn open(host: Arc<dyn Host>) -> Res<Words> {
        let b = host.read("names/words.json", 0, None)?;
        let ix: Index = serde_json::from_slice(&b).map_err(|e| format!("the name index's words: {e}"))?;
        if ix.format != "words-4" {
            return Err(format!("the name index's words: unknown format {}", ix.format));
        }
        Ok(Words { host, ix, dict: Default::default(), blocks: Default::default(), checks: Default::default() })
    }
    fn unzstd(b: &[u8]) -> Res<Vec<u8>> {
        zstd::stream::decode_all(b).map_err(|e| format!("the name index's words: {e}"))
    }
    /// Each word's line: its features, and where its list is. None: a word it hasn't.
    fn entries(&self, ws: &[String]) -> Res<Vec<Option<(usize, u64, usize, usize)>>> {
        let page_of = |w: &str| self.ix.dict.partition_point(|p| p.0.as_str() <= w).checked_sub(1);
        self.dict_pages(ws.iter().filter_map(|w| page_of(w)).collect())?;
        let had = self.dict.lock().unwrap();
        Ok(ws.iter().map(|w| page_of(w).and_then(|p| words::entry(&had[&p], self.ix.dict[p].3, w))).collect())
    }
    /// The lines of the words starting so, each one's. None: more than PREFIX_WORDS_FIRST.
    fn starting(&self, start: &str) -> Res<Option<Vec<(usize, u64, usize, usize)>>> {
        let d = &self.ix.dict;
        let first = d.partition_point(|p| p.0.as_str() <= start).saturating_sub(1);
        let mut last = first;
        while last + 1 < d.len() && d[last + 1].0.starts_with(start) {
            last += 1;
        }
        // (A page is some 2,000 words: with all of one in it, that's too many, and none's read.)
        if last > first + 1 {
            return Ok(None);
        }
        self.dict_pages((first..=last).collect())?;
        let had = self.dict.lock().unwrap();
        let all: Vec<_> = (first..=last).flat_map(|p| words::starting(&had[&p], d[p].3, start)).collect();
        Ok(Some(all).filter(|a| a.len() <= PREFIX_WORDS_FIRST))
    }
    /// Whether q is no more than a start of too many words to look each up ('air*'): it's for
    /// what else is asked to say which features to test.
    pub fn too_short(&self, q: &Query) -> Res<bool> {
        Ok(match &q.prefix {
            Some(p) if q.ws.is_empty() => self.starting(p)?.is_none(),
            _ => false,
        })
    }
    /// The dictionary's pages, read if they're not yet.
    fn dict_pages(&self, mut want: Vec<usize>) -> Res<()> {
        want.sort_unstable();
        want.dedup();
        {
            let had = self.dict.lock().unwrap();
            want.retain(|p| !had.contains_key(p));
        }
        let got = self.reads("dict", &want.iter().map(|&p| (self.ix.dict[p].1, self.ix.dict[p].2)).collect::<Vec<_>>())?;
        let mut had = self.dict.lock().unwrap();
        for (p, b) in want.iter().zip(got) {
            had.insert(*p, Arc::new(String::from_utf8(Self::unzstd(&b)?).map_err(|e| e.to_string())?));
        }
        Ok(())
    }
    /// Of a file ("post", "dict", "check", "blocks"), these ranges, as one read of its parts.
    fn reads(&self, file: &str, ranges: &[(u64, usize)]) -> Res<Vec<Vec<u8>>> {
        let Some(parts) = self.ix.parts.get(file) else {
            return self.host.read_all(&ranges.iter().map(|&(at, n)| Want { file: format!("names/words.{file}.bin"), at, n: Some(n) }).collect::<Vec<_>>());
        };
        let mut starts = Vec::with_capacity(parts.len());
        let mut end = 0u64;
        for n in parts {
            starts.push(end);
            end += n;
        }
        // (Each range's pieces, a part each: read together, then joined.)
        let (mut want, mut of) = (Vec::new(), Vec::new());
        for (k, &(at, n)) in ranges.iter().enumerate() {
            let (mut at, last) = (at, at + n as u64);
            if last > end {
                return Err("the name index's words: a read past its parts".into());
            }
            while at < last {
                let i = starts.partition_point(|&s| s <= at) - 1;
                let to = last.min(starts[i] + parts[i]);
                want.push(Want { file: format!("names/words.{file}.{i}.bin"), at: at - starts[i], n: Some((to - at) as usize) });
                of.push(k);
                at = to;
            }
        }
        let got = self.host.read_all(&want)?;
        let mut out = vec![Vec::new(); ranges.len()];
        for (k, b) in of.into_iter().zip(got) {
            out[k].extend_from_slice(&b);
        }
        Ok(out)
    }
    /// The blocks' pages, read if they're not yet.
    fn block_pages(&self, want: &[usize]) -> Res<()> {
        let need: Vec<usize> = {
            let had = self.blocks.lock().unwrap();
            want.iter().copied().filter(|p| !had.contains_key(p)).collect()
        };
        let got = self.reads("blocks", &need.iter().map(|&p| (self.ix.blocks[p].1, self.ix.blocks[p].2)).collect::<Vec<_>>())?;
        let mut had = self.blocks.lock().unwrap();
        for (p, b) in need.iter().zip(got) {
            had.insert(*p, Arc::new(words::block_page(&Self::unzstd(&b)?).ok_or("the name index's words: a page that isn't one")?));
        }
        Ok(())
    }
    /// The numbers of the features in these ranges of the packs' bytes (each sorted): their
    /// blocks', as ranges [from, to).
    fn ranges_of(&self, bytes: &[(u64, u64)]) -> Res<Vec<(u32, u32)>> {
        let pages = &self.ix.blocks;
        // (The pages whose blocks may be in them: from a page's first block to the next's.)
        let want: Vec<usize> = (0..pages.len()).filter(|&p| {
            let (from, to) = (pages[p].3, pages.get(p + 1).map_or(u64::MAX, |n| n.3));
            bytes.iter().any(|&(a, b)| a < to && b > from)
        }).collect();
        self.block_pages(&want)?;
        let had = self.blocks.lock().unwrap();
        let mut out: Vec<(u32, u32)> = Vec::new();
        for p in want {
            let mut first = pages[p].0;
            for (b, n) in had[&p].iter() {
                let i = bytes.partition_point(|t| t.0 <= b[0]);
                if i > 0 && b[0] + b[1] <= bytes[i - 1].1 {
                    let (from, to) = (first as u32, (first + n) as u32);
                    match out.last_mut() {
                        Some(l) if l.1 == from => l.1 = to,
                        _ => out.push((from, to)),
                    }
                }
                first += n;
            }
        }
        Ok(out)
    }
    /// Words' lists (each an entry's), of their values ascending (words-4: twice each feature's
    /// number, and 1 more unless the word's sure of it), one after another: whole; or of a place,
    /// their chunks in `ranges`; or, with `have`, the chunks that may have one of those (their
    /// bytes alone). Read together, as what starts alike is side by side: the heads and the short
    /// ones, then the chunks.
    fn lists(&self, es: &[(usize, u64, usize, usize)], have: Option<&[u32]>, ranges: Option<&[(u32, u32)]>) -> Res<Vec<u32>> {
        let inside = |d: &u32| ranges.is_none_or(|r| { let i = r.partition_point(|x| x.0 <= *d); i > 0 && *d < r[i - 1].1 });
        let bad = || "the name index's words: a list that isn't one".to_string();
        // (By its head first, if not all of it may be wanted.)
        let part = |head: usize| head > 0 && (have.is_some() || ranges.is_some());
        let got = self.reads("post", &es.iter().map(|&(_, at, head, bytes)| (at, if part(head) { head } else { bytes })).collect::<Vec<_>>())?;
        let (mut all, mut want, mut firsts) = (Vec::new(), Vec::new(), Vec::new());
        for (&(n, at, head, _), b) in es.iter().zip(&got) {
            if head == 0 {
                let l = words::short(b).ok_or_else(bad)?;
                all.extend(l.into_iter().filter(|d| have.is_some() || inside(d)));
                continue;
            }
            let h = words::head(&b[..head]).ok_or_else(bad)?;
            if !part(head) {
                all.reserve(n);
                for (first, off, len) in h {
                    all.extend(words::chunk(first, &b[head + off..head + off + len]).ok_or_else(bad)?);
                }
                continue;
            }
            let need: Vec<usize> = match have {
                // (A value's feature's chunk, whatever its bit is here.)
                Some(c) => {
                    let mut need: Vec<usize> = c.iter().filter_map(|d| h.partition_point(|x| x.0 <= (*d | 1)).checked_sub(1)).collect();
                    need.dedup();
                    need
                }
                None => {
                    let r = ranges.unwrap_or_default();
                    (0..h.len()).filter(|&i| {
                        let (from, to) = (h[i].0, h.get(i + 1).map_or(u32::MAX, |n| n.0));
                        r.iter().any(|&(a, b)| a < to && b > from)
                    }).collect()
                }
            };
            want.extend(need.iter().map(|&i| (at + (head + h[i].1) as u64, h[i].2)));
            firsts.extend(need.iter().map(|&i| h[i].0));
        }
        if !want.is_empty() {
            for (first, b) in firsts.into_iter().zip(self.reads("post", &want)?) {
                all.extend(words::chunk(first, &b).ok_or_else(bad)?.into_iter().filter(inside));
            }
        }
        Ok(all)
    }
    /// The features with every one of q's words, and a word starting as its prefix: their
    /// numbers, ascending. In `ranges`, if said: of the lists, only their chunks there. A
    /// prefix's words' lists, joined, are one more list; of many words, after others, they're
    /// left to the blocks' names to test (Query::fits).
    fn numbers(&self, q: &Query, ranges: Option<&[(u32, u32)]>) -> Res<(Vec<u32>, bool)> {
        let exact: Vec<(usize, u64, usize, usize)> = match self.entries(&q.ws)?.into_iter().collect::<Option<Vec<_>>>() {
            Some(es) => es,
            None => return Ok((Vec::new(), true)),
        };
        // (Each a list or a prefix's lists, with how many features they have, fewest first.)
        let mut all = true;
        let mut groups: Vec<(usize, Vec<(usize, u64, usize, usize)>)> = exact.into_iter().map(|e| (e.0, vec![e])).collect();
        if let Some(p) = &q.prefix {
            match self.starting(p)? {
                Some(es) if es.is_empty() => return Ok((Vec::new(), true)),
                Some(es) => groups.push((es.iter().map(|e| e.0).sum(), es)),
                // (Of too many: the other words', and their blocks say which have it.)
                None if groups.is_empty() => return Err(too_short(p)),
                None => all = false,
            }
        }
        groups.sort_unstable_by_key(|g| g.0);
        let mut have: Option<Vec<u32>> = None;
        for (_, es) in groups {
            if es.len() > PREFIX_WORDS && have.is_some() {
                all = false;
                continue;
            }
            let mut list = self.lists(&es, have.as_deref(), ranges)?;
            // (Of a prefix's words, a feature once: sure if one of them is sure of it.)
            if es.len() > 1 {
                list.sort_unstable();
                list.dedup_by_key(|v| *v >> 1);
            }
            // (A feature of every list, to check if one of its words is.)
            have = Some(match have {
                None => list,
                Some(c) => {
                    let bit: rustc_hash::FxHashMap<u32, u32> = list.into_iter().map(|v| (v >> 1, v & 1)).collect();
                    c.into_iter().filter_map(|d| bit.get(&(d >> 1)).map(|b| d | b)).collect()
                }
            });
            if have.as_ref().is_some_and(|h| h.is_empty()) {
                break;
            }
        }
        Ok((have.unwrap_or_default(), all))
    }
    /// The features to check of the pages these numbers (ascending) may be in, read once.
    fn checks(&self, nums: &[u32]) -> Res<Vec<Check>> {
        let pages = &self.ix.check;
        let mut want: Vec<usize> = nums.iter().filter_map(|&d| pages.partition_point(|p| p.0 <= d as u64).checked_sub(1)).collect();
        want.dedup();
        let need: Vec<usize> = {
            let had = self.checks.lock().unwrap();
            want.iter().copied().filter(|p| !had.contains_key(p)).collect()
        };
        let got = self.reads("check", &need.iter().map(|&p| (pages[p].1, pages[p].2)).collect::<Vec<_>>())?;
        let bad = || "the name index's words: a check list that isn't one".to_string();
        let mut had = self.checks.lock().unwrap();
        for (&p, z) in need.iter().zip(got) {
            let b = Self::unzstd(&z)?;
            let (mut at, mut out, mut n) = (0, Vec::new(), pages[p].0);
            while at < b.len() {
                n += words::get(&b, &mut at).ok_or_else(bad)?;
                let f = words::get(&b, &mut at).ok_or_else(bad)?;
                let id = words::get(&b, &mut at).ok_or_else(bad)?;
                out.push((n as u32, (f & 15) as u8, (f >> 4) as u8, id as i64));
            }
            had.insert(p, Arc::new(out));
        }
        Ok(want.iter().flat_map(|p| had[p].iter().copied()).collect())
    }
    /// A count of the features with q's words (any: in any name; else in the name tag), from
    /// the lists: those whose words are of one name tag, counted; the others, by type and id,
    /// with their blocks to read and test. None: the lists can't say (no words, or a
    /// prefix of many words left to the blocks).
    pub fn counted(&self, q: &str, any: bool) -> Res<Option<Counted>> {
        let q = Query::of(q);
        if q.is_empty() {
            return Ok(None);
        }
        let (vals, all) = self.numbers(&q, None)?;
        if !all {
            return Ok(None);
        }
        // (A value: twice the feature's number, and 1 more if one of its words asked isn't
        // sure of it.)
        // (An address's words are all sure of it, but a feature of more than one block is numbered
        // once in each, to count once, #1561: one to check, as its words say; or, of an older
        // build's, every one.)
        let every = q.address && !self.ix.split_addresses;
        let mut sure = if every { 0 } else { vals.iter().filter(|v| *v & 1 == 0).count() };
        let nums: Vec<u32> = vals.iter().filter(|v| every || *v & 1 == 1).map(|v| v >> 1).collect();
        let checks = self.checks(&nums)?;
        // (Of one name, but in more than one block: each once, by its id.)
        let flags = if any { words::MANY | words::LIST } else { words::MANY | words::LIST | words::UNNAMED };
        let one = q.ws.len() + q.prefix.is_some() as usize == 1;
        let (mut test, mut ids, mut split) = (Vec::new(), Vec::new(), rustc_hash::FxHashSet::default());
        for d in nums {
            let Ok(i) = checks.binary_search_by_key(&d, |c| c.0) else {
                sure += 1;
                continue;
            };
            let (f, id) = (checks[i].1, (checks[i].2, checks[i].3));
            // (What its flags say, #1405: of one word, any of its names has it; its name tag
            // hasn't, if it has none, or the word's of its others alone (MANY, and nothing else
            // to doubt it for); a list's has it, of one word, unless it's of the others'.)
            let fits = if f & flags == 0 || q.address {
                Some(true)
            } else if any {
                one.then_some(true)
            } else if f & words::UNNAMED != 0 || f & (words::MANY | words::SPLIT | words::LIST) == words::MANY {
                Some(false)
            } else if one && f & words::MANY == 0 {
                Some(true)
            } else {
                None
            };
            match fits {
                Some(true) if f & words::SPLIT != 0 => {
                    split.insert(id);
                }
                Some(true) => sure += 1,
                Some(false) => {}
                None => {
                    test.push(d);
                    ids.push(id);
                }
            }
        }
        Ok(Some((sure + split.len(), ids, self.blocks_of(&test)?)))
    }
    /// The blocks of the features with every word of `q`, in the packs' order: of those in
    /// these ranges of the packs' bytes (each a tile's, sorted), if said. None: no word in it.
    pub fn matched(&self, q: &str, tiles: Option<&[(u64, u64)]>) -> Res<Option<Vec<[u64; 3]>>> {
        self.matched_numbers(q, tiles)?.map(|nums| self.blocks_of(&nums)).transpose()
    }
    /// The numbers of the features that may be its, of these tiles' (None: no words in it).
    pub fn matched_numbers(&self, q: &str, tiles: Option<&[(u64, u64)]>) -> Res<Option<Vec<u32>>> {
        let q = Query::of(q);
        if q.is_empty() {
            return Ok(None);
        }
        // (The lists' values are twice the features' numbers, and maybe 1: so too the ranges.)
        let ranges = tiles.map(|t| self.ranges_of(t)).transpose()?.map(|r| r.into_iter().map(|(a, b)| (a * 2, b * 2)).collect::<Vec<_>>());
        Ok(Some(self.numbers(&q, ranges.as_deref())?.0.into_iter().map(|v| v >> 1).collect()))
    }
    /// Whether where these features' blocks are is known already: its pages read.
    pub fn placed(&self, nums: &[u32]) -> bool {
        let had = self.blocks.lock().unwrap();
        nums.iter().all(|&d| had.contains_key(&(self.ix.blocks.partition_point(|p| p.0 <= d as u64) - 1)))
    }
    /// Their blocks.
    pub fn blocks_for(&self, nums: &[u32]) -> Res<Vec<[u64; 3]>> {
        self.blocks_of(nums)
    }
    /// About what reading these features' blocks takes, as tiles.rs's cost() says it (their bytes,
    /// and each request's), from words.json alone, not the pages of blocks that say it (#1404:
    /// those can be most of a tag's read). The pages it'd read, and of each, a block a run of
    /// numbers closer than its blocks' features are on average (a block's features are side by
    /// side), at its blocks' average bytes. None: a page that can't be said (an index of one).
    pub fn priced(&self, nums: &[u32], request: u64) -> Option<u64> {
        const PAGE_BLOCKS: u64 = 4096;
        let p = &self.ix.blocks;
        // (A page's features and bytes, of its PAGE_BLOCKS blocks: the last, as the one before.)
        let of = |k: usize| -> Option<(f64, f64)> {
            let k = if k + 1 < p.len() { k } else { k.checked_sub(1)? };
            let (n, b) = (p[k + 1].0 - p[k].0, p[k + 1].3.checked_sub(p[k].3)?);
            Some((n as f64 / PAGE_BLOCKS as f64, b as f64 / PAGE_BLOCKS as f64))
        };
        let (mut cost, mut page, mut last) = (0f64, usize::MAX, None::<(u32, f64)>);
        for &d in nums {
            let k = p.partition_point(|x| x.0 <= d as u64).checked_sub(1)?;
            let (each, bytes) = of(k)?;
            if k != page {
                (page, last) = (k, None);
                cost += (p[k].2 as u64 + request) as f64;
            }
            // (Where in the page's bytes it is, about.)
            let at = (d as u64 - p[k].0) as f64 / each.max(1.0) * bytes;
            match last {
                Some((prev, _)) if ((d - prev) as f64) < each => continue,
                Some((_, end)) if at - end <= request as f64 => cost += (at - end).max(0.0) + bytes,
                _ => cost += bytes + request as f64,
            }
            last = Some((d, at + bytes));
        }
        Some(cost as u64)
    }
    /// The blocks of these features (their numbers, ascending), each once.
    fn blocks_of(&self, nums: &[u32]) -> Res<Vec<[u64; 3]>> {
        // (Each number's page of blocks: the last whose first feature is at or before it.)
        let page_of = |d: u32| self.ix.blocks.partition_point(|p| p.0 <= d as u64) - 1;
        let mut want: Vec<usize> = nums.iter().map(|&d| page_of(d)).collect();
        want.dedup();
        self.block_pages(&want)?;
        let had = self.blocks.lock().unwrap();
        let mut out: Vec<[u64; 3]> = Vec::new();
        let (mut at, mut page, mut k, mut first) = (0usize, usize::MAX, 0usize, 0u64);
        while at < nums.len() {
            let d = nums[at] as u64;
            let p = page_of(nums[at]);
            if p != page {
                (page, k, first) = (p, 0, self.ix.blocks[p].0);
            }
            let bs = &had[&page];
            // (The block whose features' numbers have it.)
            while k + 1 < bs.len() && first + bs[k].1 <= d {
                first += bs[k].1;
                k += 1;
            }
            if out.last() != Some(&bs[k].0) {
                out.push(bs[k].0);
            }
            at += 1;
        }
        Ok(out)
    }
}
