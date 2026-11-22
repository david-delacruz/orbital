#!/usr/bin/env bash
# Packaged-chart checks (distribution plan PP5): package, lint, template, kubeconform, content allowlist.
# Env: KEEP_TGZ_DIR (optional) copies the .tgz there for later CI steps.
set -euo pipefail
cd "$(dirname "$0")/.."

V=scripts/fixtures/chart-check-values.yaml
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

version=$(awk '/^version:/{print $2}' charts/orbital/Chart.yaml)
helm package charts/orbital -d "$OUT" >/dev/null
TGZ="$OUT/orbital-$version.tgz"
[ -f "$TGZ" ] || { echo "FAIL: $TGZ was not produced"; exit 1; }
echo "ok: packaged orbital-$version.tgz"

lint=$(helm lint "$TGZ" -f "$V" 2>&1) || { echo "$lint"; echo "FAIL: helm lint"; exit 1; }
grep -qF '0 chart(s) failed' <<<"$lint" || { echo "$lint"; echo "FAIL: helm lint did not report 0 failed"; exit 1; }
echo "ok: helm-lint"

helm template orbital "$TGZ" -n orbital -f "$V" | kubeconform -strict -summary >/dev/null \
  || { echo "FAIL: kubeconform -strict"; exit 1; }
echo "ok: kubeconform"

paths=$(tar -tzf "$TGZ")
while IFS= read -r path; do
  grep -Eq -e '^orbital/(Chart\.yaml|values\.yaml|values\.schema\.json|README\.md|LICENSE|\.helmignore|templates/[A-Za-z0-9_.-]+\.(yaml|tpl|txt))$' <<<"$path" \
    || { echo "FAIL: unexpected file in chart: $path"; exit 1; }
done <<<"$paths"
for need in orbital/values.schema.json orbital/templates/NOTES.txt orbital/LICENSE; do
  grep -qxF -e "$need" <<<"$paths" || { echo "FAIL: chart is missing $need"; exit 1; }
done
echo "ok: content-allowlist"

# the chart carries the same license text as the repository (ADR 0018)
tar -xzOf "$TGZ" orbital/LICENSE | cmp -s - LICENSE || { echo "FAIL: chart LICENSE differs from the repository LICENSE"; exit 1; }
echo "ok: chart-license-matches"

if [ -n "${KEEP_TGZ_DIR:-}" ]; then
  mkdir -p "$KEEP_TGZ_DIR"
  cp "$TGZ" "$KEEP_TGZ_DIR/"
fi
echo "check-chart-package: all checks passed"
