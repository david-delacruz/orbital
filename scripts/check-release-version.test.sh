#!/usr/bin/env bash
# Proves scripts/check-release-version.sh enforces tag == v<version> and version == appVersion.
set -euo pipefail
cd "$(dirname "$0")/.."

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# case <chart version> <chart appVersion> <tag or ""> <pass|fail>
case_() {
  local ver=$1 app=$2 tag=$3 want=$4
  mkdir -p "$tmp/chart"
  sed -E -e "s/^version:.*/version: $ver/" -e "s/^appVersion:.*/appVersion: \"$app\"/" charts/orbital/Chart.yaml > "$tmp/chart/Chart.yaml"
  local rc=0
  if [ -n "$tag" ]; then
    CHART="$tmp/chart" bash scripts/check-release-version.sh "$tag" >/dev/null 2>&1 || rc=$?
  else
    CHART="$tmp/chart" bash scripts/check-release-version.sh >/dev/null 2>&1 || rc=$?
  fi
  if [ "$want" = pass ] && [ "$rc" != 0 ]; then echo "FAIL: ($ver/$app, '$tag') expected pass, got exit $rc"; exit 1; fi
  if [ "$want" = fail ] && [ "$rc" = 0 ]; then echo "FAIL: ($ver/$app, '$tag') expected failure, got exit 0"; exit 1; fi
  echo "ok: ($ver/$app, '${tag:-no tag}') -> $want"
}

case_ 0.2.0 0.2.0 v0.2.0 pass
case_ 0.2.0 0.2.0 "" pass
case_ 0.2.0 0.2.0 0.2.0 fail
case_ 0.2.0 0.2.0 v0.2 fail
case_ 0.2.0 0.2.0 v0.3.0 fail
case_ 0.2.0 0.1.0 "" fail
case_ 0.3.0-rc.1 0.3.0-rc.1 v0.3.0-rc.1 pass
case_ 0.2.0 0.2.0 v0.2.0-beta fail

echo "check-release-version.test: all cases behaved"
