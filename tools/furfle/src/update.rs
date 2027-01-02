// SPDX-License-Identifier: AGPL-3.0-only
//! `furfle update`: this platform's newest build from the release "furfle" (furfle.yml,
//! publish.sh), in place of the one running, if it's another (#1306). Another by its hash: the
//! release is always the newest, so one not the same is older.
use furfle_sql::{live, Res};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::Duration;

const RELEASE: &str = "https://github.com/furflehq/website/releases/download/furfle";
const USAGE: &str = "usage: furfle update     updates the furfle binary in-place to the latest version, if one exists";

/// The release's name of this platform's build: furfle-linux-x86_64, furfle-macos-arm64, …
fn asset() -> Res<String> {
    let os = match std::env::consts::OS {
        os @ ("linux" | "macos") => os,
        os => return Err(format!("furfle update: no builds for {os}")),
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x86_64",
        "aarch64" => "arm64",
        a => return Err(format!("furfle update: no builds for {os} on {a}")),
    };
    Ok(format!("furfle-{os}-{arch}"))
}

/// A .sha256 file's hash: its first word, as sha256sum and shasum write it.
fn hash_in(text: &str) -> Res<String> {
    let h = text.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    (h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())).then_some(h).ok_or_else(|| format!("furfle update: the release's hash isn't one: {:?}", text.trim()))
}
fn hash_of(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

pub fn command(mut args: impl Iterator<Item = String>) -> Res<()> {
    match args.find(|a| a != "--").as_deref() {
        None => {}
        Some("--help" | "-h") => {
            println!("{USAGE}");
            return Ok(());
        }
        Some(_) => return Err(USAGE.into()),
    }
    let name = asset()?;
    let exe = std::env::current_exe().and_then(|p| p.canonicalize()).map_err(|e| format!("furfle update: where this furfle is: {e}"))?;
    let http = reqwest::blocking::Client::builder().user_agent(live::agent()).connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(600)).build().map_err(|e| e.to_string())?;
    let get = |file: &str| -> Res<Vec<u8>> {
        let r = http.get(format!("{RELEASE}/{file}")).send().and_then(|r| r.error_for_status()).map_err(|e| format!("furfle update: {file}: {e}"))?;
        Ok(r.bytes().map_err(|e| format!("furfle update: {file}: {e}"))?.to_vec())
    };
    let want = hash_in(&String::from_utf8_lossy(&get(&format!("{name}.sha256"))?))?;
    let had = std::fs::read(&exe).map_err(|e| format!("furfle update: {}: {e}", exe.display()))?;
    let old = crate::VERSION;
    if hash_of(&had) == want {
        println!("already the newest ({old})");
        return Ok(());
    }
    eprintln!("downloading {name}…");
    let new = get(&name)?;
    if hash_of(&new) != want {
        return Err(format!("furfle update: {name} isn't what its .sha256 says: nothing replaced (try again: one may have been uploaded meanwhile)"));
    }
    replace(&exe, &new)?;
    // (Its version, as it says.)
    let now = std::process::Command::new(&exe).arg("--version").output().ok().and_then(|o| String::from_utf8(o.stdout).ok()).map(|s| s.trim().trim_start_matches("furfle ").to_string()).unwrap_or_else(|| "?".into());
    // (The same commit's, built elsewhere: a build of one's own, the release's now.)
    if now == old { println!("{now}: the release's build of it now") } else { println!("{old} -> {now}") }
    Ok(())
}

/// The file at `exe`, these bytes now: written beside it, then renamed over it (safe while the old
/// one runs, on Linux and macOS), with its permissions.
fn replace(exe: &Path, new: &[u8]) -> Res<()> {
    let dir = exe.parent().ok_or("furfle update: this furfle isn't in a folder")?;
    let tmp = dir.join(format!(".furfle-update-{}", std::process::id()));
    let fail = |what: &str, e: std::io::Error| {
        let _ = std::fs::remove_file(&tmp);
        let hint = if e.kind() == std::io::ErrorKind::PermissionDenied { format!(" (it may need sudo: {} isn't yours to change)", dir.display()) } else { String::new() };
        format!("furfle update: {what}: {e}{hint}")
    };
    std::fs::write(&tmp, new).map_err(|e| fail("writing the new one", e))?;
    let perms = std::fs::metadata(exe).map_err(|e| fail("this one's permissions", e))?.permissions();
    std::fs::set_permissions(&tmp, perms).map_err(|e| fail("the new one's permissions", e))?;
    std::fs::rename(&tmp, exe).map_err(|e| fail("putting it in place", e))
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_sha256_files_hash() {
        let h = "85d0b9a7f3c1e2d4a6b8c0e2f4a6b8c0d2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2";
        assert_eq!(super::hash_in(&format!("{h}  furfle-linux-x86_64\n")).unwrap(), h);
        assert_eq!(super::hash_in(&h.to_uppercase()).unwrap(), h);
        assert!(super::hash_in("<html>Not Found</html>").is_err());
        assert_eq!(super::hash_of(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
    #[test]
    fn replaced_in_place_with_its_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("furfle-update-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("furfle");
        std::fs::write(&exe, b"old").unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o751)).unwrap();
        super::replace(&exe, b"new").unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"new");
        assert_eq!(std::fs::metadata(&exe).unwrap().permissions().mode() & 0o777, 0o751);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
