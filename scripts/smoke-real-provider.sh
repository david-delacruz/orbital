#!/usr/bin/env bash
# HUMAN-ONLY real-provider smoke test (plan phase P7). Sends one synthetic prompt (no cluster data)
# per model to the real provider with a key you type in. It costs well under $0.01.
#
# Advice: use a dedicated low-limit key/workspace with a spend limit set in the provider console.
# The key is read without echo, passed to node through one environment variable, and never printed.
# This script is never invoked by any test, CI job or agent.
#
# Usage: bash scripts/smoke-real-provider.sh anthropic
set -euo pipefail
set +x
cd "$(dirname "$0")/.."

[ -z "${CI:-}" ] || { echo "refusing to run in CI"; exit 1; }
[ -t 0 ] || { echo "refusing to run without an interactive terminal (the key is typed, hidden)"; exit 1; }
PROVIDER=${1:-}
case "$PROVIDER" in
  anthropic|openai) ;;
  *) echo "usage: bash scripts/smoke-real-provider.sh <anthropic|openai>"; exit 2 ;;
esac

pnpm -F @orbital/orchestrator build >/dev/null
pnpm -F @orbital/core build >/dev/null

read -rs -p "API key for $PROVIDER (input hidden): " KEY
echo
if [ -z "$KEY" ]; then echo "no key entered"; exit 1; fi
status=0
ORBITAL_SMOKE_KEY="$KEY" node scripts/smoke-real-provider.mjs "$PROVIDER" || status=$?
unset KEY
exit "$status"
