// What the node store would take encoded more tightly (#1585): pbf-spike's blocks of BLOCK nodes
// (default 4096), each part of a node bit-packed at one width for its whole block (the widest
// of its block's), against pbf-spike's varints. Coordinates at 1e-7 degrees, as the PBF has them,
// and rounded as the build keeps them: to an eighth of a cell (square.rs), and to a cell.
//   sizes PBF
use osmpbf::{BlobDecode, BlobReader, Element};
use rayon::prelude::*;

fn bits(v: u64) -> u64 { 64 - v.leading_zeros() as u64 }
fn zz(v: i64) -> u64 { ((v << 1) ^ (v >> 63)) as u64 }
fn varint(v: u64) -> u64 { (bits(v).max(1) + 6) / 7 }
/// Bits for values packed at the best width for them, those wider as exceptions: each its place
/// in the block (12 bits) and its bits beyond the width (6 bits say how many), as PFor does.
fn pfor(vs: &[u64]) -> u64 {
    (0..=32).map(|w| vs.iter().map(|&v| if bits(v) <= w { w } else { w + 18 + (bits(v) - w) }).sum::<u64>() + 6).min().unwrap_or(0)
}
/// Elias gamma's bits for v + 1: a bit-level code, near what an entropy coder gets for small values.
fn gamma(v: u64) -> u64 { 2 * bits(v + 1) - 1 }

fn main() {
    let p = std::env::args().nth(1).unwrap();
    let per: usize = std::env::var("BLOCK").ok().and_then(|v| v.parse().ok()).unwrap_or(4096);
    // (A cell: 64 units of 2^32 a turn. Its height in degrees of latitude near 45°, Ontario's.)
    let cell_lon = 64.0 * 360.0 / 4294967296.0;
    let cell_lat = cell_lon * (45f64).to_radians().cos();
    let qs = [("1e-7 deg", 1e-7, 1e-7), ("1/8 cell", cell_lat / 8.0, cell_lon / 8.0), ("a cell", cell_lat, cell_lon)];
    let sums = BlobReader::from_path(&p).unwrap().par_bridge().map(|b| {
        let mut s = vec![0u64; 3 + qs.len() * 4];
        let BlobDecode::OsmData(d) = b.unwrap().decode().unwrap() else { return s };
        let mut ns = Vec::new();
        for e in d.elements() {
            if let Element::DenseNode(n) = e { ns.push((n.id(), n.lat(), n.lon())) }
        }
        for c in ns.chunks(per) {
            s[0] += c.len() as u64;
            let gaps: Vec<u64> = c.windows(2).map(|w| (w[1].0 - w[0].0) as u64).collect();
            s[1] += gaps.iter().map(|&g| varint(g)).sum::<u64>() * 8;
            s[2] += pfor(&gaps.iter().map(|&g| g - 1).collect::<Vec<_>>()) + 64;
            for (k, &(_, ql, qo)) in qs.iter().enumerate() {
                let q: Vec<(i64, i64)> = c.iter().map(|&(_, a, o)| ((a / ql).round() as i64, (o / qo).round() as i64)).collect();
                let ds: Vec<(u64, u64)> = q.windows(2).map(|w| (zz(w[1].0 - w[0].0), zz(w[1].1 - w[0].1))).collect();
                s[3 + k * 2] += ds.iter().map(|&(a, o)| varint(a) + varint(o)).sum::<u64>() * 8;
                let (wa, wo) = ds.iter().fold((0, 0), |(x, y), &(a, o)| (x.max(bits(a)), y.max(bits(o))));
                s[4 + k * 2] += (wa + wo) * ds.len() as u64 + 64;
                let (a, o): (Vec<u64>, Vec<u64>) = ds.iter().copied().unzip();
                s[3 + qs.len() * 2 + k * 2] += pfor(&a) + pfor(&o);
                s[4 + qs.len() * 2 + k * 2] += ds.iter().map(|&(a, o)| gamma(a) + gamma(o)).sum::<u64>();
            }
        }
        s
    }).reduce(|| vec![0u64; 3 + qs.len() * 4], |a, b| a.iter().zip(&b).map(|(x, y)| x + y).collect());
    let n = sums[0] as f64;
    let b = |bits: u64| bits as f64 / 8.0 / n;
    println!("{} nodes, in blocks of {per}; bytes a node:", sums[0]);
    println!("  id gaps: varints {:.2}, pfor {:.2}", b(sums[1]), b(sums[2]));
    for (k, (name, _, _)) in qs.iter().enumerate() {
        println!("  lat+lon at {name}: varints {:.2}, packed {:.2}, pfor {:.2}, gamma {:.2}", b(sums[3 + k * 2]), b(sums[4 + k * 2]), b(sums[3 + qs.len() * 2 + k * 2]), b(sums[4 + qs.len() * 2 + k * 2]));
    }
}
