// SPDX-License-Identifier: AGPL-3.0-only
//! What a layer (src/latest.rs) replaces, by the full build's blocks: its hide.bin and hide.top.bin.
//!   cargo run --release --example hide BUILD IDS LAYER
//! BUILD: the full build's folder, or a cut's. IDS: goblin-rs layer's OUT.gob.hide (type << 60 | id, u64s).
use furfle_sql::{host::Cut, latest::hide_files, tiles::Data};
use std::sync::Arc;

fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [build, ids, layer] = &args[..] else { return Err("usage: hide BUILD IDS LAYER".into()) };
    let b = std::fs::read(ids).map_err(|e| format!("{ids}: {e}"))?;
    if b.len() % 8 != 0 {
        return Err(format!("{ids}: not whole"));
    }
    let ids = b.chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect::<rustc_hash::FxHashSet<u64>>();
    let (blocks, found) = Data::open(Arc::new(Cut::open(build)?))?.holding(&ids)?;
    let (bin, top) = hide_files(&blocks)?;
    println!("{} features, {found} of them in the build, in {} blocks ({} times): {} + {} bytes", ids.len(), blocks.len(), blocks.iter().map(|b| b.1.len()).sum::<usize>(), bin.len(), top.len());
    for (f, b) in [("hide.bin", bin), ("hide.top.bin", top)] {
        std::fs::write(format!("{layer}/{f}"), b).map_err(|e| format!("{layer}/{f}: {e}"))?;
    }
    Ok(())
}
