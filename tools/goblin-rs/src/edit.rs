// SPDX-License-Identifier: AGPL-3.0-only
// goblin-rs edit SIDECAR OUT EDIT: a sidecar as it would be had one thing in OSM been
// edited (#432), for tools/goblin/churn.sh: what a build of it changes that a build of
// SIDECAR didn't have is what one edit costs.
//
// EDIT is one of EDITS, of a thing it picks (the same one each time), or its #2nd, #3rd…
// pick ("rename-place#2"), or a thing named ("rename-place:n123").
//
// OUT's tiles are SIDECAR's own files (hard links) but those the edit touches. Not made
// again, so not tested: what the build before the sidecar does (its tiles of the GOB, a
// moved node's own feature), and the GOB's street crossings.

use crate::codec::Rec;
use crate::geometry::{bbox_of, cell, from_cell, label_point, Geom, Pt};
use rayon::prelude::*;
use rustc_hash::FxHashSet;
use std::path::Path;
use std::sync::Mutex;

/// Each edit, and what it does.
const EDITS: [(&str, &str); 17] = [
    ("same", "nothing: the tile written again (nothing may change)"),
    ("rename-place", "a café or restaurant renamed"),
    ("retag-place", "a café made a restaurant, or the other way"),
    ("move-place", "a café or restaurant moved ~10 m"),
    ("delete-place", "a café or restaurant deleted"),
    ("add-place", "a café added"),
    ("rename-street", "a street's way renamed"),
    ("retag-street", "a street's way given a surface it didn't have"),
    ("move-street", "a street's point moved ~5 m, in all that share it"),
    ("retag-building", "a building's building=* changed"),
    ("add-building", "a building added"),
    ("delete-building", "a building deleted"),
    ("rename-route", "a bus route renamed"),
    // (What a whole build numbers, ranks or lists: an edit here may move more than itself.)
    ("add-town", "a hamlet added, where a café or restaurant is"),
    ("new-kind", "a place added, of a kind nothing else has"),
    ("move-boundary", "a point of a municipality's boundary moved ~5 m, in all that share it"),
    ("drop-tile", "the tile with the fewest features gone (an empty one, if there is)"),
];

fn tag<'a>(r: &'a Rec, k: &str) -> Option<&'a str> {
    r.tags.iter().find(|t| t.0 == k).map(|t| t.1.as_str())
}
fn set(r: &mut Rec, k: &str, v: &str) {
    match r.tags.iter_mut().find(|t| t.0 == k) {
        Some(t) => t.1 = v.into(),
        None => r.tags.push((k.into(), v.into())),
    }
}
fn a_place(r: &Rec) -> bool {
    r.t == 0 && r.pa.is_none() && r.p.is_some() && tag(r, "name").is_some() && matches!(tag(r, "amenity"), Some("cafe" | "restaurant"))
}
fn a_street(r: &Rec) -> bool {
    r.t == 1 && tag(r, "name").is_some() && matches!(tag(r, "highway"), Some("residential" | "tertiary" | "secondary")) && matches!(r.g, Some(Geom::LineString(_)))
}
fn a_building(r: &Rec) -> bool {
    r.t == 1 && r.pa.is_none() && tag(r, "building").is_some() && tag(r, "name").is_none() && matches!(r.g, Some(Geom::Polygon(_)))
}
/// A street's middle point that's no junction (nor beside its ends).
fn a_bend(r: &Rec) -> Option<Pt> {
    let Some(Geom::LineString(l)) = &r.g else { return None };
    let at = |i: usize| r.j.as_ref().is_some_and(|j| j.iter().any(|x| x.0 as usize == i));
    (2..l.len().saturating_sub(2)).find(|&i| !at(i)).map(|i| l[i])
}
/// A boundary's first ring's middle point.
fn a_corner(r: &Rec) -> Option<Pt> {
    let ring = match &r.g {
        Some(Geom::Polygon(p)) => p.first()?,
        Some(Geom::MultiPolygon(ps)) => ps.first()?.first()?,
        _ => return None,
    };
    ring.get(ring.len() / 2).copied()
}
/// Whether an edit can be of this thing.
fn fits(edit: &str, r: &Rec) -> bool {
    match edit {
        "same" | "rename-place" | "move-place" | "delete-place" | "add-place" | "retag-place" | "add-town" | "new-kind" => a_place(r),
        "move-boundary" => r.t == 2 && tag(r, "boundary") == Some("administrative") && tag(r, "admin_level") == Some("8") && a_corner(r).is_some(),
        "rename-street" => a_street(r),
        "retag-street" => a_street(r) && tag(r, "surface").is_none(),
        "move-street" => a_street(r) && a_bend(r).is_some(),
        "rename-route" => r.t == 2 && tag(r, "route") == Some("bus") && tag(r, "name").is_some(),
        _ => a_building(r),
    }
}

/// Every point of a shape, to change.
fn points_mut(g: &mut Geom, f: &mut dyn FnMut(&mut Pt)) {
    match g {
        Geom::Point(p) => f(p),
        Geom::MultiPoint(l) | Geom::LineString(l) => l.iter_mut().for_each(f),
        Geom::MultiLineString(ls) | Geom::Polygon(ls) => ls.iter_mut().flatten().for_each(f),
        Geom::MultiPolygon(ps) => ps.iter_mut().flatten().flatten().for_each(f),
        Geom::GeometryCollection(gs) => gs.iter_mut().for_each(|g| points_mut(g, f)),
    }
}
fn shifted(p: Pt, by: (i64, i64)) -> Pt {
    let (x, y) = cell(&p);
    from_cell(x + by.0, y + by.1)
}

/// The point at `from` moved, if the record's shape has it: with its box and label point,
/// where they're the shape's own.
fn move_point(r: &mut Rec, from: (i64, i64), by: (i64, i64)) -> bool {
    let Some(g) = r.g.as_mut() else { return false };
    let mut hit = false;
    let old = g.clone();
    points_mut(g, &mut |p| {
        if cell(p) == from {
            *p = shifted(*p, by);
            hit = true;
        }
    });
    if hit {
        let g = r.g.as_ref().unwrap();
        let moved = shifted(from_cell(from.0, from.1), by);
        r.b = r.b.map(|b| if b == bbox_of(&old) { bbox_of(g) } else { [b[0].min(moved[0]), b[1].min(moved[1]), b[2].max(moved[0]), b[3].max(moved[1])] });
        r.p = r.p.map(|p| if p == label_point(&old) { label_point(g) } else if cell(&p) == from { moved } else { p });
        // (A squared ring's numbers say its corners: no longer.)
        r.sq = None;
    }
    hit
}

const NEW_ID: i64 = 90_000_000_000; // (above any of OSM's.)

/// The picked thing edited in its tile's records.
fn apply(edit: &str, records: &mut Vec<Rec>, i: usize) {
    match edit {
        "same" => {}
        "rename-place" | "rename-street" | "rename-route" => {
            let name = format!("{} Quokka", tag(&records[i], "name").unwrap());
            set(&mut records[i], "name", &name);
        }
        "retag-place" => {
            let v = if tag(&records[i], "amenity") == Some("cafe") { "restaurant" } else { "cafe" };
            set(&mut records[i], "amenity", v);
        }
        "move-place" => {
            let r = &mut records[i];
            let p = shifted(r.p.unwrap(), (17, 5));
            r.p = Some(p);
            r.b = r.b.map(|_| [p[0], p[1], p[0], p[1]]);
            if let Some(Geom::Point(q)) = &mut r.g {
                *q = p;
            }
        }
        "add-place" | "add-town" | "new-kind" => {
            let mut r = records[i].clone();
            r.id = NEW_ID;
            let (k, v, name) = match edit {
                "add-town" => ("place", "hamlet", "Quokkaville"),
                "new-kind" => ("amenity", "aquokka_sanctuary", "Quokka Sanctuary"),
                _ => ("amenity", "cafe", "Quokka Coffee"),
            };
            r.tags = vec![(k.into(), v.into()), ("name".into(), name.into())];
            records.insert(i + 1, r);
            apply("move-place", records, i + 1);
        }
        "retag-street" => set(&mut records[i], "surface", "paving_stones"),
        "retag-building" => {
            let v = if tag(&records[i], "building") == Some("house") { "yes" } else { "house" };
            set(&mut records[i], "building", v);
        }
        "add-building" => {
            // (A copy of the picked one beside it, on the grid, not squared.)
            let mut r = records[i].clone();
            r.id = NEW_ID;
            r.tags = vec![("building".into(), "yes".into())];
            (r.sq, r.j) = (None, None);
            points_mut(r.g.as_mut().unwrap(), &mut |p| *p = shifted(*p, (40, 0)));
            let g = r.g.as_ref().unwrap();
            (r.b, r.p) = (r.b.map(|_| bbox_of(g)), r.p.map(|_| label_point(g)));
            records.insert(i + 1, r);
        }
        "delete-place" | "delete-building" => {
            records.remove(i);
        }
        e => panic!("edit: {e}?"),
    }
}

fn save(path: &str, records: &[Rec]) {
    let mut out = crate::recbin::MAGIC.to_vec();
    crate::recbin::uv(&mut out, records.len() as u64);
    records.iter().for_each(|r| crate::recbin::write(&mut out, r));
    // (A new file: never through a link to the other sidecar's.)
    let _ = std::fs::remove_file(path);
    std::fs::write(path, zstd::encode_all(&out[..], 3).unwrap()).unwrap_or_else(|e| panic!("{path}: {e}"));
}

fn link(from: &str, to: &str) {
    if std::fs::hard_link(from, to).is_err() {
        std::fs::copy(from, to).unwrap_or_else(|e| panic!("{from}: {e}"));
    }
}

/// The sidecar without its tile of the fewest features (the deepest of them).
fn drop_tile(src: &str, out: &str, ext: &str, mut index: serde_json::Value) {
    std::fs::create_dir_all(format!("{out}/tiles")).unwrap();
    let tiles = index["tiles"].as_array_mut().unwrap();
    let n = |t: &serde_json::Value, k: &str| t[k].as_u64().unwrap_or(0);
    let i = (0..tiles.len()).min_by_key(|&i| (n(&tiles[i], "features"), std::cmp::Reverse(n(&tiles[i], "zoom")))).unwrap_or_else(|| fail("no tiles"));
    let gone = tiles.remove(i);
    for t in tiles.iter() {
        let f = format!("tiles/{}.{ext}", t["tip"]);
        let _ = std::fs::remove_file(format!("{out}/{f}"));
        link(&format!("{src}/{f}"), &format!("{out}/{f}"));
    }
    std::fs::write(format!("{out}/index.json"), index.to_string()).unwrap();
    println!("drop-tile: tile {} (zoom {}, {} features)", gone["tip"], gone["zoom"], gone["features"]);
}

fn fail(m: &str) -> ! {
    eprintln!("edit: {m}");
    std::process::exit(2);
}

pub fn run(src: &str, out: &str, what: &str) {
    let (edit, id) = what.split_once(':').map_or((what, None), |(e, id)| (e, Some(id)));
    let (edit, nth) = edit.split_once('#').map_or((edit, 1), |(e, n)| (e, n.parse::<usize>().ok().filter(|n| *n > 0).unwrap_or_else(|| fail(&format!("{what}: #1 or more")))));
    if !EDITS.iter().any(|e| e.0 == edit) {
        fail(&format!("no {edit}: one of\n{}", EDITS.map(|(e, d)| format!("  {e:16} {d}")).join("\n")));
    }
    let id: Option<(u8, i64)> = id.map(|s| {
        let t = s.chars().next().and_then(|c| "nwr".find(c));
        match (t, s.get(1..).and_then(|n| n.parse().ok())) {
            (Some(t), Some(n)) => (t as u8, n),
            _ => fail(&format!("{s}: not n123, w123 or r123")),
        }
    });
    let index: serde_json::Value = serde_json::from_slice(&std::fs::read(format!("{src}/index.json")).unwrap_or_else(|e| fail(&format!("{src}/index.json: {e}")))).unwrap();
    let ext = index["tileExt"].as_str().unwrap_or("json.zst");
    if !ext.starts_with("rec.zst") {
        fail(&format!("{src}: a sidecar of {ext} tiles, not rec.zst"));
    }
    let tips: Vec<String> = index["tiles"].as_array().unwrap().iter().map(|t| t["tip"].to_string()).collect();

    if edit == "drop-tile" {
        return drop_tile(src, out, ext, index.clone());
    }

    // The thing: of all it could be, the first by its ID's hash (or the nth).
    let mut found: Vec<(u64, u8, i64, usize)> = tips
        .par_iter()
        .enumerate()
        .flat_map_iter(|(k, tip)| {
            let of = |r: &Rec| fits(edit, r) && id.is_none_or(|(t, n)| (r.t, r.id) == (t, n));
            crate::themed::raw_records(src, ext, tip).iter().filter(|r| of(r)).map(|r| (xxhash_rust::xxh3::xxh3_64(&r.id.to_le_bytes()), r.t, r.id, k)).collect::<Vec<_>>()
        })
        .collect();
    found.sort_unstable();
    found.dedup_by_key(|f| (f.1, f.2)); // (One in several tiles: once.)
    let Some(&(_, t, n, home)) = found.get(nth - 1) else { fail(&format!("{what}: nothing here for it ({} would do)", found.len())) };
    let picked = |r: &Rec| (r.t, r.id) == (t, n);

    std::fs::create_dir_all(format!("{out}/tiles")).unwrap();
    // (Its home tile's as it is now, to say what it was, and for a street's point.)
    let was = crate::themed::raw_records(src, ext, &tips[home]).into_iter().find(|r| picked(r)).unwrap();
    let bend = matches!(edit, "move-street" | "move-boundary").then(|| cell(&a_bend(&was).or_else(|| a_corner(&was)).unwrap()));
    let near = bend.map(|c| from_cell(c.0, c.1));
    let touched = Mutex::new((FxHashSet::default(), 0usize));
    tips.par_iter().for_each(|tip| {
        let (from, to) = (format!("{src}/tiles/{tip}.{ext}"), format!("{out}/tiles/{tip}.{ext}"));
        let mut records = crate::themed::raw_records(src, ext, tip);
        let mut n = 0;
        if let (Some(c), Some(p)) = (bend, near) {
            for r in &mut records {
                let over = r.b.is_none_or(|b| b[0] <= p[0] + 1e-4 && p[0] <= b[2] + 1e-4 && b[1] <= p[1] + 1e-4 && p[1] <= b[3] + 1e-4);
                n += (over && move_point(r, c, (7, 5))) as usize;
            }
        } else if let Some(i) = records.iter().position(picked) {
            apply(edit, &mut records, i);
            n = 1;
        }
        if n > 0 {
            save(&to, &records);
            let mut t = touched.lock().unwrap();
            t.0.insert(tip.clone());
            t.1 += n;
        } else {
            let _ = std::fs::remove_file(&to);
            link(&from, &to);
        }
    });
    for f in std::fs::read_dir(src).unwrap().map(|f| f.unwrap()) {
        // (Not simplified.bin: themed's, of these tiles.)
        let name = f.file_name().into_string().unwrap();
        if name.ends_with(".json") {
            std::fs::copy(f.path(), Path::new(out).join(&name)).unwrap();
        }
    }
    let t = touched.into_inner().unwrap();
    let name = tag(&was, "name").or(tag(&was, "building")).unwrap_or("");
    println!("{what}: {}{} ({name}), {} record{} in {} tile{} of the sidecar", ["n", "w", "r"][was.t as usize], was.id, t.1, if t.1 == 1 { "" } else { "s" }, t.0.len(), if t.0.len() == 1 { "" } else { "s" });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn way(pts: &[(i64, i64)]) -> Rec {
        let l: Vec<Pt> = pts.iter().map(|&(x, y)| from_cell(x, y)).collect();
        let g = Geom::LineString(l);
        let tags = vec![("highway".to_string(), "residential".to_string()), ("name".to_string(), "A".to_string())];
        Rec { t: 1, id: 5, tags, p: Some(label_point(&g)), b: Some(bbox_of(&g)), tl: 0, pt: None, wz: None, ca: None, cl: None, g: Some(g), o: None, m: None, sq: None, pa: None, j: Some(vec![(2, 9)]) }
    }

    #[test]
    fn a_streets_point_moves_where_it_isnt_a_junction() {
        let mut r = way(&[(0, 0), (10, 0), (20, 0), (30, 0), (40, 0), (50, 0)]);
        let c = cell(&a_bend(&r).unwrap());
        assert_eq!(c, (30, 0)); // (20, 0 is a junction)
        assert!(move_point(&mut r, c, (0, 5)));
        assert_eq!(r.b.unwrap(), bbox_of(r.g.as_ref().unwrap()));
        assert!(!move_point(&mut r, c, (0, 5)));
    }

    #[test]
    fn records_written_again_are_the_same() {
        let mut r = vec![way(&[(0, 0), (10, 3), (20, 0)])];
        apply("same", &mut r, 0);
        let bytes = |r: &[Rec]| { let mut b = crate::recbin::MAGIC.to_vec(); crate::recbin::uv(&mut b, r.len() as u64); r.iter().for_each(|r| crate::recbin::write(&mut b, r)); b };
        assert_eq!(bytes(&crate::recbin::decode(&bytes(&r))), bytes(&r));
    }
}
