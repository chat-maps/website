// SPDX-License-Identifier: AGPL-3.0-only
// FREE_GOB=GB: a build on a small disk (a GitHub runner's). The GOB's tiles are given back to the
// disk once they're built, all but the last so many GB of them, as the sidecar grows: the planet's
// 73 GB and 87 GB needn't both fit. A tile wanted again after that (a neighbour's area, a
// relation's far member) is read from GOB_AGAIN: the address the GOB came from, or another copy's path.
//
// It ruins the GOB: GOB.freed, beside it, says so first, and a build doesn't start from one.

use crate::archive::{Archive, Entry};
use crate::bytes::unseal_chunk;
use rustc_hash::FxHashSet;
use std::collections::VecDeque;
use std::fs::File;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};

enum Again {
    Copy(File),
    /// Its address, and its ETag at the start: another file's there since, its tiles aren't these.
    Url(reqwest::blocking::Client, String, String),
}

pub struct Freeing {
    file: File,
    keep: u64,
    again: Again,
    /// Built, not freed yet, in order; and their bytes.
    built: Mutex<(VecDeque<(u32, Entry)>, u64)>,
    freed: RwLock<FxHashSet<u32>>,
    bytes: AtomicU64,
    reads: AtomicU64,
    read_bytes: AtomicU64,
}

fn marker(gob: &str) -> String {
    format!("{gob}.freed")
}

/// The GOB opened to build from: with FREE_GOB, to be freed as it goes.
pub fn open(path: &str) -> Result<Archive, String> {
    if std::path::Path::new(&marker(path)).exists() {
        return Err(format!("{path}: a build with FREE_GOB freed its tiles ({}): download it again", marker(path)));
    }
    let mut gob = Archive::open(path)?;
    if let Some(gb) = std::env::var("FREE_GOB").ok().filter(|v| !v.is_empty()) {
        let gb: f64 = gb.parse().map_err(|_| format!("FREE_GOB={gb}: how many GB of built tiles to keep"))?;
        let from = std::env::var("GOB_AGAIN").map_err(|_| "FREE_GOB needs GOB_AGAIN: the GOB's address, or another copy's path, for the tiles wanted again")?;
        gob.freeing = Some(Freeing::new(path, &from, (gb.max(0.0) * 1e9) as u64, &gob)?);
    }
    Ok(gob)
}

impl Freeing {
    fn new(path: &str, from: &str, keep: u64, gob: &Archive) -> Result<Freeing, String> {
        let again = if from.starts_with("http://") || from.starts_with("https://") {
            let client = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(120)).user_agent("goblin-rs").build().map_err(|e| e.to_string())?;
            // (Its first bytes: is it this GOB?)
            let r = client.get(from).header("Range", "bytes=0-63").send().and_then(|r| r.error_for_status()).map_err(|e| format!("GOB_AGAIN: {e}"))?;
            let tag = r.headers().get("etag").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
            if r.status().as_u16() != 206 {
                return Err(format!("GOB_AGAIN: {from} doesn't serve ranges"));
            }
            same(&r.bytes().map_err(|e| e.to_string())?, gob)?;
            Again::Url(client, from.into(), tag)
        } else {
            let f = File::open(from).map_err(|e| format!("GOB_AGAIN: {from}: {e}"))?;
            same(&read_at(&f, 0, 64).map_err(|e| format!("GOB_AGAIN: {from}: {e}"))?, gob)?;
            Again::Copy(f)
        };
        let file = std::fs::OpenOptions::new().write(true).open(path).map_err(|e| format!("{path}: {e}"))?;
        // (A copy that's this very file would be freed too.)
        if let Again::Copy(f) = &again {
            use std::os::unix::fs::MetadataExt;
            let id = |f: &File| f.metadata().map(|m| (m.dev(), m.ino())).map_err(|e| e.to_string());
            if id(f)? == id(&file)? {
                return Err("GOB_AGAIN is the GOB itself: another copy of it, or its address".into());
            }
        }
        std::fs::write(marker(path), "").map_err(|e| e.to_string())?;
        println!("the GOB's tiles freed once built, but the last {:.1} GB", keep as f64 / 1e9);
        Ok(Freeing { file, keep, again, built: Default::default(), freed: Default::default(), bytes: AtomicU64::new(0), reads: AtomicU64::new(0), read_bytes: AtomicU64::new(0) })
    }

    pub fn is_freed(&self, tip: u32) -> bool {
        self.freed.read().unwrap().contains(&tip)
    }

    /// A tile's built: those built longest ago are freed, down to FREE_GOB.
    pub fn built(&self, tip: u32, e: Entry) {
        let mut go = Vec::new();
        {
            let mut b = self.built.lock().unwrap();
            b.0.push_back((tip, e));
            b.1 += e.size as u64;
            while b.1 > self.keep {
                let old = b.0.pop_front().unwrap();
                b.1 -= old.1.size as u64;
                go.push(old);
            }
        }
        self.free(&go);
    }

    fn free(&self, tiles: &[(u32, Entry)]) {
        self.freed.write().unwrap().extend(tiles.iter().map(|t| t.0));
        for (_, e) in tiles {
            punch(&self.file, e.offset, e.size as u64).unwrap_or_else(|e| panic!("FREE_GOB: the GOB's tiles can't be freed on this disk: {e}"));
            self.bytes.fetch_add(e.size as u64, Ordering::Relaxed);
        }
    }

    /// All built: the rest freed. (What the steps after want of it is its header, and what the build handed on.)
    pub fn finish(&self) {
        let rest: Vec<(u32, Entry)> = self.built.lock().unwrap().0.drain(..).collect();
        self.free(&rest);
        println!("the GOB's tiles freed: {:.1} GB; {} reads again of those, {:.1} MB", self.bytes.load(Ordering::Relaxed) as f64 / 1e9, self.reads.load(Ordering::Relaxed), self.read_bytes.load(Ordering::Relaxed) as f64 / 1e6);
    }

    /// A freed tile, read again. (Or the build stops: without it, features would be missing.)
    pub fn again(&self, tip: u32, e: Entry) -> Vec<u8> {
        self.reads.fetch_add(1, Ordering::Relaxed);
        self.read_bytes.fetch_add(e.size as u64, Ordering::Relaxed);
        let mut last = String::new();
        for n in 0..6 {
            if n > 0 {
                std::thread::sleep(std::time::Duration::from_secs(1 << n));
            }
            match self.fetch(e).and_then(|b| unseal_chunk(&b, true)) {
                Ok(b) => return b,
                Err(e) => last = e,
            }
        }
        panic!("the GOB's tile {tip}, freed, can't be read again: {last}");
    }

    fn fetch(&self, e: Entry) -> Result<Vec<u8>, String> {
        match &self.again {
            Again::Copy(f) => read_at(f, e.offset, e.size as usize).map_err(|e| e.to_string()),
            Again::Url(client, url, tag) => {
                let r = client.get(url).header("Range", format!("bytes={}-{}", e.offset, e.offset + e.size as u64 - 1)).send().and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
                let now = r.headers().get("etag").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                assert!(now == *tag, "{url} is another file now (a newer GOB, published since this build began): start again");
                Ok(r.bytes().map_err(|e| e.to_string())?.to_vec())
            }
        }
    }
}

fn read_at(f: &File, at: u64, len: usize) -> std::io::Result<Vec<u8>> {
    let mut b = vec![0; len];
    std::os::unix::fs::FileExt::read_exact_at(f, &mut b, at)?;
    Ok(b)
}

/// Its header's GUID: the GOB's own.
fn same(head: &[u8], gob: &Archive) -> Result<(), String> {
    let guid: String = head.get(8..24).unwrap_or(&[]).iter().map(|b| format!("{b:02x}")).collect();
    if guid == gob.header.guid { Ok(()) } else { Err("GOB_AGAIN is another GOB".into()) }
}

/// Its bytes given back to the disk: read as zeros from now on, the file as long as it was.
#[cfg(all(target_os = "linux", target_pointer_width = "64"))]
fn punch(f: &File, at: u64, len: u64) -> std::io::Result<()> {
    // (The C library's, which every Rust program here has: not a crate more.)
    extern "C" {
        fn fallocate(fd: i32, mode: i32, offset: i64, len: i64) -> i32;
    }
    const KEEP_SIZE: i32 = 1;
    const PUNCH_HOLE: i32 = 2;
    // SAFETY: a system call on a file we hold open; it touches no memory of ours.
    if unsafe { fallocate(std::os::fd::AsRawFd::as_raw_fd(f), KEEP_SIZE | PUNCH_HOLE, at as i64, len as i64) } == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}
#[cfg(not(all(target_os = "linux", target_pointer_width = "64")))]
fn punch(_: &File, _: u64, _: u64) -> std::io::Result<()> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "only on Linux"))
}

#[cfg(all(test, target_os = "linux", target_pointer_width = "64"))]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::fs::MetadataExt;

    /// Two tiles, 1 and 2, 1 MB each, and 3, empty: as in a slice.
    fn gob(dir: &std::path::Path) -> (String, Archive) {
        let mut bytes: Vec<u8> = (0..64).collect();
        let mut tiles = std::collections::HashMap::new();
        for tip in [1u32, 2] {
            let body: Vec<u8> = (0..1u32 << 20).map(|i| (i.wrapping_mul(2654435761).wrapping_add(tip) >> 13) as u8).collect();
            let mut z = vec![0; body.len() * 2];
            let n = libdeflater::Compressor::new(libdeflater::CompressionLvl::fastest()).deflate_compress(&body, &mut z).unwrap();
            tiles.insert(tip, Entry { offset: bytes.len() as u64, size: 8 + n as u32 });
            bytes.extend((body.len() as u32).to_le_bytes());
            bytes.extend(crc32c::crc32c(&body).to_le_bytes());
            bytes.extend(&z[..n]);
        }
        tiles.insert(3, Entry { offset: bytes.len() as u64, size: 0 });
        let path = dir.join("a.gob").to_str().unwrap().to_string();
        std::fs::write(&path, &bytes).unwrap();
        std::fs::write(dir.join("b.gob"), &bytes).unwrap();
        let guid = bytes[8..24].iter().map(|b| format!("{b:02x}")).collect();
        let header = crate::archive::Header { guid, tile_count: 3, revision: 0, timestamp: 0, metadata_chunk_size: 0 };
        let meta = crate::archive::Meta { zoom_levels: 0, tile_index: Vec::new(), strings: Vec::new() };
        let file = File::open(&path).unwrap();
        (path, Archive { file, header, tiles, order: vec![1, 2, 3], total_size: bytes.len() as u64, meta, info: Default::default(), freeing: None })
    }

    /// b.gob, by ranges, over HTTP: its address.
    fn serve(path: std::path::PathBuf) -> String {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("http://{}/b.gob", l.local_addr().unwrap());
        std::thread::spawn(move || {
            let all = std::fs::read(path).unwrap();
            for s in l.incoming() {
                let mut s = s.unwrap();
                let lines: Vec<String> = BufReader::new(s.try_clone().unwrap()).lines().map(|l| l.unwrap()).take_while(|l| !l.is_empty()).collect();
                let range = lines.iter().find_map(|l| l.to_lowercase().strip_prefix("range: bytes=").map(str::to_string)).unwrap();
                let (a, b) = range.split_once('-').unwrap();
                let part = &all[a.parse().unwrap()..=b.parse::<usize>().unwrap()];
                write!(s, "HTTP/1.1 206 Partial Content\r\nETag: \"x\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", part.len()).unwrap();
                s.write_all(part).unwrap();
            }
        });
        at
    }

    #[test]
    fn tiles_freed_and_read_again() {
        for over_http in [false, true] {
            let dir = std::env::temp_dir().join(format!("gobfree-{}-{over_http}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let (path, mut g) = gob(&dir);
            let was = [1, 2].map(|t| g.tile_bytes(t).unwrap());
            assert!(Freeing::new(&path, &path, 0, &g).is_err(), "itself is no other copy");
            let from = if over_http { serve(dir.join("b.gob")) } else { dir.join("b.gob").to_str().unwrap().to_string() };
            let blocks = || std::fs::metadata(&path).unwrap().blocks();
            let before = blocks();
            // (Room for one: the first built is freed, the second kept.)
            g.freeing = Some(Freeing::new(&path, &from, g.tiles[&2].size as u64, &g).unwrap());
            for t in [1, 2] {
                g.freeing.as_ref().unwrap().built(t, g.tiles[&t]);
            }
            let f = g.freeing.as_ref().unwrap();
            assert!(f.is_freed(1) && !f.is_freed(2));
            assert!(blocks() < before * 2 / 3, "{} of {before} blocks", blocks());
            assert!([1, 2].map(|t| g.tile_bytes(t).unwrap()) == was);
            assert_eq!(f.reads.load(Ordering::Relaxed), 1);
            assert!(g.tile_bytes(3).is_err(), "an empty tile's still an error, not read again");
            f.finish();
            assert!([1, 2].map(|t| g.tile_bytes(t).unwrap()) == was);
            assert!(open(&path).is_err_and(|e| e.contains("download it again")));
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}
