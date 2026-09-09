#!/usr/bin/env bash
set -euo pipefail

kind get clusters | grep -q '^orbital$' || kind create cluster --name orbital
# `kind create cluster` already merges this cluster's kubeconfig into the default
# ~/.kube/config and sets it as current-context (same as Phase 2/3's own exit gates, which
# never set KUBECONFIG explicitly either) — no separate `kind get kubeconfig-path` step
# needed (that subcommand doesn't exist in modern `kind` releases).
kubectl config use-context kind-orbital

docker build -t orbital-orchestrator-server:0.1.0 -f Dockerfile .
docker build -t orbital-evals-stub:0.1.0 -f evals/Dockerfile .
kind load docker-image orbital-orchestrator-server:0.1.0 --name orbital
kind load docker-image orbital-evals-stub:0.1.0 --name orbital

kubectl apply -f evals/src/fixtures/namespace.yaml
kubectl apply -f evals/src/incidents/
kubectl apply -f evals/src/incidents/model-stubs.yaml
kubectl wait --for=condition=Available deployment/local-triage-stub -n orbital-evals --timeout=60s
kubectl wait --for=condition=Available deployment/byo-verdict-stub -n orbital-evals --timeout=60s

kubectl create namespace orbital --dry-run=client -o yaml | kubectl apply -f -

# A generated values file (not inline --set) avoids Helm's dotted-map-key escaping rules
# entirely (namespaceSelector's own key, "kubernetes.io/metadata.name", itself contains a
# literal dot, which --set would otherwise need fragile backslash-escaping for).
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
helm upgrade --install orbital charts/orbital -n orbital -f /tmp/orbital-exit-gate-values.yaml

kubectl wait --for=condition=Available deployment/orchestrator -n orbital --timeout=120s
