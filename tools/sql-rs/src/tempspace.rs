// SPDX-License-Identifier: AGPL-3.0-only
//! What a query may put aside in SQLite's temporary files (issue 1366): a `with` or a sort that
//! keeps shapes could fill the disk. Each such file is opened by a VFS that is the usual one, but
//! that counts what's written, and refuses what's past the most.
use rusqlite::ffi;
use std::ffi::{c_char, c_int, c_void};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering::Relaxed};
use std::sync::OnceLock;

/// The most, bytes; or half of what's free, if that's less.
const MOST: i64 = 2_000_000_000;

static HELD: AtomicI64 = AtomicI64::new(0);
static PEAK: AtomicI64 = AtomicI64::new(0);
static LIMIT: AtomicI64 = AtomicI64::new(MOST);
static REFUSED: AtomicBool = AtomicBool::new(false);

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
pub fn vfs() -> Option<&'static std::ffi::CStr> {
    const NAME: &std::ffi::CStr = c"furfle";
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
    PEAK.fetch_max(HELD.fetch_add(by, Relaxed) + by, Relaxed);
}
unsafe extern "C" fn write(f: *mut ffi::sqlite3_file, from: *const c_void, n: c_int, at: ffi::sqlite3_int64) -> c_int {
    let (e, to) = (extra(f), at + n as i64);
    if to > (*e).size {
        if HELD.load(Relaxed) + to - (*e).size > LIMIT.load(Relaxed) {
            REFUSED.store(true, Relaxed);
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

/// A query starts: the most it may put aside, as the disk is now.
pub fn starts(db: &rusqlite::Connection) {
    REFUSED.store(false, Relaxed);
    PEAK.store(HELD.load(Relaxed), Relaxed);
    let most = std::env::var("TEMP_MOST").ok().and_then(|v| v.parse().ok()).unwrap_or(MOST);
    LIMIT.store(free(db).map_or(most, |f| most.min(f / 2)), Relaxed);
}
/// Whether it was refused some, and the most it could have had.
pub fn refused() -> Option<i64> {
    REFUSED.load(Relaxed).then(|| LIMIT.load(Relaxed))
}
pub fn peak() -> i64 {
    PEAK.load(Relaxed)
}

/// What's free where SQLite puts such a file, bytes.
#[cfg(unix)]
fn free(db: &rusqlite::Connection) -> Option<i64> {
    unsafe {
        let mut name: *mut c_char = std::ptr::null_mut();
        // (A name it would give one, in the folder it would pick.)
        ffi::sqlite3_file_control(db.handle(), c"temp".as_ptr(), ffi::SQLITE_FCNTL_TEMPFILENAME, (&raw mut name).cast());
        if name.is_null() {
            return None;
        }
        let path = std::ffi::CStr::from_ptr(name).to_owned();
        ffi::sqlite3_free(name.cast());
        let dir = std::path::Path::new(path.to_str().ok()?).parent()?.to_str()?.to_string();
        let dir = std::ffi::CString::new(dir).ok()?;
        let mut s: libc::statvfs = std::mem::zeroed();
        (libc::statvfs(dir.as_ptr(), &mut s) == 0).then(|| (s.f_bavail as i64).saturating_mul(s.f_frsize as i64))
    }
}
#[cfg(not(unix))]
fn free(_: &rusqlite::Connection) -> Option<i64> {
    None
}
