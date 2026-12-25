#!/bin/sh
# The spike as WASM, in target/pkg (needs clang, the wasm32-unknown-unknown target, and
# wasm-bindgen-cli of Cargo.lock's version).
set -eu
cd "$(dirname "$0")"
RUSTFLAGS="-C target-feature=+simd128,+bulk-memory" CARGO_TARGET_DIR=target/w cargo build --profile ${PROFILE:-release} --lib --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir ${OUT:-target/pkg} target/w/wasm32-unknown-unknown/${PROFILE:-release}/sql_spike.wasm
