// SPDX-License-Identifier: AGPL-3.0-only
// The name index's words (#1331, experimental): for SQL's `name match '…'`, each word of a
// named feature's name, and the features that have it, as a search engine keeps them.
// goblin-rs names writes it beside the name index; sql-rs reads it (and has this file too).
//
// A feature is a number, in the packs' order (where its block is, then its type and id): so a
// block's features' numbers are side by side, and a number says its block (not which of the
// block's features: a block read, its names are checked anyway).
//   words.json        {"format":"words-4", "docs": N, "chunk": CHUNK, "check": [pages],
//                     "split_addresses": true (an address word's number is 1 more only
//                     of a feature in more than one block, #1561; without it, never),
//                     "dict": [[first word, at, bytes, its list's place], …],
//                     "blocks": [[first feature, at, bytes, first block's start], …],
//                     "parts": {"post": [each part's bytes], …}}
// Each .bin below is written in parts of at most PART_MAX (4e6) bytes, words.post.0.bin, …: a
// server's cache, missing a range, reads its file from the start up to it (#339). An "at" is
// of the file as if whole.
//   words.dict.bin    the words in order, in zstd pages of about DICT_PAGE bytes: a line each,
//                     "word\tfeatures\thead\tbytes" (its list after the one before's)
//   words.post.bin    each word's features' numbers, ascending, as varints of the gaps: each
//                     number twice its feature's, and 1 more unless the word's in its name
//                     tag and it's one feature of one name there (words.check.bin; an
//                     address's, only if it's in more than one block): in
//                     chunks of CHUNK, after a head of each chunk's first number and length
//                     (none, of CHUNK or fewer), so a word's chunks can be read alone
//   words.blocks.bin  the blocks in zstd pages of PAGE_BLOCKS: each its start (a gap from
//                     the one before's end), length, edits place (src), and features
// A word: a space-separated piece of the name as the name index's keys say it (norm). Not
// a word's start, not a part of one: a name matches if it has every word asked.

pub const CHUNK: usize = 128;
pub const PAGE_BLOCKS: usize = 4096;
pub const DICT_PAGE: usize = 32 * 1024;

pub fn put(out: &mut Vec<u8>, mut n: u64) {
    while n >= 128 {
        out.push((n as u8 & 127) | 128);
        n >>= 7;
    }
    out.push(n as u8);
}
pub fn get(b: &[u8], at: &mut usize) -> Option<u64> {
    let (mut n, mut s) = (0u64, 0);
    loop {
        let x = *b.get(*at)?;
        *at += 1;
        n |= ((x & 127) as u64) << s;
        if x & 128 == 0 {
            return Some(n);
        }
        s += 7;
        if s > 63 {
            return None;
        }
    }
}
fn zig(n: i64) -> u64 {
    ((n << 1) ^ (n >> 63)) as u64
}
fn unzig(n: u64) -> i64 {
    (n >> 1) as i64 ^ -((n & 1) as i64)
}

/// A feature: its type (0 node, 1 way, 2 relation), id, and its block (start, length, src).
pub type Doc = (u8, i64, [u64; 3]);

/// The files, of these features and each one's name's words. (Each feature once.)
/// Whether a character is of a script written without spaces between words (as names.rs's
/// CJK, and 々): kana, Han, Hangul.
pub fn cjk(c: char) -> bool {
    matches!(c, '\u{3005}' | '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{ac00}'..='\u{d7af}')
}
/// A normalized name's words (#1331): by its spaces; and of a run of CJK, each character and
/// each two side by side, so that any two of a name's ("渋谷" of "渋谷駅前") are words of it.
/// What's after each apostrophe within a word, where that's a word too (#1438): "Orsay" of
/// "Musée d'Orsay", "Angelo" of "Castel Sant'Angelo" (norm drops the apostrophe: "dorsay").
/// Not one letter ("Horton's"), nor after an o or a g: Uzbek's letters oʻ and gʻ are written
/// so ("ko'chasi"), and it's no loss to O'Brien. (js/shared/filters.js afterApostrophes.)
pub fn after_apostrophes(v: &str) -> impl Iterator<Item = &str> {
    v.char_indices().filter(|&(_, c)| matches!(c, '\'' | '’' | '`')).filter_map(|(i, c)| {
        let (before, after) = (v[..i].chars().next_back()?, &v[i + c.len_utf8()..]);
        let mut next = after.chars();
        (before.is_alphabetic() && !matches!(before, 'o' | 'O' | 'g' | 'G') && next.next()?.is_alphabetic() && next.next()?.is_alphabetic()).then_some(after)
    })
}
/// A name's words, `norm` its rule: tokens', and each one after an apostrophe.
pub fn name_words(v: &str, norm: impl Fn(&str) -> String) -> Vec<String> {
    let mut out = tokens(&norm(v));
    out.extend(after_apostrophes(v).filter_map(|a| tokens(&norm(a)).into_iter().next()));
    out
}

/// An address as pois' address column says it, of its tags: its number and street, its city,
/// and the town and region the build found it in (goblin-rs themed, @town and @region) where
/// its city isn't that town: "35 Dekay Street, Kitchener, Ontario". None: no number and street.
pub fn address_text(get: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let some = |k: &str| get(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let (n, st) = (some("addr:housenumber")?, some("addr:street").or_else(|| some("addr:place"))?);
    let city = some("addr:city");
    let mut out = format!("{n} {st}");
    if let Some(c) = &city {
        out.push_str(&format!(", {c}"));
    }
    if let Some(t) = some("@town").filter(|t| city.as_ref().is_none_or(|c| !c.eq_ignore_ascii_case(t))) {
        out.push_str(&format!(", {t}"));
    }
    if let Some(r) = some("@region") {
        out.push_str(&format!(", {r}"));
    }
    Some(out)
}

/// An address word's mark, before it: address words have lists of their own, apart from
/// names' (pois' `address match`), so that a name's never one of them.
pub const ADDRESS: char = '\u{2}';
/// An address's words (its text as norm makes it: "35 dekay street kitchener"): each marked,
/// and a street's kinds and directions as their abbreviations, so that "st" is "street".
pub fn address_words(t: &str) -> Vec<String> {
    address_words_of(tokens(t))
}
/// The same, of what an address is, not of what's asked: with each word after an apostrophe.
pub fn address_words_in(v: &str, norm: impl Fn(&str) -> String) -> Vec<String> {
    address_words_of(name_words(v, norm))
}
fn address_words_of(ws: Vec<String>) -> Vec<String> {
    let short = |w: &str| match w {
        "street" => "st", "avenue" => "ave", "road" => "rd", "drive" => "dr", "boulevard" => "blvd",
        "crescent" => "cres", "court" => "ct", "place" => "pl", "lane" => "ln", "highway" => "hwy",
        "terrace" => "terr", "parkway" => "pkwy", "circle" => "cir", "square" => "sq", "trail" => "trl",
        "west" => "w", "east" => "e", "north" => "n", "south" => "s", "saint" => "st", "mount" => "mt",
        _ => w,
    }
    .to_string();
    let mut out: Vec<String> = ws.iter().map(|w| format!("{ADDRESS}{}", short(w))).collect();
    out.sort_unstable();
    out.dedup();
    out
}

pub fn tokens(t: &str) -> Vec<String> {
    let mut out = Vec::new();
    for piece in t.split(' ').filter(|p| !p.is_empty()) {
        if !piece.chars().any(cjk) {
            out.push(piece.to_string());
            continue;
        }
        let cs: Vec<char> = piece.chars().collect();
        let mut i = 0;
        while i < cs.len() {
            let (from, is) = (i, cjk(cs[i]));
            while i < cs.len() && cjk(cs[i]) == is {
                i += 1;
            }
            if !is {
                out.push(cs[from..i].iter().collect());
                continue;
            }
            for k in from..i {
                out.push(cs[k].to_string());
                if k + 1 < i {
                    out.push(cs[k..k + 2].iter().collect());
                }
            }
        }
    }
    out
}

/// A feature's names say more than its words do (words.check.bin): it has more than one name,
/// so its words may be of two; it has no name tag, so name match isn't of them.
pub const MANY: u8 = 1;
pub const UNNAMED: u8 = 2;
/// It's in more than one block (a line's pieces), so numbered more than once.
pub const SPLIT: u8 = 4;
/// Its name tag is a list ("A;B"): two names, whose words may be of either.
pub const LIST: u8 = 8;
/// How many features to check a page has.
const CHECK_PAGE: usize = 2048;

/// How many files the features are spilled to, by where their blocks are (so read back one
/// at a time, they're in pack order), and their words' lists, by the word's hash.
const BUCKETS: usize = 256;
const PARTS: usize = 64;

/// The features, and each one's words, as names finds them: on disk till finish, so a
/// planet's (some 40 GB in memory) needn't fit (#1331).
pub struct Spill {
    dir: String,
    /// Past the last block's start: its bucket's.
    end: u64,
    buckets: Vec<std::sync::Mutex<Sink>>,
    /// Each feature's type, id and block, by its type and id's hash: to find those of more
    /// than one block (SPLIT).
    keys: Vec<std::sync::Mutex<Sink>>,
}

/// A spill file, its records held till there are enough to add at once, as a zstd frame (a
/// planet's, as they are, took 26 GB of a small disk): it's open only then (so all of them
/// needn't be, past a limit of open files: CI's 25).
pub struct Sink {
    path: String,
    held: Vec<u8>,
}
const HELD: usize = 1 << 18;
impl Sink {
    fn flush(&mut self) -> std::io::Result<()> {
        if !self.held.is_empty() {
            let b = std::mem::take(&mut self.held);
            self.append(&zstd::bulk::compress(&b, 1)?)?;
        }
        Ok(())
    }
    fn append(&self, frame: &[u8]) -> std::io::Result<()> {
        use std::io::Write;
        std::fs::OpenOptions::new().append(true).open(&self.path)?.write_all(frame)
    }
}
fn writer(p: &str) -> std::io::Result<std::sync::Mutex<Sink>> {
    std::fs::File::create(p)?;
    Ok(std::sync::Mutex::new(Sink { path: p.to_string(), held: Vec::new() }))
}
/// A file read from where it was left, open only for each read (as Sink is for each write).
struct Lazy {
    path: String,
    at: u64,
}
impl std::io::Read for Lazy {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        use std::io::Seek;
        let mut f = std::fs::File::open(&self.path)?;
        f.seek(std::io::SeekFrom::Start(self.at))?;
        let n = f.read(buf)?;
        self.at += n as u64;
        Ok(n)
    }
}
fn hash_of<T: std::hash::Hash>(v: &T) -> usize {
    use std::hash::BuildHasher;
    rustc_hash::FxBuildHasher.hash_one(v) as usize
}
/// A spill file's records, each a varint's length, then that. The file's gone after.
fn records(p: &str, mut each: impl FnMut(&[u8])) -> std::io::Result<()> {
    let z = std::fs::read(p)?;
    std::fs::remove_file(p)?;
    // (None spilled there: no frame, which isn't zstd's.)
    let b = if z.is_empty() { Vec::new() } else { zstd::stream::decode_all(&z[..])? };
    drop(z);
    let mut at = 0;
    while at < b.len() {
        let n = get(&b, &mut at).ok_or_else(|| std::io::Error::other("words: a bad spill"))? as usize;
        each(&b[at..at + n]);
        at += n;
    }
    Ok(())
}
fn record(w: &std::sync::Mutex<Sink>, r: &[u8]) -> std::io::Result<()> {
    let full = {
        let mut w = w.lock().unwrap();
        put(&mut w.held, r.len() as u64);
        w.held.extend_from_slice(r);
        if w.held.len() < HELD {
            return Ok(());
        }
        std::mem::take(&mut w.held)
    };
    // (Compressed with no lock held: an area's features go to a few files.)
    let frame = zstd::bulk::compress(&full, 1)?;
    let w = w.lock().unwrap();
    w.append(&frame)
}

impl Spill {
    /// In dir's words.tmp, for blocks starting before end.
    pub fn new(dir: &str, end: u64) -> std::io::Result<Spill> {
        let tmp = format!("{dir}/words.tmp");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp)?;
        Ok(Spill {
            dir: dir.to_string(),
            end: end.max(1),
            buckets: (0..BUCKETS).map(|i| writer(&format!("{tmp}/b{i}"))).collect::<Result<_, _>>()?,
            keys: (0..PARTS).map(|i| writer(&format!("{tmp}/k{i}"))).collect::<Result<_, _>>()?,
        })
    }

    /// A feature, its words, its flags, and how many of those words are its row's name's (the
    /// first).
    pub fn add(&self, ((t, id, b), ws, f, mine): (Doc, &[String], u8, usize)) -> std::io::Result<()> {
        let mut r = Vec::new();
        for v in [t as u64, id as u64, b[0], b[1], b[2], f as u64, mine as u64, ws.len() as u64] {
            put(&mut r, v);
        }
        for w in ws {
            put(&mut r, w.len() as u64);
            r.extend_from_slice(w.as_bytes());
        }
        let k = ((b[0] as u128 * BUCKETS as u128) / self.end as u128).min(BUCKETS as u128 - 1) as usize;
        record(&self.buckets[k], &r)?;
        let mut key = Vec::new();
        for v in [t as u64, id as u64, b[0]] {
            put(&mut key, v);
        }
        record(&self.keys[hash_of(&(t, id)) % PARTS], &key)
    }

    /// The files, of these features and each one's name's words (each feature once).
    pub fn finish(&self) -> std::io::Result<String> {
        use std::io::Write;
        let tmp = format!("{}/words.tmp", self.dir);
        let dir = self.dir.clone();
        for w in self.buckets.iter().chain(&self.keys) {
            w.lock().unwrap().flush()?;
        }
        // Those of more than one block.
        let mut split: rustc_hash::FxHashSet<(u8, i64)> = Default::default();
        for i in 0..PARTS {
            let mut first: rustc_hash::FxHashMap<(u8, i64), (u64, bool)> = Default::default();
            records(&format!("{tmp}/k{i}"), |r| {
                let mut at = 0;
                let mut g = || get(r, &mut at).unwrap_or(0);
                let (t, id, b) = (g() as u8, g() as i64, g());
                let e = first.entry((t, id)).or_insert((b, false));
                e.1 |= e.0 != b;
            })?;
            split.extend(first.into_iter().filter(|e| e.1 .1).map(|e| e.0));
        }
        // The features in pack order (block, type, id), each its number: their blocks, those
        // to check, and each word's values, to its part.
        let parts: Vec<_> = (0..PARTS).map(|i| writer(&format!("{tmp}/w{i}"))).collect::<Result<_, _>>()?;
        let mut blocks: Vec<([u64; 3], u64)> = Vec::new();
        let (mut check, mut check_pages, mut page, mut checks) = (Vec::new(), Vec::new(), Vec::new(), 0usize);
        let flush_check = |page: &mut Vec<(u64, u64, u64)>, check: &mut Vec<u8>, check_pages: &mut Vec<(u64, usize, usize)>| {
            if page.is_empty() {
                return;
            }
            let (mut b, mut prev) = (Vec::new(), page[0].0);
            for &(n, f, id) in page.iter() {
                put(&mut b, n - prev);
                put(&mut b, f);
                put(&mut b, id);
                prev = n;
            }
            let z = zstd::bulk::compress(&b, 19).expect("zstd");
            check_pages.push((page[0].0, check.len(), z.len()));
            check.extend_from_slice(&z);
            page.clear();
        };
        let mut n = 0u64;
        for k in 0..BUCKETS {
            let mut docs: Vec<(Doc, Vec<String>, u8, usize)> = Vec::new();
            records(&format!("{tmp}/b{k}"), |r| {
                let mut at = 0;
                let mut g = || get(r, &mut at).unwrap_or(0);
                let (t, id, b0, b1, b2, f, mine, nw) = (g() as u8, g() as i64, g(), g(), g(), g() as u8, g() as usize, g());
                let ws = (0..nw)
                    .map(|_| {
                        let l = get(r, &mut at).unwrap_or(0) as usize;
                        let w = String::from_utf8_lossy(&r[at..at + l]).into_owned();
                        at += l;
                        w
                    })
                    .collect();
                docs.push(((t, id, [b0, b1, b2]), ws, f, mine));
            })?;
            // (A feature once a block: one of several is in each of its, SPLIT.)
            docs.sort_unstable_by_key(|d| (d.0 .2[0], d.0 .0, d.0 .1));
            docs.dedup_by_key(|d| (d.0 .2[0], d.0 .0, d.0 .1));
            for ((t, id, b), ws, mut f, mine) in docs {
                if split.contains(&(t, id)) {
                    f |= SPLIT;
                }
                match blocks.last_mut() {
                    Some((l, c)) if l[0] == b[0] && l[1] == b[1] => *c += 1,
                    _ => blocks.push((b, 1)),
                }
                if f != 0 {
                    page.push((n, (f as u64) | (t as u64) << 4, id as u64));
                    checks += 1;
                    if page.len() == CHECK_PAGE {
                        flush_check(&mut page, &mut check, &mut check_pages);
                    }
                }
                // (Its words of its row's name: sure, unless it's of more than one block, a
                // list, or not its name tag's.)
                let doubt = f & (UNNAMED | SPLIT | LIST) != 0;
                for (j, w) in ws.iter().enumerate() {
                    if ws[..j].contains(w) {
                        continue;
                    }
                    // (A feature's number, and whether this word of it is one to check it for.)
                    // (An address's words: sure, all of them, being of its tags and its town; but
                    // of more than one block, to count once, #1561.)
                    let check = if w.starts_with(ADDRESS) { f & SPLIT != 0 } else { doubt || !ws[..mine].contains(w) };
                    let v = (n as u32) << 1 | check as u32;
                    let mut r = Vec::new();
                    put(&mut r, v as u64);
                    r.extend_from_slice(w.as_bytes());
                    record(&parts[hash_of(w) % PARTS], &r)?;
                }
                n += 1;
            }
        }
        flush_check(&mut page, &mut check, &mut check_pages);
        for w in &parts {
            w.lock().unwrap().flush()?;
        }
        drop(parts);
        std::fs::write(format!("{dir}/words.check.bin"), &check)?;
        // The blocks, each with how many features: in pages.
        let (mut bin, mut pages, mut first) = (Vec::new(), Vec::new(), 0u64);
        for p in blocks.chunks(PAGE_BLOCKS) {
            let (mut b, mut end) = (Vec::new(), 0u64);
            for (blk, n) in p {
                put(&mut b, zig(blk[0] as i64 - end as i64));
                put(&mut b, blk[1]);
                put(&mut b, blk[2]);
                put(&mut b, *n);
                end = blk[0] + blk[1];
            }
            let z = zstd::bulk::compress(&b, 19).expect("zstd");
            pages.push((first, bin.len(), z.len(), p[0].0[0]));
            bin.extend_from_slice(&z);
            first += p.iter().map(|x| x.1).sum::<u64>();
        }
        std::fs::write(format!("{dir}/words.blocks.bin"), &bin)?;
        // Each part's lists, written in its words' order; then all parts' merged in it.
        for i in 0..PARTS {
            let mut lists: rustc_hash::FxHashMap<String, Vec<u32>> = Default::default();
            records(&format!("{tmp}/w{i}"), |r| {
                let mut at = 0;
                let v = get(r, &mut at).unwrap_or(0) as u32;
                let w = String::from_utf8_lossy(&r[at..]);
                let l = match lists.get_mut(w.as_ref()) {
                    Some(l) => l,
                    None => lists.entry(w.into_owned()).or_default(),
                };
                if l.last() != Some(&v) {
                    l.push(v);
                }
            })?;
            let mut lists: Vec<(String, Vec<u32>)> = lists.into_iter().collect();
            lists.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            let mut out = std::io::BufWriter::new(std::fs::File::create(format!("{tmp}/s{i}"))?);
            for (w, l) in lists {
                let (head, body) = encoded(&l);
                let mut r = Vec::new();
                for v in [w.len(), l.len(), head.len()] {
                    put(&mut r, v as u64);
                }
                r.extend_from_slice(w.as_bytes());
                r.extend_from_slice(&head);
                r.extend_from_slice(&body);
                let mut n = Vec::new();
                put(&mut n, r.len() as u64);
                out.write_all(&n)?;
                out.write_all(&r)?;
            }
            out.flush()?;
        }
        let (dict, post, dictn, words) = lists_of(&dir, &tmp)?;
        std::fs::remove_dir_all(&tmp)?;
        // (Each file in parts, as the name index's tables are: a server's cache, missing a
        // range, reads its file from the start up to it, #339.)
        let most = std::env::var("PART_MAX").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(4e6) as u64;
        let mut parts = serde_json::Map::new();
        for f in ["post", "dict", "check", "blocks"] {
            parts.insert(f.to_string(), serde_json::json!(in_parts(&format!("{dir}/words.{f}"), most)?));
        }
        let j = serde_json::json!({
            "format": "words-4", "docs": n, "chunk": CHUNK, "split_addresses": true,
            "check": check_pages.iter().map(|(f, a, n)| serde_json::json!([f, a, n])).collect::<Vec<_>>(),
            "dict": dict.iter().map(|(w, a, n, at)| serde_json::json!([w, a, n, at])).collect::<Vec<_>>(),
            "blocks": pages.iter().map(|(f, a, n, s)| serde_json::json!([f, a, n, s])).collect::<Vec<_>>(),
            "parts": parts,
        });
        std::fs::write(format!("{dir}/words.json"), j.to_string())?;
        Ok(format!("words: {n} features in {} blocks, {words} words, {:.2} MB of lists, {:.2} MB of words, {:.2} MB of blocks, {checks} to check in {:.2} MB", blocks.len(), post as f64 / 1e6, dictn as f64 / 1e6, bin.len() as f64 / 1e6, check.len() as f64 / 1e6))
    }
}

/// The files, of these features and each one's name's words (each feature once): as Spill's.
#[cfg(test)]
pub fn write(dir: &str, docs: Vec<(Doc, Vec<String>, u8, usize)>) -> std::io::Result<String> {
    let end = docs.iter().map(|d| d.0 .2[0] + 1).max().unwrap_or(1);
    let s = Spill::new(dir, end)?;
    for (d, ws, f, mine) in &docs {
        s.add((*d, ws, *f, *mine))?;
    }
    s.finish()
}

/// A file (its path, but ".bin") cut into parts of at most `most` bytes (path.0.bin, …: at least
/// one), and gone: their lengths.
fn in_parts(path: &str, most: u64) -> std::io::Result<Vec<u64>> {
    use std::io::Read;
    let mut f = std::fs::File::open(format!("{path}.bin"))?;
    let (mut lens, mut buf) = (Vec::new(), vec![0u8; most.max(1) as usize]);
    loop {
        let mut n = 0;
        while n < buf.len() {
            let got = f.read(&mut buf[n..])?;
            if got == 0 {
                break;
            }
            n += got;
        }
        if n == 0 && !lens.is_empty() {
            break;
        }
        std::fs::write(format!("{path}.{}.bin", lens.len()), &buf[..n])?;
        lens.push(n as u64);
        if n < buf.len() {
            break;
        }
    }
    std::fs::remove_file(format!("{path}.bin"))?;
    Ok(lens)
}

/// A list's head (its chunks' first values and lengths: none if it's of one) and body.
fn encoded(l: &[u32]) -> (Vec<u8>, Vec<u8>) {
    let (mut head, mut body) = (Vec::new(), Vec::new());
    if l.len() > CHUNK {
        put(&mut head, l.len().div_ceil(CHUNK) as u64);
        let mut prev_first = 0u64;
        for c in l.chunks(CHUNK) {
            let (mut b, mut prev) = (Vec::new(), c[0] as u64);
            for &d in &c[1..] {
                put(&mut b, d as u64 - prev);
                prev = d as u64;
            }
            put(&mut head, c[0] as u64 - prev_first);
            put(&mut head, b.len() as u64);
            prev_first = c[0] as u64;
            body.extend_from_slice(&b);
        }
    } else {
        let mut prev = 0u64;
        for &d in l {
            put(&mut body, d as u64 - prev);
            prev = d as u64;
        }
    }
    (head, body)
}

/// The lists, from the parts' sorted files (tmp's s0…), and the dictionary's pages: each its
/// first word, where it is, and where its first word's list is. And how many words.
#[allow(clippy::type_complexity)]
fn lists_of(dir: &str, tmp: &str) -> std::io::Result<(Vec<(String, usize, usize, usize)>, usize, usize, usize)> {
    use std::io::{BufRead, Read, Write};
    // (A sorted file's next list: its word, count, head and body.)
    type Next = Option<(String, usize, Vec<u8>, Vec<u8>)>;
    fn next(r: &mut std::io::BufReader<Lazy>) -> std::io::Result<Next> {
        if r.fill_buf()?.is_empty() {
            return Ok(None);
        }
        let varint = |r: &mut std::io::BufReader<Lazy>| -> std::io::Result<u64> {
            let (mut n, mut s) = (0u64, 0);
            loop {
                let mut x = [0u8];
                r.read_exact(&mut x)?;
                n |= ((x[0] & 127) as u64) << s;
                if x[0] & 128 == 0 {
                    return Ok(n);
                }
                s += 7;
            }
        };
        let n = varint(r)? as usize;
        let mut b = vec![0u8; n];
        r.read_exact(&mut b)?;
        let mut at = 0;
        let mut g = || get(&b, &mut at).unwrap_or(0) as usize;
        let (wl, count, hl) = (g(), g(), g());
        let w = String::from_utf8_lossy(&b[at..at + wl]).into_owned();
        let head = b[at + wl..at + wl + hl].to_vec();
        let body = b[at + wl + hl..].to_vec();
        Ok(Some((w, count, head, body)))
    }
    let mut ins: Vec<std::io::BufReader<Lazy>> = (0..PARTS).map(|i| std::io::BufReader::with_capacity(HELD, Lazy { path: format!("{tmp}/s{i}"), at: 0 })).collect();
    let mut heap = std::collections::BinaryHeap::new();
    let mut held: Vec<Next> = Vec::new();
    for (i, r) in ins.iter_mut().enumerate() {
        let x = next(r)?;
        if let Some(x) = &x {
            heap.push(std::cmp::Reverse((x.0.clone(), i)));
        }
        held.push(x);
    }
    let mut post = std::io::BufWriter::new(std::fs::File::create(format!("{dir}/words.post.bin"))?);
    let (mut posted, mut dict, mut page, mut pages, mut words) = (0usize, Vec::new(), String::new(), Vec::new(), 0usize);
    let (mut first, mut first_at) = (String::new(), 0);
    let flush = |page: &mut String, first: &str, at: usize, dict: &mut Vec<u8>, pages: &mut Vec<(String, usize, usize, usize)>| {
        if page.is_empty() {
            return;
        }
        let z = zstd::bulk::compress(page.as_bytes(), 19).expect("zstd");
        pages.push((first.to_string(), dict.len(), z.len(), at));
        dict.extend_from_slice(&z);
        page.clear();
    };
    while let Some(std::cmp::Reverse((_, i))) = heap.pop() {
        let (w, count, head, body) = held[i].take().unwrap();
        held[i] = next(&mut ins[i])?;
        if let Some(x) = &held[i] {
            heap.push(std::cmp::Reverse((x.0.clone(), i)));
        }
        if page.is_empty() {
            (first, first_at) = (w.clone(), posted);
        }
        post.write_all(&head)?;
        post.write_all(&body)?;
        posted += head.len() + body.len();
        words += 1;
        page.push_str(&format!("{w}\t{count}\t{}\t{}\n", head.len(), head.len() + body.len()));
        if page.len() >= DICT_PAGE {
            flush(&mut page, &first, first_at, &mut dict, &mut pages);
        }
    }
    flush(&mut page, &first, first_at, &mut dict, &mut pages);
    post.flush()?;
    std::fs::write(format!("{dir}/words.dict.bin"), &dict)?;
    Ok((pages, posted, dict.len(), words))
}

pub fn entry(page: &str, at: u64, word: &str) -> Option<(usize, u64, usize, usize)> {
    let mut at = at;
    for l in page.lines() {
        let mut f = l.split('\t');
        let w = f.next()?;
        let (n, head, bytes): (usize, usize, usize) = (f.next()?.parse().ok()?, f.next()?.parse().ok()?, f.next()?.parse().ok()?);
        if w == word {
            return Some((n, at, head, bytes));
        }
        at += bytes as u64;
    }
    None
}
/// The lines of a page's words starting so, as entry's.
pub fn starting(page: &str, at: u64, start: &str) -> Vec<(usize, u64, usize, usize)> {
    let (mut at, mut out) = (at, Vec::new());
    for l in page.lines() {
        let mut f = l.split('\t');
        let (Some(w), Some(n), Some(head), Some(bytes)) = (f.next(), f.next().and_then(|v| v.parse().ok()), f.next().and_then(|v| v.parse().ok()), f.next().and_then(|v| v.parse::<usize>().ok())) else { break };
        if w.starts_with(start) {
            out.push((n, at, head, bytes));
        }
        at += bytes as u64;
    }
    out
}
/// A list of CHUNK or fewer, whole.
pub fn short(b: &[u8]) -> Option<Vec<u32>> {
    let (mut at, mut out, mut prev) = (0, Vec::new(), 0u64);
    while at < b.len() {
        prev += get(b, &mut at)?;
        out.push(prev as u32);
    }
    Some(out)
}
/// A longer list's head: each chunk's first number, and where its bytes are after the head.
pub fn head(b: &[u8]) -> Option<Vec<(u32, usize, usize)>> {
    let mut at = 0;
    let n = get(b, &mut at)? as usize;
    let (mut out, mut first, mut off) = (Vec::with_capacity(n), 0u64, 0usize);
    for _ in 0..n {
        first += get(b, &mut at)?;
        let len = get(b, &mut at)? as usize;
        out.push((first as u32, off, len));
        off += len;
    }
    Some(out)
}
/// A chunk's numbers, from its first.
pub fn chunk(first: u32, b: &[u8]) -> Option<Vec<u32>> {
    let (mut at, mut out, mut prev) = (0, vec![first], first as u64);
    while at < b.len() {
        prev += get(b, &mut at)?;
        out.push(prev as u32);
    }
    Some(out)
}
/// A blocks' page, unpacked: each block (start, length, src) and its features.
pub fn block_page(b: &[u8]) -> Option<Vec<([u64; 3], u64)>> {
    let (mut at, mut out, mut end) = (0, Vec::new(), 0i64);
    while at < b.len() {
        let start = end + unzig(get(b, &mut at)?);
        let (n, src, docs) = (get(b, &mut at)?, get(b, &mut at)?, get(b, &mut at)?);
        out.push(([start as u64, n, src], docs));
        end = start + n as i64;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_address_its_text_and_words() {
        let tags = |kv: &'static [(&'static str, &'static str)]| move |k: &str| kv.iter().find(|p| p.0 == k).map(|p| p.1.to_string());
        let t = tags(&[("addr:housenumber", "35"), ("addr:street", "Dekay Street"), ("@town", "Kitchener"), ("@region", "Ontario")]);
        assert_eq!(address_text(&t).as_deref(), Some("35 Dekay Street, Kitchener, Ontario"));
        // (Its city, and the town only if it isn't that.)
        let t = tags(&[("addr:housenumber", "35"), ("addr:street", "Dekay Street"), ("addr:city", "Kitchener"), ("@town", "kitchener"), ("@region", "Ontario")]);
        assert_eq!(address_text(&t).as_deref(), Some("35 Dekay Street, Kitchener, Ontario"));
        let t = tags(&[("addr:housenumber", "10"), ("addr:place", "Hope"), ("addr:city", "Bigtown"), ("@town", "Hope")]);
        assert_eq!(address_text(&t).as_deref(), Some("10 Hope, Bigtown, Hope"));
        assert_eq!(address_text(&tags(&[("addr:street", "Dekay Street")])), None);
        // (Marked, apart from names', and "street" is "st".)
        let ws = |v: &str| address_words(v);
        assert_eq!(ws("100 queen street west toronto"), ws("100 queen st w toronto"));
        assert!(ws("35 dekay st").iter().all(|w| w.starts_with(ADDRESS)));
        assert!(!ws("35 dekay st").contains(&"dekay".to_string()));
    }

    #[test]
    fn cjk_as_characters_and_pairs() {
        assert_eq!(tokens("渋谷駅 east"), ["渋", "渋谷", "谷", "谷駅", "駅", "east"]);
        assert_eq!(tokens("7号店"), ["7", "号", "号店", "店"]);
        assert_eq!(tokens("tim hortons"), ["tim", "hortons"]);
    }
    // A feature in two blocks side by side, once in each, and to check (SPLIT); one twice in
    // a block, once. In pack order, across the spill's buckets.
    #[test]
    fn a_spill_files_records_as_they_were() {
        let p = std::env::temp_dir().join(format!("spill-{}", std::process::id())).to_str().unwrap().to_string();
        // (None; and enough for a few frames.)
        for n in [0u32, 200_000] {
            let w = writer(&p).unwrap();
            (0..n).for_each(|i| record(&w, format!("word{i}").as_bytes()).unwrap());
            w.lock().unwrap().flush().unwrap();
            let mut got = 0;
            records(&p, |r| {
                assert_eq!(r, format!("word{got}").as_bytes());
                got += 1;
            })
            .unwrap();
            assert_eq!(got, n);
            assert!(!std::path::Path::new(&p).exists());
        }
    }
    fn j_split(d: &str) -> serde_json::Value {
        serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(format!("{d}/words.json")).unwrap()).unwrap()["split_addresses"].clone()
    }
    #[test]
    fn a_feature_once_a_block_in_pack_order() {
        let dir = std::env::temp_dir().join(format!("words-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_str().unwrap();
        let w = |s: &str| s.split(' ').map(String::from).collect::<Vec<_>>();
        let docs = vec![
            ((1, 7, [1000, 10, 2]), w("grand river \u{2}main"), 0, 2),
            ((1, 5, [0, 10, 1]), w("grand river \u{2}main"), 0, 2),
            ((1, 7, [10, 10, 1]), w("grand river \u{2}main"), 0, 2),
            ((0, 3, [1000, 10, 2]), w("lcbo"), 0, 1),
            ((0, 3, [1000, 10, 2]), w("lcbo"), 0, 1),
        ];
        let said = write(d, docs).unwrap();
        assert!(said.starts_with("words: 4 features in 3 blocks, 4 words"), "{said}");
        assert_eq!(j_split(d), serde_json::json!(true));
        let j: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(format!("{d}/words.json")).unwrap()).unwrap();
        let check = std::fs::read(format!("{d}/words.check.0.bin")).unwrap();
        let c = zstd::bulk::decompress(&check[..j["check"][0][2].as_u64().unwrap() as usize], 1 << 20).unwrap();
        let (mut at, mut got) = (0, Vec::new());
        while at < c.len() {
            got.push([get(&c, &mut at).unwrap(), get(&c, &mut at).unwrap(), get(&c, &mut at).unwrap()]);
        }
        // (Numbers 1 and 3, way 7: from the page's first, 1.)
        assert_eq!(j["check"][0][0], 1);
        assert_eq!(got, [[0, SPLIT as u64 | 1 << 4, 7], [2, SPLIT as u64 | 1 << 4, 7]]);
        let post = std::fs::read(format!("{d}/words.post.0.bin")).unwrap();
        let dict = String::from_utf8(zstd::bulk::decompress(&std::fs::read(format!("{d}/words.dict.0.bin")).unwrap(), 1 << 20).unwrap()).unwrap();
        let (mut lists, mut at) = (Vec::new(), 0);
        for l in dict.lines() {
            let f: Vec<&str> = l.split('\t').collect();
            let n: usize = f[3].parse().unwrap();
            lists.push((f[0].to_string(), short(&post[at..at + n]).unwrap()));
            at += n;
        }
        // (Way 5 sure; way 7 in its blocks, to check, of its address too, #1561; node 3 sure.)
        assert_eq!(lists, [("\u{2}main".to_string(), vec![0, 3, 7]), ("grand".into(), vec![0, 3, 7]), ("lcbo".into(), vec![4]), ("river".into(), vec![0, 3, 7])]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
