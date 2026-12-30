// SPDX-License-Identifier: AGPL-3.0-only
// The reading half of js/goblin/codec.js (decodeTile: codec 11, the one there is; parents are
// not read), as the name index reads tiles: each record's type, tags and shape, as
// floats computed in the same steps as the JS. keep(tags): a record not kept has its shape
// read past (its coordinates still summed: the next ones are from them), nothing made, as
// decodeTile(bytes, keep) does.

use crate::geometry::{from_cell, Pt};
use crate::square::{from_eighth, mostly_corners, square_corners, EIGHTH, STEP};

/// (js/goblin/codec.js: key sets, and parents with junctions. Refused.)
const OLD: u8 = 1 | 8;
const WATER: u8 = 4;
const PARENTS: u8 = 32;
/// A block with huge shapes (#1361): after its records, where each is. PLACE bytes each, as
/// they're not compressed, so that the build can fill them in once it knows; then how many,
/// in four. Each: its record's type (+ 4: its outline, not its shape), id (6 bytes), where
/// it is in the tiles' pack (6), its length (4); where its coarse outline is in the outlines'
/// (6), and its length (4; 0, none); and its list's end, if it's in runs (runs.rs; 4; 0, it isn't).
pub const HUGE: u8 = 64;
pub const PLACE: usize = 31;
#[derive(PartialEq)]
pub struct HugeAt {
    pub t: u8,
    pub id: i64,
    pub outline: bool,
    pub at: u64,
    pub len: usize,
    pub coarse: Option<(u64, usize)>,
    pub list: usize,
}
impl HugeAt {
    fn write(&self, out: &mut Vec<u8>) {
        let (c, n) = self.coarse.unwrap_or((0, 0));
        out.push(self.t | (self.outline as u8) << 2);
        out.extend_from_slice(&self.id.to_le_bytes()[..6]);
        for (at, len) in [(self.at, self.len), (c, n)] {
            out.extend_from_slice(&at.to_le_bytes()[..6]);
            out.extend_from_slice(&(len as u32).to_le_bytes());
        }
        out.extend_from_slice(&(self.list as u32).to_le_bytes());
    }
}
/// A block's, after its records.
pub fn write_huge(list: &[HugeAt], out: &mut Vec<u8>) {
    list.iter().for_each(|h| h.write(out));
    out.extend_from_slice(&(list.len() as u32).to_le_bytes());
}
/// A block's huge shapes. None: they're not said as they should be.
pub fn huge_in(raw: &[u8]) -> Option<Vec<HugeAt>> {
    if raw.first()? & HUGE == 0 {
        return Some(Vec::new());
    }
    let num = |b: &[u8]| b.iter().rev().fold(0u64, |n, &x| n << 8 | x as u64);
    let end = raw.len().checked_sub(4)?;
    let start = end.checked_sub((num(&raw[end..]) as usize).checked_mul(PLACE)?)?;
    Some(raw[start..end].chunks_exact(PLACE).map(|e| {
        let n = num(&e[23..27]) as usize;
        HugeAt { t: e[0] & 3, id: num(&e[1..7]) as i64, outline: e[0] & 4 != 0, at: num(&e[7..13]), len: num(&e[13..17]) as usize, coarse: (n > 0).then(|| (num(&e[17..23]), n)), list: num(&e[27..31]) as usize }
    }).collect())
}
const NODES: u8 = 16;

/// A shape, as GeoJSON's types: Point, LineString or MultiPoint (one line), Polygon or
/// MultiLineString (lines), MultiPolygon, GeometryCollection.
pub enum Geom {
    Point(Pt),
    Line(u8, Vec<Pt>),
    Lines(u8, Vec<Vec<Pt>>),
    Polygons(Vec<Vec<Vec<Pt>>>),
    Collection(Vec<Geom>),
}
pub const LINESTRING: u8 = 1;
pub const POLYGON: u8 = 2;
pub const MULTILINESTRING: u8 = 4;

impl Geom {
    /// GeoJSON's type: does it say Polygon (Polygon, MultiPolygon)?
    pub fn is_polygon(&self) -> bool {
        matches!(self, Geom::Lines(POLYGON, _) | Geom::Polygons(_))
    }
    /// LineString or MultiLineString.
    pub fn is_line(&self) -> bool {
        matches!(self, Geom::Line(LINESTRING, _) | Geom::Lines(MULTILINESTRING, _))
    }
    /// Every coordinate, in order (a GeometryCollection has none of its own: JS's
    /// g.coordinates is undefined there, and walking it throws).
    pub fn walk(&self, f: &mut impl FnMut(&Pt)) {
        match self {
            Geom::Point(p) => f(p),
            Geom::Line(_, l) => l.iter().for_each(f),
            Geom::Lines(_, ls) => ls.iter().flatten().for_each(f),
            Geom::Polygons(ps) => ps.iter().flatten().flatten().for_each(f),
            Geom::Collection(_) => panic!("names: a GeometryCollection's coordinates (the JS build throws here too)"),
        }
    }
}

/// pois' size of a record as the reader has it before its shape
/// is read apart (#856), to the bit: the build's "@size"; else its shape's area (g, else o),
/// a polygon's; else its lake's area code's; else its box's; else 0. (A relation the reader
/// makes from its members has its box's: its shape's is no more.)
pub fn size_of(tile: &Tile, r: &Rec) -> f64 {
    use crate::geometry::{geometry_area, polygons_area, Geom as G};
    if let Some(v) = tile.get(r, "@size") {
        return v.parse().unwrap_or(0.0);
    }
    let shape = r.g.as_ref().or(r.o.as_deref());
    match shape {
        Some(Geom::Lines(POLYGON, rings)) => return polygons_area(std::iter::once(rings)),
        Some(Geom::Polygons(ps)) => return polygons_area(ps.iter()),
        _ => {}
    }
    if let Some(k) = r.ca {
        return crate::jsmath::round(crate::codec::sixteenth(k));
    }
    // (Its box: a shape's own, the JS's r.b from its points; else as written.)
    let b = match &r.g {
        Some(g) if !matches!(g, Geom::Collection(_)) => {
            let [mut w, mut s, mut e, mut n] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
            g.walk(&mut |p| {
                w = w.min(p[0]);
                e = e.max(p[0]);
                s = s.min(p[1]);
                n = n.max(p[1]);
            });
            (w <= e).then_some([w, s, e, n])
        }
        Some(_) => None,
        None => r.b(),
    };
    match b {
        Some([w, s, e, n]) => geometry_area(&G::Polygon(vec![vec![[w, s], [e, s], [e, n], [w, n], [w, s]]])),
        None => 0.0,
    }
}

/// A tag's value: a string of the tile's table, or a number.
#[derive(Clone, Copy)]
pub enum Val {
    S(u32),
    N(u64),
}

/// A tile's strings, in one piece of memory: its texts end to end, and where each ends. (Each in
/// its own was most of what a read of a tag's features took, the time to be given that memory too.)
#[derive(Default)]
pub struct Strings {
    text: String,
    ends: Vec<u32>,
}
impl Strings {
    fn with_capacity(n: usize, bytes: usize) -> Strings {
        Strings { text: String::with_capacity(bytes), ends: Vec::with_capacity(n) }
    }
    /// (TextDecoder: bad bytes as U+FFFD.)
    fn push(&mut self, b: &[u8]) {
        match std::str::from_utf8(b) {
            Ok(s) => self.text.push_str(s),
            Err(_) => self.text.push_str(&String::from_utf8_lossy(b)),
        }
        self.ends.push(self.text.len() as u32);
    }
    pub fn len(&self) -> usize {
        self.ends.len()
    }
    pub fn is_empty(&self) -> bool {
        self.ends.is_empty()
    }
    pub fn get(&self, i: usize) -> Option<&str> {
        (i < self.len()).then(|| &self[i])
    }
    pub fn iter(&self) -> impl Iterator<Item = &str> {
        (0..self.len()).map(|i| &self[i])
    }
}
impl std::ops::Index<usize> for Strings {
    type Output = str;
    #[inline]
    fn index(&self, i: usize) -> &str {
        &self.text[if i == 0 { 0 } else { self.ends[i - 1] as usize }..self.ends[i] as usize]
    }
}

/// A record of a tile. (Small: a tag's features may be millions. What few have is boxed.)
pub struct Rec {
    pub t: u8, // 0 node, 1 way, 2 relation
    /// Its place among its block's records, all of them, kept or not: its metadata's (#1171).
    /// (Read for tools/sql-rs alone.)
    #[cfg(feature = "one-query")]
    pub n: u32,
    pub id: i64,
    /// Which of its tile's tags are its (Tile::tags).
    tags: (u32, u32),
    pub p: Option<Pt>,
    pub g: Option<Geom>,
    pub o: Option<Box<Geom>>,
    /// (Rec::b)
    b: Option<Box<[f64; 4]>>,
    /// A lake's area (codec.js areaCode), the JS's r.ca.
    pub ca: Option<u32>,
    #[cfg(feature = "one-query")]
    links: Option<Box<Links>>,
}
impl Rec {
    /// Its box, a record without a shape's (the JS's r.b; one with a shape: its shape's).
    pub fn b(&self) -> Option<[f64; 4]> {
        self.b.as_deref().copied()
    }
    #[cfg(feature = "one-query")]
    pub fn links(&self) -> &Links {
        static NONE: Links = Links { members: Vec::new(), parents: Vec::new(), nodes: None };
        self.links.as_deref().unwrap_or(&NONE)
    }
}

#[cfg(feature = "one-query")]
pub type Marks = (u32, Vec<bool>, Vec<u64>);
/// What a record is joined to: a relation's members (type, id, role's string), the relations
/// it's in: the JS's r.m, r.pa.
#[cfg(feature = "one-query")]
#[derive(Default)]
pub struct Links {
    pub members: Vec<(u8, i64, u32)>,
    pub parents: Vec<i64>,
    /// Which of its nodes others share (#1283): each part of its shape (a line, a ring, a point) with
    /// any: its place among them, whether each node is, and a squared ring's numbers (square.rs
    /// ring_nodes). None: the build doesn't say.
    pub nodes: Option<Vec<Marks>>,
}

pub struct Tile {
    pub strings: Strings,
    pub recs: Vec<Rec>,
    /// All its records' tags, one's after another's: a key, and a string (or, past NUMBER, which of nums).
    tags: Vec<(u32, u32)>,
    nums: Vec<u64>,
    /// Which block it is, for its records' metadata (#1171): tools/sql-rs's to say; 0, unsaid.
    #[cfg(feature = "one-query")]
    pub src: u64,
    /// Where its bytes start in their pack, for its rows' place (tools/sql-rs's `tile`): the
    /// tiles' pack's, or the by-kind copy's with its top bit set; 0, unsaid.
    #[cfg(feature = "one-query")]
    pub at: u64,
}

impl Tile {
    /// tags[key], as a string (a number as String(n)), or None.
    pub fn get(&self, r: &Rec, key: &str) -> Option<std::borrow::Cow<'_, str>> {
        self.tags(r).find(|(k, _)| self.strings[*k as usize] == *key).map(|(_, v)| self.text(v))
    }
    pub fn text(&self, v: Val) -> std::borrow::Cow<'_, str> {
        match v {
            Val::S(i) => std::borrow::Cow::Borrowed(&self.strings[i as usize]),
            Val::N(n) => std::borrow::Cow::Owned(n.to_string()),
        }
    }
    /// A record's tags: a string for each key, and its value.
    pub fn tags(&self, r: &Rec) -> impl ExactSizeIterator<Item = (u32, Val)> + '_ {
        self.tags[r.tags.0 as usize..r.tags.1 as usize].iter().map(|&(k, v)| (k, if v < NUMBER { Val::S(v) } else { Val::N(self.nums[(v - NUMBER) as usize]) }))
    }
    fn put(&mut self, r: &mut Rec, tags: &[(u32, Val)]) {
        r.tags.0 = self.tags.len() as u32;
        for &(k, v) in tags {
            let v = match v {
                Val::S(i) => i,
                Val::N(n) => { self.nums.push(n); NUMBER + self.nums.len() as u32 - 1 }
            };
            self.tags.push((k, v));
        }
        r.tags.1 = self.tags.len() as u32;
    }
}

const NUMBER: u32 = 1 << 31;

struct Rd<'a> {
    b: &'a [u8],
    p: usize,
}
impl Rd<'_> {
    #[inline]
    fn u8(&mut self) -> u8 {
        let c = self.b[self.p];
        self.p += 1;
        c
    }
    #[inline]
    fn uv(&mut self) -> u64 {
        // (Most are of a byte or two.)
        let c = self.u8();
        if c & 128 == 0 {
            return c as u64;
        }
        let (mut v, mut s) = ((c & 127) as u64, 7u32);
        loop {
            let c = self.u8();
            v |= ((c & 127) as u64) << s;
            if c & 128 == 0 {
                return v;
            }
            s += 7;
        }
    }
    #[inline]
    fn sv(&mut self) -> i64 {
        let v = self.uv();
        (v >> 1) as i64 ^ -((v & 1) as i64)
    }
}

const STREAMS: usize = 9; // flags, ids, sets, vals, pts, boxes, shape, coords, members

/// A tile's strings (its tags' keys and values), as they are, without decoding it.
pub fn strings(bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
    let mut h = Rd { b: bytes, p: 1 };
    let n = h.uv();
    (0..n).map(move |_| {
        let k = h.uv() as usize;
        h.p += k;
        &bytes[h.p - k..h.p]
    })
}
/// decodeTile(bytes, keep): keep(tile's strings, a record's tags), or every record.
pub fn decode(bytes: &[u8], keep: &dyn Fn(&Strings, &[(u32, Val)]) -> bool) -> Tile {
    decode_as(bytes, keep, true)
}
/// The same; shapes: whether to make them (else a record is its id, tags and links).
pub fn decode_as(bytes: &[u8], keep: &dyn Fn(&Strings, &[(u32, Val)]) -> bool, shapes: bool) -> Tile {
    read(bytes, keep, shapes, None, usize::MAX)
}
const NO_BOX: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
/// Whether a record of decode_as's, its shape not made, has one with no points.
/// (Read for tools/sql-rs alone.)
#[cfg(feature = "one-query")]
pub fn is_empty(r: &Rec) -> bool {
    r.b() == Some(NO_BOX)
}
/// A tile of one record, by its type and id: the others read past, their tags and shapes not
/// made. (Its strings: "" but the record's own.) No records: it isn't there.
/// (Read for tools/sql-rs alone.)
#[cfg(feature = "one-query")]
pub fn one(bytes: &[u8], t: u8, id: i64) -> Tile {
    read(bytes, &|_, _| true, true, Some((t, id)), usize::MAX)
}
/// A tile's first record's shape, or only its first so many points, and no more read than that.
/// (Read for tools/sql-rs alone.)
#[cfg(any(test, feature = "one-query"))]
pub fn first_shape(bytes: &[u8], most: usize) -> Option<Geom> {
    read(bytes, &|_, _| true, true, None, most).recs.into_iter().next().and_then(|r| r.g)
}
/// The same, the record: all of it.
#[cfg(feature = "one-query")]
pub fn first(bytes: &[u8]) -> Option<Rec> {
    read(bytes, &|_, _| true, true, None, usize::MAX).recs.into_iter().next()
}
fn read(bytes: &[u8], keep: &dyn Fn(&Strings, &[(u32, Val)]) -> bool, shapes: bool, only: Option<(u8, i64)>, most: usize) -> Tile {
    let mut h = Rd { b: bytes, p: 0 };
    let head = h.u8();
    assert!(head & OLD == 0, "goblin: a tile of a build before #1282");
    let water = head & WATER != 0;
    let n = h.uv() as usize;
    let mut strings = Strings::with_capacity(n, 0);
    let mut unread = Vec::new(); // (where each is, for one record's)
    if only.is_some() {
        unread.reserve(n);
        for _ in 0..n {
            let k = h.uv() as usize;
            unread.push(h.p..h.p + k);
            strings.ends.push(0);
            h.p += k;
        }
    } else {
        // (How long they all are: the next is after them.)
        let from = h.p;
        for _ in 0..n {
            let k = h.uv() as usize;
            h.p += k;
        }
        strings.text.reserve_exact(h.p - from);
        h.p = from;
        for _ in 0..n {
            let k = h.uv() as usize;
            strings.push(&bytes[h.p..h.p + k]);
            h.p += k;
        }
    }
    // The sets, one after another: each its keys, and each's value: a string + 1, or 0, a number of vals.
    let ns = h.uv() as usize;
    let mut set_ends = Vec::with_capacity(ns);
    let mut all_sets: Vec<(u32, u32)> = Vec::with_capacity(4 * ns);
    for _ in 0..ns {
        for _ in 0..h.uv() {
            all_sets.push((h.uv() as u32, h.uv() as u32));
        }
        set_ends.push(all_sets.len());
    }
    let count = h.uv() as usize;
    let mut lengths = [0usize; STREAMS];
    for l in lengths.iter_mut() {
        *l = h.uv() as usize;
    }
    // (The links' and the nodes' streams come last, and aren't read but for tools/sql-rs.)
    let linked = if head & PARENTS != 0 { h.uv() as usize } else { 0 };
    let said = if head & NODES != 0 { [h.uv() as usize, h.uv() as usize, h.uv() as usize] } else { [0; 3] };
    let mut st: Vec<Rd> = Vec::with_capacity(STREAMS);
    let mut start = h.p;
    for l in lengths {
        st.push(Rd { b: bytes, p: start });
        start += l;
    }
    #[cfg(not(feature = "one-query"))]
    let _ = (linked, said);
    #[cfg(feature = "one-query")]
    let mut nodes = Said { heads: Rd { b: bytes, p: start + linked }, nums: Rd { b: bytes, p: start + linked + said[0] }, bits: &bytes[start + linked + said[0] + said[1]..], at: 0 };
    #[cfg(feature = "one-query")]
    let (mut links, mut last_parent) = (Rd { b: bytes, p: start }, 0i64);
    let [mut flags, mut ids, mut sets_s, mut vals, mut pts, mut boxes, mut shape, mut coords, mut members]: [Rd; STREAMS] = st.try_into().ok().unwrap();
    // (A by-kind block's are nearly all wanted; a tile's, of many, maybe few.)
    let mut tile = Tile { strings, recs: Vec::with_capacity(count.min(256)), tags: Vec::new(), nums: Vec::new(), #[cfg(feature = "one-query")] src: 0, #[cfg(feature = "one-query")] at: 0 };
    let mut last_id = [0i64; 3];
    let (mut px, mut py, mut cx, mut cy) = (0i64, 0i64, 0i64, 0i64);
    let mut tags: Vec<(u32, Val)> = Vec::new();
    let mut parts = Vec::new();
    for place in 0..count {
        #[cfg(not(feature = "one-query"))]
        let _ = place;
        let f = flags.u8();
        let t = (f & 3) as usize;
        last_id[t] += ids.sv();
        let si = sets_s.uv() as usize;
        let past = only.is_some_and(|o| o != (t as u8, last_id[t]));
        // The record's tags, as JS's object has them (a key twice: its last value; a
        // number of vals over a string).
        tags.clear();
        let set = &all_sets[if si == 0 { 0 } else { set_ends[si - 1] }..set_ends[si]];
        if past {
            set.iter().filter(|s| s.1 == 0).for_each(|_| { vals.uv(); });
        }
        let set = if past { &[] } else { set };
        let put = |tags: &mut Vec<(u32, Val)>, k: u32, v: Val| {
            if let Some(e) = tags.iter_mut().find(|(kk, _)| *kk == k) { e.1 = v } else { tags.push((k, v)) }
        };
        let mut nums = false;
        for &(k, v) in set {
            nums |= v == 0;
            put(&mut tags, k, Val::S(v.wrapping_sub(1)));
        }
        if nums {
            for &(k, v) in set {
                if v == 0 {
                    let n = vals.uv();
                    put(&mut tags, k, Val::N(n));
                }
            }
        }
        let skipping = past || !keep(&tile.strings, &tags);
        let mut c = Coords { parts: None, coords: &mut coords, shape: &mut shape, cx: &mut cx, cy: &mut cy, px: &mut px, py: &mut py, first: false, skipping, left: usize::MAX };
        let mut rec = Rec { t: t as u8, id: last_id[t], tags: (0, 0), p: None, g: None, o: None, b: None, ca: None, #[cfg(feature = "one-query")] links: None, #[cfg(feature = "one-query")] n: place as u32 };
        // (No shapes wanted: nothing of where it is is read, its points, box, members or nodes;
        // but whether its shape has any points, as it's nowhere if not.)
        if !shapes {
            if f & 32 != 0 && !has_points(&mut shape) {
                rec.b = Some(Box::new(NO_BOX));
            }
            if f & 64 != 0 {
                has_points(&mut shape);
            }
            if !skipping {
                tile.put(&mut rec, &tags);
                tile.recs.push(rec);
            }
            continue;
        }
        #[cfg(feature = "one-query")]
        let mut linked = Links::default();
        if f & 32 != 0 {
            c.first = true;
            c.left = most;
            if head & NODES != 0 {
                parts.clear();
                c.parts = Some(&mut parts);
            }
            rec.g = c.geom();
            // (All that's wanted: the rest isn't read, nor anything after it.)
            let full = c.left == 0;
            #[cfg(feature = "one-query")]
            if head & NODES != 0 && !full {
                linked.nodes = nodes.marks(&parts, skipping);
            }
            if full {
                tile.recs.push(rec);
                return tile;
            }
        } else {
            #[cfg(feature = "one-query")]
            if head & NODES != 0 && t == 0 {
                linked.nodes = nodes.marks(&[(false, 1)], skipping);
            }
            px += pts.sv();
            py += pts.sv();
            cx = px;
            cy = py;
            if !skipping {
                rec.p = Some(from_cell(px, py));
            }
            if f & 4 != 0 {
                let (bw, bs, be, bn) = (boxes.sv(), boxes.sv(), boxes.sv(), boxes.sv());
                if !skipping {
                    let ([w, s], [e, n]) = (from_cell(px - bw, py - bs), from_cell(px + be, py + bn));
                    rec.b = Some(Box::new([w, s, e, n]));
                }
            }
        }
        let tl = (f >> 3) & 3;
        if tl == 3 {
            boxes.uv();
        }
        if water && tl == 1 {
            let v = boxes.uv();
            let sz = if v > 0 { (v - 1) / 9 } else { 0 };
            if sz % 2 == 1 {
                rec.ca = Some(((sz - 1) / 2) as u32);
            }
        }
        if f & 64 != 0 {
            let mut c = Coords { parts: None, coords: &mut coords, shape: &mut shape, cx: &mut cx, cy: &mut cy, px: &mut px, py: &mut py, first: false, skipping, left: usize::MAX };
            rec.o = c.geom().map(Box::new);
        }
        if f & 128 != 0 {
            let k = members.uv();
            #[cfg(not(feature = "one-query"))]
            for _ in 0..k {
                members.uv();
                members.sv();
            }
            #[cfg(feature = "one-query")]
            {
                let mut last = 0;
                for _ in 0..k {
                    let tr = members.uv();
                    last += members.sv();
                    if !skipping {
                        linked.members.push(((tr % 3) as u8, last, (tr / 3) as u32));
                    }
                }
            }
        }
        #[cfg(feature = "one-query")]
        if head & PARENTS != 0 {
            for _ in 0..links.uv() {
                last_parent += links.sv();
                if !skipping {
                    linked.parents.push(last_parent);
                }
            }
        }
        if !skipping {
            #[cfg(feature = "one-query")]
            if !linked.members.is_empty() || !linked.parents.is_empty() || linked.nodes.is_some() {
                rec.links = Some(Box::new(linked));
            }
            tile.put(&mut rec, &tags);
            tile.recs.push(rec);
            if only.is_some() {
                break;
            }
        }
    }
    #[cfg(feature = "one-query")]
    if let (Some(_), Some(r)) = (only, tile.recs.first()) {
        let mut of: Vec<u32> = tile.tags(r).flat_map(|(k, v)| [Some(k), if let Val::S(s) = v { Some(s) } else { None }]).flatten().chain(r.links().members.iter().map(|m| m.2)).collect();
        of.sort_unstable();
        let mut own = Strings::with_capacity(n, 0);
        let mut of = of.into_iter().peekable();
        for (i, at) in unread.into_iter().enumerate() {
            let mut wanted = false;
            while of.next_if_eq(&(i as u32)).is_some() {
                wanted = true;
            }
            own.push(if wanted { &bytes[at] } else { &[] });
        }
        tile.strings = own;
    }
    tile
}

/// Whether a shape has any points: its outline passed over, and none of them read.
fn has_points(shape: &mut Rd) -> bool {
    let line = |shape: &mut Rd| {
        let u = shape.uv();
        if u & 4 != 0 {
            shape.uv();
            if u & 2 != 0 {
                let n = shape.uv() as i64;
                (0..n / 2).for_each(|_| { shape.uv(); });
            }
        }
        u & 4 != 0 || u / 8 > 0
    };
    let lines = |shape: &mut Rd| (0..shape.uv()).fold(false, |any, _| line(shape) | any);
    match shape.u8() {
        0 => true,
        1 | 3 => line(shape),
        2 | 4 => lines(shape),
        5 => (0..shape.uv()).fold(false, |any, _| lines(shape) | any),
        6 => (0..shape.uv()).fold(false, |any, _| has_points(shape) | any),
        ty => panic!("goblin: geometry type {ty}"),
    }
}

/// Which nodes are shared: codec.rs's Marks.
#[cfg(feature = "one-query")]
struct Said<'a> {
    heads: Rd<'a>,
    nums: Rd<'a>,
    bits: &'a [u8],
    at: usize,
}
#[cfg(feature = "one-query")]
impl Said<'_> {
    /// A record's, by its parts (whether each is squared, and how many points it has).
    fn marks(&mut self, parts: &[(bool, usize)], skipping: bool) -> Option<Vec<Marks>> {
        let mut out = Vec::new();
        for (i, &(squared, n)) in parts.iter().enumerate() {
            let head = self.heads.u8();
            if head == 0 {
                continue;
            }
            let nums: Vec<u64> = if squared { (0..self.nums.uv()).map(|_| self.nums.uv()).collect() } else { Vec::new() };
            let (n, at) = (n + crate::square::walls(&nums), self.at);
            if head == 2 {
                self.at += n;
            }
            if !skipping {
                out.push((i as u32, (at..at + n).map(|b| head == 1 || self.bits[b / 8] >> (b % 8) & 1 == 1).collect(), nums));
            }
        }
        (!skipping).then_some(out)
    }
}

struct Coords<'a, 'b> {
    /// Whether each part read (a line, a point) is squared, and its points: kept, where a tile says which nodes are shared.
    parts: Option<&'a mut Vec<(bool, usize)>>,
    coords: &'a mut Rd<'b>,
    shape: &'a mut Rd<'b>,
    cx: &'a mut i64,
    cy: &'a mut i64,
    px: &'a mut i64,
    py: &'a mut i64,
    first: bool,
    skipping: bool,
    /// How many more points are wanted (first_shape): once there are none, what's made is all there'll be.
    left: usize,
}

impl Coords<'_, '_> {
    fn coord(&mut self) -> Pt {
        *self.cx += self.coords.sv();
        *self.cy += self.coords.sv();
        if self.first {
            self.first = false;
            *self.px = *self.cx;
            *self.py = *self.cy;
        }
        // (A record passed over: its points aren't kept, so not made, exp and atan each.)
        if self.skipping {
            return [0.0, 0.0];
        }
        from_cell(*self.cx, *self.cy)
    }
    fn line(&mut self) -> Vec<Pt> {
        let u = self.shape.uv();
        let (closed, mostly, k) = (u & 1 != 0, u & 2 != 0, (u / 8) as usize);
        if let Some(p) = &mut self.parts {
            p.push((u & 4 != 0, k));
        }
        if u & 4 != 0 {
            // (Square; mostly square with bit 2 too: its head, then its numbers.)
            let angle = self.shape.uv() as i64;
            let mut head = Vec::new();
            if mostly {
                head.push(self.shape.uv() as i64);
                for _ in 0..head[0] / 2 {
                    head.push(self.shape.uv() as i64);
                }
            }
            self.coord();
            let (rx, ry) = (self.coords.sv(), self.coords.sv());
            let m = if mostly { k - 1 + (head[0] / 2) as usize } else { k.saturating_sub(2) };
            let d: Vec<i64> = (0..m).map(|_| self.coords.sv()).collect();
            if self.skipping {
                return Vec::new();
            }
            let f = from_eighth(*self.cx * EIGHTH as i64 + rx, *self.cy * EIGHTH as i64 + ry);
            return if mostly {
                mostly_corners(f, angle, k, &head, &d).expect("goblin: a mostly-square ring's numbers don't add up")
            } else {
                square_corners(f, angle, &d, STEP)
            };
        }
        let k = k.min(self.left);
        self.left -= k;
        let mut c = Vec::with_capacity(if self.skipping { 0 } else if closed { k + 1 } else { k });
        for _ in 0..k {
            let p = self.coord();
            if !self.skipping {
                c.push(p);
            }
        }
        if closed && !self.skipping && k > 0 {
            c.push(c[0]);
        }
        c
    }
    fn geom(&mut self) -> Option<Geom> {
        let ty = self.shape.u8();
        let g = match ty {
            0 => {
                if let Some(p) = &mut self.parts {
                    p.push((false, 1));
                }
                Geom::Point(self.coord())
            }
            1 | 3 => Geom::Line(ty, self.line()),
            2 | 4 => {
                let k = self.shape.uv();
                Geom::Lines(ty, (0..k).map_while(|_| (self.left > 0).then(|| self.line())).collect())
            }
            5 => {
                let k = self.shape.uv();
                Geom::Polygons((0..k).map_while(|_| (self.left > 0).then(|| { let j = self.shape.uv(); (0..j).map_while(|_| (self.left > 0).then(|| self.line())).collect() })).collect())
            }
            6 => {
                let k = self.shape.uv();
                Geom::Collection((0..k).map_while(|_| (self.left > 0).then(|| self.geom())).flatten().collect())
            }
            _ => panic!("goblin: geometry type {ty}"),
        };
        if self.skipping { None } else { Some(g) }
    }
}

/// All of a tile's records' types and ids, and nothing else of it read.
#[cfg(feature = "one-query")]
pub fn all_ids(bytes: &[u8]) -> Vec<(u8, i64)> {
    let mut h = Rd { b: bytes, p: 0 };
    let head = h.u8();
    assert!(head & OLD == 0, "goblin: a tile of a build before #1282");
    for _ in 0..h.uv() {
        let k = h.uv() as usize;
        h.p += k;
    }
    for _ in 0..h.uv() {
        for _ in 0..2 * h.uv() {
            h.uv();
        }
    }
    let count = h.uv() as usize;
    let mut lengths = [0usize; STREAMS];
    for l in lengths.iter_mut() {
        *l = h.uv() as usize;
    }
    // (Past the links' length, and the nodes' three.)
    for _ in 0..(head & PARENTS != 0) as usize + 3 * (head & NODES != 0) as usize {
        h.uv();
    }
    let (mut flags, mut ids) = (Rd { b: bytes, p: h.p }, Rd { b: bytes, p: h.p + lengths[0] });
    let mut last = [0i64; 3];
    (0..count).map(|_| {
        let t = (flags.u8() & 3) as usize;
        last[t] += ids.sv();
        (t as u8, last[t])
    }).collect()
}

/// A record that's in `safe`, whatever its shape: its type, id, and place among the tile's.
/// (Read for tools/sql-rs alone, as all below.)
#[cfg(feature = "one-query")]
#[derive(Clone, Copy)]
pub struct Id {
    pub t: u8,
    pub id: i64,
    pub at: u32,
}

/// A tile's records with the tags, as ids alone, where all that's asked is which are in an area:
/// nothing made of their tags or shapes. Those that `fits` says: by the box of cells it's in (None:
/// it has no coordinates), or if that doesn't tell, by the record made (its tags not).
#[cfg(feature = "one-query")]
pub fn ids(bytes: &[u8], all: bool, keep: &dyn Fn(&Strings, &[(u32, Val)]) -> bool, fits: impl Fn(&Id, Option<[i64; 4]>, &dyn Fn() -> Rec) -> bool) -> Vec<Id> {
    let mut h = Rd { b: bytes, p: 0 };
    let head = h.u8();
    assert!(head & OLD == 0, "goblin: a tile of a build before #1282");
    let n = h.uv() as usize;
    let mut strings = Strings::with_capacity(if all { 0 } else { n }, 0);
    for _ in 0..n {
        let k = h.uv() as usize;
        if !all {
            strings.push(&bytes[h.p..h.p + k]);
        }
        h.p += k;
    }
    // Each set: how many of its values are numbers, and whether its records are wanted (None: by those).
    let ns = h.uv() as usize;
    let mut sets: Vec<(Vec<(u32, u32)>, u32, Option<bool>)> = Vec::with_capacity(ns);
    let mut tags = Vec::new();
    for _ in 0..ns {
        let (k, mut nums, mut set) = (h.uv(), 0, Vec::new());
        for _ in 0..k {
            let (key, v) = (h.uv() as u32, h.uv() as u32);
            nums += (v == 0) as u32;
            if !all {
                set.push((key, v));
            }
        }
        let wanted = if all { Some(true) } else if nums == 0 { Some(keep(&strings, tags_of(&mut tags, &set, &[]))) } else { None };
        sets.push((set, nums, wanted));
    }
    let count = h.uv() as usize;
    let mut lengths = [0usize; STREAMS];
    for l in lengths.iter_mut() {
        *l = h.uv() as usize;
    }
    if head & PARENTS != 0 {
        h.uv();
    }
    if head & NODES != 0 {
        (0..3).for_each(|_| { h.uv(); });
    }
    let mut start = h.p;
    let [mut flags, mut ids, mut sets_s, mut vals, mut pts, mut boxes, mut shape, mut coords, _]: [Rd; STREAMS] = lengths.map(|l| {
        start += l;
        Rd { b: bytes, p: start - l }
    });
    let mut out = Vec::with_capacity(if all { count } else { 0 });
    let mut last_id = [0i64; 3];
    let (mut px, mut py, mut cx, mut cy) = (0i64, 0i64, 0i64, 0i64);
    let mut nums = Vec::new();
    for at in 0..count {
        let f = flags.u8();
        let t = (f & 3) as usize;
        last_id[t] += ids.sv();
        let (set, n, wanted) = &sets[sets_s.uv() as usize];
        nums.clear();
        nums.extend((0..*n).map(|_| vals.uv()));
        let wanted = wanted.unwrap_or_else(|| keep(&strings, tags_of(&mut tags, set, &nums)));
        // (Its coordinates, summed: the next ones are from them. The box of all it says of where it is.)
        let from = (shape.p, coords.p, cx, cy, px, py);
        let mut bx = None;
        let mut r = Reach { b: [i64::MAX, i64::MAX, i64::MIN, i64::MIN], x: cx, y: cy, first: None };
        if f & 32 != 0 {
            r.geom(&mut shape, &mut coords);
            if let Some(p) = r.first {
                (px, py) = p;
            }
        } else {
            px += pts.sv();
            py += pts.sv();
            (r.x, r.y) = (px, py);
            r.to(px, py, 0);
            if f & 4 != 0 {
                let (w, s, e, n) = (boxes.sv(), boxes.sv(), boxes.sv(), boxes.sv());
                let b = [px - w, py - s, px + e, py + n];
                r.to(b[0], b[1], 0);
                r.to(b[2], b[3], 0);
                bx = Some(b);
            }
        }
        let tl = (f >> 3) & 3;
        if tl == 3 || head & WATER != 0 && tl == 1 {
            boxes.uv();
        }
        if f & 64 != 0 {
            r.geom(&mut shape, &mut coords);
        }
        (cx, cy) = (r.x, r.y);
        // (Its shape read again, from where it starts: few are.)
        let made = || {
            let (mut shape, mut coords) = (Rd { b: bytes, p: from.0 }, Rd { b: bytes, p: from.1 });
            let (_, _, mut cx, mut cy, mut x, mut y) = from;
            let mut rec = Rec { t: t as u8, id: last_id[t], tags: (0, 0), p: None, g: None, o: None, b: None, ca: None, links: None, n: at as u32 };
            if f & 32 == 0 {
                (cx, cy) = (px, py);
                rec.p = Some(from_cell(px, py));
                rec.b = bx.map(|b| { let ([w, s], [e, n]) = (from_cell(b[0], b[1]), from_cell(b[2], b[3])); Box::new([w, s, e, n]) });
            }
            let mut c = Coords { parts: None, coords: &mut coords, shape: &mut shape, cx: &mut cx, cy: &mut cy, px: &mut x, py: &mut y, first: f & 32 != 0, skipping: false, left: usize::MAX };
            if f & 32 != 0 {
                rec.g = c.geom();
            }
            if f & 64 != 0 {
                rec.o = c.geom().map(Box::new);
            }
            rec
        };
        let id = Id { t: t as u8, id: last_id[t], at: at as u32 };
        if wanted && fits(&id, (r.b[0] <= r.b[2]).then_some(r.b), &made) {
            out.push(id);
        }
    }
    out
}
/// How many of these records have each value of these tags (None: not the tag). By the sets of
/// tags they share: none is made.
#[cfg(feature = "one-query")]
pub fn tally(bytes: &[u8], ids: &[Id], keys: &[String]) -> Vec<(Vec<Option<String>>, u64)> {
    let mut h = Rd { b: bytes, p: 0 };
    h.u8();
    let n = h.uv() as usize;
    let mut strings = Vec::with_capacity(n);
    for _ in 0..n {
        let k = h.uv() as usize;
        strings.push(h.p..h.p + k);
        h.p += k;
    }
    let text = |i: u32| String::from_utf8_lossy(&bytes[strings[i as usize].clone()]).into_owned();
    // (Where each key is among the strings: in none, the tile hasn't it.)
    let at: Vec<Option<u32>> = keys.iter().map(|k| strings.iter().position(|r| bytes[r.clone()] == *k.as_bytes()).map(|i| i as u32)).collect();
    // Each set: how many of its values are numbers, whether one of those is a key's; and how many have it.
    let ns = h.uv() as usize;
    let mut sets: Vec<(Vec<(u32, u32)>, usize, bool, u64)> = Vec::with_capacity(ns);
    for _ in 0..ns {
        let set: Vec<(u32, u32)> = (0..h.uv()).map(|_| (h.uv() as u32, h.uv() as u32)).collect();
        let nums = set.iter().filter(|s| s.1 == 0).count();
        let ours = set.iter().any(|s| s.1 == 0 && at.contains(&Some(s.0)));
        sets.push((set, nums, ours, 0));
    }
    let count = h.uv() as usize;
    let lengths: [usize; STREAMS] = std::array::from_fn(|_| h.uv() as usize);
    if bytes[0] & PARENTS != 0 {
        h.uv();
    }
    if bytes[0] & NODES != 0 {
        (0..3).for_each(|_| { h.uv(); });
    }
    let stream = |n: usize| Rd { b: bytes, p: h.p + lengths[..n].iter().sum::<usize>() };
    let (mut of, mut vals) = (stream(2), stream(3));
    let mut tags = Vec::new();
    let mut values = |set: &[(u32, u32)], nums: &[u64]| -> Vec<Option<String>> {
        let tags = tags_of(&mut tags, set, nums);
        at.iter().map(|k| tags.iter().find(|t| Some(t.0) == *k).map(|t| match t.1 {
            Val::S(i) => text(i),
            Val::N(n) => n.to_string(),
        })).collect()
    };
    let (mut out, mut nums, mut next) = (Vec::new(), Vec::new(), ids.iter().peekable());
    for i in 0..count as u32 {
        let Some(id) = next.peek() else { break };
        let (set, n, ours, had) = &mut sets[of.uv() as usize];
        nums.clear();
        nums.extend((0..*n).map(|_| vals.uv()));
        if id.at == i {
            next.next();
            if *ours {
                out.push((values(set, &nums), 1));
            } else {
                *had += 1;
            }
        }
    }
    out.extend(sets.iter().filter(|s| s.3 > 0).map(|(set, n, _, had)| (values(set, &vec![0; *n]), *had)));
    out
}
/// A record's tags, of its set and its numbers, as decode has them.
#[cfg(feature = "one-query")]
fn tags_of<'a>(tags: &'a mut Vec<(u32, Val)>, set: &[(u32, u32)], nums: &[u64]) -> &'a [(u32, Val)] {
    tags.clear();
    let mut put = |k: u32, v: Val| if let Some(e) = tags.iter_mut().find(|(kk, _)| *kk == k) { e.1 = v } else { tags.push((k, v)) };
    set.iter().for_each(|&(k, v)| put(k, Val::S(v.wrapping_sub(1))));
    set.iter().filter(|s| s.1 == 0).zip(nums).for_each(|(&(k, _), &n)| put(k, Val::N(n)));
    tags
}
/// How many cells of its first corner, at row y, a square ring is in: no corner is further from it
/// than its walls are long together, `far` of STEP. (A cell is 0.597 m at the equator, less by its
/// latitude's cosine; and a tenth more, for the rounding and the earth's shape.)
#[cfg(feature = "one-query")]
fn square_reach(far: u64, y: i64) -> i64 {
    const ROWS: usize = 1 << 10;
    static CELLS: std::sync::LazyLock<Vec<f64>> = std::sync::LazyLock::new(|| (1..=ROWS + 1).map(|i| 1.1 * STEP / 0.597 * (i as f64 / ROWS as f64 * std::f64::consts::PI).cosh()).collect());
    (far as f64 * CELLS[(y.unsigned_abs() >> 15).min(ROWS as u64) as usize]) as i64 + 3
}
/// Coordinates read past, and the box they're in.
#[cfg(feature = "one-query")]
struct Reach {
    b: [i64; 4],
    x: i64,
    y: i64,
    first: Option<(i64, i64)>,
}
#[cfg(feature = "one-query")]
impl Reach {
    #[inline]
    fn to(&mut self, x: i64, y: i64, by: i64) {
        self.b = [self.b[0].min(x - by), self.b[1].min(y - by), self.b[2].max(x + by), self.b[3].max(y + by)];
    }
    #[inline]
    fn coord(&mut self, coords: &mut Rd) {
        self.x += coords.sv();
        self.y += coords.sv();
        self.first.get_or_insert((self.x, self.y));
        self.to(self.x, self.y, 0);
    }
    fn line(&mut self, shape: &mut Rd, coords: &mut Rd) {
        let u = shape.uv();
        let k = (u / 8) as usize;
        if u & 4 == 0 {
            // (Most of what a count reads: in registers, not each written back.)
            let (mut x, mut y, [mut w, mut s, mut e, mut n]) = (self.x, self.y, self.b);
            for i in 0..k {
                x += coords.sv();
                y += coords.sv();
                if i == 0 {
                    self.first.get_or_insert((x, y));
                }
                (w, s, e, n) = (w.min(x), s.min(y), e.max(x), n.max(y));
            }
            (self.x, self.y, self.b) = (x, y, [w, s, e, n]);
            return;
        }
        // (Square, as Coords::line reads it: its corners not worked out.)
        shape.uv();
        let mut m = k.saturating_sub(2);
        if u & 2 != 0 {
            let free = (shape.uv() / 2) as usize;
            (0..free).for_each(|_| { shape.uv(); });
            m = k - 1 + free;
        }
        self.coord(coords);
        coords.sv();
        coords.sv();
        let far: u64 = (0..m).map(|_| coords.sv().unsigned_abs()).sum();
        self.to(self.x, self.y, square_reach(far, self.y));
    }
    fn geom(&mut self, shape: &mut Rd, coords: &mut Rd) {
        match shape.u8() {
            0 => self.coord(coords),
            1 | 3 => self.line(shape, coords),
            2 | 4 => (0..shape.uv()).for_each(|_| self.line(shape, coords)),
            5 => (0..shape.uv()).for_each(|_| (0..shape.uv()).for_each(|_| self.line(shape, coords))),
            6 => (0..shape.uv()).for_each(|_| self.geom(shape, coords)),
            ty => panic!("goblin: geometry type {ty}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::grid;

    fn bytes(h: &str) -> Vec<u8> {
        (0..h.len()).step_by(2).map(|i| u8::from_str_radix(&h[i..i + 2], 16).unwrap()).collect()
    }

    #[test]
    fn a_shape_begun_has_its_first_points() {
        use crate::geometry::Geom as G;
        let line = |n: usize, x: f64| (0..n).map(|i| grid([x + i as f64 / 1e3, 43.0 + (i * i % 7) as f64 / 1e3])).collect::<Vec<Pt>>();
        let ring = |n: usize, x: f64| { let mut l = line(n, x); l.push(l[0]); l };
        let points = |g: &Geom| -> Vec<Pt> {
            match g {
                Geom::Line(_, l) => l.clone(),
                Geom::Lines(_, l) => l.concat(),
                Geom::Polygons(l) => l.concat().concat(),
                _ => panic!("another type"),
            }
        };
        for g in [G::LineString(line(90, 1.0)), G::MultiLineString(vec![line(3, 1.0), line(50, 2.0), line(9, 3.0)]), G::Polygon(vec![ring(40, 1.0), ring(5, 2.0)]), G::MultiPolygon(vec![vec![ring(4, 1.0), ring(6, 2.0)], vec![ring(30, 3.0)]])] {
            let rec = crate::codec::Rec { t: 1, id: 5, tags: Vec::new(), p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(g), o: None, m: None, sq: None, pa: None, j: None };
            let b = crate::codec::encode(&[&rec]);
            let whole = points(&first_shape(&b, usize::MAX).unwrap());
            assert_eq!(whole, points(decode(&b, &|_, _| true).recs[0].g.as_ref().unwrap()));
            for most in 1..whole.len() + 3 {
                let some = points(&first_shape(&b, most).unwrap());
                let n = most.min(whole.len());
                // (A ring cut short is closed again; and each has its first point once more, not counted.)
                assert!(some.len() >= n && some.len() <= (n + 3).min(whole.len()) && some[..n] == whole[..n], "{most}: {} of {}", some.len(), whole.len());
            }
        }
    }

    // Version 11 (goblin-13), test/goblin-grid.test.mjs's bytes: points from cells, a square
    // ring and a mostly-square one from their first corner's eighths.
    #[test]
    fn version_11_as_js_reads_it() {
        let links = bytes("200407686967687761790874657274696172790773657276696365086275735f73746f700301000201000301000403030a03000200041a000f21210084a9de0702f6ee918c46000102000001180118bfa3a80ec6c4cc08901d00901d92289f3a9128901d00901d922802a6c8cb06a8d2b7060001a7d2b706");
        #[cfg(feature = "one-query")]
        assert_eq!(decode(&links, &|_, _| true).recs.iter().map(|r| r.links().parents.clone()).collect::<Vec<_>>(), [vec![6910483, 13657767], vec![], vec![6910483]]);
        let t = decode(&links, &|_, _| true);
        assert_eq!(t.recs[2].p, Some(grid([-80.52, 43.47])));
        match &t.recs[0].g {
            Some(Geom::Line(_, l)) => assert_eq!(l, &[grid([-80.52, 43.47]), grid([-80.51, 43.47]), grid([-80.5, 43.48])]),
            _ => panic!("a line"),
        }
        let houses = bytes("0002086275696c64696e670379657301010002020202020000000a17002121020200000201251e02012f1e0202ff86a70efef4dd07000078c701000000007850c7013c28");
        let first = from_eighth(-120000000, 64875000);
        let ring = |r: &Rec| match &r.g { Some(Geom::Lines(_, rs)) => rs[0].clone(), _ => panic!("a polygon") };
        let t = decode(&houses, &|_, _| true);
        assert_eq!(ring(&t.recs[0]), square_corners(first, 30, &[60, -100], STEP));
        assert_eq!(ring(&t.recs[1]), mostly_corners(first, 30, 5, &[2, 2], &[60, 40, -100, 30, 20]).unwrap());
        // (One by its id, the rest read past: as among them all.)
        #[cfg(feature = "one-query")]
        for raw in [&links, &houses] {
            let every = decode(raw, &|_, _| true);
            for r in &every.recs {
                let t = one(raw, r.t, r.id);
                let [o] = &t.recs[..] else { panic!("one record") };
                let tags = |t: &Tile, r: &Rec| t.tags(r).map(|(k, _)| { let k = &t.strings[k as usize]; (k.to_string(), t.get(r, k).unwrap().into_owned()) }).collect::<Vec<_>>();
                let members = |t: &Tile, r: &Rec| r.links().members.iter().map(|m| (m.0, m.1, t.strings[m.2 as usize].to_string())).collect::<Vec<_>>();
                let points = |g: Option<&Geom>| { let mut ps = Vec::new(); if let Some(g) = g { g.walk(&mut |p| ps.push(*p)); } ps };
                assert_eq!((o.t, o.id, tags(&t, o), members(&t, o), &o.links().parents), (r.t, r.id, tags(&every, r), members(&every, r), &r.links().parents));
                assert_eq!((o.p, points(o.g.as_ref()), points(o.o.as_deref()), o.b(), o.ca), (r.p, points(r.g.as_ref()), points(r.o.as_deref()), r.b(), r.ca));
            }
            assert!(one(raw, 0, 12345).recs.is_empty());
            // (And as ids makes them, each in the box it says.)
            let at = std::cell::Cell::new(0);
            let got = ids(raw, true, &|_, _| true, |_, b, made| {
                let (r, o, b) = (&every.recs[at.replace(at.get() + 1)], made(), b.unwrap());
                let points = |r: &Rec| { let mut ps: Vec<Pt> = r.p.into_iter().collect(); for g in r.g.iter().chain(r.o.as_deref()) { g.walk(&mut |p| ps.push(*p)); } ps };
                assert_eq!((o.t, o.id, points(&o), o.b()), (r.t, r.id, points(r), r.b()));
                assert!(points(r).iter().map(crate::geometry::cell).all(|(x, y)| x >= b[0] && y >= b[1] && x <= b[2] && y <= b[3]));
                r.t != 0
            });
            assert_eq!(got.iter().map(|i| i.id).collect::<Vec<_>>(), every.recs.iter().filter(|r| r.t != 0).map(|r| r.id).collect::<Vec<_>>());
            // (And tally counts them, by each tag there is, and one there isn't, as their tags are.)
            for key in every.strings.iter().map(str::to_string).chain(["no such".to_string()]) {
                let keys = [key, every.strings[0].to_string()];
                let sum = |l: Vec<(Vec<Option<String>>, u64)>| { let mut m = std::collections::BTreeMap::new(); l.into_iter().for_each(|(k, n)| *m.entry(k).or_insert(0) += n); m };
                let want = every.recs.iter().filter(|r| r.t != 0).map(|r| (keys.iter().map(|k| every.get(r, k).map(|v| v.into_owned())).collect(), 1)).collect();
                assert_eq!(sum(tally(raw, &got, &keys)), sum(want), "{keys:?}");
            }
        }
        // (The first read past: the second still right.)
        let seen = std::cell::Cell::new(0);
        let t = decode(&houses, &|_, _| { seen.set(seen.get() + 1); seen.get() > 1 });
        assert_eq!(t.recs.len(), 1);
        assert_eq!(ring(&t.recs[0]), mostly_corners(first, 30, 5, &[2, 2], &[60, 40, -100, 30, 20]).unwrap());
    }

    #[test]
    #[cfg(feature = "one-query")]
    fn a_square_rings_corners_are_as_near_as_said() {
        // (Every latitude there is, a wall alone and round a block, at many angles.)
        for lat in -85..=85 {
            let first = [-80.0, lat as f64];
            let (x, y) = crate::geometry::cell(&first);
            for d in [&[1i64, 1][..], &[60, -100], &[20_000, 1], &[3, 20_000], &[300, 200, 500, -900]] {
                let by = square_reach(d.iter().map(|v| v.unsigned_abs()).sum(), y);
                for angle in 0..=90 {
                    for p in square_corners(first, angle, d, STEP) {
                        let (cx, cy) = crate::geometry::cell(&p);
                        assert!((cx - x).abs() <= by && (cy - y).abs() <= by, "{lat} {d:?} {angle}: {} {} of {by}", cx - x, cy - y);
                    }
                }
            }
        }
    }
}
