#!/usr/bin/env bash
# SC2034: CNI/WORKERS are read by the sourced harness. SC1091: the harness is shellchecked on its own.
# shellcheck disable=SC1091,SC2034
# Live proof of the control-room access path (ADR 0015) on a throwaway kind cluster with ENFORCING Calico:
# server-enforced read auth + the opt-in Ingress behind a real Traefik controller + the selector-scoped
# NetworkPolicy ingress rule.   bash scripts/check-access-kind.sh
#
# No real credential: the Basic password is `openssl rand -hex 16` per run, written only to a mode-600 temp file and
# a Kubernetes Secret created through stdin; it is never printed and never placed on a command line (curl reads the
# Authorization header from that file with `-H @file`).
#
# Safety: the shared harness (scripts/lib/kind-harness.sh, DD-G): own temp kubeconfig, explicit --kubeconfig and
# --context on every call, refuses a pre-existing cluster of that name, deletes it on every exit path, then asserts
# the user's current-context and kubeconfig checksum are unchanged.
#
# Scenarios (printed as `ok: <ID>`):
#   A1 no credentials -> 401 + WWW-Authenticate: Basic (UI, API, SSE; wrong password too)
#   A2 valid Basic -> 200 for /api/verdicts, / and /api/status through the Ingress
#   A3 a pod in another namespace cannot reach orbital-server (a controller-labelled pod in the controller namespace can)
#   A4 valid Basic + foreign Origin on POST /api/scan -> 403 cross_origin; same Origin passes the guard (OD-1a)
#   A5 no credentials -> GET /health is exactly {"status":"ok"}
#   A6 valid Basic -> /events streams through Traefik (an `event:` line arrives while the connection is still open)
#
# ORBITAL_ACCESS_KEEP=1 pauses after the scenarios (before cleanup) and prints the browser URL plus the path of the
# mode-600 credentials file, for the human browser check (plan T1.12).
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
# bash 3.2 runs the EXIT trap with the failing command's redirection still active, so keep the real stdout/stderr.
exec 3>&1 4>&2
. scripts/lib/kind-harness.sh

NAME=orbital-access-check
NS=orbital
CNI=calico
WORKERS=0
TAG=access-check
HOST=orbital.localhost            # *.localhost resolves to loopback in browsers and curl: no /etc/hosts entry needed
SECRET=orbital-read-auth
# Test-only dependency (ADR 0015): the Traefik Helm chart, pinned by version AND the sha256 of the .tgz. The chart
# deploys the traefik image of its appVersion (docker.io/traefik:v3.7.14). Resolved 2026-10-14 from
# https://traefik.github.io/charts/index.yaml (newest entry). To move, change all three together.
TRAEFIK_CHART_VERSION=41.7.1
TRAEFIK_CHART_SHA256=f9edd5ca699ff0f5eab14df6e4feefa15f7597a9b56f0b1c01f6089b1eecbaf1
TRAEFIK_CHART_URL=https://traefik.github.io/charts/traefik/traefik-$TRAEFIK_CHART_VERSION.tgz

TRAEFIK_TGZ=""
AUTHF=""
CREDF=""
WRONGF=""
SSE_OUT=""
PF_LOG=""
PF_PID=""
SSE_PID=""
PF_PORT=""

kh_init

diagnose() {
  echo "--- diagnostics (throwaway cluster only) ---"
  k get pods -o wide 2>&1 || true
  k logs deploy/orchestrator -c server --tail=30 2>&1 || true
  kc -n traefik get pods -o wide 2>&1 || true
  kc -n traefik logs deploy/traefik --tail=30 2>&1 || true
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  exec >&3 2>&4
  if [ "$status" -ne 0 ]; then diagnose; fi
  if [ -n "$SSE_PID" ]; then kill "$SSE_PID" 2>/dev/null; wait "$SSE_PID" 2>/dev/null; fi
  if [ -n "$PF_PID" ]; then kill "$PF_PID" 2>/dev/null; wait "$PF_PID" 2>/dev/null; fi
  rm -f "$TRAEFIK_TGZ" "$AUTHF" "$WRONGF" "$CREDF" "$SSE_OUT" "$PF_LOG"
  kh_cleanup || [ "$status" -ne 0 ] || status=1
  docker rmi "orbital-orchestrator-server:$TAG" >/dev/null 2>&1
  exit "$status"
}
trap cleanup EXIT

# --- helpers over the port-forwarded Traefik Service (the "controller") ---
url() { echo "http://127.0.0.1:$PF_PORT$1"; }
# status <path> [extra curl args]: HTTP status via the Ingress host
status() { local p=$1; shift; curl -s -o /dev/null -w '%{http_code}' --max-time 15 -H "Host: $HOST" "$@" "$(url "$p")"; }
body() { local p=$1; shift; curl -s --max-time 15 -H "Host: $HOST" "$@" "$(url "$p")"; }
# lower-cased: proxies may canonicalize header names (Go: Www-Authenticate)
headers() { local p=$1; shift; curl -s -D - -o /dev/null --max-time 15 -H "Host: $HOST" "$@" "$(url "$p")" | tr '[:upper:]' '[:lower:]'; }
authed_status() { local p=$1; shift; status "$p" -H "@$AUTHF" "$@"; }

# probe <namespace> <pod> <label-args...>: run a one-shot wget from a pod and print its output (BusyBox wget, in the
# image we just built). The target is the Service ClusterIP, so DNS can never explain a failure.
probe() {
  local ns=$1 pod=$2 phase="" i=0
  shift 2
  kc -n "$ns" run "$pod" --image="orbital-orchestrator-server:$TAG" --image-pull-policy=IfNotPresent --restart=Never "$@" \
    --command -- sh -c "wget -T 6 -qO- http://$SVC_IP/health; echo wget-exit=\$?" >/dev/null
  while [ "$i" -lt 90 ]; do
    phase=$(kc -n "$ns" get pod "$pod" -o jsonpath='{.status.phase}' 2>/dev/null || true)
    case "$phase" in Succeeded | Failed) break ;; esac
    sleep 2
    i=$((i + 2))
  done
  kc -n "$ns" logs "$pod" 2>&1
}

# 1. image and cluster
docker build -t "orbital-orchestrator-server:$TAG" -f Dockerfile .
kh_create_cluster
kind load docker-image "orbital-orchestrator-server:$TAG" --name "$NAME"

# 2. credentials: generated here, kept in memory and in mode-600 temp files, sent to the API server through stdin only
USERNAME=orbital
PASSWORD=$(openssl rand -hex 16)
AUTHF=$(mktemp); chmod 600 "$AUTHF"
printf 'Authorization: Basic %s\n' "$(printf %s "$USERNAME:$PASSWORD" | base64)" > "$AUTHF"
WRONGF=$(mktemp); chmod 600 "$WRONGF"
printf 'Authorization: Basic %s\n' "$(printf %s "$USERNAME:$(openssl rand -hex 16)" | base64)" > "$WRONGF"
CREDF=$(mktemp); chmod 600 "$CREDF"
printf '%s:%s\n' "$USERNAME" "$PASSWORD" > "$CREDF"
kc create namespace "$NS" >/dev/null
kc apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Secret
metadata: { name: $SECRET, namespace: $NS }
type: Opaque
stringData:
  username: $USERNAME
  password: $PASSWORD
EOF
echo "ok: read-auth Secret created (value never printed)"

# 3. Traefik (pinned chart, checksum-verified), ClusterIP, reached through kubectl port-forward
TRAEFIK_TGZ=$(mktemp)
fetch_verified "$TRAEFIK_CHART_URL" "$TRAEFIK_CHART_SHA256" "$TRAEFIK_TGZ"
echo "traefik chart: $TRAEFIK_CHART_VERSION (sha256 verified)"
kc create namespace traefik >/dev/null
h install traefik "$TRAEFIK_TGZ" -n traefik --set service.spec.type=ClusterIP --wait --timeout 5m >/dev/null
kc -n traefik rollout status deploy/traefik --timeout=180s >/dev/null
echo "ok: traefik is up"

# 4. Orbital with read auth + Ingress. TLS ends upstream in this lane (plain HTTP to a local controller).
h install orbital charts/orbital -n "$NS" -f scripts/fixtures/chart-check-values.yaml \
  --set image.repository=orbital-orchestrator-server --set-string image.tag="$TAG" \
  --set server.readAuth.enabled=true --set server.readAuth.basic.existingSecret="$SECRET" \
  --set ingress.enabled=true --set ingress.className=traefik --set ingress.host="$HOST" --set ingress.tlsTerminatedUpstream=true \
  --set-json 'ingress.networkPolicy.namespaceSelector={"kubernetes.io/metadata.name":"traefik"}' \
  --set-json 'ingress.networkPolicy.podSelector={"app.kubernetes.io/name":"traefik"}' \
  --wait --timeout 5m >/dev/null
k wait --for=condition=Available deploy/orchestrator --timeout=180s >/dev/null
echo "ok: orbital installed with read auth and Ingress"

PF_LOG=$(mktemp)
kc -n traefik port-forward svc/traefik :80 >"$PF_LOG" 2>&1 &
PF_PID=$!
i=0
while [ -z "$PF_PORT" ] && [ "$i" -lt 30 ]; do
  PF_PORT=$(sed -n 's/^Forwarding from 127\.0\.0\.1:\([0-9]*\) .*/\1/p' "$PF_LOG" | head -1)
  [ -n "$PF_PORT" ] || sleep 1
  i=$((i + 1))
done
[ -n "$PF_PORT" ] || { echo "FAIL: port-forward to the traefik Service did not start"; exit 1; }
ingress_ready() { [ "$(status /health)" = 200 ]; }
until_ok 90 "ingress routes to orbital" ingress_ready

# ---- A1 no credentials: 401 + Basic challenge on the UI, the API and the SSE stream
for p in /api/verdicts / /api/status /events; do
  eq "$(status "$p")" 401 "A1-401-$p"
  contains "$(headers "$p")" 'www-authenticate: basic realm="orbital", charset="utf-8"' "A1-challenge-$p"
done
eq "$(status /api/verdicts -H "@$WRONGF")" 401 A1-wrong-password-401
echo "ok: A1"

# ---- A2 valid Basic: 200 through the Ingress
for p in /api/verdicts / /api/status; do eq "$(authed_status "$p")" 200 "A2-200-$p"; done
echo "ok: A2"

# ---- A3 only the named controller pods reach the server port (Calico enforces the selector-scoped rule)
SVC_IP=$(k get svc orbital-server -o jsonpath='{.spec.clusterIP}')
kc create namespace intruder >/dev/null
allowed=$(probe traefik control --labels=app.kubernetes.io/name=traefik)
contains "$allowed" '"status":"ok"' A3-control-pod-reaches-server
contains "$allowed" 'wget-exit=0' A3-control-pod-exit-0
denied=$(probe intruder intruder)
contains "$denied" 'wget-exit=' A3-intruder-probe-ran
contains "$denied" 'timed out' A3-intruder-times-out
lacks "$denied" '"status"' A3-intruder-gets-no-body
lacks "$denied" 'wget-exit=0' A3-intruder-wget-fails
echo "ok: A3"

# ---- A4 OD-1(a): Basic authorizes same-origin mutations only
eq "$(authed_status /api/scan -X POST -H 'Content-Type: application/json' -H 'Origin: https://evil.example' -d '{}')" 403 A4-foreign-origin-403
contains "$(body /api/scan -X POST -H "@$AUTHF" -H 'Content-Type: application/json' -H 'Origin: https://evil.example' -d '{}')" 'cross_origin' A4-cross_origin-body
# same origin passes the guard; an invalid orbit then answers 400 from the controller without starting a scan
eq "$(authed_status /api/scan -X POST -H 'Content-Type: application/json' -H "Origin: http://$HOST" -d '{"orbits":["bogus"]}')" 400 A4-same-origin-passes-guard
eq "$(status /api/scan -X POST -H 'Content-Type: application/json' -H "Origin: http://$HOST" -d '{}')" 401 A4-no-credentials-401
echo "ok: A4"

# ---- A5 /health without credentials is the minimal body, exactly
eq "$(body /health)" '{"status":"ok"}' A5-health-minimal
echo "ok: A5"

# ---- A6 SSE through Traefik: an `event:` line must arrive while the connection is still open (no buffering)
SSE_OUT=$(mktemp)
curl -sN --max-time 20 -H "Host: $HOST" -H "@$AUTHF" "$(url /events)" >"$SSE_OUT" 2>/dev/null &
SSE_PID=$!
sse_event() { grep -q '^event:' "$SSE_OUT" && kill -0 "$SSE_PID" 2>/dev/null; }
until_ok 15 "an SSE event while the stream is open" sse_event
kill "$SSE_PID" 2>/dev/null || true
wait "$SSE_PID" 2>/dev/null || true
SSE_PID=""
echo "ok: A6"

if [ "${ORBITAL_ACCESS_KEEP:-0}" = 1 ]; then
  echo "KEEP: control room at http://$HOST:$PF_PORT/  (port-forward to the Traefik Service; browsers resolve *.localhost to loopback)"
  echo "KEEP: credentials (username:password) are in $CREDF (mode 600, deleted on exit); press Enter to clean up"
  read -r _ </dev/tty || sleep 1800
fi

echo "check-access-kind: all scenarios passed"
