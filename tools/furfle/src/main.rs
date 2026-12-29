// SPDX-License-Identifier: AGPL-3.0-only
//! furfle: OpenStreetMap on your own disk, one file to download. `furfle cut` copies a region out
//! of furfle.com's data; `furfle sql` asks it, or the live planet, in SQL (tools/sql-rs).
//!   cargo build --release     (from this folder: .cargo/config.toml)
mod copy;
mod cut;
mod net;
mod outlines;
mod placeindex;
mod reach;
mod trim;
mod update;

const USAGE: &str = "usage: furfle cut PLACE [FOLDER]     a region of the planet, on your disk
       furfle sql \"select …\"           what's in it (--cut FOLDER), or anywhere, live
       furfle update                   this furfle, replaced by the newest one
furfle cut --help and furfle sql --help say more.";

/// The commit it's built from (build.rs).
const VERSION: &str = env!("FURFLE_VERSION");

fn main() {
    let _ = furfle_sql::live::AGENT.set(format!("furfle-cli {VERSION}"));
    let mut args = std::env::args().skip(1);
    let done = match args.next().as_deref() {
        Some("cut") => cut::command(args),
        Some("sql") => furfle_sql::cli::run("furfle sql", args),
        // (A trial, #1391.)
        Some("reach") => args.next().ok_or("furfle reach FOLDER".to_string()).and_then(|d| {
            let at: Vec<[f64; 2]> = args.filter_map(|a| { let (x, y) = a.split_once(',')?; Some([x.parse().ok()?, y.parse().ok()?]) }).collect();
            if at.is_empty() { furfle_sql::reach::make::run(&d) } else { furfle_sql::reach::make::near(&d, &at) }
        }),
        Some("update") => update::command(args),
        // (A step of a cut: goblin-rs, in a process of its own, as its settings are its environment.)
        Some(cut::STEP) => {
            goblin_rs::main(std::iter::once("goblin-rs".to_string()).chain(args).collect());
            Ok(())
        }
        Some("--help" | "-h") => {
            println!("{USAGE}");
            Ok(())
        }
        Some("--version" | "-V") => {
            println!("furfle {VERSION}");
            Ok(())
        }
        _ => Err(USAGE.into()),
    };
    if let Err(e) = done {
        eprintln!("{e}");
        std::process::exit(1);
    }
}
