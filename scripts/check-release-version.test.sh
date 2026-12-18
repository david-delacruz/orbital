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
  export DOCS=""  # the version cases do not look at documentation; the docs cases below do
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

# docs_case <chart version> <docs line> <pass|fail>: pinned versions in documentation must equal Chart.yaml
docs_case() {
  local ver=$1 line=$2 want=$3 rc=0
  mkdir -p "$tmp/chart"
  sed -E -e "s/^version:.*/version: $ver/" -e "s/^appVersion:.*/appVersion: \"$ver\"/" charts/orbital/Chart.yaml > "$tmp/chart/Chart.yaml"
  printf '%s\n' "$line" > "$tmp/doc.md"
  CHART="$tmp/chart" DOCS="$tmp/doc.md" bash scripts/check-release-version.sh >/dev/null 2>&1 || rc=$?
  if [ "$want" = pass ] && [ "$rc" != 0 ]; then echo "FAIL: docs ($ver, '$line') expected pass, got exit $rc"; exit 1; fi
  if [ "$want" = fail ] && [ "$rc" = 0 ]; then echo "FAIL: docs ($ver, '$line') expected failure, got exit 0"; exit 1; fi
  echo "ok: docs ($ver, '$line') -> $want"
}

docs_case 0.3.0 'helm install orbital oci://ghcr.io/david-delacruz/charts/orbital --version 0.3.0 -n orbital' pass
docs_case 0.3.0 'helm install orbital oci://ghcr.io/david-delacruz/charts/orbital --version 0.2.0 -n orbital' fail
docs_case 0.3.0 'cosign verify ghcr.io/david-delacruz/orbital:0.2.0 \' fail
docs_case 0.3.0 'cosign verify ghcr.io/david-delacruz/charts/orbital:0.3.0 \' pass
docs_case 0.3.0 '  --certificate-identity https://github.com/david-delacruz/orbital/.github/workflows/release.yml@refs/tags/v0.2.0 \' fail
docs_case 0.3.0-rc.1 'helm install --version 0.3.0-rc.1' pass
docs_case 0.3.0 'no pinned version here' pass
docs_case 0.3.0 '    targetRevision: 0.3.0' pass
docs_case 0.3.0 '    targetRevision: 0.2.0' fail
# shellcheck disable=SC2016  # the literal shell text of the bootstrap default
docs_case 0.3.0 'ORBITAL_VERSION=${ORBITAL_VERSION:-0.3.0}' pass
# shellcheck disable=SC2016
docs_case 0.3.0 'ORBITAL_VERSION=${ORBITAL_VERSION:-0.2.0}' fail

echo "check-release-version.test: all cases behaved"
