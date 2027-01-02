// SPDX-License-Identifier: AGPL-3.0-only
//! A region's cut of a build (#592): what the map and SQL need to answer anything in it, copied to
//! a folder of the files' own layout, read as they are.
//!
//! How: every tile the region meets, less what in it misses the region (trim.rs); the huge shapes
//! of what may be in it: those whose box meets it, less those whose coarse outline (#905) doesn't
//! reach it, which the cut has only the outline of (index.json's region.left). A place's cut: of
//! its outline's parts' boxes (region.boxes), the tiles its outline meets (region.tiles: where each
//! starts in the pack), not every tile of its box. Each range is where it is in the build's
//! file (net.rs); region.json says which ranges each file has.
//!
//! The cut's index.json is the build's, with `region`. Its by-kind copy (copy.rs; with --kind-index), head columns
//! (#1057), files of where each OSM id is (#1053), and lists of what reaches each square (#1391) are
//! made here, of its own tiles, by goblin-rs, as the build makes its own. And its places' index (placeindex.rs), outlines (outlines.rs), and
//! names (names/: goblin-rs names, of its tiles; its ranks the build's, from its qrank.bin, #596).
use crate::net::{each, in_parts, on_disk, part_at, runs, site, Folder, Net, RUN_MAX};
use crate::trim::Trimmer;
use crate::reach::{meet, part_boxes, polygons, reaches, union, widened, Box4, NONE};
use crate::{copy, outlines, placeindex};
use furfle_sql::{live::{mb, Live}, mercator, outline, places, shapes::{Place, Shape}, tiles::{first, tiles_of, TileAt, FORMATS}, unpack::{unpack, Dicts}, Res};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::sync::{atomic::{AtomicUsize, Ordering::Relaxed}, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// (This program's own name for a step of goblin-rs's: main.rs.)
pub const STEP: &str = "__step";
const USAGE: &str = "usage: furfle cut PLACE [FOLDER]
  PLACE       its name (\"Ontario\"), its OSM relation (r68841), its Wikidata item (Q1904),
              or a box: west,south,east,north
  FOLDER      where to put it (the place's name, if left out; a box needs one)
  --no-names  without its name index: smaller and faster to cut, but can only be searched spatially or by id
  --kind-index  with the by-kind index too: queries by a tag over much of a big cut run several
              times faster, but it takes about 3 times the downloads and half as much room again";
/// After all of --help: for who works on the data, not who uses it.
const DEVELOPMENT: &str = "Development environment variables:
  FURFLE_BUILD=planet-20261231a  read that build, and its names, not the live ones";

/// Where a cut is of: a box, or a place's outline and its parts' boxes.
pub struct Region {
    pub bbox: Box4,
    boxes: Vec<Box4>,
    outline: Option<Place>,
}
impl Region {
    pub fn meets(&self, b: &Box4) -> bool {
        self.outline.as_ref().map_or_else(|| self.in_boxes(b), |o| o.near(b))
    }
    /// Whether all of a box is in it: what's in the box needn't be looked at (trim.rs).
    pub fn holds(&self, b: &Box4) -> bool {
        self.outline.as_ref().map_or_else(|| self.boxes.iter().any(|x| b[0] >= x[0] && b[1] >= x[1] && b[2] <= x[2] && b[3] <= x[3]), |o| o.holds(b))
    }
    fn in_boxes(&self, b: &Box4) -> bool {
        self.boxes.iter().any(|x| meet(x, b))
    }
}

/// One of goblin-rs's steps, in a process of its own: it reads its settings from its environment.
pub fn step(args: &[&str], env: &[(&str, &str)]) -> Res<()> {
    // (On Linux, the program that's running, even if its file's been replaced since: furfle update.)
    let me = if cfg!(target_os = "linux") { "/proc/self/exe".into() } else { std::env::current_exe().map_err(|e| format!("this program's own file: {e}"))? };
    let done = std::process::Command::new(me).arg(STEP).args(args).envs(env.iter().copied()).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).status();
    match done {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("{}: {s}", args[0])),
        Err(e) => Err(format!("{}: {e}", args[0])),
    }
}

/// Huge shapes kept apart from their tiles' records: which features' the cut has.
pub struct Bigs {
    seen: HashSet<String>,
    /// The tiles' pack's parts' starts, and the coarse outlines'.
    parts: Vec<u64>,
    outlines: Vec<u64>,
    /// How far a coarse outline may be from its shape, in metres; None: a build without them.
    metres: Option<f64>,
}
/// (A shape in the outlines' files is this and where it is in them; else it's in the tiles' pack.)
const OUTLINES: u64 = 1 << 50;
#[derive(Default)]
struct Big {
    shapes: Vec<(u64, u64)>,
    coarse: Option<(u64, u64)>,
}
impl Bigs {
    fn reads(&self, r: (u64, u64)) -> Vec<(String, u64, u64)> {
        let (stem, starts, at) = if r.0 >= OUTLINES { ("outlines", &self.outlines, r.0 - OUTLINES) } else { ("tiles", &self.parts, r.0) };
        in_parts(starts, (at, r.1)).into_iter().map(|(i, at, n)| (format!("{stem}.{i}.pack"), at, n)).collect()
    }
    /// Ranges (as Big has them), kept: neighbours read as one.
    fn read(&self, to: &Folder, list: Vec<(u64, u64)>, each_run: impl Fn(u64, &[u8]) -> Res<()> + Sync) -> Res<()> {
        let part = |x: u64| if x >= OUTLINES { self.parts.len() + part_at(&self.outlines, x - OUTLINES) } else { part_at(&self.parts, x) };
        each(&runs(list, RUN_MAX, part), |&r| {
            let b = self.reads(r).iter().map(|(f, at, n)| to.range(f, *at, *n)).collect::<Res<Vec<_>>>()?.concat();
            each_run(r.0, &b)
        })
    }
    /// Each one's shape kept, or, where its coarse outline doesn't reach the region, that
    /// alone: those, sorted.
    fn keep(&self, to: &Folder, region: &Region, dicts: &Dicts, all: &[(String, Big)]) -> Res<Vec<String>> {
        let near: Vec<Box4> = region.boxes.iter().map(|b| widened(*b, self.metres.unwrap_or(0.0))).collect();
        // (By where each is: some tiles' are the same.)
        let mut at: Vec<(u64, u64)> = all.iter().filter_map(|b| b.1.coarse).collect();
        at.sort_unstable();
        at.dedup();
        let hits = Mutex::new(HashSet::new());
        self.read(to, at.clone(), |start, b| {
            for &(a, n) in &at[at.partition_point(|r| r.0 < start)..at.partition_point(|r| r.0 < start + b.len() as u64)] {
                if self.metres.is_none() || first(&unpack(to, dicts, &b[(a - start) as usize..(a + n - start) as usize]).map_err(|e| format!("a huge shape's outline, at {a}: {e}"))?)?.is_none_or(|g| near.iter().any(|b| reaches(&g, b))) {
                    hits.lock().unwrap().insert(a);
                }
            }
            Ok(())
        })?;
        let hits = hits.into_inner().unwrap();
        let (mut left, mut want) = (BTreeSet::new(), Vec::new());
        for (key, b) in all {
            if self.metres.is_some() && b.coarse.is_some_and(|c| !hits.contains(&c.0)) {
                left.insert(key.clone());
            } else {
                want.extend(&b.shapes);
            }
        }
        self.read(to, want, |_, _| Ok(()))?;
        Ok(left.into_iter().collect())
    }
    /// The same, of the by-kind copy's blocks' (js/goblin/index.js blockBigs), less those the tiles had.
    pub fn of_blocks<'a>(&self, to: &Folder, region: &Region, dicts: &Dicts, lists: impl Iterator<Item = &'a Value>) -> Res<Vec<String>> {
        let mut all: HashMap<String, Big> = HashMap::new();
        for list in lists {
            let (mut next, mut mine) = (OUTLINES, HashMap::<String, Big>::new());
            for b in list.as_array().into_iter().flatten() {
                let (Some(t), Some(id), Some(at), Some(n)) = (b[0].as_str(), b[1].as_u64(), b[3].as_u64(), b[4].as_u64()) else { continue };
                let big = mine.entry(format!("{t}{id}")).or_default();
                match b[2].as_str() {
                    Some("c") => big.coarse = Some((at, n)),
                    _ => big.shapes.push((at, n)),
                }
                if let Some(coarse) = b[6].as_u64() {
                    // (In the outlines' files, from the last one's end; else beside its shape.)
                    big.coarse = Some(match b[7].as_i64() {
                        Some(step) => {
                            let at = next.wrapping_add_signed(step);
                            next = at + coarse;
                            (at, coarse)
                        }
                        None => (at + n, coarse),
                    });
                }
            }
            for (key, b) in mine {
                if !self.seen.contains(&key) {
                    all.entry(key).or_insert(b);
                }
            }
        }
        self.keep(to, region, dicts, &all.into_iter().collect::<Vec<_>>())
    }
}
/// A tile's huge shapes, by its head (js/goblin/index.js bigsOf), of what may be in the region.
fn bigs_of(t: &TileAt, head: &[u8], region: &Region, outlined: bool) -> Res<Vec<(String, Big)>> {
    #[derive(serde::Deserialize)]
    struct Head {
        #[serde(default)]
        big: Vec<Value>,
        /// Where each "c" of big is in the outlines' files, in order, six base64 digits each
        /// (js/goblin/heads.js).
        #[serde(default)]
        outlines: String,
    }
    let mut head: Head = serde_json::from_slice(head).map_err(|e| format!("a tile's head: {e}"))?;
    let digit = |c: &u8| b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".iter().position(|d| d == c).unwrap_or(0) as u64;
    for (b, six) in head.big.iter_mut().filter(|b| b[2] == "c").zip(head.outlines.as_bytes().chunks_exact(6)) {
        b[3] = json!(six.iter().fold(0, |n, c| n * 64 + digit(c)));
    }
    let mut out: Vec<(String, Big)> = Vec::new();
    // (Its first part's box says whether it's in.)
    let mut skipped = HashSet::new();
    let mut place = HashMap::new();
    for b in &head.big {
        let (Some(ty), Some(id), Some(at), Some(n)) = (b[0].as_str(), b[1].as_u64(), b[3].as_i64(), b[4].as_u64()) else { return Err("a tile's head: a huge shape this doesn't read".into()) };
        let key = format!("{ty}{id}");
        if skipped.contains(&key) {
            continue;
        }
        let i = match place.get(&key) {
            Some(&i) => i,
            None => {
                if b[6].is_array() && !region.in_boxes(&[0, 1, 2, 3].map(|i| b[6][i].as_f64().unwrap_or(f64::NAN))) {
                    skipped.insert(key);
                    continue;
                }
                place.insert(key.clone(), out.len());
                out.push((key, Big::default()));
                out.len() - 1
            }
        };
        // (A negative one, #930: another tile wrote it, from this tile's start.)
        let tile = |at: i64| if at < 0 { t.offset.wrapping_add_signed(at) } else { t.end() + at as u64 };
        if b[2] == "c" {
            out[i].1.coarse = Some((if outlined { OUTLINES + at as u64 } else { tile(at) }, n));
        } else {
            out[i].1.shapes.push((tile(at), n));
        }
    }
    Ok(out)
}

struct Options {
    place: String,
    folder: Option<PathBuf>,
    names: bool,
    /// With the by-kind copy (copy.rs): without it, a cut's few requests are many fewer.
    kinds: bool,
}

pub fn command(args: impl Iterator<Item = String>) -> Res<()> {
    let (mut o, mut plain) = (Options { place: String::new(), folder: None, names: true, kinds: false }, Vec::new());
    // (After --, no more options.)
    let mut ended = false;
    for a in args {
        match a.as_str() {
            _ if ended => plain.push(a),
            "--" => ended = true,
            "--help" | "-h" => {
                println!("{USAGE}\n\n{}\n\n{DEVELOPMENT}", goblin_rs::licence::NOTICE);
                return Ok(());
            }
            "--no-names" => o.names = false,
            "--kind-index" => o.kinds = true,
            _ if a.starts_with("--") => return Err(format!("{a}?\n{USAGE}")),
            _ => plain.push(a),
        }
    }
    let mut plain = plain.into_iter();
    o.place = plain.next().filter(|p| !p.is_empty()).ok_or(USAGE)?;
    o.folder = plain.next().map(PathBuf::from);
    if plain.next().is_some() {
        return Err(format!("One place and one folder: a name of several words goes in quotes.\n{USAGE}"));
    }
    cut(o)
}

fn box_said(s: &str) -> Option<Res<Box4>> {
    let v: Vec<f64> = s.split(',').map(|n| n.trim().parse().ok()).collect::<Option<_>>()?;
    let b: Box4 = v.try_into().ok()?;
    let good = b[0] < b[2] && b[1] < b[3] && b[0] >= -180.0 && b[2] <= 180.0 && b[1] >= -90.0 && b[3] <= 90.0;
    Some(if good { Ok(b) } else { Err(format!("{s}: not a box: west,south,east,north, in degrees")) })
}
fn osm_or_wikidata(s: &str) -> bool {
    s.len() > 1 && s.starts_with(['r', 'w', 'Q']) && s[1..].bytes().all(|b| b.is_ascii_digit())
}
/// A folder of a place's name: "Baden-Württemberg" -> baden-württemberg.
fn folder_of(name: &str) -> String {
    let words: String = name.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    words.split_whitespace().collect::<Vec<_>>().join("-")
}
/// How a cut goes, a line that's written over; where that's no terminal, nothing.
fn progress(what: &str, done: usize, total: usize) {
    if std::io::stderr().is_terminal() {
        eprint!("\r\x1b[K{what}: {done}/{total}");
        let _ = std::io::stderr().flush();
    }
}
fn made_at() -> String {
    goblin_rs::iso(SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64))
}

/// The cut's own complete tag index (#877), of the blocks of its tiles, as they're kept here
/// (trimmed: of what's left of them), made by goblin-rs tagixcut; what its index.json says of it.
/// None: the build has none.
fn tag_index(to: &Folder, index: &Value, tiles: &[TileAt], parts: &[u64]) -> Res<Option<Value>> {
    if index["tagix"].is_null() {
        return Ok(None);
    }
    progress("tag index", 0, 1);
    let path = |f: &str| to.out.join(f);
    let fail = |e: std::io::Error| format!("{}: {e}", to.out.display());
    // (Each block: where it is, its length, its tile's place, its metadata's block + 1, or 0.)
    let mut blocks = Vec::new();
    for t in tiles {
        let mut at = t.offset + t.head + t.way_names;
        for p in t.parts.iter().flatten() {
            if p.n > 0 {
                let src = t.src_of(at);
                let part = if src == 0 { 0 } else { ((src - 1) & ((1 << 20) - 1)) + 1 };
                for v in [at, p.n, t.i, part] {
                    blocks.extend_from_slice(&v.to_le_bytes());
                }
            }
            at += p.n;
        }
    }
    std::fs::write(path("tagix.in.bin"), blocks).map_err(fail)?;
    std::fs::write(path("tagix.in.json"), json!({ "parts": parts, "dictionaries": index["dictionaries"] }).to_string()).map_err(fail)?;
    step(&["tagixcut", &to.out.to_string_lossy()], &[])?;
    let said: Value = serde_json::from_slice(&std::fs::read(path("tagix.out.json")).map_err(fail)?).map_err(|e| format!("tagix.out.json: {e}"))?;
    for f in ["tagix.in.bin", "tagix.in.json", "tagix.out.json"] {
        std::fs::remove_file(path(f)).map_err(fail)?;
    }
    for i in 0..said["parts"].as_array().map_or(0, |p| p.len()) {
        to.made(&format!("tagix.{i}.bin"))?;
    }
    progress("tag index", 1, 1);
    Ok(Some(said))
}

fn cut(o: Options) -> Res<()> {
    let began = Instant::now();
    // (The live build, or FURFLE_BUILD's.)
    let live = Live::open(0, 0, None)?;
    let [goblin, names] = live.builds().clone();
    let url = |b: String| format!("{}/goblin/{b}", site());
    let net = Net::new(url(goblin), url(names))?;

    // Where: a box, or a place's outline.
    let mut called = String::new();
    let (region, place) = match box_said(&o.place) {
        Some(b) => { let b = b?; (Region { bbox: b, boxes: vec![b], outline: None }, None) }
        None => {
            let id = if osm_or_wikidata(&o.place) { o.place.clone() } else { places::Index::open(&net)?.called(&net, &o.place)?.ok_or_else(|| format!("no place called \"{}\"", o.place))?.osm };
            let (shape, osm, name, within) = outline::whole(&net, &id)?.ok_or_else(|| format!("{} ({id}) has no outline to cut by: cut a box, west,south,east,north", o.place))?;
            let boxes = part_boxes(&shape);
            // (Its polygons each their own, as even-odd two that overlap would be a hole.)
            let each = Shape::Many(polygons(&shape).into_iter().map(|p| Shape::Polygon(p.clone())).collect());
            // (Which Waterloo: Ontario's, not Belgium's.)
            called = std::iter::once(name.clone()).chain(within).filter(|n| !n.is_empty()).collect::<Vec<_>>().join(", ");
            (Region { bbox: boxes.iter().fold(NONE, union), boxes, outline: Place::new(each) }, Some((osm, name)))
        }
    };
    let out = o.folder.or_else(|| place.as_ref().map(|p| folder_of(if p.1.is_empty() { &p.0 } else { &p.1 }).into())).ok_or("a box's cut needs a folder: furfle cut west,south,east,north FOLDER")?;
    if let Some((osm, _)) = &place {
        eprintln!("{called} ({osm}), to {}", out.display());
    }

    let mut index = net.json("index.json")?;
    if !index["format"].as_str().is_some_and(|f| FORMATS.contains(&f)) {
        return Err(format!("the data's format is {}, and this program cuts {}: get the newer one, https://github.com/furflehq/website/releases/tag/furfle", index["format"], FORMATS.join(" and ")));
    }
    if !index["region"].is_null() {
        return Err(format!("{} is a region's cut already", net.base));
    }
    let to = Folder::open(net, &out, &index["source"]["guid"])?;
    let fail = |e: std::io::Error| format!("{}: {e}", out.display());
    let dicts = Dicts::default();
    let whole = |v: &Value| v.as_str().map_or(Err("index.json: not one this reads".to_string()), |f| to.whole(f));

    // The tiles: those the region meets, by the list's pieces that may have them.
    let pieces = &index["tiles"]["pieces"];
    let file = pieces["file"].as_str().ok_or("index.json: its tiles aren't listed as this reads them")?;
    let zoom = pieces["zoom"].as_u64().unwrap_or(0) as u32;
    let (mut at, mut list) = (0, Vec::new());
    for p in pieces["list"].as_array().into_iter().flatten().filter_map(|p| p.as_array()) {
        let n = p.last().and_then(|n| n.as_u64()).unwrap_or(0);
        let cell = (p.len() == 3).then(|| mercator::bbox_from_box(&mercator::tile_bounds(zoom, p[0].as_i64().unwrap_or(0), p[1].as_i64().unwrap_or(0))));
        // (Any of its box: a reader asks for those, whatever of them the outline meets.)
        if cell.is_none_or(|c| meet(&c, &region.bbox)) {
            list.push((at, n));
        }
        at += n;
    }
    let tiles = Mutex::new(Vec::new());
    each(&runs(list.clone(), RUN_MAX, |_| 0), |&(s, len)| {
        let raw = to.range(file, s, len)?;
        for &(a, n) in list.iter().filter(|p| p.0 >= s && p.0 < s + len) {
            let l = tiles_of(&unpack(&to, &dicts, &raw[(a - s) as usize..(a + n - s) as usize])?).ok_or("the tiles' list: a piece this doesn't read")?;
            tiles.lock().unwrap().extend(l.into_iter().filter(|t| region.meets(&t.bbox)));
        }
        Ok(())
    })?;
    let mut tiles = tiles.into_inner().unwrap();
    tiles.sort_by_key(|t| t.i);
    // (The list whole, and the pack's parts' starts: goblin-rs reads those. And the dictionaries, #931.)
    whole(&index["tiles"]["file"])?;
    let parts: Vec<u64> = serde_json::from_slice(&whole(&index["parts"]["file"])?).map_err(|e| format!("the tiles' parts: {e}"))?;
    let ids: BTreeSet<String> = index["dictionaries"].as_object().into_iter().flatten().map(|(_, id)| id.as_str().map_or_else(|| id.to_string(), String::from)).collect();
    for id in &ids {
        to.whole(&format!("dicts/{id}.zdict"))?;
    }
    let mut bigs = Bigs {
        seen: HashSet::new(),
        parts,
        outlines: index["outlines"].as_array().into_iter().flatten().filter_map(|v| v.as_u64()).collect(),
        metres: index["coarse"]["metres"].as_f64().filter(|_| index["coarse"]["kind"] == "c"),
    };
    // Their heads and parts read first, neighbours as one: a head read apart is a request a tile (#1574).
    let mut list: Vec<(u64, u64)> = Vec::new();
    for t in &tiles {
        list.push((t.offset, t.head));
        list.push((t.offset + t.head + t.way_names, t.end() - (t.offset + t.head + t.way_names)));
    }
    let (total, done) = (list.iter().map(|r| r.1).sum::<u64>(), AtomicUsize::new(0));
    bigs.read(&to, list, |_, b| { progress("tiles, MB", (done.fetch_add(b.len(), Relaxed) + b.len()) / 1_000_000, total as usize / 1_000_000); Ok(()) })?;
    // Their heads, then all of them, and their huge shapes.
    let (found, done) = (Mutex::new(Vec::new()), AtomicUsize::new(0));
    each(&tiles, |t| {
        let mut head = Vec::new();
        for (f, at, n) in bigs.reads((t.offset, t.head)) {
            head.extend(to.range(&f, at, n)?);
        }
        let mine = bigs_of(t, &unpack(&to, &dicts, &head)?, &region, !bigs.outlines.is_empty())?;
        found.lock().unwrap().extend(mine);
        progress("tiles' heads", done.fetch_add(1, Relaxed) + 1, tiles.len());
        Ok(())
    })?;
    let found = found.into_inner().unwrap();
    let trimmer = Trimmer::new(&to, &region, &dicts);
    let mut list = Vec::new();
    for t in &tiles {
        let edge = !region.holds(&t.bbox);
        let mut at = t.offset + t.head + t.way_names;
        for p in t.parts.iter().flatten().filter(|p| p.n > 0) {
            list.push((at, p.n, edge));
            at += p.n;
        }
    }
    let (total, done) = (list.iter().map(|r| r.1).sum::<u64>(), AtomicUsize::new(0));
    trimmer.keep("tiles", &bigs.parts, list, |x| part_at(&bigs.parts, x), |n, _| progress("tiles, MB", (done.fetch_add(n as usize, Relaxed) + n as usize) / 1_000_000, total as usize / 1_000_000))?;
    progress("huge shapes", 0, found.len());
    let mut left: BTreeSet<String> = bigs.keep(&to, &region, &dicts, &found)?.into_iter().collect();
    bigs.seen = found.into_iter().map(|f| f.0).collect();

    // The places in it, and their outlines.
    progress("places", 0, 1);
    let (bytes, name, pointer) = placeindex::of(&to.net, &region.boxes)?;
    to.keep(&format!("places/{name}"), 0, &bytes, true)?;
    std::fs::write(out.join("places/latest.json"), pointer.to_string()).map_err(fail)?;
    let outlines = outlines::keep(&to, &|b| region.meets(b), &|done, total| progress("outlines", done, total))?;

    // What's made here of its own tiles: where its features are by their ids, and their metadata,
    // which the by-kind copy's is made from; then that; then index.json, which the rest read.
    let ids = if tiles.is_empty() { Map::new() } else {
        progress("ids", 0, 1);
        let edits = tile_edits(&to, &index, &tiles)?;
        // (That step reads index.json: the build's, until there's this one's.)
        std::fs::write(out.join("index.json"), index.to_string()).map_err(fail)?;
        let ids = osm_ids(&to, &tiles);
        std::fs::remove_file(out.join("index.json")).map_err(fail)?;
        if edits {
            ["meta.in.json", "meta.in.bin"].iter().try_for_each(|f| std::fs::remove_file(out.join(f))).map_err(fail)?;
        }
        ids?
    };
    let copy = if o.kinds { copy::keep(&trimmer, &index, &bigs, &progress)? } else { None };
    let tagix = tag_index(&to, &index, &tiles, &bigs.parts)?;
    let _ = std::fs::remove_file(out.join("edits.tmp"));
    left.extend(copy.iter().flat_map(|c| c.left.clone()));
    let made = index.as_object_mut().ok_or("index.json: not one this reads")?;
    let columns = made.shift_remove("columns");
    for k in ["kinds", "relations", "ways", "nodes", "members", "meta", "reach", "tagix"] {
        made.shift_remove(k);
    }
    if let Some(t) = tagix {
        made.insert("tagix".into(), t);
    }
    if let Some(c) = &copy {
        made.insert("kinds".into(), c.said.clone());
    }
    let mut said = Map::from_iter([("bbox".to_string(), json!(region.bbox))]);
    if region.outline.is_some() {
        said.insert("boxes".into(), json!(region.boxes));
    }
    if let Some((osm, name)) = &place {
        said.insert("place".into(), json!({ "osm": osm, "name": name }));
    }
    let shared = said.clone();
    if region.outline.is_some() {
        said.insert("tiles".into(), { let mut l: Vec<u64> = tiles.iter().map(|t| t.offset).collect(); l.sort_unstable(); json!(l) });
    }
    said.insert("of".into(), json!(to.net.base));
    said.insert("made".into(), json!(made_at()));
    if !left.is_empty() {
        said.insert("left".into(), json!(left));
    }
    // (That it has its own metadata: a cut from before #1263 has the build's meta here, and none of its files.)
    if ids.contains_key("meta") {
        said.insert("edits".into(), json!(true));
    }
    // (And its own lists of what reaches each square: one from before #1391 may have the build's here.)
    if !tiles.is_empty() {
        said.insert("reach".into(), json!(true));
    }
    made.insert("region".into(), said.into());
    // (Its licence: as the build says it, or said here of one before it did.)
    made.insert("license".into(), goblin_rs::licence::said());
    let write = |made: &Map<String, Value>| std::fs::write(out.join("index.json"), serde_json::to_vec(made).expect("JSON")).map_err(fail);
    write(made)?;
    let folder = out.to_string_lossy().into_owned();
    if columns.is_some() && !tiles.is_empty() {
        progress("head columns", 0, 1);
        made.insert("columns".into(), head_columns(&to, &tiles)?);
        write(made)?;
    }
    let features: u64 = ["nodes", "ways", "relations"].iter().filter_map(|k| ids.get(*k)?["count"].as_u64()).sum();
    made.extend(ids);
    write(made)?;
    // (Last: that step writes index.json again, with its own.)
    if !tiles.is_empty() {
        progress("what reaches each square", 0, 1);
        reach_lists(&to)?;
    }

    // Which ranges of which files it has: a reader knows a hole from zeros. Then it's a cut.
    let kept = to.kept();
    let bytes: u64 = kept.values().map(|r| r.bytes()).sum::<u64>() - trimmer.skipped.load(Relaxed);
    let mut said = shared;
    said.insert("of".into(), json!(to.net.base));
    said.insert("source".into(), made["source"].clone());
    said.insert("places".into(), json!(format!("{}/places/latest.json", site())));
    said.insert("boundaries".into(), json!(format!("{}/boundaries/", site())));
    said.insert("bytes".into(), json!(bytes));
    said.insert("files".into(), kept.iter().map(|(f, r)| (f.clone(), json!(r.list()))).collect::<Map<_, _>>().into());
    std::fs::write(out.join("region.json"), Value::Object(said).to_string() + "\n").map_err(fail)?;
    let of = place.as_ref().map_or_else(|| region.bbox.map(|v| v.to_string()).join(","), |(osm, name)| format!("{name} ({osm})"));
    let build = to.net.base.rsplit('/').next().unwrap_or(&to.net.base).to_string();
    std::fs::write(out.join("LICENSE.txt"), goblin_rs::licence::text(&of, &made_at()[..10], &build)).map_err(fail)?;
    to.done();
    if o.names {
        progress("names", 0, 1);
        let ranks = ranks(&to.net, &region.bbox, &out)?;
        let boxes: Vec<String> = region.boxes.iter().map(|b| b.map(|v| v.to_string()).join(",")).collect();
        step(&["names", &folder, &out.join("names").to_string_lossy()], &[("BBOX", &boxes.join(";")), ("QRANK", &ranks), ("AREAS", ""), ("CROSSINGS", "tiles"), ("NAMES_WITHOUT_NODE", "1")])?;
    }
    if std::io::stderr().is_terminal() {
        eprint!("\r\x1b[K");
    }
    let size = on_disk(&out).map_err(fail)?;
    println!("{folder}: {} features, {} tiles, {outlines} outlines, {} on disk", goblin_rs::thousands(features as usize), tiles.len(), mb(size));
    // (With live.js, which said the build.)
    let (first, (requests, read)) = (furfle_sql::host::Host::spent(&live).unwrap_or_default(), to.net.spent());
    println!("Downloaded {} in {} requests, in {:.0} s", mb(first.bytes + read), goblin_rs::thousands((first.requests + requests) as usize), began.elapsed().as_secs_f64());
    if let Some(c) = &copy {
        eprintln!("({} blocks of its copy by kind.)", c.blocks);
    }
    println!("\nAsk it: furfle sql --cut {folder} \"select name from pois where tags->>'amenity' = 'cafe' limit 5\"");
    println!("\n{}\n(And in {folder}/LICENSE.txt.)", goblin_rs::licence::NOTICE);
    Ok(())
}

/// The cut's head columns (#1057), as the build's, of its tiles alone, by the build's numbers
/// for them: what index.json says of them.
fn head_columns(to: &Folder, tiles: &[TileAt]) -> Res<Value> {
    let fail = |e: std::io::Error| format!("{}: {e}", to.out.display());
    let tmp = to.out.join("columns.tmp");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(fail)?;
    let list = tmp.join("tiles.json");
    std::fs::write(&list, json!(tiles.iter().map(|t| [t.i, t.offset, t.head]).collect::<Vec<_>>()).to_string()).map_err(fail)?;
    step(&["columns", &to.out.to_string_lossy(), &tmp.to_string_lossy()], &[("COLUMNS_TILES", &list.to_string_lossy())])?;
    let said: Value = serde_json::from_slice(&std::fs::read(tmp.join("index.json")).map_err(fail)?).map_err(|e| format!("the head columns: {e}"))?;
    for f in std::fs::read_dir(&tmp).map_err(fail)? {
        let name = f.map_err(fail)?.file_name().to_string_lossy().into_owned();
        if name.starts_with("columns.") {
            std::fs::rename(tmp.join(&name), to.out.join(&name)).map_err(fail)?;
            to.made(&name)?;
        }
    }
    std::fs::remove_dir_all(&tmp).map_err(fail)?;
    Ok(said["columns"].clone())
}

/// What reaches each smallest square of its own tiles (#1391), as the build's says.
fn reach_lists(to: &Folder) -> Res<()> {
    step(&["reach", &to.out.to_string_lossy()], &[])?;
    let index = to.out.join("index.json");
    let index: Value = std::fs::read(&index).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or_else(|| format!("{}: not as it was written", index.display()))?;
    to.made("reach.pages.bin")?;
    (0..index["reach"]["parts"].as_array().map_or(0, |p| p.len())).try_for_each(|i| to.made(&format!("reach.{i}.bin")))
}

/// Its tiles' metadata, as the build has it, if it has any (index.json's meta, goblin-rs
/// meta.rs), for osm_ids to make its own of.
fn tile_edits(to: &Folder, index: &Value, tiles: &[TileAt]) -> Res<bool> {
    let meta = &index["meta"];
    // (Of a run stopped before: not this one's.)
    for f in ["meta.in.json", "meta.in.bin", "edits.tmp"] {
        let _ = std::fs::remove_file(to.out.join(f));
    }
    let (Some(from), Some(lens)) = (meta["from"].as_str(), meta["tiles"].as_str()) else { return Ok(false) };
    let files: Vec<(&str, u64)> = meta["files"].as_array().into_iter().flatten().filter_map(|f| Some((f["file"].as_str()?, f["tile"].as_u64()?))).collect();
    let raw = zstd::decode_all(&to.net.get(lens, None)?[..]).map_err(|e| format!("{lens}: {e}"))?;
    let lens = goblin_rs::meta::varints(&raw).ok_or_else(|| format!("{lens}: not varints"))?;
    // Each file's start, as one after another; and each tile's place in them.
    let (mut ats, mut starts, mut at) = (Vec::with_capacity(lens.len()), Vec::new(), 0);
    for (i, n) in lens.iter().enumerate() {
        while files.get(starts.len()).is_some_and(|f| f.1 <= i as u64) {
            starts.push(at);
        }
        ats.push((at, *n));
        at += n;
    }
    let mine: Vec<(u64, u64)> = tiles.iter().map(|t| ats.get(t.i as usize).copied().unwrap_or_default()).collect();
    let (got, some) = (Mutex::new(HashMap::new()), mine.iter().copied().filter(|m| m.1 > 0).collect::<Vec<_>>());
    each(&runs(some.clone(), RUN_MAX, |x| part_at(&starts, x)), |&(s, n)| {
        let i = part_at(&starts, s);
        let b = to.net.get(files.get(i).ok_or("index.json: its metadata's files")?.0, Some((s - starts[i], n)))?;
        let mut got = got.lock().unwrap();
        for &(a, n) in &some[some.partition_point(|m| m.0 < s)..some.partition_point(|m| m.0 < s + b.len() as u64)] {
            got.insert(a, b[(a - s) as usize..(a + n - s) as usize].to_vec());
        }
        Ok(())
    })?;
    let (got, mut bytes, mut list) = (got.into_inner().unwrap(), Vec::new(), Vec::new());
    for (t, (a, n)) in tiles.iter().zip(mine) {
        list.push(json!([t.i, bytes.len(), n, t.pieces]));
        if n > 0 {
            bytes.extend_from_slice(got.get(&a).ok_or("a tile's metadata: not read")?);
        }
    }
    let said = json!({ "from": from, "tiles": list });
    std::fs::write(to.out.join("meta.in.bin"), bytes).and_then(|_| std::fs::write(to.out.join("meta.in.json"), said.to_string())).map_err(|e| format!("{}: {e}", to.out.display()))?;
    Ok(true)
}

/// Where each of its features is, by its OSM id (#1053), as the build's files say: index.json's
/// nodes, ways and relations. And its tiles' metadata, meta.
fn osm_ids(to: &Folder, tiles: &[TileAt]) -> Res<Map<String, Value>> {
    let fail = |e: std::io::Error| format!("{}: {e}", to.out.display());
    let (input, said) = (to.out.join("ids.in.json"), to.out.join("ids.json"));
    let list: Vec<Value> = tiles.iter().map(|t| json!([t.cell[0], t.cell[1], t.cell[2], t.offset + t.head + t.way_names, t.parts.iter().map(|p| p.iter().map(|p| p.n).collect()).collect::<Vec<Vec<u64>>>()])).collect();
    std::fs::write(&input, Value::Array(list).to_string()).map_err(fail)?;
    step(&["cutids", &to.out.to_string_lossy()], &[])?;
    let ids: Map<String, Value> = serde_json::from_slice(&std::fs::read(&said).map_err(fail)?).map_err(|e| format!("the ids: {e}"))?;
    for f in [&input, &said] {
        std::fs::remove_file(f).map_err(fail)?;
    }
    if ids.contains_key("meta") {
        to.made("meta.bin")?;
        to.made("meta.tiles.bin")?;
    }
    for (name, v) in &ids {
        for i in 0..v["parts"].as_array().map_or(0, |p| p.len()) {
            to.made(&format!("{name}.{i}.bin"))?;
        }
    }
    Ok(ids)
}

/// The ranks the build's name index gave the Wikidata items in a box (only
/// its blocks of the box's cells read), as goblin-rs names reads QRank's file: that file,
/// or "none". (All the region's box, not its parts' alone: what reaches into one may have its own
/// point outside it.)
fn ranks(net: &Net, b: &Box4, out: &Path) -> Res<String> {
    let said = net.json("names/index.json")?;
    let q = &said["qrank"];
    let (Some(file), Some(zoom)) = (q["file"].as_str(), q["zoom"].as_u64()) else { return Ok("none".into()) };
    let n = 1u64 << zoom;
    let cell = |lon: f64, lat: f64| {
        let r = lat.clamp(-85.0, 85.0).to_radians();
        [(lon + 180.0) / 360.0, (1.0 - (r.tan() + 1.0 / r.cos()).ln() / std::f64::consts::PI) / 2.0].map(|v| ((v * n as f64).floor().max(0.0) as u64).min(n - 1))
    };
    // (Its columns and rows; a cell is its column * n + its row.)
    let ([x0, y1], [x1, y0]) = (cell(b[0], b[1]), cell(b[2], b[3]));
    let blocks: Vec<(u64, u64)> = q["blocks"].as_array().into_iter().flatten().filter_map(|b| {
        let (first, last) = (b[0].as_u64()?, b[1].as_u64()?);
        let near = (x0.max(first / n)..=x1.min(last / n)).any(|x| x * n + y0 <= last && x * n + y1 >= first);
        near.then_some((b[2].as_u64()?, b[3].as_u64()?))
    }).collect();
    let (ranks, dicts) = (Mutex::new(std::collections::BTreeMap::<u64, u8>::new()), Dicts::default());
    // (Neighbours read as one, however many: the box's cells are mostly side by side, #1574.)
    let mut blocks = blocks;
    blocks.sort_unstable();
    let got: Vec<(u64, Vec<u8>)> = runs(blocks.clone(), u64::MAX, |_| 0).into_iter().map(|(s, n)| Ok((s, net.get(&format!("names/{file}"), Some((s, n)))?))).collect::<Res<_>>()?;
    each(&blocks, |&(at, len)| {
        let (s, raw) = &got[got.partition_point(|g| g.0 <= at) - 1];
        let b = unpack(net, &dicts, &raw[(at - s) as usize..(at + len - s) as usize])?;
        let mut b = &b[..];
        let short = || "the names' ranks: cut short".to_string();
        let (mut cell, mut id) = (0, 0);
        while !b.is_empty() {
            let step = copy::varint(&mut b)?;
            if step > 0 {
                id = 0;
            }
            cell += step;
            id += copy::varint(&mut b)?;
            let (&rank, rest) = b.split_first().ok_or_else(short)?;
            b = rest;
            let (x, y) = (cell / n, cell % n);
            if x >= x0 && x <= x1 && y >= y0 && y <= y1 {
                let mut ranks = ranks.lock().unwrap();
                let had = ranks.entry(id).or_default();
                *had = rank.max(*had);
            }
        }
        Ok(())
    })?;
    // (Each rank as the least QRank it is, which reads back as that rank.)
    let rows: String = ranks.into_inner().unwrap().iter().map(|(id, rank)| format!("Q{id},{}\n", 10f64.powf(*rank as f64 / 10.0))).collect();
    let path = out.join("qrank.csv");
    std::fs::write(&path, format!("Entity,QRank\n{rows}")).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_box_is_told_from_a_name() {
        assert_eq!(box_said("-80.6,43.4,-80.4,43.5").unwrap().unwrap(), [-80.6, 43.4, -80.4, 43.5]);
        assert!(box_said("-80.4,43.4,-80.6,43.5").unwrap().is_err());
        assert!(box_said("Waterloo, Ontario").is_none());
        assert!(osm_or_wikidata("Q30") && osm_or_wikidata("r68841") && !osm_or_wikidata("Quebec") && !osm_or_wikidata("r"));
        assert_eq!(folder_of("Baden-Württemberg (BW)"), "baden-württemberg-bw");
    }
}
