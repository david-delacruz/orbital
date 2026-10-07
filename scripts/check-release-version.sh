#!/usr/bin/env bash
# Release version lockstep (distribution plan PP2).
# Usage: check-release-version.sh [vX.Y.Z[-rc.N]]
# Fails unless Chart.yaml version == appVersion and, when a tag is given, the tag is a SemVer
# `v` tag equal to v<version>. Env: CHART (default charts/orbital).
set -euo pipefail
cd "$(dirname "$0")/.."

CHART=${CHART:-charts/orbital}
field() { awk -v k="$1" -F': *' '$1==k{gsub(/"/,"",$2);print $2;exit}' "$CHART/Chart.yaml"; }
version=$(field version)
appversion=$(field appVersion)

[ -n "$version" ] || { echo "FAIL: no version in $CHART/Chart.yaml"; exit 1; }
[ "$version" = "$appversion" ] || { echo "FAIL: version ($version) != appVersion ($appversion)"; exit 1; }

if [ "$#" -ge 1 ]; then
  tag=$1
  grep -Eq -e '^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$' <<<"$tag" || { echo "FAIL: tag '$tag' is not vX.Y.Z or vX.Y.Z-rc.N"; exit 1; }
  [ "$tag" = "v$version" ] || { echo "FAIL: tag $tag != v$version (Chart.yaml)"; exit 1; }
fi

echo "check-release-version: ok $version"
