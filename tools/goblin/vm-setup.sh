#!/usr/bin/env bash
# Sets up a fresh Ubuntu or Debian VM (x86-64 or ARM) to run tools/goblin/pipeline.sh:
#   curl -fsSL https://raw.githubusercontent.com/chat-maps/website/main/tools/goblin/vm-setup.sh | sudo bash
# or, from a checkout: sudo tools/goblin/vm-setup.sh
# It installs what the build needs (build tools, zstd, iftop, perf, rclone, Node 22, Rust, the AWS CLI),
# clones the repo and fetches goblin-rs prebuilt (else installs Rust and builds it). Run again, it skips what's there. It asks for no keys: for uploads, run
# `aws configure` yourself afterwards (rclone reads its keys too).
# It starts the planet's download (into REPO_DIR/goblin-work/planet, where pipeline.sh planet
# looks for it, run from REPO_DIR) as soon as it has rclone, Node and the repo.
#   REPO_DIR  where the repo goes (default: the home of the user running sudo, /website)
#   NO_FETCH=1  don't start the planet's download
#   NO_PERF=1   carry on if perf won't install (pipeline.sh's PROFILE=1 then has no CPU profile)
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
apt-get install -y -qq build-essential pkg-config git curl ca-certificates unzip xz-utils zstd time tmux iftop > /dev/null
# perf, for pipeline.sh's PROFILE=1: the running kernel's own (linux-tools-generic's
# alone may be for another kernel), else linux-perf (Ubuntu 25.10 on, Debian), else
# linux-tools-generic's; checked to run. None: stop (NO_PERF=1: carry on without it).
perf_bin() { { ls /usr/lib/linux-tools/*/perf /usr/lib/linux-tools-*/perf /usr/bin/perf_* 2> /dev/null | tail -1; command -v perf; } | while read -r b; do "$b" --version > /dev/null 2>&1 && { echo "$b"; break; }; done; }
for pkg in "linux-tools-$(uname -r)" linux-perf linux-tools-generic; do
  [ -n "$(perf_bin)" ] && break
  apt-get install -y -qq "$pkg" linux-tools-common > /dev/null 2>&1 || apt-get install -y -qq "$pkg" > /dev/null 2>&1 || true
done
if [ -n "$(perf_bin)" ]; then
  log "perf: $(perf_bin) ($("$(perf_bin)" --version))"
elif [ "${NO_PERF:-}" = 1 ]; then
  echo "vm-setup: no perf (tried linux-tools-$(uname -r), linux-perf, linux-tools-generic): carrying on (NO_PERF=1)" >&2
else
  echo "vm-setup: no perf (tried linux-tools-$(uname -r), linux-perf, linux-tools-generic). NO_PERF=1 to carry on without it" >&2
  exit 1
fi

if ! command -v rclone > /dev/null; then
  log "rclone (the planet's download and the uploads to R2: many streams at once)"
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

if [ ! -d "$REPO_DIR/.git" ]; then
  log "the repo, to $REPO_DIR"
  as_user "git clone -q https://github.com/chat-maps/website.git '$REPO_DIR'"
else
  log "the repo: $REPO_DIR is there already (not updated)"
fi

# The planet, downloading in the background while the rest installs and builds: pipeline.sh
# planet waits for it (tools/goblin/fetch-planet.sh's lock) rather than downloading it again.
if [ "${NO_FETCH:-}" != 1 ]; then
  log "the planet GOB, downloading in the background (goblin-work/planet/fetch.log)"
  as_user "cd '$REPO_DIR' && mkdir -p goblin-work/planet && setsid nohup tools/goblin/fetch-planet.sh goblin-work/planet/planet.gob > goblin-work/planet/fetch.log 2>&1 < /dev/null &"
fi

if ! command -v aws > /dev/null; then
  log "AWS CLI (aws configure, for R2's keys; uploads with UPLOADER=aws)"
  curl -fsSL -o "$TMP/awscli.zip" "https://awscli.amazonaws.com/awscli-exe-linux-$AWS_ARCH.zip"
  unzip -q "$TMP/awscli.zip" -d "$TMP"
  "$TMP/aws/install" > /dev/null
fi

# goblin-rs: prebuilt, from the repo's goblin-rs-bin release, if there's one for this
# checkout (then no Rust: pipeline.sh installs it if it ever needs to build), else built.
PREBUILT=0
if as_user "cd '$REPO_DIR' && NO_BUILD=1 tools/goblin/fetch-goblin-rs.sh"; then PREBUILT=1; fi

if [ "$PREBUILT" = 0 ] && ! as_user 'command -v cargo' > /dev/null; then
  log "Rust"
  as_user 'curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path > /dev/null'
  as_user 'grep -q cargo/env ~/.profile || echo ". \"\$HOME/.cargo/env\"" >> ~/.profile'
fi

if [ "$PREBUILT" = 0 ]; then
  log "goblin-rs"
  as_user "cd '$REPO_DIR' && cargo build --release --locked --quiet --manifest-path tools/goblin-rs/Cargo.toml"
fi

log "done. Next: aws configure (R2's keys, for uploads: rclone reads them too), then:"
echo "  . ~/.profile; cd $REPO_DIR && tmux new -s goblin"
echo "  tools/goblin/pipeline.sh planet   (it waits for the planet's download, if it's still going)"
