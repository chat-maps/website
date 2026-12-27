#!/bin/sh
# The SQL page's engine: tools/sql-rs as WASM, in js/sqlwasm/ (not in git). Needs Rust and clang.
set -e
cd "$(dirname "$0")"
rustup target add wasm32-unknown-unknown > /dev/null 2>&1 || true
# (Without its functions' names, a tenth of it.)
CARGO_PROFILE_RELEASE_STRIP=symbols cargo rustc --release --locked --lib --crate-type cdylib --target wasm32-unknown-unknown "$@"
cp "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/furfle_sql.wasm" ../../js/sqlwasm/
node engine.mjs stamp
