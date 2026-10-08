#!/usr/bin/env bash
set -euo pipefail

# Mirrors phase-network-orbit-exit-gate.sh's structure. Like that phase, this one does not need
# a periodicity proof (Phase 4's own exit gate already proved the scheduler's periodicity) — it
# only needs to prove the 2 new identity-orbit investigations produce real verdicts, so all 8
# incidents (the 6 existing + the 2 new identity ones) CAN be planted before `helm install`.
# Automated cluster teardown lives in the vitest spec's `afterAll`, NOT here — same rationale as
# phase-network-orbit-exit-gate.sh's own comment (this script only sets up the cluster and exits
# before the spec runs; a trap here would tear the cluster down before any test executed against
# it). Set ORBITAL_EXIT_GATE_KEEP_CLUSTER=1 (read by the spec) to skip automatic teardown.
kind get clusters | grep -q '^orbital$' || kind create cluster --name orbital

kubectl config use-context kind-orbital

docker build -t orbital-orchestrator-server:0.1.0 -f Dockerfile .
docker build -t orbital-evals-stub:0.1.0 -f evals/Dockerfile .
kind load docker-image orbital-orchestrator-server:0.1.0 --name orbital
kind load docker-image orbital-evals-stub:0.1.0 --name orbital

kubectl apply -f evals/src/fixtures/namespace.yaml

kubectl apply -f evals/src/incidents/crash-loop-new-image.yaml \
  -f evals/src/incidents/privileged-pod-appeared.yaml \
  -f evals/src/incidents/unusual-egress.yaml \
  -f evals/src/incidents/cluster-admin-sa.yaml \
  -f evals/src/incidents/unrestricted-egress-networkpolicy.yaml \
  -f evals/src/incidents/externally-exposed-service.yaml \
  -f evals/src/incidents/excessive-permission-binding.yaml \
  -f evals/src/incidents/cross-namespace-role-binding.yaml \
  -f evals/src/incidents/model-stubs.yaml
kubectl wait --for=condition=Available deployment/local-triage-stub -n orbital-evals --timeout=60s
kubectl wait --for=condition=Available deployment/byo-verdict-stub -n orbital-evals --timeout=60s

kubectl create namespace orbital --dry-run=client -o yaml | kubectl apply -f -

# A generated values file (not inline --set) avoids Helm's dotted-map-key escaping rules
# entirely (namespaceSelector's own key, "kubernetes.io/metadata.name", itself contains a
# literal dot) — same convention as phase-network-orbit-exit-gate.sh.
cat > /tmp/orbital-exit-gate-values.yaml <<'EOF'
namespace:
  watch: orbital-evals
orchestrator:
  scheduleIntervalMs: 15000
models:
  local:
    baseUrl: http://local-triage-stub.orbital-evals.svc.cluster.local
    networkPolicy:
      podSelector: { app: local-triage-stub }
      namespaceSelector: { kubernetes.io/metadata.name: orbital-evals }
  byo:
    baseUrl: http://byo-verdict-stub.orbital-evals.svc.cluster.local
    networkPolicy:
      podSelector: { app: byo-verdict-stub }
      namespaceSelector: { kubernetes.io/metadata.name: orbital-evals }
EOF
helm upgrade --install orbital charts/orbital -n orbital -f /tmp/orbital-exit-gate-values.yaml \
  --set image.repository=orbital-orchestrator-server --set-string image.tag=0.1.0

kubectl wait --for=condition=Available deployment/orchestrator -n orbital --timeout=120s
