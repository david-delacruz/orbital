#!/usr/bin/env bash
# PP1 (ADR 0013): with no `clusters`, the chart renders byte-identically to the base ref for the real
# values-ovh.yaml (read-only reference, rendered with the remediation opt-in applied the way upgrade.sh
# will once the user's opt-in line lands), the OVH-shape fixture and the default fixture.
#
# Base ref: ORBITAL_RENDER_BASE_REF, else /tmp/orbital-remote-render-base, else 51fcb29 (the commit just before the
# first chart change of the remote-cluster work, P5; the chart was unchanged between 8ceff9e and it).
set -euo pipefail
cd "$(dirname "$0")/.."
REF=${ORBITAL_RENDER_BASE_REF:-$(cat /tmp/orbital-remote-render-base 2>/dev/null || echo 51fcb29)}
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
git archive "$REF" charts/orbital | tar -x -C "$T"
check() { # $1 label, $2 show-diff (1/0), $3.. helm args
  local label=$1 show=$2; shift 2
  helm template orbital "$T/charts/orbital" -n orbital "$@" > "$T/base.yaml"
  helm template orbital charts/orbital -n orbital "$@" > "$T/new.yaml"
  if ! cmp -s "$T/base.yaml" "$T/new.yaml"; then
    if [ "$show" = 1 ]; then diff -u "$T/base.yaml" "$T/new.yaml" || true; fi
    echo "FAIL: $label render changed vs $REF"
    exit 1
  fi
  echo "ok: $label render byte-identical vs $REF"
}
REAL_OVH=../k8s-apps/orbital/values-ovh.yaml
if [ -f "$REAL_OVH" ]; then
  # The real file is only read by `helm template`; its rendered diff is never printed on failure.
  check values-ovh 0 -f "$REAL_OVH" --set remediation.enabled=true
elif [ "${ORBITAL_ALLOW_MISSING_OVH:-0}" = 1 ]; then
  echo "skip: values-ovh ($REAL_OVH not found)"
else
  echo "FAIL: $REAL_OVH not found (set ORBITAL_ALLOW_MISSING_OVH=1 in CI)"; exit 1
fi
check ovh-shape 1 -f scripts/fixtures/ovh-shape-values.yaml
check default 1 -f scripts/fixtures/chart-check-values.yaml
