#!/usr/bin/env bash
# Builds and publishes a goblin sidecar, start to finish:
#   tools/goblin/pipeline.sh REGION [NAME]
# REGION is one of tools/goblin/regions.json; NAME (default REGION-YYYYMMDD, the GOB's
# date) is where it goes: files.furfle.com/site/goblin/NAME/. Steps: the GOB (sliced,
# or the planet's whole), the basemap's IDs (predicted), the sidecar, its packs, their
# head columns (goblin-rs columns, as tools/goblin/columns.mjs, #333), upload.
# Any step that fails stops it, with a non-zero exit.
#   WORK      where its files go (default goblin-work/REGION); a step whose output is
#             there already isn't run again, so a failed run can carry on
#   NO_UPLOAD=1  stop before uploading
#   KEEP=1    keep the sidecar's JSON tiles (by default deleted once packed)
#   STREAMS   the planet's download streams, with rclone (default 32; openplanetdata.com
#             suggests 16-32 for 1 Gbit/s, 64 from 8); without rclone, or with GOB_URL, curl
set -euo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd)
REGION=${1:?usage: pipeline.sh REGION [NAME]}
WORK=${WORK:-goblin-work/$REGION}
BOXES=$(node -e '
  const r = require(process.argv[1])[process.argv[2]];
  if (r === undefined) { console.error(`no region "${process.argv[2]}" in regions.json`); process.exit(1); }
  console.log(r === null ? "planet" : r.map((b) => b.join(",")).join(" "));
' "$REPO/tools/goblin/regions.json" "$REGION")
mkdir -p "$WORK"
log() { echo "[$(date -u +%H:%M:%S)] $*"; }

# A step: its time and peak memory, into WORK/steps.log.
step() {
  local name=$1; shift
  log "$name"
  local t0=$SECONDS
  if [ -x /usr/bin/time ]; then
    /usr/bin/time -f "%M" -o "$WORK/$name.rss" "$@"
  else
    "$@"
  fi
  local rss=""
  [ -s "$WORK/$name.rss" ] && rss=$(awk 'END { printf "%.2f GB", $1 / 1e6 }' "$WORK/$name.rss")
  echo "$name: $((SECONDS - t0)) s ${rss}" | tee -a "$WORK/steps.log"
}

log "building goblin-rs"
cargo build --release --locked --quiet --manifest-path "$REPO/tools/goblin-rs/Cargo.toml"
B=$REPO/tools/goblin-rs/target/release/goblin-rs

GOB=$WORK/$REGION.gob
if [ ! -s "$GOB" ]; then
  if [ "$BOXES" = planet ] && [ -z "${GOB_URL:-}" ] && command -v rclone > /dev/null; then
    # Many streams at once, as openplanetdata.com advises: a fast link's speed, which one
    # curl doesn't reach. Then checked against its file index's SHA-256 (planet-latest is
    # replaced daily: a download across that is caught here).
    SUM=$(curl -fsS "https://download.openplanetdata.com/files?subcategory=planet&limit=200" | node -e '
      let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
        const f = JSON.parse(s).files.find((x) => x.entity === "planet-gob");
        if (!f) { console.error("no planet-gob in the file index"); process.exit(1); }
        console.log(f.checksum_sha256);
      });')
    step gob rclone copyto --http-url https://download.openplanetdata.com :http:osm/planet/gob/v1/planet-latest.osm.gob "$GOB.part" \
      --buffer-size 0 --disable-http2 --multi-thread-cutoff 0 --multi-thread-streams "${STREAMS:-32}" --multi-thread-chunk-size 32M --transfers 1 --stats 30s --stats-one-line
    log "checking its SHA-256"
    if ! echo "$SUM  $GOB.part" | sha256sum -c --quiet; then
      echo "the planet's SHA-256 isn't the file index's: replaced while it downloaded? Delete $GOB.part and run again" >&2
      exit 1
    fi
  elif [ "$BOXES" = planet ]; then
    step gob curl -fsS -C - --retry 5 -o "$GOB.part" "${GOB_URL:-https://download.openplanetdata.com/osm/planet/gob/v1/planet-latest.osm.gob}"
  else
    # shellcheck disable=SC2086
    step gob node "$REPO/tools/goblin/slice.mjs" "$GOB.part" $BOXES
  fi
  mv "$GOB.part" "$GOB"
fi

if [ ! -s "$WORK/ids.json" ]; then
  step ids "$B" predict-ids "$GOB" "$WORK/ids.json.part" > "$WORK/ids.log"
  mv "$WORK/ids.json.part" "$WORK/ids.json"
fi

if [ ! -s "$WORK/themed/index.json" ]; then
  if [ ! -s "$WORK/sidecar/index.json" ]; then
    find "$WORK/sidecar" -depth -delete 2>/dev/null || true
    step build "$B" "$GOB" "$WORK/ids.json" "$WORK/sidecar" > "$WORK/build.log"
  fi
  find "$WORK/themed" -depth -delete 2>/dev/null || true
  step themed "$B" themed "$WORK/sidecar" "$WORK/themed" > "$WORK/themed.log"
  [ "${KEEP:-}" = 1 ] || find "$WORK/sidecar" -depth -delete
fi

# The head columns, from the packs' heads, beside them (and listed in their index).
if ! node -e 'process.exit(require(process.argv[1]).columns ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
  step columns "$B" columns "$WORK/themed" "$WORK/themed" > "$WORK/columns.log" 2>&1
fi

# The index's tiles in tiles.bin, last (#329): small to download.
if node -e 'process.exit(Array.isArray(require(process.argv[1]).tiles) ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
  step tilesbin node "$REPO/tools/goblin/tilesbin.mjs" "$WORK/themed" > "$WORK/tilesbin.log" 2>&1
fi

# The packs' source (the GOB's date) names them.
DATE=$(node -e 'console.log(require(process.argv[1]).source.timestamp.slice(0, 10).replaceAll("-", ""))' "$(realpath "$WORK/themed/index.json")")
NAME=${2:-$REGION-$DATE}
log "$(du -sh "$WORK/themed" | cut -f1) of packs, for $NAME"
if [ "${NO_UPLOAD:-}" = 1 ]; then
  log "not uploaded (NO_UPLOAD=1)"
  exit 0
fi
step upload node "$REPO/tools/goblin/upload.mjs" "$WORK/themed" "$NAME"
log "done: https://files.furfle.com/site/goblin/$NAME/ (open it with ?data=goblin&goblin=$NAME)"
