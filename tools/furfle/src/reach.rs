// SPDX-License-Identifier: AGPL-3.0-only
//! Whether a shape reaches a box (js/goblin/reach.js): a point of it in the box, a line of it
//! across the box, or the box inside one of its areas. And a place's boxes: its outline's parts'.
use furfle_sql::{geometry::Pt, shapes::Shape, tiledec::{Geom, LINESTRING, POLYGON}};

pub type Box4 = [f64; 4];
pub const NONE: Box4 = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];

pub fn meet(a: &Box4, b: &Box4) -> bool {
    a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
}
pub fn union(a: Box4, b: &Box4) -> Box4 {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
}
/// A box widened by `metres` on every side.
pub fn widened([w, s, e, n]: Box4, metres: f64) -> Box4 {
    let lat = metres / 111195.0;
    let lon = metres / (111195.0 * (s.abs().max(n.abs()) * std::f64::consts::PI / 180.0).cos().max(0.01));
    [w - lon, s - lat, e + lon, n + lat]
}
fn crosses(a: &Pt, b: &Pt, [w, s, e, n]: &Box4) -> bool {
    let (dx, dy, mut from, mut to) = (b[0] - a[0], b[1] - a[1], 0.0f64, 1.0f64);
    for (p, q) in [(-dx, a[0] - w), (dx, e - a[0]), (-dy, a[1] - s), (dy, n - a[1])] {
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
fn along(l: &[Pt], b: &Box4) -> bool {
    l.iter().any(|p| p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]) || l.windows(2).any(|w| crosses(&w[0], &w[1], b))
}
fn inside([x, y]: Pt, rings: &[Vec<Pt>]) -> bool {
    rings.iter().flat_map(|r| (0..r.len()).map(move |i| (r[i], r[if i == 0 { r.len() - 1 } else { i - 1 }]))).fold(false, |odd, (i, j)| {
        odd ^ ((i[1] > y) != (j[1] > y) && x < (j[0] - i[0]) * (y - i[1]) / (j[1] - i[1]) + i[0])
    })
}
pub fn reaches(g: &Geom, b: &Box4) -> bool {
    let area = |rings: &[Vec<Pt>]| rings.iter().any(|r| along(r, b)) || inside([(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0], rings);
    match g {
        Geom::Point(p) => along(&[*p], b),
        Geom::Line(LINESTRING, l) => along(l, b),
        Geom::Line(_, l) => l.iter().any(|p| along(&[*p], b)),
        Geom::Lines(POLYGON, rings) => area(rings),
        Geom::Lines(_, ls) => ls.iter().any(|l| along(l, b)),
        Geom::Polygons(ps) => ps.iter().any(|p| area(p)),
        Geom::Collection(gs) => gs.iter().any(|g| reaches(g, b)),
    }
}

pub fn polygons(g: &Shape) -> Vec<&Vec<Vec<Pt>>> {
    match g {
        Shape::Polygon(p) => vec![p],
        Shape::Polygons(ps) => ps.iter().collect(),
        Shape::Many(gs) => gs.iter().flat_map(polygons).collect(),
        _ => Vec::new(),
    }
}
/// An outline's parts' boxes, those that overlap made one, till none do: the islands of an arctic
/// archipelago one box, Alaska's Aleutians either side of 180° two.
pub fn part_boxes(g: &Shape) -> Vec<Box4> {
    let mut boxes: Vec<Box4> = polygons(g).iter().filter_map(|p| p.first()).map(|r| r.iter().fold(NONE, |b, p| union(b, &[p[0], p[1], p[0], p[1]]))).collect();
    loop {
        let mut out: Vec<Box4> = Vec::new();
        for b in &boxes {
            match out.iter_mut().find(|o| meet(o, b)) {
                Some(o) => *o = union(*o, b),
                None => out.push(*b),
            }
        }
        let same = out.len() == boxes.len();
        boxes = out;
        if same {
            break;
        }
    }
    boxes.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    boxes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x: f64, y: f64, r: f64) -> Vec<Pt> {
        vec![[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r], [x - r, y - r]]
    }
    #[test]
    fn a_shape_reaches_a_box_in_it_or_across_it_not_in_its_hole() {
        let g = Geom::Polygons(vec![vec![square(0.0, 0.0, 10.0), square(0.0, 0.0, 5.0)]]);
        assert!(reaches(&g, &[6.0, 6.0, 7.0, 7.0])); // all inside it
        assert!(reaches(&g, &[-20.0, 1.0, 20.0, 2.0])); // across it, no corner in the box
        assert!(!reaches(&g, &[-1.0, -1.0, 1.0, 1.0])); // in its hole
        assert!(!reaches(&g, &[11.0, 0.0, 12.0, 1.0]));
        let l = Geom::Line(LINESTRING, vec![[0.0, 0.0], [10.0, 10.0]]);
        assert!(reaches(&l, &[4.0, 4.5, 5.0, 5.5]) && !reaches(&l, &[4.0, 6.0, 5.0, 7.0]));
        // (Points alone: no line between them.)
        assert!(!reaches(&Geom::Line(LINESTRING + 1, vec![[0.0, 0.0], [10.0, 10.0]]), &[4.0, 4.5, 5.0, 5.5]));
    }
    #[test]
    fn parts_whose_boxes_overlap_are_one_box() {
        let g = Shape::Polygons(vec![vec![square(50.0, 0.0, 1.0)], vec![square(0.0, 0.0, 2.0)], vec![square(6.0, 0.0, 2.0)], vec![square(3.0, 0.0, 1.5)]]);
        assert_eq!(part_boxes(&g), [[-2.0, -2.0, 8.0, 2.0], [49.0, -1.0, 51.0, 1.0]]);
    }
}
