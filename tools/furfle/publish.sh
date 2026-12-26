#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# publish.sh FILE: a build of furfle, onto the release "furfle" (.github/workflows/furfle.yml), unless
# the one there is of a newer commit: runs don't end in the order they began, and an old one can be
# run again. Run on the platform it's for: the one there is asked its commit. If GitHub can't say
# which is newer, it fails, and nothing is uploaded. (GH_TOKEN, GH_REPO, GITHUB_SHA: as in a workflow.)
set -euo pipefail
file=$1
had=$(mktemp -d)
trap 'rm -rf "$had"' EXIT

gh api "repos/$GH_REPO/releases/tags/furfle" > /dev/null 2>&1 ||
  gh release create furfle --prerelease --target "$GITHUB_SHA" --title "furfle" --notes "Built by .github/workflows/furfle.yml."
assets=$(gh api "repos/$GH_REPO/releases/tags/furfle" --jq '.assets[].name')
if grep -qxF "$file" <<< "$assets"; then
  curl -fsSL --retry 3 -o "$had/$file" "https://github.com/$GH_REPO/releases/download/furfle/$file"
  chmod +x "$had/$file"
  # ("furfle 20261226-c1fe12c")
  there=$("$had/$file" --version | sed -nE 's/^furfle [0-9]{8}-([0-9a-f]{7,40})$/\1/p') || there=
  if [ -n "$there" ]; then
    # (What this commit is to that one: ahead, identical, behind, or diverged.)
    is=$(gh api "repos/$GH_REPO/compare/$there...$GITHUB_SHA" --jq .status)
    echo "published: $there; this one, $GITHUB_SHA: $is"
    case $is in
      ahead | identical) ;;
      behind) echo "::notice::$file: not published, a newer one is there ($there)"; exit 0 ;;
      *) echo "::error::$file: not published, neither is newer: $there is there"; exit 1 ;;
    esac
  else
    echo "published: of no known commit"
  fi
fi

if command -v sha256sum > /dev/null; then sha256sum "$file"; else shasum -a 256 "$file"; fi > "$file.sha256"
gh release upload furfle "$file" "$file.sha256" --clobber
