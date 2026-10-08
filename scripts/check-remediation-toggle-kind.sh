#!/usr/bin/env bash
# Live proof, on a throwaway kind cluster, that remediation is opt-in (ADR 0010) and that the chart
# upgrade path behaves: R2 upgrade from the pre-opt-in chart removes the executor and its RBAC and prints
# the NOTES notice, R1 the default install grants the orbit ServiceAccount no write verb, R3 an
# explicit remediation.enabled=true restores the executor and (optionally) drops the cluster-wide delete.
#
# No model provider is involved: nothing here needs a model key or a model stub (the orchestrator pod
# only has to become Available). No real key, no real provider, no network call outside the cluster
# and the local Docker daemon.
#
# Safety (copied from check-saas-kind.sh): the cluster lives in its OWN kubeconfig file (kind
# create/delete --kubeconfig), so the user's ~/.kube/config and current-context are never written.
# Every kubectl/helm call passes explicit --kubeconfig and --context. Refuses a pre-existing cluster
# of that name, deletes the cluster and the temp kubeconfig on every exit path, then asserts the
# user's current-context and kubeconfig checksum are unchanged.
set -euo pipefail
set +x
# bash 3.2 runs the EXIT trap with the failing command's redirection still active (`k ... >/dev/null`
# would swallow the cleanup report), so keep the real stdout/stderr on fds 3/4 for the trap.
exec 3>&1 4>&2
cd "$(dirname "$0")/.."

NAME=${ORBITAL_REMEDIATION_KIND_NAME:-orbital-remediation-check}
CTX=kind-$NAME
NS=orbital
WATCH=orbital-evals
TAG=remediation-check
BASE_REF=${PARITY_BASE_REF:-4e360c7}
V=scripts/fixtures/chart-check-values.yaml
CTX_CHANGED=0
TMP=""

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
contains() { grep -qF -- "$2" <<<"$1" || { echo "FAIL $3: output does not contain '$2'"; exit 1; }; echo "ok: $3"; }
lacks() { if grep -qF -- "$2" <<<"$1"; then echo "FAIL $3: output contains '$2'"; exit 1; fi; echo "ok: $3"; }
eq() { [ "$1" = "$2" ] || { echo "FAIL $3: got '$1' want '$2'"; exit 1; }; echo "ok: $3"; }
# fails <label> <cmd...>: the command must exit non-zero (the object must not exist)
fails() { local label=$1; shift; if "$@" >/dev/null 2>&1; then echo "FAIL $label: '$*' succeeded"; exit 1; fi; echo "ok: $label"; }
can_i() { kc auth can-i "$@" 2>/dev/null || true; }  # prints yes/no; exit 1 on "no" is expected

diagnose() {
  echo "--- diagnostics (throwaway cluster only) ---"
  k get pods,deploy -o wide 2>&1 || true
  k logs deploy/orchestrator -c orchestrator --tail=30 2>&1 || true
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  exec >&3 2>&4
  if [ "$status" -ne 0 ]; then diagnose; fi
  kind delete cluster --name "$NAME" --kubeconfig "$KC" >/dev/null 2>&1
  rm -f "$KC"
  if [ -n "$TMP" ]; then rm -rf "$TMP"; fi
  docker rmi "orbital-orchestrator-server:$TAG" >/dev/null 2>&1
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

# 1. image, cluster (credentials go to the temp kubeconfig only), namespaces
docker build -t "orbital-orchestrator-server:$TAG" -f Dockerfile .
kind create cluster --name "$NAME" --kubeconfig "$KC" --wait 60s
# containerd can still be restarting right after the node reports Ready: retry the image load.
for _ in 1 2 3 4 5; do kind load docker-image "orbital-orchestrator-server:$TAG" --name "$NAME" && break; sleep 5; done
kc create namespace "$NS" >/dev/null
kc create namespace "$WATCH" >/dev/null
IMG=(--set image.repository=orbital-orchestrator-server --set-string image.tag="$TAG" --set namespace.watch="$WATCH")
SA_REM="system:serviceaccount:$NS:orbital-remediation"
SA_ORBIT="system:serviceaccount:$NS:orbit-workloads"

# 2. R2: install the PRE-opt-in chart (executor on), then upgrade to the working-tree chart with the
# same values and no --reuse-values (what upgrade.sh does).
TMP=$(mktemp -d)
mkdir -p "$TMP/base"
git archive "$BASE_REF" charts/orbital | tar -x -C "$TMP/base"
h install orbital "$TMP/base/charts/orbital" -n "$NS" -f "$V" "${IMG[@]}" >/dev/null
k wait --for=condition=Available deploy/remediation-executor --timeout=180s >/dev/null
echo "ok: R2-base-chart-$BASE_REF-executor-available"
eq "$(can_i delete rolebindings -n "$WATCH" --as="$SA_REM")" yes R2-base-executor-can-delete-rolebindings
contains "$(k get rolebinding -n "$WATCH" -o jsonpath='{.items[*].subjects[*].name}' 2>&1 || true)" orbital-remediation R2-base-rolebinding-names-the-executor

notes=$(h upgrade orbital charts/orbital -n "$NS" -f "$V" "${IMG[@]}")
contains "$notes" 'remediation-executor was removed' R2-notes-notice
contains "$notes" 'Remediation: off (read-only install)' R2-notes-read-only
fails R2-executor-deployment-gone k get deploy remediation-executor
fails R2-executor-serviceaccount-gone k get serviceaccount orbital-remediation
fails R2-cluster-binding-gone kc get clusterrolebinding orbital-orbital-remediation-cluster
fails R2-cluster-role-gone kc get clusterrole orbital-orbital-remediation-cluster
fails R2-executor-service-gone k get service orbital-remediation-internal
eq "$(can_i delete rolebindings -n "$WATCH" --as="$SA_REM")" no R2-executor-cannot-delete-rolebindings
eq "$(can_i delete clusterrolebindings --as="$SA_REM")" no R2-executor-cannot-delete-clusterrolebindings
lacks "$(k get rolebinding -n "$WATCH" -o jsonpath='{.items[*].subjects[*].name}' 2>&1 || true)" orbital-remediation R5-no-rolebinding-names-the-executor
k wait --for=condition=Available deploy/orchestrator --timeout=180s >/dev/null
echo "ok: R2-orchestrator-available-after-upgrade"

# 3. R1: no write verb for the orbit ServiceAccount in the watch namespace (the three self-review
# resources every authenticated identity may create are the only allowed rows).
rows=$(kc auth can-i --list -n "$WATCH" --as="$SA_ORBIT" 2>/dev/null || true)
[ -n "$rows" ] || { echo "FAIL R1: can-i --list returned nothing"; exit 1; }
offenders=$(awk 'NR>1 {
  res=$1; v=$0; sub(/.*\[/, "", v); sub(/\].*/, "", v)
  if (v ~ /(^| )(create|update|patch|delete|deletecollection|escalate|bind|impersonate|\*)( |$)/ \
      && res !~ /^(selfsubjectreviews|selfsubjectaccessreviews|selfsubjectrulesreviews)(\.authentication\.k8s\.io|\.authorization\.k8s\.io)?$/) print $0
}' <<<"$rows")
if [ -n "$offenders" ]; then echo "FAIL R1: write verbs granted to orbit-workloads:"; echo "$offenders"; exit 1; fi
echo "ok: R1-orbit-workloads-has-no-write-verb ($(wc -l <<<"$rows" | tr -d ' ') rows checked)"
eq "$(can_i delete rolebindings -n "$WATCH" --as="$SA_ORBIT")" no R1-orbit-cannot-delete-rolebindings

# 4. R3: explicit opt-in restores the executor and its RBAC; scoping drops the cluster-wide delete.
h upgrade orbital charts/orbital -n "$NS" -f "$V" "${IMG[@]}" --set remediation.enabled=true >/dev/null
k wait --for=condition=Available deploy/remediation-executor --timeout=180s >/dev/null
echo "ok: R3-executor-available-again"
eq "$(can_i delete clusterrolebindings --as="$SA_REM")" yes R3-cluster-delete-restored
eq "$(can_i delete rolebindings -n "$WATCH" --as="$SA_REM")" yes R3-rolebinding-delete-restored
eq "$(can_i delete rolebindings -n "$WATCH" --as="$SA_ORBIT")" no R3-orbit-still-read-only

h upgrade orbital charts/orbital -n "$NS" -f "$V" "${IMG[@]}" --set remediation.enabled=true --set remediation.rbac.clusterRoleBindings=false >/dev/null
eq "$(can_i delete clusterrolebindings --as="$SA_REM")" no R3-scoped-cluster-delete-removed
eq "$(can_i delete rolebindings -n "$WATCH" --as="$SA_REM")" yes R3-scoped-rolebinding-delete-kept

echo "check-remediation-toggle-kind: all scenarios passed"
