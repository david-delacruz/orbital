#!/usr/bin/env bash
# Image smoke: build (host arch unless PLATFORM set), assert non-root uid/gid, entrypoints, /health.
# Env: IMG (default orbital-smoke:local), PLATFORM (default: host arch), SKIP_BUILD (default 0).
set -euo pipefail
cd "$(dirname "$0")/.."
IMG=${IMG:-orbital-smoke:local}
PLAT=${PLATFORM:+--platform $PLATFORM}
if [ "${SKIP_BUILD:-0}" != 1 ]; then docker buildx build $PLAT --load -t "$IMG" -f Dockerfile .; fi
run() { docker run --rm $PLAT --entrypoint "$1" "$IMG" "${@:2}"; }
[ "$(run id -u)" = 1000 ] || { echo "FAIL: uid not 1000"; exit 1; }; echo "ok: uid-1000"
[ "$(run id -g)" = 1000 ] || { echo "FAIL: gid not 1000"; exit 1; }; echo "ok: gid-1000"
run sh -c 'test -f packages/orchestrator/dist/main.js && test -f packages/orchestrator/dist/remediation/main.js && test -f packages/server/dist/main.js && test -f packages/ui/dist/index.html' \
  || { echo "FAIL: entrypoint files missing"; exit 1; }; echo "ok: entrypoints"
cid=$(docker run -d $PLAT -p 127.0.0.1::3000 -e ORBITAL_AUDIT_LOG_PATH=/tmp/evidence.jsonl "$IMG" node packages/server/dist/main.js)
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
port=$(docker port "$cid" 3000/tcp | head -1 | awk -F: '{print $NF}')
body=
for _ in $(seq 1 60); do body=$(curl -fsS "http://127.0.0.1:$port/health" 2>/dev/null) && break; sleep 2; done
grep -qF '"status":"ok"' <<<"${body:-}" || { echo "FAIL: /health"; docker logs "$cid" | tail -30; exit 1; }
echo "ok: health"
echo "check-image-smoke: all checks passed"
