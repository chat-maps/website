// SPDX-License-Identifier: AGPL-3.0-only
//! The engine in a page's worker, as WASM: what it's called with, and the bytes it asks the
//! worker for (which waits for them: a read here is a call that returns).
use crate::host::{Host, Want};
use crate::{Res, Sql};
use rusqlite::types::Value;
use std::cell::RefCell;
use std::sync::Arc;

#[link(wasm_import_module = "furfle")]
extern "C" {
    /// Reads what a JSON [[file, at, bytes or null], …] asks for. Where its answer is (from alloc),
    /// its first 4 bytes the length of the rest: a byte, 1; each one's length (4 bytes); then
    /// each one's bytes. Or a byte, 0, and why not. Or of a JSON { any: [[n, [[file, …], …]], …] }, batches to begin, by
    /// their numbers: one's that's done, of those begun; its number (4 bytes) after the 1.
    fn read(ptr: *const u8, len: usize) -> *mut u8;
    /// The time, in ms, and how far its zone is from UTC then, in seconds.
    fn now() -> f64;
    fn zone(ms: f64) -> i32;
    fn random(ptr: *mut u8, len: usize);
}

/// What SQLite itself asks of a system (sqlite-wasm-rs's host).
mod system {
    #[no_mangle]
    unsafe extern "C" fn sqlite_wasm_sleep(_: u32) {}
    #[no_mangle]
    unsafe extern "C" fn sqlite_wasm_now_ms(out: *mut i64) -> i32 {
        *out = super::now() as i64;
        0
    }
    #[no_mangle]
    unsafe extern "C" fn sqlite_wasm_random(ptr: *mut u8, len: usize) -> i32 {
        super::random(ptr, len);
        0
    }
    #[no_mangle]
    unsafe extern "C" fn sqlite_wasm_tz_offset(s: i64, out: *mut i32) -> i32 {
        *out = super::zone(s as f64 * 1000.0);
        0
    }
}

struct Page(Option<String>);
impl Host for Page {
    fn build(&self) -> Option<String> {
        self.0.clone()
    }
    fn read_all(&self, want: &[Want]) -> Res<Vec<Vec<u8>>> {
        crate::together::read(want)
    }
}
const CUT_SHORT: &str = "the page's answer to a read is cut short";
thread_local!(static BEGUN: RefCell<std::collections::HashMap<u32, usize>> = RefCell::default());
impl Page {
    fn now(want: &[Want]) -> Res<Vec<Vec<u8>>> {
        if want.is_empty() {
            return Ok(Vec::new());
        }
        let ask = serde_json::to_vec(&want.iter().map(|w| (&w.file, w.at, w.n)).collect::<Vec<_>>()).map_err(|e| e.to_string())?;
        Self::each(&Self::answer(&ask)?, want.len())
    }
    fn any(new: &[crate::together::Batch]) -> Res<(u32, Vec<Vec<u8>>)> {
        let ask = serde_json::json!({ "any": new.iter().map(|(n, want)| (n, want.iter().map(|w| (&w.file, w.at, w.n)).collect::<Vec<_>>())).collect::<Vec<_>>() }).to_string();
        BEGUN.with_borrow_mut(|b| b.extend(new.iter().map(|(n, want)| (*n, want.len()))));
        let all = Self::answer(ask.as_bytes())?;
        let (n, rest) = all.split_first_chunk().ok_or(CUT_SHORT)?;
        let n = u32::from_le_bytes(*n);
        let long = BEGUN.with_borrow_mut(|b| b.remove(&n)).ok_or("the page's answer is to a read that wasn't asked for")?;
        Ok((n, Self::each(rest, long)?))
    }
    fn answer(ask: &[u8]) -> Res<Vec<u8>> {
        // SAFETY: the worker's answer is a buffer it had from alloc, given up to us.
        let mut all = unsafe { boxed(read(ask.as_ptr(), ask.len())) }.into_vec();
        match all.get(4) {
            None => Err(CUT_SHORT.into()),
            Some(1) => Ok(all.split_off(5)),
            _ => Err(String::from_utf8_lossy(&all[5..]).into_owned()),
        }
    }
    fn each(rest: &[u8], n: usize) -> Res<Vec<Vec<u8>>> {
        let bad = || CUT_SHORT.to_string();
        let (lens, mut data) = rest.split_at_checked(n * 4).ok_or_else(bad)?;
        lens.chunks_exact(4).map(|n| {
            let (one, left) = data.split_at_checked(u32::from_le_bytes([n[0], n[1], n[2], n[3]]) as usize).ok_or_else(bad)?;
            data = left;
            Ok(one.to_vec())
        }).collect()
    }
}

/// A buffer of `n` bytes, after 4 that say so. (Freed by whoever it's given to.)
#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    let mut b = Vec::with_capacity(n + 4);
    b.extend_from_slice(&(n as u32).to_le_bytes());
    b.resize(n + 4, 0);
    Box::into_raw(b.into_boxed_slice()) as *mut u8
}
unsafe fn boxed(p: *mut u8) -> Box<[u8]> {
    let n = u32::from_le_bytes(*(p as *const [u8; 4])) as usize + 4;
    Box::from_raw(std::ptr::slice_from_raw_parts_mut(p, n))
}
unsafe fn given(p: *mut u8) -> Vec<u8> {
    boxed(p)[4..].to_vec()
}
/// # Safety
/// `p` is from `alloc` or `query`, and not used again.
#[no_mangle]
pub unsafe extern "C" fn free(p: *mut u8) {
    drop(boxed(p));
}

thread_local!(static FAILED: RefCell<String> = const { RefCell::new(String::new()) });
/// Why a call here panicked, to be freed: JSON, a text ("": it didn't, but ran out of memory).
/// The instance is of no more use: engine.js makes another.
#[no_mangle]
pub extern "C" fn failed() -> *mut u8 {
    json(FAILED.with_borrow(|s| serde_json::to_vec(s).unwrap_or_default()))
}

thread_local!(static SQL: RefCell<Option<Sql>> = const { RefCell::new(None) });

/// Runs a query: `p` (from alloc, given up) a JSON { sql, params: { name: value }, outlines:
/// whether shapes may be outlines (Sql::given) }, or { wholes: ids } (Sql::wholes); each may say the build's name, and the latest (latest.json's, its layers read as latest/NAME.layer). Its answer,
/// to be freed: a byte, 1, then the columns' and rows' numbers (4 bytes each), and each name and
/// value: a byte (0 null, 1 a whole number, 2 a number: 8 bytes; 3 text, 4 a blob: 4 bytes of
/// length and it); then which are outlines. Or a byte, 0, and the error.
/// # Safety
/// `p` is from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn query(p: *mut u8) -> *mut u8 {
    static HOOK: std::sync::Once = std::sync::Once::new();
    HOOK.call_once(|| std::panic::set_hook(Box::new(|p| FAILED.with(|f| if let Ok(mut f) = f.try_borrow_mut() { *f = p.to_string() }))));
    let out = answer(&given(p)).unwrap_or_else(|e| [&[0], e.as_bytes()].concat());
    let to = alloc(out.len());
    std::ptr::copy_nonoverlapping(out.as_ptr(), to.add(4), out.len());
    to
}
/// What the last query asked of each table, to be freed: JSON, log.rs's lines.
#[no_mangle]
pub extern "C" fn asked() -> *mut u8 {
    json(SQL.with_borrow(|s| serde_json::to_vec(&s.as_ref().map_or(Vec::new(), Sql::asked)).unwrap_or_default()))
}
/// What may surprise in the last answer (Sql::notes), to be freed: JSON, a list of what to say.
/// # Safety
/// `p` is from `alloc`, given up: a JSON [its SQL, whether it found nothing].
#[no_mangle]
pub unsafe extern "C" fn notes(p: *mut u8) -> *mut u8 {
    let said = serde_json::from_slice(&given(p)).map_or(Vec::new(), |(sql, none): (String, bool)| SQL.with_borrow(|s| s.as_ref().map_or(Vec::new(), |s| s.notes(&sql, none))));
    json(serde_json::to_vec(&said).unwrap_or_default())
}
/// The huge shapes it read, by what became of them, to be freed: JSON, log.rs's AllShapes, or null.
#[no_mangle]
pub extern "C" fn shapes() -> *mut u8 {
    json(SQL.with_borrow(|s| serde_json::to_vec(&s.as_ref().map(Sql::shapes)).unwrap_or_default()))
}
fn json(out: Vec<u8>) -> *mut u8 {
    let to = alloc(out.len());
    // SAFETY: alloc's, of that length.
    unsafe { std::ptr::copy_nonoverlapping(out.as_ptr(), to.add(4), out.len()) };
    to
}
fn answer(ask: &[u8]) -> Res<Vec<u8>> {
    #[derive(serde::Deserialize)]
    struct Ask {
        #[serde(default)]
        sql: String,
        #[serde(default)]
        params: serde_json::Map<String, serde_json::Value>,
        #[serde(default)]
        outlines: bool,
        #[serde(default)]
        wholes: Option<Vec<String>>,
        #[serde(default)]
        build: Option<String>,
        #[serde(default)]
        latest: Option<crate::latest::Said>,
        /// Each layer's part after the one before (a test's).
        #[serde(default)]
        apart: bool,
    }
    let ask: Ask = serde_json::from_slice(ask).map_err(|e| e.to_string())?;
    let params: Vec<(String, Value)> = ask.params.into_iter().map(|(k, v)| {
        use serde_json::Value as J;
        (k, match v {
            J::Null => Value::Null,
            J::String(s) => Value::Text(s),
            J::Number(n) => n.as_i64().map_or_else(|| Value::Real(n.as_f64().unwrap_or(0.0)), Value::Integer),
            v => Value::Text(v.to_string()),
        })
    }).collect();
    crate::together::apart(ask.apart);
    SQL.with_borrow_mut(|sql| {
        let sql = match sql {
            Some(s) => s,
            None => {
                crate::together::by(crate::together::Reads { all: Page::now, any: Page::any });
                let host: Arc<dyn Host> = Arc::new(Page(ask.build));
                let layers = ask.latest.as_ref().map_or(Ok(Vec::new()), |l| l.layers(&host, "latest/"))?;
                sql.insert(Sql::open_with(host, layers, ask.latest.map(|l| l.to))?)
            }
        };
        let (a, metres) = if let Some(ids) = &ask.wholes {
            (sql.wholes(ids)?, 0.0)
        } else {
            sql.fresh()?;
            if ask.outlines { sql.given(&ask.sql, &params)? } else { (sql.query(&ask.sql, &params)?, 0.0) }
        };
        let mut out = vec![1];
        let long = |out: &mut Vec<u8>, t: u8, b: &[u8]| {
            out.push(t);
            out.extend_from_slice(&(b.len() as u32).to_le_bytes());
            out.extend_from_slice(b);
        };
        out.extend_from_slice(&(a.columns.len() as u32).to_le_bytes());
        out.extend_from_slice(&(a.rows.len() as u32).to_le_bytes());
        a.columns.iter().for_each(|c| long(&mut out, 3, c.as_bytes()));
        for v in a.rows.iter().flatten() {
            match v {
                Value::Null => out.push(0),
                Value::Integer(n) => { out.push(1); out.extend_from_slice(&n.to_le_bytes()) }
                Value::Real(n) => { out.push(2); out.extend_from_slice(&n.to_le_bytes()) }
                Value::Text(s) => long(&mut out, 3, s.as_bytes()),
                Value::Blob(b) => long(&mut out, 4, b),
            }
        }
        // (Then the shapes that are outlines: how many, how far off, and each one's row, column and whose.)
        out.extend_from_slice(&(a.outlines.len() as u32).to_le_bytes());
        out.extend_from_slice(&metres.to_le_bytes());
        for (row, col, osm) in &a.outlines {
            out.extend_from_slice(&(*row as u32).to_le_bytes());
            out.extend_from_slice(&(*col as u32).to_le_bytes());
            long(&mut out, 3, osm.as_bytes());
        }
        Ok(out)
    })
}
