#!/usr/bin/env bash
# Live proof of remote cluster support (ADR 0013) on TWO throwaway kind clusters, with NO real key, NO real
# model provider and NO real credential: both model endpoints are in-cluster wire stubs, and the only token is a
# TokenRequest token for the remote reader ServiceAccount of a throwaway cluster, generated per run and never
# printed (no `set -x`, no echo of it, never on a command line: it only travels through mode-600 files).
#
#   orbital-remote-a  the central cluster: Orbital + the model stubs + one local incident (cluster-admin-sa)
#   orbital-remote-b  the remote cluster: one planted incident (privileged pod) + the remote reader RBAC from
#                     docs/remote-clusters/orbital-remote-reader.yaml + a RoleBinding for orbital-evals
#
# Network path in this proof: pod in A -> the node IP of cluster B on the docker network (NOT Tailscale, no
# flannel masquerade). The real tailnet path (node tailscale0 route, flannel masquerade, Tailscale ACL, remote
# firewall) is checkpoint H6 of docs/remote-clusters.md, run by a human on the real boxes.
#
# Proves: S-TLS-SAN, S-RBAC-no-write-verbs (token-only kubeconfig, `auth can-i --list`), S-RBAC-dry-run-delete-
# forbidden, S-RBAC-no-secrets, S-RBAC-real-requests (real requests, not can-i), S-REMOTE-VERDICT, S-LOCAL-CONTINUES,
# S-ATTRIBUTION, S-HEALTH (/api/clusters), S-NO-SPEND, S-MISSING, S-APPLY-409, S-SECRET-HYGIENE, S-NP-accepted and
# S-NP-enforced (or SKIPPED-ENFORCEMENT when the CNI does not enforce NetworkPolicy; kindnet only here), S-REMOVE
# (the `--reuse-values --set clusters=null` no-op trap, and `--set-json clusters=[]` really removing the objects).
#
# Safety (same as check-saas-kind.sh / check-firstrun-kind.sh): each cluster lives in its OWN kubeconfig file
# (kind create/delete --kubeconfig), so the user's ~/.kube/config and current-context are never written. Every
# kubectl/helm call passes explicit --kubeconfig and --context. Refuses a pre-existing cluster of either name,
# deletes both clusters and every temp file on every exit path, then asserts the user's current-context and
# kubeconfig checksum are unchanged.
#
# ORBITAL_REMOTE_KIND_MUTATE=<name> breaks exactly one thing on purpose, to show that the assertion it targets
# can fail: rbac-write | wrong-cluster | leak. A mutated run MUST exit non-zero.
set -euo pipefail
set +x
# bash 3.2 runs the EXIT trap with the failing command's redirection still active, so keep the real
# stdout/stderr on fds 3/4 for the trap.
exec 3>&1 4>&2
cd "$(dirname "$0")/.."
umask 077

A=orbital-remote-a
B=orbital-remote-b
CA_=kind-$A
CB=kind-$B
TAG=remote-check
NS=orbital
EV=orbital-evals
MUTATE=${ORBITAL_REMOTE_KIND_MUTATE:-}
POLL_MAX=${ORBITAL_REMOTE_KIND_POLL_MAX:-420}
CTX_CHANGED=0

for n in "$A" "$B"; do
  if kind get clusters 2>/dev/null | grep -qx "$n"; then
    echo "cluster $n already exists; delete it first"
    exit 1
  fi
done

# The user's own kubeconfig is only READ (current-context + checksum) before and after.
USER_KC=${KUBECONFIG:-$HOME/.kube/config}
PREV_CTX=$(kubectl config current-context 2>/dev/null || true)
PREV_SUM=$(shasum -a 256 "$USER_KC" 2>/dev/null | cut -d' ' -f1 || true)
echo "kubectl current-context before: ${PREV_CTX:-<none>}"

KCA=$(mktemp); KCB=$(mktemp); KCRO=$(mktemp); VALS=$(mktemp); SEC=$(mktemp -d)
AUTHF=$SEC/api-auth
ka() { kubectl --kubeconfig "$KCA" --context "$CA_" "$@"; }
kb() { kubectl --kubeconfig "$KCB" --context "$CB" "$@"; }
ha() { helm --kubeconfig "$KCA" --kube-context "$CA_" "$@"; }
# redact: the token (read from its file, never held in a variable of the caller) never reaches the terminal
redact() {
  local out tok
  out=$(cat)
  if [ -s "$SEC/token" ]; then tok=$(cat "$SEC/token"); out=${out//"$tok"/<redacted>}; fi
  printf '%s\n' "$out"
}
ok() { echo "ok: $1"; }
die() { echo "FAIL $1"; exit 1; }
contains() { grep -qF -- "$2" <<<"$1" || die "$3: output does not contain '$2'"; ok "$3"; }
eq() { [ "$1" = "$2" ] || die "$3: got '$1' want '$2'"; ok "$3"; }

diagnose() {
  echo "--- diagnostics (throwaway clusters only) ---"
  { ka -n "$NS" get pods -o wide 2>&1 || true
    ka -n "$NS" logs deploy/orchestrator -c orchestrator --tail=60 2>&1 || true
    ka -n "$NS" logs deploy/orchestrator -c server --tail=20 2>&1 || true; } | redact
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  exec >&3 2>&4
  if [ "$status" -ne 0 ]; then diagnose; fi
  kind delete cluster --name "$A" --kubeconfig "$KCA" >/dev/null 2>&1
  kind delete cluster --name "$B" --kubeconfig "$KCB" >/dev/null 2>&1
  rm -rf "$KCA" "$KCB" "$KCRO" "$VALS" "$VALS.np" "$SEC"
  docker rmi "orbital-orchestrator-server:$TAG" "orbital-evals-stub:$TAG" >/dev/null 2>&1
  after=$(kubectl config current-context 2>/dev/null)
  after_sum=$(shasum -a 256 "$USER_KC" 2>/dev/null | cut -d' ' -f1)
  if [ "$after" != "$PREV_CTX" ] || [ "$after_sum" != "$PREV_SUM" ]; then
    echo "FAIL: user kubeconfig changed (context before '$PREV_CTX', after '$after'; checksum equal: $([ "$after_sum" = "$PREV_SUM" ] && echo yes || echo no))"
    CTX_CHANGED=1
  else
    echo "kubectl current-context after: ${after:-<none>} (unchanged; kubeconfig checksum unchanged)"
  fi
  for n in "$A" "$B"; do
    if kind get clusters 2>/dev/null | grep -qx "$n"; then
      echo "FAIL: cluster $n still exists after delete"
      CTX_CHANGED=1
    else
      echo "cluster $n deleted"
    fi
  done
  if [ "$CTX_CHANGED" -ne 0 ] && [ "$status" -eq 0 ]; then status=1; fi
  exit "$status"
}
trap cleanup EXIT

# 1. images and clusters (cluster credentials go to the temp kubeconfigs only)
docker build -t "orbital-orchestrator-server:$TAG" -f Dockerfile .
docker build -t "orbital-evals-stub:$TAG" -f evals/Dockerfile .
kind create cluster --name "$A" --kubeconfig "$KCA" --wait 60s
kind create cluster --name "$B" --kubeconfig "$KCB" --wait 60s
# containerd can still be restarting right after the node reports Ready: retry the image load.
load_image() { for _ in 1 2 3 4 5; do kind load docker-image "$1" --name "$A" && return 0; sleep 5; done; return 1; }
load_image "orbital-orchestrator-server:$TAG"
load_image "orbital-evals-stub:$TAG"

# 2. cluster B (remote): the planted incident, the remote reader RBAC (the hand-applied artifact), one RoleBinding
kb apply -f evals/src/fixtures/namespace.yaml -f evals/src/incidents/privileged-pod-appeared.yaml >/dev/null
kb apply -f docs/remote-clusters/orbital-remote-reader.yaml >/dev/null
kb -n "$EV" create rolebinding orbital-remote-reader --clusterrole=orbital-remote-reader-namespaced \
  --serviceaccount=orbital-remote:orbital-reader >/dev/null
if [ "$MUTATE" = "rbac-write" ]; then
  echo "MUTATION rbac-write: granting the remote reader 'create pods' in $EV (S-RBAC-no-write-verbs must FAIL)"
  kb -n "$EV" create role mutation-writer --verb=create --resource=pods >/dev/null
  kb -n "$EV" create rolebinding mutation-writer --role=mutation-writer --serviceaccount=orbital-remote:orbital-reader >/dev/null
fi
B_IP=$(docker inspect -f '{{(index .NetworkSettings.Networks "kind").IPAddress}}' "$B-control-plane")
[ -n "$B_IP" ] || die "could not read the docker network address of $B-control-plane"
kb -n "$EV" wait --for=condition=Ready pod/debug-tools --timeout=120s >/dev/null || true

# 3. S-TLS-SAN: does cluster B's API certificate name its node IP? (the pinned CA can only verify what it names)
TLS_NAME=""
if docker exec "$B-control-plane" openssl x509 -in /etc/kubernetes/pki/apiserver.crt -noout -ext subjectAltName 2>/dev/null | grep -q "IP Address:$B_IP"; then
  ok "S-TLS-SAN (the API certificate of $B lists $B_IP)"
else
  TLS_NAME=kubernetes
  echo "note: S-TLS-SAN fell back to tlsServerName=kubernetes"
fi

# 4. credentials, never printed: token via TokenRequest, the CA from B's kubeconfig, both into mode-600 files
kb -n orbital-remote create token orbital-reader --duration=1h | tr -d '\n' > "$SEC/token"
kubectl --kubeconfig "$KCB" config view --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' | base64 -d > "$SEC/ca.crt"
kubectl --kubeconfig "$KCA" config view --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' | base64 -d > "$SEC/ca-a.crt"
[ -s "$SEC/token" ] && [ -s "$SEC/ca.crt" ] && [ -s "$SEC/ca-a.crt" ] || die "credential files are empty"
chmod 600 "$SEC/token" "$SEC/ca.crt" "$SEC/ca-a.crt"
# A token-only kubeconfig for the host-side checks. (Putting --token on top of a client-certificate context would
# authenticate as the certificate user and prove nothing about the token.) The token stays in its file.
B_HOST_URL=$(kubectl --kubeconfig "$KCB" config view --raw -o jsonpath='{.clusters[0].cluster.server}')
printf '%s\n' \
  'apiVersion: v1' 'kind: Config' 'current-context: ro' \
  'clusters:' "- name: remote-b" '  cluster:' "    server: $B_HOST_URL" "    certificate-authority: $SEC/ca.crt" \
  'users:' '- name: reader' '  user:' "    tokenFile: $SEC/token" \
  'contexts:' '- name: ro' '  context: { cluster: remote-b, user: reader }' > "$KCRO"
ro() { kubectl --kubeconfig "$KCRO" --context ro "$@"; }
eq "$(ro auth whoami -o jsonpath='{.status.userInfo.username}')" "system:serviceaccount:orbital-remote:orbital-reader" S-RBAC-identity-is-the-token

# 5. S-RBAC: what this token may do, asked as the token itself
LIST=$(ro auth can-i --list -n "$EV" 2>&1)
BAD=$(printf '%s\n' "$LIST" | awk '
  NR == 1 { next }
  /selfsubjectaccessreviews|selfsubjectrulesreviews|selfsubjectreviews/ { next }
  {
    # the verbs are the last [...] group on the line
    n = match($0, /\[[^]]*\][ ]*$/)
    if (n == 0) { print "unparsed: " $0; next }
    verbs = substr($0, n); gsub(/[\[\]]/, "", verbs)
    m = split(verbs, v, " ")
    for (i = 1; i <= m; i++) if (v[i] != "get" && v[i] != "list" && v[i] != "watch") { print $0; break }
  }')
[ -z "$BAD" ] || { echo "FAIL S-RBAC-no-write-verbs: the remote token has non-read verbs:"; printf '%s\n' "$BAD"; exit 1; }
[ "$(printf '%s\n' "$LIST" | wc -l)" -gt 3 ] || die "S-RBAC-no-write-verbs: the can-i list looks empty (the check would be vacuous)"
ok "S-RBAC-no-write-verbs"
DRY=$(ro -n "$EV" delete pod debug-tools --dry-run=server 2>&1 || true)
contains "$DRY" "Forbidden" S-RBAC-dry-run-delete-forbidden
eq "$(ro -n "$EV" auth can-i get secrets 2>/dev/null || true)" no S-RBAC-no-secrets
# Real requests, not can-i (can-i is misleading for some subresources): each must be refused, and the two reads
# the orbits depend on must work (so the refusals are not just a broken credential).
eq "$(ro -n "$EV" get pods -o name 2>/dev/null | tr -d '\n')" "pod/debug-tools" S-RBAC-reads-pods
for what in "get secrets -n $EV" "get configmaps -n $EV" "get namespaces" "get nodes" "get pods -A" "create token default -n $EV" "exec -n $EV debug-tools -- true"; do
  # shellcheck disable=SC2086
  rc=0; out=$(ro $what 2>&1) || rc=$?
  # The output is never printed: a request that unexpectedly succeeds (`create token`) prints a freshly minted token.
  grep -qiF "forbidden" <<<"$out" || { out=""; die "S-RBAC-real-requests: '$what' was not refused (exit status $rc, output withheld because it may hold a token)"; }
  out=""
done
ok "S-RBAC-real-requests (secrets, configmaps, namespaces, nodes, pods -A, token creation, exec all Forbidden)"
# What the token DOES expose, stated so the docs cannot claim otherwise: plaintext env values in pod specs.
ro -n "$EV" get pods -o name >/dev/null

# 6. cluster A (central): namespaces, the local incident, the model stubs, the credential Secrets
ka create namespace "$NS" >/dev/null
ka apply -f evals/src/fixtures/namespace.yaml -f evals/src/incidents/cluster-admin-sa.yaml -f evals/src/incidents/model-stubs.yaml >/dev/null
for d in local-triage-stub byo-verdict-stub; do
  ka -n "$EV" set image "deploy/$d" "stub=orbital-evals-stub:$TAG" >/dev/null
done
ka -n "$EV" wait --for=condition=Available deploy/local-triage-stub deploy/byo-verdict-stub --timeout=180s >/dev/null
ka -n "$NS" create secret generic orbital-remote-b --from-file=token="$SEC/token" --from-file=ca.crt="$SEC/ca.crt" >/dev/null
# the wrong-CA Secret: the same valid token with A's own CA as ca.crt (the server certificate of B cannot chain to it)
ka -n "$NS" create secret generic orbital-remote-d --from-file=token="$SEC/token" --from-file=ca.crt="$SEC/ca-a.crt" >/dev/null
# no Secret for remote-c: it must not exist. The apply token (a throwaway) is for the 409 check; never printed.
openssl rand -hex 16 | tr -d '\n' > "$AUTHF"
ka -n "$NS" create secret generic orbital-api-auth --from-file=token="$AUTHF" >/dev/null

# 7. install Orbital in A with four remote entries
TN=""; [ -z "$TLS_NAME" ] || TN="    tlsServerName: $TLS_NAME"
cat > "$VALS" <<EOF
namespace: { watch: $EV }
image: { repository: orbital-orchestrator-server, tag: $TAG }
orchestrator: { scheduleIntervalMs: 60000, maxUsdPerDay: 5 }
remediation: { enabled: true }
server: { auth: { existingSecret: orbital-api-auth } }
models:
  local:
    baseUrl: http://local-triage-stub.$EV.svc.cluster.local
    networkPolicy:
      podSelector: { app: local-triage-stub }
      namespaceSelector: { kubernetes.io/metadata.name: $EV }
  byo:
    baseUrl: http://byo-verdict-stub.$EV.svc.cluster.local
    networkPolicy:
      podSelector: { app: byo-verdict-stub }
      namespaceSelector: { kubernetes.io/metadata.name: $EV }
clusters:
  - name: remote-b
    server: https://$B_IP:6443
${TN}
    existingSecret: orbital-remote-b
    watch: { namespaces: [$EV] }
    scheduleOffsetMs: 0
    maxUsdPerDay: 1
    networkPolicy: { cidr: $B_IP/32, port: 6443 }
  - name: remote-c
    server: https://$B_IP:6443
${TN}
    existingSecret: orbital-remote-c
    watch: { namespaces: [$EV] }
    maxUsdPerDay: 1
    networkPolicy: { cidr: $B_IP/32, port: 6443 }
  - name: remote-d
    server: https://$B_IP:6443
${TN}
    existingSecret: orbital-remote-d
    watch: { namespaces: [$EV] }
    maxUsdPerDay: 1
    networkPolicy: { cidr: $B_IP/32, port: 6443 }
  - name: remote-e
    server: https://$B_IP:6553
${TN}
    existingSecret: orbital-remote-b
    watch: { namespaces: [$EV] }
    maxUsdPerDay: 1
    networkPolicy: { cidr: $B_IP/32, port: 6553 }
EOF
# drop the blank line left by an empty tlsServerName placeholder
grep -v '^$' "$VALS" > "$VALS.tmp" && mv "$VALS.tmp" "$VALS"
ha install orbital charts/orbital -n "$NS" -f "$VALS" >/dev/null
ka -n "$NS" wait --for=condition=Available deploy/orchestrator --timeout=240s >/dev/null
ok "orchestrator available while remote-c has no Secret at all (S-MISSING: the pod starts and stays Ready)"

verdicts() { ka -n "$NS" exec deploy/orchestrator -c server -- wget -qO- http://127.0.0.1:3000/api/verdicts; }
clusters() { ka -n "$NS" exec deploy/orchestrator -c server -- wget -qO- http://127.0.0.1:3000/api/clusters; }

# 8. S-REMOTE-VERDICT and S-LOCAL-CONTINUES
RC=remote-b
if [ "$MUTATE" = "wrong-cluster" ]; then echo "MUTATION wrong-cluster: expecting cluster remote-zzz (S-REMOTE-VERDICT must FAIL)"; RC=remote-zzz; fi
REMOTE_Q=".[] | select(.cluster==\"$RC\" and .status!=\"Inconclusive\" and .affectedAsset.pod==\"debug-tools\")"
LOCAL_Q='.[] | select((.cluster==null) and .status!="Inconclusive" and .affectedAsset.serviceAccount=="suspicious-sa")'
V=""
got_remote=0; got_local=0
for _ in $(seq 1 $(( POLL_MAX / 10 ))); do
  V=$(verdicts 2>/dev/null || true)
  if [ -n "$V" ]; then
    [ -n "$(jq -c "$REMOTE_Q" <<<"$V" 2>/dev/null | head -1)" ] && got_remote=1
    [ -n "$(jq -c "$LOCAL_Q" <<<"$V" 2>/dev/null | head -1)" ] && got_local=1
  fi
  [ "$got_remote" = 1 ] && [ "$got_local" = 1 ] && break
  sleep 10
done
[ "$got_remote" = 1 ] || die "S-REMOTE-VERDICT: no non-Inconclusive verdict stamped cluster=$RC about pod debug-tools within ${POLL_MAX}s"
ok "S-REMOTE-VERDICT (a verdict stamped cluster=$RC about the pod that exists only in $B)"
[ "$got_local" = 1 ] || die "S-LOCAL-CONTINUES: no local verdict about suspicious-sa within ${POLL_MAX}s"
ok "S-LOCAL-CONTINUES (the local cluster still gets its own verdicts)"
# S-ATTRIBUTION
eq "$(jq '[.[] | select(.cluster==null and .affectedAsset.pod=="debug-tools")] | length' <<<"$V")" 0 S-ATTRIBUTION-no-local-verdict-about-the-remote-pod
eq "$(jq '[.[] | select(.cluster!=null and .cluster!="local" and .remediationAction!=null)] | length' <<<"$V")" 0 S-ATTRIBUTION-no-remediationAction-on-a-remote-verdict
eq "$(jq '[.[] | select(.cluster=="remote-b" and .status!="Inconclusive")] | map(select((.fingerprint // "") != "")) | length > 0' <<<"$V")" true S-ATTRIBUTION-remote-fingerprint-present
ok "S-ATTRIBUTION"

# 9. S-HEALTH: per-cluster states from /api/clusters
want='{"local":"local","remote-b":"reachable","remote-c":"credential-missing","remote-d":"tls-error","remote-e":"unreachable"}'
CL=""
for _ in $(seq 1 30); do
  CL=$(clusters 2>/dev/null || true)
  [ -n "$CL" ] && [ "$(jq -c 'map({(.id): .state}) | add' <<<"$CL" 2>/dev/null)" = "$want" ] && break
  sleep 10
done
eq "$(jq -c 'map({(.id): .state}) | add' <<<"$CL")" "$want" S-HEALTH-states
eq "$(jq -r '.[] | select(.id=="remote-b") | .tokenExpiresAt != null' <<<"$CL")" true S-HEALTH-token-expiry-read-from-exp
eq "$(jq -r '.[] | select(.id=="remote-b") | .investigations.mode' <<<"$CL")" ticks S-HEALTH-per-cluster-investigations
# the messages are the fixed sentences: no address, no namespace, no error text
lacks_ip=$(jq -r '.[].message // empty' <<<"$CL" | grep -c "$B_IP" || true)
eq "$lacks_ip" 0 S-HEALTH-messages-carry-no-address
ok "S-HEALTH"

# 10. S-NO-SPEND: gated clusters write at most one Inconclusive record each and never reach a model
V=$(verdicts)
eq "$(jq '[.[] | select(.cluster=="remote-c" or .cluster=="remote-d" or .cluster=="remote-e") | select(.status!="Inconclusive" or .timeline[0].orbit!="Orchestrator")] | length' <<<"$V")" 0 S-NO-SPEND-only-reachability-records
eq "$(jq '[.[] | select(.cluster=="remote-c" or .cluster=="remote-d" or .cluster=="remote-e")] | group_by(.cluster) | length' <<<"$V")" 3 S-NO-SPEND-each-gated-cluster-wrote-its-reachability-record
eq "$(jq '[.[] | select(.cluster=="remote-c" or .cluster=="remote-d" or .cluster=="remote-e")] | group_by(.cluster) | map(length) | max' <<<"$V")" 1 S-NO-SPEND-at-most-one-record-per-cluster
LOGS=$(ka -n "$NS" logs deploy/orchestrator -c orchestrator)
eq "$(grep -cE '@remote-(c|d|e) run est\. cost' <<<"$LOGS" || true)" 0 S-NO-SPEND-no-cost-line-for-a-gated-cluster
[ "$(grep -cE '@remote-b run est\. cost' <<<"$LOGS" || true)" -ge 1 ] || die "S-NO-SPEND: no cost line for remote-b (the control for the check above)"
ok "S-NO-SPEND (remote-b ran and was costed; remote-c/d/e never reached a model)"

# 11. S-APPLY-409: remediation is on in this install, and still a remote verdict can never be applied
RID=$(jq -r "[$REMOTE_Q][0].id" <<<"$V")
LID=$(jq -r "[$LOCAL_Q][0].id" <<<"$V")
# The API auth token goes in on STDIN and is read by node inside the pod: it is never part of any argv (host or
# in-pod, where /proc/<pid>/cmdline would show it). Prints the HTTP status, or ERR.
post_code() {
  ka -n "$NS" exec -i deploy/orchestrator -c server -- node -e "let t='';process.stdin.on('data',d=>{t+=d}).on('end',()=>{const r=require('http').request({host:'127.0.0.1',port:3000,method:'POST',path:process.argv[1],headers:{'x-orbital-auth':t.trim()}},res=>{console.log(res.statusCode);res.resume()});r.on('error',()=>console.log('ERR'));r.end('{}')})" "$1" < "$AUTHF" 2>/dev/null || true
}
eq "$(post_code "/api/verdicts/$RID/apply")" 409 S-APPLY-409-remote-verdict
[ "$(post_code "/api/verdicts/$LID/apply")" != 409 ] || die "S-APPLY-409: the LOCAL verdict was also refused with 409 (the check would be vacuous)"
ok "S-APPLY-409-local-verdict-not-409"

# 12. S-SECRET-HYGIENE: the token appears nowhere it should not. Counts only, never matching lines.
if [ "$MUTATE" = "leak" ]; then
  echo "MUTATION leak: a ConfigMap carrying the token (S-SECRET-HYGIENE must FAIL)"
  ka -n "$NS" create configmap mutation-leak --from-file=x="$SEC/token" >/dev/null
fi
hygiene() { # <label> <command...>: the count of lines holding the token must be 0
  local label=$1 n; shift
  n=$("$@" 2>&1 | grep -cFf "$SEC/token" || true)
  [ "$n" = 0 ] || { echo "FAIL S-SECRET-HYGIENE: the token appears in $label ($n lines)"; exit 1; }
}
hygiene "helm values" ha get values orbital -n "$NS" -a
hygiene "the rendered manifest" ha get manifest orbital -n "$NS"
hygiene "ConfigMaps" ka -n "$NS" get configmap -o yaml
hygiene "orchestrator log" ka -n "$NS" logs deploy/orchestrator -c orchestrator
hygiene "server log" ka -n "$NS" logs deploy/orchestrator -c server
hygiene "the evidence log" ka -n "$NS" exec deploy/orchestrator -c orchestrator -- cat /data/evidence.jsonl
hygiene "/api/verdicts" verdicts
hygiene "/api/clusters" clusters
ok "S-SECRET-HYGIENE (values, manifest, ConfigMaps, both logs, evidence log, both APIs)"

# 13. S-NP: the policy names exactly the remote host, and (where the CNI enforces) nothing else is reachable
CIDRS=$(ka -n "$NS" get networkpolicy orbital-orchestrator-egress -o jsonpath='{.spec.egress[*].to[*].ipBlock.cidr}')
contains "$CIDRS" "$B_IP/32" S-NP-accepted
# probe <port>: prints "HTTP <code>", "ERR <code>" or "ERR TIMEOUT" for a TLS connect from the pod to $B_IP:<port>
probe() {
  ka -n "$NS" exec deploy/orchestrator -c server -- node -e "require('https').get({host:'$B_IP',port:$1,path:'/version',rejectUnauthorized:false,timeout:4000},r=>{console.log('HTTP',r.statusCode);process.exit(0)}).on('error',e=>{console.log('ERR',e.code);process.exit(1)}).on('timeout',function(){console.log('ERR TIMEOUT');process.exit(1)})" 2>/dev/null || true
}
# rejectUnauthorized:false is the harness's probe only (it checks the TCP/TLS path, sends no credential)
contains "$(probe 6443)" "HTTP" "S-NP-control-before (the allowed host answers)"
# The chart refuses a policy whose host differs from the server host (it would silently block), so the server
# host moves with the CIDR: the pod restarts on the new clusters.json and every :6443 rule now names 192.0.2.1.
sed -e "s#https://$B_IP:6443#https://192.0.2.1:6443#g" -e "s#cidr: $B_IP/32, port: 6443#cidr: 192.0.2.1/32, port: 6443#g" "$VALS" > "$VALS.np"
ha upgrade orbital charts/orbital -n "$NS" -f "$VALS.np" >/dev/null
ka -n "$NS" rollout status deploy/orchestrator --timeout=180s >/dev/null
# After the move only :6553 (remote-e) still names $B_IP. A connection to :6553 is refused by the node (RST) when the
# policy lets the packet through, and times out when it does not; :6443 must now time out.
contains "$(probe 6553)" "ECONNREFUSED" "S-NP-control-after (the still-allowed port reaches the node, so pod networking works)"
blocked=0
for _ in 1 2 3 4 5 6; do
  case "$(probe 6443)" in *TIMEOUT*) blocked=1; break ;; esac
  sleep 5
done
if [ "$blocked" = 1 ]; then ok "S-NP-enforced (with every :6443 rule moved to 192.0.2.1/32 the probe of $B_IP:6443 times out while :6553 still gets through)"
else echo "SKIPPED-ENFORCEMENT: this CNI does not enforce NetworkPolicy"; fi

# 14. S-REMOVE: removing every remote cluster from a live release. `--reuse-values --set clusters=null` is a silent
# no-op under Helm 3.16 (exit 0, but the ConfigMap, the egress rules and the Secret mounts stay): that trap is
# asserted here so the documentation cannot drift from the behaviour; `--set-json 'clusters=[]'` really removes them.
# Only counts and yes/no come out of the helpers below; nothing that could hold the token is printed.
remote_state() { # prints: configmap=<yes|no> mounts=<n> cidrs=<n> env=<n>
  local cm mounts cidrs env
  if ka -n "$NS" get configmap orbital-clusters >/dev/null 2>&1; then cm=yes; else cm=no; fi
  mounts=$(ka -n "$NS" get deploy orchestrator -o jsonpath='{..mountPath}' | tr ' ' '\n' | grep -c '^/etc/orbital-clusters/' || true)
  cidrs=$(ka -n "$NS" get networkpolicy orbital-orchestrator-egress -o jsonpath='{.spec.egress[*].to[*].ipBlock.cidr}' | tr ' ' '\n' | grep -c -e "^$B_IP/32\$" -e '^192\.0\.2\.1/32$' || true)
  env=$(ka -n "$NS" get deploy orchestrator -o jsonpath='{..name}' | tr ' ' '\n' | grep -c '^ORBITAL_CLUSTERS_PATH$' || true)
  echo "configmap=$cm mounts=$mounts cidrs=$cidrs env=$env"
}
BEFORE=$(remote_state)
case "$BEFORE" in "configmap=yes mounts="[1-9]*" cidrs="[1-9]*" env="[1-9]*) ok "S-REMOVE-precondition ($BEFORE)" ;; *) die "S-REMOVE-precondition: expected remote objects before removal, got: $BEFORE" ;; esac

ha upgrade orbital charts/orbital -n "$NS" --reuse-values --set clusters=null >/dev/null
eq "$(remote_state)" "$BEFORE" "S-REMOVE-trap (--reuse-values --set clusters=null exited 0 and removed nothing)"

ha upgrade orbital charts/orbital -n "$NS" --reuse-values --set-json 'clusters=[]' >/dev/null
ka -n "$NS" rollout status deploy/orchestrator --timeout=180s >/dev/null
eq "$(remote_state)" "configmap=no mounts=0 cidrs=0 env=0" "S-REMOVE (--set-json 'clusters=[]' removed the ConfigMap, the Secret mounts, the egress rules and the env)"
eq "$(ha get manifest orbital -n "$NS" | grep -c 'orbital-clusters' || true)" 0 S-REMOVE-manifest-has-no-remote-object
