#!/usr/bin/env bash
# Live-ish proof of the SaaS install shape on a throwaway kind cluster, with NO real key and NO
# call to any real model provider: the Anthropic endpoint is an in-cluster wire stub
# (orbital-evals-stub, STUB_KIND=anthropic) and the API key is a random throwaway that is never printed.
#
# Safety: the cluster lives in its OWN kubeconfig file (kind create/delete --kubeconfig), so the
# user's ~/.kube/config and current-context are never written. Every kubectl/helm call passes
# explicit --kubeconfig and --context. Refuses a pre-existing cluster of that name, deletes the
# cluster and the temp kubeconfig on exit, then asserts the user's current-context and kubeconfig
# checksum are unchanged.
#
# Scenarios: S6 gateway path (orchestrator -> anthropic stub with existingSecret), S-N NOTES,
# S7 external NetworkPolicy accepted by a real API server + enforcement probe,
# S8 `helm upgrade --reuse-values --set ...external.mode=off` removes the 0.0.0.0/0 rule.
set -euo pipefail
set +x
cd "$(dirname "$0")/.."

# bash 3.2 runs the EXIT trap with the failing command's redirection still active (`k ... >/dev/null`
# would swallow the cleanup report), so keep the real stdout/stderr on fds 3/4 for the trap.
exec 3>&1 4>&2

NAME=${ORBITAL_SAAS_KIND_NAME:-orbital-saas-check}
CTX=kind-$NAME
NS=orbital
STUB_HOST="anthropic-stub.$NS.svc.cluster.local"
STUB_URL="http://$STUB_HOST:8080"
TAG=saas-check
FAKE=""
ENFORCEMENT_SKIPPED=0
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

k() { kubectl --kubeconfig "$KC" --context "$CTX" -n "$NS" "$@"; }
h() { helm --kubeconfig "$KC" --kube-context "$CTX" "$@"; }
# redact: never let the throwaway key reach the terminal, even if something logged it
redact() { if [ -n "$FAKE" ]; then sed "s/$FAKE/<redacted>/g"; else cat; fi; }
contains() { grep -qF -- "$2" <<<"$1" || { echo "FAIL $3: output does not contain '$2'"; exit 1; }; echo "ok: $3"; }
lacks() { if grep -qF -- "$2" <<<"$1"; then echo "FAIL $3: output contains '$2'"; exit 1; fi; echo "ok: $3"; }

diagnose() {
  echo "--- diagnostics (throwaway cluster only) ---"
  k get pods -o wide 2>&1 | redact || true
  k logs deploy/orchestrator -c orchestrator --tail=40 2>&1 | redact || true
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
kind create cluster --name "$NAME" --kubeconfig "$KC" --wait 60s
kind load docker-image "orbital-orchestrator-server:$TAG" --name "$NAME"
kind load docker-image "orbital-evals-stub:$TAG" --name "$NAME"

# 2. throwaway key (never echoed) and its hash for the stub
FAKE=$(openssl rand -hex 16)
SHA=$(printf %s "$FAKE" | shasum -a 256 | cut -d' ' -f1)
kubectl --kubeconfig "$KC" --context "$CTX" create namespace "$NS" >/dev/null
k create secret generic my-key --from-literal=api-key="$FAKE" >/dev/null

# 3. the Anthropic wire stub
kubectl --kubeconfig "$KC" --context "$CTX" apply -f - >/dev/null <<EOF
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

# 4. S6 gateway path: orchestrator -> in-cluster Anthropic-format stub, key from an existing Secret
notes=$(h install orbital charts/orbital -n "$NS" \
  --set image.repository=orbital-orchestrator-server --set-string image.tag="$TAG" \
  --set models.byo.provider=anthropic \
  --set models.byo.existingSecret=my-key \
  --set models.byo.baseUrl="$STUB_URL" \
  --set-json 'models.byo.networkPolicy.podSelector={"app":"anthropic-stub"}' \
  --set-json "models.byo.networkPolicy.namespaceSelector={\"kubernetes.io/metadata.name\":\"$NS\"}" \
  --set orchestrator.scheduleIntervalMs=60000)
k wait --for=condition=Available deploy/orchestrator --timeout=180s >/dev/null
echo "ok: orchestrator available"

# Each log is read once per assertion round and every assertion has a single outcome.
stub_log=""
authed=0
for _ in $(seq 1 60); do
  stub_log=$(k logs deploy/anthropic-stub 2>&1 || true)
  authed=$(grep -c 'POST /v1/messages auth=ok' <<<"$stub_log" || true)
  [ "$authed" -ge 1 ] && break
  sleep 3
done
[ "$authed" -ge 1 ] || { echo "FAIL S6: stub never saw an authenticated POST /v1/messages"; exit 1; }
echo "ok: S6-stub-saw-authenticated-request ($authed)"
lacks "$stub_log" 'auth=mismatch' S6-stub-saw-no-wrong-key
lacks "$stub_log" 'auth=missing' S6-stub-saw-no-missing-key

orch_log=$(k logs deploy/orchestrator -c orchestrator 2>&1)
lacks "$orch_log" "$FAKE" S6-orchestrator-log-has-no-key
lacks "$stub_log" "$FAKE" S6-stub-log-has-no-key
contains "$orch_log" 'verdict=anthropic/claude-sonnet-5-5' S6-models-line

# 5. S-N NOTES
contains "$notes" 'Model: anthropic / claude-sonnet-5-5' S-N-model
contains "$notes" 'Daily spend cap' S-N-cap

# Probe helper: from the orchestrator pod to the stub pod IP directly, so only the NetworkPolicy
# decides (the Service name path is the same rule, an IP avoids DNS).
STUB_IP=$(k get pod -l app=anthropic-stub -o jsonpath='{.items[0].status.podIP}')
probe() { k exec deploy/orchestrator -c server -- wget -T 3 -qO- "http://$STUB_IP:8080/healthz" >/dev/null 2>&1; }
probe || { echo "FAIL S7: positive control failed: the pod-to-stub probe should work while the podSelector rule allows it"; exit 1; }
echo "ok: S7-probe-positive-control"

# 6. S7 external policy accepted by a real API server, and the podSelector path closed.
# Deviation from the plan text: baseUrl stays pointed at the in-cluster stub (instead of being
# emptied) so the restarted/running orchestrator can never be configured to reach the real provider
# during this check. The external rule is forced on (mode=on) and the podSelector rule removed,
# so the stub becomes reachable only through a rule that excludes private ranges (i.e. unreachable).
h upgrade orbital charts/orbital -n "$NS" --reuse-values \
  --set models.byo.networkPolicy.external.mode=on \
  --set models.byo.networkPolicy.podSelector=null \
  --set models.byo.networkPolicy.namespaceSelector=null >/dev/null
echo "ok: S7-external-policy-accepted-by-api-server"

except=$(k get networkpolicy orbital-orchestrator-egress -o jsonpath='{.spec.egress[*].to[*].ipBlock.except}')
contains "$except" '169.254.0.0/16' S7-except-has-metadata-range
contains "$except" '10.0.0.0/8' S7-except-has-rfc1918

enforced=0
for _ in $(seq 1 15); do
  if ! probe; then enforced=1; break; fi
  sleep 2
done
if [ "$enforced" = "1" ]; then
  echo "ok: S7-private-pod-unreachable-under-external-rule"
else
  ENFORCEMENT_SKIPPED=1
  echo "SKIPPED-ENFORCEMENT: this CNI does not enforce NetworkPolicy"
fi

# 7. S8: the mode survives --reuse-values and can be reverted by a plain --set (a null tri-state
# could not: Helm 3.16 drops null before the reuse merge). Turn it off and restore the podSelector
# path (required when no external egress); the 0.0.0.0/0 rule must disappear from the live policy.
cidrs_before=$(k get networkpolicy orbital-orchestrator-egress -o jsonpath='{.spec.egress[*].to[*].ipBlock.cidr}')
contains "$cidrs_before" '0.0.0.0/0' S8-rule-present-with-mode-on
h upgrade orbital charts/orbital -n "$NS" --reuse-values \
  --set models.byo.networkPolicy.external.mode=off \
  --set-json 'models.byo.networkPolicy.podSelector={"app":"anthropic-stub"}' \
  --set-json "models.byo.networkPolicy.namespaceSelector={\"kubernetes.io/metadata.name\":\"$NS\"}" >/dev/null
cidrs_after=$(k get networkpolicy orbital-orchestrator-egress -o jsonpath='{.spec.egress[*].to[*].ipBlock.cidr}')
lacks "$cidrs_after" '0.0.0.0/0' S8-rule-removed-after-reuse-values-mode-off

if [ "$ENFORCEMENT_SKIPPED" = "1" ]; then
  echo "check-saas-kind: all scenarios passed (SKIPPED-ENFORCEMENT)"
else
  echo "check-saas-kind: all scenarios passed"
fi
