#!/usr/bin/env bash
# Offline proof for docs/managed-cloud-checklist.md (plan P3, T3.4): the EKS, GKE and AKS example values render, carry
# the settings the checklist names, and validate with kubeconform -strict against every Kubernetes version the checklist
# lists. No cluster, no cloud account: this proves the chart + values are well-formed, NOT that the cloud behaves as
# the checklist's vendor-doc rows say (those rows are labelled "unverified" there).
#   bash scripts/check-managed-cloud-render.sh
set -euo pipefail
cd "$(dirname "$0")/.."

CHART=charts/orbital
FIXTURES=scripts/fixtures/managed-cloud-values
DOC=docs/managed-cloud-checklist.md
# Kubernetes versions validated with kubeconform. The checklist must list each of them (asserted below), so the doc and
# this script cannot drift apart. Schemas come from yannh/kubernetes-json-schema (kubeconform's default location).
K8S_VERSIONS="1.30.0 1.32.0 1.34.0"

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

fail() { echo "FAIL: $1"; exit 1; }
# yq over the rendered multi-document stream
yqr() { yq ea -o=json -I=0 "$1" "$T/$2.yaml"; }
eqj() { [ "$1" = "$2" ] || fail "$3: got $1 want $2"; echo "ok: $3"; }

command -v kubeconform >/dev/null 2>&1 || fail "kubeconform is not installed (CI installs v0.8.0)"
command -v yq >/dev/null 2>&1 || fail "yq is not installed"
[ -f "$DOC" ] || fail "$DOC is missing"
for v in $K8S_VERSIONS; do
  grep -qF -- "$v" "$DOC" || fail "$DOC does not list Kubernetes $v (keep K8S_VERSIONS and the checklist in step)"
done
echo "ok: checklist lists every validated Kubernetes version ($K8S_VERSIONS)"

# cloud | storageClassName | arch | API-server cidr in the values (documentation range, ADR 0012 D5 accepts a /32)
for row in "eks:gp3:arm64:192.0.2.10/32" "gke:standard-rwo:amd64:198.51.100.10/32" "aks:managed-csi:amd64:203.0.113.10/32"; do
  IFS=: read -r cloud sc arch cidr <<<"$row"
  f=$FIXTURES/$cloud.yaml
  [ -f "$f" ] || fail "$f is missing"
  helm template orbital "$CHART" -n orbital -f "$f" > "$T/$cloud.yaml" || fail "$cloud: helm template failed"
  echo "ok: $cloud renders"

  eqj "$(yqr 'select(.kind == "PersistentVolumeClaim") | .spec.storageClassName' "$cloud")" "\"$sc\"" "$cloud: evidence-log storageClassName"
  eqj "$(yqr 'select(.kind == "Deployment" and .metadata.name == "orchestrator") | .spec.template.spec.nodeSelector."kubernetes.io/arch"' "$cloud")" "\"$arch\"" "$cloud: orchestrator pinned to $arch nodes"
  cidrs=$(yqr 'select(.kind == "NetworkPolicy" and .metadata.name == "orbital-orchestrator-egress") | [.spec.egress[].to[]?.ipBlock.cidr] | map(select(. == "'"$cidr"'")) | length' "$cloud")
  [ "$cidrs" -ge 1 ] || fail "$cloud: NetworkPolicy has no egress rule for $cidr"
  echo "ok: $cloud: API-server egress rule for $cidr"
  eqj "$(yqr 'select(.kind == "Deployment" and .metadata.name == "orchestrator") | .spec.template.spec.securityContext.seccompProfile.type' "$cloud")" '"RuntimeDefault"' "$cloud: pod seccomp RuntimeDefault (Pod Security restricted)"
  eqj "$(yqr 'select(.kind == "Deployment" and .metadata.name == "orchestrator") | [.spec.template.spec.containers[].securityContext.runAsNonRoot] | unique' "$cloud")" '[true]' "$cloud: containers runAsNonRoot (Pod Security restricted)"

  for v in $K8S_VERSIONS; do
    kubeconform -strict -summary -kubernetes-version "$v" < "$T/$cloud.yaml" > "$T/kc.out" 2>&1 || { cat "$T/kc.out"; fail "$cloud: kubeconform -strict failed for Kubernetes $v"; }
    echo "ok: $cloud: kubeconform -strict Kubernetes $v ($(tail -1 "$T/kc.out"))"
  done
done

# GKE Dataplane V2 and AKS Azure CNI powered by Cilium are Cilium-based: with the CRD present the chart renders the
# CiliumNetworkPolicy by itself (ADR 0012); offline it is forced on. kubeconform has no schema for the CRD, so skip that kind.
for cloud in gke aks; do
  helm template orbital "$CHART" -n orbital -f "$FIXTURES/$cloud.yaml" --api-versions cilium.io/v2 > "$T/$cloud-cilium.yaml" || fail "$cloud: helm template with cilium.io/v2 failed"
  eqj "$(yqr 'select(.kind == "CiliumNetworkPolicy") | .spec.egress[0].toEntities' "$cloud-cilium")" '["kube-apiserver"]' "$cloud: CiliumNetworkPolicy rendered when cilium.io/v2 is served"
  kubeconform -strict -summary -skip CiliumNetworkPolicy -kubernetes-version 1.34.0 < "$T/$cloud-cilium.yaml" > "$T/kc.out" 2>&1 || { cat "$T/kc.out"; fail "$cloud: kubeconform failed with the CiliumNetworkPolicy"; }
  echo "ok: $cloud: kubeconform -strict with CiliumNetworkPolicy skipped ($(tail -1 "$T/kc.out"))"
done

eqj "$(yqr 'select(.kind == "Deployment" and .metadata.name == "orchestrator") | .spec.template.spec.tolerations[0].key' gke)" '"dedicated"' "gke: toleration for a tainted pool"

echo "check-managed-cloud-render: all checks passed"
