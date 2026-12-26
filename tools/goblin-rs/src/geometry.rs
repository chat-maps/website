// SPDX-License-Identifier: AGPL-3.0-only
// GeoDesk coordinates to lon/lat geometry (js/gob/geometry.js), and the build's
// label points and boxes (tools/goblin/build.mjs). Float steps in the JS's order.

use crate::jsmath;
use crate::mercator::{lat_from_y, lon_from_x, x_from_lon, y_from_lat};

pub type Pt = [f64; 2];

#[derive(Clone, Debug)]
pub enum Geom {
    Point(Pt),
    MultiPoint(Vec<Pt>),
    LineString(Vec<Pt>),
    MultiLineString(Vec<Vec<Pt>>),
    Polygon(Vec<Vec<Pt>>),
    MultiPolygon(Vec<Vec<Vec<Pt>>>),
    GeometryCollection(Vec<Geom>),
}

/// js/shared/measure.js geometryArea: square metres (spherical excess), outer rings less holes.
pub fn geometry_area(g: &Geom) -> f64 {
    match g {
        Geom::Polygon(p) => polygons_area(std::iter::once(p)),
        Geom::MultiPolygon(ps) => polygons_area(ps.iter()),
        _ => 0.0,
    }
}
/// js/shared/measure.js geometryLength: metres along a line's points (haversine), its
/// pieces' added up; 0 for anything else. (To the metre as measure.js's: asin is the
/// platform's, not JS's, a difference far below one.)
pub fn geometry_length(g: &Geom) -> f64 {
    const R: f64 = 6371008.8;
    let rad = |d: f64| (d * std::f64::consts::PI) / 180.0;
    let line = |pts: &Vec<Pt>| -> f64 {
        let mut m = 0.0;
        for w in pts.windows(2) {
            let ([lon1, lat1], [lon2, lat2]) = (w[0], w[1]);
            let a = crate::jsmath::sin(rad(lat2 - lat1) / 2.0).powi(2) + crate::jsmath::cos(rad(lat1)) * crate::jsmath::cos(rad(lat2)) * crate::jsmath::sin(rad(lon2 - lon1) / 2.0).powi(2);
            m += 2.0 * R * a.sqrt().min(1.0).asin();
        }
        m
    };
    match g {
        Geom::LineString(l) => line(l),
        Geom::MultiLineString(ls) => ls.iter().map(line).sum(),
        _ => 0.0,
    }
}
/// geometry_area of a MultiPolygon of these (one: a Polygon's, the same bits), without one
/// made of them.
pub fn polygons_area<'a>(ps: impl Iterator<Item = &'a Vec<Vec<Pt>>>) -> f64 {
    const R: f64 = 6371008.8;
    let rad = |d: f64| (d * std::f64::consts::PI) / 180.0;
    // (Each point's sine once: the same values, added in the same order.)
    let ring = |r: &Vec<Pt>| -> f64 {
        let mut s = 0.0;
        let mut sin1 = r.first().map_or(0.0, |p| crate::jsmath::sin(rad(p[1])));
        for i in 0..r.len().saturating_sub(1) {
            let ([lon1, _], [lon2, lat2]) = (r[i], r[i + 1]);
            let sin2 = crate::jsmath::sin(rad(lat2));
            s += rad(lon2 - lon1) * (2.0 + sin1 + sin2);
            sin1 = sin2;
        }
        ((s * R * R) / 2.0).abs()
    };
    // ((m + outer) - holes, as the JS adds them.)
    let poly = |m: f64, p: &Vec<Vec<Pt>>| -> f64 {
        let Some((outer, holes)) = p.split_first() else { return m };
        m + ring(outer) - holes.iter().fold(0.0, |h, r| h + ring(r))
    };
    ps.fold(0.0, poly)
}

pub fn round7(v: f64) -> f64 {
    jsmath::round(v * 1e7) / 1e7
}
/// The tile grid's cell, in GeoDesk units: a z14 tile is 4096 of them a side, the basemap's
/// own (~0.6 m × cos(latitude)). Every point the tiles keep is on it (but a square ring's).
pub const CELL: f64 = 64.0;
/// A point's cell, in whole cells.
pub fn cell(p: &Pt) -> (i64, i64) {
    (jsmath::round(x_from_lon(p[0]) / CELL) as i64, cell_y(p[1]))
}
/// A cell's point (js/goblin/codec.js fromCell, to the bit).
pub fn from_cell(x: i64, y: i64) -> Pt {
    [lon_from_x(x as f64 * CELL), lat_of_cell(y)]
}

/// lat_from_y(y * CELL), from a table of every cell's (Cells): the same bits.
fn lat_of_cell(y: i64) -> f64 {
    // (One query's few points, tools/sql-rs: the table takes 0.5 s to fill in.)
    if cfg!(feature = "one-query") {
        return lat_from_y(y as f64 * CELL);
    }
    match usize::try_from(y + CELLS_HALF) {
        Ok(i) if i < CELL_LATS => cells().lat[i],
        _ => lat_from_y(y as f64 * CELL),
    }
}

/// A latitude's cell row: round(y_from_lat(lat) / CELL). A cell's own latitude (every point
/// read from the packs or the sidecar is one) is found in the table, by its bits, from a
/// guess at its row (Cells::guess); others are worked out. The same answer either way: every
/// cell's latitude gives back its own row (cells_round_trip).
fn cell_y(lat: f64) -> i64 {
    if cfg!(feature = "one-query") {
        // (As js/goblin/codec.js toCell, tan and log as V8's.)
        let y = jsmath::log(libm::tan((lat + 90.0) * std::f64::consts::PI / 360.0)) * crate::mercator::MAP_WIDTH / (std::f64::consts::PI * 2.0);
        return jsmath::round(y / CELL) as i64;
    }
    // The guess's row, where its y is clear of a row's edge: no table read (a cache miss)
    // and, for a latitude that isn't a cell's own (every point the build reads from the
    // GOB), no tan and ln. The guess is within 3e-6 of a cell of y_from_lat's inside the
    // map (guess_as_y_from_lat), so it rounds as that does. (Faster only where floor is
    // an instruction, not a call: .cargo/config.toml's x86-64-v3. With it, the build is
    // an eighth faster on Ontario; either alone, no faster.)
    const EDGE: f64 = 0.02;
    if lat.abs() < 85.06 {
        if let Some(y) = cells().guess_y(lat) {
            if (y - y.floor() - 0.5).abs() > EDGE {
                return (y + 0.5).floor() as i64;
            }
        }
    }
    cell_y_and(lat).0
}
/// cell_y's, and the latitude's y in cells: its row itself where it's a cell's own (then a
/// cell's row is what it rounds to however near), else y_from_lat's, as cell_y rounds it.
pub fn cell_y_and(lat: f64) -> (i64, f64) {
    let c = cells();
    if let Some(g) = c.guess(lat) {
        for i in [g, g - 1, g + 1] {
            if (0..CELL_LATS as i64).contains(&i) && c.lat[i as usize].to_bits() == lat.to_bits() {
                return (i - CELLS_HALF, (i - CELLS_HALF) as f64);
            }
        }
    }
    let y = y_from_lat(lat) / CELL;
    (jsmath::round(y) as i64, y)
}

/// The cells' rows a side of the equator: GeoDesk's ys are within ±2^31.
const CELLS_HALF: i64 = 1 << 25;
const CELL_LATS: usize = 2 * CELLS_HALF as usize + 1;
/// The guess's steps: 0.01° of latitude, each y_from_lat and its slope (290 kB).
const GUESS_STEP: f64 = 0.01;
const GUESSES: usize = 18_001;

/// Every cell row's latitude (lat_from_y: atan and exp, a fifth of the build, themed and
/// kinds, where every point goes from its cell to its latitude and back), 512 MB; and for
/// a latitude's row, y_from_lat every GUESS_STEP and its slope, for a cubic Hermite guess
/// within a row or so (if not, the formula's answer is as good).
struct Cells {
    lat: Vec<f64>,
    ys: Vec<(f64, f64)>,
}
impl Cells {
    #[inline]
    fn guess(&self, lat: f64) -> Option<i64> {
        self.guess_y(lat).map(|y| y.round() as i64 + CELLS_HALF)
    }
    /// A latitude's y, in cells, about as y_from_lat has it.
    #[inline]
    fn guess_y(&self, lat: f64) -> Option<f64> {
        let at = (lat + 90.0) / GUESS_STEP;
        if !(at >= 0.0 && at < (GUESSES - 1) as f64) {
            return None;
        }
        let k = at as usize;
        let ((f0, d0), (f1, d1)) = (self.ys[k], self.ys[k + 1]);
        if !(f0.is_finite() && f1.is_finite()) {
            return None;
        }
        let t = at - k as f64;
        let u = 1.0 - t;
        let y = (1.0 + 2.0 * t) * u * u * f0 + t * t * (3.0 - 2.0 * t) * f1 + GUESS_STEP * (t * u * u * d0 - t * t * u * d1);
        Some(y / CELL)
    }
}
static CELLS: std::sync::OnceLock<Cells> = std::sync::OnceLock::new();
fn cells() -> &'static Cells {
    CELLS.get_or_init(|| {
        let mut lat = vec![0f64; CELL_LATS];
        // (On every core: std's threads, not rayon's, as a step may not have built its pool yet.)
        let jobs = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
        let chunk = CELL_LATS.div_ceil(jobs);
        std::thread::scope(|s| {
            for (k, part) in lat.chunks_mut(chunk).enumerate() {
                s.spawn(move || {
                    for (j, v) in part.iter_mut().enumerate() {
                        *v = lat_from_y(((k * chunk + j) as i64 - CELLS_HALF) as f64 * CELL);
                    }
                });
            }
        });
        // (dy/dlat: Mercator's 1 / cos lat, in its units a degree.)
        let ys = (0..GUESSES)
            .map(|k| {
                let l = k as f64 * GUESS_STEP - 90.0;
                (y_from_lat(l), crate::mercator::MAP_WIDTH / 360.0 / l.to_radians().cos())
            })
            .collect();
        Cells { lat, ys }
    })
}

/// A point on the tile grid.
pub fn grid(p: Pt) -> Pt {
    let (x, y) = cell(&p);
    from_cell(x, y)
}
pub fn r5(v: f64) -> f64 {
    jsmath::round(v * 1e5) / 1e5
}

pub fn to_lon_lat(x: f64, y: f64) -> Pt {
    [round7(lon_from_x(x)), lat7(y)]
}

/// round7(lat_from_y(y)), to the bit, without exp and atan for a whole y (as GeoDesk's
/// are), which were an eighth of the build: from a table of lat_from_y every 2^16 units
/// and its slope there (cubic Hermite, off by far less than ROOM), rounded as if ROOM lower
/// and higher. The same both ways, it's lat_from_y's (between them; rounding never goes
/// down as its number goes up), and else (0.2% of them) worked out. Every whole y in
/// GeoDesk's range checked (lat7_every_y).
pub fn lat7(y: f64) -> f64 {
    const ROOM: f64 = 1e-10;
    if !(y.abs() <= 2147483648.0 && y == y.trunc()) {
        return round7(lat_from_y(y));
    }
    let table = LAT_TABLE.get_or_init(|| {
        (0..=(1usize << (32 - LAT_STEP_BITS)))
            .map(|k| {
                let lat = lat_from_y(((k as i64) << LAT_STEP_BITS) as f64 - 2147483648.0);
                // (d lat / d y: cos lat, degrees for radians, by Mercator's units.)
                (lat, lat.to_radians().cos() * 360.0 / crate::mercator::MAP_WIDTH)
            })
            .collect()
    });
    let at = y + 2147483648.0;
    let k = (at as u64 >> LAT_STEP_BITS) as usize;
    let step = (1u64 << LAT_STEP_BITS) as f64;
    let (f0, d0) = table[k];
    let (f1, d1) = table[(k + 1).min(table.len() - 1)];
    let t = (at - (k as f64) * step) / step;
    let u = 1.0 - t;
    let near = (1.0 + 2.0 * t) * u * u * f0 + t * t * (3.0 - 2.0 * t) * f1 + step * (t * u * u * d0 - t * t * u * d1);
    let (lo, hi) = (round7(near - ROOM), round7(near + ROOM));
    if lo == hi {
        lo
    } else {
        round7(lat_from_y(y))
    }
}

const LAT_STEP_BITS: u32 = 16;
static LAT_TABLE: std::sync::OnceLock<Vec<(f64, f64)>> = std::sync::OnceLock::new();

pub fn point_geometry(x: f64, y: f64) -> Geom {
    Geom::Point(to_lon_lat(x, y))
}

fn line_coords(c: &[f64]) -> Vec<Pt> {
    c.chunks_exact(2).map(|p| to_lon_lat(p[0], p[1])).collect()
}

pub fn is_closed(c: &[f64]) -> bool {
    c.len() >= 8 && c[0] == c[c.len() - 2] && c[1] == c[c.len() - 1]
}

/// GeoDesk stores area ways without the repeated closing vertex.
pub fn way_coords(c: Vec<f64>, area: bool) -> Vec<f64> {
    if !area || c.len() < 6 || is_closed(&c) {
        return c;
    }
    let mut out = c;
    out.push(out[0]);
    out.push(out[1]);
    out
}

pub fn way_geometry(coords: Vec<f64>, area: bool) -> Geom {
    let c = way_coords(coords, area);
    if area && is_closed(&c) {
        return Geom::Polygon(vec![orient(line_coords(&c), true)]);
    }
    Geom::LineString(line_coords(&c))
}

/// A way's label point.
pub fn way_label_point(coords: Vec<f64>, area: bool) -> Pt {
    label_point(&way_geometry(coords, area))
}

/// RFC 7946: exterior rings counterclockwise, holes clockwise.
pub fn orient(mut ring: Vec<Pt>, ccw: bool) -> Vec<Pt> {
    let mut s = 0.0;
    for i in 0..ring.len().saturating_sub(1) {
        s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    if (s > 0.0) != ccw {
        ring.reverse();
    }
    ring
}

/// Every point, in the order of build.mjs allPoints.
pub fn all_points(g: &Geom, out: &mut Vec<Pt>) {
    match g {
        Geom::Point(p) => out.push(*p),
        Geom::MultiPoint(ps) | Geom::LineString(ps) => out.extend_from_slice(ps),
        Geom::MultiLineString(ls) | Geom::Polygon(ls) => ls.iter().for_each(|l| out.extend_from_slice(l)),
        Geom::MultiPolygon(ps) => ps.iter().flatten().for_each(|r| out.extend_from_slice(r)),
        Geom::GeometryCollection(gs) => gs.iter().for_each(|g| all_points(g, out)),
    }
}

type Box4 = [f64; 4];
const NO_BOX: Box4 = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
fn widen([w, s, e, n]: &mut Box4, pts: &[Pt]) {
    for &[x, y] in pts {
        if x < *w { *w = x; }
        if x > *e { *e = x; }
        if y < *s { *s = y; }
        if y > *n { *n = y; }
    }
}
fn on_grid([w, s, e, n]: Box4) -> Box4 {
    let ([w, s], [e, n]) = (grid([w, s]), grid([e, n]));
    [w, s, e, n]
}

pub fn bbox_of(g: &Geom) -> [f64; 4] {
    on_grid(raw_box(g))
}
/// The same, its points as they are, not on the grid.
pub fn raw_box(g: &Geom) -> [f64; 4] {
    fn all(g: &Geom, b: &mut Box4) {
        match g {
            Geom::Point(p) => widen(b, std::slice::from_ref(p)),
            Geom::MultiPoint(l) | Geom::LineString(l) => widen(b, l),
            Geom::MultiLineString(ls) | Geom::Polygon(ls) => ls.iter().for_each(|l| widen(b, l)),
            Geom::MultiPolygon(ps) => ps.iter().flatten().for_each(|l| widen(b, l)),
            Geom::GeometryCollection(gs) => gs.iter().for_each(|g| all(g, b)),
        }
    }
    let mut b = NO_BOX;
    all(g, &mut b);
    b
}

/// A label point: inside an area (the middle of the widest span of the
/// scanline through its middle), on a line (halfway along it).
pub fn label_point(g: &Geom) -> Pt {
    if let Geom::Point(p) = g {
        return grid(*p);
    }
    let polys: Option<Vec<&Vec<Vec<Pt>>>> = match g {
        Geom::Polygon(rings) => Some(vec![rings]),
        Geom::MultiPolygon(ps) => Some(ps.iter().collect()),
        _ => None,
    };
    if let Some(polys) = polys {
        // (reduce: the first of the longest outer rings.)
        let mut outer = polys[0];
        for p in &polys[1..] {
            if p[0].len() > outer[0].len() {
                outer = p;
            }
        }
        let mut b = NO_BOX;
        outer.iter().for_each(|l| widen(&mut b, l));
        let [_, s, _, n] = on_grid(b);
        let y = (s + n) / 2.0;
        let mut xs = Vec::new();
        for ring in outer {
            for i in 1..ring.len() {
                let [x1, y1] = ring[i - 1];
                let [x2, y2] = ring[i];
                if (y1 > y) != (y2 > y) {
                    xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let mut best: Option<(f64, f64)> = None;
        let mut i = 0;
        while i + 1 < xs.len() {
            if best.map_or(true, |b| xs[i + 1] - xs[i] > b.1 - b.0) {
                best = Some((xs[i], xs[i + 1]));
            }
            i += 2;
        }
        if let Some((a, b)) = best {
            return grid([(a + b) / 2.0, y]);
        }
    }
    if let Some(p) = midway(g) {
        return p;
    }
    let mut pts = Vec::new();
    all_points(g, &mut pts);
    grid(pts[pts.len() / 2])
}

/// Halfway along a shape's lines, by length (js/shared/measure.js midway, to the bit): a
/// point more or fewer on them hardly moves it (#933). None: no line with a length.
fn midway(g: &Geom) -> Option<Pt> {
    fn take(g: &Geom, out: &mut Vec<Vec<(i64, i64)>>) {
        match g {
            Geom::LineString(l) => out.push(l.iter().map(cell).collect()),
            Geom::MultiLineString(ls) => out.extend(ls.iter().map(|l| l.iter().map(cell).collect())),
            Geom::GeometryCollection(gs) => gs.iter().for_each(|g| take(g, out)),
            _ => {}
        }
    }
    let mut lines = Vec::new();
    take(g, &mut lines);
    let len = |a: (i64, i64), b: (i64, i64)| (((b.0 - a.0) * (b.0 - a.0) + (b.1 - a.1) * (b.1 - a.1)) as f64).sqrt();
    let steps = || lines.iter().flat_map(|l| l.windows(2)).map(|w| (w[0], w[1], len(w[0], w[1])));
    let mut left = steps().fold(0.0, |s, (_, _, n)| s + n) / 2.0;
    for (a, b, n) in steps() {
        if n > 0.0 && left <= n {
            let t = left / n;
            let at = |a: i64, b: i64| jsmath::round(a as f64 + (b - a) as f64 * t) as i64;
            return Some(from_cell(at(a.0, b.0), at(a.1, b.1)));
        }
        left -= n;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    // lat7: round7(lat_from_y) to the bit, for whole ys across the range (every one of
    // them: lat7_every_y), and others.
    #[test]
    fn lat7_as_lat_from_y() {
        let same = |y: f64| {
            let (got, want) = (lat7(y), round7(lat_from_y(y)));
            assert!(got.to_bits() == want.to_bits() || (got.is_nan() && want.is_nan()), "{y}: {got} vs {want}");
        };
        for y in [0.0, -0.0, 1.0, -1.0, 65535.0, 65536.0, 2147483647.0, -2147483648.0, 2147483648.0, 2147483649.0, -2147483649.0, 0.5, -1e-300, 1e12, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            same(y);
        }
        let mut x: u64 = 1;
        for _ in 0..2_000_000 {
            x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            same(((x >> 32) as i32) as f64);
        }
    }

    // Every whole y GeoDesk has (2^32 of them: a minute on 4 cores, so not every run:
    // cargo test --release -- --ignored lat7_every_y; CI: goblin-lat.yml, when it changes).
    #[test]
    #[ignore]
    fn lat7_every_y() {
        use rayon::prelude::*;
        let bad: u64 = (0u64..1 << 16)
            .into_par_iter()
            .map(|hi| {
                let mut bad = 0;
                for lo in 0..1u64 << 16 {
                    let y = ((hi << 16 | lo) as u32 as i32) as f64;
                    if lat7(y).to_bits() != round7(lat_from_y(y)).to_bits() {
                        bad += 1;
                    }
                }
                bad
            })
            .sum();
        assert_eq!(bad, 0);
    }

    // The cells' table: every cell row's latitude is lat_from_y's, and gives back its own row
    // as y_from_lat works it out, so cell_y's lookup answers as the formula would. (All 2^26
    // rows: ~10 s on 4 cores.)
    #[test]
    fn cells_round_trip() {
        use rayon::prelude::*;
        let bad: usize = (0..CELL_LATS)
            .into_par_iter()
            .filter(|&i| {
                let y = i as i64 - CELLS_HALF;
                let lat = lat_of_cell(y);
                lat.to_bits() != lat_from_y(y as f64 * CELL).to_bits() || jsmath::round(y_from_lat(lat) / CELL) as i64 != y || cell_y(lat) != y
            })
            .count();
        assert_eq!(bad, 0);
        // Latitudes not on a row, and beyond the table: worked out.
        for lat in [0.0, -0.0, 1e-9, 43.47175, -33.9, 85.0511, -85.0511, 85.06, -89.0, 89.9, 90.0, f64::NAN, 1e300] {
            let (got, want) = (cell_y(lat), jsmath::round(y_from_lat(lat) / CELL) as i64);
            assert_eq!(got, want, "{lat}");
        }
        for y in [CELLS_HALF + 1, -CELLS_HALF - 1, 1 << 30] {
            assert_eq!(lat_of_cell(y).to_bits(), lat_from_y(y as f64 * CELL).to_bits());
        }
    }

    // cell_y's guess: within a thousandth of EDGE of y_from_lat's row, and cell_y the
    // formula's row, for every seventh 1e-7 of a degree inside the map (243 million
    // latitudes, as the build's are: ~5 s on 4 cores).
    #[test]
    fn guess_as_y_from_lat() {
        use rayon::prelude::*;
        let n: i64 = 850_600_000;
        let (worst, bad) = (0..=2 * n / 7)
            .into_par_iter()
            .map(|j| {
                let lat = (7 * j - n) as f64 / 1e7;
                let want = y_from_lat(lat) / CELL;
                ((cells().guess_y(lat).unwrap() - want).abs(), (cell_y(lat) != jsmath::round(want) as i64) as usize)
            })
            .reduce(|| (0.0, 0), |a, b| (a.0.max(b.0), a.1 + b.1));
        assert_eq!(bad, 0);
        assert!(worst < 2e-5, "{worst}");
    }

    // js/shared/measure.js geometryArea, to the bit (test/goblin-lakes.test.mjs: the same).
    #[test]
    fn areas_as_the_js() {
        let outer = vec![[-80.5411, 43.4512], [-80.5302, 43.4498], [-80.5287, 43.4583], [-80.5399, 43.4601], [-80.5411, 43.4512]];
        let hole = vec![[-80.536, 43.453], [-80.533, 43.453], [-80.533, 43.456], [-80.536, 43.453]];
        let lake = vec![outer, hole];
        let other = vec![vec![[-80.6, 43.6], [-80.59, 43.6], [-80.59, 43.61], [-80.6, 43.6]]];
        assert_eq!(geometry_area(&Geom::Polygon(lake.clone())), 841854.8193471681);
        assert_eq!(geometry_area(&Geom::MultiPolygon(vec![lake, other])), 1289513.1804895035);
        assert_eq!(crate::codec::area_code(841854.8193471681), 315);
        assert_eq!(geometry_area(&Geom::LineString(vec![[0.0, 0.0], [1.0, 1.0]])), 0.0);
    }
}
