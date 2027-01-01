// SPDX-License-Identifier: AGPL-3.0-only
// QRank (how well known each Wikidata item is), read from QRANK's file: for the name index's
// rows (names.rs) and, as each record's "@pop" tag, for the map data's (themed.rs, kinds.rs:
// #869, so pois' popularity needs no lookup by area).
use crate::jsmath;
use std::io::{BufRead, BufReader};
use std::sync::OnceLock;

fn fail(msg: &str) -> ! {
    eprintln!("{msg}");
    std::process::exit(1)
}

/// Each Q's level: read, or a file's (flat) as it's asked for.
pub type Ranks = std::borrow::Cow<'static, [u8]>;
const FLAT: &[u8] = b"QRANKLEVELS1\0\0\0\0";
/// These as a file of their own, for steps that ask for a few (latest.rs): opened, not read.
pub fn flat(from: &str, to: &str) {
    std::fs::write(to, [FLAT, &read_qrank(from)].concat()).unwrap_or_else(|e| fail(&format!("{to}: {e}")));
}
/// How many there are, to be said; not of a flat file, which that would read.
pub fn told(q: &Ranks) -> String {
    match q { Ranks::Owned(q) => q.iter().filter(|&&v| v > 0).count().to_string(), _ => "a file's".into() }
}

/// QRANK's file: hikeratlas/qrank's SQLite copy (a table qrank(id, qrank): Q<id>'s QRank), or
/// Wikimedia's qrank.csv.gz ("Entity,QRank", a line each; gzipped or not): each Q's views as
/// tenths of a power of ten, by its number.
pub fn read_qrank(path: &str) -> Ranks {
    let level = |n: f64| jsmath::round(10.0 * jsmath::log10(n.max(1.0))).clamp(0.0, 255.0) as u8;
    let mut f = BufReader::new(std::fs::File::open(path).unwrap_or_else(|e| fail(&format!("QRANK={path}: {e}"))));
    let head = f.fill_buf().map(|b| b.to_vec()).unwrap_or_default();
    if head.starts_with(FLAT) {
        // SAFETY: written whole, once, and never changed.
        let m: &'static memmap2::Mmap = Box::leak(Box::new(unsafe { memmap2::Mmap::map(f.get_ref()) }.unwrap_or_else(|e| fail(&format!("QRANK={path}: {e}")))));
        return (&m[FLAT.len()..]).into();
    }
    let mut q: Vec<u8> = Vec::new();
    if head.starts_with(b"SQLite format 3\0") {
        // (Immutable: no locks, nor checks that it changed; and one thread: no mutex
        // around each value read, which was a third of its time.)
        let uri = format!("file:{}?immutable=1", path.replace('%', "%25").replace('?', "%3f").replace('#', "%23"));
        let db = rusqlite::Connection::open_with_flags(uri, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX).unwrap_or_else(|e| fail(&format!("QRANK={path}: {e}")));
        let err = |e: rusqlite::Error| -> ! { fail(&format!("QRANK={path}: {e}")) };
        let max: i64 = db.query_row("SELECT coalesce(max(id), 0) FROM qrank", [], |r| r.get(0)).unwrap_or_else(|e| err(e));
        q.resize(max as usize + 1, 0);
        let mut st = db.prepare("SELECT id, qrank FROM qrank").unwrap_or_else(|e| err(e));
        let mut rows = st.query([]).unwrap_or_else(|e| err(e));
        while let Some(r) = rows.next().unwrap_or_else(|e| err(e)) {
            let (id, n): (i64, f64) = (r.get(0).unwrap_or_else(|e| err(e)), r.get(1).unwrap_or_else(|e| err(e)));
            q[id as usize] = level(n);
        }
        return q.into();
    }
    let gz = head.starts_with(&[0x1f, 0x8b]);
    let r: Box<dyn std::io::BufRead> = if gz { Box::new(BufReader::new(flate2::read::GzDecoder::new(f))) } else { Box::new(f) };
    for (i, line) in r.lines().enumerate() {
        let line = line.unwrap_or_else(|e| fail(&format!("QRANK={path}: {e}")));
        let Some((id, n)) = line.split_once(',') else { continue };
        let (Some(id), Ok(n)) = (id.strip_prefix('Q').and_then(|v| v.parse::<usize>().ok()), n.parse::<f64>()) else {
            if i == 0 { continue } // (the header)
            fail(&format!("QRANK={path}: line {}: {line:?}", i + 1));
        };
        if id >= q.len() {
            q.resize(id + 1, 0);
        }
        q[id] = level(n);
    }
    q.into()
}
pub fn qrank_of(q: &[u8], wikidata: &str) -> u32 {
    wikidata.trim().strip_prefix('Q').and_then(|v| v.parse::<usize>().ok()).and_then(|i| q.get(i)).map_or(0, |&v| v as u32)
}

/// Whether there's a QRANK: its ranks not read just to know (140 MB of them).
pub fn given() -> bool {
    std::env::var("QRANK").is_ok_and(|v| !v.is_empty() && v != "none")
}
/// QRANK's ranks, once, for themed and kinds: None without QRANK (or QRANK=none), so a build
/// without it is as before, its records with no "@pop".
pub fn table() -> Option<&'static [u8]> {
    static T: OnceLock<Option<Ranks>> = OnceLock::new();
    T.get_or_init(|| {
        let p = std::env::var("QRANK").ok().filter(|v| !v.is_empty() && v != "none")?;
        let t = std::time::Instant::now();
        let q = read_qrank(&p);
        println!("qrank: {} ids in {:.0} s", told(&q), t.elapsed().as_secs_f64());
        Some(q)
    })
    .as_deref()
}

/// A record's popularity as its "@pop" tag (#869): its wikidata item's rank, as the names
/// table's popularity, where it has one above 0 (the reader: 0 for none).
pub fn pop_tag(tags: &mut Vec<(String, String)>, q: &[u8]) {
    if tags.iter().any(|(k, _)| k == "@pop") {
        return;
    }
    let rank = tags.iter().find(|(k, _)| k == "wikidata").map_or(0, |(_, w)| qrank_of(q, w));
    if rank > 0 {
        tags.push(("@pop".to_string(), rank.to_string()));
    }
}
