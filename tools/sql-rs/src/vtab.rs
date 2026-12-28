// SPDX-License-Identifier: AGPL-3.0-only
//! A table of SQLite's from a few functions: what each of the engine's tables has in common.
use crate::table::{within_fn, has_tag_fn, intersects_fn, Engine};
use crate::Res;
use rusqlite::ffi;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::panic::{catch_unwind, AssertUnwindSafe};

pub type Value = *mut ffi::sqlite3_value;
pub type Ctx = *mut ffi::sqlite3_context;
// (xFindFunction's: conditions of our own, xBestIndex's operators.)
pub const WITHIN: c_int = ffi::SQLITE_INDEX_CONSTRAINT_FUNCTION as c_int;
pub const HAS_TAG: c_int = WITHIN + 1;
pub const INTERSECTS: c_int = WITHIN + 2;

pub trait Table: Copy + 'static {
    type Cursor: Default;
    fn name(self) -> &'static CStr;
    fn schema(self) -> &'static CStr;
    /// Of within, has_tag (and tag_is) and intersects, those it takes as conditions.
    fn takes(self, op: c_int) -> bool;
    /// Whether its like ignores accents, as its names' index does (named.rs like_fn, #1297).
    fn folds(self) -> bool {
        false
    }
    /// The arguments wanted of the conditions, a letter each.
    /// # Safety
    /// SQLite's xBestIndex's.
    unsafe fn plan(self, e: &'static Engine, info: *mut ffi::sqlite3_index_info) -> String;
    /// # Safety
    /// The arguments are the plan's.
    unsafe fn filter(self, e: &'static Engine, c: &mut Self::Cursor, num: c_int, plan: &[u8], args: &[Value]) -> Res<()>;
    fn next(self, e: &'static Engine, c: &mut Self::Cursor) -> Res<()>;
    fn eof(self, c: &Self::Cursor) -> bool;
    fn rowid(self, c: &Self::Cursor) -> i64;
    /// How many rows the one it's at stands for.
    fn stands_for(self, _: &Self::Cursor) -> u64 {
        1
    }
    /// # Safety
    /// SQLite's xColumn's.
    unsafe fn column(self, e: &'static Engine, c: &mut Self::Cursor, ctx: Ctx, col: c_int) -> Res<()>;
}

#[repr(C)]
struct Vt<T> {
    base: ffi::sqlite3_vtab,
    of: Of<T>,
}
#[derive(Clone, Copy)]
struct Of<T> {
    e: &'static Engine,
    t: T,
}
#[repr(C)]
struct Cur<C> {
    base: ffi::sqlite3_vtab_cursor,
    /// Its read's line in the query's log, and the rows it's given.
    line: Option<usize>,
    rows: u64,
    c: C,
}

pub unsafe fn alloc(s: &str) -> *mut c_char {
    let n = s.len();
    let p = ffi::sqlite3_malloc(n as c_int + 1) as *mut u8;
    if !p.is_null() {
        std::ptr::copy_nonoverlapping(s.as_ptr(), p, n);
        *p.add(n) = 0;
    }
    p as *mut c_char
}
pub fn caught<T>(f: impl FnOnce() -> Res<T>) -> Res<T> {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or_else(|_| Err("the engine failed: a bug, or data it can't read".into()))
}
unsafe fn ret(vt: *mut ffi::sqlite3_vtab, r: Res<()>) -> c_int {
    match r {
        Ok(()) => ffi::SQLITE_OK,
        Err(e) => {
            ffi::sqlite3_free((*vt).zErrMsg as *mut c_void);
            (*vt).zErrMsg = alloc(&e);
            ffi::SQLITE_ERROR
        }
    }
}
pub unsafe fn text(v: Value) -> Option<String> {
    if ffi::sqlite3_value_type(v) == ffi::SQLITE_NULL {
        return None;
    }
    let p = ffi::sqlite3_value_text(v);
    let n = ffi::sqlite3_value_bytes(v) as usize;
    if p.is_null() {
        return Some(String::new());
    }
    // (Checked, then copied: far faster than lossy's, a big shape's 88 kB, #1271.)
    let b = std::slice::from_raw_parts(p, n);
    Some(match std::str::from_utf8(b) {
        Ok(s) => s.to_owned(),
        Err(_) => String::from_utf8_lossy(b).into_owned(),
    })
}
pub unsafe fn result_text(ctx: Ctx, s: &str) {
    ffi::sqlite3_result_text(ctx, s.as_ptr() as *const c_char, s.len() as c_int, ffi::SQLITE_TRANSIENT());
}
/// A text, or for none of it, null.
pub unsafe fn result_said(ctx: Ctx, s: &str) {
    if s.is_empty() { ffi::sqlite3_result_null(ctx) } else { result_text(ctx, s) }
}
pub unsafe fn result_error(ctx: Ctx, s: &str) {
    ffi::sqlite3_result_error(ctx, s.as_ptr() as *const c_char, s.len() as c_int);
}

/// A box from conditions on lon and lat, a letter each: x and X lon at least and at most, y and Y lat.
#[derive(Default)]
pub struct Bounds(pub Option<[f64; 4]>);
impl Bounds {
    pub unsafe fn and(&mut self, letter: u8, v: Value) {
        let b = self.0.get_or_insert([-180.0, -90.0, 180.0, 90.0]);
        // (Text, which SQLite's compare puts after every number: its to test.)
        if ffi::sqlite3_value_numeric_type(v) == ffi::SQLITE_TEXT {
            return;
        }
        let n = ffi::sqlite3_value_double(v);
        match letter {
            b'x' => b[0] = b[0].max(n),
            b'y' => b[1] = b[1].max(n),
            b'X' => b[2] = b[2].min(n),
            b'Y' => b[3] = b[3].min(n),
            // (Past it, not at it: from the next number there is.)
            b'a' => b[0] = b[0].max(n.next_up()),
            b'b' => b[1] = b[1].max(n.next_up()),
            b'A' => b[2] = b[2].min(n.next_down()),
            _ => b[3] = b[3].min(n.next_down()),
        }
    }
}
/// Whether condition `i` is with a number written in the query: Bounds tests that as SQLite would.
pub unsafe fn with_number(info: *mut ffi::sqlite3_index_info, i: usize) -> bool {
    let mut v = std::ptr::null_mut();
    ffi::sqlite3_vtab_rhs_value(info, i as c_int, &mut v) == ffi::SQLITE_OK && matches!(ffi::sqlite3_value_type(v), ffi::SQLITE_INTEGER | ffi::SQLITE_FLOAT)
}
/// Whether condition `i` is with something of another table's, or a parameter: not known yet.
pub unsafe fn unsaid(info: *mut ffi::sqlite3_index_info, i: usize) -> bool {
    let mut v = std::ptr::null_mut();
    ffi::sqlite3_vtab_rhs_value(info, i as c_int, &mut v) != ffi::SQLITE_OK
}
/// The text condition `i` is with, if the query says it.
pub unsafe fn said(info: *mut ffi::sqlite3_index_info, i: usize) -> Option<String> {
    let mut v = std::ptr::null_mut();
    (ffi::sqlite3_vtab_rhs_value(info, i as c_int, &mut v) == ffi::SQLITE_OK).then(|| text(v)).flatten()
}
/// Which way a condition bounds a number: (at least, at most).
pub fn bounds(op: c_int) -> (bool, bool) {
    let is = |a: u32, b: u32| op == a as c_int || op == b as c_int;
    (is(ffi::SQLITE_INDEX_CONSTRAINT_GE as u32, ffi::SQLITE_INDEX_CONSTRAINT_GT as u32), is(ffi::SQLITE_INDEX_CONSTRAINT_LE as u32, ffi::SQLITE_INDEX_CONSTRAINT_LT as u32))
}
pub const EQ: c_int = ffi::SQLITE_INDEX_CONSTRAINT_EQ as c_int;
pub const MATCH: c_int = ffi::SQLITE_INDEX_CONSTRAINT_MATCH as c_int;
pub const LIKE: c_int = ffi::SQLITE_INDEX_CONSTRAINT_LIKE as c_int;
/// An in's values, where the plan asked for them at once.
pub unsafe fn each_in(v: Value) -> Vec<String> {
    let (mut p, mut vals) = (std::ptr::null_mut(), Vec::new());
    let mut rc = ffi::sqlite3_vtab_in_first(v, &mut p);
    while rc == ffi::SQLITE_OK && !p.is_null() {
        vals.extend(text(p));
        rc = ffi::sqlite3_vtab_in_next(v, &mut p);
    }
    vals
}
/// What tells a row from the others: 64 bits on every platform (rustc-hash's are 32 in WASM, where
/// two of a city's addresses were taken for one).
pub fn hash(v: impl std::hash::Hash) -> u64 {
    use std::hash::Hasher;
    let mut h = std::hash::DefaultHasher::new();
    v.hash(&mut h);
    h.finish()
}
/// Whether condition `i` compares as SQLite does unless told otherwise.
pub unsafe fn binary(info: *mut ffi::sqlite3_index_info, i: usize) -> bool {
    CStr::from_ptr(ffi::sqlite3_vtab_collation(info, i as c_int)).to_bytes().eq_ignore_ascii_case(b"binary")
}
/// Whether there's a condition _place = (column `at`): taken before any within's (or _reach, before an intersects'), as it has no value of its own.
pub unsafe fn placed(ii: &ffi::sqlite3_index_info, at: c_int) -> bool {
    (0..ii.nConstraint as usize).map(|i| &*ii.aConstraint.add(i)).any(|c| c.usable != 0 && c.iColumn == at && c.op as c_int == EQ)
}
/// A condition that's an in: its values at once.
pub unsafe fn take_in(info: *mut ffi::sqlite3_index_info, i: usize) -> bool {
    let many = ffi::sqlite3_vtab_in(info, i as c_int, -1) != 0;
    if many {
        ffi::sqlite3_vtab_in(info, i as c_int, 1);
    }
    many
}

unsafe extern "C" fn connect<T: Table>(db: *mut ffi::sqlite3, aux: *mut c_void, _: c_int, _: *const *const c_char, out: *mut *mut ffi::sqlite3_vtab, _: *mut *mut c_char) -> c_int {
    let of = *(aux as *const Of<T>);
    let rc = ffi::sqlite3_declare_vtab(db, of.t.schema().as_ptr());
    if rc == ffi::SQLITE_OK {
        *out = Box::into_raw(Box::new(Vt { base: std::mem::zeroed(), of })) as *mut ffi::sqlite3_vtab;
    }
    rc
}
unsafe extern "C" fn disconnect<T: Table>(vt: *mut ffi::sqlite3_vtab) -> c_int {
    drop(Box::from_raw(vt as *mut Vt<T>));
    ffi::SQLITE_OK
}
unsafe extern "C" fn open<T: Table>(_: *mut ffi::sqlite3_vtab, out: *mut *mut ffi::sqlite3_vtab_cursor) -> c_int {
    *out = Box::into_raw(Box::new(Cur { base: std::mem::zeroed(), line: None, rows: 0, c: T::Cursor::default() })) as *mut ffi::sqlite3_vtab_cursor;
    ffi::SQLITE_OK
}
/// A read's rows, to the log: it's over.
unsafe fn tell<T: Table>(c: *mut ffi::sqlite3_vtab_cursor) {
    let (of, cur) = (both::<T>(c).0, &mut *(c as *mut Cur<T::Cursor>));
    if let Some(line) = cur.line.take() {
        of.e.log.lock().unwrap().gave(line, cur.rows);
    }
    cur.rows = 0;
}
unsafe extern "C" fn close<T: Table>(c: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    tell::<T>(c);
    drop(Box::from_raw(c as *mut Cur<T::Cursor>));
    ffi::SQLITE_OK
}
unsafe fn both<'a, T: Table>(cur: *mut ffi::sqlite3_vtab_cursor) -> (Of<T>, &'a mut T::Cursor) {
    ((*((*cur).pVtab as *mut Vt<T>)).of, &mut (*(cur as *mut Cur<T::Cursor>)).c)
}
unsafe extern "C" fn best_index<T: Table>(vt: *mut ffi::sqlite3_vtab, info: *mut ffi::sqlite3_index_info) -> c_int {
    let of = (*(vt as *mut Vt<T>)).of;
    let r = caught(|| Ok(of.t.plan(of.e, info)));
    ret(vt, r.map(|plan| {
        (*info).idxStr = alloc(&plan);
        (*info).needToFreeIdxStr = 1;
    }))
}
unsafe extern "C" fn filter<T: Table>(cur: *mut ffi::sqlite3_vtab_cursor, num: c_int, plan: *const c_char, n: c_int, argv: *mut Value) -> c_int {
    tell::<T>(cur);
    let (of, c) = both::<T>(cur);
    let args = if n > 0 { std::slice::from_raw_parts(argv, n as usize) } else { &[] };
    let r = caught(|| of.t.filter(of.e, c, num, CStr::from_ptr(plan).to_bytes(), args));
    (*(cur as *mut Cur<T::Cursor>)).line = of.e.log.lock().unwrap().take();
    ret((*cur).pVtab, r)
}
unsafe extern "C" fn next<T: Table>(cur: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    let (of, c) = both::<T>(cur);
    ret((*cur).pVtab, caught(|| of.t.next(of.e, c)))
}
unsafe extern "C" fn eof<T: Table>(cur: *mut ffi::sqlite3_vtab_cursor) -> c_int {
    let (of, c) = both::<T>(cur);
    // (Asked once a row.)
    let done = of.t.eof(c);
    if !done {
        let n = of.t.stands_for(c);
        (*(cur as *mut Cur<T::Cursor>)).rows += n;
    }
    done as c_int
}
unsafe extern "C" fn rowid<T: Table>(cur: *mut ffi::sqlite3_vtab_cursor, out: *mut i64) -> c_int {
    let (of, c) = both::<T>(cur);
    *out = of.t.rowid(c);
    ffi::SQLITE_OK
}
unsafe extern "C" fn column<T: Table>(cur: *mut ffi::sqlite3_vtab_cursor, ctx: Ctx, col: c_int) -> c_int {
    let (of, c) = both::<T>(cur);
    match caught(|| of.t.column(of.e, c, ctx, col)) {
        Ok(()) => ffi::SQLITE_OK,
        Err(e) => {
            result_error(ctx, &e);
            ffi::SQLITE_ERROR
        }
    }
}
type Func = unsafe extern "C" fn(Ctx, c_int, *mut Value);
unsafe extern "C" fn find<T: Table>(vt: *mut ffi::sqlite3_vtab, n: c_int, name: *const c_char, f: *mut Option<Func>, arg: *mut *mut c_void) -> c_int {
    let of = (*(vt as *mut Vt<T>)).of;
    let e = of.e as *const Engine as *mut c_void;
    let name = CStr::from_ptr(name).to_bytes().to_ascii_lowercase();
    // (A column's like, x like 'rhone': SQLite checks each row with this, not its own. Not with
    // an escape: like's third argument.)
    if name == b"like" && n == 2 && of.t.folds() {
        *f = Some(crate::named::like_fn);
        return 1;
    }
    // (A column's match, x match 'church': SQLite's own only says it can't.)
    if name == b"match" && n == 2 {
        *f = Some(if of.t.folds() { crate::named::match_fn } else { crate::named::no_match_fn });
        return 1;
    }
    let (op, func, data): (_, Func, _) = match &name[..] {
        b"within" => (WITHIN, within_fn, e),
        b"intersects" => (INTERSECTS, intersects_fn, e),
        b"has_tag" => (HAS_TAG, has_tag_fn, std::ptr::null_mut()),
        b"tag_is" => (HAS_TAG, has_tag_fn, 1 as *mut c_void),
        _ => return 0,
    };
    if n != 2 || !of.t.takes(op) {
        return 0;
    }
    (*f, *arg) = (Some(func), data);
    op
}

/// A table, on a connection. (It and the engine last as long as the process.)
/// # Safety
/// `db` is open.
pub unsafe fn add<T: Table>(db: *mut ffi::sqlite3, e: &'static Engine, t: T) -> c_int {
    let m: &'static ffi::sqlite3_module = Box::leak(Box::new(ffi::sqlite3_module {
        iVersion: 1,
        xConnect: Some(connect::<T>),
        xBestIndex: Some(best_index::<T>),
        xDisconnect: Some(disconnect::<T>),
        xOpen: Some(open::<T>),
        xClose: Some(close::<T>),
        xFilter: Some(filter::<T>),
        xNext: Some(next::<T>),
        xEof: Some(eof::<T>),
        xColumn: Some(column::<T>),
        xRowid: Some(rowid::<T>),
        xFindFunction: Some(find::<T>),
        ..std::mem::zeroed()
    }));
    let of: &'static Of<T> = Box::leak(Box::new(Of { e, t }));
    ffi::sqlite3_create_module_v2(db, t.name().as_ptr(), m, of as *const Of<T> as *mut c_void, None)
}
