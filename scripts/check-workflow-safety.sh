#!/usr/bin/env bash
# Workflow supply-chain guard (distribution plan PP1). Pure: reads files only.
# Env: WORKFLOWS_DIR (default .github/workflows), DOCKERFILES (default "Dockerfile evals/Dockerfile"),
#      CHECK_DOCKERFILES (default 1).
set -euo pipefail
cd "$(dirname "$0")/.."

WORKFLOWS_DIR=${WORKFLOWS_DIR:-.github/workflows}
DOCKERFILES=${DOCKERFILES:-"Dockerfile evals/Dockerfile"}
CHECK_DOCKERFILES=${CHECK_DOCKERFILES:-1}

fail() { echo "FAIL: $*"; exit 1; }

shopt -s nullglob
files=("$WORKFLOWS_DIR"/*.yml)
[ "${#files[@]}" -gt 0 ] || fail "no workflows found in $WORKFLOWS_DIR"

for f in "${files[@]}"; do
  # 1. every external action pinned to a full commit SHA
  while IFS= read -r line; do
    case "$line" in *"uses: ./"*) continue ;; esac
    grep -Eq -e '@[0-9a-f]{40}( |$)' <<<"$line" || fail "$f: action not pinned to a 40-hex SHA: ${line#"${line%%[![:space:]]*}"}"
  done < <(grep -E -e '^[[:space:]]*-?[[:space:]]*uses:' "$f" || true)

  # 2. top-level permissions
  grep -Eq -e '^permissions:' "$f" || fail "$f: missing top-level permissions:"

  # 3. no floating runner
  if grep -Eq -e 'runs-on:[[:space:]]*ubuntu-latest' "$f"; then fail "$f: runs-on ubuntu-latest (pin ubuntu-24.04)"; fi

  # 4. only GITHUB_TOKEN may be referenced as a secret
  while IFS= read -r s; do
    [ "$s" = "secrets.GITHUB_TOKEN" ] || fail "$f: forbidden secret reference: $s"
  done < <(grep -Eo -e 'secrets\.[A-Za-z_]+' "$f" || true)
done

# 5. ci.yml must not contain any publishing primitive
ci="$WORKFLOWS_DIR/ci.yml"
if [ -f "$ci" ]; then
  for s in 'push: true' 'helm push' 'cosign sign' 'docker push' 'gh release' 'packages: write' 'id-token: write'; do
    if grep -qF -e "$s" "$ci"; then fail "$ci: contains publishing primitive '$s'"; fi
  done
fi

# 6. release.yml triggers on tags only
rel="$WORKFLOWS_DIR/release.yml"
if [ -f "$rel" ]; then
  on_block=$(awk '/^on:/{f=1;next} /^[a-z]/{f=0} f' "$rel")
  grep -qF -e 'tags:' <<<"$on_block" || fail "$rel: on: block has no tags:"
  for t in branches pull_request workflow_dispatch schedule; do
    if grep -qF -e "$t" <<<"$on_block"; then fail "$rel: on: block must not contain '$t'"; fi
  done
fi

# 7. base images pinned by digest
if [ "$CHECK_DOCKERFILES" = 1 ]; then
  for d in $DOCKERFILES; do
    [ -f "$d" ] || fail "$d: Dockerfile not found"
    aliases=$(awk 'toupper($1)=="FROM"{for(i=1;i<=NF;i++) if(toupper($i)=="AS") print $(i+1)}' "$d")
    while IFS= read -r line; do
      img=$(awk '{print $2}' <<<"$line")
      if grep -qxF -e "$img" <<<"$aliases"; then continue; fi
      grep -Eq -e '@sha256:[0-9a-f]{64}' <<<"$line" || fail "$d: FROM not pinned by digest: $line"
    done < <(grep -E -e '^FROM[[:space:]]' "$d" || true)
  done
fi

echo "check-workflow-safety: all checks passed"
