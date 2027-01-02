// SPDX-License-Identifier: AGPL-3.0-only
//! A place's outline (data-places' boundaries.js and fgb.js: the boundary file, by id), and
//! whether a point is in it.
use crate::{geometry::Pt, host::Host, shapes::Shape, Res};

pub struct Outline {
    pub bbox: [f64; 4],
    edges: Vec<[f64; 4]>,
    /// The level ones, which a point's test has no use for.
    flat: Vec<[f64; 4]>,
    bands: Vec<Vec<u32>>,
    /// Each edge's polygon: a point is in it if it's in any of them, each even-odd (#1532).
    poly: Vec<u32>,
    s: f64,
    h: f64,
}

/// How much of a grid's square is inside.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Square {
    None,
    Some,
    All,
}

pub struct Table<'a>(&'a [u8], usize);
impl<'a> Table<'a> {
    /// A boundary file's feature, from its bytes: its shape, its OSM id, its name, and the region
    /// and country it's in, nearest first.
    pub fn feature(f: &'a [u8]) -> Option<(Shape, String, String, Vec<String>)> {
        let root = Table(f, 0).at(0)?;
        let (n, p) = root.vec(1)?;
        let (osm, name, within) = said(f.get(p..p + n)?);
        Some((root.at(root.field(0)?)?.shape()?, osm, name, within))
    }
    fn u32(&self, p: usize) -> Option<usize> {
        Some(u32::from_le_bytes(self.0.get(p..p + 4)?.try_into().ok()?) as usize)
    }
    fn u16(&self, p: usize) -> Option<usize> {
        Some(u16::from_le_bytes(self.0.get(p..p + 2)?.try_into().ok()?) as usize)
    }
    fn f64(&self, p: usize) -> Option<f64> {
        Some(f64::from_le_bytes(self.0.get(p..p + 8)?.try_into().ok()?))
    }
    fn field(&self, i: usize) -> Option<usize> {
        let vt = usize::try_from(self.1 as i64 - self.u32(self.1)? as u32 as i32 as i64).ok()?;
        let at = if 4 + 2 * i < self.u16(vt)? { self.u16(vt + 4 + 2 * i)? } else { 0 };
        (at > 0).then_some(self.1 + at)
    }
    /// A vector: its length and where its items start.
    fn vec(&self, i: usize) -> Option<(usize, usize)> {
        let Some(p) = self.field(i) else { return Some((0, 0)) };
        let q = p + self.u32(p)?;
        Some((self.u32(q)?, q + 4))
    }
    fn at(&self, p: usize) -> Option<Table<'a>> {
        Some(Table(self.0, p + self.u32(p)?))
    }
    fn shape(&self) -> Option<Shape> {
        let (n, p) = self.vec(7)?;
        if n > 0 {
            return (0..n).map(|k| self.at(p + 4 * k)?.rings()).collect::<Option<_>>().map(Shape::Polygons);
        }
        self.rings().map(Shape::Polygon)
    }
    fn rings(&self) -> Option<Vec<Vec<Pt>>> {
        let ((n, p), (ends, e)) = (self.vec(1)?, self.vec(0)?);
        let pts = (0..n / 2).map(|k| Some([self.f64(p + 16 * k)?, self.f64(p + 16 * k + 8)?])).collect::<Option<Vec<Pt>>>()?;
        if ends == 0 {
            return Some(vec![pts]);
        }
        let (mut start, mut out) = (0, Vec::new());
        for k in 0..ends {
            let end = self.u32(e + 4 * k)?;
            out.push(pts.get(start..end)?.to_vec());
            start = end;
        }
        Some(out)
    }
}

/// A feature's osm, name and parents, of its properties. (Each one: its column, two bytes, and its
/// value: a number's 4 or 8 bytes, or text with its length before it.)
fn said(mut left: &[u8]) -> (String, String, Vec<String>) {
    const OSM: u16 = 0;
    const NAME: u16 = 1;
    const ADMIN_LEVEL: u16 = 4;
    const POPULATION: u16 = 6;
    const QRANK: u16 = 7;
    const PARENTS: u16 = 9;
    let (mut osm, mut name, mut within) = (String::new(), String::new(), Vec::new());
    while let Some((col, rest)) = left.split_first_chunk::<2>() {
        let col = u16::from_le_bytes(*col);
        let (from, n) = match (col, rest.first_chunk::<4>()) {
            (ADMIN_LEVEL, _) => (0, 4),
            (POPULATION | QRANK, _) => (0, 8),
            (_, Some(n)) => (4, u32::from_le_bytes(*n) as usize),
            _ => break,
        };
        let Some(v) = rest.get(from..from + n) else { break };
        match col {
            OSM => osm = String::from_utf8_lossy(v).into_owned(),
            NAME => name = String::from_utf8_lossy(v).into_owned(),
            // (Each [osm, name, kind, its box, its middle].)
            PARENTS => within = serde_json::from_slice::<Vec<Vec<serde_json::Value>>>(v).unwrap_or_default().iter().filter(|p| matches!(p.get(2).and_then(|k| k.as_str()), Some("region" | "country"))).filter_map(|p| Some(p[1].as_str()?.to_string())).collect(),
            _ => {}
        }
        if col >= PARENTS {
            break;
        }
        left = &rest[from + n..];
    }
    (osm, name, within)
}

/// What the id index says of a feature (data-places' tools/boundaries.mjs boundaryIndex): its
/// osm, kind, admin level and Wikidata item, of its properties; and its area, in square degrees,
/// as DuckDB's ST_Area says it, for which of an item's is best. (A region's cut writes its own, #1574.)
pub fn listed(f: &[u8]) -> Option<(String, String, Option<i64>, String, f64)> {
    const KIND: u16 = 3;
    const ADMIN_LEVEL: u16 = 4;
    const WIKIDATA: u16 = 5;
    let root = Table(f, 0).at(0)?;
    let (n, p) = root.vec(1)?;
    let mut left = f.get(p..p + n)?;
    let (mut osm, mut kind, mut level, mut item) = (String::new(), String::new(), None, String::new());
    while let Some((col, rest)) = left.split_first_chunk::<2>() {
        let col = u16::from_le_bytes(*col);
        if col > WIKIDATA {
            break;
        }
        let (from, n) = match (col, rest.first_chunk::<4>()) {
            (ADMIN_LEVEL, _) => (0, 4),
            (_, Some(n)) => (4, u32::from_le_bytes(*n) as usize),
            _ => break,
        };
        let v = rest.get(from..from + n)?;
        match col {
            0 => osm = String::from_utf8_lossy(v).into_owned(),
            KIND => kind = String::from_utf8_lossy(v).into_owned(),
            ADMIN_LEVEL => level = Some(i32::from_le_bytes(v.try_into().ok()?) as i64),
            WIKIDATA => item = String::from_utf8_lossy(v).into_owned(),
            _ => {}
        }
        left = &rest[from + n..];
    }
    let ring = |r: &Vec<Pt>| r.windows(2).map(|w| w[0][0] * w[1][1] - w[1][0] * w[0][1]).sum::<f64>().abs() / 2.0;
    let poly = |rings: &Vec<Vec<Pt>>| rings.first().map_or(0.0, ring) - rings.iter().skip(1).map(ring).sum::<f64>();
    let area = match root.at(root.field(0)?)?.shape()? {
        Shape::Polygon(p) => poly(&p),
        Shape::Polygons(l) => l.iter().map(poly).sum(),
        _ => 0.0,
    };
    Some((osm, kind, level, item, area))
}

fn absent(e: String, osm: &str) -> String {
    if e.contains(crate::host::NOT_IN_CUT) { format!("no outline for {osm} here") } else { e }
}

/// An OSM id's outline, or None: the boundary file hasn't it.
pub fn by_id(h: &dyn Host, osm: &str) -> Res<Option<Shape>> {
    Ok(whole(h, osm)?.map(|f| f.0))
}
/// And its OSM id, its name and what it's in. (By a Wikidata id too: the first of those with it.)
pub fn whole(h: &dyn Host, osm: &str) -> Res<Option<(Shape, String, String, Vec<String>)>> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Pointer {
        fgb: String,
        idx: String,
        idx_bytes: u64,
        pages: Vec<(String, u64)>,
        /// Where each piece of the file starts: small enough for Cloudflare to cache, as the file isn't.
        #[serde(default)]
        pieces: Vec<u64>,
    }
    let b: Pointer = serde_json::from_slice(&h.read("boundaries/boundaries.json", 0, None)?).map_err(|e| format!("boundaries.json: {e}"))?;
    let Some(i) = b.pages.partition_point(|p| p.0.as_str() <= osm).checked_sub(1) else { return Ok(None) };
    let (from, to) = (b.pages[i].1, b.pages.get(i + 1).map_or(b.idx_bytes, |p| p.1));
    // (A cut has only its own places' pages.)
    let page = h.read(&format!("boundaries/{}", b.idx), from, Some((to - from) as usize)).map_err(|e| absent(e, osm))?;
    let page = String::from_utf8_lossy(&page);
    let Some(line) = page.lines().map(|l| l.split('\t').collect::<Vec<_>>()).find(|l| l[0] == osm && l.len() > 2) else { return Ok(None) };
    let (at, n): (u64, usize) = (line[1].parse().map_err(|_| "boundary index")?, line[2].parse().map_err(|_| "boundary index")?);
    // (A cut has the file itself. No outline is split between pieces.)
    let piece = b.pieces.partition_point(|&p| p <= at).checked_sub(1).filter(|_| !h.local());
    let (file, at) = piece.map_or((b.fgb.clone(), at), |k| (format!("{}.{k}.bin", b.fgb.trim_end_matches(".fgb")), at - b.pieces[k]));
    let f = h.read(&format!("boundaries/{file}"), at, Some(n)).map_err(|e| absent(e, osm))?;
    Table::feature(&f).map(Some).ok_or_else(|| format!("the boundary file: {osm} doesn't read"))
}

impl Outline {
    /// Rings, even-odd, as one polygon's outer ring and holes.
    pub fn new(rings: &[Vec<Pt>]) -> Outline {
        Outline::of(std::slice::from_ref(&rings.to_vec()))
    }
    /// Polygons, each its rings: a point's in it if it's in any of them, even-odd in each. (So
    /// where two overlap, it's in both: as a MultiPolygon's parts are, and collect()'s.)
    pub fn of(polys: &[Vec<Vec<Pt>>]) -> Outline {
        const NONE: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        let mut bbox = NONE;
        let (mut edges, mut flat, mut poly) = (Vec::new(), Vec::new(), Vec::new());
        for (k, rings) in polys.iter().enumerate() {
            for r in rings {
                for (i, p) in r.iter().enumerate() {
                    bbox = [bbox[0].min(p[0]), bbox[1].min(p[1]), bbox[2].max(p[0]), bbox[3].max(p[1])];
                    let q = r[if i == 0 { r.len() - 1 } else { i - 1 }];
                    let e = [p[0], p[1], q[0], q[1]];
                    if p[1] != q[1] {
                        edges.push(e);
                        poly.push(k as u32);
                    } else {
                        flat.push(e);
                    }
                }
            }
        }
        // (In horizontal bands, each edge in those it spans: a point is tested against its band's few.)
        let nb = edges.len().clamp(1, 512);
        let (s, h) = (bbox[1], (bbox[3] - bbox[1]) / nb as f64);
        let h = if h > 0.0 { h } else { 1.0 };
        let mut bands = vec![Vec::new(); nb];
        for (k, e) in edges.iter().enumerate() {
            let at = |y: f64| (((y - s) / h).floor().max(0.0) as usize).min(nb - 1);
            for b in &mut bands[at(e[1].min(e[3]))..=at(e[1].max(e[3]))] {
                b.push(k as u32);
            }
        }
        // (A band's edges in the order they were pushed: by polygon, which has() goes by.)
        Outline { bbox, edges, flat, bands, poly, s, h }
    }
    /// Whether anything in a box may be inside: an edge crosses it, or it's all inside.
    pub fn meets(&self, b: &[f64; 4]) -> bool {
        if b[0] > self.bbox[2] || b[2] < self.bbox[0] || b[1] > self.bbox[3] || b[3] < self.bbox[1] {
            return false;
        }
        let n = self.bands.len() - 1;
        let at = |y: f64| (((y - self.s) / self.h).floor().max(0.0) as usize).min(n);
        self.has([b[0], b[1]]) || self.bands[at(b[1])..=at(b[3])].iter().flatten().any(|&e| crosses(&self.edges[e as usize], b)) || self.flat.iter().any(|e| crosses(e, b))
    }
    /// Whether all of a box is inside: a corner is, and no edge reaches it.
    pub fn holds(&self, b: &[f64; 4]) -> bool {
        if b[0] < self.bbox[0] || b[2] > self.bbox[2] || b[1] < self.bbox[1] || b[3] > self.bbox[3] {
            return false;
        }
        let n = self.bands.len() - 1;
        let at = |y: f64| (((y - self.s) / self.h).floor().max(0.0) as usize).min(n);
        self.has([b[0], b[1]]) && !self.bands[at(b[1])..=at(b[3])].iter().flatten().any(|&e| crosses(&self.edges[e as usize], b)) && !self.flat.iter().any(|e| crosses(e, b))
    }
    /// Which squares of a grid (its lines, lons and lats rising) are all inside, by `holds`, and
    /// which have nothing inside, by `meets`: a row of them at a time, from the south.
    /// (Split in four till no edge reaches a part: few looks at each edge.)
    pub fn squares(&self, xs: &[f64], ys: &[f64]) -> Vec<Square> {
        self.squares_as(xs, ys, |p| self.has(p))
    }
    /// The same, `has` saying whether a point no edge is near is inside.
    pub fn squares_as(&self, xs: &[f64], ys: &[f64], has: impl Fn(Pt) -> bool) -> Vec<Square> {
        let (nx, ny) = (xs.len() - 1, ys.len() - 1);
        let mut out = vec![Square::Some; nx * ny];
        let (n, b) = (self.bands.len() - 1, [xs[0], ys[0], xs[nx], ys[ny]]);
        let at = |y: f64| (((y - self.s) / self.h).floor().max(0.0) as usize).min(n);
        let mut edges: Vec<u32> = self.bands[at(b[1])..=at(b[3])].iter().flatten().copied().collect();
        edges.sort_unstable();
        edges.dedup();
        let edges: Vec<[f64; 4]> = edges.into_iter().map(|e| self.edges[e as usize]).chain(self.flat.iter().copied()).collect();
        let mut left = vec![([0, 0, nx, ny], edges)];
        while let Some(([x0, y0, x1, y1], edges)) = left.pop() {
            let b = [xs[x0], ys[y0], xs[x1], ys[y1]];
            let edges: Vec<[f64; 4]> = edges.into_iter().filter(|e| crosses(e, &b)).collect();
            if edges.is_empty() {
                let of = if has([b[0], b[1]]) { Square::All } else { Square::None };
                (y0..y1).for_each(|y| out[y * nx + x0..y * nx + x1].fill(of));
            } else if x1 - x0 > 1 || y1 - y0 > 1 {
                let (x, y) = ((x0 + x1).div_ceil(2), (y0 + y1).div_ceil(2));
                let parts = [[x0, y0, x, y], [x, y0, x1, y], [x0, y, x, y1], [x, y, x1, y1]];
                left.extend(parts.into_iter().filter(|p| p[0] < p[2] && p[1] < p[3]).map(|p| (p, edges.clone())));
            }
        }
        out
    }
    /// Whether an edge reaches a box.
    pub fn edged(&self, b: &[f64; 4]) -> bool {
        let n = self.bands.len() - 1;
        let at = |y: f64| (((y - self.s) / self.h).floor().max(0.0) as usize).min(n);
        self.bands[at(b[1])..=at(b[3])].iter().flatten().any(|&e| crosses(&self.edges[e as usize], b)) || self.flat.iter().any(|e| crosses(e, b))
    }
    /// Even-odd in each polygon, as GeoJSON's rings and holes; in any of them.
    pub fn has(&self, [x, y]: Pt) -> bool {
        let b = (y - self.s) / self.h;
        let Some(band) = (b >= 0.0).then(|| self.bands.get(b as usize)).flatten() else { return false };
        let (mut at, mut odd) = (u32::MAX, false);
        for &e in band {
            let k = self.poly[e as usize];
            if k != at {
                if odd {
                    return true;
                }
                (at, odd) = (k, false);
            }
            let [xi, yi, xj, yj] = self.edges[e as usize];
            odd ^= (yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
        }
        odd
    }
}

/// Whether an edge reaches a box, or (rounding) all but does: Liang-Barsky.
fn crosses(e: &[f64; 4], b: &[f64; 4]) -> bool {
    const NEAR: f64 = 1e-6;
    let (dx, dy, mut from, mut to) = (e[2] - e[0], e[3] - e[1], 0.0f64, 1.0f64);
    for (p, q) in [(-dx, e[0] - b[0] + NEAR), (dx, b[2] + NEAR - e[0]), (-dy, e[1] - b[1] + NEAR), (dy, b[3] + NEAR - e[1])] {
        if p == 0.0 {
            if q < 0.0 {
                return false;
            }
        } else if p < 0.0 {
            from = from.max(q / p);
        } else {
            to = to.min(q / p);
        }
    }
    from <= to
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_features_name_and_the_region_and_country_its_in() {
        let mut b = Vec::new();
        let mut put = |col: u16, v: &[u8], text: bool| {
            b.extend(col.to_le_bytes());
            if text { b.extend((v.len() as u32).to_le_bytes()) }
            b.extend(v);
        };
        put(0, b"r1", true);
        put(1, b"Waterloo", true);
        put(4, &8i32.to_le_bytes(), false);
        put(6, &100_000i64.to_le_bytes(), false);
        put(8, b"{}", true);
        put(9, br#"[["r2","Region of Waterloo","county",-80.8,43.2],["r3","Ontario","region",-95.1,41.6],["r4","Canada","country",-141,41.6]]"#, true);
        put(10, b"[]", true);
        assert_eq!(said(&b), ("r1".into(), "Waterloo".into(), vec!["Ontario".into(), "Canada".into()]));
    }

    #[test]
    fn a_box_an_edge_clips_meets_and_one_beside_it_does_not() {
        // (A diamond, a hole in its middle.)
        let o = Outline::new(&[vec![[0.0, -10.0], [10.0, 0.0], [0.0, 10.0], [-10.0, 0.0], [0.0, -10.0]], vec![[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0], [-2.0, -2.0]]]);
        assert!(o.meets(&[5.0, 4.9, 9.0, 9.0])); // its corner clipped
        assert!(!o.meets(&[5.1, 5.1, 9.0, 9.0])); // in its box, not in it
        assert!(o.meets(&[3.0, 0.0, 4.0, 1.0])); // all inside
        assert!(!o.meets(&[-1.0, -1.0, 1.0, 1.0])); // all in the hole
        assert!(o.holds(&[3.0, 0.0, 4.0, 1.0]) && !o.holds(&[5.0, 4.9, 9.0, 9.0]));
        assert!(!o.holds(&[-1.0, -1.0, 1.0, 1.0]) && !o.holds(&[-3.0, -3.0, 3.0, 3.0])); // the hole, and round it
        // (A side that's level, and nothing else of it in the box: a strip's two.)
        let o = Outline::new(&[vec![[0.0, 0.0], [10.0, 0.0], [10.0, 1.0], [0.0, 1.0], [0.0, 0.0]]]);
        assert!(o.meets(&[4.0, -1.0, 5.0, 2.0]));
        assert!(o.meets(&[-50.0, -50.0, 50.0, 50.0])); // all of it inside the box
    }

    #[test]
    fn a_point_is_in_polygons_if_its_in_any_each_even_odd() {
        let sq = |x: f64, y: f64, d: f64| vec![[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
        // (Two that overlap; a third with a hole, an islet in the hole, a fourth over the hole's corner.)
        let o = Outline::of(&[vec![sq(0.0, 0.0, 2.0)], vec![sq(1.0, 1.0, 2.0)], vec![sq(10.0, 0.0, 6.0), sq(11.0, 1.0, 4.0)], vec![sq(12.0, 2.0, 1.0)], vec![sq(14.5, 4.5, 2.0)]]);
        assert!(o.has([1.5, 1.5]) && o.has([0.5, 0.5]) && o.has([2.5, 2.5])); // both, and each
        assert!(!o.has([3.5, 3.5]) && !o.has([5.0, 1.0]));
        assert!(o.has([10.5, 0.5]) && !o.has([11.5, 1.5])); // the holed one, and its hole
        assert!(o.has([12.5, 2.5])); // the islet in the hole
        assert!(o.has([14.75, 4.75]) && o.has([16.2, 6.2])); // the one over the hole's corner
        // (The same rings as one polygon: even-odd, the overlap out.)
        assert!(!Outline::new(&[sq(0.0, 0.0, 2.0), sq(1.0, 1.0, 2.0)]).has([1.5, 1.5]));
        assert!(o.meets(&[1.4, 1.4, 1.6, 1.6]) && o.holds(&[1.4, 1.4, 1.6, 1.6])); // a box in both
        let line: Vec<f64> = (0..=8).map(|i| i as f64 * 0.5 - 0.25).collect();
        let grid = o.squares(&line, &line);
        for (k, of) in grid.into_iter().enumerate() {
            let b = [line[k % 8], line[k / 8], line[k % 8 + 1], line[k / 8 + 1]];
            assert_eq!(of == Square::All, o.holds(&b), "{b:?}");
            assert_eq!(of == Square::None, !o.meets(&b), "{b:?}");
        }
    }

    #[test]
    fn a_grids_squares_are_as_each_ones_box_says() {
        let diamond = vec![[0.0, -10.0], [10.0, 0.0], [0.0, 10.0], [-10.0, 0.0], [0.0, -10.0]];
        let hole = vec![[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0], [-2.0, -2.0]];
        for rings in [vec![diamond.clone(), hole.clone()], vec![hole], vec![vec![[50.0, 50.0], [51.0, 50.0], [50.0, 51.0]]]] {
            let o = Outline::new(&rings);
            for (nx, ny, by) in [(1, 1, 1.0), (7, 3, 5.0), (40, 40, 0.61), (33, 50, 0.7)] {
                let line = |n: usize| (0..=n).map(|i| (i as f64 - n as f64 / 2.0) * by + 0.03).collect::<Vec<_>>();
                let (xs, ys) = (line(nx), line(ny));
                let got = o.squares(&xs, &ys);
                for (i, s) in got.iter().enumerate() {
                    let (x, y) = (i % nx, i / nx);
                    let b = [xs[x], ys[y], xs[x + 1], ys[y + 1]];
                    assert_eq!((*s == Square::All, *s != Square::None), (o.holds(&b), o.meets(&b)), "{b:?}");
                }
            }
        }
    }

    /// An outline from its piece, the same as from the file; a cut's, from the file it has.
    #[test]
    fn an_outline_is_read_from_its_piece() {
        struct Files(bool, std::sync::Mutex<Vec<String>>);
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../test/fixtures/boundaries-sample.");
        let file = |ext: &str| std::fs::read(format!("{dir}{ext}")).unwrap();
        let mut said: serde_json::Value = serde_json::from_slice(&file("json")).unwrap();
        let name = said["fgb"].as_str().unwrap().trim_end_matches(".fgb").to_string();
        let mut starts: Vec<u64> = String::from_utf8(file("idx")).unwrap().lines().filter_map(|l| l.split('\t').nth(1)?.parse().ok()).collect();
        starts.sort_unstable();
        starts.dedup();
        // (Two to a piece.)
        let pieces: Vec<u64> = starts.iter().copied().step_by(2).collect();
        assert!(pieces.len() > 2);
        impl Host for Files {
            fn read_all(&self, want: &[crate::host::Want]) -> Res<Vec<Vec<u8>>> {
                let dir = std::env::temp_dir().join(format!("furfle-pieces-test-{}", std::process::id()));
                want.iter().map(|w| {
                    self.1.lock().unwrap().push(w.file.clone());
                    let b = std::fs::read(dir.join(w.file.trim_start_matches("boundaries/"))).map_err(|e| format!("{}: {e}", w.file))?;
                    Ok(w.n.map_or(b.clone(), |n| b[w.at as usize..w.at as usize + n].to_vec()))
                }).collect()
            }
            fn local(&self) -> bool {
                self.0
            }
        }
        let out = std::env::temp_dir().join(format!("furfle-pieces-test-{}", std::process::id()));
        std::fs::create_dir_all(&out).unwrap();
        let fgb = file("fgb");
        for (k, &p) in pieces.iter().enumerate() {
            let end = pieces.get(k + 1).map_or(fgb.len(), |&e| e as usize);
            std::fs::write(out.join(format!("{name}.{k}.bin")), &fgb[p as usize..end]).unwrap();
        }
        std::fs::write(out.join(format!("{name}.fgb")), &fgb).unwrap();
        std::fs::write(out.join(said["idx"].as_str().unwrap()), file("idx")).unwrap();
        said["pieces"] = serde_json::json!(pieces);
        std::fs::write(out.join("boundaries.json"), said.to_string()).unwrap();
        let (live, cut) = (Files(false, Default::default()), Files(true, Default::default()));
        let mut n = 0;
        for l in String::from_utf8(file("idx")).unwrap().lines() {
            let id = l.split('\t').next().unwrap();
            let (a, b) = (whole(&live, id).unwrap().unwrap(), whole(&cut, id).unwrap().unwrap());
            assert_eq!((format!("{:?}", a.0), &a.1, &a.2, &a.3), (format!("{:?}", b.0), &b.1, &b.2, &b.3));
            n += 1;
        }
        std::fs::remove_dir_all(out).unwrap();
        assert!(n > 4);
        assert!(!live.1.lock().unwrap().iter().any(|f| f.ends_with(".fgb")));
        assert!(!cut.1.lock().unwrap().iter().any(|f| f.ends_with(".bin")));
    }
}
