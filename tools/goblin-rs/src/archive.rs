// SPDX-License-Identifier: AGPL-3.0-only
// GOB archive structure (js/gob/archive.js): header, tile catalog, metadata
// (settings, tile index, global strings), and the tile-pyramid walk.

use crate::bytes::{unseal_chunk, ByteReader};
use crate::mercator::{column_from_x, row_from_y, tile_bounds, Box};
use std::collections::HashMap;
use std::fs::File;
use std::os::unix::fs::FileExt;

const MAGIC: u32 = 0xe0f6b060;
const HEADER_SIZE: usize = 64;

pub struct Header {
    pub guid: String,
    pub tile_count: u32,
    pub revision: u32,
    pub timestamp: i64,
    pub metadata_chunk_size: u32,
}

/// The header's timestamp, in milliseconds. The planet's GOB writes milliseconds; OpenPlanetData's
/// regional GOBs write seconds (#807). Seconds since 1970 stay below 10^11 until the year 5138,
/// and milliseconds pass it in 1973, so a smaller number is taken as seconds.
pub fn millis(raw: i64) -> i64 {
    if raw.abs() < 100_000_000_000 { raw * 1000 } else { raw }
}

/// A GOB's timestamp, in milliseconds, by its first bytes alone (for builds.rs, before it's downloaded).
pub fn dated(h: &[u8]) -> Result<i64, String> {
    if h.len() < 48 || u32le(h, 0) != MAGIC {
        return Err("GOB: not a Geo-Object Bundle (bad magic)".into());
    }
    let major = u16le(h, 4);
    if major != 2 {
        return Err(format!("GOB: unsupported format version {major}"));
    }
    Ok(millis(i64::from_le_bytes(h[40..48].try_into().unwrap())))
}

#[cfg(test)]
mod millis_tests {
    use super::millis;
    #[test]
    fn seconds_and_millis() {
        assert_eq!(millis(1_797_181_981), 1_797_181_981_000); // a regional GOB: 2026-12-13
        assert_eq!(millis(1_797_181_981_000), 1_797_181_981_000); // the planet's
    }
}

#[derive(Clone, Copy)]
pub struct Entry {
    pub offset: u64,
    pub size: u32,
}

#[derive(Clone, Copy, Debug)]
pub struct TileInfo {
    pub tip: u32,
    pub zoom: u32,
    pub col: i64,
    pub row: i64,
    pub bounds: Box,
}

pub struct Meta {
    pub zoom_levels: u16,
    pub tile_index: Vec<u32>,
    pub strings: Vec<String>,
}

pub struct Archive {
    pub file: File,
    pub header: Header,
    /// tip -> where its sealed chunk is, in catalog order.
    pub tiles: HashMap<u32, Entry>,
    pub order: Vec<u32>,
    pub total_size: u64,
    pub meta: Meta,
    /// Every tile in the pyramid, by tip.
    pub info: HashMap<u32, TileInfo>,
    /// With FREE_GOB, its tiles given back to the disk as they're built (gobfree.rs).
    pub freeing: Option<crate::gobfree::Freeing>,
}

fn u16le(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(b[at..at + 2].try_into().unwrap())
}
fn u32le(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}

impl Archive {
    pub fn open(path: &str) -> Result<Archive, String> {
        let file = File::open(path).map_err(|e| format!("{path}: {e}"))?;
        let mut h = vec![0u8; HEADER_SIZE];
        file.read_exact_at(&mut h, 0).map_err(|e| e.to_string())?;
        let timestamp = dated(&h)?;
        let header = Header {
            guid: h[8..24].iter().map(|b| format!("{b:02x}")).collect(),
            tile_count: u32le(&h, 28),
            revision: u32le(&h, 36),
            timestamp,
            metadata_chunk_size: u32le(&h, 48),
        };
        let n = header.tile_count as usize;
        let payload = HEADER_SIZE + 8 * n;
        let mut cat = vec![0u8; payload + 4];
        file.read_exact_at(&mut cat, 0).map_err(|e| e.to_string())?;
        if crc32c::crc32c(&cat[..payload]) != u32le(&cat, payload) {
            return Err("GOB: catalog checksum mismatch".into());
        }
        let mut tiles = HashMap::with_capacity(n);
        let mut order = Vec::with_capacity(n);
        let mut offset = (payload + 4) as u64 + header.metadata_chunk_size as u64;
        for i in 0..n {
            let tip = u32le(&cat, HEADER_SIZE + 8 * i);
            let size = u32le(&cat, HEADER_SIZE + 8 * i + 4);
            tiles.insert(tip, Entry { offset, size });
            order.push(tip);
            offset += size as u64;
        }
        let mut sealed = vec![0u8; header.metadata_chunk_size as usize];
        file.read_exact_at(&mut sealed, (payload + 4) as u64).map_err(|e| e.to_string())?;
        let meta = parse_metadata(&unseal_chunk(&sealed, true)?)?;
        let mut info = HashMap::new();
        let world = Box { min_x: -(1i64 << 31), min_y: -(1i64 << 31), max_x: (1i64 << 31) - 1, max_y: (1i64 << 31) - 1 };
        walk_tile_index(&meta.tile_index, meta.zoom_levels, &world, &mut |t| {
            info.insert(t.tip, t);
        });
        Ok(Archive { file, header, tiles, order, total_size: offset, meta, info, freeing: None })
    }

    /// A tile's body, inflated (and checked).
    pub fn tile_bytes(&self, tip: u32) -> Result<Vec<u8>, String> {
        let e = self.tiles.get(&tip).ok_or_else(|| format!("GOB: no tile with tip {tip}"))?;
        let here = || {
            let mut sealed = vec![0u8; e.size as usize];
            self.file.read_exact_at(&mut sealed, e.offset).map_err(|e| e.to_string())?;
            unseal_chunk(&sealed, true)
        };
        match &self.freeing {
            None => here(),
            Some(f) if f.is_freed(tip) => Ok(f.again(tip, *e)),
            // (Or freed while it was read, which its checksum shows. Another's error is its own: a slice's empty tiles.)
            Some(f) => here().or_else(|err| if f.is_freed(tip) { Ok(f.again(tip, *e)) } else { Err(err) }),
        }
    }

    /// Every tile in the pyramid, in the order js/gob/archive.js allTiles gives
    /// (the walk's: parents before children).
    pub fn all_tips(&self) -> Vec<u32> {
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let world = Box { min_x: -(1i64 << 31), min_y: -(1i64 << 31), max_x: (1i64 << 31) - 1, max_y: (1i64 << 31) - 1 };
        walk_tile_index(&self.meta.tile_index, self.meta.zoom_levels, &world, &mut |t| {
            // (A Map's keys: in first-insertion order.)
            if seen.insert(t.tip) {
                out.push(t.tip);
            }
        });
        out
    }
}

fn parse_metadata(bytes: &[u8]) -> Result<Meta, String> {
    let mut r = ByteReader::new(bytes, 0);
    let (mut zoom_levels, mut tile_index, mut strings) = (None, None, None);
    while r.remaining() > 0 {
        let ty = r.u8();
        let size = r.varint() as usize;
        let body = &bytes[r.p..r.p + size];
        r.p += size;
        match ty {
            2 => zoom_levels = Some(u16le(body, 0)),
            3 => tile_index = Some(body.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect()),
            4 => {
                let count = u16le(body, 0) as usize;
                let mut sr = ByteReader::new(body, 2);
                strings = Some((0..count).map(|_| sr.short_string()).collect());
            }
            _ => {}
        }
    }
    match (zoom_levels, tile_index, strings) {
        (Some(zoom_levels), Some(tile_index), Some(strings)) => Ok(Meta { zoom_levels, tile_index, strings }),
        _ => Err("GOB: metadata is missing required sections".into()),
    }
}

fn level_steps(zoom_levels: u16) -> Vec<(u32, u32)> {
    let mut levels = Vec::new();
    let mut z = (zoom_levels as u32) >> 1;
    let mut zoom = 0;
    while z != 0 {
        let mut step = 1;
        while z & 1 == 0 {
            z >>= 1;
            step += 1;
        }
        zoom += step;
        levels.push((zoom, step));
        z >>= 1;
    }
    levels
}

/// Visit every tile in the pyramid that intersects `bx`, parents before children.
pub fn walk_tile_index(index: &[u32], zoom_levels: u16, bx: &Box, f: &mut dyn FnMut(TileInfo)) {
    let levels = level_steps(zoom_levels);
    fn visit(index: &[u32], levels: &[(u32, u32)], bx: &Box, f: &mut dyn FnMut(TileInfo), tip: u32, zoom: u32, col: i64, row: i64, depth: usize) {
        f(TileInfo { tip, zoom, col, row, bounds: tile_bounds(zoom, col, row) });
        if depth >= levels.len() {
            return;
        }
        let (child_zoom, step) = levels[depth];
        let extent = 1i64 << step;
        let lo = index[tip as usize + 1];
        let hi = if step == 3 { index[tip as usize + 2] } else { 0 };
        let first = tip + if step == 3 { 3 } else { 2 };
        let left = col << step;
        let top = row << step;
        let c0 = (column_from_x(bx.min_x, child_zoom) - left).max(0);
        let c1 = (column_from_x(bx.max_x, child_zoom) - left).min(extent - 1);
        let r0 = (row_from_y(bx.max_y, child_zoom) - top).max(0);
        let r1 = (row_from_y(bx.min_y, child_zoom) - top).min(extent - 1);
        for r in r0..=r1 {
            for c in c0..=c1 {
                let n = ((r << step) + c) as u32;
                let present = if n < 32 { (lo >> n) & 1 } else { (hi >> (n - 32)) & 1 };
                if present == 0 {
                    continue;
                }
                let entry = if n < 32 {
                    if n == 0 { 0 } else { (lo << (32 - n)).count_ones() }
                } else {
                    lo.count_ones() + if n == 32 { 0 } else { (hi << (64 - n)).count_ones() }
                };
                let mut child_tip = first + entry;
                let v = index[child_tip as usize];
                let has_children = v & 3 == 1;
                if has_children {
                    child_tip = (child_tip as i64 + (((v as i32) ^ 1) >> 2) as i64) as u32;
                }
                let ccol = left + c;
                let crow = top + r;
                if has_children {
                    visit(index, levels, bx, f, child_tip, child_zoom, ccol, crow, depth + 1);
                } else {
                    f(TileInfo { tip: child_tip, zoom: child_zoom, col: ccol, row: crow, bounds: tile_bounds(child_zoom, ccol, crow) });
                }
            }
        }
    }
    visit(index, &levels, bx, f, 1, 0, 0, 0, 0);
}
