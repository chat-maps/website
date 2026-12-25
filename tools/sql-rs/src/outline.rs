// SPDX-License-Identifier: AGPL-3.0-only
//! A place's outline (data-places' boundaries.js and fgb.js: the boundary file, by id), and
//! whether a point is in it (js/sql/tables.js prepare, inside).
use crate::{geometry::Pt, host::Host, Res};

pub struct Outline {
    pub bbox: [f64; 4],
    edges: Vec<[f64; 4]>,
    bands: Vec<Vec<u32>>,
    s: f64,
    h: f64,
}

struct Table<'a>(&'a [u8], usize);
impl<'a> Table<'a> {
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
    /// Every ring of a (Multi)Polygon.
    fn rings(&self, out: &mut Vec<Vec<Pt>>) -> Option<()> {
        let (n, p) = self.vec(7)?;
        if n > 0 {
            return (0..n).try_for_each(|k| self.at(p + 4 * k)?.rings(out));
        }
        let ((n, p), (ends, e)) = (self.vec(1)?, self.vec(0)?);
        let pts = (0..n / 2).map(|k| Some([self.f64(p + 16 * k)?, self.f64(p + 16 * k + 8)?])).collect::<Option<Vec<Pt>>>()?;
        if ends == 0 {
            out.push(pts);
            return Some(());
        }
        let mut start = 0;
        for k in 0..ends {
            let end = self.u32(e + 4 * k)?;
            out.push(pts.get(start..end)?.to_vec());
            start = end;
        }
        Some(())
    }
}

/// An OSM id's outline, or None: the boundary file hasn't it.
pub fn by_id(h: &dyn Host, osm: &str) -> Res<Option<Outline>> {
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
    let Ok(page) = h.read(&format!("boundaries/{}", b.idx), from, Some((to - from) as usize)) else { return Err(format!("no outline for {osm} here")) };
    let page = String::from_utf8_lossy(&page);
    let Some(line) = page.lines().map(|l| l.split('\t').collect::<Vec<_>>()).find(|l| l[0] == osm && l.len() > 2) else { return Ok(None) };
    let (at, n) = (line[1].parse().map_err(|_| "boundary index")?, line[2].parse().map_err(|_| "boundary index")?);
    let f = h.read(&format!("boundaries/{}", b.fgb), at, Some(n)).map_err(|_| format!("no outline for {osm} here"))?;
    let mut rings = Vec::new();
    let read = (|| { let root = Table(&f, 0).at(0)?; root.at(root.field(0)?)?.rings(&mut rings) })();
    read.ok_or_else(|| format!("the boundary file: {osm} doesn't read"))?;
    Ok(Some(Outline::new(&rings)))
}

impl Outline {
    pub fn new(rings: &[Vec<Pt>]) -> Outline {
        const NONE: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        let mut bbox = NONE;
        let mut edges = Vec::new();
        for r in rings {
            for (i, p) in r.iter().enumerate() {
                bbox = [bbox[0].min(p[0]), bbox[1].min(p[1]), bbox[2].max(p[0]), bbox[3].max(p[1])];
                let q = r[if i == 0 { r.len() - 1 } else { i - 1 }];
                if p[1] != q[1] {
                    edges.push([p[0], p[1], q[0], q[1]]);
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
        Outline { bbox, edges, bands, s, h }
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
