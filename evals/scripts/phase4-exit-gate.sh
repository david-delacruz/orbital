#!/usr/bin/env bash
set -euo pipefail

# Automated cluster teardown (REM-FIX P4.11, user-approved convention change from Phase 2/3's
# manual-teardown convention) lives in the vitest spec's `afterAll`, NOT here. This script only
# ever sets up the cluster and exits before any test runs (`bash phase4-exit-gate.sh && vitest
# run ...` is two separate processes); a trap on THIS script's EXIT would tear the cluster down
# immediately after setup, before the exit-gate spec ever got to run against it. The spec is the
# last process in the exit-gate invocation, so it is the correct place for the teardown trap.
# Set ORBITAL_EXIT_GATE_KEEP_CLUSTER=1 (read by the spec) to skip automatic teardown and inspect
# the cluster after a failure.
kind get clusters | grep -q '^orbital$' || kind create cluster --name orbital
# `kind create cluster` already merges this cluster's kubeconfig into the default
# ~/.kube/config and sets it as current-context (same as Phase 2/3's own exit gates, which
# never set KUBECONFIG explicitly either) — no separate `kind get kubeconfig-path` step
# needed (that subcommand doesn't exist in modern `kind` releases).
kubectl config use-context kind-orbital

if [ "${ORBITAL_SKIP_IMAGE_BUILD:-0}" != 1 ]; then
  docker build -t "${ORBITAL_IMAGE_REPO:-orbital-orchestrator-server}:${ORBITAL_IMAGE_TAG:-0.1.0}" -f Dockerfile .
fi
docker build -t orbital-evals-stub:0.1.0 -f evals/Dockerfile .
kind load docker-image "${ORBITAL_IMAGE_REPO:-orbital-orchestrator-server}:${ORBITAL_IMAGE_TAG:-0.1.0}" --name orbital
kind load docker-image orbital-evals-stub:0.1.0 --name orbital

kubectl apply -f evals/src/fixtures/namespace.yaml

# `crash-loop-new-image.yaml` is deliberately NOT applied here (REM-FIX P4.11, CRITICAL finding).
# `packages/orchestrator/src/main.ts` fires an immediate `await triggerRun(runConfig)` BEFORE
# `startScheduler(intervalMs, runConfig)` (a deliberate P4.5 fix for a different race). If the
# crash-loop incident already existed at helm-install time, the orchestrator's one-time immediate
# startup run would find it, and the exit-gate spec would pass without the periodic `setInterval`
# loop ever firing even once — proving nothing about periodicity. The other 3 incidents + the
# model stubs ARE planted now: the verdicts they produce from the immediate run are the exit-gate
# spec's positive signal that the immediate run has actually completed, before the spec itself
# plants `crash-loop-new-image.yaml` and waits up to one scheduling interval for the NEXT tick to
# discover it.
kubectl apply -f evals/src/incidents/cluster-admin-sa.yaml \
  -f evals/src/incidents/privileged-pod-appeared.yaml \
  -f evals/src/incidents/unusual-egress.yaml \
  -f evals/src/incidents/model-stubs.yaml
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
helm upgrade --install orbital "${ORBITAL_CHART:-charts/orbital}" -n orbital -f /tmp/orbital-exit-gate-values.yaml \
  --set image.repository="${ORBITAL_IMAGE_REPO:-orbital-orchestrator-server}" --set-string image.tag="${ORBITAL_IMAGE_TAG:-0.1.0}"

# The orchestrator's readiness probe starts after 90 s and runs every 30 s (chart deployment.yaml), and the
# evidence-log volume (persistent by default) must be provisioned first, so Available takes about 120 s at best.
kubectl wait --for=condition=Available deployment/orchestrator -n orbital --timeout=300s
