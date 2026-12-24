// SPDX-License-Identifier: AGPL-3.0-only
// The writing half of js/goblin/codec.js (codec 11, the one there is): encodeTile(records)
// byte for byte. Its comments say what
// the format is; this follows its steps in its order.

use crate::geometry::{Geom, Pt};
use rustc_hash::FxHashMap;

/// A sidecar record (tools/goblin/build.mjs): t 0 n, 1 w, 2 r; tl 0 none, 1 true, 2 "blob";
/// pt, a building found in the tiles by its point: its size; wz, ca: a lake's zoom in the
/// tiles' water layer, and its area (area_code); wz 14 and ca or cl (a stream's length): a
/// wood, wetland or stream, a dot until 14 (issue #234). (tl, pt, wz, ca and cl: builds
/// with the basemap's IDs alone, before #608; the build no longer takes them.)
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
    /// Not square (the build tried): written as any other line.
    Fine,
    /// Square: [angle, numbers…].
    Square(Vec<i64>),
}

impl Rec {
    pub fn tag(&self, k: &str) -> Option<&str> {
        self.tags.iter().find(|(key, _)| key == k).map(|(_, v)| v.as_str())
    }
}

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
pub fn sixteenth(k: u32) -> f64 {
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
/// A point in whole cells of the tile grid (version 11).
#[inline]
fn q(p: &Pt) -> (i64, i64) {
    crate::geometry::cell(p)
}

/// The coarse grid (#933), in cells: 4, ~2.4 m × cos(latitude).
pub const COARSE: i64 = 4;
/// A ring under this many m² keeps the fine grid: on the coarse one, a fifth of those of 100
/// to 500 m² had their area more than 10% off (#933).
const COARSE_M2: f64 = 500.0;
/// LAND_GRID=4: land's big areas and its waterways on the coarse grid (#933); unset, or 1, all
/// of it on the fine one, as goblin-14 has it.
pub fn land_grid() -> bool {
    static L: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *L.get_or_init(|| match std::env::var("LAND_GRID").as_deref() {
        Err(_) | Ok("" | "1") => false,
        Ok("4") => true,
        Ok(v) => panic!("LAND_GRID={v}: 1 or 4"),
    })
}
/// A cell's place on the coarse grid: the nearest, halves up (>> is floor, as the JS's).
#[inline]
pub fn to_coarse(v: i64) -> i64 {
    (v + COARSE / 2) >> COARSE.trailing_zeros()
}
/// Which of a record's lines go on the coarse grid.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Coarse {
    None,
    /// Its rings of COARSE_M2 or more, each by itself: a small hole keeps the fine grid, as
    /// the small thing in it does.
    Rings,
    /// Those, and its lines (a waterway's).
    All,
}
/// Land's (themes.rs), but for what's small or thin and beside what's not land: barriers,
/// power and man_made.
pub fn coarse_of(r: &Rec) -> Coarse {
    let has = |k: &str| r.tag(k).is_some_and(|v| !v.is_empty());
    if !land_grid() || crate::themes::theme_of(r) != 4 || has("barrier") || has("power") {
        return Coarse::None;
    }
    if has("waterway") {
        return Coarse::All;
    }
    if has("natural") || has("landuse") || has("water") { Coarse::Rings } else { Coarse::None }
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
    /// Per record: its tag set's rank.
    set_of: Vec<u32>,
    sets: Vec<Box<[(u32, u32)]>>,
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
        }
        let (order, rank) = ranks(&set_uses);
        let sets: Vec<Box<[(u32, u32)]>> = order.iter().map(|&i| sets[i as usize].clone()).collect();
        set_of.iter_mut().for_each(|s| *s = rank[*s as usize]);
        Dict { strings, tag_ids, nums, tag_at, role_ids, role_at, set_of, sets }
    }
    fn write(&self, w: &mut Writer) {
        w.uv(self.strings.len() as u64);
        for s in &self.strings {
            w.uv(s.len() as u64);
            w.bytes(s.as_bytes());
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
    /// The record's lines that go on the coarse grid.
    coarse: Coarse,
}

impl State {
    /// Is this line (a ring: a polygon's) one for the coarse grid?
    fn is_coarse(&self, pts: &[Pt], ring: bool) -> bool {
        match (self.coarse, ring) {
            (Coarse::None, _) => false,
            (Coarse::All, false) => true,
            (_, false) => false,
            (_, true) => crate::geometry::ring_area(pts) >= COARSE_M2,
        }
    }
    /// A line's points on the coarse grid: each from the last, in its cells.
    fn coarse_points(&mut self, pts: &[Pt]) {
        for p in pts {
            let (x, y) = q(p);
            let (x, y) = (to_coarse(x), to_coarse(y));
            self.s[COORDS].sv(x - to_coarse(self.cx));
            self.s[COORDS].sv(y - to_coarse(self.cy));
            self.cx = x * COARSE;
            self.cy = y * COARSE;
            if self.first {
                self.first = false;
                self.px = self.cx;
                self.py = self.cy;
            }
        }
    }
    fn coord(&mut self, c: &Pt) {
        let (x, y) = q(c);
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
    fn line(&mut self, pts: &[Pt], ring: bool) {
        let square = match self.sq.as_ref().and_then(|sq| sq.get(self.li)) {
            Some(Ring::Square(v)) => Some(v.clone()),
            _ => None,
        };
        self.li += 1;
        if let Some(sq) = square {
            // A mostly-square ring's [-(angle + 1), head…, numbers…], a square one's [angle, numbers…].
            let (mostly, nh) = if sq[0] < 0 { (true, 1 + (sq[1] >> 1) as usize) } else { (false, 0) };
            if mostly {
                self.s[SHAPE].uv(((pts.len() - 1) * 8 + 7) as u64);
                self.s[SHAPE].uv((-sq[0] - 1) as u64);
                for &h in &sq[1..=nh] {
                    self.s[SHAPE].uv(h as u64);
                }
            } else {
                self.s[SHAPE].uv(((sq.len() + 1) * 8 + 5) as u64);
                self.s[SHAPE].uv(sq[0] as u64);
            }
            // (Its first corner to an eighth of a cell: rounded to a cell as any, then what's left.)
            self.coord(&pts[0]);
            let (ex, ey) = crate::square::eighth(&pts[0]);
            self.s[COORDS].sv(ex - 8 * self.cx);
            self.s[COORDS].sv(ey - 8 * self.cy);
            for &d in &sq[1 + nh..] {
                self.s[COORDS].sv(d);
            }
            return;
        }
        let n = pts.len();
        let closed = n > 1 && q(&pts[0]) == q(&pts[n - 1]);
        let k = if closed { n - 1 } else { n };
        if self.is_coarse(pts, ring) {
            // (2 without 4: on the coarse grid, #933.)
            self.s[SHAPE].uv((k * 8 + 2 + if closed { 1 } else { 0 }) as u64);
            self.coarse_points(&pts[..k]);
            return;
        }
        self.s[SHAPE].uv((k * 8 + if closed { 1 } else { 0 }) as u64);
        for p in &pts[..k] {
            self.coord(p);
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
                self.line(l, false);
            }
            Geom::Polygon(ls) | Geom::MultiLineString(ls) => {
                self.s[SHAPE].u8(if matches!(g, Geom::Polygon(_)) { 2 } else { 4 });
                self.s[SHAPE].uv(ls.len() as u64);
                for l in ls {
                    self.line(l, matches!(g, Geom::Polygon(_)));
                }
            }
            Geom::MultiPoint(l) => {
                self.s[SHAPE].u8(3);
                self.line(l, false);
            }
            Geom::MultiPolygon(ps) => {
                self.s[SHAPE].u8(5);
                self.s[SHAPE].uv(ps.len() as u64);
                for p in ps {
                    self.s[SHAPE].uv(p.len() as u64);
                    for l in p {
                        self.line(l, true);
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

/// encodeTile(records), each record's lines on the grid its tags say (coarse_of).
pub fn encode(records: &[&Rec]) -> Vec<u8> {
    encode_as(records, &coarse_of)
}
/// With which of a record's lines go on the coarse grid given (a huge shape's record, apart,
/// has no tags to say).
pub fn encode_as(records: &[&Rec], coarse: &dyn Fn(&Rec) -> Coarse) -> Vec<u8> {
    let water = records.iter().any(|r| r.wz.is_some());
    let links = records.iter().any(|r| r.pa.is_some() || r.j.is_some());
    let mut lw = Writer::default();
    let (mut last_pa, mut last_node) = (0i64, 0i64);
    let dict = Dict::new(records);
    let mut st = State { s: Default::default(), px: 0, py: 0, cx: 0, cy: 0, first: false, sq: None, li: 0, coarse: Coarse::None };
    let mut nums = Writer::default(); // (whole tag sets) the values stream: the numbers
    let mut last_id = [0i64; 3];
    for (i, r) in records.iter().enumerate() {
        let t = r.t as usize;
        let has_b = r.b.is_some() && r.g.is_none();
        st.coarse = coarse(r);
        st.s[FLAGS].u8(r.t | if has_b { 4 } else { 0 } | (if r.pt.is_some() { 3 } else { r.tl } << 3) | if r.g.is_some() { 32 } else { 0 } | if r.o.is_some() { 64 } else { 0 } | if r.m.is_some() { 128 } else { 0 });
        st.s[IDS].sv(r.id - last_id[t]);
        last_id[t] = r.id;
        st.s[SETS].uv(dict.set_of[i] as u64);
        let (tags, ns) = (&dict.tag_ids[dict.tag_at[i]..dict.tag_at[i + 1]], &dict.nums[dict.tag_at[i]..dict.tag_at[i + 1]]);
        for (&(_, v), &n) in tags.iter().zip(ns) {
            if v == NUM {
                nums.uv(n);
            }
        }
        match &r.g {
            None => {
                let p = r.p.expect("goblin: a record with neither p nor g");
                let (x, y) = q(&p);
                st.s[PTS].sv(x - st.px);
                st.s[PTS].sv(y - st.py);
                st.px = x;
                st.cx = x;
                st.py = y;
                st.cy = y;
                if has_b {
                    let b = r.b.unwrap();
                    let ((bw, bs), (be, bn)) = (q(&[b[0], b[1]]), q(&[b[2], b[3]]));
                    st.s[BOXES].sv(x - bw);
                    st.s[BOXES].sv(y - bs);
                    st.s[BOXES].sv(be - x);
                    st.s[BOXES].sv(bn - y);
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
    let mut w = Writer::default();
    w.u8(if water { WATER } else { 0 } | if links { LINKS } else { 0 });
    dict.write(&mut w);
    w.uv(records.len() as u64);
    // (The vals stream: the numbers the tag sets leave out.)
    let mut ps: Vec<&[u8]> = (0..9).map(|i| if i == VALS { &nums.0[..] } else { &st.s[i].0[..] }).collect();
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
    // byte for byte as encodeTile(records, 11) (test/goblin-grid.test.mjs: the same).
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
        let hex = |rs: &[Rec]| encode(&rs.iter().collect::<Vec<_>>()).iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(hex(&rs), "0407076e61747572616c05776174657204776f6f640877617465727761790673747265616d07616d656e69747904636166650401000201000301030501050705050b05001e28030d000d4d0d0d08d09a8c26fd998c261202060000010203d5b2a80eba91cd08b649c42ba4a3029b9103a2a302c59003e58005988105f406ca04da03c404f128f4028204f602820407f6028204f4028204aa2af4028204f4028004c31900020121b1509730e40a00009e09e30a00");
        // Without them: no WATER, and nothing for them in the boxes.
        let three = [rs[0].clone(), rs[1].clone(), rs[4].clone()];
        let bare: Vec<Rec> = three.iter().map(|r| Rec { wz: None, ca: None, ..r.clone() }).collect();
        assert_eq!(hex(&bare), "0004076e61747572616c05776174657207616d656e69747904636166650201000201020403030903001110030d000d4d08d09a8c26fd998c2606000001d5b2a80eba91cd08b649c42b9f3ac9a001f406ca04da03c404f4028204f6028204020121b1509730e40a00009e09e30a00");
    }

    // Parents and junctions (#646), byte for byte as encodeTile(records)
    // (test/goblin-grid.test.mjs: the same records and bytes).
    #[test]
    fn links_as_the_js() {
        let tags = |k: &str, v: &str| vec![(k.to_string(), v.to_string())];
        let line = Geom::LineString(vec![[-80.52, 43.47], [-80.51, 43.47], [-80.5, 43.48]]);
        let rs = [
            Rec { t: 1, id: 8112706, tags: tags("highway", "tertiary"), p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(line.clone()), o: None, m: None, sq: None, pa: Some(vec![6910483, 13657767]), j: Some(vec![(0, 3734406049), (2, 12304932212)]) },
            Rec { t: 1, id: 8112707, tags: tags("highway", "service"), p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(line), o: None, m: None, sq: None, pa: None, j: Some(vec![(0, 12304932212), (1, 1129336642)]) },
            Rec { t: 0, id: 9407970235, tags: tags("highway", "bus_stop"), p: Some([-80.52, 43.47]), b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: Some(vec![6910483]), j: None },
        ];
        let hex = encode(&rs.iter().collect::<Vec<_>>()).iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(hex, "080407686967687761790874657274696172790773657276696365086275735f73746f700301000201000301000403030a03000200041a002521210084a9de0702f6ee918c46000102000001180118bfa3a80ec6c4cc08901d00901d92289f3a9128901d00901d922802a6c8cb06a8d2b7060200c28eb4e91b02a6e7beed3f0002000001e3b8f0a15301a7d2b706");
    }

    // Whole numbers kept as numbers, byte for byte as encodeTile(records)
    // (test/goblin-grid.test.mjs: the same records and bytes).
    #[test]
    fn numbers_as_the_js() {
        let rec = |id: i64, tags: &[(&str, &str)], p: Pt| Rec { t: if id > 2 { 0 } else { 1 }, id, tags: tags.iter().map(|&(k, v)| (k.to_string(), v.to_string())).collect(), p: Some(p), b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None };
        let rs = [
            rec(1, &[("building", "yes"), ("building:levels", "3")], [-80.5, 43.4]),
            rec(2, &[("building", "yes"), ("building:levels", "4")], [-80.5, 43.41]),
            rec(3, &[("addr:housenumber", "12"), ("addr:street", "King")], [-80.51, 43.41]),
            rec(4, &[("addr:housenumber", "007"), ("ref", "-3"), ("ele", "1.5"), ("unit", "12A"), ("x", "0"), ("y", "999999999999999"), ("z", "1000000000000000")], [-80.52, 43.41]),
        ];
        let plain = encode(&rs.iter().collect::<Vec<_>>());
        let hex = |b: &[u8]| b.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(hex(&plain), "0011086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d6265720b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e69740331324101780179017a103130303030303030303030303030303003020002020002030004060703070709090b0b0d0d000e000f11040404040c110000000001010000020206020000010203040c00ffff99a6eaafe3019fe9a70ee2abca08008c288f1d008f1d00");
        assert_eq!(["0", "7", "999999999999999", "", "007", "-3", "1.5", "12A", "1000000000000000", "+1", " 1"].map(number), [Some(0), Some(7), Some(999999999999999), None, None, None, None, None, None, None, None]);
    }

    // The coarse grid (#933), byte for byte as the browser reads it (test/goblin-landgrid.test.mjs:
    // the same bytes): a big ring and its small hole, a stream, then a point after them.
    #[test]
    fn coarse_lines_and_back() {
        use crate::geometry::{cell, from_cell};
        let at = |x: i64, y: i64| from_cell(-15_000_000 + x, 8_100_001 + y);
        let tags = |k: &str, v: &str| vec![(k.to_string(), v.to_string())];
        let rec = |t: u8, id: i64, tags, p, g| Rec { t, id, tags, p, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g, o: None, m: None, sq: None, pa: None, j: None };
        let big = vec![at(1, 1), at(203, 2), at(201, 198), at(-2, 197), at(1, 1)];
        let hole = vec![at(50, 50), at(61, 51), at(59, 62), at(50, 50)];
        let rs = [
            rec(1, 1, tags("landuse", "forest"), None, Some(Geom::Polygon(vec![big.clone(), hole.clone()]))),
            rec(1, 2, tags("waterway", "stream"), None, Some(Geom::LineString(vec![at(5, 5), at(11, 6), at(30, 9)]))),
            rec(0, 3, tags("natural", "tree"), Some(at(7, 3)), None),
        ];
        let which = |r: &Rec| match r.id { 1 => Coarse::Rings, 2 => Coarse::All, _ => Coarse::None };
        let bytes = encode_as(&rs.iter().collect::<Vec<_>>(), &which);
        let hex = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        let snap = |l: &[Pt]| -> Vec<Pt> { l.iter().map(|p| { let (x, y) = cell(p); from_cell(4 * to_coarse(x), 4 * to_coarse(y)) }).collect() };
        for skip in [false, true] {
            // (And the first two read past: the point still right.)
            let t = crate::tiledec::decode(&bytes, &|s, t| !skip || t.iter().any(|(k, _)| s[*k as usize] == "natural"));
            assert_eq!(t.recs.last().unwrap().p, Some(at(7, 3)));
            if !skip {
                match &t.recs[0].g { Some(crate::tiledec::Geom::Lines(_, r)) => assert_eq!(r, &vec![snap(&big), hole.clone()]), _ => panic!("a polygon") }
                match &t.recs[1].g { Some(crate::tiledec::Geom::Line(_, l)) => assert_eq!(l, &snap(match &rs[1].g { Some(Geom::LineString(l)) => l, _ => unreachable!() })), _ => panic!("a line") }
            }
        }
        assert_eq!(hex, "0006076c616e6475736506666f726573740877617465727761790673747265616d076e61747572616c04747265650301000201020401040603030303000200061b00212100020206000102060702022319011adfe1c903d298f70166000162630064a902160203161b1b04000a02");
        // On the coarse grid already: the same bytes again.
        let again = Rec { g: Some(Geom::Polygon(vec![snap(&big), hole])), ..rs[0].clone() };
        assert_eq!(encode_as(&[&again], &which), encode_as(&[&rs[0]], &which));
    }
}
