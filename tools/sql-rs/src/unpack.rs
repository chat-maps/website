// SPDX-License-Identifier: AGPL-3.0-only
//! A build's packed bytes (js/goblin/unpack.js): gzip, or zstd frames, each of its own
//! dictionary (dicts/<id>.zdict) or none.
use crate::{host::{Host, Want}, Res};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use zstd::dict::DecoderDictionary;

#[derive(Default)]
pub struct Dicts(Mutex<HashMap<u32, Arc<DecoderDictionary<'static>>>>);
impl Dicts {
    fn get(&self, h: &dyn Host, id: u32) -> Res<Arc<DecoderDictionary<'static>>> {
        // (Held while it's read: others wait for it, not each read it.)
        let mut had = self.0.lock().unwrap();
        if let Some(d) = had.get(&id) {
            return Ok(d.clone());
        }
        let d = Arc::new(DecoderDictionary::copy(&h.read(&format!("dicts/{id}.zdict"), 0, None)?));
        had.insert(id, d.clone());
        Ok(d)
    }
    /// Those these need, read together. (By each one's first frame: any other's, as it's unpacked.)
    pub fn ready<'a>(&self, h: &dyn Host, each: impl Iterator<Item = &'a [u8]>) -> Res<()> {
        let mut had = self.0.lock().unwrap();
        let mut ids: Vec<u32> = each.filter(|b| !b.starts_with(&[0x1f, 0x8b])).filter_map(|b| Some(zstd::zstd_safe::get_dict_id_from_frame(b)?.get())).filter(|id| !had.contains_key(id)).collect();
        ids.sort_unstable();
        ids.dedup();
        let got = h.read_all(&ids.iter().map(|id| Want { file: format!("dicts/{id}.zdict"), at: 0, n: None }).collect::<Vec<_>>())?;
        had.extend(ids.into_iter().zip(got).map(|(id, b)| (id, Arc::new(DecoderDictionary::copy(&b)))));
        Ok(())
    }
}

pub fn unpack(h: &dyn Host, dicts: &Dicts, b: &[u8]) -> Res<Vec<u8>> {
    use std::io::Read;
    let mut out = Vec::new();
    if b.starts_with(&[0x1f, 0x8b]) {
        flate2::read::MultiGzDecoder::new(b).read_to_end(&mut out).map_err(|e| format!("gzip: {e}"))?;
        return Ok(out);
    }
    let mut at = 0;
    while at < b.len() {
        let n = zstd::zstd_safe::find_frame_compressed_size(&b[at..]).map_err(|_| "not a zstd frame".to_string())?;
        let f = &b[at..at + n];
        at += n;
        match zstd::zstd_safe::get_dict_id_from_frame(f) {
            None => zstd::stream::read::Decoder::with_buffer(f).and_then(|mut d| d.read_to_end(&mut out)),
            Some(id) => {
                let d = dicts.get(h, id.get())?;
                let r = zstd::stream::read::Decoder::with_prepared_dictionary(f, &d).and_then(|mut r| r.read_to_end(&mut out));
                r
            }
        }
        .map_err(|e| format!("zstd: {e}"))?;
    }
    Ok(out)
}
