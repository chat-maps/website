// SPDX-License-Identifier: AGPL-3.0-only
// The writing half of js/goblin/themes.js: themeOf, headOf (as JSON) and wayNamesOf,
// byte for byte; and js/map/core/filters.js's norm, which headOf's name filters use. Its
// comments say what each is.

use crate::codec::Rec;
use crate::json;
use regex::Regex;
use rustc_hash::FxHashMap;
use std::collections::HashSet;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

pub const THEMES: [&str; 7] = ["poi", "buildings", "addresses", "points", "land", "roads", "routes"];

const POINTY: [&str; 16] = ["tree", "shrub", "crossing", "street_lamp", "traffic_signals", "stop", "give_way", "bus_stop", "pole", "tower", "gate", "bollard", "kerb", "turning_circle", "milestone", "rock"];
const PLACE_KEYS: [&str; 15] = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse"];
const LAND: [&str; 8] = ["landuse", "natural", "waterway", "water", "landcover", "barrier", "power", "man_made"];

/// JS truthiness of a tag: there and not "".
fn truthy(r: &Rec, k: &str) -> bool {
    r.tag(k).is_some_and(|v| !v.is_empty())
}

pub fn theme_of(r: &Rec) -> usize {
    let has = |k: &str| r.tag(k).is_some();
    if r.t == 2 {
        let ty = r.tag("type");
        if matches!(ty, Some("route" | "route_master" | "boundary" | "network")) || truthy(r, "boundary") {
            return 6;
        }
    }
    if truthy(r, "building") || truthy(r, "building:part") {
        return if PLACE_KEYS.iter().any(|k| has(k)) { 0 } else { 1 };
    }
    if r.t == 0 && !truthy(r, "name") && r.tags.iter().any(|(_, v)| POINTY.contains(&v.as_str())) {
        return 3;
    }
    if truthy(r, "highway") || truthy(r, "railway") || truthy(r, "aeroway") || truthy(r, "public_transport") {
        return 5;
    }
    if LAND.iter().any(|k| has(k)) {
        return 4;
    }
    if r.tags.iter().all(|(k, _)| k.starts_with("addr:") || k == "source") {
        return 2;
    }
    0
}

static DESCRIPTIVE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(addr:|name|alt_name|old_name|official_name|short_name|loc_name|source|check_date|opening_hours|note|description|website|phone|email|wikidata|wikipedia|ref|operator|brand|survey|fixme|start_date|height|level|gtfs|network:wikidata|operator:wikidata|brand:wikidata|building:levels)").unwrap());
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z][a-z_]{0,39}(;[a-z][a-z_]{0,39})*$").unwrap());
const MIN_USES: u32 = 10;

// Accents on Latin, Greek and Cyrillic letters; other scripts' marks are their letters' own (#335).
static ACCENTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([\p{Latin}\p{Greek}\p{Cyrillic}])\p{M}+").unwrap());
static APOS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"['’`]").unwrap());
static NOT_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{M}\p{N}]+").unwrap());

/// Korean's final consonants (U+11A8 to U+11C2) as the initial ones they are when the next
/// syllable starts, a double one as two (js/map/core/filters.js HANGUL_FINALS): left decomposed,
/// each step typed is then the start of the whole (서, 성, 서우, 서울: #580).
const HANGUL_FINALS: [&str; 27] = ["ᄀ", "ᄁ", "ᄀᄉ", "ᄂ", "ᄂᄌ", "ᄂᄒ", "ᄃ", "ᄅ", "ᄅᄀ", "ᄅᄆ", "ᄅᄇ", "ᄅᄉ", "ᄅᄐ", "ᄅᄑ", "ᄅᄒ", "ᄆ", "ᄇ", "ᄇᄉ", "ᄉ", "ᄊ", "ᄋ", "ᄌ", "ᄎ", "ᄏ", "ᄐ", "ᄑ", "ᄒ"];
fn hangul_finals(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c as u32 {
            n @ 0x11A8..=0x11C2 => out.push_str(HANGUL_FINALS[(n - 0x11A8) as usize]),
            _ => out.push(c),
        }
    }
    out
}

/// js/map/core/filters.js's norm, but for its padding spaces (words trims them anyway).
pub fn norm(s: &str) -> String {
    quick_norm(s).unwrap_or_else(|| slow_norm(s))
}
fn slow_norm(s: &str) -> String {
    let d: String = s.nfkd().collect();
    let d = hangul_finals(&ACCENTED.replace_all(&d, "$1"));
    let d = d.to_lowercase();
    let d = APOS.replace_all(&d, "");
    NOT_WORD.replace_all(&d, " ").trim().to_string()
}

/// Below U+0530 (Latin, Greek, Cyrillic), each character's norm, alone, but for its non-word
/// characters left as a space each: what it adds to its text's, where that has no character
/// norm keeps a mark of (U+0300–U+036F, ´, İ, …) and no Σ, even decomposed (ς at a word's end). (None: not so.)
static QUICK: LazyLock<Vec<Option<Box<str>>>> = LazyLock::new(|| {
    (0..0x530u32)
        .map(|n| {
            let c = char::from_u32(n)?;
            let d: String = c.to_string().nfkd().collect();
            if d.contains('Σ') {
                return None;
            }
            let d = ACCENTED.replace_all(&d, "$1").into_owned();
            let d = APOS.replace_all(&d.to_lowercase(), "").into_owned();
            let d = NOT_WORD.replace_all(&d, " ").into_owned();
            d.chars().all(|c| (c as u32) < 0x530 && !MARK.is_match(c.encode_utf8(&mut [0; 4]))).then(|| d.into())
        })
        .collect()
});
static MARK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{M}$").unwrap());

/// norm, character by character (QUICK), for text of those characters only.
fn quick_norm(s: &str) -> Option<String> {
    let mut out = String::with_capacity(s.len());
    let mut space = true; // (none at the start)
    for c in s.chars() {
        let q = QUICK.get(c as usize)?.as_deref()?;
        for d in q.chars() {
            if d == ' ' {
                if !space {
                    out.push(' ');
                }
                space = true;
            } else {
                out.push(d);
                space = false;
            }
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    Some(out)
}

pub fn name_hash(s: &str) -> u32 {
    let mut h: u32 = 2166136261;
    for c in s.encode_utf16() {
        h = (h ^ c as u32).wrapping_mul(16777619);
    }
    h
}

/// wayNamesOf: the records theme by theme.
pub fn way_names_of(parts: &[Vec<&Rec>]) -> Vec<u8> {
    let lists: Vec<Vec<u32>> = parts
        .iter()
        .map(|rs| {
            let mut l: Vec<u32> = rs.iter().filter(|r| r.t == 1).filter_map(|r| r.tag("name")).map(name_hash).collect::<HashSet<u32>>().into_iter().collect();
            l.sort_unstable();
            l
        })
        .collect();
    let mut out = Vec::new();
    for l in &lists {
        out.extend_from_slice(&(l.len() as u32).to_le_bytes());
    }
    for l in &lists {
        for h in l {
            out.extend_from_slice(&h.to_le_bytes());
        }
    }
    out
}

/// JS's default sort: by UTF-16 code units.
// ---------- poi pieces (goblin-10): js/goblin/themes.js poiPieces ----------
pub const PIECE: usize = THEMES.len();
const MAX_PIECES: usize = 24;
const PIECE_WEIGHT: usize = 8192;

fn kind_of(r: &Rec) -> String {
    for k in PLACE_KEYS {
        if let Some(v) = r.tag(k) {
            return format!("{k}={v}");
        }
    }
    "~".into()
}
fn points_of(g: &Option<crate::geometry::Geom>) -> usize {
    use crate::geometry::Geom;
    fn n(g: &Geom) -> usize {
        match g {
            Geom::Point(_) => 1,
            Geom::LineString(c) | Geom::MultiPoint(c) => c.len(),
            Geom::Polygon(ls) | Geom::MultiLineString(ls) => ls.iter().map(|l| l.len()).sum(),
            Geom::MultiPolygon(ps) => ps.iter().flatten().map(|l| l.len()).sum(),
            Geom::GeometryCollection(gs) => gs.iter().map(n).sum(),
        }
    }
    g.as_ref().map_or(0, n)
}
pub(crate) fn weight_of(r: &Rec) -> usize {
    let mut n = 16 + 8 * (points_of(&r.g) + points_of(&r.o));
    for (k, v) in &r.tags {
        n += k.encode_utf16().count() + v.encode_utf16().count();
    }
    n
}
/// A tile's poi records (by index into `records`), in pieces, as poiPieces.
pub fn poi_pieces(records: &[&Rec]) -> Vec<Vec<usize>> {
    let mut kinds: FxHashMap<String, Vec<usize>> = FxHashMap::default();
    for (i, r) in records.iter().enumerate() {
        kinds.entry(kind_of(r)).or_default().push(i);
    }
    let mut sorted: Vec<&String> = kinds.keys().collect();
    sorted.sort_by(|a, b| js_cmp(a, b));
    let total: usize = records.iter().map(|r| weight_of(r)).sum();
    let min = PIECE_WEIGHT.max(total.div_ceil(MAX_PIECES - 1));
    let mut pieces = Vec::new();
    let (mut cur, mut w) = (Vec::new(), 0);
    for k in sorted {
        for &i in &kinds[k] {
            cur.push(i);
            w += weight_of(records[i]);
        }
        if w >= min {
            pieces.push(std::mem::take(&mut cur));
            w = 0;
        }
    }
    if !cur.is_empty() {
        pieces.push(cur);
    }
    pieces
}

pub fn js_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// headOf(records, { keys, bits }) as JSON.stringify writes it, without the closing brace (the
/// caller adds the big list): `{"probes":[…]`, no names' Bloom filters (#406). bits: each record's theme bits,
/// if not its theme's alone. A probe: [kept, stripped, types, themes, its records' count] (#523).
pub fn head_of(records: &[Rec], keys: Option<&HashSet<String>>, bits: Option<&[u32]>) -> String {
    head_and_tallies(records, keys, bits).0
}

/// head_of, and its probes' tallies (#585, js/goblin/themes.js headAndTallies): of each probe,
/// in the head's order, how many of its records have each key it strips, in its stripped keys'
/// order; None where every one has each (or it strips none). Not in the head (a sixth of its
/// bytes): tallies.bin (themed's TALLIES), for goblin-rs columns' counts. And how many keys
/// each strips (for columns::encode_tallies).
pub fn head_and_tallies(records: &[Rec], keys: Option<&HashSet<String>>, bits: Option<&[u32]>) -> (String, Vec<Option<Vec<u32>>>, Vec<usize>) {
    let themes: Vec<usize> = records.iter().map(theme_of).collect();
    // (Counted by JS's own key, `${k}=${v}`, one buffer reused to look it up.)
    let mut uses: FxHashMap<String, u32> = FxHashMap::default();
    let mut kv = String::new();
    let kv_of = |k: &str, v: &str, kv: &mut String| {
        kv.clear();
        kv.push_str(k);
        kv.push('=');
        kv.push_str(v);
    };
    for r in records {
        for (k, v) in &r.tags {
            kv_of(k, v, &mut kv);
            match uses.get_mut(kv.as_str()) {
                Some(n) => *n += 1,
                None => {
                    uses.insert(kv.clone(), 1);
                }
            }
        }
    }
    let mut keyable: FxHashMap<&str, bool> = FxHashMap::default();
    // Probes in first-made order: [kept as JSON, stripped keys (first-seen order), types, themes, records].
    let mut probes: Vec<(String, Vec<&str>, FxHashMap<&str, u32>, u8, u32, u32)> = Vec::new();
    let mut probe_at: FxHashMap<String, usize> = FxHashMap::default();
    for (i, r) in records.iter().enumerate() {
        let mut ks: Vec<&(String, String)> = r.tags.iter().collect();
        ks.sort_by(|a, b| js_cmp(&a.0, &b.0));
        let mut kept: Vec<(&str, &str)> = Vec::new();
        let mut stripped: Vec<&str> = Vec::new();
        for (k, v) in ks {
            let can = *keyable.entry(k.as_str()).or_insert_with(|| !DESCRIPTIVE.is_match(k) && keys.is_none_or(|s| s.contains(k)));
            if can && (WORD.is_match(v) || {
                kv_of(k, v, &mut kv);
                uses[kv.as_str()] >= MIN_USES
            }) {
                kept.push((k, v));
            } else {
                stripped.push(k);
            }
        }
        let mut kj = String::new();
        json::object_of_strings(&mut kj, &kept);
        let key = format!("{}{}", themes[i], kj);
        let at = match probe_at.get(&key) {
            Some(&at) => at,
            None => {
                probe_at.insert(key, probes.len());
                probes.push((kj, Vec::new(), FxHashMap::default(), 0, 0, 0));
                probes.len() - 1
            }
        };
        let p = &mut probes[at];
        for k in stripped {
            match p.2.get_mut(k) {
                Some(n) => *n += 1,
                None => {
                    p.2.insert(k, 1);
                    p.1.push(k);
                }
            }
        }
        p.3 |= 1 << r.t;
        p.4 |= bits.map_or(1 << themes[i], |b| b[i]);
        p.5 += 1;
    }
    let mut out = String::from("{\"probes\":[");
    let (mut tallies, mut strips) = (Vec::with_capacity(probes.len()), Vec::with_capacity(probes.len()));
    for (n, (kj, mut stripped, has, types, th, count)) in probes.into_iter().enumerate() {
        if n > 0 {
            out.push(',');
        }
        out.push('[');
        out.push_str(&kj);
        out.push_str(",[");
        stripped.sort_by(|a, b| js_cmp(a, b));
        for (j, k) in stripped.iter().enumerate() {
            if j > 0 {
                out.push(',');
            }
            json::string(&mut out, k);
        }
        out.push_str(&format!("],{types},{th},{count}]"));
        tallies.push(stripped.iter().any(|k| has[k] < count).then(|| stripped.iter().map(|k| has[k]).collect()));
        strips.push(stripped.len());
    }
    out.push(']');
    (out, tallies, strips)
}

#[cfg(test)]
mod norm_tests {
    use super::norm;
    use unicode_normalization::UnicodeNormalization;
    // test/norm.test.mjs has the same.
    #[test]
    fn marks_kept_but_accents() {
        for (a, b) in [("Café", "cafe"), ("Hà Nội", "ha noi"), ("McDonald's", "mcdonalds"), ("バス", "バス"), ("ﾊﾞｽ", "バス"), ("ぶどう", "ぶどう"), ("दिल्ली", "दिल्ली"), ("กรุงเทพ", "กรุงเทพ"), ("Ελληνικά", "ελληνικα")] {
            assert_eq!(norm(a), b.nfd().collect::<String>(), "{a}");
        }
    }
    /// Korean typed partway is the start of the whole (#580; test/norm.test.mjs the same).
    #[test]
    fn korean_typed_partway() {
        for (whole, steps) in [("서울", &["ㅅ", "서", "성", "서우", "서울"][..]), ("부산", &["ㅂ", "부", "붓", "부사", "부산"][..]), ("닭갈비", &["다", "달", "닭", "닭가", "닭갈", "닭갈ㅂ", "닭갈비"][..])] {
            for t in steps {
                assert!(norm(whole).starts_with(&norm(t)), "{t} -> {whole}");
            }
        }
        assert_ne!(norm("성"), norm("서"));
        assert_ne!(norm("서울"), norm("설"));
        for c in 0x11A8..=0x11C2u32 {
            let s: String = ['\u{1100}', '\u{1161}', char::from_u32(c).unwrap()].iter().collect();
            assert!(!norm(&s).chars().any(|c| (0x11A8..=0x11C2).contains(&(c as u32))), "{s}");
        }
    }
    /// quick_norm is norm wherever it answers: on text of random characters, most of them
    /// below U+0530, with some marks, Σ, İ, apostrophes and spaces among them.
    #[test]
    fn quick_norm_as_norm() {
        let mut seed = 7u64;
        let mut next = |n: u32| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 33) % n as u64) as u32
        };
        let odd = ['\u{301}', '\u{308}', 'Σ', 'Ϲ', 'İ', '´', '\'', '’', ' ', ' ', '-', 'ﬁ', '½', '\u{1100}', '가'];
        let mut answered = 0;
        for _ in 0..300_000 {
            let len = 1 + next(12);
            let s: String = (0..len)
                .map(|_| match next(10) {
                    0 => odd[next(odd.len() as u32) as usize],
                    1..=3 => char::from_u32(0x20 + next(0x60)).unwrap(),
                    _ => char::from_u32(next(0x530)).filter(|c| !c.is_control()).unwrap_or('a'),
                })
                .collect();
            if let Some(q) = super::quick_norm(&s) {
                answered += 1;
                assert_eq!(q, super::slow_norm(&s), "{s:?}");
            }
        }
        assert!(answered > 100_000, "{answered}");
    }
}
