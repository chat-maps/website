#!/usr/bin/env bash
# The edits table's overlay (#1188): what OSM's hourly diffs change between a base's planet
# PBF and a GOB, as goblin-rs edits overlay writes it.
#   tools/goblin/edits-catchup.sh BASE_INDEX REVISION OUT [WORK]
# BASE_INDEX: the base's index.json (goblin-rs edits base: its PBF's replication timestamp).
# REVISION: the GOB's (its header's, index.json's source.revision): OSM's hourly sequence
# number, its timestamp the GOB's to the second (#1171). The diffs are those after the base's
# timestamp up to REVISION, each hour's (sequence S: what changed after S - 1's timestamp up to
# S's). One that overlaps the base's last seconds does no harm: the higher version wins.
# WORK (default a temporary folder): where the diffs go.
set -euo pipefail
BASE_INDEX=${1:?usage: edits-catchup.sh BASE_INDEX REVISION OUT [WORK]}
REV=${2:?REVISION}
OUT=${3:?OUT}
WORK=${4:-$(mktemp -d)}
REPO=$(cd "$(dirname "$0")/../.." && pwd)
GOBLIN_RS=${GOBLIN_RS:-$REPO/tools/goblin-rs/target/release/goblin-rs}
URL=https://planet.openstreetmap.org/replication/hour
mkdir -p "$WORK"
path() { printf '%09d' "$1" | sed -E 's#(...)(...)(...)#\1/\2/\3#'; }
# A sequence's timestamp, in seconds.
stamp() {
  local t
  t=$(curl -fsSL --retry 5 -A "furfle-edits" "$URL/$(path "$1").state.txt" | sed -n 's/^timestamp=//p' | tr -d '\\')
  [ -n "$t" ] || { echo "edits-catchup: no state for hourly $1" >&2; exit 1; }
  date -u -d "$t" +%s
}
BASE=$(node -e 'const t = require(process.argv[1]).replication?.timestamp; if (!t) process.exit(1); console.log(Date.parse(t) / 1000)' "$(realpath "$BASE_INDEX")") \
  || { echo "edits-catchup: $BASE_INDEX has no replication timestamp" >&2; exit 1; }
TOP=$(stamp "$REV")
[ "$TOP" -ge "$BASE" ] || { echo "edits-catchup: revision $REV is before the base" >&2; exit 1; }
# The first: the one whose timestamp is after the base's, the one before it not.
FIRST=$(( REV - (TOP - BASE) / 3600 ))
while [ "$FIRST" -gt 1 ] && [ "$(stamp $((FIRST - 1)))" -gt "$BASE" ]; do FIRST=$((FIRST - 1)); done
while [ "$FIRST" -le "$REV" ] && [ "$(stamp "$FIRST")" -le "$BASE" ]; do FIRST=$((FIRST + 1)); done
echo "edits-catchup: hourly $FIRST to $REV ($(( REV - FIRST + 1 )) diffs)" >&2
# (8 at a time; each line: its sequence and URL, the sh's $0 and $1.)
export WORK
seq "$FIRST" "$REV" | while read -r s; do echo "$s $URL/$(path "$s").osc.gz"; done \
  | xargs -P 8 -L 1 sh -c '[ -s "$WORK/$0.osc.gz" ] || curl -fsSL --retry 5 -A furfle-edits -o "$WORK/$0.osc.gz" "$1"' || true
FILES=()
for s in $(seq "$FIRST" "$REV"); do [ -s "$WORK/$s.osc.gz" ] || { echo "edits-catchup: hourly $s not downloaded" >&2; exit 1; }; FILES+=("$WORK/$s.osc.gz"); done
"$GOBLIN_RS" edits overlay "$OUT" "${FILES[@]}"
