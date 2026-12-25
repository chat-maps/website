// SPDX-License-Identifier: AGPL-3.0-only
//! The map's data (js/goblin/index.js): the tiles in a box, what each one's head says may have
//! the tags asked for, and those records, decoded.
use crate::geometry::{self, Pt};
use crate::host::Host;
use crate::tiledec::{self, Geom, Rec, Tile, Val};
use crate::unpack::{unpack, Dicts};
use crate::{jsmath, mercator, Res};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::{value::RawValue, Value};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

const THEMES: usize = 7;
const ROUTES: usize = 6;

/// A tag asked for: a key, and any value, one, or a part of a ;-list (has_tag's *, value, ~part).
#[derive(Clone, PartialEq, Debug)]
pub struct Tag {
    pub key: String,
    pub want: Want,
}
#[derive(Clone, PartialEq, Debug)]
pub enum Want {
    Any,
    Is(String),
    Part(String),
}
impl Tag {
    /// 'key=value', 'key~part', 'key=*' or 'key'.
    pub fn parse(s: &str) -> Tag {
        let (key, want) = match s.find(['=', '~']) {
            None => (s, Want::Any),
            Some(at) if s[at..].starts_with('~') => (&s[..at], Want::Part(s[at + 1..].into())),
            Some(at) => (&s[..at], match &s[at + 1..] {
                "*" => Want::Any,
                v => v.strip_prefix('~').map_or_else(|| Want::Is(v.into()), |p| Want::Part(p.into())),
            }),
        };
        Tag { key: key.into(), want }
    }
    pub fn fits(&self, v: &str) -> bool {
        match &self.want {
            Want::Any => true,
            Want::Is(w) => w == v,
            Want::Part(w) => v.split(';').any(|p| p.trim() == w),
        }
    }
}

#[derive(Deserialize)]
struct Index {
    format: String,
    tiles: Tiles,
    parts: Parts,
    #[serde(default)]
    region: Option<Region>,
}
#[derive(Deserialize)]
struct Tiles {
    pieces: Pieces,
}
#[derive(Deserialize)]
struct Pieces {
    file: String,
    zoom: u32,
    list: Vec<Vec<u64>>,
}
#[derive(Deserialize)]
struct Parts {
    file: String,
}
#[derive(Deserialize)]
struct Region {
    bbox: [f64; 4],
    #[serde(default)]
    tiles: Option<HashSet<u64>>,
    #[serde(default)]
    left: HashSet<String>,
}

// (A string of a head's JSON, borrowed where it has no escapes.)
#[derive(Deserialize, PartialEq, Eq, Hash)]
struct S<'a>(#[serde(borrow)] Cow<'a, str>);
#[derive(Deserialize)]
struct Head<'a> {
    #[serde(borrow)]
    probes: Vec<Probe<'a>>,
    #[serde(borrow, default)]
    big: Option<&'a RawValue>,
}
/// Tags kept, keys whose values it left out, its records' types, their themes, how many.
#[derive(Deserialize)]
struct Probe<'a>(#[serde(borrow)] HashMap<S<'a>, S<'a>>, #[serde(borrow)] Vec<S<'a>>, u32, u64, u64);

/// A huge shape, kept apart from its tile's records: 'g' its shape, 'o' its outline.
pub struct Big {
    kind: u8,
    at: u64,
    len: usize,
}


/// A part of a tile: its size, the box of a block's records, and that of a routes block's points.
#[derive(Clone, Copy, Default)]
struct Part {
    n: u64,
    records: Option<[f64; 4]>,
    points: Option<[f64; 4]>,
}

#[derive(Clone)]
struct TileAt {
    offset: u64,
    head: u64,
    way_names: u64,
    /// Each theme's parts read apart (poi's pieces, another's blocks).
    parts: Vec<Vec<Part>>,
    pieces: bool,
    big: u64,
    bbox: [f64; 4],
}
impl TileAt {
    fn end(&self) -> u64 {
        self.offset + self.head + self.way_names + self.parts.iter().flatten().map(|p| p.n).sum::<u64>()
    }
}

/// A row of pois: a record, and where it's shown.
#[derive(Clone)]
pub struct Row {
    pub tile: Arc<Tile>,
    pub at: usize,
    /// 1e-7 degrees.
    pub x: i32,
    pub y: i32,
    /// Its huge shapes, if any: read apart. (None left in a region's cut that hasn't them.)
    pub huge: Option<Arc<Vec<Big>>>,
}
impl Row {
    pub fn rec(&self) -> &Rec {
        &self.tile.recs[self.at]
    }
    /// Whether its own box meets `b`, and its point is in `p`.
    fn in_box(&self, b: &[f64; 4], p: &[f64; 4]) -> bool {
        let (x, y) = (self.x as f64 / 1e7, self.y as f64 / 1e7);
        x >= p[0] && x <= p[2] && y >= p[1] && y <= p[3] && (*b == ANYWHERE || box_of(self.rec()).is_none_or(|r| meets(&r, b)))
    }
}

pub struct Data {
    pub host: Box<dyn Host>,
    dicts: Dicts,
    zoom: u32,
    file: String,
    /// The tile list's pieces: a cell (none: the shallow tiles), where it starts, its length.
    pieces: Vec<(Option<[f64; 4]>, u64, u64)>,
    starts: Vec<u64>,
    region: Option<Region>,
    lists: Mutex<HashMap<u64, Arc<Vec<TileAt>>>>,
    /// The tags asked for before, and (from the second time on) each tile's rows with them: a
    /// join's inner table is asked for the same tags in a box after a box.
    asked: Mutex<Vec<Asked>>,
}
struct Asked {
    tags: Vec<Tag>,
    tiles: Arc<Mutex<HashMap<u64, Arc<Vec<Row>>>>>,
}
const ASKED_KEPT: usize = 4;
const ANYWHERE: [f64; 4] = [-180.0, -90.0, 180.0, 90.0];

pub fn meets(a: &[f64; 4], b: &[f64; 4]) -> bool {
    a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
}
fn parse<'a, T: Deserialize<'a>>(what: &str, b: &'a [u8]) -> Res<T> {
    serde_json::from_slice(b).map_err(|e| format!("{what}: {e}"))
}

impl Data {
    pub fn open(host: Box<dyn Host>) -> Res<Data> {
        let i: Index = parse("index.json", &host.read("index.json", 0, None)?)?;
        if i.format != "goblin-14" {
            return Err(format!("index.json: format {}: this reads goblin-14", i.format));
        }
        let starts = parse(&i.parts.file, &host.read(&i.parts.file, 0, None)?)?;
        let zoom = i.tiles.pieces.zoom;
        let mut at = 0;
        let pieces = i.tiles.pieces.list.iter().map(|p| {
            let len = p.last().copied().unwrap_or(0);
            let cell = (p.len() == 3).then(|| mercator::bbox_from_box(&mercator::tile_bounds(zoom, p[0] as i64, p[1] as i64)));
            at += len;
            (cell, at - len, len)
        }).collect();
        Ok(Data { host, dicts: Dicts::default(), zoom, file: i.tiles.pieces.file, pieces, starts, region: i.region, lists: Default::default(), asked: Default::default() })
    }

    /// `n` bytes of the pack from `at`, across its parts if they're in more than one.
    fn pack(&self, at: u64, n: u64) -> Res<Vec<u8>> {
        let (mut out, mut pos) = (Vec::new(), at);
        while pos < at + n {
            let i = self.starts.partition_point(|&s| s <= pos).max(1) - 1;
            let stop = (at + n).min(self.starts.get(i + 1).copied().unwrap_or(u64::MAX));
            let mut b = self.host.read(&format!("tiles.{i}.pack"), pos - self.starts[i], Some((stop - pos) as usize))?;
            if out.is_empty() { out = b } else { out.append(&mut b) }
            pos = stop;
        }
        Ok(out)
    }
    fn unpacked(&self, at: u64, n: u64) -> Res<Vec<u8>> {
        unpack(&*self.host, &self.dicts, &self.pack(at, n)?)
    }

    fn tiles(&self, bbox: &[f64; 4]) -> Res<Vec<TileAt>> {
        let mut out = Vec::new();
        for (cell, at, len) in &self.pieces {
            let region = self.region.as_ref().map(|r| &r.bbox);
            if cell.is_some_and(|c| !meets(&c, bbox) || region.is_some_and(|r| !meets(&c, r))) {
                continue;
            }
            let kept = self.lists.lock().unwrap().get(at).cloned();
            let list = match kept {
                Some(l) => l,
                None => {
                    let b = self.host.read(&self.file, *at, Some(*len as usize))?;
                    let l = Arc::new(tiles_of(&unpack(&*self.host, &self.dicts, &b)?).ok_or_else(|| format!("{} (zoom {}): a piece this can't read", self.file, self.zoom))?);
                    self.lists.lock().unwrap().insert(*at, l.clone());
                    l
                }
            };
            let had = self.region.as_ref().and_then(|r| r.tiles.as_ref());
            out.extend(list.iter().filter(|t| meets(&t.bbox, bbox) && had.is_none_or(|h| h.contains(&t.offset)) && region.is_none_or(|r| meets(&t.bbox, r))).cloned());
        }
        Ok(out)
    }

    /// Every feature with all of these tags whose point is in the box, once each.
    pub fn query(&self, tags: &[Tag], bbox: [f64; 4]) -> Res<Vec<Row>> {
        // (A region's cut: what meets its box, no more. A feature's own point may be outside it.)
        let points = bbox;
        let bbox = self.region.as_ref().map_or(bbox, |r| [bbox[0].max(r.bbox[0]), bbox[1].max(r.bbox[1]), bbox[2].min(r.bbox[2]), bbox[3].min(r.bbox[3])]);
        if bbox[0] > bbox[2] || bbox[1] > bbox[3] {
            return Ok(Vec::new());
        }
        let kept = {
            let mut asked = self.asked.lock().unwrap();
            let had = asked.iter().find(|a| a.tags == tags).map(|a| a.tiles.clone());
            if had.is_none() {
                if asked.len() >= ASKED_KEPT {
                    asked.remove(0);
                }
                asked.push(Asked { tags: tags.to_vec(), tiles: Default::default() });
            }
            had
        };
        let tiles = self.tiles(&bbox)?;
        let found = match kept {
            None => tiles.par_iter().map(|t| self.in_tile(t, tags, &bbox, &points)).collect::<Res<Vec<_>>>()?,
            Some(kept) => tiles.par_iter().map(|t| {
                let had = kept.lock().unwrap().get(&t.offset).cloned();
                let rows = match had {
                    Some(r) => r,
                    None => {
                        let r = Arc::new(self.in_tile(t, tags, self.region.as_ref().map_or(&ANYWHERE, |r| &r.bbox), &ANYWHERE)?);
                        kept.lock().unwrap().insert(t.offset, r.clone());
                        r
                    }
                };
                Ok(rows.iter().filter(|r| r.in_box(&bbox, &points)).cloned().collect())
            }).collect::<Res<Vec<_>>>()?,
        };
        let mut seen = HashSet::new();
        Ok(found.into_iter().flatten().filter(|r| { let r = r.rec(); seen.insert((r.t, r.id)) }).collect())
    }

    fn in_tile(&self, t: &TileAt, tags: &[Tag], bbox: &[f64; 4], points: &[f64; 4]) -> Res<Vec<Row>> {
        let raw = self.unpacked(t.offset, t.head)?;
        let head: Head = parse("a tile's head", &raw)?;
        // (A key whose value it left out: maybe.)
        let may = |p: &Probe| tags.iter().all(|t| match p.0.get(&S(Cow::Borrowed(&t.key))) {
            Some(v) => t.fits(&v.0),
            None => p.1.iter().any(|k| k.0 == t.key),
        });
        let need = head.probes.iter().filter(|p| may(p)).fold(0, |m, p| m | p.3);
        if need == 0 {
            return Ok(Vec::new());
        }
        let bigs = self.bigs(t, &head)?;
        let (mut at, mut out) = (t.offset + t.head + t.way_names, Vec::new());
        for (th, parts) in t.parts.iter().enumerate() {
            for (j, &Part { n, records, points: at_points }) in parts.iter().enumerate() {
                let bit = if th == 0 && t.pieces { THEMES + j } else { th };
                if n > 0 && need >> bit & 1 != 0 && [records, at_points].iter().flatten().all(|b| meets(b, bbox)) {
                    let raw = self.unpacked(at, n)?;
                    let tile = Arc::new(tiledec::decode(&raw, &|s: &[String], had: &[(u32, Val)]| tags.iter().all(|t| had.iter().any(|(k, v)| s[*k as usize] == t.key && match v {
                        Val::S(i) => t.fits(&s[*i as usize]),
                        Val::N(n) => t.fits(&n.to_string()),
                    }))));
                    for at in 0..tile.recs.len() {
                        let r = &tile.recs[at];
                        // (Its box: none, an empty shape.)
                        if r.g.is_none() && r.b.is_none() && r.p.is_none() {
                            continue;
                        }
                        let huge = bigs.get(&(r.t, r.id)).cloned();
                        if !box_of(r).is_none_or(|b| meets(&b, bbox)) {
                            continue;
                        }
                        let [x, y] = point_of(r, huge.as_deref()).map(|v| jsmath::round(v * 1e7) as i32);
                        let row = Row { tile: tile.clone(), at, x, y, huge };
                        if row.in_box(&ANYWHERE, points) {
                            out.push(row);
                        }
                    }
                }
                at += n;
            }
        }
        Ok(out)
    }

    fn bigs(&self, t: &TileAt, head: &Head) -> Res<HashMap<(u8, i64), Arc<Vec<Big>>>> {
        let Some(raw) = head.big else { return Ok(HashMap::new()) };
        let list: Vec<(String, i64, String, i64, usize)> = serde_json::from_str::<Vec<Vec<Value>>>(raw.get()).map_err(|e| format!("a tile's huge shapes: {e}"))?
            .into_iter().filter_map(|b| Some((b[0].as_str()?.into(), b[1].as_i64()?, b[2].as_str()?.into(), b[3].as_i64().unwrap_or(0), b[4].as_u64()? as usize))).collect();
        let mut out: HashMap<(u8, i64), Vec<Big>> = HashMap::new();
        for (ty, id, kind, at, len) in list {
            let to = out.entry((["n", "w", "r"].iter().position(|t| *t == ty).unwrap_or(0) as u8, id)).or_default();
            // (Its coarse outline: the map's. And one a region's cut hasn't.)
            if kind == "c" || self.region.as_ref().is_some_and(|r| r.left.contains(&format!("{ty}{id}"))) {
                continue;
            }
            // (A negative at: another tile wrote it, from this tile's start.)
            let from = if at < 0 { t.offset } else { t.end() };
            to.push(Big { kind: kind.as_bytes()[0], at: from.wrapping_add_signed(at), len });
        }
        Ok(out.into_iter().map(|(k, v)| (k, Arc::new(v))).collect())
    }

    /// A row's huge shape ('g') or outline ('o'), kept apart: read now. None: it has none.
    pub fn big(&self, r: &Row, kind: u8) -> Res<Option<Geom>> {
        let Some(b) = r.huge.iter().flat_map(|h| h.iter()).find(|b| b.kind == kind) else { return Ok(None) };
        first(&self.unpacked(b.at, b.len as u64)?)
    }
}
/// A huge shape's own tile, of one record: its shape.
fn first(raw: &[u8]) -> Res<Option<Geom>> {
    Ok(tiledec::decode(raw, &|_, _| true).recs.into_iter().next().and_then(|r| r.g))
}
/// A block's box from its four bytes (js/goblin/tilesbin.js blockBox), on its tile's scale: from a
/// tile's width before it (1 each, 85 a tile) to two after; 0 west or south and 255 east or
/// north, unbounded. It holds its records' boxes.
fn block_box(t: &[f64; 4], [w, s, e, n]: [u64; 4]) -> [f64; 4] {
    let at = |q: u64, i: usize| t[i] + (q as f64 / 85.0 - 1.0) * (t[i + 2] - t[i]);
    [
        if w == 0 { f64::NEG_INFINITY } else { at(w, 0) },
        if s == 0 { f64::NEG_INFINITY } else { at(s, 1) },
        if e == 255 { f64::INFINITY } else { at(e, 0) },
        if n == 255 { f64::INFINITY } else { at(n, 1) },
    ]
}
/// A record's box: its shape's, the build's, or its point.
fn box_of(r: &Rec) -> Option<[f64; 4]> {
    if let Some(g) = &r.g {
        let mut b = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        g.walk(&mut |p| b = [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]);
        return Some(b);
    }
    r.b.or(r.p.map(|p| [p[0], p[1], p[0], p[1]]))
}

/// goblin-rs names.rs label_of, a point as it is.
fn label_of(g: &Geom) -> Option<Pt> {
    if let Geom::Point(p) = g {
        return Some(*p);
    }
    let g = plain(g)?;
    let mut pts = Vec::new();
    geometry::all_points(&g, &mut pts);
    (!pts.is_empty()).then(|| geometry::label_point(&g))
}
pub fn plain(g: &Geom) -> Option<geometry::Geom> {
    use geometry::Geom as G;
    Some(match g {
        Geom::Point(p) => G::Point(*p),
        Geom::Line(tiledec::LINESTRING, l) if !l.is_empty() => G::LineString(l.clone()),
        // (A MultiPoint: points alone, no line through them.)
        Geom::Line(_, l) if !l.is_empty() => G::GeometryCollection(l.iter().map(|p| G::Point(*p)).collect()),
        Geom::Lines(tiledec::POLYGON, rs) if rs.first().is_some_and(|r| !r.is_empty()) => G::Polygon(rs.clone()),
        Geom::Lines(_, ls) if ls.iter().any(|l| !l.is_empty()) => G::MultiLineString(ls.clone()),
        Geom::Polygons(ps) if !ps.is_empty() && ps.iter().all(|p| p.first().is_some_and(|r| !r.is_empty())) => G::MultiPolygon(ps.clone()),
        Geom::Collection(gs) => G::GeometryCollection(gs.iter().filter_map(plain).collect()),
        _ => return None,
    })
}

/// A row's point (js/goblin/index.js "@point", js/sql/reader.js pointFor): its shape's label
/// point; one whose shape is read apart, the build's, the same with its shape asked for or not.
fn point_of(r: &Rec, huge: Option<&Vec<Big>>) -> Pt {
    let middle = || r.b.map(|b| [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0]);
    if huge.is_some_and(|h| r.g.is_some() || r.o.is_none() || h.iter().any(|b| b.kind == b'o')) {
        if let Some(p) = r.p.or_else(middle) {
            return p;
        }
    }
    r.g.as_ref().or(r.o.as_ref()).and_then(label_of).or(r.p).or_else(middle).unwrap_or([0.0, 0.0])
}

/// A piece of the tile list (js/goblin/tilesbin.js decodePiece, with its packs' parts).
fn tiles_of(b: &[u8]) -> Option<Vec<TileAt>> {
    let mut p = 0;
    let mut short = false;
    let mut get = || {
        let (mut n, mut s) = (0u64, 0);
        loop {
            let Some(&c) = b.get(p) else { short = true; return 0 };
            p += 1;
            n |= ((c & 127) as u64) << s;
            s += 7;
            if c < 128 {
                return n;
            }
        }
    };
    let unzig = |n: u64| if n % 2 == 1 { -((n / 2) as i64) - 1 } else { (n / 2) as i64 };
    let k = get();
    let runs: Vec<[u64; 3]> = (0..k).map(|_| [get(), get(), get()]).collect();
    for _ in &runs {
        let (_, n, _) = (get(), get(), get());
        for _ in 1..n {
            get();
        }
    }
    if get() != 3 {
        return None;
    }
    let (n, themes) = (get() as usize, get() as usize);
    for _ in 0..n {
        get(); // (tips)
    }
    let zooms: Vec<u32> = (0..n).map(|_| get() as u32).collect();
    let mut cells = || {
        let mut last = [0i64; 33];
        zooms.iter().map(|&z| { last[z as usize & 31] += unzig(get()); last[z as usize & 31] }).collect::<Vec<i64>>()
    };
    let (cols, rows) = (cells(), cells());
    let mut list = || (0..n).map(|_| get()).collect::<Vec<u64>>();
    let (_, head, way_names, big) = (list(), list(), list(), list());
    let chunks: Vec<Vec<u64>> = (0..themes).map(|_| list()).collect();
    let pieces = list();
    let mut parts: Vec<Vec<Vec<Part>>> = pieces.iter().map(|&k| {
        let mut v = vec![Vec::new(); themes];
        v[0] = (0..k).map(|_| Part { n: get(), ..Part::default() }).collect();
        v
    }).collect();
    let boxes: Vec<[f64; 4]> = (0..n).map(|i| mercator::bbox_from_box(&mercator::tile_bounds(zooms[i], cols[i], rows[i])).map(|v| jsmath::round(v * 1e5) / 1e5)).collect();
    let blocks: Vec<Vec<u64>> = (1..themes).map(|_| (0..n).map(|_| get()).collect()).collect();
    for (i, parts) in parts.iter_mut().enumerate() {
        for th in 1..themes {
            parts[th] = (0..blocks[th - 1][i]).map(|_| {
                let n = get();
                let mut four = || block_box(&boxes[i], [get(), get(), get(), get()]);
                Part { n, records: Some(four()), points: (th == ROUTES).then(four) }
            }).collect();
        }
        for th in 0..themes {
            if parts[th].is_empty() {
                parts[th].push(Part { n: chunks[th][i], ..Part::default() });
            }
        }
    }
    let (mut out, mut i) = (Vec::with_capacity(n), 0);
    for [_, k, mut offset] in runs {
        for _ in 0..k {
            let t = TileAt { offset, head: head[i], way_names: way_names[i], parts: std::mem::take(&mut parts[i]), pieces: pieces[i] > 0, big: big[i], bbox: boxes[i] };
            offset = t.end() + t.big;
            out.push(t);
            i += 1;
        }
    }
    (!short).then_some(out)
}
