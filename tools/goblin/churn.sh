#!/usr/bin/env bash
# What one edit in OSM changes in a build (#432): a small region built, then built again
# with one thing edited, for each of a list of edits; and what each changed.
#   tools/goblin/churn.sh [EDIT...]
# EDIT is one of goblin-rs edit's (tools/goblin-rs/src/edit.rs; no arguments: all of them),
# of a thing it picks; "rename-place#2" its second pick, "rename-place:n123" that thing.
# "same" edits nothing, so must change nothing: if it does, base/ is of older code.
#   REGION  one of regions.json (default waterloo, whose GOB is CI's fixture)
#   WORK    where its files go (default goblin-work/churn-REGION): base/, the region's
#           build, kept for the next run (delete it after changing the build's code), and a
#           folder an edit, built each time
#   JOBS    how many edits build at once (default 4: ~1 GB each for Waterloo)
# The edit is made to the sidecar, so all after it is tested (themed, cellparts, kinds,
# columns, tilesbin, names), and not the build from the GOB before it, or the GOB's
# street crossings. A small region stands in for the planet's blocks and files, not for
# what's counted over the whole planet (which kinds are commonest, 2% of a theme): it
# crosses those lines sooner, the planet seldomer but at a far higher price.
# Nothing is uploaded.
set -euo pipefail
# (No edits table, unless asked for: each build would download its 2.8 GB, and its region's GOB
# may be older than any, #1171.)
export EDITS=${EDITS:-none}

REPO=$(cd "$(dirname "$0")/../.." && pwd)
REGION=${REGION:-waterloo}
WORK=${WORK:-goblin-work/churn-$REGION}
JOBS=${JOBS:-4}
B=$REPO/tools/goblin-rs/target/release/goblin-rs
[ $# -gt 0 ] || set -- same rename-place retag-place move-place delete-place add-place rename-street retag-street move-street retag-building add-building delete-building rename-route add-town new-kind move-boundary drop-tile
mkdir -p "$WORK/base"
WORK=$(cd "$WORK" && pwd)
base=$WORK/base

if [ "$REGION" = waterloo ] && [ ! -s "$base/waterloo.gob" ]; then
  curl -sSfL --retry 3 -o "$base/gob.part" https://files.furfle.com/site/goblin/goblin-fixture-waterloo-2/waterloo.gob
  mv "$base/gob.part" "$base/waterloo.gob"
fi
if [ ! -s "$base/baseline/hashes/files.sha256" ]; then
  echo "churn: building $REGION as it is ($base.log)"
  NO_UPLOAD=1 WORK=$base "$REPO/tools/goblin/pipeline.sh" "$REGION" base > "$base.log" 2>&1 || { tail -n 20 "$base.log" >&2; exit 1; }
fi
"$REPO/tools/goblin/fetch-goblin-rs.sh" > /dev/null 2>&1

one() {
  local edit=$1 work=$WORK/${1//:/-}
  # (An earlier run's.)
  [ ! -e "$work" ] || find "${work:?}" -depth -delete
  mkdir -p "$work"
  "$B" edit "$base/sidecar" "$work/sidecar" "$edit"
  # (What the edit doesn't touch: the base's.)
  local f
  for f in "$base"/*.gob "$base"/crossings.tsv "$base"/qrank.* "$base"/dicts-*; do
    [ ! -e "$f" ] || ln -s "$f" "$work/"
  done
  NO_UPLOAD=1 WORK=$work "$REPO/tools/goblin/pipeline.sh" "$REGION" base > "$work.log" 2>&1 || { echo "churn: $edit: failed ($work.log)" >&2; tail -n 20 "$work.log" >&2; return 1; }
}
export -f one
export REPO REGION WORK B base
printf '%s\0' "$@" | xargs -0 -P "$JOBS" -I{} bash -euo pipefail -c 'one "$1"' _ {}
echo
works=()
for e in "$@"; do works+=("$WORK/${e//:/-}"); done
"$B" churn "$base" "${works[@]}"
