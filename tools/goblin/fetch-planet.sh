#!/usr/bin/env bash
# Downloads the planet GOB to GOB (default goblin-work/planet/planet.gob):
#   tools/goblin/fetch-planet.sh [GOB]
# pipeline.sh planet runs it; vm-setup.sh starts it in the background as soon as it can, so
# the download is done by the time the build wants it. A lock (GOB.lock) makes a second
# run wait for the first, then find the file there and stop.
#   STREAMS   download streams, with rclone (default 32; openplanetdata.com suggests 16-32
#             for 1 Gbit/s, 64 from 8)
#   GOB_URL   another file to download (with curl); without rclone, curl too
set -euo pipefail

GOB=${1:-goblin-work/planet/planet.gob}
mkdir -p "$(dirname "$GOB")"
exec 9> "$GOB.lock"
flock 9
[ -s "$GOB" ] && exit 0

if [ -z "${GOB_URL:-}" ] && command -v rclone > /dev/null; then
  # Many streams at once, as openplanetdata.com advises: a fast link's speed, which one
  # curl doesn't reach. Then checked against its file index's SHA-256 (planet-latest is
  # replaced daily: a download across that is caught here).
  SUM=$(curl -fsS "https://download.openplanetdata.com/files?subcategory=planet&limit=200" | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const f = JSON.parse(s).files.find((x) => x.entity === "planet-gob");
      if (!f) { console.error("no planet-gob in the file index"); process.exit(1); }
      console.log(f.checksum_sha256);
    });')
  rclone copyto --http-url https://download.openplanetdata.com :http:osm/planet/gob/v1/planet-latest.osm.gob "$GOB.part" \
    --buffer-size 0 --disable-http2 --multi-thread-cutoff 0 --multi-thread-streams "${STREAMS:-32}" --multi-thread-chunk-size 32M --transfers 1 --stats 30s --stats-one-line
  echo "[$(date -u +%H:%M:%S)] checking its SHA-256"
  if ! echo "$SUM  $GOB.part" | sha256sum -c --quiet; then
    echo "the planet's SHA-256 isn't the file index's: replaced while it downloaded? Delete $GOB.part and run again" >&2
    exit 1
  fi
else
  curl -fsS -C - --retry 5 -o "$GOB.part" "${GOB_URL:-https://download.openplanetdata.com/osm/planet/gob/v1/planet-latest.osm.gob}"
fi
mv "$GOB.part" "$GOB"
