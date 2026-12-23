#!/usr/bin/env bash
# Downloads the planet GOB, or an OpenPlanetData region's (OPD_REGION), to GOB (default
# goblin-work/planet/planet.gob):
#   tools/goblin/fetch-planet.sh [GOB]
# pipeline.sh planet runs it; vm-setup.sh starts it in the background as soon as it can, so
# the download is done by the time the build wants it. A lock (GOB.lock) makes a second
# run wait for the first, then find the file there and stop.
#   STREAMS   download streams, with rclone (default 32; openplanetdata.com suggests 16-32
#             for 1 Gbit/s, 64 from 8)
#   GOB_URL   another file to download (with curl); without rclone, curl too
#   OPD_REGION  an OpenPlanetData region's GOB instead (ISO 3166-2: CA-ON), as regions.json
#             names it
set -euo pipefail

GOB=${1:-goblin-work/planet/planet.gob}
mkdir -p "$(dirname "$GOB")"
exec 9> "$GOB.lock"
flock 9
[ -s "$GOB" ] && exit 0

if [ -n "${OPD_REGION:-}" ]; then
  ENTITY="$(echo "$OPD_REGION" | tr '[:upper:]' '[:lower:]')-gob"
  REMOTE="osm/regions/$OPD_REGION/gob/v1/$OPD_REGION-latest.osm.gob"
  INDEX="https://download.openplanetdata.com/files?entity=$ENTITY&limit=5"
else
  ENTITY=planet-gob
  REMOTE=osm/planet/gob/v1/planet-latest.osm.gob
  INDEX="https://download.openplanetdata.com/files?subcategory=planet&limit=200"
fi

if [ -z "${GOB_URL:-}" ] && command -v rclone > /dev/null; then
  # Many streams at once, as openplanetdata.com advises: a fast link's speed, which one
  # curl doesn't reach. Then checked against its file index's SHA-256 (planet-latest is
  # replaced daily: a download across that is caught here).
  SUM=$(curl -fsS "$INDEX" | ENTITY="$ENTITY" node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const f = JSON.parse(s).files.find((x) => x.entity === process.env.ENTITY);
      if (!f) { console.error(`no ${process.env.ENTITY} in the file index`); process.exit(1); }
      console.log(f.checksum_sha256);
    });')
  rclone copyto --http-url https://download.openplanetdata.com ":http:$REMOTE" "$GOB.part" \
    --buffer-size 0 --disable-http2 --multi-thread-cutoff 0 --multi-thread-streams "${STREAMS:-32}" --multi-thread-chunk-size 32M --transfers 1 --stats 30s --stats-one-line
  # (Its SHA-256 is checked by pipeline.sh, alongside the build rather than before it: a
  # minute or more on one core. Till then GOB.sha256 is there; once checked, GOB.sha256.ok.)
  echo "$SUM  $(basename "$GOB")" > "$GOB.sha256"
else
  curl -fsS -C - --retry 5 -o "$GOB.part" "${GOB_URL:-https://download.openplanetdata.com/$REMOTE}"
fi
mv "$GOB.part" "$GOB"
