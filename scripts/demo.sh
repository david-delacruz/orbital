#!/usr/bin/env bash
# =============================================================================
# scripts/demo.sh — One-command Orbital demo: kind cluster + 3 planted
#                    incidents + live control-room UI.
#
# Usage: ./scripts/demo.sh
# Env:   ORBITAL_DEMO_KEEP_CLUSTER=1   skip automatic teardown on exit
#
# Safety: every kind/kubectl/helm command below carries an explicit
# --name/--context/--kube-context/-n. This script never relies on a bare
# command defaulting to "whatever cluster is currently selected" — on a
# machine with other kind clusters present (e.g. a pre-existing
# "thaamiru-sandbox"), an unscoped command could otherwise target the wrong
# one. This script only ever touches its own "orbital-demo" cluster.
# =============================================================================
set -euo pipefail

CLUSTER_NAME="orbital-demo"
KUBECTX="kind-${CLUSTER_NAME}"
NAMESPACE="orbital"
EVAL_NAMESPACE="orbital-evals"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
cd "$REPO_ROOT"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; BOLD='\033[1m'; RESET='\033[0m'
step() { echo -e "\n${BLUE}▶ ${BOLD}$1${RESET}"; }
ok()   { echo -e "  ${GREEN}✓${RESET} $1"; }
warn() { echo -e "  ${YELLOW}⚠${RESET}  $1"; }
die()  { echo -e "\n${RED}✗ $1${RESET}\n" >&2; exit 1; }

START_TS=$(date +%s)
PF_PID=""

cleanup() {
  if [[ -n "$PF_PID" ]]; then kill "$PF_PID" 2>/dev/null || true; fi
  if [[ "${ORBITAL_DEMO_KEEP_CLUSTER:-0}" == "1" ]]; then
    warn "ORBITAL_DEMO_KEEP_CLUSTER=1 set — leaving cluster '${CLUSTER_NAME}' running."
    warn "Tear down later with: kind delete cluster --name ${CLUSTER_NAME}"
    return
  fi
  step "Tearing down demo cluster"
  kind delete cluster --name "${CLUSTER_NAME}" >/dev/null 2>&1 || true
  ok "Deleted kind cluster '${CLUSTER_NAME}'"
}
trap cleanup EXIT

# --- Step 1: prerequisites --------------------------------------------------
step "Checking prerequisites"
for bin in docker kind helm kubectl node pnpm; do
  command -v "$bin" >/dev/null 2>&1 || die "'$bin' not found on PATH. See README.md prerequisites."
done
docker info >/dev/null 2>&1 || die "Docker is not running. Start Docker Desktop (or your daemon) and retry."
ok "docker, kind, helm, kubectl, node, pnpm present; Docker daemon is running"

# --- Step 2: build images ----------------------------------------------------
step "Building Docker images (this can take a few minutes on a cold cache)"
docker build -t orbital-orchestrator-server:0.1.0 -f Dockerfile . \
  || die "Failed to build orbital-orchestrator-server:0.1.0 — see build output above."
docker build -t orbital-evals-stub:0.1.0 -f evals/Dockerfile . \
  || die "Failed to build orbital-evals-stub:0.1.0 — see build output above."
ok "Images built"

# --- Step 3: create the demo cluster ----------------------------------------
step "Creating kind cluster '${CLUSTER_NAME}'"
if kind get clusters 2>/dev/null | grep -qx "${CLUSTER_NAME}"; then
  warn "Cluster '${CLUSTER_NAME}' already exists — reusing it."
else
  kind create cluster --name "${CLUSTER_NAME}" || die "kind create cluster --name ${CLUSTER_NAME} failed."
fi
ok "Cluster '${CLUSTER_NAME}' ready"

step "Loading images into '${CLUSTER_NAME}'"
kind load docker-image orbital-orchestrator-server:0.1.0 --name "${CLUSTER_NAME}" \
  || die "kind load docker-image failed for orbital-orchestrator-server."
kind load docker-image orbital-evals-stub:0.1.0 --name "${CLUSTER_NAME}" \
  || die "kind load docker-image failed for orbital-evals-stub."
ok "Images loaded"

# --- Step 4: plant model stubs + 5 sample incidents -------------------------
step "Planting model stubs and 5 sample incidents"
kubectl --context "${KUBECTX}" apply -f evals/src/fixtures/namespace.yaml \
  || die "kubectl apply -f evals/src/fixtures/namespace.yaml failed."
kubectl --context "${KUBECTX}" apply \
  -f evals/src/incidents/model-stubs.yaml \
  -f evals/src/incidents/cluster-admin-sa.yaml \
  -f evals/src/incidents/privileged-pod-appeared.yaml \
  -f evals/src/incidents/unusual-egress.yaml \
  -f evals/src/incidents/unrestricted-egress-networkpolicy.yaml \
  -f evals/src/incidents/externally-exposed-service.yaml \
  || die "kubectl apply of model stubs / sample incidents failed."
kubectl --context "${KUBECTX}" wait --for=condition=Available deployment/local-triage-stub -n "${EVAL_NAMESPACE}" --timeout=90s || {
  echo "  local-triage-stub logs:"; kubectl --context "${KUBECTX}" logs -n "${EVAL_NAMESPACE}" -l app=local-triage-stub --tail=30 2>&1 | sed 's/^/    /'
  die "local-triage-stub never became Available."
}
kubectl --context "${KUBECTX}" wait --for=condition=Available deployment/byo-verdict-stub -n "${EVAL_NAMESPACE}" --timeout=90s || {
  echo "  byo-verdict-stub logs:"; kubectl --context "${KUBECTX}" logs -n "${EVAL_NAMESPACE}" -l app=byo-verdict-stub --tail=30 2>&1 | sed 's/^/    /'
  die "byo-verdict-stub never became Available."
}
ok "Model stubs healthy, 5 incidents planted in '${EVAL_NAMESPACE}'"

# --- Step 5: Helm install ----------------------------------------------------
step "Installing Orbital via Helm"
kubectl --context "${KUBECTX}" create namespace "${NAMESPACE}" --dry-run=client -o yaml | kubectl --context "${KUBECTX}" apply -f - \
  || die "kubectl apply of namespace '${NAMESPACE}' failed."
cat > /tmp/orbital-demo-values.yaml <<EOF
namespace:
  watch: ${EVAL_NAMESPACE}
models:
  local:
    baseUrl: http://local-triage-stub.${EVAL_NAMESPACE}.svc.cluster.local
    networkPolicy:
      podSelector: { app: local-triage-stub }
      namespaceSelector: { kubernetes.io/metadata.name: ${EVAL_NAMESPACE} }
  byo:
    baseUrl: http://byo-verdict-stub.${EVAL_NAMESPACE}.svc.cluster.local
    networkPolicy:
      podSelector: { app: byo-verdict-stub }
      namespaceSelector: { kubernetes.io/metadata.name: ${EVAL_NAMESPACE} }
EOF
helm --kube-context "${KUBECTX}" upgrade --install orbital charts/orbital -n "${NAMESPACE}" -f /tmp/orbital-demo-values.yaml \
  --set image.repository=orbital-orchestrator-server --set-string image.tag=0.1.0 \
  || die "helm install failed. Inspect with: kubectl --context ${KUBECTX} describe pods -n ${NAMESPACE}
    If a prior interrupted run left the release stuck in pending-install/pending-upgrade, also try:
      helm status orbital -n ${NAMESPACE}
      helm uninstall orbital -n ${NAMESPACE}"
ok "Helm release 'orbital' installed in namespace '${NAMESPACE}'"

step "Waiting for the orchestrator to become Ready"
kubectl --context "${KUBECTX}" wait --for=condition=Available deployment/orchestrator -n "${NAMESPACE}" --timeout=180s || {
  echo "  orchestrator logs:"; kubectl --context "${KUBECTX}" logs -n "${NAMESPACE}" deploy/orchestrator -c orchestrator --tail=50 2>&1 | sed 's/^/    /'
  die "orchestrator deployment never became Available."
}
ok "orchestrator is Ready"

# --- Step 6: wait for 5 verdicts ---------------------------------------------
step "Waiting for 5 verdicts"
kubectl --context "${KUBECTX}" port-forward -n "${NAMESPACE}" svc/orbital-server 18080:80 >/tmp/orbital-demo-pf.log 2>&1 &
PF_PID=$!
sleep 2

VERDICT_DEADLINE=$(( $(date +%s) + 90 ))
VERDICT_COUNT=0
while [[ $(date +%s) -lt ${VERDICT_DEADLINE} ]]; do
  VERDICTS_RESPONSE=$(curl -sf http://localhost:18080/api/verdicts 2>/dev/null) || VERDICTS_RESPONSE=""
  VERDICT_COUNT=$(printf '%s' "${VERDICTS_RESPONSE}" \
    | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{try{console.log(JSON.parse(d).length)}catch{console.log(0)}})' \
    2>/dev/null)
  VERDICT_COUNT=${VERDICT_COUNT:-0}
  [[ "${VERDICT_COUNT}" -ge 5 ]] && break
  sleep 3
done
if [[ "${VERDICT_COUNT}" -lt 5 ]]; then
  echo "  orchestrator logs:"; kubectl --context "${KUBECTX}" logs -n "${NAMESPACE}" deploy/orchestrator -c orchestrator --tail=50 2>&1 | sed 's/^/    /'
  die "Timed out waiting for 5 verdicts (saw ${VERDICT_COUNT})."
fi
ok "${VERDICT_COUNT} verdicts found"

# --- Step 7: open the UI ------------------------------------------------------
step "Opening the control room UI"
DASHBOARD_URL="http://localhost:18080"
if command -v open >/dev/null 2>&1; then open "${DASHBOARD_URL}"
elif command -v xdg-open >/dev/null 2>&1; then xdg-open "${DASHBOARD_URL}" &
else warn "Open ${DASHBOARD_URL} manually in your browser."
fi
ok "Dashboard: ${DASHBOARD_URL}"

# --- Step 8: summary ----------------------------------------------------------
END_TS=$(date +%s)
ELAPSED=$(( END_TS - START_TS ))
echo ""
echo -e "${BOLD}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
echo -e "${BOLD}  Orbital demo ready${RESET}"
echo -e "${BOLD}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
echo -e "  Dashboard : ${BOLD}${DASHBOARD_URL}${RESET}"
echo -e "  Verdicts  : ${VERDICT_COUNT}"
echo -e "  Elapsed   : ${ELAPSED}s ($(( ELAPSED / 60 ))m $(( ELAPSED % 60 ))s)"
if [[ ${ELAPSED} -le 600 ]]; then
  echo -e "  ${GREEN}${BOLD}✓ Under the 10-minute accept-line budget.${RESET}"
else
  echo -e "  ${YELLOW}${BOLD}⚠ Over the 10-minute budget — see docs/install-guide.md for the manual path.${RESET}"
fi
echo ""
echo -e "  Press Ctrl+C to tear this demo down (or it tears down automatically on exit)."
echo -e "  Set ORBITAL_DEMO_KEEP_CLUSTER=1 beforehand to keep the cluster running instead."
echo ""

wait "${PF_PID}" 2>/dev/null || true
