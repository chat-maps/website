#!/usr/bin/env bash
# Makes an uploaded planet build live (#1466): js/shared/live.js, changed on main by a commit of its
# own. .github/workflows/planet.yml's last step; to go back, revert that commit, within 24 hours:
# the build before is deleted then (planet-prune.yml).
#   tools/goblin/go-live.sh planet-20270102a   (in a checkout of main that can push to it)
# Not (exit 1, nothing changed) if the live build is as new or newer, or the published Linux furfle
# finds nothing in the new one, or over 5% less than in the live one.
# FURFLE: a furfle to use, else the published one. REMOTE: origin. SITE: where it's to be seen live
# ("": not waited for).
set -euo pipefail
cd "$(dirname "$0")/../.."
new=${1:?which build?}
REMOTE=${REMOTE:-origin} SITE=${SITE-https://www.furfle.com} LIVE=js/shared/live.js
fail() { echo "::error::$new isn't live: $*"; exit 1; }
said() { sed -n "s/^export const $1 = \"\(.*\)\";.*/\1/p" "${2:-$LIVE}"; }
names_of() { echo "planet-names-${1#planet-}"; }
is_build() { [[ "$1" =~ ^planet-[0-9]{8}[a-z]$ ]]; }

is_build "$new" || fail "not a planet build's name"
# What main says now, hours after the build began. (Names of a length: in order as text.)
newest() {
  git fetch -q "$REMOTE" main && git reset -q --hard FETCH_HEAD
  live=$(said LIVE_GOBLIN)
  is_build "$live" && [ "$(said LIVE_NAMES)" = "$(names_of "$live")" ] || fail "main's $LIVE isn't as expected: '$live', '$(said LIVE_NAMES)'"
  [[ "$new" > "$live" ]] || fail "the live build, $live, is as new"
}
# (newest puts this checkout at what main is now: so only one with nothing of its own.)
git fetch -q "$REMOTE" main
[ "$(git branch --show-current)" = main ] && [ -z "$(git status --porcelain --untracked-files=no)" ] && git merge-base --is-ancestor HEAD FETCH_HEAD || fail "this checkout isn't a clean one of main"
newest

if [ -z "${FURFLE:-}" ]; then
  FURFLE=$(mktemp -d)/furfle
  curl -fsSL --retry 3 -o "$FURFLE" https://github.com/furflehq/website/releases/download/furfle/furfle-linux-x86_64
  chmod +x "$FURFLE"
fi
"$FURFLE" --version
count() { FURFLE_BUILD=$1 "$FURFLE" sql --cache 0 --budget 50 --format csv "$2" | tr -d '\r' | sed -n 2p; }
# By a place and a tag; the name index, its words, its crossings; the tag index; a shape.
while IFS= read -r q; do
  was=$(count "$live" "$q") && is=$(count "$new" "$q") || fail "furfle couldn't ask: $q"
  echo "$is (live: $was): $q"
  [[ "$is" =~ ^[0-9]+$ && "$was" =~ ^[0-9]+$ ]] || fail "not a count: $q"
  [ "$is" -gt 0 ] && [ $((is * 100)) -ge $((was * 95)) ] || fail "$is, and $was in $live: $q"
done <<'Q'
select count(*) from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Ontario')
select count(*) from pois where name = 'Starbucks'
select count(*) from pois where name match 'red lion'
select count(*) from crossings where a like 'king%' and b like 'queen%'
select count(*) from pois where tags ->> 'brand' = 'IKEA'
select count(*) from pois where tags ->> 'route' = 'subway' and within(geom, 'London, England') and line_length(shape) > 1000
Q

# (Main may move on while it's asked, or pushed.)
for try in 1 2 3; do
  newest
  sed -i "s/^export const LIVE_GOBLIN = .*/export const LIVE_GOBLIN = \"$new\";/; s/^export const LIVE_NAMES = .*/export const LIVE_NAMES = \"$(names_of "$new")\";/" "$LIVE"
  [ "$(said LIVE_GOBLIN) $(said LIVE_NAMES)" = "$new $(names_of "$new")" ] || fail "$LIVE couldn't be changed"
  git commit -q -m "The live builds: $new and its names" -m "From $live, by tools/goblin/go-live.sh.${GITHUB_RUN_ID:+ https://github.com/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID}" -- "$LIVE"
  git push -q "$REMOTE" HEAD:main && break
  [ "$try" -lt 3 ] || fail "main couldn't be pushed to"
  sleep 5
done
echo "main: $(git rev-parse HEAD), $live before"

[ -n "$SITE" ] || exit 0
for _ in $(seq 60); do
  [ "$(curl -fsS "$SITE/$LIVE?$RANDOM" | said LIVE_GOBLIN /dev/stdin || true)" = "$new" ] && { echo "Live: $SITE, $new"; exit 0; }
  sleep 15
done
echo "::error::main says $new, but $SITE doesn't after 15 minutes: did its deploy fail?"
exit 1
