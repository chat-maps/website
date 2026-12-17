#!/usr/bin/env bash
# Sets up a fresh Ubuntu or Debian VM (x86-64 or ARM) to run tools/goblin/pipeline.sh:
#   curl -fsSL https://raw.githubusercontent.com/chat-maps/website/main/tools/goblin/vm-setup.sh | sudo bash
# or, from a checkout: sudo tools/goblin/vm-setup.sh
# It installs what the build needs (build tools, zstd, rclone, Node 22, Rust, the AWS CLI),
# raises the open-files limit (goblin-rs names opens many files), clones the repo and builds
# goblin-rs. Run again, it skips what's there. It asks for no keys: for uploads, run
# `aws configure` yourself afterwards.
#   REPO_DIR  where the repo goes (default: the home of the user running sudo, /website)
set -euo pipefail

if [ "$(id -u)" != 0 ]; then echo "run it as root (sudo)" >&2; exit 1; fi
USER_NAME=${SUDO_USER:-root}
HOME_DIR=$(getent passwd "$USER_NAME" | cut -d: -f6)
REPO_DIR=${REPO_DIR:-$HOME_DIR/website}
as_user() { if [ "$USER_NAME" = root ]; then bash -lc "$1"; else sudo -u "$USER_NAME" -H bash -lc "$1"; fi; }
log() { echo "[$(date -u +%H:%M:%S)] $*"; }
case "$(uname -m)" in
  x86_64) NODE_ARCH=x64; DEB_ARCH=amd64; AWS_ARCH=x86_64 ;;
  aarch64) NODE_ARCH=arm64; DEB_ARCH=arm64; AWS_ARCH=aarch64 ;;
  *) echo "unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

log "packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq build-essential pkg-config git curl ca-certificates unzip xz-utils zstd time tmux > /dev/null

if ! command -v rclone > /dev/null; then
  log "rclone (the planet's download: many streams at once)"
  curl -fsSL -o "$TMP/rclone.deb" "https://downloads.rclone.org/rclone-current-linux-$DEB_ARCH.deb"
  dpkg -i "$TMP/rclone.deb" > /dev/null
fi

if ! command -v node > /dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  log "Node 22"
  base=https://nodejs.org/dist/latest-v22.x
  curl -fsSL -o "$TMP/SHASUMS256.txt" "$base/SHASUMS256.txt"
  file=$(grep -o "node-v22[^ ]*-linux-$NODE_ARCH.tar.xz" "$TMP/SHASUMS256.txt")
  curl -fsSL -o "$TMP/$file" "$base/$file"
  (cd "$TMP" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet)
  tar -xJf "$TMP/$file" -C /usr/local --strip-components=1 --exclude CHANGELOG.md --exclude LICENSE --exclude README.md
fi

if ! command -v aws > /dev/null; then
  log "AWS CLI (uploads to R2)"
  curl -fsSL -o "$TMP/awscli.zip" "https://awscli.amazonaws.com/awscli-exe-linux-$AWS_ARCH.zip"
  unzip -q "$TMP/awscli.zip" -d "$TMP"
  "$TMP/aws/install" > /dev/null
fi

if ! as_user 'command -v cargo' > /dev/null; then
  log "Rust"
  as_user 'curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path > /dev/null'
  as_user 'grep -q cargo/env ~/.profile || echo ". \"\$HOME/.cargo/env\"" >> ~/.profile'
fi

log "open files: 65536 (from the next login)"
echo "* soft nofile 65536
* hard nofile 65536
root soft nofile 65536
root hard nofile 65536" > /etc/security/limits.d/goblin.conf

if [ ! -d "$REPO_DIR/.git" ]; then
  log "the repo, to $REPO_DIR"
  as_user "git clone -q https://github.com/chat-maps/website.git '$REPO_DIR'"
else
  log "the repo: $REPO_DIR is there already (not updated)"
fi

log "goblin-rs"
as_user "cd '$REPO_DIR' && cargo build --release --locked --quiet --manifest-path tools/goblin-rs/Cargo.toml"

log "done. Next: log out and in again (for the open-files limit), aws configure for uploads, then:"
echo "  cd $REPO_DIR && tmux new -s goblin"
echo "  tools/goblin/pipeline.sh planet"
