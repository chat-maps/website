// SPDX-License-Identifier: AGPL-3.0-only
// gzip as Node's zlib.gzipSync(bytes, { level }) writes it, byte for byte: Node's own
// zlib (zlib/ORIGIN, built by build.rs with Z_PREFIX), whose deflate isn't canonical zlib's.

use std::os::raw::{c_char, c_int, c_uint, c_ulong, c_void};

#[repr(C)]
struct ZStream {
    next_in: *const u8,
    avail_in: c_uint,
    total_in: c_ulong,
    next_out: *mut u8,
    avail_out: c_uint,
    total_out: c_ulong,
    msg: *const c_char,
    state: *mut c_void,
    zalloc: *const c_void,
    zfree: *const c_void,
    opaque: *mut c_void,
    data_type: c_int,
    adler: c_ulong,
    reserved: c_ulong,
}

extern "C" {
    fn z_deflateInit2_(s: *mut ZStream, level: c_int, method: c_int, window: c_int, mem: c_int, strategy: c_int, version: *const c_char, size: c_int) -> c_int;
    fn z_deflateBound(s: *mut ZStream, len: c_ulong) -> c_ulong;
    fn z_deflate(s: *mut ZStream, flush: c_int) -> c_int;
    fn z_deflateEnd(s: *mut ZStream) -> c_int;
}

const Z_FINISH: c_int = 4;
const Z_STREAM_END: c_int = 1;

/// The pack's gzip: libdeflate's level 9, a little smaller than Node's level 9. (Its most,
/// 12, is 1.7% smaller than this on BC's pack, but took themed twice as long: 17.9 s, not
/// 8.7.) GZIP=node: Node's gzipSync(b, { level: 9 }) instead, byte for byte as
/// tools/goblin/themed.mjs writes it (CI's check that the two convert alike).
pub fn pack_gzip(input: &[u8]) -> Vec<u8> {
    static NODE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if *NODE.get_or_init(|| std::env::var("GZIP").is_ok_and(|v| v == "node")) {
        return gzip(input, 9);
    }
    thread_local! {
        static C: std::cell::RefCell<libdeflater::Compressor> = std::cell::RefCell::new(libdeflater::Compressor::new(libdeflater::CompressionLvl::new(9).unwrap()));
    }
    C.with(|c| {
        let mut c = c.borrow_mut();
        let mut out = vec![0u8; c.gzip_compress_bound(input.len())];
        let n = c.gzip_compress(input, &mut out).unwrap();
        out.truncate(n);
        out
    })
}

pub fn gzip(input: &[u8], level: i32) -> Vec<u8> {
    unsafe {
        let mut s: ZStream = std::mem::zeroed();
        // windowBits 15 + 16 (a gzip wrapper), memLevel 8: Node's defaults.
        let r = z_deflateInit2_(&mut s, level, 8, 31, 8, 0, c"1.3.1".as_ptr(), std::mem::size_of::<ZStream>() as c_int);
        assert_eq!(r, 0, "deflateInit2: {r}");
        let cap = z_deflateBound(&mut s, input.len() as c_ulong) as usize;
        let mut out = vec![0u8; cap];
        s.next_in = input.as_ptr();
        s.avail_in = input.len() as c_uint;
        s.next_out = out.as_mut_ptr();
        s.avail_out = cap as c_uint;
        let r = z_deflate(&mut s, Z_FINISH);
        assert_eq!(r, Z_STREAM_END, "deflate: {r}");
        out.truncate(cap - s.avail_out as usize);
        z_deflateEnd(&mut s);
        out
    }
}
