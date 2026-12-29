// SPDX-License-Identifier: AGPL-3.0-only
// The packs' compression: zstd (pack, unpack).

/// For tests (QRank's CSV, which is gzip): gzip as builds wrote it before #845,
/// libdeflate's level 6 (#809: on Belgium's packs 0.17% bigger than 8, for a fifth less
/// of gzip's time, 3.5% of themed's. 9 is 0.04% smaller than 8 on France's packs but took
/// themed about 8% longer. Its most, 12, is 1.7% smaller than 9 on BC's pack, but took
/// themed twice as long: 17.9 s, not 8.7.)
#[cfg(test)]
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

// (A thread's compressors, kept: a new one for each piece costs more than the piece.)
thread_local! {
    static PLAIN: std::cell::RefCell<Option<zstd::bulk::Compressor<'static>>> = const { std::cell::RefCell::new(None) };
    static WITH: std::cell::RefCell<Vec<Option<zstd::bulk::Compressor<'static>>>> = const { std::cell::RefCell::new(Vec::new()) };
}
/// This thread's compressors freed (tens of MB, once they've met a big piece): the next piece makes its own.
pub fn let_go() {
    PLAIN.with(|c| *c.borrow_mut() = None);
    WITH.with(|c| c.borrow_mut().clear());
}

/// A pack's piece, compressed (#845): a zstd frame, level 6. On Ontario, themed's packs are
/// gzip's size (564.9 MB, against 565.3) in a little less time (17.1 s, against 18.3); 3 is
/// 1.2% bigger for 15.6 s, and 19 (on its blocks) only 0.5% smaller for about 7x the time. The browser decodes zstd about 6x faster than gzip
/// (js/goblin/unpack.js).
pub fn pack(input: &[u8]) -> Vec<u8> {
    PLAIN.with(|c| {
        let mut c = c.borrow_mut();
        let c = c.get_or_insert_with(|| zstd::bulk::Compressor::new(6).unwrap());
        c.include_contentsize(true).unwrap();
        c.compress(input).unwrap()
    })
}

/// A small file read whole on a visit (an index's tiles, the by-kind copy's root and pieces,
/// #1190): level 19, the most it's worth. On the planet's tiles.bin (11.4 MB) 7.9 MB, against
/// 8.3 at 6 and gzip's 8.4, in 7 s.
pub fn pack_small(input: &[u8]) -> Vec<u8> {
    let mut c = zstd::bulk::Compressor::new(19).unwrap();
    c.include_contentsize(true).unwrap();
    c.compress(input).unwrap()
}

/// The same with a dictionary (dicts.rs of), or as pack without.
pub fn pack_with(input: &[u8], dict: Option<usize>) -> Vec<u8> {
    let Some(d) = dict else { return pack(input) };
    WITH.with(|c| {
        let mut c = c.borrow_mut();
        c.resize_with(crate::dicts::all().len(), || None);
        let c = c[d].get_or_insert_with(|| zstd::bulk::Compressor::with_dictionary(6, &crate::dicts::all()[d].2).unwrap());
        c.include_contentsize(true).unwrap();
        c.compress(input).unwrap()
    })
}

/// A piece's bytes, decompressed: zstd frames (pack's, each with the dictionary it says, if any).
pub fn unpack(bytes: &[u8]) -> Vec<u8> {
    assert!(bytes.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]), "a piece that isn't zstd (a build from before #845?)");
    let (mut out, mut at) = (Vec::new(), 0);
    while at < bytes.len() {
        let f = &bytes[at..at + zstd::zstd_safe::find_frame_compressed_size(&bytes[at..]).expect("a zstd frame")];
        at += f.len();
        match zstd::zstd_safe::get_dict_id_from_frame(f) {
            None => out.append(&mut zstd::decode_all(f).unwrap()),
            Some(id) => {
                let d = crate::dicts::by_id(id.get()).unwrap_or_else(|| panic!("no dictionary {id}: not in the packs' dicts/"));
                std::io::Read::read_to_end(&mut zstd::stream::read::Decoder::with_dictionary(f, d).unwrap(), &mut out).unwrap();
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn pack_is_zstd_and_unpacks() {
        let raw = b"amenity=cafe amenity=cafe amenity=cafe".repeat(20);
        let z = super::pack(&raw);
        assert_eq!(&z[..4], &[0x28, 0xb5, 0x2f, 0xfd]);
        assert_eq!(super::unpack(&z), raw);
    }
}
