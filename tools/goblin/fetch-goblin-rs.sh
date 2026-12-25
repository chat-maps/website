#!/usr/bin/env bash
# Puts goblin-rs in tools/goblin-rs/target/release, prebuilt (.github/workflows/goblin-rs-release.yml)
# when there is one for this checkout's tools/goblin-rs, else built with cargo:
#   tools/goblin/fetch-goblin-rs.sh   (exit 0: it's there; with NO_BUILD=1, exit 1 if there's no prebuilt one)
# A prebuilt one is used only if tools/goblin-rs is as committed (no local changes), and
# only once its SHA-256 checks out. target/release/goblin-rs.tree says which tree it's from.
set -euo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd)
OUT=$REPO/tools/goblin-rs/target/release
log() { echo "[$(date -u +%H:%M:%S)] $*"; }
build() {
  [ "${NO_BUILD:-}" != 1 ] || exit 1
  log "goblin-rs: building it"
  rm -f "$OUT/goblin-rs.tree"
  if ! command -v cargo > /dev/null; then
    [ -s "$HOME/.cargo/env" ] || { log "Rust (rustup)"; curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path > /dev/null; }
    . "$HOME/.cargo/env"
  fi
  # (From its folder: its .cargo/config.toml, the CPU it's built for, is read from there.)
  (cd "$REPO/tools/goblin-rs" && cargo build --release --locked --quiet)
  exit 0
}

tree=$(git -C "$REPO" rev-parse HEAD:tools/goblin-rs 2> /dev/null) || build
git -C "$REPO" diff --quiet HEAD -- tools/goblin-rs 2> /dev/null || build
[ "$(cat "$OUT/goblin-rs.tree" 2> /dev/null)" = "$tree" ] && [ -x "$OUT/goblin-rs" ] && exit 0
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) arch=x86_64 ;; Linux-aarch64) arch=aarch64 ;;
  Darwin-arm64) arch=darwin-aarch64 ;; Darwin-x86_64) arch=darwin-x86_64 ;;
  *) build ;;
esac
sha256check() { if command -v sha256sum > /dev/null; then sha256sum -c --quiet "$1"; else shasum -a 256 -c --quiet "$1"; fi; }
command -v zstd > /dev/null || build

name=goblin-rs-$tree-$arch.zst
url=${GOBLIN_RS_BASE:-https://github.com/chat-maps/website/releases/download/goblin-rs-bin}/$name
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if curl -fsSL --retry 3 -o "$tmp/$name" "$url" && curl -fsSL --retry 3 -o "$tmp/$name.sha256" "$url.sha256" \
  && (cd "$tmp" && sha256check "$name.sha256") && zstd -q -d "$tmp/$name" -o "$tmp/goblin-rs" && chmod +x "$tmp/goblin-rs" \
  && { "$tmp/goblin-rs" 2>&1 || true; } | grep -q '^usage: goblin-rs'; then # (it runs here: this glibc, this CPU; its usage exits 2)
  mkdir -p "$OUT"
  mv "$tmp/goblin-rs" "$OUT/goblin-rs"
  echo "$tree" > "$OUT/goblin-rs.tree"
  log "goblin-rs: prebuilt ($tree, $arch)"
else
  log "goblin-rs: no prebuilt one for $tree ($arch)"
  build
fi
