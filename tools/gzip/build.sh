#!/bin/sh
# js/goblin/gzipdec.wasm: libdeflate's gzip decoder for the browser, from libdeflate's
# own source, by clang (wasm32, no libc: tools/zstd/shim). Faster than the browser's
# DecompressionStream for the packs' many small pieces (#344).
#   tools/gzip/build.sh      (needs curl, clang with the wasm32 target, wasm-ld)
set -eu
V=1.24 SHA=a0dda1c4b804742066db07b9510876edd09cc0ca06cdc32c5dfe1b2016a26463
here=$(cd "$(dirname "$0")" && pwd) tmp=$(mktemp -d)
curl -sSfL -o "$tmp/ld.tar.gz" "https://github.com/ebiggers/libdeflate/releases/download/v$V/libdeflate-$V.tar.gz"
echo "$SHA  $tmp/ld.tar.gz" | sha256sum -c -
tar xzf "$tmp/ld.tar.gz" -C "$tmp"
src="$tmp/libdeflate-$V"
clang --target=wasm32 -O2 -nostdlib -ffreestanding -mbulk-memory -DNDEBUG \
  -I"$here/../zstd/shim" -I"$src" \
  -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all \
  -o "$here/../../js/goblin/gzipdec.wasm" "$here/gdec.c" \
  "$src/lib/deflate_decompress.c" "$src/lib/gzip_decompress.c" "$src/lib/crc32.c" "$src/lib/utils.c"
cp "$src/COPYING" "$here/../../js/goblin/gzipdec.wasm.LICENSE"
echo "js/goblin/gzipdec.wasm: $(wc -c < "$here/../../js/goblin/gzipdec.wasm") bytes, libdeflate $V"
