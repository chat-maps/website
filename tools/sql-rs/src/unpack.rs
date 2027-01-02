// SPDX-License-Identifier: AGPL-3.0-only
//! A build's packed bytes (js/goblin/unpack.js): zstd frames, each of its own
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
    /// Of these, the reads of those not read yet (to read with something else, #1514), and where.
    pub fn missing(&self, ids: &[u32]) -> Vec<(u32, Want)> {
        let had = self.0.lock().unwrap();
        let mut ids: Vec<u32> = ids.iter().copied().filter(|id| !had.contains_key(id)).collect();
        ids.sort_unstable();
        ids.dedup();
        ids.into_iter().map(|id| (id, Want { file: format!("dicts/{id}.zdict"), at: 0, n: None })).collect()
    }
    /// One read with something else.
    pub fn put(&self, id: u32, b: &[u8]) {
        self.0.lock().unwrap().entry(id).or_insert_with(|| Arc::new(DecoderDictionary::copy(b)));
    }
    /// Those these need, read together. (By each one's first frame: any other's, as it's unpacked.)
    pub fn ready<'a>(&self, h: &dyn Host, each: impl Iterator<Item = &'a [u8]>) -> Res<()> {
        let mut had = self.0.lock().unwrap();
        let mut ids: Vec<u32> = each.filter_map(|b| Some(zstd::zstd_safe::get_dict_id_from_frame(b)?.get())).filter(|id| !had.contains_key(id)).collect();
        ids.sort_unstable();
        ids.dedup();
        let got = h.read_all(&ids.iter().map(|id| Want { file: format!("dicts/{id}.zdict"), at: 0, n: None }).collect::<Vec<_>>())?;
        had.extend(ids.into_iter().zip(got).map(|(id, b)| (id, Arc::new(DecoderDictionary::copy(&b)))));
        Ok(())
    }
}

thread_local!(static CONTEXT: std::cell::RefCell<zstd::zstd_safe::DCtx<'static>> = std::cell::RefCell::new(zstd::zstd_safe::DCtx::create()));
/// What a frame may say it is and be made room for: more is read as it comes.
const MOST: u64 = 1 << 28;

pub fn unpack(h: &dyn Host, dicts: &Dicts, b: &[u8]) -> Res<Vec<u8>> {
    use std::io::Read;
    let mut out = Vec::new();
    if !b.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) {
        return Err("a piece that isn't zstd (a build from before #845?)".into());
    }
    let mut at = 0;
    while at < b.len() {
        let n = zstd::zstd_safe::find_frame_compressed_size(&b[at..]).map_err(|_| "not a zstd frame".to_string())?;
        let f = &b[at..at + n];
        at += n;
        let dict = zstd::zstd_safe::get_dict_id_from_frame(f).map(|id| dicts.get(h, id.get())).transpose()?;
        // (Its size said, as the builds' are: all at once, by this thread's own context: one made
        // each time was a tenth of a count.)
        if let Some(n) = zstd::zstd_safe::get_frame_content_size(f).ok().flatten().filter(|&n| n <= MOST) {
            let mut all = Vec::with_capacity(n as usize);
            CONTEXT.with_borrow_mut(|c| match &dict {
                None => c.decompress(&mut all, f),
                Some(d) => c.decompress_using_ddict(&mut all, f, d.as_ddict()),
            }).map_err(|e| format!("zstd: {}", zstd::zstd_safe::get_error_name(e)))?;
            if out.is_empty() { out = all } else { out.extend(all) }
            continue;
        }
        match &dict {
            None => zstd::stream::read::Decoder::with_buffer(f).and_then(|mut d| d.read_to_end(&mut out)),
            Some(d) => zstd::stream::read::Decoder::with_prepared_dictionary(f, d).and_then(|mut r| r.read_to_end(&mut out)),
        }
        .map_err(|e| format!("zstd: {e}"))?;
    }
    Ok(out)
}
