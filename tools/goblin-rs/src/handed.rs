// SPDX-License-Identifier: AGPL-3.0-only
// What build hands on, as it decodes every tile of the GOB (Junctions::find), so that the steps
// after it needn't read it all again (#1248):
//   PINS=file     for themed (shared.rs): the cells of each tile's nodes that are features
//   STREETS=file  for crossings: each tile's named streets, and their points
// Each only with its variable set; a step given a file that isn't there, or is of another GOB,
// reads the GOB, to the same end.
// A file: MAGIC, the GOB's guid; each tile's bytes (zstd), as they came; then where each is
// (tip, place, length), how many, and MAGIC again.
use crate::archive::Archive;
use crate::bytes::{unzigzag, ByteReader};
use crate::relindex::put;
use crate::tile::{Str, Tile};
use rustc_hash::FxHashMap;
use std::fs::File;
use std::os::unix::fs::FileExt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

const MAGIC: &[u8; 8] = b"handed-1";

/// A file being written, by any thread, a tile at a time.
pub struct Out {
    path: String,
    file: File,
    end: AtomicU64,
    at: Mutex<Vec<(u32, u64, u32)>>,
}
impl Out {
    /// (Written beside its place, and put there once whole.)
    fn new(path: &str, guid: &str) -> Out {
        let file = File::create(format!("{path}.part")).unwrap_or_else(|e| panic!("{path}.part: {e}"));
        let head = [&MAGIC[..], guid.as_bytes()].concat();
        file.write_all_at(&head, 0).unwrap();
        Out { path: path.into(), file, end: AtomicU64::new(head.len() as u64), at: Mutex::new(Vec::new()) }
    }
    fn put(&self, tip: u32, raw: &[u8]) {
        let b = zstd::encode_all(raw, 1).unwrap();
        let at = self.end.fetch_add(b.len() as u64, Ordering::Relaxed);
        self.file.write_all_at(&b, at).unwrap();
        self.at.lock().unwrap().push((tip, at, b.len() as u32));
    }
    fn finish(self, tiles: usize) {
        let (at, end) = (self.at.into_inner().unwrap(), self.end.into_inner());
        let part = format!("{}.part", self.path);
        if at.len() != tiles {
            println!("{}: {} of {tiles} tiles seen: not kept, so the GOB is read again for it", self.path, at.len());
            let _ = std::fs::remove_file(part);
            return;
        }
        let mut tail = Vec::with_capacity(16 * at.len() + 16);
        for (tip, at, n) in &at {
            tail.extend(tip.to_le_bytes());
            tail.extend(at.to_le_bytes());
            tail.extend(n.to_le_bytes());
        }
        tail.extend((at.len() as u64).to_le_bytes());
        tail.extend(MAGIC);
        self.file.write_all_at(&tail, end).unwrap();
        std::fs::rename(part, &self.path).unwrap();
        println!("{}: {:.0} MB", self.path, (end + tail.len() as u64) as f64 / 1e6);
    }
}

/// What build hands on, each if asked for.
pub struct Handing {
    pins: Option<Out>,
    streets: Option<Out>,
}
/// The GOB's tiles that have something in them. (A compact GOB's others have size 0.)
fn full(gob: &Archive) -> usize {
    gob.all_tips().iter().filter(|t| gob.tiles.get(t).is_some_and(|t| t.size > 0)).count()
}
impl Handing {
    pub fn new(gob: &Archive) -> Handing {
        let out = |k: &str| {
            let path = std::env::var(k).ok().filter(|v| !v.is_empty())?;
            // (One from a build before.)
            let _ = std::fs::remove_file(&path);
            Some(Out::new(&path, &gob.header.guid))
        };
        Handing { pins: out("PINS"), streets: out("STREETS") }
    }
    /// A tile as it's decoded: its nodes; and what street() put in `streets` of its ways.
    pub fn tile(&self, tip: u32, t: &Tile, streets: &[u8]) {
        if let Some(o) = &self.pins {
            o.put(tip, &crate::shared::pins_of(t));
        }
        if let Some(o) = &self.streets {
            o.put(tip, streets);
        }
    }
    /// A way, if it's a named street: its name and its points, as the tile has them.
    pub fn street(&self, out: &mut Vec<u8>, t: &Tile, i: usize, tags: &[(Str, Str)]) {
        if self.streets.is_none() {
            return;
        }
        let get = |k: &str| tags.iter().find(|x| &*x.0 == k).map(|x| &*x.1);
        let (Some(h), Some(name)) = (get("highway"), get("name")) else { return };
        if !crate::crossings::is_street(h, name) || t.is_area(i) {
            return;
        }
        let Some((x, y, geom)) = t.way_geom(i) else { return };
        put(out, name.len() as u64);
        out.extend_from_slice(name.as_bytes());
        let zig = |v: i32| ((v as i64) << 1 ^ (v as i64) >> 63) as u64;
        put(out, zig(x));
        put(out, zig(y));
        out.extend_from_slice(&geom);
    }
    pub fn finish(self, gob: &Archive) {
        let n = if self.pins.is_some() || self.streets.is_some() { full(gob) } else { 0 };
        self.pins.into_iter().chain(self.streets).for_each(|o| o.finish(n));
    }
}

/// Each street of a tile's bytes: its name, its first point, and its points (coords_of's).
pub fn each_street(b: &[u8], mut f: impl FnMut(&str, i32, i32, &[u8])) {
    let mut r = ByteReader::new(b, 0);
    while r.p < b.len() {
        let n = r.varint() as usize;
        let name = std::str::from_utf8(&b[r.p..r.p + n]).unwrap();
        r.p += n;
        let (x, y) = (unzigzag(r.varint()) as i32, unzigzag(r.varint()) as i32);
        let at = r.p;
        let n = r.varint();
        r.skip_varints(2 * n);
        f(name, x, y, &b[at..r.p]);
    }
}

/// A file read.
pub struct Held {
    file: File,
    at: FxHashMap<u32, (u64, u32)>,
}
impl Held {
    /// The file a variable names. None: it has none, or it isn't there, whole and of this GOB.
    pub fn open(var: &str, guid: &str) -> Option<Held> {
        let path = std::env::var(var).ok().filter(|v| !v.is_empty())?;
        let held = Held::read(&path, guid);
        if held.is_none() {
            eprintln!("{var}={path}: not there, or not this GOB's: the GOB read for it");
        }
        held
    }
    fn read(path: &str, guid: &str) -> Option<Held> {
        let file = File::open(path).ok()?;
        let size = file.metadata().ok()?.len();
        let some = |at: u64, n: usize| { let mut b = vec![0; n]; file.read_exact_at(&mut b, at).ok()?; Some(b) };
        let head = some(0, 8 + guid.len())?;
        let tail = some(size.checked_sub(16)?, 16)?;
        if &head[..8] != MAGIC || &head[8..] != guid.as_bytes() || &tail[8..] != MAGIC {
            return None;
        }
        let n = u64::from_le_bytes(tail[..8].try_into().unwrap());
        let dir = some(size.checked_sub(16 + n.checked_mul(16)?)?, 16 * n as usize)?;
        let at = dir.chunks_exact(16).map(|e| (u32::from_le_bytes(e[..4].try_into().unwrap()), (u64::from_le_bytes(e[4..12].try_into().unwrap()), u32::from_le_bytes(e[12..].try_into().unwrap())))).collect();
        Some(Held { file, at })
    }
    /// A tile's bytes: none, of one with nothing in it.
    pub fn tile(&self, tip: u32) -> Vec<u8> {
        let Some(&(at, n)) = self.at.get(&tip) else { return Vec::new() };
        let mut b = vec![0; n as usize];
        self.file.read_exact_at(&mut b, at).unwrap();
        zstd::decode_all(&b[..]).unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_file_whole_and_of_its_gob_is_read_back() {
        let path = std::env::temp_dir().join(format!("handed-{}", std::process::id()));
        let path = path.to_str().unwrap();
        let guid = "0123456789abcdef0123456789abcdef";
        let some = |tiles: usize| {
            let o = Out::new(path, guid);
            o.put(7, b"seven");
            o.put(3, b"");
            o.finish(tiles);
        };
        // (A tile not seen: no file.)
        some(3);
        assert!(Held::read(path, guid).is_none());
        some(2);
        let h = Held::read(path, guid).unwrap();
        assert_eq!((h.tile(7), h.tile(3), h.tile(9)), (b"seven".to_vec(), vec![], vec![]));
        assert!(Held::read(path, "another").is_none());
        // (Cut short.)
        let b = std::fs::read(path).unwrap();
        std::fs::write(path, &b[..b.len() - 1]).unwrap();
        assert!(Held::read(path, guid).is_none());
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn streets_one_after_another() {
        let mut b = Vec::new();
        for (name, x) in [("King Street", -5), ("東京", i32::MIN)] {
            put(&mut b, name.len() as u64);
            b.extend(name.as_bytes());
            put(&mut b, ((x as i64) << 1 ^ (x as i64) >> 63) as u64);
            put(&mut b, 18);
            b.extend([2, 1, 2, 0x83, 1, 4]); // (two points' deltas)
        }
        let mut got = Vec::new();
        each_street(&b, |n, x, y, g| got.push((n.to_string(), x, y, g.to_vec())));
        assert_eq!(got, [("King Street".into(), -5, 9, vec![2, 1, 2, 0x83, 1, 4]), ("東京".into(), i32::MIN, 9, vec![2, 1, 2, 0x83, 1, 4])]);
    }
}
