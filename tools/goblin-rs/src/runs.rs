// SPDX-License-Identifier: AGPL-3.0-only
// A huge shape in runs (#1361), so that whether it's in a place takes its points round there, not
// all of them. Its bytes are codec.rs's as ever, unpacked: only packed in several frames, its
// points' stream (coords) cut into runs of about RUN of them, a frame each; before them, a frame
// of what's before that stream (how many points each line has), and a skippable one, which a
// reader of all of it passes over: where each run is.
//
//   frame       what's before its points
//   skippable   the list, packed. A count, then of each run: its frame's bytes; its points * 4,
//               + 0, whole lines, 1, a long line's first part, or 2, its next; the point before it
//               (from the one before the run before's: its points are told from there); its box
//               (west and south from that point, then how wide and high); and of a line's first
//               part, its first point (from that same one). All in the grid's cells.
//   frames      the runs
//   frame       what's after its points, if anything
//
// Its list's end is said with where the shape is (tiledec.rs HugeAt's list; kinds.rs's): the bytes
// read first. tools/goblin-rs's builds write it; tools/sql-rs reads it.

/// The points of a run, about.
#[cfg(not(feature = "one-query"))]
const RUN: usize = 500;
/// A shape of fewer bytes than this, packed: whole, as it's one request either way.
#[cfg(not(feature = "one-query"))]
const LEAST: usize = 16 << 10;
#[cfg(not(feature = "one-query"))]
const SKIPPED: [u8; 4] = 0x184D_2A50u32.to_le_bytes();

type Cell = [i64; 2];

/// What a line of a shape is of.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Of {
    Points,
    Line,
    /// An area's ring: which of its areas.
    Area(u32),
}
#[derive(Clone, Copy, Debug)]
pub struct Line {
    pub of: Of,
    /// Its points, less its last if that's its first.
    pub n: usize,
    pub closed: bool,
}

struct Rd<'a>(&'a [u8]);
impl<'a> Rd<'a> {
    fn uv(&mut self) -> Option<u64> {
        let (mut v, mut s) = (0u64, 0);
        loop {
            let (&c, rest) = self.0.split_first()?;
            self.0 = rest;
            v |= ((c & 127) as u64).checked_shl(s)?;
            if c < 128 {
                return Some(v);
            }
            s += 7;
        }
    }
    fn sv(&mut self) -> Option<i64> {
        let v = self.uv()?;
        Some((v >> 1) as i64 ^ -((v & 1) as i64))
    }
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n)?;
        self.0 = b;
        Some(a)
    }
}

/// Of a shape's record as codec.rs has it: its lines, in the order of their points, and where the
/// stream of those starts and how long it is; and whether it's a collection. None: not one that's in runs (squared rings, whose
/// numbers aren't points; an area's ring that isn't closed).
fn lines_of(b: &[u8]) -> Option<(Vec<Line>, bool, usize, usize)> {
    const PARENTS: u8 = 32;
    const NODES: u8 = 16;
    let head = *b.first()?;
    let mut r = Rd(&b[1..]);
    for _ in 0..r.uv()? {
        let n = r.uv()? as usize;
        r.take(n)?;
    }
    for _ in 0..r.uv()? {
        for _ in 0..r.uv()? {
            (r.uv()?, r.uv()?);
        }
    }
    if r.uv()? != 1 {
        return None;
    }
    let streams = 9 + (head & PARENTS != 0) as usize + 3 * (head & NODES != 0) as usize;
    let lengths: Vec<usize> = (0..streams).map(|_| r.uv().map(|n| n as usize)).collect::<Option<_>>()?;
    let mut s = Vec::new();
    for n in &lengths[..7] {
        s.push(r.take(*n)?);
    }
    // (Its shape alone, no outline beside it.)
    if s[0].first()? & (32 | 64) != 32 {
        return None;
    }
    let (mut lines, mut areas) = (Vec::new(), 0);
    geom(&mut Rd(s[6]), &mut lines, &mut areas)?;
    Some((lines, s[6][0] == 6, b.len() - r.0.len(), lengths[7]))
}
fn geom(r: &mut Rd, out: &mut Vec<Line>, areas: &mut u32) -> Option<()> {
    let mut line = |r: &mut Rd, of: Of| -> Option<()> {
        let u = r.uv()?;
        let l = Line { of, n: (u / 8) as usize, closed: u & 1 != 0 };
        out.push(l);
        (u & 6 == 0 && l.n > 0 && (l.closed || !matches!(of, Of::Area(_)))).then_some(())
    };
    match r.take(1)?[0] {
        0 => out.push(Line { of: Of::Points, n: 1, closed: false }),
        1 => line(r, Of::Line)?,
        3 => line(r, Of::Points)?,
        4 => (0..r.uv()?).try_for_each(|_| line(r, Of::Line))?,
        t @ (2 | 5) => {
            for _ in 0..if t == 5 { r.uv()? } else { 1 } {
                for _ in 0..r.uv()? {
                    line(r, Of::Area(*areas))?;
                }
                *areas += 1;
            }
        }
        6 => {
            for _ in 0..r.uv()? {
                geom(r, out, areas)?;
            }
        }
        _ => return None,
    }
    Some(())
}

/// A shape's record (codec.rs encode), packed in runs, and its list's end. None: it's not one for them.
#[cfg(not(feature = "one-query"))]
pub fn cut(raw: &[u8]) -> Option<(Vec<u8>, usize)> {
    use crate::codec::Writer;
    use crate::pack::pack;
    let (lines, _, from, len) = lines_of(raw)?;
    // Its runs: whole lines together, or parts of one: (kind, points).
    let most = RUN + RUN / 2;
    let mut runs: Vec<(u64, usize)> = Vec::new();
    let mut some = 0;
    for l in &lines {
        if some > 0 && some + l.n > most {
            runs.push((0, std::mem::take(&mut some)));
        }
        if l.n <= most {
            some += l.n;
            continue;
        }
        let k = l.n.div_ceil(RUN);
        runs.extend((0..k).map(|i| ((i > 0) as u64 + 1, l.n * (i + 1) / k - l.n * i / k)));
    }
    if some > 0 {
        runs.push((0, some));
    }
    if runs.len() < 2 {
        return None;
    }
    let coords = &raw[from..from + len];
    let mut r = Rd(coords);
    let (mut list, mut frames) = (Writer::default(), Vec::new());
    list.uv(runs.len() as u64);
    let (mut at, mut before, mut first) = ([0i64; 2], [0i64; 2], [0i64; 2]);
    for (i, &(kind, n)) in runs.iter().enumerate() {
        let (start, base) = (len - r.0.len(), at);
        let mut b = [i64::MAX, i64::MAX, i64::MIN, i64::MIN];
        let mut hold = |c: Cell| b = [b[0].min(c[0]), b[1].min(c[1]), b[2].max(c[0]), b[3].max(c[1])];
        // (From the point before it, if that's its line's; and back to the line's first, at its end.)
        if kind == 2 {
            hold(base);
            if runs.get(i + 1).is_none_or(|r| r.0 != 2) {
                hold(first);
            }
        }
        for j in 0..n {
            at = [at[0] + r.sv()?, at[1] + r.sv()?];
            hold(at);
            if j == 0 && kind == 1 {
                first = at;
            }
        }
        let z = pack(&coords[start..len - r.0.len()]);
        list.uv(z.len() as u64);
        list.uv(n as u64 * 4 + kind);
        for k in 0..2 { list.sv(base[k] - before[k]); }
        for k in 0..2 { list.sv(b[k] - base[k]); }
        for k in 0..2 { list.uv((b[k + 2] - b[k]) as u64); }
        if kind == 1 {
            for k in 0..2 { list.sv(first[k] - base[k]); }
        }
        frames.extend(z);
        before = base;
    }
    if !r.0.is_empty() || frames.len() < LEAST {
        return None;
    }
    let mut out = pack(&raw[..from]);
    let list = pack(&list.0);
    out.extend_from_slice(&SKIPPED);
    out.extend_from_slice(&(list.len() as u32).to_le_bytes());
    out.extend(list);
    let end = out.len();
    out.extend(frames);
    if from + len < raw.len() {
        out.extend(pack(&raw[from + len..]));
    }
    debug_assert!(crate::pack::unpack(&out) == raw);
    Some((out, end))
}

/// A run, as the list says it.
#[derive(Debug)]
pub struct Run {
    /// Its frame: from the list's end, and its bytes.
    pub at: u64,
    pub len: u64,
    pub bbox: [i64; 4],
    n: usize,
    kind: u64,
    /// The point before it.
    base: Cell,
    /// The first of its lines; and if it's a part of one, that line's first point, and whether
    /// it's the last part.
    line: usize,
    first: Cell,
    last: bool,
}
pub struct Runs {
    /// It's a collection.
    pub many: bool,
    pub lines: Vec<Line>,
    pub runs: Vec<Run>,
}
impl Runs {
    /// From what's before its points, and its list: unpacked, each.
    pub fn read(head: &[u8], list: &[u8]) -> Option<Runs> {
        // (Its streams' lengths are said, but only those before its points are there.)
        let (lines, many, ..) = lines_of(head)?;
        let mut r = Rd(list);
        let (mut runs, mut at, mut before, mut first): (Vec<Run>, _, _, _) = (Vec::new(), 0, [0i64; 2], [0i64; 2]);
        let (mut line, mut left) = (0, 0usize);
        for _ in 0..r.uv()? {
            let (len, h) = (r.uv()?, r.uv()?);
            let (n, kind) = ((h / 4) as usize, h % 4);
            let base = [before[0] + r.sv()?, before[1] + r.sv()?];
            let (w, s) = (base[0] + r.sv()?, base[1] + r.sv()?);
            let bbox = [w, s, w + r.uv()? as i64, s + r.uv()? as i64];
            if kind == 1 {
                first = [base[0] + r.sv()?, base[1] + r.sv()?];
                left = lines.get(line)?.n;
            }
            let mut run = Run { at, len, bbox, n, kind, base, line, first, last: false };
            if kind == 0 {
                let mut some = n;
                while some > 0 {
                    some = some.checked_sub(lines.get(line)?.n)?;
                    line += 1;
                }
            } else {
                left = left.checked_sub(n)?;
                run.last = left == 0;
                line += run.last as usize;
            }
            runs.push(run);
            at += len;
            before = base;
        }
        (r.0.is_empty() && line == lines.len()).then_some(Runs { many, lines, runs })
    }
    /// A run's lines, from its frame, unpacked: what each is of, and its points. (A part of a line has
    /// the point before it too, and a closed one ends at its first.)
    pub fn points(&self, run: &Run, raw: &[u8]) -> Option<Vec<(Of, Vec<Cell>)>> {
        let (mut r, mut at, mut out) = (Rd(raw), run.base, Vec::new());
        let (mut line, mut left) = (run.line, run.n);
        while left > 0 {
            let l = self.lines.get(line)?;
            let n = if run.kind == 0 { l.n } else { run.n };
            let mut some = Vec::with_capacity(n + 2);
            if run.kind == 2 {
                some.push(at);
            }
            for _ in 0..n {
                at = [at[0] + r.sv()?, at[1] + r.sv()?];
                some.push(at);
            }
            if l.closed && (run.kind == 0 || run.last) {
                some.push(if run.kind == 0 { some[0] } else { run.first });
            }
            out.push((l.of, some));
            left = left.checked_sub(n)?;
            line += 1;
        }
        Some(out)
    }
    /// Of a run that's a part of an area's ring: which area, and the points it goes from and to.
    pub fn ends(&self, i: usize) -> Option<(u32, Cell, Cell)> {
        let r = &self.runs[i];
        let Of::Area(k) = self.lines.get(r.line)?.of else { return None };
        (r.kind > 0).then(|| (k, if r.kind == 1 { r.first } else { r.base }, if r.last { r.first } else { self.runs[i + 1].base }))
    }
}

#[cfg(all(test, not(feature = "one-query")))]
mod tests {
    use super::*;
    use crate::codec::{encode, Rec};
    use crate::geometry::{Geom, Pt};
    fn wavy(x: f64, y: f64, r: f64, n: usize) -> Vec<Pt> {
        let mut l: Vec<Pt> = (0..n).map(|i| { let t = i as f64 / n as f64 * std::f64::consts::TAU; let r = r * (1.0 + 0.1 * (t * 37.0).sin()); [x + r * t.cos(), y + r * t.sin()] }).collect();
        l.push(l[0]);
        l
    }
    fn raw(g: Geom) -> Vec<u8> {
        encode(&[&Rec { t: 2, id: 7, p: Some([1.0, 2.0]), g: Some(g), tags: Vec::new(), b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, o: None, m: None, sq: None, pa: None, j: None }])
    }
    #[test]
    fn runs_are_the_shape() {
        let small: Vec<Vec<Vec<Pt>>> = (0..90).map(|i| vec![wavy(5.0 + i as f64 * 0.1, 40.0, 0.03, 40)]).collect();
        let mut polys = vec![vec![wavy(2.0, 45.0, 1.0, 9000), wavy(2.0, 45.0, 0.2, 700), wavy(2.0, 45.4, 0.05, 30)]];
        polys.extend(small);
        polys.push(vec![wavy(20.0, 45.0, 1.0, 5000)]);
        let line = |n| wavy(3.0, 3.0, 2.0, n)[..n].to_vec();
        let many = Geom::GeometryCollection(vec![Geom::Point([1.0, 1.0]), Geom::MultiPolygon(polys.clone()), Geom::LineString(line(4000)), Geom::MultiPoint(line(20))]);
        let of_raw = raw;
        for g in [Geom::MultiPolygon(polys.clone()), Geom::Polygon(polys[0].clone()), Geom::LineString(line(12000)), Geom::MultiLineString(vec![line(8000), line(3), line(4000)]), many] {
            let raw = of_raw(g);
            let (z, end) = cut(&raw).unwrap();
            assert!(crate::pack::unpack(&z) == raw);
            let own = zstd::zstd_safe::find_frame_compressed_size(&z).unwrap();
            let all = Runs::read(&crate::pack::unpack(&z[..own]), &crate::pack::unpack(&z[own + 8..end])).unwrap();
            assert_eq!(all.runs.iter().map(|r| r.n).sum::<usize>(), all.lines.iter().map(|l| l.n).sum::<usize>());
            // (Its lines, from its runs, as from all of its points.)
            let (_, _, from, len) = lines_of(&raw).unwrap();
            let (mut r, mut at, mut want, mut got): (_, _, Vec<Vec<Cell>>, Vec<Vec<Cell>>) = (Rd(&raw[from..from + len]), [0i64; 2], Vec::new(), Vec::new());
            for l in &all.lines {
                let mut p: Vec<Cell> = (0..l.n).map(|_| { at = [at[0] + r.sv().unwrap(), at[1] + r.sv().unwrap()]; at }).collect();
                if l.closed { p.push(p[0]); }
                want.push(p);
            }
            for (i, run) in all.runs.iter().enumerate() {
                let f = end + run.at as usize;
                let some = all.points(run, &crate::pack::unpack(&z[f..f + run.len as usize])).unwrap();
                assert!(some.iter().flat_map(|l| &l.1).all(|c| c[0] >= run.bbox[0] && c[1] >= run.bbox[1] && c[0] <= run.bbox[2] && c[1] <= run.bbox[3]));
                if let Some((_, a, b)) = all.ends(i) {
                    assert_eq!((a, b), (some[0].1[0], *some[0].1.last().unwrap()));
                }
                for (_, l) in some {
                    if run.kind == 2 { got.last_mut().unwrap().extend(&l[1..]) } else { got.push(l) }
                }
            }
            assert!(got == want);
        }
        // (Not one so small; nor one squared.)
        assert!(cut(&raw(Geom::LineString(line(600)))).is_none());
    }
}
