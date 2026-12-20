// SPDX-License-Identifier: AGPL-3.0-only
// The writing half of js/goblin/codec.js, version 10 (goblin-12) only: encodeTile(records,
// 9) and encodeTile(records, 9, { both: true }), byte for byte. Its comments say what
// the format is; this follows its steps in its order.

use crate::geometry::{Geom, Pt};
use crate::jsmath;
use rustc_hash::FxHashMap;

/// A sidecar record (tools/goblin/build.mjs): t 0 n, 1 w, 2 r; tl 0 none, 1 true, 2 "blob";
/// pt, a building found in the tiles by its point: its size (tools/goblin/tilepoint.mjs);
/// wz, ca: a lake's zoom in the tiles' water layer, and its area (area_code); wz 14 and ca
/// or cl (a stream's length): a wood, wetland or stream, a dot until 14 (issue #234).
#[derive(Clone)]
pub struct Rec {
    pub t: u8,
    pub id: i64,
    pub tags: Vec<(String, String)>,
    pub p: Option<Pt>,
    pub b: Option<[f64; 4]>,
    pub tl: u8,
    pub pt: Option<u32>,
    pub wz: Option<u8>,
    pub ca: Option<u32>,
    pub cl: Option<u32>,
    pub g: Option<Geom>,
    pub o: Option<Geom>,
    pub m: Option<Vec<(u8, i64, String)>>,
    /// Its rings marked (by line of g), if any is.
    pub sq: Option<Vec<Ring>>,
    /// Its parent relations' IDs, sorted (#646).
    pub pa: Option<Vec<u64>>,
    /// A network way's junctions (#646): (its point's index in g's line or first ring, node ID).
    pub j: Option<Vec<(u32, u64)>>,
}

/// A building's ring as the build kept it (its record's sq: 0, 1 or [angle, numbers…]).
#[derive(Clone)]
pub enum Ring {
    /// As any other line.
    Plain,
    /// Kept at ~1 m: as any other line, but off grid.mjs's grid.
    Fine,
    /// Square: [angle, numbers…].
    Square(Vec<i64>),
}

impl Rec {
    pub fn tag(&self, k: &str) -> Option<&str> {
        self.tags.iter().find(|(key, _)| key == k).map(|(_, v)| v.as_str())
    }
}

const KEYSETS: u8 = 1;
const EVEN_POINTS: u8 = 2;
const WATER: u8 = 4;
/// Version 10: parents and junctions (#646), in a tenth stream.
const LINKS: u8 = 8;

/// A value kept as a number (codec.js NUMBER: 0, or 1 to 15 digits without a leading 0).
fn number(v: &str) -> Option<u64> {
    let b = v.as_bytes();
    if b.is_empty() || b.len() > 15 || !b.iter().all(u8::is_ascii_digit) || (b[0] == b'0' && b.len() > 1) {
        return None;
    }
    Some(b.iter().fold(0u64, |n, &d| n * 10 + (d - b'0') as u64))
}
/// In a tag set (and tag_ids), a value that's a number.
const NUM: u32 = u32::MAX;

/// 2^(k/16), as four square roots of 2^k (codec.js sixteenth).
fn sixteenth(k: u32) -> f64 {
    let mut v = 1.0f64;
    for _ in 0..k {
        v *= 2.0;
    }
    v.sqrt().sqrt().sqrt().sqrt()
}

/// codec.js areaCode: the smallest whole k with 2^(k/16) >= m2.
pub fn area_code(m2: f64) -> u32 {
    let mut k = 0;
    while sixteenth(k) < m2 {
        k += 1;
    }
    k
}
const Q: f64 = 1e5;

#[inline]
fn q(v: f64) -> i64 {
    jsmath::round(v * Q) as i64
}
#[inline]
fn even(v: i64) -> bool {
    v % 2 == 0
}
#[inline]
fn down(v: i64) -> i64 {
    2 * v.div_euclid(2)
}

#[derive(Default)]
pub struct Writer(pub Vec<u8>);

impl Writer {
    #[inline]
    pub fn u8(&mut self, v: u8) {
        self.0.push(v);
    }
    #[inline]
    pub fn uv(&mut self, mut v: u64) {
        while v >= 128 {
            self.0.push((v % 128) as u8 | 128);
            v /= 128;
        }
        self.0.push(v as u8);
    }
    #[inline]
    pub fn sv(&mut self, v: i64) {
        self.uv(if v < 0 { (-2 * v - 1) as u64 } else { (2 * v) as u64 });
    }
    pub fn bytes(&mut self, b: &[u8]) {
        self.0.extend_from_slice(b);
    }
}

/// Ranks for things counted in first-use order (ids 0, 1, …): most used first, ties in
/// first-use order (JS's sort is stable).
fn ranks(counts: &[u32]) -> (Vec<u32>, Vec<u32>) {
    let mut order: Vec<u32> = (0..counts.len() as u32).collect();
    order.sort_by(|&a, &b| counts[b as usize].cmp(&counts[a as usize]));
    let mut rank = vec![0u32; counts.len()];
    for (r, &i) in order.iter().enumerate() {
        rank[i as usize] = r as u32;
    }
    (order, rank)
}

struct Dict<'a> {
    strings: Vec<&'a str>,
    /// Per record: its tags' (key, value) string ranks (value NUM: a number, in `nums`), from
    /// `tag_at[i]` on.
    tag_ids: Vec<(u32, u32)>,
    nums: Vec<u64>,
    tag_at: Vec<usize>,
    /// Per record: its role ranks, from `role_at[i]` on.
    role_ids: Vec<u32>,
    role_at: Vec<usize>,
    /// Per record: its tag set's and key set's ranks.
    set_of: Vec<u32>,
    keys_of: Vec<u32>,
    sets: Vec<Box<[(u32, u32)]>>,
    keysets: Vec<Box<[u32]>>,
}

impl<'a> Dict<'a> {
    fn new(records: &[&'a Rec]) -> Self {
        let mut sid: FxHashMap<&'a str, u32> = FxHashMap::default();
        let mut strings: Vec<&'a str> = Vec::new();
        let mut uses: Vec<u32> = Vec::new();
        let mut id = |s: &'a str| -> u32 {
            let i = *sid.entry(s).or_insert_with(|| {
                strings.push(s);
                uses.push(0);
                (strings.len() - 1) as u32
            });
            uses[i as usize] += 1;
            i
        };
        let (mut tag_ids, mut tag_at, mut role_ids, mut role_at) = (Vec::new(), Vec::with_capacity(records.len()), Vec::new(), Vec::with_capacity(records.len()));
        let mut nums = Vec::new();
        for r in records {
            tag_at.push(tag_ids.len());
            for (k, v) in &r.tags {
                let k = id(k);
                let n = number(v);
                nums.push(n.unwrap_or(0));
                tag_ids.push((k, if n.is_some() { NUM } else { id(v) }));
            }
            role_at.push(role_ids.len());
            if let Some(m) = &r.m {
                for (_, _, role) in m {
                    role_ids.push(id(role));
                }
            }
        }
        tag_at.push(tag_ids.len());
        role_at.push(role_ids.len());
        let (order, rank) = ranks(&uses);
        let strings: Vec<&str> = order.iter().map(|&i| strings[i as usize]).collect();
        for t in tag_ids.iter_mut() {
            *t = (rank[t.0 as usize], if t.1 == NUM { NUM } else { rank[t.1 as usize] });
        }
        for t in role_ids.iter_mut() {
            *t = rank[*t as usize];
        }
        let mut set_id: FxHashMap<Box<[(u32, u32)]>, u32> = FxHashMap::default();
        let (mut sets, mut set_uses, mut set_of) = (Vec::new(), Vec::new(), Vec::with_capacity(records.len()));
        let mut keys_id: FxHashMap<Box<[u32]>, u32> = FxHashMap::default();
        let (mut keysets, mut keys_uses, mut keys_of) = (Vec::new(), Vec::new(), Vec::with_capacity(records.len()));
        let mut ks: Vec<u32> = Vec::new();
        for i in 0..records.len() {
            let tags = &tag_ids[tag_at[i]..tag_at[i + 1]];
            let s = match set_id.get(tags) {
                Some(&s) => s,
                None => {
                    let s = sets.len() as u32;
                    set_id.insert(tags.into(), s);
                    sets.push(Box::<[(u32, u32)]>::from(tags));
                    set_uses.push(0);
                    s
                }
            };
            set_uses[s as usize] += 1;
            set_of.push(s);
            ks.clear();
            ks.extend(tags.iter().map(|t| t.0));
            let k = match keys_id.get(&ks[..]) {
                Some(&k) => k,
                None => {
                    let k = keysets.len() as u32;
                    keys_id.insert(ks.as_slice().into(), k);
                    keysets.push(Box::<[u32]>::from(ks.as_slice()));
                    keys_uses.push(0);
                    k
                }
            };
            keys_uses[k as usize] += 1;
            keys_of.push(k);
        }
        let (order, rank) = ranks(&set_uses);
        let sets: Vec<Box<[(u32, u32)]>> = order.iter().map(|&i| sets[i as usize].clone()).collect();
        set_of.iter_mut().for_each(|s| *s = rank[*s as usize]);
        let (order, rank) = ranks(&keys_uses);
        let keysets: Vec<Box<[u32]>> = order.iter().map(|&i| keysets[i as usize].clone()).collect();
        keys_of.iter_mut().for_each(|s| *s = rank[*s as usize]);
        Dict { strings, tag_ids, nums, tag_at, role_ids, role_at, set_of, keys_of, sets, keysets }
    }
    fn write(&self, w: &mut Writer, keys: bool) {
        w.uv(self.strings.len() as u64);
        for s in &self.strings {
            w.uv(s.len() as u64);
            w.bytes(s.as_bytes());
        }
        if keys {
            w.uv(self.keysets.len() as u64);
            for ks in &self.keysets {
                w.uv(ks.len() as u64);
                for &k in ks.iter() {
                    w.uv(k as u64);
                }
            }
            return;
        }
        w.uv(self.sets.len() as u64);
        for s in &self.sets {
            w.uv(s.len() as u64);
            for &(k, v) in s.iter() {
                w.uv(k as u64);
                w.uv(if v == NUM { 0 } else { v as u64 + 1 });
            }
        }
    }
}

// Streams, in STREAMS3's order.
const FLAGS: usize = 0;
const IDS: usize = 1;
const SETS: usize = 2;
const VALS: usize = 3;
const PTS: usize = 4;
const BOXES: usize = 5;
const SHAPE: usize = 6;
const COORDS: usize = 7;
const MEMBERS: usize = 8;

struct State {
    s: [Writer; 9],
    px: i64,
    py: i64,
    cx: i64,
    cy: i64,
    first: bool,
    /// The record's square rings, and its next line's.
    sq: Option<Vec<Ring>>,
    li: usize,
}

impl State {
    fn coord(&mut self, c: &Pt) {
        let (x, y) = (q(c[0]), q(c[1]));
        self.s[COORDS].sv(x - self.cx);
        self.s[COORDS].sv(y - self.cy);
        self.cx = x;
        self.cy = y;
        if self.first {
            self.first = false;
            self.px = x;
            self.py = y;
        }
    }
    fn line(&mut self, pts: &[Pt]) {
        let square = match self.sq.as_ref().and_then(|sq| sq.get(self.li)) {
            Some(Ring::Square(v)) => Some(v.clone()),
            _ => None,
        };
        self.li += 1;
        if let Some(sq) = square {
            self.s[SHAPE].uv(((sq.len() + 1) * 8 + 5) as u64);
            self.s[SHAPE].uv(sq[0] as u64);
            // (Its first corner to 1e-6°: rounded to 1e-5° as any, then what's left.)
            self.coord(&pts[0]);
            let fine = |v: f64| jsmath::round(v * crate::square::FINE) as i64;
            let (rx, ry) = (fine(pts[0][0]) - 10 * self.cx, fine(pts[0][1]) - 10 * self.cy);
            self.s[COORDS].sv(rx);
            self.s[COORDS].sv(ry);
            for &d in &sq[1..] {
                self.s[COORDS].sv(d);
            }
            return;
        }
        let n = pts.len();
        let closed = n > 1 && q(pts[0][0]) == q(pts[n - 1][0]) && q(pts[0][1]) == q(pts[n - 1][1]);
        let k = if closed { n - 1 } else { n };
        let coarse = k > 1 && pts[..k].iter().all(|p| even(q(p[0])) && even(q(p[1])));
        self.s[SHAPE].uv((k * 8 + if coarse { 2 } else { 0 } + if closed { 1 } else { 0 }) as u64);
        if !coarse {
            for p in &pts[..k] {
                self.coord(p);
            }
            return;
        }
        self.coord(&pts[0]);
        for p in &pts[1..k] {
            let (x, y) = (q(p[0]), q(p[1]));
            self.s[COORDS].sv((x - self.cx) / 2);
            self.s[COORDS].sv((y - self.cy) / 2);
            self.cx = x;
            self.cy = y;
        }
    }
    fn geom(&mut self, g: &Geom) {
        match g {
            Geom::Point(c) => {
                self.s[SHAPE].u8(0);
                self.coord(c);
            }
            Geom::LineString(l) => {
                self.s[SHAPE].u8(1);
                self.line(l);
            }
            Geom::Polygon(ls) | Geom::MultiLineString(ls) => {
                self.s[SHAPE].u8(if matches!(g, Geom::Polygon(_)) { 2 } else { 4 });
                self.s[SHAPE].uv(ls.len() as u64);
                for l in ls {
                    self.line(l);
                }
            }
            Geom::MultiPoint(l) => {
                self.s[SHAPE].u8(3);
                self.line(l);
            }
            Geom::MultiPolygon(ps) => {
                self.s[SHAPE].u8(5);
                self.s[SHAPE].uv(ps.len() as u64);
                for p in ps {
                    self.s[SHAPE].uv(p.len() as u64);
                    for l in p {
                        self.line(l);
                    }
                }
            }
            Geom::GeometryCollection(gs) => {
                self.s[SHAPE].u8(6);
                self.s[SHAPE].uv(gs.len() as u64);
                for x in gs {
                    self.geom(x);
                }
            }
        }
    }
}

pub struct Both {
    pub plain: Vec<u8>,
    pub keysets: Vec<u8>,
}

/// encodeTile(records, 8) (both false: whole tag sets only, `plain`) or encodeTile(records,
/// 8, { both: true }).
pub fn encode(records: &[&Rec], both: bool) -> Both {
    let even_points = records.iter().all(|r| r.g.is_some() || r.p.is_some_and(|p| even(q(p[0])) && even(q(p[1]))));
    let water = records.iter().any(|r| r.wz.is_some());
    let links = records.iter().any(|r| r.pa.is_some() || r.j.is_some());
    let mut lw = Writer::default();
    let (mut last_pa, mut last_node) = (0i64, 0i64);
    let dict = Dict::new(records);
    let mut st = State { s: Default::default(), px: 0, py: 0, cx: 0, cy: 0, first: false, sq: None, li: 0 };
    let mut key_sets = Writer::default();
    let mut nums = Writer::default(); // (whole tag sets) the values stream: the numbers
    let mut last_id = [0i64; 3];
    for (i, r) in records.iter().enumerate() {
        let t = r.t as usize;
        let has_b = r.b.is_some() && r.g.is_none();
        st.s[FLAGS].u8(r.t | if has_b { 4 } else { 0 } | (if r.pt.is_some() { 3 } else { r.tl } << 3) | if r.g.is_some() { 32 } else { 0 } | if r.o.is_some() { 64 } else { 0 } | if r.m.is_some() { 128 } else { 0 });
        st.s[IDS].sv(r.id - last_id[t]);
        last_id[t] = r.id;
        st.s[SETS].uv(dict.set_of[i] as u64);
        let (tags, ns) = (&dict.tag_ids[dict.tag_at[i]..dict.tag_at[i + 1]], &dict.nums[dict.tag_at[i]..dict.tag_at[i + 1]]);
        if both {
            key_sets.uv(dict.keys_of[i] as u64);
            for (&(_, v), &n) in tags.iter().zip(ns) {
                st.s[VALS].uv(if v == NUM { n * 2 + 1 } else { v as u64 * 2 });
            }
        }
        for (&(_, v), &n) in tags.iter().zip(ns) {
            if v == NUM {
                nums.uv(n);
            }
        }
        match &r.g {
            None => {
                let p = r.p.expect("goblin: a record with neither p nor g");
                let (x, y) = (q(p[0]), q(p[1]));
                if even_points {
                    st.s[PTS].sv((x - down(st.px)) / 2);
                    st.s[PTS].sv((y - down(st.py)) / 2);
                } else {
                    st.s[PTS].sv(x - st.px);
                    st.s[PTS].sv(y - st.py);
                }
                st.px = x;
                st.cx = x;
                st.py = y;
                st.cy = y;
                if has_b {
                    let b = r.b.unwrap();
                    st.s[BOXES].sv(x - q(b[0]));
                    st.s[BOXES].sv(y - q(b[1]));
                    st.s[BOXES].sv(q(b[2]) - x);
                    st.s[BOXES].sv(q(b[3]) - y);
                }
                if let Some(size) = r.pt {
                    st.s[BOXES].uv(size as u64);
                }
            }
            Some(g) => {
                st.first = true;
                st.sq = r.sq.clone();
                st.li = 0;
                st.geom(g);
                st.first = false;
                st.sq = None;
            }
        }
        if water && r.tl == 1 && r.pt.is_none() {
            let size = |r: &Rec| r.ca.map(|ca| 1 + 2 * ca as u64).or(r.cl.map(|cl| 2 + 2 * cl as u64)).unwrap_or(0);
            st.s[BOXES].uv(r.wz.map_or(0, |wz| 1 + (wz as u64 - 6) + 9 * size(r)));
        }
        if let Some(o) = &r.o {
            st.geom(o);
        }
        if links {
            let pa = r.pa.as_deref().unwrap_or(&[]);
            lw.uv(pa.len() as u64);
            for &id in pa {
                lw.sv(id as i64 - last_pa);
                last_pa = id as i64;
            }
            if r.t == 1 {
                let j = r.j.as_deref().unwrap_or(&[]);
                lw.uv(j.len() as u64);
                let mut li = 0u32;
                for &(k, id) in j {
                    lw.uv((k - li) as u64);
                    lw.sv(id as i64 - last_node);
                    li = k;
                    last_node = id as i64;
                }
            }
        }
        if let Some(m) = &r.m {
            st.s[MEMBERS].uv(m.len() as u64);
            let mut last = 0i64;
            for ((mt, mid, _), &role) in m.iter().zip(&dict.role_ids[dict.role_at[i]..dict.role_at[i + 1]]) {
                st.s[MEMBERS].uv(*mt as u64 + 3 * role as u64);
                st.s[MEMBERS].sv(mid - last);
                last = *mid;
            }
        }
    }
    let tile = |keys: bool, sets: &[u8]| {
        let mut w = Writer::default();
        w.u8(if keys { KEYSETS } else { 0 } | if even_points { EVEN_POINTS } else { 0 } | if water { WATER } else { 0 } | if links { LINKS } else { 0 });
        dict.write(&mut w, keys);
        w.uv(records.len() as u64);
        let mut ps: Vec<&[u8]> = (0..9).map(|i| if i == SETS { sets } else if i == VALS && !keys { &nums.0[..] } else { &st.s[i].0[..] }).collect();
        if links {
            ps.push(&lw.0);
        }
        for p in &ps {
            w.uv(p.len() as u64);
        }
        for p in &ps {
            w.bytes(p);
        }
        w.0
    };
    let plain = tile(false, &st.s[SETS].0);
    let keysets = if both { tile(true, &key_sets.0) } else { Vec::new() };
    Both { plain, keysets }
}

#[cfg(test)]
mod tests {
    use super::*;

    // codec.js's area codes (test/goblin-lakes.test.mjs: the same).
    #[test]
    fn area_codes_as_the_js() {
        let next = |x: f64| f64::from_bits(x.to_bits() + 1);
        let s1 = 2f64.sqrt().sqrt().sqrt().sqrt();
        let cases = [(0.0, 0), (0.5, 0), (1.0, 0), (next(1.0), 1), (s1, 1), (next(s1), 2), (2.0, 16), (next(2.0), 17), (1000.0, 160), (12345.678, 218), (1e6, 319), (8.21e10, 581)];
        for (m2, k) in cases {
            assert_eq!(area_code(m2), k, "{m2}");
        }
    }

    // Lakes' zooms and area codes, and woods' and streams' dots until 14 (issue #234),
    // byte for byte as encodeTile(records, 8, { both: true }).plain.
    #[test]
    fn lakes_as_the_js() {
        let tags = |k: &str, v: &str| vec![(k.to_string(), v.to_string())];
        let rec = |t: u8, id: i64, tags: Vec<(String, String)>, p: Pt, b: Option<[f64; 4]>, wz: Option<u8>, ca: Option<u32>, o: Option<Geom>| Rec { t, id, tags, p: Some(p), b, tl: 1, pt: None, wz, ca, cl: None, g: None, o, m: None, sq: None, pa: None, j: None };
        let ring = vec![[-80.5276, 43.488], [-80.5239, 43.488], [-80.5239, 43.4903], [-80.5276, 43.4903], [-80.5276, 43.488]];
        let rs = [
            rec(1, 39945896, tags("natural", "water"), [-80.52521, 43.48916], Some([-80.52758, 43.48802, -80.52394, 43.49029]), Some(9), Some(290), None),
            rec(1, 41, tags("natural", "water"), [-80.5, 43.5], Some([-80.501, 43.499, -80.499, 43.501]), Some(12), None, Some(Geom::Polygon(vec![ring]))),
            rec(1, 50, tags("natural", "wood"), [-80.4, 43.4], Some([-80.401, 43.399, -80.399, 43.401]), Some(14), Some(300), None),
            Rec { cl: Some(180), ..rec(1, 51, tags("waterway", "stream"), [-80.3, 43.3], Some([-80.301, 43.299, -80.299, 43.301]), Some(14), None, None) },
            rec(0, 3, tags("amenity", "cafe"), [-80.52, 43.46], None, None, None, None),
        ];
        let hex = |rs: &[Rec]| encode(&rs.iter().collect::<Vec<_>>(), false).plain.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(hex(&rs), "0407076e61747572616c05776174657204776f6f640877617465727761790673747265616d07616d656e69747904636166650401000201000301030501050705050b05001e28030d000d4d0d0d08d09a8c26fd998c261202060000010203d1fcd607e8ef9204b227f810a09c019f9c01a09c019f9c01dfd70280fa01da03e401fe01e201f128c801c801c801c80107c801c801c801c801aa2ac801c801c801c801c319000201238f2bdf12f2020000e601f10200");
        // Without them: no WATER, and nothing for them in the boxes.
        let three = [rs[0].clone(), rs[1].clone(), rs[4].clone()];
        let bare: Vec<Rec> = three.iter().map(|r| Rec { wz: None, ca: None, ..r.clone() }).collect();
        assert_eq!(hex(&bare), "0004076e61747572616c05776174657207616d656e69747904636166650201000201020403030903001010030d000d4d08d09a8c26fd998c2606000001d1fcd607e8ef9204b227f8109f1fbf3eda03e401fe01e201c801c801c801c8010201238f2bdf12f2020000e601f10200");
    }

    // Parents and junctions (version 10, #646), byte for byte as encodeTile(records, 10)
    // (test/goblin-links.test.mjs: the same records and bytes).
    #[test]
    fn links_as_the_js() {
        let tags = |k: &str, v: &str| vec![(k.to_string(), v.to_string())];
        let line = Geom::LineString(vec![[-80.52, 43.47], [-80.51, 43.47], [-80.5, 43.48]]);
        let rs = [
            Rec { t: 1, id: 8112706, tags: tags("highway", "tertiary"), p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(line.clone()), o: None, m: None, sq: None, pa: Some(vec![6910483, 13657767]), j: Some(vec![(0, 3734406049), (2, 12304932212)]) },
            Rec { t: 1, id: 8112707, tags: tags("highway", "service"), p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(line), o: None, m: None, sq: None, pa: None, j: Some(vec![(0, 12304932212), (1, 1129336642)]) },
            Rec { t: 0, id: 9407970235, tags: tags("highway", "bus_stop"), p: Some([-80.52, 43.47]), b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: Some(vec![6910483]), j: None },
        ];
        let hex = encode(&rs.iter().collect::<Vec<_>>(), false).plain.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(hex, "0a0407686967687761790874657274696172790773657276696365086275735f73746f700301000201000301000403030a03000200041a002521210084a9de0702f6ee918c460001020000011a011abff4d607f0d19204e80700e807e8079f1fcf0fe80700e807e80702a6c8cb06a8d2b7060200c28eb4e91b02a6e7beed3f0002000001e3b8f0a15301a7d2b706");
    }

    // Whole numbers kept as numbers (version 8), byte for byte as encodeTile(records, 8, {
    // both: true }) (test/goblin.test.mjs: the same records and bytes).
    #[test]
    fn numbers_as_the_js() {
        let rec = |id: i64, tags: &[(&str, &str)], p: Pt| Rec { t: if id > 2 { 0 } else { 1 }, id, tags: tags.iter().map(|&(k, v)| (k.to_string(), v.to_string())).collect(), p: Some(p), b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None };
        let rs = [
            rec(1, &[("building", "yes"), ("building:levels", "3")], [-80.5, 43.4]),
            rec(2, &[("building", "yes"), ("building:levels", "4")], [-80.5, 43.41]),
            rec(3, &[("addr:housenumber", "12"), ("addr:street", "King")], [-80.51, 43.41]),
            rec(4, &[("addr:housenumber", "007"), ("ref", "-3"), ("ele", "1.5"), ("unit", "12A"), ("x", "0"), ("y", "999999999999999"), ("z", "1000000000000000")], [-80.52, 43.41]),
        ];
        let both = encode(&rs.iter().collect::<Vec<_>>(), true);
        let hex = |b: &[u8]| b.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(hex(&both.plain), "0211086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d6265720b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e69740331324101780179017a103130303030303030303030303030303003020002020002030004060703070709090b0b0d0d000e000f11040404040c110000000001010000020206020000010203040c00ffff99a6eaafe301cfaaeb03a0f2880200e807e70700e70700");
        assert_eq!(hex(&both.keysets), "0311086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d6265720b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e69740331324101780179017a103130303030303030303030303030303003020002020304070307090b0d0e0f0404040414110000000001010000020206020000010202070209190a0c10141801ffffb3ccd4dfc60320cfaaeb03a0f2880200e807e70700e70700");
        assert_eq!(hex(&encode(&rs.iter().collect::<Vec<_>>(), false).plain), hex(&both.plain));
        assert_eq!(["0", "7", "999999999999999", "", "007", "-3", "1.5", "12A", "1000000000000000", "+1", " 1"].map(number), [Some(0), Some(7), Some(999999999999999), None, None, None, None, None, None, None, None]);
    }
}
