// SPDX-License-Identifier: AGPL-3.0-only
//! A layer as one file (#640): NAME.layer. Uploaded at once, and what every query of it reads first, at its front, is one request.
//!   "furflay1"; u32: how long what follows is; then for each file, u16: its name's length, its name, u64: its own length.
//!   Then the files, one after another, in that order. (Numbers: the low byte first.)
//! How much of it is worth reading first is said by latest.json. (Read by tools/sql-rs too.)
use std::collections::HashMap;

pub const MAGIC: &[u8; 8] = b"furflay1";
/// What goes before the files.
#[allow(dead_code)] // (tools/sql-rs only reads.)
pub fn head(files: &[(String, u64)]) -> Vec<u8> {
    let mut o = vec![];
    for (n, len) in files { o.extend((n.len() as u16).to_le_bytes()); o.extend(n.as_bytes()); o.extend(len.to_le_bytes()) }
    [&MAGIC[..], &(o.len() as u32).to_le_bytes(), &o].concat()
}
/// Where in it each file is: from, and how long. None: it isn't one, or isn't all of its head.
#[allow(dead_code)] // (goblin-rs only writes, but for its test.)
pub fn places(b: &[u8]) -> Option<HashMap<String, (u64, u64)>> {
    let n = u32::from_le_bytes(b.strip_prefix(MAGIC)?.get(..4)?.try_into().ok()?) as usize;
    let mut h = b.get(12..12usize.checked_add(n)?)?;
    let (mut at, mut all) = (12 + n as u64, HashMap::new());
    while !h.is_empty() {
        let l = u16::from_le_bytes(h.get(..2)?.try_into().ok()?) as usize;
        let (name, len) = (std::str::from_utf8(h.get(2..2 + l)?).ok()?, u64::from_le_bytes(h.get(2 + l..10 + l)?.try_into().ok()?));
        all.insert(name.to_string(), (at, len));
        at = at.checked_add(len)?;
        h = &h[10 + l..];
    }
    Some(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_head_read_back() {
        let h = head(&[("index.json".into(), 5), ("old/tiles.0.pack".into(), 0), ("é".into(), 1 << 40)]);
        let (n, got) = (h.len() as u64, places(&h).unwrap());
        assert_eq!((got["index.json"], got["old/tiles.0.pack"], got["é"], got.len()), ((n, 5), (n + 5, 0), (n + 5, 1 << 40), 3));
        assert!(places(&h[..h.len() - 1]).is_none() && places(b"furflay2\0\0\0\0").is_none() && places(b"").is_none());
    }
}
