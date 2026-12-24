// SPDX-License-Identifier: AGPL-3.0-only
// tools/goblin/keys.mjs's queryKeys: the tag keys a query can test, from the catalog and
// the app's source, in the checkout at `root`.

use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;

/// The checkout: where this binary was built, or, prebuilt (tools/goblin/fetch-goblin-rs.sh:
/// built elsewhere, on CI), the one it's in, as tools/goblin-rs/target/release/goblin-rs.
pub fn checkout() -> std::path::PathBuf {
    let built = Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
    let here = std::env::current_exe().ok().and_then(|e| e.ancestors().nth(5).map(Path::to_path_buf));
    match here {
        Some(h) if !built.join("data/catalog.json").exists() && h.join("data/catalog.json").exists() => h,
        _ => built.to_path_buf(),
    }
}

pub fn query_keys(root: &Path) -> HashSet<String> {
    let key = Regex::new(r"^[a-z][a-z0-9_:]*$").unwrap();
    let mut keys = HashSet::new();
    fn collect(x: &Value, key: &Regex, keys: &mut HashSet<String>) {
        match x {
            Value::Array(a) => a.iter().for_each(|v| collect(v, key, keys)),
            Value::Object(o) => {
                for (k, y) in o {
                    if key.is_match(k) {
                        keys.insert(k.clone());
                    }
                    collect(y, key, keys);
                }
            }
            _ => {}
        }
    }
    fn walk(v: &Value, key: &Regex, keys: &mut HashSet<String>) {
        match v {
            Value::Array(a) => a.iter().for_each(|x| walk(x, key, keys)),
            Value::Object(o) => {
                for (k, x) in o {
                    if ["tags", "not", "also", "addTags"].contains(&k.as_str()) {
                        collect(x, key, keys);
                    } else {
                        walk(x, key, keys);
                    }
                }
            }
            _ => {}
        }
    }
    let catalog = root.join("data/catalog.json");
    let text = std::fs::read_to_string(&catalog).unwrap_or_else(|e| panic!("{}: {e} (goblin-rs looks where it was built, then 4 folders up from itself; or KEYS=all)", catalog.display()));
    walk(&serde_json::from_str(&text).unwrap(), &key, &mut keys);
    let mut files = Vec::new();
    fn add(p: &Path, files: &mut Vec<std::path::PathBuf>) {
        if p.is_dir() {
            for e in std::fs::read_dir(p).unwrap() {
                add(&e.unwrap().path(), files);
            }
        } else if p.to_string_lossy().ends_with(".js") {
            files.push(p.to_path_buf());
        }
    }
    for p in ["js/map/plugins", "js/map/core/filters.js", "js/map/core/rules.js", "js/map/core/routing.js", "js/map/core/featureinfo.js", "js/map/core/gaps.js", "js/map/core/data.js"] {
        add(&root.join(p), &mut files);
    }
    let a = Regex::new(r#"["']([a-z][a-z0-9_:]*)["']\s*:"#).unwrap();
    let b = Regex::new(r#"[{,]\s*([a-z][a-z0-9_]*)\s*:\s*(?:["'\[]|null)"#).unwrap();
    // (JS's \b is ASCII's.)
    let c = Regex::new(r#"(?-u:\b)(?:tags|t)\s*(?:\.\s*([a-z][a-z0-9_]*)|\[\s*["']([a-z][a-z0-9_:]*)["']\s*\])"#).unwrap();
    for f in files {
        let src = std::fs::read_to_string(&f).unwrap();
        for re in [&a, &b] {
            for m in re.captures_iter(&src) {
                keys.insert(m[1].to_string());
            }
        }
        for m in c.captures_iter(&src) {
            keys.insert(m.get(1).or(m.get(2)).unwrap().as_str().to_string());
        }
    }
    keys
}
