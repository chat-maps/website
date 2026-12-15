// SPDX-License-Identifier: AGPL-3.0-only
// Byte-level helpers for the GOB reader (js/gob/bytes.js): varints, zigzag,
// short strings, and sealed (raw-deflate) chunks.

pub struct ByteReader<'a> {
    pub buf: &'a [u8],
    pub p: usize,
}

impl<'a> ByteReader<'a> {
    pub fn new(buf: &'a [u8], p: usize) -> Self {
        ByteReader { buf, p }
    }

    pub fn remaining(&self) -> usize {
        self.buf.len() - self.p
    }

    pub fn u8(&mut self) -> u8 {
        let b = self.buf[self.p];
        self.p += 1;
        b
    }

    /// Unsigned varint (up to 64 bits).
    pub fn varint(&mut self) -> u64 {
        let mut v: u64 = 0;
        let mut shift = 0;
        loop {
            let b = self.buf[self.p];
            self.p += 1;
            v |= ((b & 0x7f) as u64) << shift;
            if b < 0x80 {
                return v;
            }
            shift += 7;
        }
    }

    pub fn svarint(&mut self) -> i64 {
        unzigzag(self.varint())
    }

    pub fn skip_varints(&mut self, mut n: u64) {
        while n > 0 {
            if self.buf[self.p] < 0x80 {
                n -= 1;
            }
            self.p += 1;
        }
    }

    /// ShortVarString: 1- or 2-byte length (7 bits, then 8 more), then UTF-8.
    pub fn short_string(&mut self) -> String {
        let mut len = self.buf[self.p] as usize;
        self.p += 1;
        if len & 0x80 != 0 {
            len = (len & 0x7f) | ((self.buf[self.p] as usize) << 7);
            self.p += 1;
        }
        // (TextDecoder: invalid UTF-8 becomes U+FFFD, as from_utf8_lossy.)
        let s = String::from_utf8_lossy(&self.buf[self.p..self.p + len]).into_owned();
        self.p += len;
        s
    }
}

pub fn unzigzag(v: u64) -> i64 {
    ((v >> 1) as i64) ^ -((v & 1) as i64)
}

/// Does a signed delta not fit in `bits` bits (two's complement)?
pub fn is_wide(delta: i64, bits: u32) -> bool {
    let lim = 1i64 << (bits - 1);
    delta < -lim || delta >= lim
}

/// A sealed chunk: u32 uncompressed size, u32 CRC32C of the uncompressed
/// data, then raw DEFLATE.
pub fn unseal_chunk(bytes: &[u8], verify: bool) -> Result<Vec<u8>, String> {
    // (An extract's tiles outside its area are in the catalog with size 0.)
    if bytes.len() < 8 {
        return Err(format!("GOB: chunk of {} bytes, too short to be sealed", bytes.len()));
    }
    let size = u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize;
    let checksum = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    thread_local! {
        static D: std::cell::RefCell<libdeflater::Decompressor> = std::cell::RefCell::new(libdeflater::Decompressor::new());
    }
    let mut out = vec![0u8; size];
    let n = D.with(|d| d.borrow_mut().deflate_decompress(&bytes[8..], &mut out)).map_err(|e| format!("GOB: inflate: {e}"))?;
    if n != size {
        return Err(format!("GOB: chunk inflated to {n} bytes, expected {size}"));
    }
    if verify && crc32c::crc32c(&out) != checksum {
        return Err("GOB: chunk checksum mismatch".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unseal_chunk_rejects_a_missing_tile() {
        // An extract (the Waterloo fixture, a box cut from the planet) lists the
        // tiles it left out with size 0: reading one is an error, not a panic.
        assert!(unseal_chunk(&[], true).is_err());
        assert!(unseal_chunk(&[1, 2, 3], true).is_err());
    }
}
