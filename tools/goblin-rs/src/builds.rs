// SPDX-License-Identifier: AGPL-3.0-only
//! Which planet to build next, and which old ones to delete (#1463, #1464): the rules, for
//! .github/workflows/planet.yml and planet-prune.yml, which ask R2 and GitHub what's there.
//!   goblin-rs builds next GOB_HEAD LIVE_INDEX [anyway] < NAMES
//!     The new build's name, planet-YYYYMMDDx: the GOB's day (GOB_HEAD: its first 64 bytes, or
//!     more), and the first letter not among NAMES (a line each, of what's there or has been).
//!     Nothing, and why on stderr, if the live build (LIVE_INDEX: its index.json) is of that
//!     day or a later one; `anyway`: built all the same.
//!   goblin-rs builds old LIVE LIVE_NAMES HISTORY HOURS < FILES
//!     The builds to delete, a line each, and why each stays or goes on stderr. FILES: every
//!     file of theirs, "2026-12-30 08:26:36<tab>planet-20261230a/index.json" (UTC). HISTORY: a
//!     file of what js/shared/live.js said at each change, the newest first: a line for each
//!     name, "2026-12-30T16:04:45Z<tab>planet-20261230a". One older than LIVE goes once it
//!     itself hasn't been live for HOURS (never live: once it's been there for them); and what a
//!     run that failed left (no index.json, and nothing added for a day), whatever its age. If
//!     the live build isn't whole among FILES, or HISTORY's newest, it fails, and names none.
use std::collections::{BTreeMap, HashSet};
use std::io::Read;

/// A planet build's day and letter: ("20261230", "a") of planet-20261230a, and of its name index,
/// planet-names-20261230a. None: something else (a region's, the dictionaries), not ours to judge.
fn build(name: &str) -> Option<(&str, &str)> {
    let s = name.strip_prefix("planet-")?;
    let s = s.strip_prefix("names-").unwrap_or(s);
    let (day, letter) = s.split_at_checked(8)?;
    (day.bytes().all(|b| b.is_ascii_digit()) && letter.len() <= 1 && letter.bytes().all(|b| b.is_ascii_lowercase())).then_some((day, letter))
}

/// The next build's name; none if the live one is as new. gob, live: their data's times (ISO 8601).
fn next(gob: &str, live: &str, anyway: bool, had: &str) -> Result<Option<String>, String> {
    let day = |t: &str| t.get(..10).map(|d| d.replace('-', "")).filter(|d| d.len() == 8 && d.bytes().all(|b| b.is_ascii_digit())).ok_or(format!("not a date: {t:?}"));
    let (gob, live) = (day(gob)?, day(live)?);
    if gob <= live && !anyway {
        return Ok(None);
    }
    let had: HashSet<(&str, &str)> = had.lines().filter_map(|l| build(l.trim().trim_end_matches('/'))).collect();
    let letter = ('a'..='z').map(String::from).find(|l| !had.contains(&(&*gob, l))).ok_or(format!("no letter left for {gob}"))?;
    Ok(Some(format!("planet-{gob}{letter}")))
}

#[derive(Default)]
struct There {
    files: usize,
    index: bool,
    last: String,
}

/// What to delete, and a line on each build. Times: "2026-12-30T08:26:36", which sort as text.
fn old(live: &str, live_names: &str, history: &str, long_ago: &str, day_ago: &str, files: &str) -> Result<(Vec<String>, Vec<String>), String> {
    let at = |t: &str| {
        let t = t.trim().replacen(' ', "T", 1);
        t.get(..19).filter(|t| t.bytes().enumerate().all(|(i, b)| match i { 4 | 7 => b == b'-', 10 => b == b'T', 13 | 16 => b == b':', _ => b.is_ascii_digit() })).map(String::from).ok_or(format!("not a time: {t:?}"))
    };
    let mut there: BTreeMap<&str, There> = BTreeMap::new();
    for l in files.lines().filter(|l| !l.is_empty()) {
        let (time, path) = l.split_once('\t').ok_or(format!("not a file's line: {l:?}"))?;
        let (dir, file) = path.split_once('/').ok_or(format!("not in a build's folder: {path:?}"))?;
        let b = there.entry(dir).or_default();
        b.files += 1;
        b.index |= file == "index.json";
        b.last = b.last.clone().max(at(time)?);
    }
    for n in [live, live_names] {
        if !there.get(n).is_some_and(|b| b.index) {
            return Err(format!("the live build, {n}, isn't there whole: nothing deleted"));
        }
    }
    let now_live = build(live).filter(|b| build(live_names) == Some(*b)).ok_or(format!("{live} and {live_names} aren't one planet build's: nothing deleted"))?;
    // When each stopped being live: at the change after the last that has it. (The live ones: now.)
    let mut stopped: BTreeMap<&str, Option<String>> = BTreeMap::new();
    let (mut this, mut after) = (String::new(), None);
    for l in history.lines().filter(|l| !l.is_empty()) {
        let (time, name) = l.split_once('\t').ok_or(format!("not a line of what was live: {l:?}"))?;
        let time = at(time)?;
        if time != this {
            after = Some(std::mem::replace(&mut this, time)).filter(|t| !t.is_empty());
        }
        stopped.entry(name).or_insert_with(|| after.clone());
    }
    if [live, live_names].iter().any(|n| stopped.get(n) != Some(&None)) {
        return Err(format!("what was live doesn't end with {live} and {live_names}: nothing deleted"));
    }
    let (mut go, mut said) = (vec![], vec![]);
    for (name, b) in &there {
        let (goes, why) = match build(name) {
            None => (false, "not a planet build".into()),
            Some(_) if *name == live || *name == live_names => (false, "live".into()),
            Some(_) if !b.index && b.last.as_str() <= day_ago => (true, "never finished".into()),
            Some(_) if !b.index => (false, "being uploaded, or failed less than a day ago".into()),
            Some(b) if b > now_live => (false, "newer than the live one".into()),
            Some(_) => match stopped.get(name) {
                Some(Some(t)) => (t.as_str() <= long_ago, format!("not live since {t}")),
                _ => (b.last.as_str() <= long_ago, "older than the live one, and never live".into()),
            },
        };
        said.push(format!("{} {name}: {why} ({} files, the last {})", if goes { "delete" } else { "keep  " }, b.files, b.last));
        if goes {
            go.push(name.to_string());
        }
    }
    Ok((go, said))
}

pub fn run(args: &[String]) {
    let args: Vec<&str> = args.iter().map(|a| a.as_str()).collect();
    let fail = |e: String| -> ! {
        eprintln!("builds: {e}");
        std::process::exit(1)
    };
    let mut given = String::new();
    std::io::stdin().read_to_string(&mut given).unwrap_or_else(|e| fail(e.to_string()));
    match args[..] {
        ["next", head, index, ref rest @ ..] if matches!(rest, [] | ["anyway"]) => {
            let gob = std::fs::read(head).map_err(|e| format!("{head}: {e}")).and_then(|h| crate::archive::dated(&h)).unwrap_or_else(|e| fail(e));
            let live = std::fs::read(index).map_err(|e| format!("{index}: {e}")).and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).map_err(|e| format!("{index}: {e}"))).unwrap_or_else(|e| fail(e));
            let live = live["source"]["timestamp"].as_str().unwrap_or_else(|| fail(format!("{index}: no source.timestamp")));
            let gob = crate::iso(gob);
            match next(&gob, live, !rest.is_empty(), &given) {
                Ok(Some(name)) => println!("{name}"),
                Ok(None) => eprintln!("the newest GOB is of {gob}, and the live build of {live}: nothing newer to build"),
                Err(e) => fail(e),
            }
        }
        ["old", live, names, history, hours] => {
            let hours: i64 = hours.parse().ok().filter(|h| (1..=10_000).contains(h)).unwrap_or_else(|| fail(format!("not a number of hours: {hours:?}")));
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
            let ago = |h: i64| crate::iso(now - h * 3_600_000)[..19].to_string();
            let history = std::fs::read_to_string(history).unwrap_or_else(|e| fail(format!("{history}: {e}")));
            let (go, said) = old(live, names, &history, &ago(hours), &ago(24), &given).unwrap_or_else(|e| fail(e));
            for l in said {
                eprintln!("{l}");
            }
            for n in go {
                println!("{n}");
            }
        }
        _ => {
            eprintln!("usage: goblin-rs builds next GOB_HEAD LIVE_INDEX [anyway] < NAMES, or: goblin-rs builds old LIVE LIVE_NAMES HISTORY HOURS < FILES");
            std::process::exit(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_only_if_newer() {
        let live = "2026-12-30T01:00:00.000Z";
        assert_eq!(next("2026-12-31T01:00:00.000Z", live, false, "planet-20261230a/\n").unwrap().unwrap(), "planet-20261231a");
        assert!(next("2026-12-30T01:00:00.000Z", live, false, "").unwrap().is_none());
        assert!(next("2026-12-30T23:00:00.000Z", live, false, "").unwrap().is_none()); // the same day, later
        assert!(next("2026-12-29T01:00:00.000Z", live, false, "").unwrap().is_none());
        assert!(next("?", live, true, "").is_err());
    }

    #[test]
    fn next_anyway_with_a_letter_never_used() {
        let t = "2026-12-30T01:00:00.000Z";
        // (a: only its record is left; b: only a name index; ontario's and the dictionaries: not counted.)
        assert_eq!(next(t, t, true, "planet-20261230a\nplanet-names-20261230b/\nontario-20261230c/\ndicts-20261230c/\n").unwrap().unwrap(), "planet-20261230c");
    }

    const LIVE: &str = "planet-20261230a";
    const NAMES: &str = "planet-names-20261230a";
    fn listing(more: &[&str]) -> String {
        let mut s = String::new();
        for n in [LIVE, NAMES].iter().chain(more) {
            s += &format!("2026-12-30 08:00:00\t{n}/a.bin\n2026-12-30 08:26:36\t{n}/index.json\n");
        }
        s
    }
    /// As live.js's history has it, the newest first: each build and its names, from when.
    fn history(of: &[(&str, &str)]) -> String {
        of.iter().map(|(t, b)| format!("{t}\tplanet-{b}\n{t}\tplanet-names-{b}\n")).collect()
    }
    fn gone(of: &[(&str, &str)], files: &str) -> Vec<String> {
        // (Now: 2027-01-02, noon; 48 hours.)
        old(LIVE, NAMES, &history(of), "2026-12-31T12:00:00", "2027-01-01T12:00:00", files).unwrap().0
    }

    #[test]
    fn each_goes_once_it_has_not_been_live_for_long_enough() {
        let files = listing(&["planet-20261227a", "planet-names-20261227a", "planet-20261228a", "planet-names-20261228a", "planet-20261229a", "planet-names-20261229a", "planet-20261230b", "planet-20270101a", "ontario-20261201", "dicts-20261224a", "planet-20261229-try"]);
        // The live one is hours old, and so is the end of the 29th's; the 28th's was 49 hours ago, the 27th's longer.
        let of = [("2027-01-02T09:00:00Z", "20261230a"), ("2026-12-31T11:00:00Z", "20261229a"), ("2026-12-29T09:00:00Z", "20261228a"), ("2026-12-27T09:00:00Z", "20261227a")];
        assert_eq!(gone(&of, &files), ["planet-20261227a", "planet-20261228a", "planet-names-20261227a", "planet-names-20261228a"]);
        // Gone back to, and then not live again: from the last time.
        let of = [of[0], ("2027-01-01T09:00:00Z", "20261228a"), of[1], of[2], of[3]];
        assert_eq!(gone(&of, &files), ["planet-20261227a", "planet-names-20261227a"]);
    }

    #[test]
    fn older_and_never_live_goes_once_there_long_enough() {
        let files = listing(&["planet-20261229a"]) + "2026-12-31 13:00:00\tplanet-20261229b/index.json\n";
        assert_eq!(gone(&[("2027-01-02T09:00:00Z", "20261230a")], &files), ["planet-20261229a"]);
    }

    #[test]
    fn what_a_failed_run_left_goes_after_a_day() {
        let files = listing(&[]) + "2027-01-01 11:00:00\tplanet-20270101a/a.bin\n2027-01-01 13:00:00\tplanet-20270101b/a.bin\n2027-01-01 11:00:00\tplanet-names-20270101b/names/index.json\n";
        // (Even just after going live; a file called index.json deeper in isn't the build's.)
        assert_eq!(gone(&[("2027-01-02T11:00:00Z", "20261230a")], &files), ["planet-20270101a", "planet-names-20270101b"]);
    }

    #[test]
    fn nothing_if_what_is_live_is_in_doubt() {
        let o = |live: &str, names: &str, history: &str, files: &str| old(live, names, history, "2026-12-31T12:00:00", "2027-01-01T12:00:00", files);
        let files = listing(&["planet-20261229a"]);
        let of = &history(&[("2026-12-30T16:04:45Z", "20261230a"), ("2026-12-29T19:51:00Z", "20261229a")]);
        assert!(o(LIVE, NAMES, of, &files).is_ok());
        assert!(o("planet-20261231a", NAMES, of, &files).is_err()); // not there
        assert!(o("", "", of, &files).is_err());
        assert!(o(LIVE, NAMES, of, "").is_err());
        assert!(o(LIVE, NAMES, of, &files.replace("planet-names-20261230a/index.json", "planet-names-20261230a/b.bin")).is_err());
        assert!(o(LIVE, NAMES, "", &files).is_err());
        assert!(o(LIVE, NAMES, &(history(&[("2026-12-31T19:00:00Z", "20261231a")]) + of), &files).is_err()); // another since
        assert!(o(LIVE, NAMES, &format!("{of}garbled\n"), &files).is_err());
        assert!(o(LIVE, NAMES, of, &(files.clone() + "garbled\n")).is_err());
        assert!(o("planet-20261229a", NAMES, of, &files).is_err()); // not one build's
    }
}
