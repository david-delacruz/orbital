#!/usr/bin/env bash
# Live proofs of the watch scope (ADR 0011) and the API-server egress detection (ADR 0012) on a throwaway
# kind cluster: scripts/check-scope-kind.sh kindnet | calico | cilium
#
# No real key and no real model provider: the Anthropic endpoint is an in-cluster wire stub
# (orbital-evals-stub, STUB_KIND=anthropic) and the API key is a random throwaway that is never printed.
#
# Safety: the cluster (fixed name orbital-scope-check) lives in its OWN kubeconfig file (kind create/delete
# --kubeconfig), so the user's ~/.kube/config and current-context are never written. Every kubectl/helm/kind
# call passes explicit --kubeconfig and --context. Refuses a pre-existing cluster of that name, deletes the
# cluster and the temp kubeconfig on exit (every exit path), then asserts the user's current-context and
# kubeconfig checksum are unchanged.
#
# Scenarios (printed as `ok: <ID>`):
#   K1 default-scope RBAC (can-i matrix)      K2 /api/scope resolves the default scope
#   K3 /api/resources scope check (400)       K4 list mode        K5 selector mode      K6 legacy mode
#   K7 upgrade guard, 0.3.0 -> 0.4.0 install    K7b upgrade guard for a legacy namespace.watch outside the release namespace
#   K8 orchestrator scope log + model call    N1 API-server egress is detected (ClusterIP + endpoint IP)
#   N2 a wrong CIDR is loud (/health, /api/status, orchestrator ERROR line)   N3 ClusterIP-only (observation)
#   N4 enforcement required on calico         S50 fifty namespaces (ORBITAL_SCOPE_STRESS=1, kindnet)
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
# shellcheck source=lib/verified-download.sh
. scripts/lib/verified-download.sh

# bash 3.2 runs the EXIT trap with the failing command's redirection still active (`k ... >/dev/null`
# would swallow the cleanup report), so keep the real stdout/stderr on fds 3/4 for the trap.
exec 3>&1 4>&2

CNI=${1:-kindnet}
case "$CNI" in kindnet | calico | cilium) ;; *) echo "usage: $0 kindnet|calico|cilium" >&2; exit 2 ;; esac

NAME=orbital-scope-check
CTX=kind-$NAME
NS=orbital
STUB_URL="http://anthropic-stub.$NS.svc.cluster.local:8080"
TAG=scope-check
# Calico is applied from an exact upstream commit (v3.29.3 = projectcalico/calico b5d7d74c, resolved with git ls-remote)
# and only when the downloaded manifest matches this sha256; a mismatch aborts before anything is applied. To move to
# another release, change all three together.
CALICO_VERSION=v3.29.3
CALICO_COMMIT=b5d7d74c111d943251b61827ea88d9e5518f823b
CALICO_SHA256=9a575859428b822a224dedafc4238555b6b0f910f2abf12983f20f871860914e
OLD_REF=${OLD_CHART_REF:-9b503b1}
FAKE=""
ENFORCEMENT_SKIPPED=0
CTX_CHANGED=0
CFG=""
CALICO_FILE=""
OLD=""

if [ "$CNI" = "cilium" ] && ! command -v cilium >/dev/null 2>&1; then
  echo "UNPROVEN: cilium (cilium CLI not installed)"
  exit 3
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

kc() { kubectl --kubeconfig "$KC" --context "$CTX" "$@"; }
k() { kubectl --kubeconfig "$KC" --context "$CTX" -n "$NS" "$@"; }
h() { helm --kubeconfig "$KC" --kube-context "$CTX" "$@"; }
redact() { if [ -n "$FAKE" ]; then sed "s/$FAKE/<redacted>/g"; else cat; fi; }
contains() { grep -qF -- "$2" <<<"$1" || { echo "FAIL $3: output does not contain '$2'"; exit 1; }; echo "ok: $3"; }
lacks() { if grep -qF -- "$2" <<<"$1"; then echo "FAIL $3: output contains '$2'"; exit 1; fi; echo "ok: $3"; }
eq() { [ "$1" = "$2" ] || { echo "FAIL $3: got '$1' want '$2'"; exit 1; }; echo "ok: $3"; }
api() { k exec deploy/orchestrator -c server -- wget -qO- "http://127.0.0.1:3000$1"; }
# The status code and body of a GET, via node (busybox wget prints no body on an error status).
apistatus() {
  k exec deploy/orchestrator -c server -- node -e "fetch('http://127.0.0.1:3000$1').then(async r => console.log(r.status + ' ' + (await r.text())))"
}
can() { kc auth can-i "$@" --as=system:serviceaccount:$NS:orbit-workloads 2>/dev/null || true; }
# until <seconds> <description> <command...>: poll a command until it succeeds
until_ok() {
  local secs=$1 label=$2
  shift 2
  local i=0
  while [ "$i" -lt "$secs" ]; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 3
    i=$((i + 3))
  done
  echo "timeout $label: not true within ${secs}s"
  return 1
}
health_has() { api /health | grep -qF -- "$1"; }
scope_is() { [ "$(api /api/scope | tr -d ' ')" = "$1" ]; }
scope_has() { api /api/scope | grep -qF -- "$1"; }

diagnose() {
  echo "--- diagnostics (throwaway cluster only) ---"
  k get pods -o wide 2>&1 | redact || true
  k logs deploy/orchestrator -c orchestrator --tail=40 2>&1 | redact || true
  k logs deploy/orchestrator -c server --tail=20 2>&1 | redact || true
  k logs deploy/anthropic-stub --tail=20 2>&1 | redact || true
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  exec >&3 2>&4
  if [ "$status" -ne 0 ]; then diagnose; fi
  kind delete cluster --name "$NAME" --kubeconfig "$KC" >/dev/null 2>&1
  rm -f "$KC"
  if [ -n "$CFG" ]; then rm -f "$CFG"; fi
  if [ -n "$CALICO_FILE" ]; then rm -f "$CALICO_FILE"; fi
  if [ -n "$OLD" ]; then rm -rf "$OLD"; fi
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
if [ "$CNI" = "kindnet" ]; then
  kind create cluster --name "$NAME" --kubeconfig "$KC" --wait 60s
else
  CFG=$(mktemp)
  if [ "$CNI" = "calico" ]; then
    printf 'kind: Cluster\napiVersion: kind.x-k8s.io/v1alpha4\nnetworking: { disableDefaultCNI: true, podSubnet: 192.168.0.0/16 }\n' > "$CFG"
  else
    printf 'kind: Cluster\napiVersion: kind.x-k8s.io/v1alpha4\nnetworking: { disableDefaultCNI: true }\n' > "$CFG"
  fi
  kind create cluster --name "$NAME" --kubeconfig "$KC" --config "$CFG"
  if [ "$CNI" = "calico" ]; then
    CALICO_URL="https://raw.githubusercontent.com/projectcalico/calico/$CALICO_COMMIT/manifests/calico.yaml"
    CALICO_FILE=$(mktemp)
    fetch_verified "$CALICO_URL" "$CALICO_SHA256" "$CALICO_FILE"
    kc apply -f "$CALICO_FILE" >/dev/null
    kc -n kube-system rollout status ds/calico-node --timeout=300s
    echo "calico version: $CALICO_VERSION (commit $CALICO_COMMIT, manifest sha256 verified)"
  else
    KUBECONFIG="$KC" cilium install --context "$CTX" --wait
  fi
  kc wait --for=condition=Ready nodes --all --timeout=300s >/dev/null
fi
kind load docker-image "orbital-orchestrator-server:$TAG" --name "$NAME"
kind load docker-image "orbital-evals-stub:$TAG" --name "$NAME"

# 2. seed: namespaces (team-a/team-b labelled, team-c not, apps for the legacy shape), one workload each
FAKE=$(openssl rand -hex 16)
SHA=$(printf %s "$FAKE" | shasum -a 256 | cut -d' ' -f1)
for ns in "$NS" team-a team-b team-c apps; do kc create namespace "$ns" >/dev/null; done
kc label namespace team-a team-b orbital-test=yes >/dev/null
for ns in team-a team-b team-c; do
  kc -n "$ns" create deployment web --image="orbital-evals-stub:$TAG" -- sh -c 'sleep 3600' >/dev/null
done
STRESS_ARGS=""
if [ "${ORBITAL_SCOPE_STRESS:-0}" = "1" ] && [ "$CNI" = "kindnet" ]; then
  i=1
  while [ "$i" -le 50 ]; do
    n=$(printf 'ns-%02d' "$i")
    kc create namespace "$n" >/dev/null
    kc -n "$n" create deployment web --image="orbital-evals-stub:$TAG" -- sh -c 'sleep 3600' >/dev/null
    i=$((i + 1))
  done
  STRESS_ARGS="--set orchestrator.maxNamespacesPerRun=10"
  echo "seeded 50 stress namespaces"
fi
k create secret generic my-key --from-literal=api-key="$FAKE" >/dev/null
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
---
apiVersion: v1
kind: Service
metadata: { name: anthropic-stub, namespace: $NS }
spec:
  selector: { app: anthropic-stub }
  ports: [{ port: 8080, targetPort: 8080 }]
EOF
k wait --for=condition=Available deploy/anthropic-stub --timeout=120s >/dev/null
echo "ok: anthropic-stub available"

# Flags shared by every release this script installs. The stub is reached through the in-cluster rule.
COMMON="--set image.repository=orbital-orchestrator-server --set-string image.tag=$TAG --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key --set models.byo.baseUrl=$STUB_URL --set-json models.byo.networkPolicy.podSelector={\"app\":\"anthropic-stub\"} --set-json models.byo.networkPolicy.namespaceSelector={\"kubernetes.io/metadata.name\":\"$NS\"}"
# shellcheck disable=SC2086
install_default() {
  h install orbital charts/orbital -n "$NS" $COMMON --set orchestrator.scheduleIntervalMs=60000 --set orchestrator.maxUsdPerDay=5 $STRESS_ARGS \
    --wait --timeout 5m >/dev/null
  k wait --for=condition=Available deploy/orchestrator --timeout=180s >/dev/null
}
# Every later change is a fresh `helm upgrade --reset-values` of the same flags plus the change, so nothing
# stored by an earlier step leaks in (helm cannot clear a stored value with --set x=null under --reuse-values).
# shellcheck disable=SC2086
up() {
  h upgrade orbital charts/orbital -n "$NS" --reset-values $COMMON --set orchestrator.scheduleIntervalMs=60000 --set orchestrator.maxUsdPerDay=5 $STRESS_ARGS "$@" >/dev/null
}
install_default
echo "ok: default install (no scope values, no network values) is up"

# ---- K1 default-scope RBAC: the can-i matrix as orbit-workloads
eq "$(can list pods -n team-a)" yes K1-list-pods-team-a
eq "$(can get pods/log -n team-b)" yes K1-get-pod-logs-team-b
eq "$(can get secrets -n team-a)" no K1-get-secrets-no
eq "$(can list secrets -A)" no K1-list-secrets-all-no
eq "$(can delete pods -n team-a)" no K1-delete-pods-no
eq "$(can list configmaps -n team-a)" no K1-list-configmaps-no
echo "ok: K1"

# ---- K2 the default scope resolves to every non-system namespace
until_ok 90 K2 scope_has '"team-c"'
scope=$(api /api/scope)
for ns in team-a team-b team-c apps; do contains "$scope" "\"$ns\"" "K2-has-$ns"; done
for ns in kube-system kube-public kube-node-lease orbital; do lacks "$scope" "\"$ns\"" "K2-lacks-$ns"; done
echo "ok: K2"

# ---- K3 /api/resources honours the scope
contains "$(api '/api/resources?namespace=team-b')" 'web-' K3-team-b-web-pod
out=$(apistatus '/api/resources?namespace=kube-system')
contains "$out" '400' K3-kube-system-400
contains "$out" 'namespace-out-of-scope' K3-kube-system-reason
echo "ok: K3"

# ---- K8 the orchestrator logs its scope run and the stub saw a model call
logline=""
for _ in $(seq 1 100); do
  logline=$(k logs deploy/orchestrator -c orchestrator 2>&1 | grep 'workloads scope: visited=' | head -1 || true)
  [ -n "$logline" ] && break
  sleep 3
done
[ -n "$logline" ] || { echo "FAIL K8: no 'workloads scope: visited=' line in the orchestrator log"; exit 1; }
echo "ok: K8-scope-log ($logline)"
until_ok 180 K8-stub-auth sh -c "kubectl --kubeconfig '$KC' --context '$CTX' -n $NS logs deploy/anthropic-stub | grep -q 'POST /v1/messages auth=ok'"
echo "ok: K8"

# ---- S50 fifty namespaces: the first workloads run is bounded (kindnet only, ORBITAL_SCOPE_STRESS=1)
if [ -n "$STRESS_ARGS" ]; then
  V=$(sed -E 's/.*visited=([0-9]+)\/([0-9]+) billed=([0-9]+) deferred=([0-9]+) cap=\$([0-9.]+).*/\1 \2 \3 \4 \5/' <<<"$logline")
  set -- $V
  vis=$1 total=$2 billed=$3 deferred=$4 cap=$5
  [ "$billed" -le 10 ] || { echo "FAIL S50: billed=$billed > 10"; exit 1; }
  [ $((vis + deferred)) -eq "$total" ] || { echo "FAIL S50: visited $vis + deferred $deferred != total $total"; exit 1; }
  awk -v c="$cap" 'BEGIN { exit !(c <= 0.3125) }' || { echo "FAIL S50: cap $cap > 0.3125"; exit 1; }
  [ "$total" -ge 53 ] || { echo "FAIL S50: only $total namespaces in scope"; exit 1; }
  echo "ok: S50 (visited=$vis/$total billed=$billed deferred=$deferred cap=$cap)"
fi

# ---- K4 list mode
up --set watch.mode=list --set 'watch.namespaces={team-a}'
if kc get clusterrolebinding orbital-orbit-workloads-scope >/dev/null 2>&1; then echo "FAIL K4: scope ClusterRoleBinding still exists"; exit 1; fi
eq "$(can list pods -n team-a)" yes K4-list-pods-team-a
eq "$(can list pods -n team-b)" no K4-list-pods-team-b-no
k rollout status deploy/orchestrator --timeout=180s >/dev/null
until_ok 120 K4 scope_is '{"mode":"list","namespaces":["team-a"]}'
echo "ok: K4"

# ---- K5 selector mode
up --set watch.mode=selector --set-json 'watch.namespaceSelector={"orbital-test":"yes"}'
k rollout status deploy/orchestrator --timeout=180s >/dev/null
until_ok 150 K5 scope_is '{"mode":"selector","namespaces":["team-a","team-b"]}'
echo "ok: K5"

# ---- K6 legacy mode: the exact pre-scope shape
up --set namespace.watch=team-a
kc -n team-a get role orbit-workloads >/dev/null
contains "$(k get deploy orchestrator -o jsonpath='{.spec.template.spec.containers[0].env}')" 'ORBITAL_WATCH_NAMESPACE' K6-legacy-env
echo "ok: K6"

# back to the default scope for the network lane
# Dropping namespace.watch=team-a silently would widen the scope: the upgrade guard must stop it (K7c) ...
if out=$(up 2>&1); then echo "FAIL K7c: dropping namespace.watch=team-a silently widened the scope"; exit 1; fi
contains "$out" 'namespace.watch=team-a' K7c-names-keep-scope
contains "$out" 'watch.mode=all' K7c-names-widen
kc -n team-a get role orbit-workloads >/dev/null
# ... and the explicit widen goes through.
up --set watch.mode=all
k rollout status deploy/orchestrator --timeout=180s >/dev/null
until_ok 120 K6-back-to-default scope_has '"team-c"'
echo "ok: K7c"

# ---- K7 upgrade guard: a 0.3.0 install (old default scope, chart ref $OLD_REF) must choose explicitly when upgraded to 0.4.0
if git cat-file -e "$OLD_REF" 2>/dev/null; then
  OLD=$(mktemp -d)
  git archive "$OLD_REF" charts/orbital | tar -x -C "$OLD"
  EP=$(kc get endpointslice kubernetes -n default -o jsonpath='{.endpoints[0].addresses[0]}')
  kc create namespace guard-ns >/dev/null
  # shellcheck disable=SC2086
  h install guard "$OLD/charts/orbital" -n guard-ns $COMMON --set network.kubernetesServiceCIDR="$EP/32" >/dev/null
  # shellcheck disable=SC2086
  if out=$(h upgrade guard charts/orbital -n guard-ns --reuse-values 2>&1); then echo "FAIL K7: the upgrade without a scope choice succeeded"; exit 1; fi
  contains "$out" 'namespace.watch=guard-ns' K7-names-keep-scope
  contains "$out" 'watch.mode=all' K7-names-widen
  # shellcheck disable=SC2086
  h upgrade guard charts/orbital -n guard-ns --reuse-values --set namespace.watch=guard-ns --set network.kubernetesServiceCIDR= >/dev/null
  echo "ok: K7"
  h uninstall guard -n guard-ns >/dev/null
else
  echo "skip: K7 ($OLD_REF not available)"
fi

# ---- K7b the same guard for the OVH shape: a legacy namespace.watch that is NOT the release namespace
# shellcheck disable=SC2086
h install guard2 charts/orbital -n guard2-ns --create-namespace $COMMON --set namespace.watch=apps >/dev/null
kc -n apps get role orbit-workloads >/dev/null
if out=$(h upgrade guard2 charts/orbital -n guard2-ns --reuse-values --set-string namespace.watch= 2>&1); then
  echo "FAIL K7b: dropping namespace.watch=apps silently widened the scope"; exit 1
fi
contains "$out" 'namespace.watch=apps' K7b-names-keep-scope
contains "$out" 'watch.mode=all' K7b-names-widen
kc -n apps get role orbit-workloads >/dev/null
if kc get clusterrolebinding guard2-orbit-workloads-scope >/dev/null 2>&1; then echo "FAIL K7b: a scope ClusterRoleBinding was created by the failed upgrade"; exit 1; fi
h upgrade guard2 charts/orbital -n guard2-ns --reuse-values >/dev/null
echo "ok: K7b-keeping-namespace-watch-passes"
h upgrade guard2 charts/orbital -n guard2-ns --reuse-values --set-string namespace.watch= --set watch.mode=all >/dev/null
kc get clusterrolebinding guard2-orbit-workloads-scope >/dev/null
echo "ok: K7b-explicit-widen-passes"
echo "ok: K7b"
h uninstall guard2 -n guard2-ns >/dev/null

# ---- N1 API-server egress is detected at install (default install, no network values)
EP=$(kc get endpointslice kubernetes -n default -o jsonpath='{.endpoints[*].addresses[*]}')
CIP=$(kc get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}')
cidrs=$(k get networkpolicy orbital-orchestrator-egress -o jsonpath='{.spec.egress[*].to[*].ipBlock.cidr}')
contains "$cidrs" "$CIP/32" N1-clusterip
for ip in $EP; do contains "$cidrs" "$ip/32" N1-endpoint-$ip; done
contains "$(k get deploy orchestrator -o jsonpath='{.spec.template.spec.containers[0].env}')" 'ORBITAL_API_SERVER_CIDRS' N1-env
until_ok 90 N1-health health_has '"state":"ok"'
contains "$(api '/api/resources?namespace=team-a')" 'web-' N1-resources
echo "ok: N1"

# ---- N2 a wrong CIDR is loud (needs an enforcing CNI to bite)
up --set 'network.apiServer.cidrs={192.0.2.1/32}'
k rollout status deploy/orchestrator --timeout=180s >/dev/null
if until_ok 120 N2-unreachable health_has '"state":"unreachable"'; then
  contains "$(api /health)" 'network.apiServer.cidrs' N2-hint
  until_ok 90 N2-status sh -c "kubectl --kubeconfig '$KC' --context '$CTX' -n $NS exec deploy/orchestrator -c server -- wget -qO- http://127.0.0.1:3000/api/status | grep -qF kube_api_unreachable"
  echo "ok: N2-status-is-kube_api_unreachable (the control-room banner and rail read this)"
  until_ok 90 N2-orchestrator-log sh -c "kubectl --kubeconfig '$KC' --context '$CTX' -n $NS logs deploy/orchestrator -c orchestrator | grep -qF 'ERROR: Kubernetes API server unreachable'"
  echo "ok: N2"
else
  if [ "$CNI" = "calico" ]; then echo "FAIL N4: Calico did not enforce the wrong CIDR"; exit 1; fi
  ENFORCEMENT_SKIPPED=1
  echo "SKIPPED-ENFORCEMENT: N2 (this CNI did not enforce NetworkPolicy)"
fi

# ---- N3 ClusterIP only (observation, never fails the run)
up --set "network.apiServer.cidrs={$CIP/32}"
k rollout status deploy/orchestrator --timeout=180s >/dev/null
state=timeout
for _ in $(seq 1 25); do
  body=$(api /health 2>/dev/null || true)
  if grep -qF '"state":"ok"' <<<"$body" && ! grep -qF '"apiServer":{"state":"pending"' <<<"$body"; then state=ok; break; fi
  if grep -qF '"apiServer":{"state":"unreachable"' <<<"$body"; then state=unreachable; break; fi
  sleep 3
done
echo "observe: $CNI clusterIP-only => $state"

# ---- restore: re-detect
up
k rollout status deploy/orchestrator --timeout=180s >/dev/null
until_ok 120 N1-restored health_has '"state":"ok"'
echo "ok: N1-restored"

if [ "$ENFORCEMENT_SKIPPED" = "1" ]; then
  echo "check-scope-kind[$CNI]: all scenarios passed (SKIPPED-ENFORCEMENT)"
else
  echo "check-scope-kind[$CNI]: all scenarios passed"
fi
