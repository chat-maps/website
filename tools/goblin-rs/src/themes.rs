// SPDX-License-Identifier: AGPL-3.0-only
// The writing half of js/goblin/themes.js: themeOf and headOf (as JSON),
// byte for byte; and js/shared/filters.js's norm, which headOf's name filters use. Its
// comments say what each is.

use crate::codec::Rec;
use crate::json;
use regex::Regex;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::HashSet;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

pub const THEMES: [&str; 7] = ["poi", "buildings", "addresses", "points", "land", "roads", "routes"];

const POINTY: [&str; 16] = ["tree", "shrub", "crossing", "street_lamp", "traffic_signals", "stop", "give_way", "bus_stop", "pole", "tower", "gate", "bollard", "kerb", "turning_circle", "milestone", "rock"];
const PLACE_KEYS: [&str; 15] = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse"];
const LAND: [&str; 8] = ["landuse", "natural", "waterway", "water", "landcover", "barrier", "power", "man_made"];

pub fn theme_of(r: &Rec) -> usize {
    theme_of_tags(r.t, r.tags.iter().map(|(k, v)| (k.as_str(), v.as_str())))
}
pub fn theme_of_tags<'a>(t: u8, tags: impl Iterator<Item = (&'a str, &'a str)>) -> usize {
    // (One look at each tag, for all that's asked of them: themeOf's questions, in its order.)
    let (mut kin, mut building, mut place, mut name, mut pointy, mut road, mut land, mut address) = (false, false, false, false, false, false, false, true);
    // (Only noise, #1531: what an import left, a source alone, say.)
    let (mut noise, mut any) = (true, false);
    for (k, v) in tags {
        // (An address's town and region, the build's (themed address_towns): not of its kind.)
        if k == "@town" || k == "@region" {
            continue;
        }
        let some = !v.is_empty();
        match k {
            "type" => kin |= matches!(v, "route" | "route_master" | "boundary" | "network"),
            "boundary" => kin |= some,
            "building" | "building:part" => building |= some,
            "name" => name |= some,
            "highway" | "railway" | "aeroway" => road |= some,
            "public_transport" => (road, place) = (road || some, true),
            _ => {
                place = place || PLACE_KEYS.contains(&k);
                land = land || LAND.contains(&k);
            }
        }
        pointy = pointy || t == 0 && POINTY.contains(&v) && !crate::is_noise(k);
        address = address && (k.starts_with("addr:") || crate::is_noise(k));
        noise = noise && crate::is_noise(k);
        any = true;
    }
    if t == 2 && kin {
        6
    } else if building {
        if place { 0 } else { 1 }
    } else if pointy && !name {
        3
    } else if road {
        5
    } else if land {
        4
    } else if noise && any {
        // (A node with the points, a way or relation with the land: not the addresses, nor the
        // places most layers read.)
        if t == 0 { 3 } else { 4 }
    } else if address {
        2
    } else {
        0
    }
}

static DESCRIPTIVE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(@town$|@region$|addr:|name|alt_name|old_name|official_name|short_name|loc_name|source|check_date|opening_hours|note|description|website|phone|email|wikidata|wikipedia|ref|operator|brand|survey|fixme|start_date|height|level|gtfs|network:wikidata|operator:wikidata|brand:wikidata|building:levels)").unwrap());
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z][a-z_]{0,39}(;[a-z][a-z_]{0,39})*$").unwrap());
const MIN_USES: u32 = 10;

// Accents on Latin, Greek and Cyrillic letters; other scripts' marks are their letters' own (#335).
static ACCENTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([\p{Latin}\p{Greek}\p{Cyrillic}])\p{M}+").unwrap());
static APOS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"['’`]").unwrap());
static NOT_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{M}\p{N}]+").unwrap());

/// Korean's final consonants (U+11A8 to U+11C2) as the initial ones they are when the next
/// syllable starts, a double one as two (js/shared/filters.js HANGUL_FINALS): left decomposed,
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

/// js/shared/filters.js's norm, but for its padding spaces (words trims them anyway).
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

/// JS's default sort: by UTF-16 code units.
// ---------- poi's areas (goblin-17, #1390) ----------
/// The first of the theme bits of a tile's poi's areas, after THEMES': a head's probe says which
/// areas its records are in, so a query for a rare tag reads those alone.
pub const PIECE: usize = THEMES.len();
/// The most areas a tile's poi is in (js/goblin/themes.js MAX_AREAS): its bits are of 31.
pub const MAX_AREAS: usize = 24;
/// An area's least weight.
pub const AREA_WEIGHT: usize = 8192;

fn points_of(g: &Option<crate::geometry::Geom>) -> usize {
    g.as_ref().map_or(0, points_in)
}
pub(crate) fn points_in(g: &crate::geometry::Geom) -> usize {
    use crate::geometry::Geom;
    match g {
        Geom::Point(_) => 1,
        Geom::LineString(c) | Geom::MultiPoint(c) => c.len(),
        Geom::Polygon(ls) | Geom::MultiLineString(ls) => ls.iter().map(|l| l.len()).sum(),
        Geom::MultiPolygon(ps) => ps.iter().flatten().map(|l| l.len()).sum(),
        Geom::GeometryCollection(gs) => gs.iter().map(points_in).sum(),
    }
}
/// A string's length in UTF-16's units, JS's: a character's first byte is one, a four-byte one's two.
pub(crate) fn units(s: &str) -> usize {
    s.bytes().map(|b| (b & 0xc0 != 0x80) as usize + (b >= 0xf0) as usize).sum()
}
/// A record's weight: its tags' (tags_weight) and its shapes'.
pub(crate) fn weight_of(r: &Rec, tags: usize) -> usize {
    16 + 8 * (points_of(&r.g) + points_of(&r.o)) + tags
}
pub(crate) fn tags_weight(r: &Rec) -> usize {
    r.tags.iter().map(|(k, v)| units(k) + units(v)).sum()
}
pub fn js_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    // (As their bytes, but where they first differ by a character past U+D7FF, whose units may
    // be a pair, 0xD800 to 0xDFFF.)
    match a.bytes().zip(b.bytes()).find(|(x, y)| x != y) {
        Some((x, y)) if x.max(y) >= 0xed => a.encode_utf16().cmp(b.encode_utf16()),
        Some((x, y)) => x.cmp(&y),
        None => a.len().cmp(&b.len()),
    }
}

/// headOf(records, { keys, bits }) as JSON.stringify writes it, without the closing brace (the
/// caller adds the big list): `{"probes":[…]`, no names' Bloom filters (#406). bits: each record's theme bits,
/// if not its theme's alone. A probe: [kept, stripped, types, themes, its records' count] (#523).
pub fn head_of(records: &[Rec], keys: Option<&HashSet<String>>, bits: Option<&[u32]>) -> String {
    let themes: Vec<u8> = records.iter().map(|r| theme_of(r) as u8).collect();
    head_of_themes(records, &themes, keys, bits)
}
/// The same, each record's theme given.
pub fn head_of_themes(records: &[Rec], themes: &[u8], keys: Option<&HashSet<String>>, bits: Option<&[u32]>) -> String {
    // Each key and each tag there is, once, by number, so what's asked of one is worked out once.
    let mut key_no: FxHashMap<&str, u32> = FxHashMap::default();
    let mut key_list: Vec<&str> = Vec::new();
    let mut tag_no: FxHashMap<(u32, &str), u32> = FxHashMap::default();
    // (Its key's number, its value, its uses.)
    let mut tag_list: Vec<(u32, &str, u32)> = Vec::new();
    let mut tags: Vec<u32> = Vec::with_capacity(records.iter().map(|r| r.tags.len()).sum());
    for (k, v) in records.iter().flat_map(|r| &r.tags) {
        let k = *key_no.entry(k).or_insert_with(|| {
            key_list.push(k);
            key_list.len() as u32 - 1
        });
        let t = *tag_no.entry((k, v)).or_insert_with(|| {
            tag_list.push((k, v, 0));
            tag_list.len() as u32 - 1
        });
        tag_list[t as usize].2 += 1;
        tags.push(t);
    }
    // (Counted by JS's own key, `${k}=${v}`: two tags may have the same, where a key has a "=".)
    if key_list.iter().any(|k| k.contains('=')) {
        let mut uses: FxHashMap<String, u32> = FxHashMap::default();
        tag_list.iter().for_each(|&(k, v, n)| *uses.entry(format!("{}={v}", key_list[k as usize])).or_default() += n);
        tag_list.iter_mut().for_each(|t| t.2 = uses[&format!("{}={}", key_list[t.0 as usize], t.1)]);
    }
    // Each key's place in JS's order, and whether a probe may have it.
    let mut in_order: Vec<u32> = (0..key_list.len() as u32).collect();
    in_order.sort_by(|&a, &b| js_cmp(key_list[a as usize], key_list[b as usize]));
    let mut place = vec![0u32; key_list.len()];
    in_order.iter().enumerate().for_each(|(i, &k)| place[k as usize] = i as u32);
    let can: Vec<bool> = key_list.iter().map(|k| !DESCRIPTIVE.is_match(k) && keys.is_none_or(|s| s.contains(*k))).collect();
    let keep: Vec<bool> = tag_list.iter().map(|&(k, v, n)| can[k as usize] && (n >= MIN_USES || WORD.is_match(v))).collect();
    // Probes in first-made order: [kept as JSON, stripped keys, types, themes, records].
    let mut probes: Vec<(String, FxHashSet<u32>, u8, u32, u32)> = Vec::new();
    // (By its theme, then its kept tags.)
    let mut probe_at: FxHashMap<Box<[u32]>, usize> = FxHashMap::default();
    let (mut kept, mut at): (Vec<u32>, usize) = (Vec::new(), 0);
    for (i, r) in records.iter().enumerate() {
        let of = &mut tags[at..at + r.tags.len()];
        at += r.tags.len();
        of.sort_by_key(|&t| place[tag_list[t as usize].0 as usize]);
        kept.clear();
        kept.push(themes[i] as u32);
        kept.extend(of.iter().filter(|&&t| keep[t as usize]));
        let at = match probe_at.get(&kept[..]) {
            Some(&at) => at,
            None => {
                let mut kj = String::new();
                json::object_of_strings(&mut kj, &kept[1..].iter().map(|&t| (key_list[tag_list[t as usize].0 as usize], tag_list[t as usize].1)).collect::<Vec<_>>());
                probe_at.insert(kept[..].into(), probes.len());
                probes.push((kj, FxHashSet::default(), 0, 0, 0));
                probes.len() - 1
            }
        };
        let p = &mut probes[at];
        p.1.extend(of.iter().filter(|&&t| !keep[t as usize]).map(|&t| tag_list[t as usize].0));
        p.2 |= 1 << r.t;
        p.3 |= bits.map_or(1 << themes[i], |b| b[i]);
        p.4 += 1;
    }
    let mut out = String::from("{\"probes\":[");
    for (n, (kj, stripped, types, th, count)) in probes.into_iter().enumerate() {
        if n > 0 {
            out.push(',');
        }
        out.push('[');
        out.push_str(&kj);
        out.push_str(",[");
        let mut stripped: Vec<u32> = stripped.into_iter().collect();
        stripped.sort_by_key(|&k| place[k as usize]);
        for (j, k) in stripped.iter().enumerate() {
            if j > 0 {
                out.push(',');
            }
            json::string(&mut out, key_list[*k as usize]);
        }
        out.push_str(&format!("],{types},{th},{count}]"));
    }
    out.push(']');
    out
}

#[cfg(test)]
mod order_tests {
    use super::*;
    // An address with its import's ID (Denmark's osak:*) is an address still.
    #[test]
    fn noise_is_no_theme() {
        let th = |tags: &[(&str, &str)]| THEMES[theme_of_tags(0, tags.iter().copied())];
        assert_eq!(th(&[("addr:street", "Nørregade"), ("osak:identifier", "0A3F"), ("source:date", "2010"), ("addr:street:source", "x")]), "addresses");
        assert_eq!(th(&[("addr:street", "Nørregade"), ("phone", "1")]), "poi");
        assert_eq!(th(&[("ref", "1"), ("source", "tower")]), "poi");
    }
    #[test]
    fn js_order_and_weight() {
        let all = ["", "a", "ab", "b", "é", "\u{7ff}", "\u{800}", "\u{d7ff}", "\u{e000}", "\u{ffff}", "\u{10000}", "😀", "a😀", "a\u{e000}", "a\u{fffd}b", "日本", "日"];
        for a in all {
            for b in all {
                assert_eq!(js_cmp(a, b), a.encode_utf16().cmp(b.encode_utf16()), "{a:?} {b:?}");
            }
            let r = Rec { t: 0, id: 1, tags: vec![(a.into(), "x".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None };
            assert_eq!(tags_weight(&r), a.encode_utf16().count() + 1);
        }
    }
}

#[cfg(test)]
mod noise_tests {
    /// Only noise (#1531): a node with the points, a way or relation with the land; with an
    /// address, an address still. (js/goblin/themes.js themeOf the same: test/goblin.test.mjs.)
    #[test]
    fn only_noise_is_a_point_or_land_not_an_address() {
        let of = |t: u8, kv: &[(&str, &str)]| super::theme_of_tags(t, kv.iter().copied());
        assert_eq!(of(0, &[("source", "IBGE")]), 3);
        assert_eq!(of(0, &[("created_by", "JOSM"), ("@town", "Lyon")]), 3);
        assert_eq!(of(1, &[("source", "Kartverket N50"), ("source:date", "1989")]), 4);
        assert_eq!(of(2, &[("source", "x")]), 4);
        assert_eq!(of(0, &[("addr:street", "Main"), ("source", "x")]), 2);
        assert_eq!(of(0, &[("amenity", "cafe"), ("source", "x")]), 0);
    }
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
