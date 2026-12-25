// SPDX-License-Identifier: AGPL-3.0-only
// The engine's WASM host: `read` is given by the worker it runs in, and may block (a page's
// SQLite worker already waits on shared memory for its reads: js/sql/db.js).
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = globalThis, js_name = spikeRead)]
    fn read(file: &str, at: f64, n: f64) -> Vec<u8>;
    #[wasm_bindgen(js_namespace = globalThis, js_name = spikeLap)]
    fn lap(what: &str);
}
struct Page;
impl crate::Host for Page {
    fn read(&self, file: &str, at: u64, n: Option<usize>) -> Vec<u8> {
        read(file, at as f64, n.map_or(-1.0, |n| n as f64))
    }
    fn lap(&self, what: &str) {
        lap(what)
    }
}
#[wasm_bindgen]
pub fn query(place: &str, key: &str, value: &str, how: &str) -> String {
    crate::run(&Page, place, key, value, how)
}
