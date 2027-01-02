// Nodes grouped by tile (#1585), on Ontario: what the store takes, how big a map from id to tile
// is, and how often a way's nodes are in the tile it's bucketed in.
//   tiles PBF
// Places are Web Mercator (EPSG:3857) in eighths of a cell: 2^29 a side of the world. A tile at
// zoom z is 2^(29-z) of them a side. A store's block: up to 4096 nodes of one tile, in id order;
// id gaps and coordinates packed as sizes.rs's pfor does.
use osmpbf::{BlobDecode, BlobReader, Element};
use rayon::prelude::*;

const UNITS: f64 = (1u64 << 29) as f64;
const PER: usize = 4096;

fn bits(v: u64) -> u64 { 64 - v.leading_zeros() as u64 }
fn zz(v: i64) -> u64 { ((v << 1) ^ (v >> 63)) as u64 }
fn pfor(vs: &[u64]) -> u64 {
    (0..=32).map(|w| vs.iter().map(|&v| if bits(v) <= w { w } else { w + 18 + (bits(v) - w) }).sum::<u64>() + 6).min().unwrap_or(0)
}
fn xy(lat: f64, lon: f64) -> (u32, u32) {
    let x = (lon + 180.0) / 360.0 * UNITS;
    let r = lat.to_radians();
    let y = (1.0 - (r.tan() + 1.0 / r.cos()).ln() / std::f64::consts::PI) / 2.0 * UNITS;
    (x.clamp(0.0, UNITS - 1.0) as u32, y.clamp(0.0, UNITS - 1.0) as u32)
}

/// Bits for a block's nodes: (ids, coordinates as offsets in the tile, coordinates as deltas).
fn block(c: &[(i64, u32, u32)], z: u32) -> (u64, u64, u64) {
    let gaps: Vec<u64> = c.windows(2).map(|w| (w[1].0 - w[0].0 - 1) as u64).collect();
    let m = (1u32 << (29 - z)) - 1;
    let (ox, oy): (Vec<u64>, Vec<u64>) = c.iter().map(|&(_, x, y)| ((x & m) as u64, (y & m) as u64)).unzip();
    let (dx, dy): (Vec<u64>, Vec<u64>) = c.windows(2).map(|w| (zz(w[1].1 as i64 - w[0].1 as i64), zz(w[1].2 as i64 - w[0].2 as i64))).unzip();
    (pfor(&gaps) + 64, pfor(&ox) + pfor(&oy), pfor(&dx) + pfor(&dy) + 58)
}

fn main() {
    let p = std::env::args().nth(1).unwrap();
    let mut nodes: Vec<(i64, u32, u32)> = BlobReader::from_path(&p).unwrap().par_bridge().flat_map_iter(|b| {
        let mut v = Vec::new();
        if let BlobDecode::OsmData(d) = b.unwrap().decode().unwrap() {
            for e in d.elements() {
                if let Element::DenseNode(n) = e {
                    let (x, y) = xy(n.lat(), n.lon());
                    v.push((n.id(), x, y));
                }
            }
        }
        v
    }).collect();
    nodes.par_sort_unstable_by_key(|n| n.0);
    let n = nodes.len() as f64;
    let ids: Vec<i64> = nodes.iter().map(|n| n.0).collect();
    let ways: Vec<Vec<i64>> = BlobReader::from_path(&p).unwrap().par_bridge().flat_map_iter(|b| {
        let mut v = Vec::new();
        if let BlobDecode::OsmData(d) = b.unwrap().decode().unwrap() {
            for e in d.elements() {
                if let Element::Way(w) = e { v.push(w.refs().collect::<Vec<_>>()) }
            }
        }
        v
    }).collect();
    let refs: usize = ways.iter().map(|w| w.len()).sum();
    // Each way's nodes, as places in nodes.
    let at: Vec<Vec<u32>> = ways.par_iter().map(|w| w.iter().map(|id| ids.binary_search(id).unwrap() as u32).collect()).collect();
    drop(ways);
    println!("{} nodes, {} ways, {refs} refs", nodes.len(), at.len());

    // As now: blocks in id order, not by tile.
    let (i, _, d) = nodes.par_chunks(PER).map(|c| block(c, 0)).reduce(|| (0, 0, 0), |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2));
    println!("by id, no tiles: {:.2} B a node (ids {:.2}, coordinates {:.2})", (i + d) as f64 / 8.0 / n, i as f64 / 8.0 / n, d as f64 / 8.0 / n);

    for z in [10u32, 12, 14] {
        let s = 29 - z;
        let tile = |&(_, x, y): &(i64, u32, u32)| (x >> s) as u64 * (1 << z) + (y >> s) as u64;
        let tiles: Vec<u64> = nodes.iter().map(tile).collect();
        let mut by: Vec<(u64, i64, u32, u32)> = nodes.iter().zip(&tiles).map(|(n, &t)| (t, n.0, n.1, n.2)).collect();
        by.par_sort_unstable();
        let mut groups: Vec<&[(u64, i64, u32, u32)]> = Vec::new();
        let mut start = 0;
        for k in 1..=by.len() {
            if k == by.len() || by[k].0 != by[start].0 { groups.push(&by[start..k]); start = k; }
        }
        let (i, o, d) = groups.par_iter().flat_map_iter(|g| g.chunks(PER)).map(|c| {
            let c: Vec<(i64, u32, u32)> = c.iter().map(|&(_, id, x, y)| (id, x, y)).collect();
            block(&c, z)
        }).reduce(|| (0, 0, 0), |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2));
        let runs = 1 + tiles.windows(2).filter(|w| w[0] != w[1]).count();
        // A way's bucket: its first node's tile. Last tile: each lookup's guess is the tile of the one before.
        let (mut last_hit, mut outside, mut ways_out) = (0u64, 0u64, 0u64);
        for w in &at {
            let t: Vec<u64> = w.iter().map(|&k| tiles[k as usize]).collect();
            last_hit += t.windows(2).filter(|p| p[0] == p[1]).count() as u64;
            let o = t.iter().filter(|&&x| x != t[0]).count() as u64;
            outside += o;
            ways_out += (o > 0) as u64;
        }
        let firsts = at.len() as u64;
        println!("z{z}: {} tiles with nodes, {:.0} nodes each", groups.len(), n / groups.len() as f64);
        println!("  store: ids {:.2} B a node; coordinates as offsets in the tile {:.2}, as deltas {:.2}; best total {:.2}", i as f64 / 8.0 / n, o as f64 / 8.0 / n, d as f64 / 8.0 / n, (i + o.min(d)) as f64 / 8.0 / n);
        println!("  id to tile: {runs} runs ({:.1} per 1000 nodes)", runs as f64 * 1000.0 / n);
        println!("  last tile: right for {:.2}% of a way's nodes after its first (its first: the last way's, not counted)", last_hit as f64 * 100.0 / (refs as u64 - firsts) as f64);
        println!("  bucketed by its first node: {:.2}% of refs outside it, {:.2}% of ways with any", outside as f64 * 100.0 / refs as f64, ways_out as f64 * 100.0 / at.len() as f64);
    }
}
