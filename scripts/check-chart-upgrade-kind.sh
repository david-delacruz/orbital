#!/usr/bin/env bash
# Live proof on a throwaway kind cluster: helm upgrade preserves model keys and honours existingSecret.
# Uses ONLY the throwaway context kind-$NAME (explicit on every call; default NAME=orbital-fix-check,
# override with ORBITAL_KIND_CLUSTER); deletes the cluster on exit and restores the previous
# kubectl current-context. Every scenario check is a real assertion (eq/contains) that exits non-zero.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=${ORBITAL_KIND_CLUSTER:-orbital-fix-check}
CTX=kind-$NAME
NS=orbital
V=scripts/fixtures/chart-check-values.yaml

if kind get clusters 2>/dev/null | grep -qx "$NAME"; then
  echo "cluster $NAME already exists; delete it first"
  exit 1
fi
# `kind create/delete` rewrite kubeconfig's current-context; remember and restore the user's.
PREV_CTX=$(kubectl config current-context 2>/dev/null || true)
cleanup() {
  kind delete cluster --name "$NAME" >/dev/null 2>&1 || true
  if [ -n "$PREV_CTX" ]; then kubectl config use-context "$PREV_CTX" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
kind create cluster --name "$NAME" --wait 60s

k() { kubectl --context "$CTX" -n "$NS" "$@"; }
h() { helm --kube-context "$CTX" "$@"; }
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
