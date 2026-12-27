#!/usr/bin/env bash
# The edits table for a build (#1171), pipeline.sh's EDITS=latest: the newest one published
# (goblin-edits.yml, files.furfle.com/site/goblin-edits/) from before the GOB, and its overlay
# up to the GOB's revision (edits-catchup.sh). Prints what EDITS is then, and writes it to
# DIR/EDITS: the table's path, a comma, the overlay's.
#   tools/goblin/edits-fetch.sh SIDECAR_INDEX DIR
# SIDECAR_INDEX: the sidecar's index.json (its source: the GOB's timestamp and revision).
# DIR: where they go, DIR/planet-YYYYMMDD/: a table there already isn't downloaded again,
# nor an overlay to the same revision made again.
# A GOB without a revision (an OpenPlanetData region's: 0) has no overlay: its records
# edited after the table's planet are as the table has them, an edit or a week or so older.
#   GOBLIN_RS  goblin-rs (default this checkout's release build)
#   DAYS       how far back from the GOB to look for a table (default 21)
set -euo pipefail
INDEX=${1:?usage: edits-fetch.sh SIDECAR_INDEX DIR}
DIR=${2:?DIR}
REPO=$(cd "$(dirname "$0")/../.." && pwd)
GOBLIN_RS=${GOBLIN_RS:-$REPO/tools/goblin-rs/target/release/goblin-rs}
FROM=https://files.furfle.com/site/goblin-edits
mkdir -p "$DIR"
read -r TS REV < <(node -e 'const s = require(process.argv[1]).source || {}; if (!s.timestamp) process.exit(1); console.log(s.timestamp, s.revision || 0)' "$(realpath "$INDEX")") \
  || { echo "edits-fetch: $INDEX has no source.timestamp" >&2; exit 1; }
T=$(date -u -d "$TS" +%s)
# (A table's planet: the replication timestamp of its PBF, after the GOB's no use.)
stamp() { node -e 'const t = require(process.argv[1]).replication?.timestamp; if (!t) process.exit(1); console.log(Date.parse(t) / 1000)' "$(realpath "$1")"; }
NAME=
for back in $(seq 0 "${DAYS:-21}"); do
  name=planet-$(date -u -d "@$((T - back * 86400))" +%Y%m%d)
  ix=$DIR/$name/index.json
  if [ ! -s "$ix" ]; then
    mkdir -p "$DIR/$name"
    curl -fsSL --retry 3 -o "$ix.part" "$FROM/$name/index.json" 2> /dev/null || { rm -f "$ix.part"; rmdir "$DIR/$name" 2> /dev/null || true; continue; }
    mv "$ix.part" "$ix"
  fi
  if [ "$(stamp "$ix")" -le "$T" ]; then NAME=$name; break; fi
done
[ -n "$NAME" ] || { echo "edits-fetch: no edits table on $FROM from the ${DAYS:-21} days before the GOB ($TS)" >&2; exit 1; }
TABLE=$DIR/$NAME/edits.bin
if [ ! -s "$TABLE" ]; then
  echo "edits-fetch: $NAME's table, from $FROM/$NAME/edits.bin" >&2
  curl -fsSL --retry 5 -o "$TABLE.part" "$FROM/$NAME/edits.bin"
  mv "$TABLE.part" "$TABLE"
fi
# (Read once: a file cut short, or not a table, stops it here.)
"$GOBLIN_RS" edits get "$TABLE" n1 > /dev/null
if [ "$REV" = 0 ]; then
  echo "edits-fetch: the GOB has no revision: $NAME's table alone, no overlay" >&2
  echo "$TABLE" | tee "$DIR/EDITS"
  exit 0
fi
OVERLAY=$DIR/$NAME/overlay-$REV.bin
if [ ! -s "$OVERLAY" ]; then
  GOBLIN_RS=$GOBLIN_RS "$REPO/tools/goblin/edits-catchup.sh" "$DIR/$NAME/index.json" "$REV" "$OVERLAY.part" "$DIR/$NAME/diffs" >&2
  mv "$OVERLAY.part" "$OVERLAY"
  rm -rf "$DIR/$NAME/diffs"
fi
echo "$TABLE,$OVERLAY" | tee "$DIR/EDITS"
