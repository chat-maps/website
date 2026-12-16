// SPDX-License-Identifier: AGPL-3.0-only
// The writing half of js/goblin/themes.js: themeOf, headOf (as JSON) and wayNamesOf,
// byte for byte; and js/core/filters.js's norm, which headOf's name filters use. Its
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
const NAME_KEYS: [&str; 5] = ["name", "alt_name", "loc_name", "short_name", "official_name"];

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

static MARKS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{M}+").unwrap());
static APOS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"['’`]").unwrap());
static NOT_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N}]+").unwrap());

/// js/core/filters.js's norm, but for its padding spaces (words trims them anyway).
pub fn norm(s: &str) -> String {
    let d: String = s.nfkd().collect();
    let d = MARKS.replace_all(&d, "").to_lowercase();
    let d = APOS.replace_all(&d, "");
    NOT_WORD.replace_all(&d, " ").trim().to_string()
}

fn words(v: &str) -> Vec<String> {
    norm(v).split(' ').filter(|w| !w.is_empty()).map(String::from).collect()
}

fn entries(v: &str, set: &mut HashSet<String>) {
    let ws = words(v);
    for w in &ws {
        set.insert(w.clone());
    }
    for i in 1..ws.len() {
        set.insert(format!("{} {}", ws[i - 1], ws[i]));
    }
    set.insert(format!("={}", ws.join(" ")));
}

const BITS_PER_WORD: usize = 12;
const HASHES: i64 = 6;

// (In JS, `(b >>> 0) | 1` is a signed 32-bit number: for half the words b is negative,
// some bits (a + i * b) % m are too, and setting a typed array's bytes[negative] does
// nothing. themesNamed skips them too, so only those bits go unused.)
fn hashes(word: &str) -> (i64, i64) {
    let (mut a, mut b): (u32, u32) = (2166136261, 5381);
    for c in word.encode_utf16() {
        a = (a ^ c as u32).wrapping_mul(16777619);
        b = b.wrapping_mul(33) ^ c as u32;
    }
    (a as i64, (b | 1) as i32 as i64)
}

fn bloom(set: &HashSet<String>) -> Vec<u8> {
    let m = 64.max((set.len() * BITS_PER_WORD).div_ceil(8) * 8);
    let mut bytes = vec![0u8; m / 8];
    for w in set {
        let (a, b) = hashes(w);
        for i in 0..HASHES {
            let bit = (a + i * b) % m as i64;
            if bit >= 0 {
                bytes[bit as usize >> 3] |= 1 << (bit & 7);
            }
        }
    }
    bytes
}

fn base64(b: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                s.push(A[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                s.push('=');
            }
        }
    }
    s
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
fn weight_of(r: &Rec) -> usize {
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
/// caller adds the big list): `{"probes":[…],"names":[…]`. bits: each record's theme bits,
/// if not its theme's alone.
pub fn head_of(records: &[Rec], keys: Option<&HashSet<String>>, bits: Option<&[u32]>) -> String {
    let themes: Vec<usize> = records.iter().map(theme_of).collect();
    // (Counted by JS's own key, `${k}=${v}`, one buffer reused to look it up.)
    let mut uses: FxHashMap<String, u32> = FxHashMap::default();
    let mut kv = String::new();
    let mut kv_of = |k: &str, v: &str, kv: &mut String| {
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
    // Probes in first-made order: [kept as JSON, stripped keys (first-seen order), types, themes].
    let mut probes: Vec<(String, Vec<&str>, HashSet<&str>, u8, u32)> = Vec::new();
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
                probes.push((kj, Vec::new(), HashSet::new(), 0, 0));
                probes.len() - 1
            }
        };
        let p = &mut probes[at];
        for k in stripped {
            if p.2.insert(k) {
                p.1.push(k);
            }
        }
        p.3 |= 1 << r.t;
        p.4 |= bits.map_or(1 << themes[i], |b| b[i]);
    }
    let mut named: Vec<HashSet<String>> = THEMES.iter().map(|_| HashSet::new()).collect();
    for (i, r) in records.iter().enumerate() {
        for k in NAME_KEYS.iter().chain(["brand"].iter()) {
            if let Some(v) = r.tag(k) {
                entries(v, &mut named[themes[i]]);
            }
        }
    }
    let mut out = String::from("{\"probes\":[");
    for (n, (kj, mut stripped, _, types, th)) in probes.into_iter().enumerate() {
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
        out.push_str(&format!("],{types},{th}]"));
    }
    out.push_str("],\"names\":[");
    for (i, set) in named.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        if set.is_empty() {
            out.push_str("null");
        } else {
            out.push('"');
            out.push_str(&base64(&bloom(set)));
            out.push('"');
        }
    }
    out.push(']');
    out
}
