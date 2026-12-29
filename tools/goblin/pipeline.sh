#!/usr/bin/env bash
# Builds and publishes a goblin sidecar, start to finish:
#   tools/goblin/pipeline.sh REGION [NAME]
# REGION is one of tools/goblin/regions.json; NAME (default REGION-YYYYMMDD, the GOB's
# date) is where it goes: files.furfle.com/site/goblin/NAME/. Steps: the GOB (sliced,
# the planet's whole, or an OpenPlanetData region's own: ontario-opd), the sidecar (every shape its own, #608), its packs, their
# complete tag index (goblin-rs tagix, #877), their
# by-kind copy (goblin-rs kinds, #333), their head columns
# (goblin-rs columns, #333), what reaches each smallest square (goblin-rs reach, #1391), its street crossings
# (goblin-rs crossings, #350), the name index (goblin-rs names, by the areas of
# tools/goblin/areas.mjs, with the crossings and Wikimedia's QRank, from hikeratlas/qrank's copy, in WORK/qrank.db), upload. The name index goes
# to NAME with "names-" after the region (planet-20261216: planet-names-20261216).
# Last, the build's record (tools/goblin/baseline.sh: its steps' times and memory, logs,
# indexes and sizes) in WORK/baseline, uploaded to
# files.furfle.com/site/goblin-baselines/NAME/.
# Any step that fails stops it, with a non-zero exit.
#   WORK      where its files go (default goblin-work/REGION); a step whose output is
#             there already isn't run again, so a failed run can carry on
#   NO_UPLOAD=1  stop before uploading (the sidecar and its name index both built)
#   PACKS_ONLY=1 the packs alone: no crossings or name index, and only the packs (and the
#             record) uploaded. The page pairs them with an earlier name index by its query
#             (?goblin=NAME&names=planet-names-20261218c): the index reads no tile.
# Uploads to R2 with rclone, if it's there (UPLOAD_JOBS files at once, default 64: the AWS
# CLI tops out far below a fast link), else the AWS CLI (UPLOAD_JOBS default 32);
# UPLOADER=aws for the AWS CLI anyway. Its keys (AWS_ACCESS_KEY_ID and
# AWS_SECRET_ACCESS_KEY, or aws configure's: rclone reads them too) are checked before
# anything is built. The packs' files go up while the name index builds; each folder's
# index.json last, once both are built (what makes a build count as uploaded).
#   DROP_SIDECAR=1  delete the sidecar's tiles once packed, before the name index (by default kept: ~45 GB for
#             the planet, and a rebuild of the packs from them skips the build step, its
#             36 minutes)
#   SMALL_DISK=1  for a disk of about 130 GB (a GitHub runner's), not 300: the GOB's tiles freed as
#             the build goes, but the last FREE_GOB GB (default 25), and the sidecar's deleted as
#             themed reads them; DROP_SIDECAR=1 too. The few of the GOB's wanted again are
#             read from GOB_AGAIN (default where the GOB came from; a sliced region has none).
#             Its SHA-256 is checked before the build, not beside it. A run after one that
#             stopped starts over from what's gone, the GOB's download if need be.
#   SIMPLIFY  the packs' and copies' lines simplified by up to this many metres, what's
#             shared staying shared (#933, goblin-rs shared.rs; default 0.6; 0: as mapped).
#             Its lists of points, in sidecar: simplified.bin, 4 GB for the planet, and
#             shared.bin (those features share, #1283: whatever SIMPLIFY is), a guessed 8-14 GB,
#             and its scratch file 10-30 GB.
#   SPLIT_M2  the by-kind copy's areas of up to this many square metres in blocks of their own,
#             so a map of a country's lakes can leave them out (#1242; default 10000, 1 ha;
#             0: with the others).
#   AREA_TWINS  1 (the default): the copy's blocks of areas have coarse twins too, as its
#             lines' do; 0: not.
#   DICTS     the packs' dictionaries (#931, goblin-rs dicts.rs): a set's name on
#             files.furfle.com/site/goblin (default dicts-20261224a), a folder's path, or
#             none. A new set is made with tools/goblin/dictsample.mjs, seldom: every
#             piece's bytes change.
#   EDITS     each record's last edit and version beside the packs (#1171, goblin-rs meta.rs:
#             meta*.bin): the edits table and, after a comma, its overlay up to the GOB
#             (goblin-rs edits; tools/goblin/edits-catchup.sh), as paths; none: none.
#             Default latest: the newest table published from before the GOB, caught up to
#             it (tools/goblin/edits-fetch.sh), in WORK/edits: 2.8 GB to download, and the
#             hourly diffs since. None found, the build stops.
#   PROFILE=1  each step's where-the-time-goes too, for the record: WORK/NAME.waits.txt, its
#             threads' states every 2 s (running, or what they wait on: the disk, a lock),
#             and with perf (linux-tools), WORK/NAME.prof.txt, its CPU's hottest functions
#             (sampled 49 times a second). A few percent slower.
#   STREAMS   the planet's download streams, with rclone (default 32; openplanetdata.com
#             suggests 16-32 for 1 Gbit/s, 64 from 8); without rclone, or with GOB_URL, curl
#             (tools/goblin/fetch-planet.sh)
set -euo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd)
REGION=${1:?usage: pipeline.sh REGION [NAME]}
WORK=${WORK:-goblin-work/$REGION}
BOXES=$(node -e '
  const r = require(process.argv[1])[process.argv[2]];
  if (r === undefined) { console.error(`no region "${process.argv[2]}" in regions.json`); process.exit(1); }
  console.log(r === null ? "planet" : typeof r === "string" ? `opd:${r}` : r.map((b) => b.join(",")).join(" "));
' "$REPO/tools/goblin/regions.json" "$REGION")
mkdir -p "$WORK"
export SIMPLIFY=${SIMPLIFY:-0.6} # (themed and kinds both read it.)
DICTS=${DICTS:-dicts-20261224a}
log() { echo "[$(date -u +%H:%M:%S)] $*"; }
UPLOADER=${UPLOADER:-$(command -v rclone > /dev/null && echo rclone || echo aws)}
if [ "${NO_UPLOAD:-}" != 1 ]; then
  if ! command -v "$UPLOADER" > /dev/null || ! { [ -n "${AWS_ACCESS_KEY_ID:-}" ] || [ -s "${AWS_SHARED_CREDENTIALS_FILE:-$HOME/.aws/credentials}" ] || { command -v aws > /dev/null && aws configure get aws_access_key_id > /dev/null 2>&1; }; }; then
    echo "uploads need rclone or the AWS CLI, with R2 keys (aws configure, or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY); or NO_UPLOAD=1" >&2
    exit 1
  fi
fi

# Timing: any discrete part of a step that could take more than 5 s on the planet logs its
# own time when it ends (goblin-rs's Phase, tools/goblin-rs/src/main.rs: "name: 12.3 s"),
# or a progress line with its clock, so the build's record says where a slow step's time
# went without a rerun. A new step follows it too; a step that is one such part has its
# time here, in steps.log.
#
# A step: its time, peak memory, cores busy on average and cores stolen on average (the
# host's steal time: a shared vCPU's neighbours' share, of the whole machine, not only
# this step's), into WORK/steps.log; and as it runs (#432, #461), every 5 s, into
# WORK/NAME.mem: seconds in, then of it and what it started the MB, the CPU seconds so far,
# the threads waiting on the disk (D state), and the machine's seconds stolen so far.
mem_of() {
  ps -eLo pid=,ppid=,lwp=,stat=,rss=,times= | awk -v root="$1" '{ parent[$1] = $2; if ($1 == $3) rss[$1] = $5; cpu[$1] += $6; if ($4 ~ /^D/) d[$1]++ } END {
    for (p in rss) { q = p; while (q != "" && q != root && q != 1 && q != 0) q = parent[q]; if (q == root) { sum += rss[p]; secs += cpu[p]; waits += d[p] } }
    printf "%d %d %d", sum / 1024, secs, waits }'
}
# PROFILE=1: a step's threads' states every 2 s, in WORK/NAME.waits.txt (each state and
# what it waits on, by how often: "R" running, "D" the disk, "S futex…" a lock or a queue),
# and its CPU's hottest functions, with perf if it's there, in WORK/NAME.prof.txt. Of the
# step's own process (under /usr/bin/time, its child) and those it starts; perf samples the
# whole machine (-a) and the report keeps theirs: perf -p missed threads started after it
# attached on the planet (#809: themed's showed only its last 20 s). Below them, the
# machine's busiest processes meanwhile (crossings beside themed, say).
profile() {
  local name=$1 pid=$2 p="" perf="" pids=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do p=$(pgrep -P "$pid" | head -1) && [ -n "$p" ] && break; sleep 0.2; done
  [ -n "$p" ] || p=$pid
  # (linux-tools' own first: /usr/bin/perf is a wrapper that refuses a kernel it wasn't built for.)
  local bin; bin=$(ls /usr/lib/linux-tools/*/perf /usr/lib/linux-tools-*/perf /usr/bin/perf_* 2> /dev/null | tail -1 || true)
  [ -n "$bin" ] || bin=$(command -v perf || true)
  if [ -n "$bin" ] && "$bin" --version > /dev/null 2>&1; then
    "$bin" record -q -a -F 49 -o "$WORK/$name.perf" > /dev/null 2>&1 & perf=$!
  fi
  # (The step's processes, its own and those under it, as they come: the report's.)
  kids() { local q; for q in $(pgrep -P "$1"); do echo "$q"; kids "$q"; done; }
  echo "$p" > "$WORK/$name.pids"
  while kill -0 "$p" 2> /dev/null; do
    kids "$p" >> "$WORK/$name.pids"
    for t in /proc/"$p"/task/*; do echo "$(cut -d' ' -f3 "$t/stat" 2> /dev/null) $(cat "$t/wchan" 2> /dev/null)"; done
    sleep 2
  done 2> /dev/null | awk '{ n[$0]++; all++ } END { for (k in n) printf "%5.1f%%  %s\n", 100 * n[k] / all, k }' | sort -rn > "$WORK/$name.waits.txt"
  pids=$(sort -un "$WORK/$name.pids" | paste -sd, -)
  rm -f "$WORK/$name.pids"
  if [ -n "$perf" ]; then
    kill -TERM "$perf" 2> /dev/null || true
    wait "$perf" 2> /dev/null || true
    {
      "$bin" report -i "$WORK/$name.perf" --pid "${pids:-$p}" --no-children --sort sym --stdio 2> /dev/null | grep -v '^#' | grep -v '^$' | head -60
      echo "--- the whole machine meanwhile, by process"
      "$bin" report -i "$WORK/$name.perf" --no-children --sort comm --stdio 2> /dev/null | grep -v '^#' | grep -v '^$' | head -10
    } > "$WORK/$name.prof.txt" || true
    rm -f "$WORK/$name.perf"
  fi
}

# A step's stdout and stderr both to its log, its stderr still on the terminal too (kinds'
# covers and widen lines, a Rust step's warnings: only on the terminal, once, and never in
# the build's record). Both appended, so neither writes over the other.
#   to LOG step NAME CMD...
to() { local f=$1; shift; : > "$f"; "$@" >> "$f" 2> >(tee -a "$f" >&2); }

# A process and all it started, stopped.
tree_kill() { local c; for c in $(pgrep -P "$1" 2> /dev/null); do tree_kill "$c"; done; kill "$1" 2> /dev/null || true; }
# The machine's steal time so far, all its cores', in clock ticks (/proc/stat's cpu line;
# 0 where there's none).
HZ=$(getconf CLK_TCK 2> /dev/null || echo 100)
steal() { awk '/^cpu / { print $9 + 0; exit }' /proc/stat 2> /dev/null || echo 0; }
step() {
  local name=$1; shift
  log "$name"
  local t0=$SECONDS s0
  s0=$(steal)
  if [ -x /usr/bin/time ] && ! declare -F "$1" > /dev/null; then # (not a shell function's)
    /usr/bin/time -f "%M %U %S" -o "$WORK/$name.rss" "$@" &
  else
    "$@" &
  fi
  local pid=$!
  # (Stopped, it stops too: a script's background commands ignore Ctrl-C, and a planet
  # build left running, with the next one, ran the box out of memory.)
  trap "tree_kill $pid; exit 130" INT TERM
  (while kill -0 "$pid" 2> /dev/null; do echo "$((SECONDS - t0)) $(mem_of "$pid") $((($(steal) - s0) / HZ))"; sleep 5; done) > "$WORK/$name.mem" 2> /dev/null &
  local watch=$!
  local prof=""
  [ "${PROFILE:-}" = 1 ] && { profile "$name" "$pid" & prof=$!; }
  local status=0
  wait "$pid" || status=$?
  trap - INT TERM
  kill "$watch" 2> /dev/null || true
  wait "$watch" 2> /dev/null || true
  [ -z "$prof" ] || wait "$prof" 2> /dev/null || true
  [ "$status" = 0 ] || { echo "$name: failed (exit $status)" >&2; return "$status"; }
  local rss=""
  [ -s "$WORK/$name.rss" ] && rss=$(awk -v s="$((SECONDS - t0))" 'END { printf "%.2f GB %.1f cores", $1 / 1e6, s ? ($2 + $3) / s : 0 }' "$WORK/$name.rss")
  local stolen
  stolen=$(awk -v t="$(($(steal) - s0))" -v hz="$HZ" -v s="$((SECONDS - t0))" 'BEGIN { printf "%.1f cores stolen", s ? t / hz / s : 0 }')
  echo "$name: $((SECONDS - t0)) s ${rss}${rss:+ }$stolen" | tee -a "$WORK/steps.log"
}

# (Prebuilt, if there is one for this tools/goblin-rs: else built. tools/goblin/fetch-goblin-rs.sh.)
"$REPO/tools/goblin/fetch-goblin-rs.sh"
B=$REPO/tools/goblin-rs/target/release/goblin-rs

# The machine, before anything runs and again after (goblin-rs bench: the same short work
# every build, ~10 s, so a slower step can be told from a slower machine), and its CPUs as
# the kernel says (/proc/cpuinfo: model, MHz, flags), into WORK, for the record.
machine() {
  cp /proc/cpuinfo "$WORK/cpuinfo.$1.txt" 2> /dev/null || true
  "$B" bench > "$WORK/bench.$1.txt" 2>&1 || echo "bench: failed (WORK/bench.$1.txt)" >&2
}
log "bench: the machine, before (WORK/bench.start.txt)"
machine start
cat "$WORK/bench.start.txt"

GOB=$WORK/$REGION.gob
# (After a run with SMALL_DISK=1 that stopped: what it had begun to throw away is made again.)
if [ -e "$WORK/sidecar/tiles.dropped" ] && ! { [ -s "$WORK/themed/index.json" ] && { [ -s "$WORK/themed/kinds.tmp/early.json" ] || node -e 'process.exit(require(process.argv[1]).kinds ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; }; }; then
  log "the sidecar's tiles are gone (SMALL_DISK): starting over from the GOB"
  find "$WORK/sidecar" "$WORK/themed" -depth -delete 2>/dev/null || true
fi
if [ -e "$GOB.freed" ] && [ ! -s "$WORK/sidecar/index.json" ] && [ ! -s "$WORK/themed/index.json" ]; then
  log "the GOB's tiles are freed (SMALL_DISK): downloading it again"
  rm -f "$GOB" "$GOB.freed" "$GOB.sha256" "$GOB.sha256.ok"
fi
if [ ! -s "$GOB" ]; then
  if [ "$BOXES" = planet ]; then
    # (vm-setup.sh starts this as it sets up: then it waits for that download.)
    step gob "$REPO/tools/goblin/fetch-planet.sh" "$GOB"
  elif [ "${BOXES#opd:}" != "$BOXES" ]; then
    # (An OpenPlanetData region's own GOB, cut from the same daily snapshot as its PBF.)
    step gob env OPD_REGION="${BOXES#opd:}" "$REPO/tools/goblin/fetch-planet.sh" "$GOB"
  else
    # shellcheck disable=SC2086
    step gob node "$REPO/tools/goblin/slice.mjs" "$GOB.part" $BOXES
    mv "$GOB.part" "$GOB"
  fi
fi
# The planet's SHA-256 (fetch-planet.sh's GOB.sha256, its file index's): checked while it
# builds, not before (a minute or more, on one core). A mismatch stops the build as soon as
# it's found (its step's processes too: step's trap), not at the end; nothing is published
# (an index.json) till it checks out. WORK/sha256.log has both sums.
SUMCHECK=
if [ -s "$GOB.sha256" ]; then
  log "checking the GOB's SHA-256, while it builds (WORK/sha256.log)"
  # (The sum read now: once the check passes, the file is moved to GOB.sha256.ok.)
  (
    cd "$(dirname "$GOB")"
    f=$(basename "$GOB")
    want=$(cut -d' ' -f1 "$f.sha256")
    got=$(sha256sum "$f" | cut -d' ' -f1)
    echo "its file index's: $want"
    echo "the GOB's:        $got"
    # (Another run's check, left from a run stopped mid-build, may have moved it already.)
    if [ "$got" = "$want" ]; then mv "$f.sha256" "$f.sha256.ok" 2> /dev/null || true; exit 0; fi
    echo "the GOB's SHA-256 isn't its file index's (WORK/sha256.log): stopping. Delete $GOB and run again" >&3
    kill -TERM $$
    exit 1
  ) 3>&2 > "$WORK/sha256.log" 2>&1 &
  SUMCHECK=$!
fi
gob_checked() {
  [ -n "$SUMCHECK" ] || return 0
  wait "$SUMCHECK" || { echo "the GOB's SHA-256 isn't its file index's (WORK/sha256.log). Delete $GOB and run again" >&2; exit 1; }
  SUMCHECK=
  log "the GOB's SHA-256: checked"
}

small=()
if [ "${SMALL_DISK:-}" = 1 ]; then
  DROP_SIDECAR=1
  case "$BOXES" in
    planet) again=${GOB_URL:-https://download.openplanetdata.com/osm/planet/gob/v1/planet-latest.osm.gob} ;;
    opd:*) again=${GOB_URL:-https://download.openplanetdata.com/osm/regions/${BOXES#opd:}/gob/v1/${BOXES#opd:}-latest.osm.gob} ;;
    *) again= ;;
  esac
  small=(FREE_GOB="${FREE_GOB:-25}" GOB_AGAIN="${GOB_AGAIN:-${again:?SMALL_DISK=1: a sliced region needs GOB_AGAIN, another copy of its GOB}}")
  gob_checked # (All of it, while it's all there.)
fi

# (A sidecar or packs from an earlier run built with the basemap's IDs, before #608, aren't
# used: their index says tileIds.)
for f in "$WORK/sidecar/index.json" "$WORK/themed/index.json"; do
  if [ -s "$f" ] && grep -q '"tileIds"' "$f"; then
    echo "$f: built with the basemap's IDs, which the build no longer takes: use another WORK, or delete it" >&2
    exit 1
  fi
done

# (What the build hands on, so the GOB isn't read again, #1248: the nodes themed keeps, and
# the crossings' streets. Each deleted once used; without it, its step reads the GOB.)
streets=
[ "${PACKS_ONLY:-}" = 1 ] || streets=$WORK/streets.bin

# Where streets meet, from the GOB (#350): for the name index's cross table. Started once
# the sidecar is built, beside themed and the copies (3 GB beside kinds' 8.4), and waited for
# before tilesbin. Not beside the build (13 GB of 15). Stopped if the run stops first.
CROSS= FETCH= UP=
# (What's still running beside the steps, stopped if the run stops first.)
trap 'for p in $CROSS $FETCH $UP; do tree_kill "$p"; done' EXIT
start_crossings() {
  [ "${PACKS_ONLY:-}" != 1 ] && [ ! -s "$WORK/crossings.tsv" ] && [ -z "$CROSS" ] || return 0
  { to "$WORK/crossings.log" step crossings env STREETS="$streets" "$B" crossings "$GOB" "$WORK/crossings.tsv.part" && mv "$WORK/crossings.tsv.part" "$WORK/crossings.tsv" && rm -f "$WORK/streets.bin"; } &
  CROSS=$!
}

# The edits table and its overlay up to the GOB, for themed and kinds: mostly a download, so
# beside the build, by the GOB's own date and revision. (About 1 GB.) If it fails, the run
# stops then, not once the sidecar is built.
start_edits() {
  [ "${EDITS:-latest}" = latest ] || return 0
  rm -f "$WORK/edits/EDITS"
  "$B" source "$GOB" > "$WORK/gob.source.json"
  (
    to "$WORK/edits.log" step edits env GOBLIN_RS="$B" "$REPO/tools/goblin/edits-fetch.sh" "$WORK/gob.source.json" "$WORK/edits" > /dev/null && exit 0
    echo "edits: failed (WORK/edits.log): stopping" >&2
    kill -TERM $$
    exit 1
  ) &
  FETCH=$!
}

# Whether the packs' index lists a copy (kinds): built already, and of this version at
# least (3: its kinds' names, #442).
has() { [ -s "$WORK/themed/index.json" ] && node -e 'const c = require(process.argv[1])[process.argv[2]]; process.exit(c && (c.version || 0) >= +process.argv[3] ? 0 : 1)' "$(realpath "$WORK/themed/index.json")" "$1" "$2"; }

# (QRank: hikeratlas/qrank's SQLite copy on GitHub, read as it is: much faster to
# download than qrank.toolforge.org's CSV. A qrank.csv.gz or qrank.csv left from before
# is used as it is. For themed and kinds, each record's "@pop" (#869), and the names.)
qrank=$WORK/qrank.db
for f in qrank.csv qrank.csv.gz; do [ -s "$qrank" ] || [ ! -s "$WORK/$f" ] || qrank=$WORK/$f; done
if [ ! -s "$qrank" ]; then
  step qrank curl -sSfL -o "$WORK/qrank.db.part" https://github.com/hikeratlas/qrank/releases/download/latest/qrank.db > "$WORK/qrank.log" 2>&1
  mv "$WORK/qrank.db.part" "$qrank"
fi
if ! has kinds 3; then
  # (Packs from before the copy, their tiles in tiles.bin already: the copy reads the
  # index's tiles, so the packs are made again, the same, and their columns and tiles.bin.)
  if [ -s "$WORK/themed/index.json" ] && ! node -e 'process.exit(Array.isArray(require(process.argv[1]).tiles) ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
    log "packs without the by-kind copy (or an older one): making them again"
    find "$WORK/themed" -depth -delete
  fi
  start_edits
  # (The sidecar again if it's gone: the same GOB and IDs give the same one.)
  if [ ! -s "$WORK/sidecar/index.json" ]; then
    find "$WORK/sidecar" -depth -delete 2>/dev/null || true
    to "$WORK/build.log" step build env "${small[@]}" PINS="$WORK/pins.bin" STREETS="$streets" "$B" "$GOB" "$WORK/sidecar"
  fi
  start_crossings
  if [ -n "$FETCH" ]; then
    wait "$FETCH" || exit 1
    FETCH=
    EDITS=$(cat "$WORK/edits/EDITS")
    export EDITS
    log "EDITS=$EDITS"
  fi
  if [ ! -s "$WORK/themed/index.json" ]; then
    find "$WORK/themed" -depth -delete 2>/dev/null || true
    # (Its pieces' dictionaries, #931: published once, the same for each build.)
    dicts=
    if [ -d "$DICTS" ]; then dicts=$DICTS; elif [ "$DICTS" != none ]; then
      dicts=$WORK/$DICTS from=https://files.furfle.com/site/goblin/$DICTS
      mkdir -p "$dicts"
      curl -sSfL --retry 3 -o "$dicts/index.json" "$from/index.json"
      for id in $(node -p 'Object.values(JSON.parse(require("fs").readFileSync(process.argv[1])).dictionaries).join(" ")' "$dicts/index.json"); do
        curl -sSfL --retry 3 -o "$dicts/$id.zdict" "$from/$id.zdict"
      done
    fi
    # (KINDS_TOO=1: the by-kind copy's records filed as the tiles are read, for kinds below.)
    to "$WORK/themed.log" step themed env KINDS_TOO=1 DROP_TILES="${SMALL_DISK:-}" QRANK="$qrank" DICTS="$dicts" SIMPLIFY_GOB="$GOB" PINS="$WORK/pins.bin" BOUNDARIES="$WORK/boundaries.bin" "$B" themed "$WORK/sidecar" "$WORK/themed"
    rm -f "$WORK/pins.bin"
  fi
  # Its parts cut where its tiles' places say, not by size (#432): before what reads them.
  if ! node -e 'process.exit(require(process.argv[1]).cut === "hash" ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
    step cellparts "$B" cellparts "$WORK/themed" > "$WORK/cellparts.log" 2>&1
  fi
  # The complete tag index (#877, goblin-rs tagix.rs): every tag of the packs' records, and
  # their blocks with it; from the packs, once their parts are cut, before tiles.bin.
  if ! node -e 'process.exit(require(process.argv[1]).tagix ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
    step tagix "$B" tagix "$WORK/themed" > "$WORK/tagix.log" 2>&1
  fi
  # The by-kind copy (#333), from the sidecar, beside the packs (and listed in their
  # index): before tiles.bin, as it reads the index's tiles.
  to "$WORK/kinds.log" step kinds env QRANK="$qrank" SPLIT_M2="${SPLIT_M2:-10000}" AREA_TWINS="${AREA_TWINS:-1}" "$B" kinds "$WORK/sidecar" "$WORK/themed"
fi
# (DROP_SIDECAR=1: the copy was its last reader, the name index reading the boundaries
# from themed's file, #666. Without that file, it's dropped after the name index, below.)
[ "${DROP_SIDECAR:-}" != 1 ] || [ ! -s "$WORK/boundaries.bin" ] || find "$WORK/sidecar" -depth -delete 2>/dev/null || true

# The head columns, from the packs' heads, beside them (and listed in their index).
if ! node -e 'process.exit(require(process.argv[1]).columns ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
  step columns "$B" columns "$WORK/themed" "$WORK/themed" > "$WORK/columns.log" 2>&1
fi

# What reaches each smallest square, from the packs (#1391), beside them (and listed in their index).
if ! node -e 'process.exit(require(process.argv[1]).reach ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
  step reach "$B" reach "$WORK/themed" > "$WORK/reach.log" 2>&1
fi

# (Crossings: started above, or now if the packs and copies were there already.)
start_crossings
if [ -n "$CROSS" ]; then
  wait "$CROSS" || { echo "crossings: failed (WORK/crossings.log)" >&2; exit 1; }
  CROSS=
fi

# The packs' last files, small and one core's work: beside the name index, before the upload.
finish_packs() {
  # The index's tiles in tiles.bin, last (#329): small to download; and in pieces (#506).
  if node -e 'const t = require(process.argv[1]).tiles; process.exit(Array.isArray(t) || !t?.pieces ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
    step tilesbin node "$REPO/tools/goblin/tilesbin.mjs" "$WORK/themed" > "$WORK/tilesbin.log" 2>&1
  fi
  # The by-kind copy's directory in pieces too (#506).
  if node -e 'const k = require(process.argv[1]).kinds; process.exit(k?.version === 3 && !k.root ? 0 : 1)' "$(realpath "$WORK/themed/index.json")"; then
    step kindspieces node "$REPO/tools/goblin/kindspieces.mjs" "$WORK/themed" > "$WORK/kindspieces.log" 2>&1
  fi
}

# The packs' source (the GOB's date) names them.
DATE=$(node -e 'console.log(require(process.argv[1]).source.timestamp.slice(0, 10).replaceAll("-", ""))' "$(realpath "$WORK/themed/index.json")")
NAME=${2:-$REGION-$DATE}
case "$NAME" in
  "$REGION"-*) NAMES_NAME=$REGION-names-${NAME#"$REGION"-} ;;
  *) NAMES_NAME=$NAME-names ;;
esac

# A folder to R2 (rclone's many transfers, else the AWS CLI): up_files its files, then
# its other JSON; up_index its index.json, last (what makes it count as uploaded). R2
# refuses the checksums new AWS CLIs send by default.
R2=https://8bff8eb260187c73b1cbd37122c44312.r2.cloudflarestorage.com
BUCKET=${UPLOAD_BUCKET:-chat-maps/site/goblin}
aws_env() {
  local conf=$WORK/aws.config
  printf '[default]\nregion = auto\ns3 =\n  max_concurrent_requests = %s\n' "${UPLOAD_JOBS:-32}" > "$conf"
  local env=(AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required AWS_DEFAULT_REGION=auto)
  [ -n "${AWS_PROFILE:-}" ] || env+=(AWS_CONFIG_FILE="$conf")
  env "${env[@]}" "$@"
}
# (rclone's S3 as R2, its keys as the AWS CLI's: env_auth.)
rclone_r2() {
  RCLONE_S3_PROVIDER=Cloudflare RCLONE_S3_ENV_AUTH=true RCLONE_S3_ENDPOINT=${UPLOAD_ENDPOINT:-$R2} RCLONE_S3_NO_CHECK_BUCKET=true \
    rclone "$@" --transfers "${UPLOAD_JOBS:-64}" --checkers "${UPLOAD_JOBS:-64}" --s3-upload-concurrency 4 --s3-chunk-size 16M --retries 5 --low-level-retries 20 --stats 60s --stats-one-line --stats-log-level NOTICE
}
up_files() {
  local dir=$1 dest=$BUCKET/$2
  if [ "$UPLOADER" = rclone ]; then
    rclone_r2 copy "$dir" ":s3:$dest" --exclude "*.json" --exclude ".uploaded-*" --exclude "keycounts.json.*" --header-upload "Content-Type: application/octet-stream"
    rclone_r2 copy "$dir" ":s3:$dest" --filter "- /index.json" --filter "+ *.json" --filter "- *" --header-upload "Content-Type: application/json"
  else
    aws_env aws s3 sync "$dir" "s3://$dest" --endpoint-url "${UPLOAD_ENDPOINT:-$R2}" --only-show-errors --exclude "*.json" --exclude ".uploaded-*" --exclude "keycounts.json.*" --content-type application/octet-stream
    aws_env aws s3 cp "$dir" "s3://$dest" --recursive --endpoint-url "${UPLOAD_ENDPOINT:-$R2}" --only-show-errors --exclude "*" --include "*.json" --exclude "index.json" --content-type application/json
  fi
}
up_index() {
  local dir=$1 dest=$BUCKET/$2
  if [ "$UPLOADER" = rclone ]; then
    rclone_r2 copyto "$dir/index.json" ":s3:$dest/index.json" --header-upload "Content-Type: application/json"
  else
    aws_env aws s3 cp "$dir/index.json" "s3://$dest/index.json" --endpoint-url "${UPLOAD_ENDPOINT:-$R2}" --only-show-errors --content-type application/json
  fi
}
s3_up() { up_files "$@" && up_index "$@"; }

if [ "${PACKS_ONLY:-}" = 1 ]; then NAMES=(); else NAMES=("$NAMES_NAME"); fi
# The name index's areas, from the packs' index.json: before finish_packs writes it again.
WANT_NAMES=
if [ "${PACKS_ONLY:-}" != 1 ] && [ ! -s "$WORK/names/index.json" ]; then
  WANT_NAMES=1
  [ -s "$WORK/areas.json" ] || to "$WORK/areas.log" step areas node "$REPO/tools/goblin/areas.mjs" "$WORK/themed" "$WORK/areas.json"
fi
# The packs' last files, then all of them up, while the name index builds (in WORK/upload.log;
# index.json once both are built).
if [ "${NO_UPLOAD:-}" != 1 ]; then
  # Never over one already there: files.furfle.com caches what it served, and a "not found"
  # for a year (asked with ?probe= so that this ask isn't the one cached).
  uploaded() { [ "$(curl -s -o /dev/null -w "%{http_code}" "https://files.furfle.com/site/goblin/$1/index.json?probe=$(date +%s%N)")" = 200 ]; }
  for n in "$NAME" "${NAMES[@]}"; do
    if uploaded "$n" && [ -z "${OVERWRITE:-}" ]; then echo "goblin/$n is already uploaded: use a new NAME" >&2; exit 1; fi
  done
  log "upload: the packs' files, with $UPLOADER, while the rest builds (WORK/upload.log)"
fi
(
  finish_packs
  [ "${NO_UPLOAD:-}" = 1 ] || step upload up_files "$WORK/themed" "$NAME" > "$WORK/upload.log" 2>&1
) &
UP=$!

# The name index.
if [ -n "$WANT_NAMES" ]; then
  find "$WORK/names" -depth -delete 2>/dev/null || true
  # (The boundaries' shapes, #646: themed's BOUNDARIES file, or
  # the whole sidecar for packs made before it.)
  bounds=(SIDECAR="$WORK/sidecar")
  [ -s "$WORK/boundaries.bin" ] && bounds=(BOUNDARIES="$WORK/boundaries.bin")
  to "$WORK/names.log" step names env AREAS="$WORK/areas.json" CROSSINGS="$WORK/crossings.tsv" QRANK="$qrank" "${bounds[@]}" "$B" names "$WORK/themed" "$WORK/names"
fi
# (Else after the name index, which then reads the boundaries' shapes from it, #646.)
[ "${DROP_SIDECAR:-}" != 1 ] || find "$WORK/sidecar" -depth -delete 2>/dev/null || true

if [ "${PACKS_ONLY:-}" = 1 ]; then
  log "$(du -sh "$WORK/themed" | cut -f1) of packs, for $NAME (PACKS_ONLY=1: no name index)"
else
  log "$(du -sh "$WORK/themed" | cut -f1) of packs, for $NAME; $(du -sh "$WORK/names" | cut -f1) of name index, for $NAMES_NAME"
fi
# (The packs' files: done, or waited for, before their index.json is written again.)
wait "$UP" || { echo "the packs' last files or their upload: failed (WORK/tilesbin.log, kindspieces.log or upload.log)" >&2; exit 1; }
UP=
# Each index.json with the commit it was built from (shown on the SQL page): "built":
# {"commit": "…"} (and "dirty": true, with local changes).
stamp() {
  [ -s "$1/index.json" ] || return 0
  local commit dirty=false
  commit=$(git -C "$REPO" rev-parse HEAD 2>/dev/null) || return 0
  [ -z "$(git -C "$REPO" status --porcelain 2>/dev/null)" ] || dirty=true
  node -e 'const fs = require("fs"), [f, commit, dirty] = process.argv.slice(1), j = JSON.parse(fs.readFileSync(f, "utf8")); j.built = { commit, ...(dirty === "true" ? { dirty: true } : {}) }; fs.writeFileSync(f, JSON.stringify(j));' "$1/index.json" "$commit" "$dirty"
}
stamp "$WORK/themed"
[ "${PACKS_ONLY:-}" = 1 ] || stamp "$WORK/names"
gob_checked
# (The machine, after: once nothing else is running, the uploads included.)
machine_end() { log "bench: the machine, after (WORK/bench.end.txt)"; machine end; cat "$WORK/bench.end.txt"; }
if [ "${NO_UPLOAD:-}" = 1 ]; then
  machine_end
  "$REPO/tools/goblin/baseline.sh" "$WORK" "$WORK/baseline" "$NAME"
  log "not uploaded (NO_UPLOAD=1)"
  exit 0
fi

[ "${PACKS_ONLY:-}" = 1 ] || step upload-names up_files "$WORK/names" "$NAMES_NAME"
grep -E "^upload: [0-9]+ s" "$WORK/upload.log" || true
# Their index.json last: the packs', then the name index's.
up_index "$WORK/themed" "$NAME"
[ "${PACKS_ONLY:-}" = 1 ] || up_index "$WORK/names" "$NAMES_NAME"
# The build's record, with the uploads' times: in goblin-baselines/, beside goblin/, so that
# goblin/ lists only the builds (one
# there already, from a run before this one finished, is replaced).
machine_end
"$REPO/tools/goblin/baseline.sh" "$WORK" "$WORK/baseline" "$NAME"
BUCKET=$BUCKET-baselines s3_up "$WORK/baseline" "$NAME"
if [ "${PACKS_ONLY:-}" = 1 ]; then
  log "done: https://files.furfle.com/site/goblin/$NAME/ (open it with ?goblin=$NAME&names= an earlier name index); its record: https://files.furfle.com/site/goblin-baselines/$NAME/"
else
  log "done: https://files.furfle.com/site/goblin/$NAME/ and $NAMES_NAME/ (open them with ?goblin=$NAME&names=$NAMES_NAME); its record: https://files.furfle.com/site/goblin-baselines/$NAME/"
fi
