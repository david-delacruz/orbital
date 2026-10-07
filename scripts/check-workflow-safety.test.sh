#!/usr/bin/env bash
# Proves scripts/check-workflow-safety.sh accepts the good fixtures and rejects each bad one.
set -euo pipefail
cd "$(dirname "$0")/.."

FX=scripts/fixtures/workflow-safety

CHECK_DOCKERFILES=0 WORKFLOWS_DIR=$FX/good bash scripts/check-workflow-safety.sh >/dev/null \
  || { echo "FAIL: good fixtures rejected"; exit 1; }
echo "ok: good"

for d in "$FX"/bad-*/; do
  name=$(basename "$d")
  if out=$(CHECK_DOCKERFILES=0 WORKFLOWS_DIR="$d" bash scripts/check-workflow-safety.sh 2>&1); then
    echo "FAIL: $name was accepted"; exit 1
  fi
  grep -qF -e 'FAIL:' <<<"$out" || { echo "FAIL: $name rejected without a FAIL: line"; exit 1; }
  echo "ok: $name -> $(grep -F -e 'FAIL:' <<<"$out" | head -1)"
done

# Dockerfile digest check: a floating FROM is rejected, a digest-pinned one with a stage alias passes.
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
printf 'FROM node:22-alpine AS deps\nFROM deps AS build\n' > "$tmp/Dockerfile.bad"
printf 'FROM node:22-alpine@sha256:%s AS deps\nFROM deps AS build\nFROM node:22-alpine@sha256:%s\n' "$(printf 'a%.0s' $(seq 64))" "$(printf 'b%.0s' $(seq 64))" > "$tmp/Dockerfile.good"
if WORKFLOWS_DIR=$FX/good DOCKERFILES="$tmp/Dockerfile.bad" bash scripts/check-workflow-safety.sh >/dev/null 2>&1; then
  echo "FAIL: floating FROM accepted"; exit 1
fi
WORKFLOWS_DIR=$FX/good DOCKERFILES="$tmp/Dockerfile.good" bash scripts/check-workflow-safety.sh >/dev/null \
  || { echo "FAIL: pinned FROM rejected"; exit 1; }
echo "ok: dockerfile-digest"

echo "check-workflow-safety.test: all fixtures behaved"
