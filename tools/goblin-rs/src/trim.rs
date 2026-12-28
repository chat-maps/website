// SPDX-License-Identifier: AGPL-3.0-only
// A tile's piece without some of its records (tools/furfle's cuts: those that miss the region).
// Each record kept is copied as codec.rs wrote it, stream by stream, nothing decoded and made
// again: only what's told from the record before it (its ID, its first point and its
// parents) is told anew, and its strings and tag sets are numbered without those gone.

use crate::codec::Writer;
use crate::meta::put;
use crate::tiledec::{huge_in, write_huge, HUGE};

/// (js/goblin/codec.js: refused.)
const OLD: u8 = 1 | 8;
const WATER: u8 = 4;
const PARENTS: u8 = 32;
const NODES: u8 = 16;
// (codec.rs's streams.)
const FLAGS: usize = 0;
const IDS: usize = 1;
const SETS: usize = 2;
const VALS: usize = 3;
const PTS: usize = 4;
const BOXES: usize = 5;
const SHAPE: usize = 6;
const COORDS: usize = 7;
const MEMBERS: usize = 8;
const LINKED: usize = 9;

struct Rd<'a> {
    b: &'a [u8],
    p: usize,
}
impl<'a> Rd<'a> {
    fn u8(&mut self) -> u8 {
        self.p += 1;
        self.b[self.p - 1]
    }
    fn uv(&mut self) -> u64 {
        let (mut v, mut s) = (0, 0);
        loop {
            let c = self.u8();
            v |= ((c & 127) as u64) << s;
            if c < 128 {
                return v;
            }
            s += 7;
        }
    }
    fn sv(&mut self) -> i64 {
        let v = self.uv();
        (v >> 1) as i64 ^ -((v & 1) as i64)
    }
    fn take(&mut self, n: usize) -> &'a [u8] {
        self.p += n;
        &self.b[self.p - n..self.p]
    }
}

/// A shape read past. `at`: the last point; `first`: the shape's first, once there's one;
/// `parts`: whether each of its lines and points is squared, and how many points it has.
fn geom(shape: &mut Rd, coords: &mut Rd, at: &mut [i64; 2], first: &mut Option<[i64; 2]>, parts: &mut Vec<(bool, usize)>) {
    let mut point = |coords: &mut Rd| {
        *at = [at[0] + coords.sv(), at[1] + coords.sv()];
        first.get_or_insert(*at);
    };
    let mut line = |shape: &mut Rd, coords: &mut Rd| {
        let u = shape.uv();
        let (mostly, k) = (u & 2 != 0, (u / 8) as usize);
        parts.push((u & 4 != 0, k));
        if u & 4 == 0 {
            (0..k).for_each(|_| point(coords));
            return;
        }
        shape.uv();
        let mut m = k.saturating_sub(2);
        if mostly {
            let n = shape.uv() / 2;
            (0..n).for_each(|_| { shape.uv(); });
            m = k - 1 + n as usize;
        }
        point(coords);
        (0..m + 2).for_each(|_| { coords.sv(); });
    };
    match shape.u8() {
        0 => {
            *at = [at[0] + coords.sv(), at[1] + coords.sv()];
            first.get_or_insert(*at);
            parts.push((false, 1));
        }
        1 | 3 => line(shape, coords),
        2 | 4 => (0..shape.uv()).for_each(|_| line(shape, coords)),
        5 => (0..shape.uv()).for_each(|_| (0..shape.uv()).for_each(|_| line(shape, coords))),
        6 => (0..shape.uv()).for_each(|_| geom(shape, coords, at, first, parts)),
        t => panic!("goblin: geometry type {t}"),
    }
}

/// A string's or a set's new number: those used, in the order they were.
fn renumber(used: &[bool]) -> Vec<u64> {
    let mut n = 0;
    used.iter().map(|&u| { n += u as u64; n.wrapping_sub(1) }).collect()
}

/// What a cut leaves after a trimmed piece's frame, in the skippable one that keeps it as long:
/// which of the build's records it kept, as those are what its metadata (meta.rs) is of. SAID,
/// how many there were, then how many kept, how many not, and so on. (Varints.)
const SAID: u8 = 1;
/// A skippable frame's first bytes, and its header's length.
pub const SKIPPED: [u8; 4] = 0x184D_2A50u32.to_le_bytes();
pub const HEADER: usize = 8;
/// Which of a piece's records a cut kept.
#[derive(Debug, PartialEq)]
pub enum Kept {
    /// Not trimmed: all.
    All,
    /// Whether it did, for each the build has there.
    Some(Vec<bool>),
    /// Trimmed, by a furfle that didn't say.
    Unsaid,
}
pub fn said(kept: &[bool]) -> Vec<u8> {
    let mut out = vec![SAID];
    put(&mut out, kept.len() as u64);
    let (mut now, mut n) = (true, 0);
    for &k in kept {
        if k != now {
            put(&mut out, n);
            (now, n) = (k, 0);
        }
        n += 1;
    }
    put(&mut out, n);
    out
}
/// Of a piece, as it's packed.
pub fn kept(piece: &[u8]) -> Kept {
    let own = zstd::zstd_safe::find_frame_compressed_size(piece).unwrap_or(piece.len());
    if piece.get(own..own + 4) != Some(&SKIPPED[..]) {
        return Kept::All;
    }
    let read = || {
        let b = piece.get(own + HEADER..)?;
        let (first, mut b) = b.split_first()?;
        let mut next = || {
            let (mut v, mut s) = (0u64, 0);
            loop {
                let (&c, rest) = b.split_first()?;
                b = rest;
                v |= ((c & 127) as u64) << s;
                s += 7;
                if c < 128 { return Some(v) }
                if s > 56 { return None }
            }
        };
        let n = (*first == SAID).then(&mut next)?? as usize;
        let (mut out, mut now) = (Vec::new(), true);
        while out.len() < n {
            let run = next()? as usize;
            if out.len() + run > n { return None }
            out.resize(out.len() + run, now);
            now = !now;
        }
        Some(out)
    };
    read().map_or(Kept::Unsaid, Kept::Some)
}

/// The piece (unpacked) with only the records whose place in it `keep` says.
pub fn trim(bytes: &[u8], keep: impl Fn(usize) -> bool) -> Vec<u8> {
    let mut h = Rd { b: bytes, p: 0 };
    let head = h.u8();
    assert!(head & OLD == 0, "goblin: a tile of a build before #1282");
    let strings: Vec<&[u8]> = (0..h.uv()).map(|_| { let n = h.uv() as usize; h.take(n) }).collect();
    let sets: Vec<Vec<(u64, u64)>> = (0..h.uv()).map(|_| (0..h.uv()).map(|_| (h.uv(), h.uv())).collect()).collect();
    let count = h.uv() as usize;
    let links = head & PARENTS != 0;
    let lengths: Vec<usize> = (0..9 + links as usize + 3 * (head & NODES != 0) as usize).map(|_| h.uv() as usize).collect();
    let mut s: Vec<Rd> = lengths.iter().map(|&n| Rd { b: h.take(n), p: 0 }).collect();
    let mut out: Vec<Writer> = lengths.iter().map(|_| Writer::default()).collect();
    let (mut string_used, mut set_used) = (vec![false; strings.len()], vec![false; sets.len()]);
    // (The sets and roles kept, to be written once they're numbered: a role's as its member's.)
    let (mut kept_sets, mut kept_members): (Vec<usize>, Vec<Vec<(u64, i64)>>) = (Vec::new(), Vec::new());
    // What the next record is told from: as read, and as written.
    #[derive(Clone, Copy, Default)]
    struct Last {
        id: [i64; 3],
        /// The last record's point, and the last point of all.
        p: [i64; 2],
        c: [i64; 2],
        parent: i64,
    }
    let (mut was, mut now) = (Last::default(), Last::default());
    // (Which nodes are shared, a bit each: how far that's read, and those kept.)
    let (mut bit, mut bits) = (0, Vec::new());
    let mut n = 0u64;
    let mut ids = std::collections::HashSet::new();
    for i in 0..count {
        let kept = keep(i);
        n += kept as u64;
        let from: Vec<usize> = s.iter().map(|r| r.p).collect();
        let f = s[FLAGS].u8();
        let t = (f & 3) as usize;
        was.id[t] += s[IDS].sv();
        let set = s[SETS].uv() as usize;
        sets[set].iter().filter(|x| x.1 == 0).for_each(|_| { s[VALS].uv(); });
        // (Its first point is told from the last one of all, if it has a shape; else its own from the last record's.)
        let mut first = None;
        let shape_of = |s: &mut Vec<Rd>, at: &mut [i64; 2], first: &mut Option<[i64; 2]>| {
            let (a, b) = s.split_at_mut(COORDS);
            let mut parts = Vec::new();
            geom(&mut a[SHAPE], &mut b[0], at, first, &mut parts);
            parts
        };
        let own = f & 32 == 0;
        let mut parts = if t == 0 { vec![(false, 1)] } else { Vec::new() };
        if own {
            was.p = [was.p[0] + s[PTS].sv(), was.p[1] + s[PTS].sv()];
            was.c = was.p;
            if f & 4 != 0 {
                (0..4).for_each(|_| { s[BOXES].sv(); });
            }
        } else {
            parts = shape_of(&mut s, &mut was.c, &mut first);
            was.p = first.unwrap_or(was.p);
        }
        // (A shape of no points moves nothing on.)
        let moved = own || first.is_some();
        let tl = (f >> 3) & 3;
        if tl == 3 || head & WATER != 0 && tl == 1 {
            s[BOXES].uv();
        }
        if f & 64 != 0 {
            shape_of(&mut s, &mut was.c, &mut first);
        }
        let mut members = Vec::new();
        if f & 128 != 0 {
            members = (0..s[MEMBERS].uv()).map(|_| (s[MEMBERS].uv(), s[MEMBERS].sv())).collect();
        }
        let mut parents = Vec::new();
        if links {
            let l = &mut s[LINKED];
            parents = (0..l.uv()).map(|_| { was.parent += l.sv(); was.parent }).collect();
        }
        // (Which of its nodes are shared, codec.rs Marks: the last three streams.)
        let last = lengths.len() - 3;
        let from_bit = bit;
        if head & NODES != 0 {
            for (squared, n) in parts {
                let some = s[last].u8();
                let nums: Vec<u64> = if squared && some > 0 { (0..s[last + 1].uv()).map(|_| s[last + 1].uv()).collect() } else { Vec::new() };
                if some == 2 {
                    bit += n + crate::square::walls(&nums);
                }
            }
        }
        if !kept {
            continue;
        }
        let mine = |k: usize| &s[k].b[from[k]..s[k].p];
        ids.insert((t as u8, was.id[t]));
        out[FLAGS].u8(f);
        out[IDS].sv(was.id[t] - now.id[t]);
        now.id[t] = was.id[t];
        for k in [VALS, BOXES, SHAPE] {
            out[k].bytes(mine(k));
        }
        if head & NODES != 0 {
            out[last].bytes(mine(last));
            out[last + 1].bytes(mine(last + 1));
            bits.extend((from_bit..bit).map(|b| s[last + 2].b[b / 8] >> (b % 8) & 1 == 1));
        }
        if own {
            out[PTS].sv(was.p[0] - now.p[0]);
            out[PTS].sv(was.p[1] - now.p[1]);
            // (Its outline's points, from its own.)
            out[COORDS].bytes(mine(COORDS));
            now.c = was.c;
        } else if let Some(p) = first {
            out[COORDS].sv(p[0] - now.c[0]);
            out[COORDS].sv(p[1] - now.c[1]);
            let mut rest = Rd { b: mine(COORDS), p: 0 };
            (rest.sv(), rest.sv());
            out[COORDS].bytes(&rest.b[rest.p..]);
            now.c = was.c;
        }
        if moved {
            now.p = was.p;
        }
        if links {
            let l = &mut out[LINKED];
            l.uv(parents.len() as u64);
            for p in parents {
                l.sv(p - now.parent);
                now.parent = p;
            }
        }
        set_used[set] = true;
        kept_sets.push(set);
        if f & 128 != 0 {
            members.iter().for_each(|m: &(u64, i64)| string_used[(m.0 / 3) as usize] = true);
            kept_members.push(members);
        }
    }
    for (set, _) in sets.iter().zip(&set_used).filter(|x| *x.1) {
        for &(k, v) in set {
            string_used[k as usize] = true;
            if v > 0 {
                string_used[v as usize - 1] = true;
            }
        }
    }
    let (string, set) = (renumber(&string_used), renumber(&set_used));
    kept_sets.iter().for_each(|&x| out[SETS].uv(set[x]));
    for list in &kept_members {
        out[MEMBERS].uv(list.len() as u64);
        for &(tr, id) in list {
            out[MEMBERS].uv(tr % 3 + 3 * string[(tr / 3) as usize]);
            out[MEMBERS].sv(id);
        }
    }
    if head & NODES != 0 {
        out.last_mut().unwrap().bytes(&crate::codec::packed(&bits));
    }
    let many = |used: &[bool]| used.iter().filter(|u| **u).count() as u64;
    let mut w = Writer::default();
    w.u8(head);
    w.uv(many(&string_used));
    for (x, _) in strings.iter().zip(&string_used).filter(|x| *x.1) {
        w.uv(x.len() as u64);
        w.bytes(x);
    }
    w.uv(many(&set_used));
    for (x, _) in sets.iter().zip(&set_used).filter(|x| *x.1) {
        w.uv(x.len() as u64);
        for &(k, v) in x {
            w.uv(string[k as usize]);
            w.uv(if v > 0 { string[v as usize - 1] + 1 } else { 0 });
        }
    }
    w.uv(n);
    out.iter().for_each(|x| w.uv(x.0.len() as u64));
    out.iter().for_each(|x| w.bytes(&x.0));
    // (Where their huge shapes are, tiledec.rs HUGE: theirs alone.)
    if head & HUGE != 0 {
        let mut some = huge_in(bytes).expect("a block's huge shapes: not said as they should be");
        some.retain(|h| ids.contains(&(h.t, h.id)));
        write_huge(&some, &mut w.0);
    }
    w.0
}

#[cfg(test)]
mod tests {
    use crate::codec::{encode, Rec, Ring};
    use crate::geometry::Geom;

    fn rec(t: u8, id: i64, tags: &[(&str, &str)]) -> Rec {
        Rec { t, id, tags: tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), p: Some([-80.5 + id as f64 * 1e-4, 43.5 - id as f64 * 1e-4]), b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None }
    }
    /// Every sort of record: each a stretch of streams of its own.
    fn records() -> Vec<Rec> {
        let at = |x: f64| [[-80.5 + x, 43.5], [-80.49 + x, 43.5], [-80.49 + x, 43.51], [-80.5 + x, 43.5]].to_vec();
        let shaped = |r: Rec, g: Geom| Rec { p: None, g: Some(g), ..r };
        vec![
            rec(0, 5, &[("amenity", "cafe"), ("name", "A")]),
            shaped(rec(1, 40, &[("building", "yes"), ("building:levels", "3")]), Geom::Polygon(vec![at(0.0)])),
            Rec { pa: Some(vec![70, 90]), ..shaped(rec(1, 41, &[("highway", "residential")]), Geom::LineString(at(0.1))) },
            Rec { b: Some([-80.6, 43.4, -80.4, 43.6]), m: Some(vec![(1, 41, "outer".into()), (0, 5, "".into())]), ..rec(2, 70, &[("type", "route"), ("ref", "7")]) },
            Rec { b: Some([-80.6, 43.4, -80.4, 43.6]), o: Some(Geom::MultiPolygon(vec![vec![at(0.2), at(0.3)], vec![at(0.4)]])), ..rec(2, 60, &[("type", "boundary"), ("name", "B")]) },
            Rec { tl: 1, wz: Some(9), ca: Some(290), b: Some([-80.6, 43.4, -80.4, 43.6]), ..rec(1, 39, &[("natural", "water")]) },
            Rec { pt: Some(77), ..rec(1, 38, &[("building", "yes")]) },
            // (A square ring's numbers; of no shape codec.rs could make, but of as many as it says.)
            Rec { sq: Some(vec![Ring::Square(vec![12, 40, -30], Vec::new())]), ..shaped(rec(1, 37, &[("building", "house"), ("name", "A")]), Geom::Polygon(vec![at(0.5)])) },
            Rec { sq: Some(vec![Ring::Square(vec![-13, 5, 3, 1, 9, -9, 8, 7], Vec::new())]), ..shaped(rec(1, 36, &[("building", "shed")]), Geom::Polygon(vec![at(0.6)])) },
            shaped(rec(2, 80, &[("type", "site")]), Geom::GeometryCollection(vec![Geom::Point([-80.1, 43.1]), Geom::MultiPoint(at(0.7)), Geom::MultiLineString(vec![at(0.8), at(0.9)])])),
            // (A shape of no points: the next is told from the one before it.)
            Rec { pa: Some(vec![60]), ..shaped(rec(2, 81, &[]), Geom::GeometryCollection(vec![])) },
            shaped(rec(0, 9, &[("shop", "yes"), ("level", "12")]), Geom::Point([-80.2, 43.2])),
            Rec { m: Some(vec![(2, 80, "inner".into())]), pa: Some(vec![80]), ..rec(0, 7, &[("amenity", "bar")]) },
        ]
    }
    /// What each piece says, whatever numbers its strings and sets have: the records of `encode`
    /// again, one by one.
    fn one_by_one(b: &[u8], n: usize) -> Vec<Vec<u8>> {
        (0..n).map(|i| super::trim(b, |x| x == i)).collect()
    }

    #[test]
    fn a_piece_trimmed_says_where_its_own_huge_shapes_are() {
        use crate::tiledec::{huge_in, write_huge, HugeAt, HUGE};
        let all = records();
        let plain = encode(&all.iter().collect::<Vec<_>>());
        let mut whole = plain.clone();
        whole[0] |= HUGE;
        let places = |list: &[&Rec]| list.iter().map(|r| HugeAt { t: r.t, id: r.id, outline: r.t == 2, at: 1 << 40 | r.id as u64, len: 70_000, coarse: (r.t == 2).then_some((9, 12)), list: 300 }).collect::<Vec<_>>();
        write_huge(&places(&all.iter().collect::<Vec<_>>()), &mut whole);
        assert_eq!(super::trim(&whole, |_| true), whole);
        for i in 0..all.len() {
            let got = super::trim(&whole, |x| x == i);
            assert!(huge_in(&got).unwrap() == places(&[&all[i]]), "{i}");
            // (Its records as without them.)
            assert!(got[1..].starts_with(&super::trim(&plain, |x| x == i)[1..]), "{i}");
        }
        assert!(huge_in(&super::trim(&whole, |_| false)).unwrap().is_empty());
    }

    #[test]
    fn a_piece_trimmed_is_as_if_it_had_only_those() {
        let all = records();
        let whole = encode(&all.iter().collect::<Vec<_>>());
        // (All of them: the same bytes.)
        assert_eq!(super::trim(&whole, |_| true), whole);
        for bits in 0u32..1 << all.len() {
            let some: Vec<&Rec> = all.iter().enumerate().filter(|(i, _)| bits >> i & 1 == 1).map(|x| x.1).collect();
            let got = super::trim(&whole, |i| bits >> i & 1 == 1);
            // (encode's own flags are of what its records have: those of the whole stay.)
            let alone = |r: &Rec| encode(&[r])[1..].to_vec();
            let each = one_by_one(&got, some.len());
            assert_eq!(super::trim(&got, |_| true), got);
            assert_eq!(each.len(), some.len());
            for (g, r) in each.iter().zip(&some) {
                let i = all.iter().position(|x| (x.t, x.id) == (r.t, r.id)).unwrap();
                assert_eq!(*g, super::trim(&whole, |x| x == i), "{bits:b}: {} {}", r.t, r.id);
                // (Of one with links and water, encode's bytes are the same but for its flags.)
                if r.wz.is_some() && r.pa.is_some() {
                    assert_eq!(g[1..], alone(r)[..]);
                }
            }
        }
    }

    #[test]
    fn as_the_encoder_writes_those_alone() {
        // (Of records with links, in order of how often each string is used: the same bytes.)
        let all: Vec<Rec> = records().into_iter().filter(|r| r.wz.is_none()).collect();
        let whole = encode(&all.iter().collect::<Vec<_>>());
        for (i, r) in all.iter().enumerate().filter(|x| x.1.pa.is_some()) {
            let (got, want) = (crate::tiledec::decode(&super::trim(&whole, |x| x == i), &|_, _| true), crate::tiledec::decode(&encode(&[r]), &|_, _| true));
            let said = |t: &crate::tiledec::Tile| t.recs.iter().map(|r| (r.t, r.id, r.p, r.b, r.tags.iter().map(|(k, _)| (t.strings[*k as usize].clone(), t.get(r, &t.strings[*k as usize]).unwrap().into_owned())).collect::<Vec<_>>())).collect::<Vec<_>>();
            assert_eq!(said(&got), said(&want));
        }
        assert_eq!(crate::tiledec::decode(&super::trim(&whole, |_| false), &|_, _| true).recs.len(), 0);
    }

    #[test]
    fn what_was_kept_is_said_after_it() {
        use super::{kept, said, Kept, HEADER, SKIPPED};
        let own = zstd::bulk::compress(b"a piece", 6).unwrap();
        assert_eq!(kept(&own), Kept::All);
        let with = |say: &[u8], room: usize| {
            let mut b = own.clone();
            b.extend_from_slice(&SKIPPED);
            b.extend_from_slice(&(room as u32).to_le_bytes());
            b.extend_from_slice(say);
            b.resize(own.len() + HEADER + room, 0);
            b
        };
        for bits in [0u32, 1, 0b1011, 0xffff, 0xfffe, 0x5555_5555] {
            let k: Vec<bool> = (0..300).map(|i| bits >> (i / 7 % 32) & 1 == 1).collect();
            for room in [0, 5, 4000] {
                let say = said(&k);
                let b = with(&say, say.len() + room);
                assert_eq!(kept(&b), Kept::Some(k.clone()));
                assert_eq!(zstd::decode_all(&b[..]).unwrap(), b"a piece");
            }
        }
        // (An older furfle's: a hole. And one cut short.)
        assert_eq!(kept(&with(&[], 0)), Kept::Unsaid);
        assert_eq!(kept(&with(&[], 50)), Kept::Unsaid);
        assert_eq!(kept(&with(&said(&[true, false])[..3], 3)), Kept::Unsaid);
    }
}
