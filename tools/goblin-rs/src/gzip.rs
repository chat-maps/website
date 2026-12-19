// SPDX-License-Identifier: AGPL-3.0-only
// The packs' gzip.

/// libdeflate's level 9, a little smaller than Node's level 9. (Its most, 12, is 1.7%
/// smaller than this on BC's pack, but took themed twice as long: 17.9 s, not 8.7.)
pub fn gzip(input: &[u8]) -> Vec<u8> {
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
