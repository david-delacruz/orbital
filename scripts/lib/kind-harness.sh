#!/usr/bin/env bash
# Shared kind safety harness, lifted from scripts/check-scope-kind.sh (the existing check-*-kind.sh scripts keep
# their own copy and are not migrated). Source it from a lane script; it defines functions only and changes no
# shell option, so the caller keeps its own `set -euo pipefail` / `set +x`.
#
#   . scripts/lib/kind-harness.sh
#   NAME=orbital-foo-check NS=orbital CNI=calico WORKERS=2     # CTX defaults to kind-$NAME
#   kh_init                 # refuse a pre-existing cluster, record the user's kubeconfig, make the temp one (mode 600)
#   trap cleanup EXIT       # the lane's own trap, which calls kh_cleanup (see "Cleanup" below)
#   kh_create_cluster       # kind create on the temp kubeconfig, then the CNI, then wait for Ready nodes
#
# Variables (set before kh_init): NAME (cluster name), CTX (default kind-$NAME), NS (default orbital),
# CNI (kindnet|calico|cilium, default kindnet), WORKERS (0 = single node; N adds N `role: worker` nodes).
# Variables the library owns: KC (the temp kubeconfig), CFG, CALICO_FILE, CILIUM_FILE, PREV_CTX, PREV_SUM, USER_KC, CTX_CHANGED.
#
# Safety: the cluster lives in its OWN kubeconfig file (kind create/delete --kubeconfig), so the user's
# ~/.kube/config and current-context are never written. Every kubectl/helm call (kc, k, h) passes explicit
# --kubeconfig and --context.
#
# Cleanup: the caller's EXIT trap should keep the real stdout/stderr (bash 3.2 runs the trap with the failing
# command's redirection still active), so the lane does `exec 3>&1 4>&2` at the top and its trap does:
#   status=$?; trap - EXIT; set +e; exec >&3 2>&4
#   [ "$status" -ne 0 ] && <its own diagnose>
#   kh_cleanup || [ "$status" -ne 0 ] || status=1
#   exit "$status"
# kh_cleanup never exits: it returns non-zero when the user's kubeconfig (current-context or sha256) changed or the
# cluster survived the delete. A lane that creates its own temp files removes them in its trap.

# SC2034: the variables this library sets are read by the sourcing lane. SC1091: verified-download.sh sits next to
# this file and is shellchecked on its own (plain `shellcheck` does not follow sources).
# shellcheck disable=SC2034,SC1091
KH_LIB_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$KH_LIB_DIR/verified-download.sh"

# Calico is applied from an exact upstream commit (v3.29.3 = projectcalico/calico b5d7d74c, resolved with git ls-remote)
# and only when the downloaded manifest matches this sha256; a mismatch aborts before anything is applied. To move to
# another release, change all three together.
CALICO_VERSION=v3.29.3
CALICO_COMMIT=b5d7d74c111d943251b61827ea88d9e5518f823b
CALICO_SHA256=9a575859428b822a224dedafc4238555b6b0f910f2abf12983f20f871860914e
# Cilium is installed from its Helm chart (no cilium CLI needed). Pinned on 2026-10-14 to the newest release listed in
# https://helm.cilium.io/index.yaml (1.20.2); the .tgz is downloaded and kept only when its sha256 matches (the same
# digest the index lists for it), then installed from the local file so no Helm repo state is involved. To move to
# another release, change CILIUM_CHART_VERSION and CILIUM_CHART_SHA256 together (the digest is on the version's
# `digest:` line in index.yaml).
CILIUM_CHART_VERSION=1.20.2
CILIUM_CHART_SHA256=b2afd87b7f75f875f92a14559f14f59b7babbb479d968e3fd625a20bf30ec20e
CILIUM_CHART_URL=https://helm.cilium.io/cilium-$CILIUM_CHART_VERSION.tgz

CTX_CHANGED=0
CFG=""
CALICO_FILE=""
CILIUM_FILE=""
KC=""

kc() { kubectl --kubeconfig "$KC" --context "$CTX" "$@"; }
k() { kubectl --kubeconfig "$KC" --context "$CTX" -n "$NS" "$@"; }
h() { helm --kubeconfig "$KC" --kube-context "$CTX" "$@"; }

contains() { grep -qF -- "$2" <<<"$1" || { echo "FAIL $3: output does not contain '$2'"; exit 1; }; echo "ok: $3"; }
lacks() { if grep -qF -- "$2" <<<"$1"; then echo "FAIL $3: output contains '$2'"; exit 1; fi; echo "ok: $3"; }
eq() { [ "$1" = "$2" ] || { echo "FAIL $3: got '$1' want '$2'"; exit 1; }; echo "ok: $3"; }

# until_ok <seconds> <description> <command...>: poll a command until it succeeds (every KH_POLL_SECS, default 3)
until_ok() {
  local secs=$1 label=$2 step=${KH_POLL_SECS:-3}
  shift 2
  local i=0
  while [ "$i" -lt "$secs" ]; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep "$step"
    i=$((i + step))
  done
  echo "timeout $label: not true within ${secs}s"
  return 1
}

# kh_init: validate the inputs, refuse a pre-existing cluster, record the user's kubeconfig state, create the temp one.
kh_init() {
  : "${NAME:?kh_init: NAME is required}"
  CTX=${CTX:-kind-$NAME}
  NS=${NS:-orbital}
  CNI=${CNI:-kindnet}
  WORKERS=${WORKERS:-0}
  case "$CNI" in kindnet | calico | cilium) ;; *) echo "usage: CNI must be kindnet|calico|cilium (got '$CNI')" >&2; return 2 ;; esac
  case "$WORKERS" in "" | *[!0-9]*) echo "kh_init: WORKERS must be a non-negative integer (got '$WORKERS')" >&2; return 2 ;; esac
  if kind get clusters 2>/dev/null | grep -qx "$NAME"; then
    echo "cluster $NAME already exists; delete it first"
    return 1
  fi
  # The user's own kubeconfig is only READ (current-context + checksum) before and after.
  USER_KC=${KUBECONFIG:-$HOME/.kube/config}
  PREV_CTX=$(kubectl config current-context 2>/dev/null || true)
  PREV_SUM=$(shasum -a 256 "$USER_KC" 2>/dev/null | cut -d' ' -f1 || true)
  echo "kubectl current-context before: ${PREV_CTX:-<none>}"
  KC=$(mktemp)
  chmod 600 "$KC"
}

# kh_write_config: the kind cluster config for CNI + WORKERS on stdout.
kh_write_config() {
  local i=0
  echo 'kind: Cluster'
  echo 'apiVersion: kind.x-k8s.io/v1alpha4'
  case "$CNI" in
    calico) echo 'networking: { disableDefaultCNI: true, podSubnet: 192.168.0.0/16 }' ;;
    cilium) echo 'networking: { disableDefaultCNI: true }' ;;
  esac
  if [ "$WORKERS" -gt 0 ]; then
    echo 'nodes:'
    echo '  - role: control-plane'
    while [ "$i" -lt "$WORKERS" ]; do
      echo '  - role: worker'
      i=$((i + 1))
    done
  fi
}

kh_install_calico() {
  local url="https://raw.githubusercontent.com/projectcalico/calico/$CALICO_COMMIT/manifests/calico.yaml"
  CALICO_FILE=$(mktemp)
  fetch_verified "$url" "$CALICO_SHA256" "$CALICO_FILE"
  kc apply -f "$CALICO_FILE" >/dev/null
  kc -n kube-system rollout status ds/calico-node --timeout=300s
  echo "calico version: $CALICO_VERSION (commit $CALICO_COMMIT, manifest sha256 verified)"
}

kh_install_cilium() {
  CILIUM_FILE=$(mktemp)
  fetch_verified "$CILIUM_CHART_URL" "$CILIUM_CHART_SHA256" "$CILIUM_FILE"
  h upgrade --install cilium "$CILIUM_FILE" \
    -n kube-system --set image.pullPolicy=IfNotPresent --set ipam.mode=kubernetes --set operator.replicas=1 --wait --timeout 8m
  echo "cilium chart version: $CILIUM_CHART_VERSION (sha256 verified)"
}

# kh_create_cluster: create the cluster on the temp kubeconfig, install the CNI, wait for every node to be Ready.
kh_create_cluster() {
  if [ "$CNI" = "kindnet" ] && [ "$WORKERS" -eq 0 ]; then
    kind create cluster --name "$NAME" --kubeconfig "$KC" --wait 60s
    return 0
  fi
  CFG=$(mktemp)
  kh_write_config > "$CFG"
  kind create cluster --name "$NAME" --kubeconfig "$KC" --config "$CFG"
  case "$CNI" in
    calico) kh_install_calico ;;
    cilium) kh_install_cilium ;;
  esac
  kc wait --for=condition=Ready nodes --all --timeout=300s >/dev/null
}

# kh_cleanup: delete the cluster and the library's temp files, then verify the user's kubeconfig is untouched and the
# cluster is gone. Returns non-zero (never exits) on a changed kubeconfig or a surviving cluster.
kh_cleanup() {
  local after after_sum rc=0
  kind delete cluster --name "$NAME" --kubeconfig "$KC" >/dev/null 2>&1 || true
  rm -f "$KC"
  if [ -n "$CFG" ]; then rm -f "$CFG"; fi
  if [ -n "$CALICO_FILE" ]; then rm -f "$CALICO_FILE"; fi
  if [ -n "$CILIUM_FILE" ]; then rm -f "$CILIUM_FILE"; fi
  after=$(kubectl config current-context 2>/dev/null || true)
  after_sum=$(shasum -a 256 "$USER_KC" 2>/dev/null | cut -d' ' -f1 || true)
  if [ "$after" != "$PREV_CTX" ] || [ "$after_sum" != "$PREV_SUM" ]; then
    echo "FAIL: user kubeconfig changed (context before '$PREV_CTX', after '$after'; checksum equal: $([ "$after_sum" = "$PREV_SUM" ] && echo yes || echo no))"
    CTX_CHANGED=1
    rc=1
  else
    echo "kubectl current-context after: ${after:-<none>} (unchanged; kubeconfig checksum unchanged)"
  fi
  if kind get clusters 2>/dev/null | grep -qx "$NAME"; then
    echo "FAIL: cluster $NAME still exists after delete"
    CTX_CHANGED=1
    rc=1
  else
    echo "cluster $NAME deleted"
  fi
  return "$rc"
}
