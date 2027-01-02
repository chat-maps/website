// How many of a PBF's nodes have another's place (#1585): at 1e-7 degrees, as nodes.rs tells
// nodes apart, and rounded to an eighth of a cell, as a tighter store would keep them.
//   collide PBF
use osmpbf::{Element, ElementReader};

fn main() {
    let p = std::env::args().nth(1).unwrap();
    let cell_lon = 64.0 * 360.0 / 4294967296.0;
    let cell_lat = cell_lon * (45f64).to_radians().cos();
    let (mut fine, mut coarse) = (Vec::new(), Vec::new());
    ElementReader::from_path(&p).unwrap().for_each(|e| {
        if let Element::DenseNode(n) = e {
            fine.push((n.decimicro_lat() as u32 as u64) << 32 | n.decimicro_lon() as u32 as u64);
            let q = |v: f64, s: f64| (v / s / 8.0 * 8.0).round() as i64 as u32 as u64;
            coarse.push(q(n.lat(), cell_lat / 8.0) << 32 | q(n.lon(), cell_lon / 8.0));
        }
    }).unwrap();
    let extra = |v: &mut Vec<u64>| { v.sort_unstable(); let n = v.len(); v.dedup(); n - v.len() };
    let n = fine.len();
    let (f, c) = (extra(&mut fine), extra(&mut coarse));
    println!("{n} nodes; with another's place: at 1e-7 deg {f} ({:.3}%), at 1/8 cell {c} ({:.3}%), {} more", f as f64 * 100.0 / n as f64, c as f64 * 100.0 / n as f64, c - f);
}
