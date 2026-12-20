// SPDX-License-Identifier: AGPL-3.0-only
// The packs' gzip.

/// libdeflate's level 8. (9 is 0.04% smaller on France's packs but took themed about 8%
/// longer; 6, 0.4% bigger and 13% quicker. Its most, 12, is 1.7% smaller than 9 on BC's
/// pack, but took themed twice as long: 17.9 s, not 8.7.)
pub fn gzip(input: &[u8]) -> Vec<u8> {
    thread_local! {
        static C: std::cell::RefCell<libdeflater::Compressor> = std::cell::RefCell::new(libdeflater::Compressor::new(libdeflater::CompressionLvl::new(8).unwrap()));
    }
    C.with(|c| {
        let mut c = c.borrow_mut();
        let mut out = vec![0u8; c.gzip_compress_bound(input.len())];
        let n = c.gzip_compress(input, &mut out).unwrap();
        out.truncate(n);
        out
    })
}
