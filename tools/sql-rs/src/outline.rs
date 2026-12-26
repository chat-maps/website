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
    s: f64,
    h: f64,
}

pub struct Table<'a>(&'a [u8], usize);
impl<'a> Table<'a> {
    /// A boundary file's feature, from its bytes: its shape, its OSM id and its name.
    pub fn feature(f: &'a [u8]) -> Option<(Shape, String, String)> {
        let root = Table(f, 0).at(0)?;
        let (n, p) = root.vec(1)?;
        let mut left = f.get(p..p + n)?;
        let mut said = [String::new(), String::new()];
        // (Each one: its column, two bytes, and its value; the first two, osm and name, text.)
        while left.len() > 6 {
            let (col, len) = (u16::from_le_bytes([left[0], left[1]]) as usize, u32::from_le_bytes(left[2..6].try_into().ok()?) as usize);
            let Some(to) = said.get_mut(col) else { break };
            *to = String::from_utf8_lossy(left.get(6..6 + len)?).into_owned();
            left = &left[6 + len..];
        }
        let [osm, name] = said;
        Some((root.at(root.field(0)?)?.shape()?, osm, name))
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

fn absent(e: String, osm: &str) -> String {
    if e.contains(crate::host::NOT_IN_CUT) { format!("no outline for {osm} here") } else { e }
}

/// An OSM id's outline, or None: the boundary file hasn't it.
pub fn by_id(h: &dyn Host, osm: &str) -> Res<Option<Shape>> {
    Ok(whole(h, osm)?.map(|f| f.0))
}
/// And its OSM id and name. (By a Wikidata id too: the first of those with it.)
pub fn whole(h: &dyn Host, osm: &str) -> Res<Option<(Shape, String, String)>> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Pointer {
        fgb: String,
        idx: String,
        idx_bytes: u64,
        pages: Vec<(String, u64)>,
    }
    let b: Pointer = serde_json::from_slice(&h.read("boundaries/boundaries.json", 0, None)?).map_err(|e| format!("boundaries.json: {e}"))?;
    let Some(i) = b.pages.partition_point(|p| p.0.as_str() <= osm).checked_sub(1) else { return Ok(None) };
    let (from, to) = (b.pages[i].1, b.pages.get(i + 1).map_or(b.idx_bytes, |p| p.1));
    // (A cut has only its own places' pages.)
    let page = h.read(&format!("boundaries/{}", b.idx), from, Some((to - from) as usize)).map_err(|e| absent(e, osm))?;
    let page = String::from_utf8_lossy(&page);
    let Some(line) = page.lines().map(|l| l.split('\t').collect::<Vec<_>>()).find(|l| l[0] == osm && l.len() > 2) else { return Ok(None) };
    let (at, n) = (line[1].parse().map_err(|_| "boundary index")?, line[2].parse().map_err(|_| "boundary index")?);
    let f = h.read(&format!("boundaries/{}", b.fgb), at, Some(n)).map_err(|e| absent(e, osm))?;
    Table::feature(&f).map(Some).ok_or_else(|| format!("the boundary file: {osm} doesn't read"))
}

impl Outline {
    pub fn new(rings: &[Vec<Pt>]) -> Outline {
        const NONE: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        let mut bbox = NONE;
        let (mut edges, mut flat) = (Vec::new(), Vec::new());
        for r in rings {
            for (i, p) in r.iter().enumerate() {
                bbox = [bbox[0].min(p[0]), bbox[1].min(p[1]), bbox[2].max(p[0]), bbox[3].max(p[1])];
                let q = r[if i == 0 { r.len() - 1 } else { i - 1 }];
                let e = [p[0], p[1], q[0], q[1]];
                if p[1] != q[1] {
                    edges.push(e);
                } else {
                    flat.push(e);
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
        Outline { bbox, edges, flat, bands, s, h }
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
    /// Even-odd, as GeoJSON's rings and holes.
    pub fn has(&self, [x, y]: Pt) -> bool {
        let b = (y - self.s) / self.h;
        let Some(band) = (b >= 0.0).then(|| self.bands.get(b as usize)).flatten() else { return false };
        band.iter().fold(false, |odd, &e| {
            let [xi, yi, xj, yj] = self.edges[e as usize];
            odd ^ ((yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
        })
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
}
