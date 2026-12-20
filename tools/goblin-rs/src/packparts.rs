// SPDX-License-Identifier: AGPL-3.0-only
// A goblin sidecar's tile pack, in parts or whole (js/goblin/parts.js): reads of it by
// offset in the whole. A tile too big for one part is cut across several (#534), so a
// read may span two or more: each part's bytes of it, one after another.

use std::os::unix::fs::FileExt;

pub struct PackParts {
    /// (path, start): each part's file, and its first byte's offset in the whole.
    pub list: Vec<(String, u64)>,
}

/// A sidecar's index.json `parts`, as written in it, or (#584: { file, count }, its tiles in
/// tiles.bin) as its file, tiles.parts.json, has them: their starts. Null if neither.
pub fn parts_value(dir: &str, index: &serde_json::Value) -> serde_json::Value {
    match index.get("parts") {
        Some(p) if p.get("file").is_some() => {
            let f = format!("{dir}/{}", p["file"].as_str().unwrap());
            serde_json::from_str(&std::fs::read_to_string(&f).unwrap_or_else(|e| panic!("{f}: {e}"))).unwrap_or_else(|e| panic!("{f}: {e}"))
        }
        Some(p) => p.clone(),
        None => serde_json::Value::Null,
    }
}

impl PackParts {
    /// From a sidecar's index.json: `parts` (their starts, as written, or { file, start }s),
    /// or one `pack`. None if neither.
    pub fn of_index(dir: &str, index: &serde_json::Value) -> Option<PackParts> {
        let parts = parts_value(dir, index);
        let list = match (parts.as_array(), index.get("pack").and_then(|p| p.as_str())) {
            (Some(ps), _) => ps
                .iter()
                .enumerate()
                .map(|(i, p)| match p.as_u64() {
                    Some(start) => (format!("{dir}/tiles.{i}.pack"), start),
                    None => (format!("{dir}/{}", p["file"].as_str().unwrap()), p["start"].as_u64().unwrap()),
                })
                .collect(),
            (None, Some(pack)) => vec![(format!("{dir}/{pack}"), 0)],
            _ => return None,
        };
        Some(PackParts { list })
    }

    /// The index of the part holding byte `at`: the last that starts at or before it.
    pub fn index_at(&self, at: u64) -> usize {
        self.list.partition_point(|p| p.1 <= at).max(1) - 1
    }

    /// Where part i ends (the next one's start; u64::MAX for the last).
    pub fn end_of(&self, i: usize) -> u64 {
        self.list.get(i + 1).map_or(u64::MAX, |p| p.1)
    }

    /// `n` bytes from `at`, in as many parts as they span. (A file opened for each read: the
    /// planet's pack has thousands of parts, past the open files allowed.)
    pub fn read(&self, at: u64, n: u64) -> Vec<u8> {
        let mut out = vec![0u8; n as usize];
        let (mut pos, end) = (at, at + n);
        while pos < end {
            let i = self.index_at(pos);
            let stop = end.min(self.end_of(i));
            let (path, start) = &self.list[i];
            let f = std::fs::File::open(path).unwrap_or_else(|e| panic!("{path}: {e}"));
            let into = &mut out[(pos - at) as usize..(stop - at) as usize];
            f.read_exact_at(into, pos - start).unwrap_or_else(|e| panic!("{path}: reading {} bytes at {}: {e}", stop - pos, pos - start));
            pos = stop;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_read_across_parts() {
        let dir = std::env::temp_dir().join(format!("packparts-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_str().unwrap();
        let whole: Vec<u8> = (0..100u8).collect();
        // Parts of 10, 5 and 85 bytes.
        std::fs::write(format!("{d}/tiles.0.pack"), &whole[0..10]).unwrap();
        std::fs::write(format!("{d}/tiles.1.pack"), &whole[10..15]).unwrap();
        std::fs::write(format!("{d}/tiles.2.pack"), &whole[15..]).unwrap();
        let p = PackParts::of_index(d, &serde_json::json!({ "parts": [0, 10, 15] })).unwrap();
        assert_eq!(p.read(3, 4), whole[3..7]);
        assert_eq!(p.read(8, 10), whole[8..18]);
        assert_eq!(p.read(0, 100), whole);
        assert_eq!(p.read(15, 85), whole[15..]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
