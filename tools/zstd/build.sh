#!/bin/sh
# js/goblin/zstddec.wasm: zstd's decoder (with dictionaries) for the browser, from zstd's
# own source, its single-file decoder, by clang (wasm32, no libc: tools/zstd/shim).
#   tools/zstd/build.sh      (needs curl, python3, clang with the wasm32 target, wasm-ld)
set -eu
V=1.5.7 SHA=eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3
here=$(cd "$(dirname "$0")" && pwd) tmp=$(mktemp -d)
curl -sSfL -o "$tmp/zstd.tar.gz" "https://github.com/facebook/zstd/releases/download/v$V/zstd-$V.tar.gz"
echo "$SHA  $tmp/zstd.tar.gz" | sha256sum -c -
tar xzf "$tmp/zstd.tar.gz" -C "$tmp"
(cd "$tmp/zstd-$V/build/single_file_libs" && ./create_single_file_decoder.sh >/dev/null 2>&1)
clang --target=wasm32 -Oz -nostdlib -ffreestanding -mbulk-memory -DNDEBUG \
  -I"$here/shim" -I"$tmp/zstd-$V/build/single_file_libs" \
  -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all \
  -o "$here/../../js/goblin/zstddec.wasm" "$here/zdec.c"
cp "$tmp/zstd-$V/LICENSE" "$here/../../js/goblin/zstddec.wasm.LICENSE"
echo "js/goblin/zstddec.wasm: $(wc -c < "$here/../../js/goblin/zstddec.wasm") bytes, zstd $V"
