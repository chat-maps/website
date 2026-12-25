#!/usr/bin/env bash
# A build's record, for comparing builds (tools/goblin/timings.md): from a pipeline's WORK
# folder, its steps' times and peak memory (steps.log), every step's log, the sidecar's and
# the name index's index.json, areas.json, every output file's size (files.txt) and hashes
# (hashes/), each step's memory as it ran (*.mem), the machine and commit (machine.txt), and
# the machine's speed and CPUs before and after the build (pipeline.sh: bench.*.txt, cpuinfo.*.txt);
# with an index.json listing them, as upload needs.
#   tools/goblin/baseline.sh WORK OUT [NAME]   (NAME: the build's, for its index.json)
# tools/goblin/pipeline.sh runs it last, and uploads OUT to goblin-baselines/NAME.
set -euo pipefail

WORK=${1:?usage: baseline.sh WORK OUT [NAME]}
OUT=${2:?usage: baseline.sh WORK OUT [NAME]}
NAME=${3:-$(basename "$(realpath "$WORK")")}
REPO=$(cd "$(dirname "$0")/../.." && pwd)

rm -rf "$OUT"
mkdir -p "$OUT"
cp "$WORK"/*.log "$OUT"/ 2>/dev/null || true
# Each step's memory as it ran (pipeline.sh step).
cp "$WORK"/*.mem "$OUT"/ 2>/dev/null || true
cp "$WORK"/bench.*.txt "$WORK"/cpuinfo.*.txt "$OUT"/ 2>/dev/null || true
# (PROFILE=1: where each step's time went.)
cp "$WORK"/*.waits.txt "$WORK"/*.prof.txt "$OUT"/ 2>/dev/null || true
[ -s "$WORK/areas.json" ] && cp "$WORK/areas.json" "$OUT"/
for d in themed names; do
  if [ -s "$WORK/$d/index.json" ]; then
    mkdir -p "$OUT/$d"
    cp "$WORK/$d/index.json" "$OUT/$d"/
  fi
done
# Every output file's size (not the files: GBs).
# (No names with PACKS_ONLY=1.)
(cd "$WORK" && for d in themed names; do [ ! -d "$d" ] || find "$d" -type f -printf '%s %p\n'; done | sort -k2) > "$OUT/files.txt"
# Their hashes, file by file and piece by piece (goblin-rs hashes, #432): what the
# next build changes.
if [ -s "$WORK/themed/index.json" ]; then
  # (goblin-rs as pipeline.sh has it: prebuilt for this tree, else built. A VM set up with
  # the prebuilt one has no cargo.)
  "$REPO/tools/goblin/fetch-goblin-rs.sh" > /dev/null
  # (A failure here doesn't stop the record: its hashes are left out, its log says why.)
  "$REPO/tools/goblin-rs/target/release/goblin-rs" hashes "$WORK/themed" "$WORK/names" "$OUT/hashes" > "$OUT/hashes.log" 2>&1 || echo "baseline: hashes failed (hashes.log); the record without them" >&2
fi
{
  echo "cores: $(nproc)"
  free -g
  lscpu 2>/dev/null | grep 'Model name' || true
  df -h "$WORK"
  echo "commit: $(git -C "$REPO" rev-parse HEAD 2>/dev/null || echo unknown)"
  ls -l "$WORK"/*.gob 2>/dev/null || true
} > "$OUT/machine.txt"
node -e '
  const fs = require("fs"), d = process.argv[1];
  const files = fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(`${d}/${f}`).isFile()).sort();
  fs.writeFileSync(`${d}/index.json`, JSON.stringify({ baseline: process.argv[2], files }, null, 1) + "\n");
' "$OUT" "$NAME"
echo "baseline: $(du -sh "$OUT" | cut -f1) in $OUT"
