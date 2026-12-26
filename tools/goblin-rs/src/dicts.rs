// SPDX-License-Identifier: AGPL-3.0-only
// The packs' dictionaries (#931): what a theme's pieces, a tile's heads and the by-kind
// copy's blocks often say, 32 kB each, so a piece needn't say it again. Given to the build,
// not made by it (DICTS: a folder of them, as train writes; none: packs without): the same
// ones from build to build, so a piece whose records are the same is the same bytes (#432).
// Each goes beside the packs, dicts/ID.zdict, ID what its frames say, and index.json's
// `dictionaries` lists them (js/goblin/index.js), so any build is read with its own.
// None trained for buildings, way names and huge shapes, mostly coordinates: under 0.6%
// smaller.
use std::sync::OnceLock;

/// What it's for (a theme, themed.rs THEMES; "heads"; "kinds"), its id, its bytes.
type Dict = (String, u32, Vec<u8>);
static DICTS: OnceLock<Vec<Dict>> = OnceLock::new();

pub fn all() -> &'static [Dict] {
    DICTS.get().map_or(&[], |d| d)
}

fn load(index: &str, dir: &str) -> Vec<Dict> {
    listed(&serde_json::from_slice(&std::fs::read(index).unwrap_or_else(|e| panic!("{index}: {e}"))).unwrap(), dir)
}
/// Those a JSON's `dictionaries` lists, in a folder.
fn listed(v: &serde_json::Value, dir: &str) -> Vec<Dict> {
    let Some(list) = v["dictionaries"].as_object() else { return Vec::new() };
    let mut out: Vec<Dict> = list
        .iter()
        .map(|(name, id)| {
            let id = id.as_u64().unwrap() as u32;
            let f = format!("{dir}/{id}.zdict");
            let b = std::fs::read(&f).unwrap_or_else(|e| panic!("{f}: {e}"));
            assert!(b.len() > 8 && b[..4] == [0x37, 0xa4, 0x30, 0xec] && b[4..8] == id.to_le_bytes(), "{f}: not dictionary {id}");
            (name.clone(), id, b)
        })
        .collect();
    out.sort();
    out
}

/// For a build's packs: DICTS' (a folder; none or empty: none).
pub fn given() {
    let dir = std::env::var("DICTS").unwrap_or_default();
    let _ = DICTS.set(if dir.is_empty() { Vec::new() } else { load(&format!("{dir}/index.json"), &dir) });
}

/// Those of packs already built, for what reads them or adds to them.
pub fn of_packs(packs: &str) {
    let _ = DICTS.set(load(&format!("{packs}/index.json"), &format!("{packs}/dicts")));
}

/// Those of a region's cut being made, its index.json not there yet: what its packs' says.
pub fn of_cut(said: &serde_json::Value, packs: &str) {
    let _ = DICTS.set(listed(said, &format!("{packs}/dicts")));
}

/// Beside the packs; and index.json's `dictionaries`: name -> id. None: there are none.
pub fn save(packs: &str) -> Option<serde_json::Value> {
    if all().is_empty() {
        return None;
    }
    std::fs::create_dir_all(format!("{packs}/dicts")).unwrap();
    for (_, id, b) in all() {
        std::fs::write(format!("{packs}/dicts/{id}.zdict"), b).unwrap();
    }
    Some(all().iter().map(|(n, id, _)| (n.clone(), (*id).into())).collect::<serde_json::Map<_, _>>().into())
}

/// The place in all() of a theme's, "heads"' or "kinds"', if it has one.
pub fn of(name: &str) -> Option<usize> {
    all().iter().position(|d| d.0 == name)
}

pub fn by_id(id: u32) -> Option<&'static [u8]> {
    all().iter().find(|d| d.1 == id).map(|d| &d.2[..])
}

/// `goblin-rs dicts SAMPLES OUT`: a dictionary from each of SAMPLES' files (NAME.bin,
/// tools/goblin/dictsample.mjs: [sample, length, frame] each), written to OUT by its id,
/// and OUT/index.json, which says what each is for: DICTS, for themed.
pub fn train(samples: &str, out: &str) {
    use rayon::prelude::*;
    std::fs::create_dir_all(out).unwrap();
    let mut ids = serde_json::Map::new();
    for name in ["heads", "poi", "addresses", "points", "land", "roads", "routes", "kinds"] {
        let Ok(b) = std::fs::read(format!("{samples}/{name}.bin")) else { continue };
        let (mut at, mut frames) = (0, Vec::new());
        while at < b.len() {
            let n = u32::from_le_bytes(b[at + 4..at + 8].try_into().unwrap()) as usize;
            frames.push(&b[at + 8..at + 8 + n]);
            at += 8 + n;
        }
        // (Of a build with dictionaries of its own, or another's: dictsample.mjs unpacks them.)
        let raw: Vec<Vec<u8>> = frames.par_iter().map(|f| crate::gzip::unpack(f)).collect();
        let d = zstd::dict::from_samples(&raw, 32_000).unwrap();
        let id = u32::from_le_bytes(d[4..8].try_into().unwrap());
        std::fs::write(format!("{out}/{id}.zdict"), &d).unwrap();
        println!("{name}: {id}, from {} pieces, {:.0} MB", raw.len(), raw.iter().map(|r| r.len()).sum::<usize>() as f64 / 1e6);
        ids.insert(name.into(), id.into());
    }
    std::fs::write(format!("{out}/index.json"), serde_json::json!({ "dictionaries": ids }).to_string()).unwrap();
}
