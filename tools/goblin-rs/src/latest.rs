// SPDX-License-Identifier: AGPL-3.0-only
// What's changed since the live full build, kept up to date from OSM's diffs (#640), as layers for furfle --latest:
//   goblin-rs latest OLD WORK OUT
// One run brings it up to now: every few minutes, by a timer. OLD: a planet GOB's state (state.rs), of the live build's day or
// before. WORK: its own. OUT: what's published, a folder for now:
//   latest.json    a full build, and the layers over it, each over those before (Said)
//   NAME.layer     a layer, in one file (onefile.rs). Never written again, so whoever read latest.json has what it said, for KEEP seconds after another's there.
// Three layers, the big ones made less often: the day's, every BIG hours; over it, the hours' since, once an hour; and over them
// what's come since, which is small, and made each run.
//
// WORK/at.json: how far it's got. WORK/since: every edit since OLD's (since.rs). WORK/pieces: a layer for each run's diffs, joined to
// one an hour. None is of both sides of an hour, and a full build is of all up to an hour: so the layers over a newer build
// are the pieces after it, joined. (An hour's diff is its minutes' together, to the edit.)
//   BUILD    the full build (planet-20261231a, whose names are planet-names-20261231a; default: the live one)
//   FROM     the first run's: what's in OLD, and in WORK/since if there's any there, is up to this (2026-12-31T01:00:00Z)
//   QRANK    qrank.db, as the build's; MOVES: the build's nodes.moves; REPO: the checkout whose tools/goblin/*.mjs it runs
//   UPLOAD   where OUT goes too, as rclone says it (:s3:furfle-patches, with R2's keys as AWS_ACCESS_KEY_ID and
//            AWS_SECRET_ACCESS_KEY; or a folder): the layers, then latest.json (none: nowhere)
//   PACKED   a folder for the edits of WORK/since, packed (since.rs): on an SSD, if WORK isn't (WORK/since.packed)
//   HOURS    at most so many hours' diffs in a piece, when it's behind (6)
//   UNTIL    no diffs after this; TIMES=1: each step's
use crate::meta::{format_time as iso, parse_time as secs};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

type Res<T> = Result<T, String>;
const DIFFS: &str = "https://planet.openstreetmap.org/replication";
const HOUR: i64 = 3600;
/// How long a layer no longer said stays: a prompt may be reading it.
const KEEP: u64 = 7200;
/// How long pieces do: a build's a day old when it goes live, or two.
const PIECES: i64 = 4 * 24 * HOUR;
/// How often the big layer's made: hours.
const BIG: i64 = 6;
/// A layer's GOB over this, and what it's packed beside isn't packed at once: each may take a GB or two.
const AT_ONCE: u64 = 20_000_000;
/// R2's S3 (tools/goblin/pipeline.sh's too).
const R2: &str = "https://8bff8eb260187c73b1cbd37122c44312.r2.cloudflarestorage.com";

/// (from, to]: seconds.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct Piece { name: String, from: i64, to: i64 }
#[derive(Serialize, Deserialize, Default, Clone)]
struct At {
    to: i64,
    /// The minute diff that's of, if it's got there by minutes.
    minute: Option<u64>,
    /// How many files of WORK/since are of those.
    since: usize,
    pieces: Vec<Piece>,
    /// The layers of whole hours, as published: their build, and each and up to when.
    #[serde(default)]
    made: Option<(String, Vec<(Piece, Layer)>)>,
    /// Where it's uploaded to; the layers there, and up to when the latest.json there is.
    #[serde(default)]
    place: String,
    #[serde(default)]
    sent: Vec<String>,
    #[serde(default)]
    said: Option<String>,
    /// Those of them it no longer says, and since when.
    #[serde(default)]
    gone: std::collections::BTreeMap<String, i64>,
    /// The build, and the hour the big layer, and the one over it, was last tried at in vain (0: it wasn't).
    #[serde(default)]
    failed: Option<(String, [i64; 2])>,
}
#[derive(Serialize)]
struct Said<'a> { build: &'a str, names: String, to: String, layers: &'a [Layer] }
/// has: whether there's anything in it, or it only hides; old: which of what it's over it replaces anything of (0: the build).
/// first: how much of its file is worth reading at once. (What has nothing isn't made: no step of a build's is for that.)
#[derive(Serialize, Deserialize, Clone)]
struct Layer { name: String, has: bool, old: Vec<usize>, first: u64 }
fn any(gob: &str) -> bool { std::fs::metadata(format!("{gob}.only")).is_ok_and(|m| m.len() > 0) }

/// A whole file or none.
fn put(path: &Path, bytes: &[u8]) -> Res<()> {
    let part = path.with_extension("part");
    std::fs::write(&part, bytes).and_then(|_| std::fs::rename(&part, path)).map_err(|e| format!("{}: {e}", path.display()))
}
fn all(dir: &Path) -> Vec<PathBuf> { let mut v: Vec<_> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect(); v.sort(); v }

fn wanted(name: &str) -> bool {
    let Some((_, f)) = name.split_once('/').filter(|(d, _)| *d == "old" || d.starts_with("old.")) else { return true };
    ["index.json", "tiles.parts.json", "names/index.json"].contains(&f) || f.starts_with("names/words.") || f.starts_with("tagix.")
}
/// A layer's folder as one file: how much of it to read first. That's what's small, or read by every query. Not what furfle doesn't read of
/// a layer: the kinds as JSON (kinds.root.bin, kinds.names.bin and kinds.sums.bin have them), and what a region's cut is made by. And of what it replaces
/// (old/), only what counts are taken away by: its tag index, and its names' words. (Half of a layer was the rest.)
pub fn file(dir: &Path, to: &Path) -> Res<u64> {
    let fail = |e: std::io::Error| format!("{}: {e}", to.display());
    let (mut left, mut files) = (vec![dir.to_path_buf()], vec![]);
    while let Some(d) = left.pop() {
        for p in all(&d) {
            if p.is_dir() { left.push(p); continue }
            let (name, len) = (p.strip_prefix(dir).unwrap().to_str().unwrap().replace('\\', "/"), p.metadata().map_err(fail)?.len());
            let last = name.rsplit('/').next().unwrap();
            if last == "kinds.json" || last.starts_with("kinds.cut.") || !wanted(&name) { continue }
            let first = len <= 8192 || last == "tiles.parts.json" || last == "hide.bin" || last == "index.json" && !name.contains("names/");
            files.push((!first, name, len, p));
        }
    }
    files.sort();
    let head = crate::onefile::head(&files.iter().map(|f| (f.1.clone(), f.2)).collect::<Vec<_>>());
    let part = to.with_extension("part");
    let mut o = std::io::BufWriter::new(std::fs::File::create(&part).map_err(fail)?);
    std::io::Write::write_all(&mut o, &head).map_err(fail)?;
    for (_, _, len, p) in &files { if std::io::copy(&mut std::fs::File::open(p).map_err(fail)?, &mut o).map_err(fail)? != *len { return Err(format!("{}: changed", p.display())) } }
    o.into_inner().map_err(|e| fail(e.into_error()))?.sync_all().and_then(|_| std::fs::rename(&part, to)).map_err(fail)?;
    Ok(head.len() as u64 + files.iter().filter(|f| !f.0).map(|f| f.2).sum::<u64>())
}

struct Net(reqwest::blocking::Client);
impl Net {
    fn get(&self, url: &str) -> Res<Vec<u8>> {
        let mut last = String::new();
        for wait in [0, 1, 4, 15] {
            std::thread::sleep(std::time::Duration::from_secs(wait));
            match self.0.get(url).send().and_then(|r| r.error_for_status()).and_then(|r| r.bytes()) {
                Ok(b) => return Ok(b.to_vec()),
                Err(e) if e.status().is_some_and(|s| s.is_client_error()) => return Err(format!("{url}: {e}")),
                Err(e) => last = e.to_string(),
            }
        }
        Err(format!("{url}: {last}"))
    }
    fn text(&self, url: &str) -> Res<String> { String::from_utf8(self.get(url)?).map_err(|_| format!("{url}: not text")) }
    /// The newest diff of a kind, or one of them: its number, and up to when it is.
    fn state(&self, kind: &str, n: Option<u64>) -> Res<(u64, i64)> {
        let url = format!("{DIFFS}/{kind}/{}state.txt", n.map_or(String::new(), |n| path(n) + "."));
        said(&self.text(&url)?).ok_or(format!("{url}: no number and time"))
    }
    fn diff(&self, kind: &str, n: u64, dir: &Path) -> Res<()> { put(&dir.join(format!("{n:09}.osc.gz")), &self.get(&format!("{DIFFS}/{kind}/{}.osc.gz", path(n)))?) }
    /// The last minute's diff up to a time, by the newest.
    fn minute_at(&self, newest: (u64, i64), t: i64) -> Res<(u64, i64)> {
        last_by(newest, t, |n| self.state("minute", Some(n)))
    }
}
/// The last of a run of numbered things up to a time, about a minute apart, from the newest: asked of a few.
fn last_by(newest: (u64, i64), t: i64, state: impl Fn(u64) -> Res<(u64, i64)>) -> Res<(u64, i64)> {
    if newest.1 <= t { return Ok(newest) }
    // (One known to be after; then, near it, one that isn't.)
    let mut after = newest;
    let mut at = loop {
        let n = after.0.saturating_sub((((after.1 - t) / 60) as u64).max(1));
        let s = state(n)?;
        if s.1 <= t { break s }
        after = s;
    };
    while at.0 + 1 < after.0 { let s = state(at.0 + 1)?; if s.1 > t { break } at = s; }
    Ok(at)
}
fn path(n: u64) -> String { format!("{:03}/{:03}/{:03}", n / 1_000_000, n / 1000 % 1000, n % 1000) }
fn said(s: &str) -> Option<(u64, i64)> {
    let of = |k: &str| s.lines().find_map(|l| l.strip_prefix(k)).map(|v| v.trim().replace('\\', ""));
    Some((of("sequenceNumber=")?.parse().ok()?, secs(&of("timestamp=")?)?))
}

/// What's next to read, after `to`, when there's diffs up to `now`: whole hours, up to a time; or minutes, up to one.
#[derive(Debug, PartialEq)]
enum Next { Hours(i64), Minutes(i64), Nothing }
fn next(to: i64, now: i64, hours: i64) -> Next {
    let end = to - to.rem_euclid(HOUR) + HOUR;
    if now <= to { return Next::Nothing }
    // (The hour's own comes some minutes after it.)
    if now < end + HOUR { return Next::Minutes(end.min(now)) }
    // (Not over 01:00, which builds are up to.)
    let day = to - (to - HOUR).rem_euclid(24 * HOUR) + 24 * HOUR;
    Next::Hours((end + (hours - 1) * HOUR).min(now - now.rem_euclid(HOUR)).min(day))
}
/// The pieces after a time, which one must begin at.
fn after(pieces: &[Piece], t: i64) -> Res<Vec<Piece>> {
    let v: Vec<Piece> = pieces.iter().filter(|p| p.to > t).cloned().collect();
    match v.first() {
        Some(p) if p.from != t => Err(format!("no diffs' piece begins at {}: {} is from {}", iso(t), p.name, iso(p.from))),
        _ if v.windows(2).any(|w| w[0].to != w[1].from) => Err("a gap between pieces".into()),
        _ => Ok(v),
    }
}

struct Job { old: String, qrank: String, work: PathBuf, out: PathBuf, repo: PathBuf, exe: PathBuf, net: Net, at: At }
impl Job {
    fn save(&self) -> Res<()> { put(&self.work.join("at.json"), &serde_json::to_vec_pretty(&self.at).unwrap()) }
    fn piece(&self, name: &str) -> String { self.work.join("pieces").join(format!("{name}.gob")).to_str().unwrap().to_string() }
    /// goblin-rs, or node: what it says to WORK/log, the end of it if it fails.
    fn step(&self, name: &str, mut c: Command) -> Res<()> {
        let log = self.work.join("log").join(format!("{}.log", name.replace([' ', '/'], "-")));
        let f = std::fs::File::create(&log).map_err(|e| e.to_string())?;
        let t = Instant::now();
        let ok = c.stdout(f.try_clone().unwrap()).stderr(f).status().map_err(|e| format!("{name}: {e}"))?;
        if std::env::var("TIMES").is_ok() { println!("  {name}: {:.2} s", t.elapsed().as_secs_f64()) }
        if ok.success() { return Ok(()) }
        let s = String::from_utf8_lossy(&std::fs::read(&log).unwrap_or_default()).into_owned();
        Err(format!("{name}: {ok}\n{}", s.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n")))
    }
    fn goblin<'a>(&self, name: &str, args: impl IntoIterator<Item = &'a str>, env: &[(&str, &str)]) -> Res<()> {
        let mut c = Command::new(&self.exe);
        // (Its own, not what this was run with.)
        for k in ["ONLY", "HOURS", "MOVES", "QRANK", "BUILD", "FROM", "UNTIL"] { c.env_remove(k); }
        self.step(name, { c.args(args).envs(env.iter().copied()); c })
    }
    fn join(&self, out: &str, of: &[String]) -> Res<()> { self.goblin("join", ["layer", "join", &self.old, out].into_iter().chain(of.iter().map(|s| s.as_str())), &[]) }

    /// The diffs after what it has, a piece of them; whether there were any.
    fn read(&mut self, newest: (u64, i64), hours: i64) -> Res<bool> {
        let dir = self.work.join("diffs");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let from = self.at.to;
        let (kind, of, to, minute) = match next(from, newest.1, hours) {
            Next::Nothing => return Ok(false),
            Next::Hours(to) => {
                let last = self.net.state("hour", None)?;
                let to = to.min(last.1);
                if to <= from { return Ok(false) }
                let top = last.0 - ((last.1 - to) / HOUR) as u64;
                let said = self.net.state("hour", Some(top))?;
                if said.1 != to { return Err(format!("hourly {top} is up to {}, not {}", iso(said.1), iso(to))) }
                // (From partway into an hour: that whole hour's.)
                ("hour", top + 1 - ((to - from + HOUR - 1) / HOUR) as u64..=top, to, None)
            }
            Next::Minutes(to) => {
                let first = match self.at.minute { Some(n) => n, None => self.net.minute_at(newest, from)?.0 } + 1;
                let last = self.net.minute_at(newest, to)?;
                // (To the hour, if there's more after it: then that's all there'll be of it.)
                (("minute"), first..=last.0, if newest.1 > to { to } else { last.1 }, Some(last.0))
            }
        };
        of.clone().collect::<Vec<_>>().chunks(4).try_for_each(|c| c.par_iter().try_for_each(|&n| self.net.diff(kind, n, &dir)))?;
        let t = Instant::now();
        let files = all(&dir).len();
        if files > 0 {
            let name = stamp(to);
            let out = self.piece(&name);
            self.goblin("layer", ["layer", &self.old, dir.to_str().unwrap(), &out, self.work.join("since").to_str().unwrap()], &[])?;
            self.at.pieces.push(Piece { name, from, to });
            self.at.since += 1;
        } else if let Some(p) = self.at.pieces.last_mut() {
            // (The hour's end, and nothing between.)
            p.to = to;
        }
        (self.at.to, self.at.minute) = (to, minute);
        self.save()?;
        println!("{files} {kind} diffs, to {}: {:.1} s", iso(to), t.elapsed().as_secs_f64());
        Ok(true)
    }

    /// A layer, or what one replaces, built and packed as the full build is.
    fn pack(&self, what: &str, gob: &str, to: &Path) -> Res<()> {
        let side = self.work.join("tmp").join(what);
        let _ = std::fs::remove_dir_all(&side);
        std::fs::create_dir_all(&side).and_then(|_| std::fs::create_dir_all(to)).map_err(|e| e.to_string())?;
        let (s, t, only, bounds) = (side.to_str().unwrap(), to.to_str().unwrap(), format!("{gob}.only"), format!("{}.boundaries.bin", side.display()));
        let (moves, qrank) = (std::env::var("MOVES").unwrap_or_default(), &self.qrank);
        let env = [("ONLY", only.as_str()), ("MOVES", &moves), ("QRANK", qrank), ("DICTS", ""), ("EDITS", "none"), ("KINDS_TOO", "1"), ("SIMPLIFY_GOB", gob), ("BOUNDARIES", &bounds), ("SPLIT_M2", "10000"), ("AREA_TWINS", "1")];
        for args in [&[gob, s][..], &["themed", s, t], &["cellparts", t], &["tagix", t], &["kinds", s, t], &["columns", t, t], &["reach", t]] {
            self.goblin(&format!("{what} {}", if args[0] == gob { "build" } else { args[0] }), args.iter().copied(), &env)?;
        }
        self.step(&format!("{what} tilesbin"), { let mut c = Command::new("node"); c.arg(self.repo.join("tools/goblin/tilesbin.mjs")).arg(to); c })?;
        self.goblin(&format!("{what} kindspieces"), ["kindspieces", t], &[])?;
        let qrank = if qrank.is_empty() { "none" } else { qrank };
        self.goblin(&format!("{what} names"), ["names", t, &format!("{t}/names")], &[("QRANK", qrank), ("AREAS", ""), ("CROSSINGS", "tiles")])?;
        let _ = std::fs::remove_file(&bounds);
        std::fs::remove_dir_all(&side).map_err(|e| e.to_string())
    }
    /// A layer's file: it, and what it replaces of the build and of each under it.
    fn publish(&self, name: &str, gob: &str, under: &[String]) -> Res<Layer> {
        let to = self.work.join("tmp").join(format!("{name}.d"));
        let _ = std::fs::remove_dir_all(&to);
        let mut of = vec![(name.to_string(), gob.to_string(), to.clone())];
        if under.is_empty() { of.push((format!("{name}-old"), format!("{gob}.was"), to.join("old"))) } else {
            self.goblin("over", ["layer", "over", &self.old, gob].into_iter().chain(under.iter().map(|s| s.as_str())), &[])?;
            of.push((format!("{name}-old"), format!("{gob}.old"), to.join("old")));
            of.extend((1..=under.len()).map(|i| (format!("{name}-old{i}"), format!("{gob}.old.{i}"), to.join(format!("old.{i}")))));
        }
        let (has, old) = (any(gob), (0..of.len() - 1).filter(|i| any(&of[i + 1].1)).collect());
        of.retain(|o| any(&o.1));
        std::fs::create_dir_all(&to).map_err(|e| e.to_string())?;
        let one = |(what, gob, to): &(String, String, PathBuf)| self.pack(what, gob, to);
        if of.iter().any(|o| std::fs::metadata(&o.1).is_ok_and(|m| m.len() > AT_ONCE)) { of.iter().try_for_each(one)? } else { std::thread::scope(|s| of.iter().map(|o| s.spawn(move || one(o))).collect::<Vec<_>>().into_iter().try_for_each(|t| t.join().unwrap()))? }
        std::fs::copy(format!("{gob}.hide.bin"), to.join("hide.bin")).map_err(|e| e.to_string())?;
        let first = file(&to, &self.layer(name))?;
        std::fs::remove_dir_all(&to).map_err(|e| e.to_string())?;
        Ok(Layer { name: name.into(), has, old, first })
    }
    fn layer(&self, name: &str) -> PathBuf { self.out.join(format!("{name}.layer")) }
    /// Files of a layer's GOB.
    fn drop(&self, gob: &str) {
        let p = Path::new(gob);
        let name = format!("{}.", p.file_name().unwrap().to_str().unwrap());
        for f in all(p.parent().unwrap()) { let n = f.file_name().unwrap().to_str().unwrap_or_default(); if n.starts_with(&name) || f == p { let _ = std::fs::remove_file(f); } }
    }

    /// The layers over a build that's of all up to a time, and latest.json, which says them.
    fn layers(&mut self, build: &str, of: i64) -> Res<()> {
        if self.at.to < of { return Err(format!("{build} is of {}, and the diffs read up to {}", iso(of), iso(self.at.to))) }
        let pieces = after(&self.at.pieces, of)?;
        let mut made = self.at.made.clone().filter(|m| m.0 == build && m.1.iter().all(|l| self.layer(&l.1.name).exists())).map_or(vec![], |m| m.1);
        // (Whole hours: into the big layer, or the one over it.)
        let hour = self.at.to - self.at.to.rem_euclid(HOUR);
        if self.at.failed.as_ref().is_some_and(|f| f.0 != build) { self.at.failed = None; }
        while let Some((keep, from)) = again(of, &made.iter().map(|m| m.0.to).collect::<Vec<_>>(), hour, self.at.failed.as_ref().map_or([0; 2], |f| f.1)) {
            let t = Instant::now();
            // (From what's there of it, and the pieces after that.)
            let to_had = made.last().map_or(of, |m| m.0.to);
            let rest: Vec<Piece> = made.iter().skip(keep).map(|m| m.0.clone()).collect();
            let Some(last) = pieces.iter().filter(|p| p.to > to_had && p.to <= hour).next_back() else { break };
            let piece = Piece { name: format!("{}-{}-{}", ["day", "hours"][keep], build.trim_start_matches("planet-"), stamp(last.to)), from: rest.first().map_or(from, |h| h.from), to: last.to };
            let under: Vec<String> = made.iter().take(keep).map(|m| self.piece(&m.0.name)).collect();
            let of_it: Vec<String> = rest.iter().chain(pieces.iter().filter(|p| p.to > to_had && p.to <= hour)).map(|p| self.piece(&p.name)).collect();
            match self.join(&self.piece(&piece.name), &of_it).and_then(|_| self.publish(&piece.name, &self.piece(&piece.name), &under)) {
                Ok(layer) => {
                    println!("{}: {:.1} s", piece.name, t.elapsed().as_secs_f64());
                    made.truncate(keep);
                    made.push((piece, layer));
                    if let Some(f) = &mut self.at.failed { f.1[keep] = 0; }
                }
                // (There's none to do with instead.)
                Err(e) if made.is_empty() => return Err(e),
                // (Too much for the memory there is, most likely (#1578): those there are stay, and what's newer goes in the next one over them.)
                Err(e) => {
                    println!("{}: failed after {:.1} s, so not tried again for {} h: {e}", piece.name, t.elapsed().as_secs_f64(), [BIG, 1][keep]);
                    self.at.failed.get_or_insert_with(|| (build.to_string(), [0; 2])).1[keep] = hour;
                    self.save()?;
                    self.scraps();
                }
            }
        }
        let t = Instant::now();
        let mut layers: Vec<Layer> = made.iter().map(|m| m.1.clone()).collect();
        let top: Vec<&Piece> = pieces.iter().filter(|p| p.to > made.last().map_or(of, |m| m.0.to)).collect();
        if let Some(last) = top.last() {
            let name = format!("new-{}-{}", build.trim_start_matches("planet-"), last.name);
            let gob = self.work.join("tmp/new.gob").to_str().unwrap().to_string();
            self.join(&gob, &top.iter().map(|p| self.piece(&p.name)).collect::<Vec<_>>())?;
            layers.push(self.publish(&name, &gob, &made.iter().map(|m| self.piece(&m.0.name)).collect::<Vec<_>>())?);
            println!("what's come since: {:.1} s", t.elapsed().as_secs_f64());
        }
        let said = Said { build, names: build.replacen('-', "-names-", 1), to: iso(self.at.to), layers: &layers };
        // (What the last one said is there KEEP from now, not from when it was made: the big one's hours old by then.)
        if let Ok(was) = std::fs::read(self.out.join("latest.json")) {
            #[derive(Deserialize)] struct Was { layers: Vec<Layer> }
            let was: Was = serde_json::from_slice(&was).map_err(|e| format!("latest.json: {e}"))?;
            for l in &was.layers { if let Ok(f) = std::fs::File::options().write(true).open(self.layer(&l.name)) { f.set_modified(std::time::SystemTime::now()).map_err(|e| e.to_string())?; } }
        }
        put(&self.out.join("latest.json"), &serde_json::to_vec(&said).unwrap())?;
        self.at.made = Some((build.to_string(), made));
        self.save()?;
        self.tidy(&layers)
    }
    /// What's in OUT and not where it's uploaded to: the layers, then latest.json, so that it never says one that isn't there; and then those
    /// it hasn't said for KEEP, deleted there.
    fn upload(&mut self, to: &str) -> Res<()> {
        // (Another place than the last run's: nothing's there yet.)
        if self.at.place != to { (self.at.place, self.at.sent, self.at.said, self.at.gone) = (to.into(), vec![], None, Default::default()); }
        #[derive(Deserialize)] struct Its { to: String, layers: Vec<Layer> }
        let its: Its = serde_json::from_slice(&std::fs::read(self.out.join("latest.json")).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        if self.at.said.as_ref() == Some(&its.to) { return Ok(()) }
        let (t, mut bytes) = (Instant::now(), 0);
        for l in &its.layers {
            if self.at.sent.contains(&l.name) { continue }
            let from = self.layer(&l.name);
            bytes += from.metadata().map_err(|e| e.to_string())?.len();
            self.rclone("upload", &["copyto", from.to_str().unwrap(), &format!("{to}/{}.layer", l.name), "--header-upload", "Content-Type: application/octet-stream", "--header-upload", "Cache-Control: public, max-age=86400, immutable"])?;
            self.at.sent.push(l.name.clone());
            self.save()?;
        }
        self.rclone("upload latest.json", &["copyto", "--ignore-times", self.out.join("latest.json").to_str().unwrap(), &format!("{to}/latest.json"), "--header-upload", "Content-Type: application/json", "--header-upload", "Cache-Control: public, max-age=30"])?;
        self.at.said = Some(its.to);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        let (sent, said): (_, Vec<String>) = (self.at.sent.clone(), its.layers.into_iter().map(|l| l.name).collect());
        let old = unsaid(&mut self.at.gone, &sent, &said, now);
        self.save()?;
        for name in old {
            self.rclone("delete", &["deletefile", &format!("{to}/{name}.layer")])?;
            self.at.sent.retain(|n| *n != name);
            self.at.gone.remove(&name);
            self.save()?;
        }
        println!("uploaded: {:.1} MB, {:.1} s", bytes as f64 / 1e6, t.elapsed().as_secs_f64());
        Ok(())
    }
    fn rclone(&self, name: &str, args: &[&str]) -> Res<()> {
        let mut c = Command::new("rclone");
        for (k, v) in [("RCLONE_S3_PROVIDER", "Cloudflare"), ("RCLONE_S3_ENV_AUTH", "true"), ("RCLONE_S3_ENDPOINT", R2), ("RCLONE_S3_NO_CHECK_BUCKET", "true")] { if std::env::var_os(k).is_none() { c.env(k, v); } }
        self.step(name, { c.args(args).args(["--retries", "5", "--low-level-retries", "20"]); c })
    }
    /// What a run, or a step of one, that stopped partway left.
    fn scraps(&self) { for d in all(&self.work.join("tmp")) { if d.is_dir() { let _ = std::fs::remove_dir_all(&d); } } }
    /// An hour's pieces made one; and what's no longer needed deleted.
    fn tidy(&mut self, layers: &[Layer]) -> Res<()> {
        let (hour, first) = (self.at.to - self.at.to.rem_euclid(HOUR), self.at.to - PIECES);
        let mut kept: Vec<Piece> = vec![];
        for g in hours(&self.at.pieces, hour, first) {
            let Some(last) = g.last() else { continue };
            let mut one = last.clone();
            if g.len() > 1 {
                one = Piece { name: format!("{}-hour", last.name), from: g[0].from, to: last.to };
                self.join(&self.piece(&one.name), &g.iter().map(|p| self.piece(&p.name)).collect::<Vec<_>>())?;
            }
            kept.push(one);
        }
        self.at.pieces = kept;
        self.save()?;
        // (After at.json no longer says them.)
        let used: Vec<&str> = self.at.pieces.iter().chain(self.at.made.iter().flat_map(|m| m.1.iter().map(|l| &l.0))).map(|p| p.name.as_str()).collect();
        for f in all(&self.work.join("pieces")) {
            let n = f.file_name().unwrap().to_str().unwrap_or_default().split('.').next().unwrap_or_default().to_string();
            if !used.contains(&n.as_str()) { self.drop(&self.piece(&n)) }
        }
        self.drop(self.work.join("tmp/new.gob").to_str().unwrap());
        for d in all(&self.out) {
            let n = d.file_name().unwrap().to_str().unwrap_or_default().trim_end_matches(".layer");
            // (Only what this made.)
            let old = d.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|t| t.as_secs() > KEEP);
            if ["day-", "hours-", "new-"].iter().any(|k| n.starts_with(k)) && old && !layers.iter().any(|l| l.name == n) { let _ = if d.is_dir() { std::fs::remove_dir_all(&d) } else { std::fs::remove_file(&d) }; }
        }
        Ok(())
    }
}
/// Which of the layers of whole hours is to be made again, and from when it's of: 0, the big one, when there's BIG hours since it, or none; 1,
/// the one over it. (`made`: up to when each there is. `failed`: the hour each was last tried at, in vain.) None: they're of all the whole
/// hours, or it's too soon to try again.
fn again(of: i64, made: &[i64], hour: i64, failed: [i64; 2]) -> Option<(usize, i64)> {
    if made.last().map_or(of, |t| *t) >= hour { return None }
    match made.first() {
        Some(big) if hour - big.max(&failed[0]) < BIG * HOUR => (failed[1] < hour).then_some((1, *big)),
        _ => Some((0, of)),
    }
}
/// Which of the layers sent haven't been said for KEEP; and, in `gone`, since when each hasn't.
fn unsaid(gone: &mut std::collections::BTreeMap<String, i64>, sent: &[String], said: &[String], now: i64) -> Vec<String> {
    gone.retain(|n, _| !said.contains(n));
    for n in sent.iter().filter(|n| !said.contains(n)) { gone.entry(n.clone()).or_insert(now); }
    gone.iter().filter(|(_, t)| now - **t > KEEP as i64).map(|(n, _)| n.clone()).collect()
}
fn stamp(t: i64) -> String { iso(t).replace(['-', ':'], "") }
/// Pieces, those of one whole hour together; but those from before `first`, no longer wanted. (One of several hours is as it is.)
fn hours(pieces: &[Piece], hour: i64, first: i64) -> Vec<Vec<Piece>> {
    let mut v: Vec<Vec<Piece>> = vec![];
    for p in pieces.iter().filter(|p| p.to > first) {
        match v.last_mut() {
            Some(g) if p.to <= hour && (p.to - 1).div_euclid(HOUR) == g[0].from.div_euclid(HOUR) => g.push(p.clone()),
            _ => v.push(vec![p.clone()]),
        }
    }
    v
}

pub fn run(old: &str, work: &str, out: &str) -> Res<()> {
    let t = Instant::now();
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let time = |k: &str| var(k).map(|v| secs(&v).ok_or(format!("{k}={v}: a time, 2026-12-31T01:00:00Z"))).transpose();
    let full = |p: &str| { std::fs::create_dir_all(p).map_err(|e| format!("{p}: {e}"))?; std::fs::canonicalize(p).map_err(|e| e.to_string()) };
    let (work, out) = (full(work)?, full(out)?);
    for d in ["since", "pieces", "tmp", "log"] { full(work.join(d).to_str().unwrap())?; }
    // (One at a time: held till it ends.)
    let lock = std::fs::File::create(work.join("lock")).map_err(|e| e.to_string())?;
    lock.try_lock().map_err(|_| "another run isn't done".to_string())?;
    let at = match std::fs::read(work.join("at.json")) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("at.json: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => At { to: time("FROM")?.ok_or("the first run: FROM, up to when what it has is")?, since: all(&work.join("since")).len(), ..At::default() },
        Err(e) => return Err(format!("at.json: {e}")),
    };
    let repo = var("REPO").map_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."), PathBuf::from);
    let client = reqwest::blocking::Client::builder().user_agent("furfle-edits").timeout(std::time::Duration::from_secs(120)).build().map_err(|e| e.to_string())?;
    // (Its levels alone, made once: each step would read all of it.)
    let qrank = match var("QRANK") { None => String::new(), Some(q) => {
        let to = work.join("qrank.bin");
        let when = |p: &Path| p.metadata().and_then(|m| m.modified());
        let its = when(Path::new(&q)).map_err(|e| format!("QRANK={q}: {e}"))?;
        if when(&to).map_or(true, |t| t < its) {
            crate::qrank::flat(&q, work.join("tmp/qrank").to_str().unwrap());
            std::fs::rename(work.join("tmp/qrank"), &to).map_err(|e| e.to_string())?;
        }
        to.to_str().unwrap().into()
    } };
    let mut job = Job { qrank, old: std::fs::canonicalize(old).map_err(|e| format!("{old}: {e}"))?.to_str().unwrap().into(), work, out, repo, exe: std::env::current_exe().map_err(|e| e.to_string())?, net: Net(client), at };
    job.scraps();
    // (A run that stopped after its edits were added, and before it said so: it's to be done again.)
    let since: Vec<PathBuf> = all(&job.work.join("since")).into_iter().filter(|p| p.extension().is_some_and(|e| e == "since")).collect();
    if since.len() < job.at.since { return Err(format!("WORK/since has {} files, not {}", since.len(), job.at.since)) }
    for f in &since[job.at.since..] { std::fs::remove_file(f).map_err(|e| e.to_string())?; }
    let build = match var("BUILD") { Some(b) => b, None => {
        let js = job.net.text("https://www.furfle.com/js/shared/live.js")?;
        js.split("export const LIVE_GOBLIN = \"").nth(1).and_then(|s| s.split('"').next()).ok_or("live.js: no build")?.to_string()
    } };
    #[derive(Deserialize)] struct Source { timestamp: String }
    #[derive(Deserialize)] struct Index { source: Source }
    let index: Index = serde_json::from_slice(&job.net.get(&format!("https://files.furfle.com/site/goblin/{build}/index.json"))?).map_err(|e| format!("{build}: {e}"))?;
    let of = secs(&index.source.timestamp).ok_or(format!("{build}: no time"))?;
    let hours = var("HOURS").map_or(Ok(6), |h| h.parse::<i64>().ok().filter(|h| *h > 0).ok_or("HOURS: a number"))?;
    let mut newest = job.net.state("minute", None)?;
    if let Some(u) = time("UNTIL")? { newest = job.net.minute_at(newest, u)?; }
    let mut any = false;
    while job.read(newest, hours)? { any = true }
    if any || job.at.made.as_ref().is_none_or(|m| m.0 != build) || !job.out.join("latest.json").exists() { job.layers(&build, of)?; }
    if let Some(to) = var("UPLOAD") { job.upload(to.trim_end_matches('/'))?; }
    println!("up to {} over {build}: {:.1} s in all", iso(job.at.to), t.elapsed().as_secs_f64());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_read_next() {
        let t = |s: &str| secs(&format!("2026-12-{s}:00Z")).unwrap();
        // (Minutes to now, or to the hour; and hours when there's a whole one.)
        assert_eq!(next(t("31T19:05"), t("31T19:10"), 6), Next::Minutes(t("31T19:10")));
        assert_eq!(next(t("31T19:58"), t("31T20:03"), 6), Next::Minutes(t("31T20:00")));
        assert_eq!(next(t("31T20:00"), t("31T20:03"), 6), Next::Minutes(t("31T20:03")));
        assert_eq!(next(t("31T19:05"), t("31T19:05"), 6), Next::Nothing);
        assert_eq!(next(t("31T19:05"), t("31T21:10"), 6), Next::Hours(t("31T20:00") + HOUR));
        assert_eq!(next(t("31T02:00"), t("31T21:10"), 6), Next::Hours(t("31T08:00")));
        // (Never over 01:00.)
        assert_eq!(next(t("30T22:00"), t("31T21:10"), 6), Next::Hours(t("31T01:00")));
        assert_eq!(next(t("31T01:00"), t("31T21:10"), 6), Next::Hours(t("31T07:00")));
        assert_eq!(next(t("31T00:30"), t("31T21:10"), 6), Next::Hours(t("31T01:00")));
    }
    #[test]
    fn which_layer_is_made() {
        let h = |n: i64| n * HOUR;
        assert_eq!(again(h(1), &[], h(1), [0; 2]), None);
        assert_eq!(again(h(1), &[], h(2), [0; 2]), Some((0, h(1))));
        assert_eq!(again(h(1), &[h(2)], h(2), [0; 2]), None);
        assert_eq!(again(h(1), &[h(2)], h(3), [0; 2]), Some((1, h(2))));
        assert_eq!(again(h(1), &[h(2), h(7)], h(7), [0; 2]), None);
        assert_eq!(again(h(1), &[h(2), h(6)], h(7), [0; 2]), Some((1, h(2))));
        assert_eq!(again(h(1), &[h(2), h(7)], h(8), [0; 2]), Some((0, h(1))));
        // (The big one failed: the one over it has the rest, and it's tried again in a while. That one too: in an hour.)
        assert_eq!(again(h(1), &[h(2), h(7)], h(8), [h(8), 0]), Some((1, h(2))));
        assert_eq!(again(h(1), &[h(2), h(7)], h(8), [h(8), h(8)]), None);
        assert_eq!(again(h(1), &[h(2), h(7)], h(9), [h(8), h(8)]), Some((1, h(2))));
        assert_eq!(again(h(1), &[h(2), h(13)], h(14), [h(8), 0]), Some((0, h(1))));
        assert_eq!(again(h(1), &[], h(8), [h(8), h(8)]), Some((0, h(1))));
    }
    #[test]
    fn what_of_a_layer_is_kept() {
        for f in ["tiles.0.pack", "index.json", "names/names.bin", "old/index.json", "old/tagix.3.bin", "old.2/names/words.post.0.bin", "old.1/names/index.json"] { assert!(wanted(f), "{f}"); }
        for f in ["old/tiles.0.pack", "old/names/names.bin", "old.1/kinds.0.pack", "old/keycounts.json.zst"] { assert!(!wanted(f), "{f}"); }
    }
    #[test]
    fn a_layer_replaced_stays_a_while() {
        let (mut gone, v) = (Default::default(), |s: &[&str]| s.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let (sent, keep) = (v(&["day-1", "day-2", "new-1"]), KEEP as i64);
        // (However long ago it was made: from when it's first not said.)
        assert!(unsaid(&mut gone, &sent, &v(&["day-1", "new-1"]), 9 * keep).is_empty());
        assert!(unsaid(&mut gone, &sent, &v(&["day-2"]), 9 * keep + 60).is_empty());
        assert!(unsaid(&mut gone, &sent, &v(&["day-2"]), 10 * keep + 60).is_empty());
        assert_eq!(unsaid(&mut gone, &sent, &v(&["day-2"]), 10 * keep + 61), v(&["day-1", "new-1"]));
    }
    #[test]
    fn a_minute_found() {
        // (Every 61 s, and two gone missing.)
        let state = |n: u64| Ok((n, 1000 + n as i64 * 61 + if n > 500 { 130 } else { 0 }));
        let newest = state(900).unwrap();
        for t in [1000 + 61 * 480, 1000 + 61 * 480 + 60, 1000 + 61 * 500 + 100, 1000 + 61 * 898 + 130, newest.1, newest.1 + 9] {
            let got = last_by(newest, t, state).unwrap();
            assert!(got.1 <= t && (got.0 == 900 || state(got.0 + 1).unwrap().1 > t), "{t}: {got:?}");
        }
        assert_eq!(said("#x\nsequenceNumber=7439250\ntimestamp=2026-12-31T19\\:47\\:06Z\n"), Some((7439250, secs("2026-12-31T19:47:06Z").unwrap())));
        assert_eq!(path(7439250), "007/439/250");
    }
    #[test]
    fn pieces_by_the_hour() {
        let p = |from: i64, to: i64| Piece { name: format!("{from}-{to}"), from, to };
        let of = [p(0, 7200), p(7200, 7500), p(7500, 10800), p(10800, 14400), p(14400, 14700), p(14700, 15000)];
        assert_eq!(hours(&of, 14400, 0).iter().map(|g| g.len()).collect::<Vec<_>>(), [1, 2, 1, 1, 1]);
        assert_eq!(hours(&of, 14400, 7200).len(), 4);
        assert_eq!(after(&of, 10800).unwrap().len(), 3);
        assert!(after(&of, 7300).is_err() && after(&[of[0].clone(), of[2].clone()], 0).is_err());
        assert!(after(&of, 15000).unwrap().is_empty());
    }
}
