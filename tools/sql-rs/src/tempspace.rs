// SPDX-License-Identifier: AGPL-3.0-only
//! What a query may put aside in SQLite's temporary files (issue 1366): a `with` or a sort that
//! keeps shapes could fill the disk. Each such file is opened by a VFS that is the usual one, but
//! that counts what's written, and refuses what's past the most.
use rusqlite::ffi;
use std::cell::Cell;
use std::ffi::{c_int, c_void, CStr};
use std::sync::atomic::{AtomicI64, Ordering::Relaxed};
use std::sync::OnceLock;

/// The most, bytes; or half of what's free, if that's less.
pub const MOST: i64 = 2_000_000_000;

static HELD: AtomicI64 = AtomicI64::new(0);
static LIMIT: AtomicI64 = AtomicI64::new(MOST);
thread_local!(static REFUSED: Cell<Option<i64>> = const { Cell::new(None) });

/// After the usual VFS's own file, in the room its file is given.
struct Extra {
    usual: *const ffi::sqlite3_io_methods,
    ours: ffi::sqlite3_io_methods,
    size: i64,
}
struct Usual(*mut ffi::sqlite3_vfs);
unsafe impl Send for Usual {}
unsafe impl Sync for Usual {}
static USUAL: OnceLock<Option<Usual>> = OnceLock::new();

fn room() -> usize {
    let own = USUAL.get().and_then(|u| u.as_ref()).map_or(0, |u| unsafe { (*u.0).szOsFile as usize });
    own.next_multiple_of(std::mem::align_of::<Extra>())
}
unsafe fn extra(f: *mut ffi::sqlite3_file) -> *mut Extra {
    f.cast::<u8>().add(room()).cast()
}

/// The VFS's name, registered the first time it's asked for.
pub fn vfs() -> Option<&'static CStr> {
    const NAME: &CStr = c"furfle";
    USUAL.get_or_init(|| unsafe {
        ffi::sqlite3_initialize();
        let usual = ffi::sqlite3_vfs_find(std::ptr::null());
        (!usual.is_null()).then_some(Usual(usual))
    }).as_ref()?;
    static ADDED: OnceLock<bool> = OnceLock::new();
    ADDED.get_or_init(|| unsafe {
        let mut own = std::ptr::read(USUAL.get().unwrap().as_ref().unwrap().0);
        own.szOsFile = (room() + std::mem::size_of::<Extra>()) as c_int;
        own.zName = NAME.as_ptr();
        own.pNext = std::ptr::null_mut();
        own.xOpen = Some(open);
        ffi::sqlite3_vfs_register(Box::into_raw(Box::new(own)), 0) == ffi::SQLITE_OK
    }).then_some(NAME)
}

unsafe extern "C" fn open(v: *mut ffi::sqlite3_vfs, name: ffi::sqlite3_filename, f: *mut ffi::sqlite3_file, flags: c_int, out: *mut c_int) -> c_int {
    let usual = USUAL.get().unwrap().as_ref().unwrap().0;
    let rc = (*usual).xOpen.unwrap()(v, name, f, flags, out);
    const TEMP: c_int = ffi::SQLITE_OPEN_TEMP_DB | ffi::SQLITE_OPEN_TRANSIENT_DB | ffi::SQLITE_OPEN_TEMP_JOURNAL | ffi::SQLITE_OPEN_SUBJOURNAL;
    if rc == ffi::SQLITE_OK && flags & TEMP != 0 && !(*f).pMethods.is_null() {
        // (The first of a query's: the most, as the disk is now.)
        if HELD.load(Relaxed) == 0 {
            LIMIT.store(free(f).map_or(MOST, |n| MOST.min(n / 2)), Relaxed);
        }
        let e = extra(f);
        let mut ours = std::ptr::read((*f).pMethods);
        ours.xWrite = Some(write);
        ours.xTruncate = Some(truncate);
        ours.xClose = Some(close);
        std::ptr::write(e, Extra { usual: (*f).pMethods, ours, size: 0 });
        (*f).pMethods = &raw const (*e).ours;
    }
    rc
}
unsafe fn sized(f: *mut ffi::sqlite3_file, to: i64) {
    let e = extra(f);
    let by = to - (*e).size;
    (*e).size = to;
    HELD.fetch_add(by, Relaxed);
}
unsafe extern "C" fn write(f: *mut ffi::sqlite3_file, from: *const c_void, n: c_int, at: ffi::sqlite3_int64) -> c_int {
    let (e, to) = (extra(f), at + n as i64);
    if to > (*e).size {
        let most = LIMIT.load(Relaxed);
        if HELD.load(Relaxed) + to - (*e).size > most {
            REFUSED.set(Some(most));
            return ffi::SQLITE_FULL;
        }
        sized(f, to);
    }
    (*(*e).usual).xWrite.unwrap()(f, from, n, at)
}
unsafe extern "C" fn truncate(f: *mut ffi::sqlite3_file, to: ffi::sqlite3_int64) -> c_int {
    if to < (*extra(f)).size {
        sized(f, to);
    }
    (*(*extra(f)).usual).xTruncate.unwrap()(f, to)
}
unsafe extern "C" fn close(f: *mut ffi::sqlite3_file) -> c_int {
    sized(f, 0);
    (*(*extra(f)).usual).xClose.unwrap()(f)
}

/// What SQLite said, or what to do about it if there was no more room.
pub fn said(e: &rusqlite::Error) -> Option<String> {
    let why = match e.sqlite_error_code()? {
        rusqlite::ErrorCode::DiskFull => format!("this query put aside over {} partway", size(REFUSED.take()?)),
        rusqlite::ErrorCode::OutOfMemory => "this query ran out of memory partway".into(),
        _ => return None,
    };
    Some(format!("too much to hold: {why}. Leave shape and tags out of a with, an order by or a join, and look them up after, by osm"))
}
fn size(n: i64) -> String {
    if n < 1_000_000_000 { format!("{} MB", n / 1_000_000) } else { format!("{:.1} GB", n as f64 / 1e9) }
}

/// What's free where a temporary file is, bytes.
#[cfg(unix)]
unsafe fn free(f: *mut ffi::sqlite3_file) -> Option<i64> {
    use std::os::unix::ffi::OsStrExt;
    let mut name: *mut std::ffi::c_char = std::ptr::null_mut();
    // (Another's name, in the folder it's in: its own isn't said.)
    (*(*f).pMethods).xFileControl?(f, ffi::SQLITE_FCNTL_TEMPFILENAME, (&raw mut name).cast());
    if name.is_null() {
        return None;
    }
    let path = CStr::from_ptr(name).to_owned();
    ffi::sqlite3_free(name.cast());
    let dir = std::path::Path::new(std::ffi::OsStr::from_bytes(path.to_bytes())).parent()?;
    let dir = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut s: libc::statvfs = std::mem::zeroed();
    (libc::statvfs(dir.as_ptr(), &mut s) == 0).then(|| (s.f_bavail as i64).saturating_mul(s.f_frsize as i64))
}
#[cfg(not(unix))]
unsafe fn free(_: *mut ffi::sqlite3_file) -> Option<i64> {
    None
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_query_that_keeps_too_much_says_what_to_do() {
        let db = rusqlite::Connection::open_in_memory_with_flags_and_vfs(rusqlite::OpenFlags::default(), super::vfs().unwrap()).unwrap();
        let kept = |rows: u32| {
            let sql = format!("with recursive n(i) as (select 1 union all select i + 1 from n where i < {rows}), k as materialized (select i, zeroblob(1000000) as b from n) select count(*) from k");
            db.query_row(&sql, [], |r| r.get::<_, i64>(0))
        };
        assert_eq!(kept(50), Ok(50));
        let said = super::said(&kept(1_000_000).unwrap_err()).unwrap();
        assert!(said.starts_with("too much to hold: this query put aside over ") && said.contains("by osm"), "{said}");
        // (What it had is given back.)
        assert_eq!(kept(50), Ok(50));
        assert_eq!(super::said(&db.prepare("select nope").unwrap_err()), None);
    }
}
