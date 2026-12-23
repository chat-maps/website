// SPDX-License-Identifier: AGPL-3.0-only
// The packs' gzip.

/// libdeflate's level 6 (#809: on Belgium's packs 0.17% bigger than 8, for a fifth less
/// of gzip's time, 3.5% of themed's. 9 is 0.04% smaller than 8 on France's packs but took
/// themed about 8% longer. Its most, 12, is 1.7% smaller than 9 on BC's pack, but took
/// themed twice as long: 17.9 s, not 8.7.)
pub fn gzip(input: &[u8]) -> Vec<u8> {
    thread_local! {
        static C: std::cell::RefCell<libdeflater::Compressor> = std::cell::RefCell::new(libdeflater::Compressor::new(libdeflater::CompressionLvl::new(6).unwrap()));
    }
    C.with(|c| {
        let mut c = c.borrow_mut();
        let mut out = vec![0u8; c.gzip_compress_bound(input.len())];
        let n = c.gzip_compress(input, &mut out).unwrap();
        out.truncate(n);
        out
    })
}
