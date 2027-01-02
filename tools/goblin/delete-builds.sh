#!/usr/bin/env bash
# Deletes old planet builds from R2 (#1464): those named on stdin, a line each, as goblin-rs builds
# old says them. .github/workflows/planet-prune.yml's last step.
#   tools/goblin/delete-builds.sh < NAMES
# Each only if nothing reads it still, asked just before: the site's live.js, or the latest edits'
# latest.json (they're over the build before until they've caught up). If either can't be read, it
# stops. Its name stays as used, in its record.
# S3: an rclone path to chat-maps/site. SITE, LATEST: whose live.js and latest.json.
set -euo pipefail
S3=${S3:-:s3:chat-maps/site} SITE=${SITE:-https://www.furfle.com} LATEST=${LATEST:-https://patches.furfle.com}
stop() { echo "::error::$*"; exit 1; }
mapfile -t names
for n in "${names[@]}"; do
  [[ "$n" =~ ^planet-(names-)?[0-9]{8}[a-z]?$ ]] || stop "not a planet build's name: '$n'"
done
for n in "${names[@]}"; do
  live=$(curl -fsS --retry 3 "$SITE/js/shared/live.js?$RANDOM" | sed -n 's/^export const LIVE_\(GOBLIN\|NAMES\) = "\(.*\)";.*/\2/p') || stop "$SITE doesn't say what's live"
  latest=$(curl -fsS --retry 3 "$LATEST/latest.json" | jq -er '.build, .names') || stop "$LATEST doesn't say what it's over"
  [ "$(wc -l <<< "$live") $(wc -l <<< "$latest")" = "2 2" ] || stop "what's read isn't as expected: $live, $latest"
  if grep -qxF "$n" <<< "$live"$'\n'"$latest"; then
    echo "kept, still read: $n"
    continue
  fi
  # (Its record first; then index.json, so what a stopped run leaves counts as never finished.)
  [[ "$n" == planet-names-* ]] || date -u +%FT%TZ | rclone rcat "$S3/goblin-baselines/$n/deleted.txt"
  rclone deletefile "$S3/goblin/$n/index.json" 2> /dev/null || true
  rclone purge --checkers 64 "$S3/goblin/$n"
  left=$(rclone lsf -R --files-only "$S3/goblin/$n/" 2> /dev/null | wc -l) || true
  [ "$left" = 0 ] || stop "$n: $left files are still there"
  echo "deleted: $n"
done
