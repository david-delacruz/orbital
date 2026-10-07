#!/usr/bin/env bash
# Live proof on a throwaway kind cluster: helm upgrade preserves model keys and honours existingSecret.
#
# Safety: the cluster lives in its OWN kubeconfig file (kind create/delete --kubeconfig), so the user's
# ~/.kube/config and current-context are never written. Every kubectl/helm/kind call passes explicit
# --kubeconfig and --context. Refuses a pre-existing cluster of that name, deletes the cluster and the temp
# kubeconfig on exit, then asserts the user's current-context and kubeconfig checksum are unchanged.
# Every scenario check is a real assertion (eq/contains) that exits non-zero.
set -euo pipefail
set +x
cd "$(dirname "$0")/.."

# bash 3.2 runs the EXIT trap with the failing command's redirection still active (`k ... >/dev/null`
# would swallow the cleanup report), so keep the real stdout/stderr on fds 3/4 for the trap.
exec 3>&1 4>&2

NAME=${ORBITAL_KIND_CLUSTER:-orbital-fix-check}
CTX=kind-$NAME
NS=orbital
V=scripts/fixtures/chart-check-values.yaml
CTX_CHANGED=0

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

cleanup() {
  status=$?
  trap - EXIT
  set +e
  exec >&3 2>&4
  kind delete cluster --name "$NAME" --kubeconfig "$KC" >/dev/null 2>&1
  rm -f "$KC"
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
kind create cluster --name "$NAME" --kubeconfig "$KC" --wait 60s

k() { kubectl --kubeconfig "$KC" --context "$CTX" -n "$NS" "$@"; }
h() { helm --kubeconfig "$KC" --kube-context "$CTX" "$@"; }
key() { k get secret orbital-model-keys -o go-template="{{ index .data \"$1\" }}" | base64 -d; }
eq() { [ "$1" = "$2" ] || { echo "FAIL $3: got '$1' want '$2'"; exit 1; }; echo "ok: $3"; }
# contains <haystack> <needle> <label>: fixed-string substring assertion
contains() { grep -qF -- "$2" <<<"$1" || { echo "FAIL $3: output does not contain '$2'"; exit 1; }; echo "ok: $3"; }

notes=$(h install orbital charts/orbital -n "$NS" --create-namespace -f "$V" \
  --set-string models.byo.apiKey=real-byo-123 --set-string models.local.apiKey=real-local-456)
eq "$(key byo-api-key)" real-byo-123 install-byo
eq "$(key local-api-key)" real-local-456 install-local

# S-A1: upgrade without keys preserves them
h upgrade orbital charts/orbital -n "$NS" -f "$V" >/dev/null
eq "$(key byo-api-key)" real-byo-123 S-A1-byo-preserved
eq "$(key local-api-key)" real-local-456 S-A1-local-preserved

# S-A2: explicit key still wins
h upgrade orbital charts/orbital -n "$NS" -f "$V" --set-string models.byo.apiKey=rotated-999 >/dev/null
eq "$(key byo-api-key)" rotated-999 S-A2-byo-rotated
eq "$(key local-api-key)" real-local-456 S-A2-local-untouched

# S-A3: existingSecret switch
k create secret generic ext-byo --from-literal=api-key=ext-key-789 >/dev/null
h upgrade orbital charts/orbital -n "$NS" -f "$V" --set models.byo.existingSecret=ext-byo >/dev/null
ref=$(k get deploy orchestrator -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="ORBITAL_MODEL_BYO_API_KEY")].valueFrom.secretKeyRef.name}')
eq "$ref" ext-byo S-A3-ref
present=$(k get secret orbital-model-keys -o go-template='{{ if index .data "byo-api-key" }}present{{ else }}absent{{ end }}')
eq "$present" absent S-A3-byo-key-omitted
eq "$(key local-api-key)" real-local-456 S-A3-local-preserved

# S-A4: NOTES printed
contains "$(h get notes orbital -n "$NS")" 'port-forward svc/orbital-server' S-A4-notes
contains "$notes" 'port-forward' S-A4-install-output

echo "check-chart-upgrade-kind: all scenarios passed"
