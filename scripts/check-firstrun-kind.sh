#!/usr/bin/env bash
# Live proof of the first-run status (ADR 0010) on a throwaway kind cluster, with NO real key and NO
# call to any real model provider: the Anthropic endpoint is an in-cluster wire stub
# (orbital-evals-stub, STUB_KIND=anthropic, optionally delayed by STUB_DELAY_MS) and the API key is a
# random throwaway that is never printed.
#
# It provokes every status state end to end and captures each /api/status payload to $OUT/<F#>.json:
#   F1 waiting_for_first_scan   F2 nothing_found (>= 10 checks)   F3 model_rejected
#   F4 model_unreachable        F5 model_not_configured           F6 rbac_denied (RoleBinding deleted)
#   F7 kube_api_unreachable (or SKIPPED-ENFORCEMENT)              F8 daily_cap_reached (+ POST /api/scan 429)
#   F9 a canary label in the watched namespace never appears in any captured status or /health output
#   F9b the default install has no remediation executor and the apply endpoint answers 404
#   F10 the real SetupStatusPanel renders every captured payload (jsdom).
# Also records, before anything else, whether the orbit ServiceAccount may GET /version (the probe).
#
# Safety (copied from check-saas-kind.sh): the cluster lives in its OWN kubeconfig file (kind
# create/delete --kubeconfig), so the user's ~/.kube/config and current-context are never written.
# Every kubectl/helm call passes explicit --kubeconfig and --context. Refuses a pre-existing cluster of
# that name, deletes the cluster and the temp kubeconfig on every exit path, then asserts the user's
# current-context and kubeconfig checksum are unchanged.
set -euo pipefail
set +x
# bash 3.2 runs the EXIT trap with the failing command's redirection still active (`k ... >/dev/null`
# would swallow the cleanup report), so keep the real stdout/stderr on fds 3/4 for the trap.
exec 3>&1 4>&2
cd "$(dirname "$0")/.."

NAME=${ORBITAL_FIRSTRUN_KIND_NAME:-orbital-firstrun-check}
CTX=kind-$NAME
NS=orbital
WATCH=firstrun-apps
STUB_HOST="anthropic-stub.$NS.svc.cluster.local"
STUB_URL="http://$STUB_HOST:8080"
TAG=firstrun-check
FAKE=""
TOKEN=""
ENFORCEMENT_SKIPPED=0
CTX_CHANGED=0
OWN_OUT=0
if [ -n "${ORBITAL_SETUP_FIXTURE_DIR:-}" ]; then
  OUT=$ORBITAL_SETUP_FIXTURE_DIR
  mkdir -p "$OUT"
else
  OUT=$(mktemp -d)
  OWN_OUT=1
fi

if kind get clusters 2>/dev/null | grep -qx "$NAME"; then
  echo "cluster $NAME already exists; delete it first"
  exit 1
fi

# The user's own kubeconfig is only READ (current-context + checksum) before and after.
USER_KC=${KUBECONFIG:-$HOME/.kube/config}
PREV_CTX=$(kubectl config current-context 2>/dev/null || true)
PREV_SUM=$(shasum -a 256 "$USER_KC" 2>/dev/null | cut -d' ' -f1 || true)
echo "kubectl current-context before: ${PREV_CTX:-<none>}"
KC=$(mktemp)
chmod 600 "$KC"

k() { kubectl --kubeconfig "$KC" --context "$CTX" -n "$NS" "$@"; }
kc() { kubectl --kubeconfig "$KC" --context "$CTX" "$@"; }
h() { helm --kubeconfig "$KC" --kube-context "$CTX" "$@"; }
# redact: never let the throwaway key or token reach the terminal, even if something logged it
redact() {
  local out
  out=$(cat)
  for secret in "$FAKE" "$TOKEN"; do
    [ -n "$secret" ] && out=${out//"$secret"/<redacted>}
  done
  printf '%s\n' "$out"
}
contains() { grep -qF -- "$2" <<<"$1" || { echo "FAIL $3: output does not contain '$2'"; exit 1; }; echo "ok: $3"; }
lacks() { if grep -qF -- "$2" <<<"$1"; then echo "FAIL $3: output contains '$2'"; exit 1; fi; echo "ok: $3"; }
eq() { [ "$1" = "$2" ] || { echo "FAIL $3: got '$1' want '$2'"; exit 1; }; echo "ok: $3"; }
fails() { local label=$1; shift; if "$@" >/dev/null 2>&1; then echo "FAIL $label: '$*' succeeded"; exit 1; fi; echo "ok: $label"; }
can_i() { kc auth can-i "$@" 2>/dev/null || true; }

status() { k exec deploy/orchestrator -c server -- wget -qO- http://127.0.0.1:3000/api/status; }
health() { k exec deploy/orchestrator -c server -- wget -qO- http://127.0.0.1:3000/health; }
state_of() { yq -p=json '.state' <<<"$1"; }
# await_state <expected state> <timeout seconds> <label>: polls /api/status; saves $OUT/<label>.json
LAST=""
await_state() {
  local s=""
  for _ in $(seq 1 "$(( $2 / 5 ))"); do
    s=$(status 2>/dev/null || true)
    if [ -n "$s" ] && [ "$(state_of "$s")" = "$1" ]; then
      printf %s "$s" > "$OUT/$3.json"; LAST=$s
      echo "ok: $3 ($1)"
      return 0
    fi
    sleep 5
  done
  echo "FAIL $3: wanted $1, last state '$( [ -n "$s" ] && state_of "$s" || echo none)'"
  [ -n "$s" ] && echo "$s" | redact
  return 1
}
# post_code <path> [token]: HTTP status of a POST from inside the server container (token never echoed)
post_code() {
  local hdr=""
  [ -n "${2:-}" ] && hdr="--header 'x-orbital-auth: $2'"
  k exec deploy/orchestrator -c server -- sh -c "wget -S -qO- $hdr --post-data '{}' 'http://127.0.0.1:3000$1' 2>&1 | awk '\$1 ~ /^HTTP\\// {print \$2}' | tail -1" 2>/dev/null || true
}
BASE_SET=(--set image.repository=orbital-orchestrator-server --set-string image.tag="$TAG"
  --set namespace.watch="$WATCH" --set models.byo.provider=anthropic --set models.byo.baseUrl="$STUB_URL"
  --set-json 'models.byo.networkPolicy.podSelector={"app":"anthropic-stub"}'
  --set-json "models.byo.networkPolicy.namespaceSelector={\"kubernetes.io/metadata.name\":\"$NS\"}"
  --set orchestrator.scheduleIntervalMs=60000 --set orchestrator.inputGateMaxAgeHours=0)

diagnose() {
  echo "--- diagnostics (throwaway cluster only) ---"
  { k get pods -o wide 2>&1 || true
    k logs deploy/orchestrator -c orchestrator --tail=40 2>&1 || true
    k logs deploy/anthropic-stub --tail=20 2>&1 || true; } | redact
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  exec >&3 2>&4
  if [ "$status" -ne 0 ]; then diagnose; fi
  kind delete cluster --name "$NAME" --kubeconfig "$KC" >/dev/null 2>&1
  rm -f "$KC"
  if [ "$OWN_OUT" = "1" ]; then rm -rf "$OUT"; fi
  docker rmi "orbital-orchestrator-server:$TAG" "orbital-evals-stub:$TAG" >/dev/null 2>&1
  after=$(kubectl config current-context 2>/dev/null)
  after_sum=$(shasum -a 256 "$USER_KC" 2>/dev/null | cut -d' ' -f1)
  if [ "$after" != "$PREV_CTX" ] || [ "$after_sum" != "$PREV_SUM" ]; then
    echo "FAIL: user kubeconfig changed (context before '$PREV_CTX', after '$after'; checksum equal: $([ "$after_sum" = "$PREV_SUM" ] && echo yes || echo no))"
    CTX_CHANGED=1
  else
    echo "kubectl current-context after: ${after:-<none>} (unchanged; kubeconfig checksum unchanged)"
  fi
  if kind get clusters 2>/dev/null | grep -qx "$NAME"; then
    echo "FAIL: cluster $NAME still exists after delete"
    CTX_CHANGED=1
  else
    echo "cluster $NAME deleted"
  fi
  if [ "$CTX_CHANGED" -ne 0 ] && [ "$status" -eq 0 ]; then status=1; fi
  exit "$status"
}
trap cleanup EXIT

# 1. images and cluster (cluster credentials go to the temp kubeconfig only)
docker build -t "orbital-orchestrator-server:$TAG" -f Dockerfile .
docker build -t "orbital-evals-stub:$TAG" -f evals/Dockerfile .
kind create cluster --name "$NAME" --kubeconfig "$KC" --wait 60s
# containerd can still be restarting right after the node reports Ready: retry the image load.
load_image() { for _ in 1 2 3 4 5; do kind load docker-image "$1" --name "$NAME" && return 0; sleep 5; done; return 1; }
load_image "orbital-orchestrator-server:$TAG"
load_image "orbital-evals-stub:$TAG"

# 2. seed: namespaces, a default-deny NetworkPolicy and a canary-labelled ConfigMap in the watched
# namespace (cluster text that must never surface), throwaway key and API token (never echoed)
FAKE=$(openssl rand -hex 16)
TOKEN=$(openssl rand -hex 16)
SHA=$(printf %s "$FAKE" | shasum -a 256 | cut -d' ' -f1)
CANARY="canary-$(openssl rand -hex 6)"
kc create namespace "$NS" >/dev/null
kc create namespace "$WATCH" >/dev/null
kc apply -f - >/dev/null <<EOF
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: default-deny, namespace: $WATCH }
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: canary
  namespace: $WATCH
  labels: { orbital.dev/canary: $CANARY }
data: { note: "$CANARY" }
EOF
k create secret generic my-key --from-literal=api-key="$FAKE" >/dev/null
k create secret generic orbital-api-auth --from-literal=token="$TOKEN" >/dev/null

# 3. the Anthropic wire stub, answering only after 45 s at first (F1)
kc apply -f - >/dev/null <<EOF
apiVersion: apps/v1
kind: Deployment
metadata: { name: anthropic-stub, namespace: $NS }
spec:
  replicas: 1
  selector: { matchLabels: { app: anthropic-stub } }
  template:
    metadata: { labels: { app: anthropic-stub } }
    spec:
      containers:
        - name: stub
          image: orbital-evals-stub:$TAG
          imagePullPolicy: IfNotPresent
          env:
            - { name: STUB_KIND, value: anthropic }
            - { name: PORT, value: "8080" }
            - { name: EXPECTED_KEY_SHA256, value: "$SHA" }
            - { name: STUB_DELAY_MS, value: "45000" }
---
apiVersion: v1
kind: Service
metadata: { name: anthropic-stub, namespace: $NS }
spec:
  selector: { app: anthropic-stub }
  ports: [{ port: 8080, targetPort: 8080 }]
EOF
k wait --for=condition=Available deploy/anthropic-stub --timeout=120s >/dev/null
echo "ok: anthropic-stub available (45 s response delay)"

# 4. install
h install orbital charts/orbital -n "$NS" "${BASE_SET[@]}" \
  --set models.byo.existingSecret=my-key --set server.auth.existingSecret=orbital-api-auth >/dev/null
k wait --for=condition=Available deploy/orchestrator --timeout=180s >/dev/null
echo "ok: orchestrator available"

# F2-pre (plan item F2 / ADR D8): may the orbit ServiceAccount read GET /version under the default bindings?
eq "$(can_i get /version --as="system:serviceaccount:$NS:orbit-workloads")" yes F2-pre-orbit-sa-can-get-version

# F1
await_state waiting_for_first_scan 40 F1

# F2: the model now answers at once; four orbits tick; the namespace holds 1 NetworkPolicy and nothing else
k set env deploy/anthropic-stub STUB_DELAY_MS=0 >/dev/null
k rollout status deploy/anthropic-stub --timeout=120s >/dev/null
await_state nothing_found 400 F2
eq "$(yq -p=json '.checked.namespace' "$OUT/F2.json")" "$WATCH" F2-namespace
[ "$(yq -p=json '.checked.checks' "$OUT/F2.json")" -ge 10 ] || { echo "FAIL F2-checks: fewer than 10"; exit 1; }
echo "ok: F2-checks ($(yq -p=json '.checked.checks' "$OUT/F2.json"))"
eq "$(yq -p=json '.checked.resources.networkpolicies' "$OUT/F2.json")" 1 F2-networkpolicies
eq "$(yq -p=json '.checked.orbits' "$OUT/F2.json")" 4 F2-all-four-orbits
contains "$(yq -p=json '.issues[].state' "$OUT/F2.json")" nothing_found F2-issue

# F3: the stub now expects another key
OTHER=$(printf other | shasum -a 256 | cut -d' ' -f1)
k set env deploy/anthropic-stub EXPECTED_KEY_SHA256="$OTHER" >/dev/null
k rollout status deploy/anthropic-stub --timeout=120s >/dev/null
await_state model_rejected 200 F3
k set env deploy/anthropic-stub EXPECTED_KEY_SHA256="$SHA" >/dev/null
k rollout status deploy/anthropic-stub --timeout=120s >/dev/null

# F4: the stub is gone
k scale deploy/anthropic-stub --replicas=0 >/dev/null
await_state model_unreachable 240 F4
k scale deploy/anthropic-stub --replicas=1 >/dev/null
k rollout status deploy/anthropic-stub --timeout=120s >/dev/null

# F5: no key configured (the chart-managed Secret then holds "stub")
h upgrade orbital charts/orbital -n "$NS" --reuse-values --set models.byo.existingSecret= >/dev/null
k rollout status deploy/orchestrator --timeout=180s >/dev/null
await_state model_not_configured 240 F5
contains "$(cat "$OUT/F5.json")" 'models.byo.existingSecret' F5-hint
h upgrade orbital charts/orbital -n "$NS" --reuse-values --set models.byo.existingSecret=my-key >/dev/null
k rollout status deploy/orchestrator --timeout=180s >/dev/null

# F6: the orbit's RoleBinding in the watched namespace is deleted
kc -n "$WATCH" delete rolebinding orbit-workloads >/dev/null
await_state rbac_denied 240 F6
# Which denied list is named depends on which orbit ticked last (they are staggered), so assert the shape:
# a denied list verb, classified as RBAC and not as a model problem.
contains "$(yq -p=json '.detail' "$OUT/F6.json")" 'the Kubernetes API denied list ' F6-verb
contains "$(yq -p=json '.detail' "$OUT/F6.json")" '(RBAC)' F6-rbac
h upgrade orbital charts/orbital -n "$NS" --reuse-values >/dev/null  # re-renders the RoleBinding
kc -n "$WATCH" get rolebinding orbit-workloads >/dev/null
echo "ok: F6-rolebinding-restored"

# F7: the NetworkPolicy only allows an address that is not the API server (needs an enforcing CNI)
h upgrade orbital charts/orbital -n "$NS" --reuse-values --set network.kubernetesServiceCIDR=203.0.113.10/32 >/dev/null
if await_state kube_api_unreachable 240 F7; then
  echo "ok: F7 (kube_api_unreachable provoked by an enforcing CNI)"
else
  ENFORCEMENT_SKIPPED=1
  rm -f "$OUT/F7.json"
  echo "SKIPPED-ENFORCEMENT: F7 (this CNI does not enforce NetworkPolicy)"
fi
h upgrade orbital charts/orbital -n "$NS" --reuse-values --set network.kubernetesServiceCIDR=10.96.0.1/32 >/dev/null

# F8: a spend cap far below the first call's estimated cost
h upgrade orbital charts/orbital -n "$NS" --reuse-values --set orchestrator.maxUsdPerDay=0.000001 \
  --set models.byo.pricing.inputUsdPerMtok=1000000 --set models.byo.pricing.outputUsdPerMtok=1000000 >/dev/null
k rollout status deploy/orchestrator --timeout=180s >/dev/null
await_state daily_cap_reached 300 F8
eq "$(post_code /api/scan "$TOKEN")" 429 F8-scan-refused-429
eq "$(post_code /api/scan)" 401 F8-scan-without-token-401

# F9: nothing read from the cluster (or the key/token) reaches any status or health output
health_out=$(health)
lacks "$health_out" "$CANARY" F9-health-canary
lacks "$health_out" "$FAKE" F9-health-key
lacks "$health_out" "$TOKEN" F9-health-token
for f in "$OUT"/*.json; do
  body=$(cat "$f")
  lacks "$body" "$CANARY" "F9-$(basename "$f")-canary"
  lacks "$body" "$FAKE" "F9-$(basename "$f")-key"
  lacks "$body" "$TOKEN" "F9-$(basename "$f")-token"
done
lacks "$(status)" "$CANARY" F9-live-status-canary

# F9b: a default install has no write-capable workload and no apply surface
fails F9b-no-remediation-executor k get deploy remediation-executor
eq "$(can_i delete rolebindings -n "$WATCH" --as="system:serviceaccount:$NS:orbital-remediation")" no F9b-executor-cannot-delete
eq "$(post_code /api/verdicts/x/apply "$TOKEN")" 404 F9b-apply-404
eq "$(post_code /api/verdicts/x/apply)" 401 F9b-apply-without-token-401

# F10: the real panel renders every captured payload
CI=true ORBITAL_SETUP_FIXTURE_DIR="$OUT" pnpm -F @orbital/ui exec vitest run src/components/SetupStatusPanel.live-fixtures.spec.tsx
echo "ok: F10-dom ($(ls "$OUT"/*.json | wc -l | tr -d ' ') captured payloads rendered)"

if [ "$ENFORCEMENT_SKIPPED" = "1" ]; then
  echo "check-firstrun-kind: all scenarios passed (SKIPPED-ENFORCEMENT)"
else
  echo "check-firstrun-kind: all scenarios passed"
fi
