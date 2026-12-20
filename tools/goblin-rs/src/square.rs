// SPDX-License-Identifier: AGPL-3.0-only
// A square ring's corners from its numbers (js/goblin/codec.js squareRing). The
// builder no longer squares rings (#646: buildings as mapped); older packs, and
// the codec's tests, still have square ones.

use crate::geometry::Pt;
use crate::jsmath;
use std::f64::consts::PI;

pub const METRES: f64 = 111195.0;
pub const STEP: f64 = 0.5;
/// Version 9's square rings' first corners: 1e-6° (before, 1e-5°).
pub const FINE: f64 = 1e6;

/// A square ring's corners, closed: from its first corner (in 1/unit degrees), its angle and its walls' numbers.
pub fn square_ring(x0: i64, y0: i64, angle: i64, d: &[i64], unit: f64) -> Vec<Pt> {
    let (mut h, mut v) = (vec![0i64], vec![0i64]);
    for (i, &x) in d.iter().enumerate() {
        let a = if i % 2 == 1 { &mut v } else { &mut h };
        a.push(a[a.len() - 1] + x);
    }
    let m = h.len();
    let t = (angle as f64 * PI) / 180.0;
    let (c, s) = (jsmath::cos(t), jsmath::sin(t));
    let kx = METRES * jsmath::cos(y0 as f64 / unit * PI / 180.0);
    let (lon, lat) = (x0 as f64 / unit, y0 as f64 / unit);
    let mut out: Vec<Pt> = Vec::with_capacity(2 * m + 1);
    let mut corner = |x: f64, y: f64| out.push([lon + (x * c - y * s) / kx, lat + (x * s + y * c) / METRES]);
    for j in 0..m {
        corner(v[j] as f64 * STEP, h[j] as f64 * STEP);
        corner(v[j] as f64 * STEP, h[(j + 1) % m] as f64 * STEP);
    }
    out.push(out[0]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // The trig the reader uses, against V8's (node -p "Math.cos(…)").
    #[test]
    fn trig_as_js() {
        assert_eq!(jsmath::cos(43.47 * PI / 180.0).to_bits(), 0.7257346931760809f64.to_bits());
        assert_eq!(jsmath::sin(30.0 * PI / 180.0).to_bits(), 0.49999999999999994f64.to_bits());
        assert_eq!(jsmath::cos(89.0 * PI / 180.0).to_bits(), 0.017452406437283376f64.to_bits());
    }
}

#[cfg(test)]
mod codec_tests {
    use super::*;
    use crate::codec::{encode, Rec, Ring};
    use crate::geometry::Geom;

    // test/goblin-square.test.mjs has the same numbers: the reader's corners, and the writer's bytes.
    #[test]
    fn corners_as_js() {
        let bits: Vec<String> = square_ring(-8052000, 4347000, 30, &[12, -20], 1e5).iter().flatten().map(|v| format!("{:x}", v.to_bits())).collect();
        assert_eq!(bits, ["c0542147ae147ae1", "4045bc28f5c28f5c", "c05421484a017cec", "4045bc2a7dc2aa58", "c054214a0c1ff6e7", "4045bc29048ece95", "c05421497032f4dc", "4045bc277c8eb399", "c0542147ae147ae1", "4045bc28f5c28f5c"]);
    }

    #[test]
    fn a_square_ring_written_as_js() {
        let ring = square_ring(-8052000, 4347000, 30, &[12, -20], 1e5);
        let shed = vec![[-80.52, 43.47], [-80.51998, 43.47], [-80.51998, 43.47002], [-80.52, 43.47]];
        let r = Rec { t: 1, id: 1, tags: vec![("building".into(), "yes".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(Geom::Polygon(vec![ring, shed])), o: None, m: None, sq: Some(vec![Ring::Square(vec![30, 12, -20]), Ring::Plain]), pa: None, j: None };
        let hex: String = encode(&[&r], false).plain.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "0202086275696c64696e670379657301010002010101010000000512002102000202251e1bbff4d607f0d1920400001827000002000002");
    }

    #[test]
    fn a_fine_ring_written_as_any() {
        let shed = vec![[-80.52, 43.47], [-80.51998, 43.47], [-80.51998, 43.47003], [-80.52, 43.47]];
        let rec = |sq| Rec { t: 1, id: 1, tags: vec![("building".into(), "yes".into())], p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(Geom::Polygon(vec![shed.clone()])), o: None, m: None, sq, pa: None, j: None };
        assert_eq!(encode(&[&rec(Some(vec![Ring::Fine]))], false).plain, encode(&[&rec(None)], false).plain);
    }
}
