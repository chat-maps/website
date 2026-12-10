#!/usr/bin/env bash
# Publishes a boundary build (tools/boundaries.mjs) straight to the chat-maps
# R2 bucket, with the aws CLI and the bucket's S3 keys (AWS_ACCESS_KEY_ID,
# AWS_SECRET_ACCESS_KEY, R2_ENDPOINT, BUCKET in the environment; the GitHub
# workflows have them):
#
#   tools/publish-boundaries-r2.sh DIR
#
# DIR holds boundaries.json, the pointer, and the build's .fgb and .idx, under
# the names the pointer gives them (boundaries-<version>.fgb) or as the build
# writes them (boundaries.fgb). Uploads those, then the pointer (a reader
# never sees a pointer to files not yet there), then deletes builds older
# than the one before (pages open since then may still read it).
set -euo pipefail
dir=$1
site="s3://$BUCKET/site/boundaries"
s3() { aws s3 "$@" --endpoint-url "$R2_ENDPOINT" --only-show-errors; }

previous=$(aws s3 cp "$site/boundaries.json" - --endpoint-url "$R2_ENDPOINT" 2>/dev/null | jq -r '.version // empty' || true)
current=$(jq -r .version "$dir/boundaries.json")
for ext in fgb idx; do
  name=$(jq -r ".$ext" "$dir/boundaries.json")
  file="$dir/$name"
  [ -f "$file" ] || file="$dir/boundaries.$ext"
  s3 cp "$file" "$site/$name" --content-type application/octet-stream
  echo "uploaded $name"
done
s3 cp "$dir/boundaries.json" "$site/boundaries.json" --content-type application/json --cache-control no-cache
echo "boundaries.json points at build $current (was ${previous:-none})"

# Older builds, and the files from before builds had their own names.
aws s3 ls "$site/" --endpoint-url "$R2_ENDPOINT" | awk '{print $4}' | while read -r f; do
  case "$f" in
    boundaries.fgb|boundaries.ids) ;;
    boundaries-"$current".*|boundaries-"$previous".*) continue ;;
    boundaries-*) ;;
    *) continue ;;
  esac
  [ -n "$previous" ] || [ "$f" = boundaries.fgb ] || [ "$f" = boundaries.ids ] || continue
  s3 rm "$site/$f"
  echo "removed $f"
done
aws s3 ls "$site/" --endpoint-url "$R2_ENDPOINT"
