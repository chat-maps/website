// SPDX-License-Identifier: AGPL-3.0-only
//! FURFLE_VERSION: the day (UTC) and hash of the commit this is built from, 20261226-69180b7.
use std::process::Command;

fn main() {
    let git = |args: &[&str]| Command::new("git").args(args).env("TZ", "UTC").output().ok().filter(|o| o.status.success()).and_then(|o| String::from_utf8(o.stdout).ok()).map(|s| s.trim().to_string());
    let version = git(&["show", "-s", "--abbrev=7", "--date=format-local:%Y%m%d", "--format=%cd-%h"]).unwrap_or_else(|| "unknown".into());
    println!("cargo:rustc-env=FURFLE_VERSION={version}");
    println!("cargo:rerun-if-changed=build.rs");
    // (A new commit, or another checked out.)
    if let Some(log) = git(&["rev-parse", "--git-path", "logs/HEAD"]).filter(|f| std::path::Path::new(f).exists()) {
        println!("cargo:rerun-if-changed={log}");
    }
}
