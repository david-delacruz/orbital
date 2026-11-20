#!/usr/bin/env bash
# Live proof of the private-registry customer flow (ADR 0016, docs/customer-install.md) on a throwaway kind cluster, with a
# local authenticated registry standing in for private GHCR. No real credential is used: the user name and password are
# random throwaways that are never printed. Real GHCR is a separate human checkpoint (plan P2 T2.8), not proven here.
#
# Scenarios (printed as `ok: <ID>`):
#   R1 no pull secret          -> the Orbital pod is ImagePullBackOff / ErrImagePull against the authenticated registry
#   R2 helper-made pull secret -> scripts/customer/create-pull-secret.sh (token on stdin) makes the pod Available;
#                                 a wrong token is `denied` (exit 1) and creates nothing
#   R3 OCI chart               -> `helm install oci://...` fails without `helm registry login`, succeeds after
#                                 `helm registry login --insecure [--plain-http] --password-stdin`; the Helm registry config is a temp file
#   R4 bootstrap, Helm         -> scripts/customer/orbital-bootstrap.sh --with-samples (both secrets on stdin) creates the
#                                 namespace, the pull, model-key and login Secrets and the samples, and installs the OCI
#                                 chart: orchestrator Available, no secret in its output, the values file or the Helm
#                                 release values
#   R5 bootstrap, Argo CD      -> --argocd creates the repository Secret and writes the Application; its valuesObject,
#                                 rendered offline the way Argo CD renders it (no lookup) and applied, is Available too
#
# Setup: registry:2 (digest pinned) with an htpasswd made by the pinned httpd image (`htpasswd -Bin`, password on stdin),
# attached to the `kind` docker network and published on 127.0.0.1:<port> for the host. The kind node's containerd maps
# 127.0.0.1:<port> to the registry over plain http (certs.d hosts.toml), so the image reference is the same string on the host
# and in the cluster, and the pull secret is matched by that host name. The image reaches the registry from INSIDE the node
# (kind load, then ctr push over the kind network), because a Docker Desktop daemon cannot dial a port published on the host's
# 127.0.0.1; the node's copy is removed afterwards so the kubelet must pull it, with credentials, from the registry. The
# packaged chart is pushed from the host with `helm push --plain-http`.
#
# Safety: the cluster lives in its OWN kubeconfig (scripts/lib/kind-harness.sh), the user's ~/.kube/config and
# current-context are never written, Helm's registry login goes to a temp HELM_REGISTRY_CONFIG (the user's is never touched),
# docker login is never run, and every exit path deletes the cluster, the registry container and the temp files, then
# asserts the user's kubeconfig is unchanged.

# SC2034: CNI/WORKERS/NS/CTX are read by the sourced harness. SC1091: the harness is shellchecked on its own.
# shellcheck disable=SC2034,SC1091
set -euo pipefail
set +x
# bash 3.2 runs the EXIT trap with the failing command's redirection still active, so keep the real stdout/stderr on fds 3/4.
exec 3>&1 4>&2
cd "$(dirname "$0")/.."

# Pinned 2026-10-14 (multi-arch index digests): registry:2 and httpd:2.4. To move, change both digest and tag together.
REGISTRY_IMAGE=registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373
HTPASSWD_IMAGE=httpd:2.4@sha256:c842ac797bd1fe8b3cd26d002ac9d948aa2814097544600600b35aef42e6785a

NAME=orbital-private-check
NS=orbital
CNI=kindnet
WORKERS=0
REG=orbital-private-registry
TAG=private-check
LOCAL_IMAGE=orbital-private-check:$TAG
. scripts/lib/kind-harness.sh

PASS=$(openssl rand -hex 16)
USERNAME=cust-$(openssl rand -hex 4)
WRONG=$(openssl rand -hex 16)
TMP=""
HOSTREG=""
NODES=""

redact() {
  local out
  out=$(cat)
  for secret in "$PASS" "$WRONG"; do
    [ -n "$secret" ] && out=${out//"$secret"/<redacted>}
  done
  printf '%s\n' "$out"
}
pull_failing() {
  k get pods -o jsonpath='{range .items[*].status.containerStatuses[*]}{.state.waiting.reason}{"\n"}{end}' | grep -Eq 'ImagePullBackOff|ErrImagePull'
}
# the kubelet's pull failure must be the registry's refusal, not an unreachable registry (a vacuous R1)
pull_unauthorized() {
  local msgs
  msgs=$(k get events --field-selector reason=Failed -o jsonpath='{range .items[*]}{.message}{"\n"}{end}')
  grep -Eqi '401|unauthorized|authorization failed|authentication required' <<<"$msgs" && ! grep -qi 'connection refused' <<<"$msgs"
}
# --insecure alone keeps https on Helm 3.18+ (it only skips TLS verification); --plain-http exists only on newer Helm.
LOGIN_HTTP=(--insecure)
if helm registry login --help 2>/dev/null | grep -q -- '--plain-http'; then LOGIN_HTTP+=(--plain-http); fi
helm_login() { printf %s "$PASS" | h registry login "$HOSTREG" "${LOGIN_HTTP[@]}" -u "$USERNAME" --password-stdin >/dev/null; }

diagnose() {
  echo "--- diagnostics (throwaway cluster only) ---"
  { k get pods -o wide 2>&1 || true
    k describe pods 2>&1 | tail -25 || true; } | redact
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  exec >&3 2>&4
  if [ "$status" -ne 0 ]; then diagnose; fi
  kh_cleanup || [ "$status" -ne 0 ] || status=1
  docker rm -f "$REG" >/dev/null 2>&1
  [ -n "$TMP" ] && rm -rf "$TMP"
  docker rmi "$LOCAL_IMAGE" >/dev/null 2>&1
  exit "$status"
}

if docker ps -a --format '{{.Names}}' | grep -qx "$REG"; then
  echo "container $REG already exists; remove it first"
  exit 1
fi
kh_init
trap cleanup EXIT
TMP=$(mktemp -d)
export HELM_REGISTRY_CONFIG="$TMP/helm-registry.json"

# 1. the image from the working tree (or PREBUILT_IMAGE, an image already built from it), and the packaged chart
if [ -n "${PREBUILT_IMAGE:-}" ]; then docker tag "$PREBUILT_IMAGE" "$LOCAL_IMAGE"; else docker build -t "$LOCAL_IMAGE" -f Dockerfile .; fi
helm package charts/orbital -d "$TMP" >/dev/null
CHART_VERSION=$(awk '/^version:/{print $2}' charts/orbital/Chart.yaml)
[ -f "$TMP/orbital-$CHART_VERSION.tgz" ] || { echo "FAIL: chart package missing"; exit 1; }

# 2. the authenticated registry (password only ever on stdin on the host)
printf %s "$PASS" | docker run -i --rm "$HTPASSWD_IMAGE" htpasswd -Bin "$USERNAME" > "$TMP/htpasswd"
docker create --name "$REG" -p 127.0.0.1::5000 \
  -e REGISTRY_AUTH=htpasswd -e REGISTRY_AUTH_HTPASSWD_REALM=orbital -e REGISTRY_AUTH_HTPASSWD_PATH=/htpasswd \
  "$REGISTRY_IMAGE" >/dev/null
docker cp "$TMP/htpasswd" "$REG:/htpasswd"
# Join the kind network before start: `docker network connect` on a running container drops its published host port on
# Docker Desktop. kind creates the network if it is missing, but the cluster does not exist yet, so create it here.
docker network inspect kind >/dev/null 2>&1 || docker network create kind >/dev/null
docker network connect kind "$REG"
docker start "$REG" >/dev/null
# Docker Desktop publishes the ephemeral host port a moment after start.
PORT=""
for _ in $(seq 1 15); do
  PORT=$(docker port "$REG" 5000/tcp 2>/dev/null | head -n1 | sed 's/.*://' || true)
  [ -n "$PORT" ] && break
  sleep 1
done
case "$PORT" in "" | *[!0-9]*) echo "FAIL: could not read the registry port"; exit 1 ;; esac
HOSTREG=127.0.0.1:$PORT
anon=000
for _ in $(seq 1 20); do
  anon=$(curl -s -o /dev/null -w '%{http_code}' "http://$HOSTREG/v2/" || true)
  [ "$anon" = 401 ] && break
  sleep 1
done
eq "$anon" 401 R0-registry-requires-auth

# 3. cluster, registry on the kind network, containerd maps 127.0.0.1:<port> to it over http
# kind's containerd leaves registry config_path empty, so the generated kind config enables certs.d (version-2 table name:
# containerd 1.7 reads it as is, 2.x migrates it). kh_create_cluster has no hook for that, so build the config from the
# library's kh_write_config and create the cluster the same way it does (CFG is removed by kh_cleanup).
CFG=$(mktemp)
{
  kh_write_config
  cat <<'EOF'
containerdConfigPatches:
  - |-
    [plugins."io.containerd.grpc.v1.cri".registry]
      config_path = "/etc/containerd/certs.d"
EOF
} > "$CFG"
kind create cluster --name "$NAME" --kubeconfig "$KC" --config "$CFG" --wait 60s
kc wait --for=condition=Ready nodes --all --timeout=300s >/dev/null
NODES=$(kind get nodes --name "$NAME")
for node in $NODES; do
  docker exec "$node" mkdir -p "/etc/containerd/certs.d/$HOSTREG"
  docker exec -i "$node" sh -c "cat > '/etc/containerd/certs.d/$HOSTREG/hosts.toml'" <<EOF
server = "http://$REG:5000"

[host."http://$REG:5000"]
  capabilities = ["pull", "resolve"]
EOF
done

# 4. push the image (from inside the node, password over stdin to the node's shell) and the chart (from the host)
kind load docker-image "$LOCAL_IMAGE" --name "$NAME" >/dev/null
for node in $NODES; do
  printf %s "$PASS" | docker exec -i "$node" sh -c \
    "IFS= read -r p; ctr -n k8s.io images tag docker.io/library/$LOCAL_IMAGE $REG:5000/orbital:$TAG \
     && ctr -n k8s.io images tag docker.io/library/$LOCAL_IMAGE $REG:5000/orbital:$CHART_VERSION \
     && ctr -n k8s.io images push --plain-http --user '$USERNAME:'\"\$p\" $REG:5000/orbital:$TAG >/dev/null \
     && ctr -n k8s.io images push --plain-http --user '$USERNAME:'\"\$p\" $REG:5000/orbital:$CHART_VERSION >/dev/null \
     && ctr -n k8s.io images rm docker.io/library/$LOCAL_IMAGE $REG:5000/orbital:$TAG $REG:5000/orbital:$CHART_VERSION >/dev/null"
  # only the first node needs to push; the others would push the same bytes
  break
done
echo "ok: pushed $REG:5000/orbital:$TAG (and :$CHART_VERSION, the chart default) from the node and removed the node's copy"
helm_login
h push "$TMP/orbital-$CHART_VERSION.tgz" "oci://$HOSTREG/charts" --plain-http >/dev/null
echo "ok: pushed oci://$HOSTREG/charts/orbital:$CHART_VERSION"

kc create namespace "$NS" >/dev/null
BASE_SET=(--set image.repository="$HOSTREG/orbital" --set-string image.tag="$TAG"
  --set models.byo.provider=anthropic --set models.byo.baseUrl="http://anthropic-stub.$NS.svc.cluster.local:8080"
  --set-json 'models.byo.networkPolicy.podSelector={"app":"anthropic-stub"}'
  --set-json "models.byo.networkPolicy.namespaceSelector={\"kubernetes.io/metadata.name\":\"$NS\"}")

# R1: no pull secret -> the pull is refused by the authenticated registry
h install orbital charts/orbital -n "$NS" "${BASE_SET[@]}" >/dev/null
until_ok 180 "R1 pod pull failing" pull_failing
until_ok 120 "R1 failure is an authorization error" pull_unauthorized
echo "ok: R1 (no pull secret: ImagePullBackOff/ErrImagePull, refused as unauthorized)"

# R2: a wrong token is denied and creates no Secret; the right one (stdin only) makes the pod Available
wrong_rc=0
# (the helper takes the kube context by name; KUBECONFIG points every helper call at the lane's temp kubeconfig)
wrong_out=$(printf %s "$WRONG" | KUBECONFIG="$KC" ORBITAL_PULL_USER=$USERNAME bash scripts/customer/create-pull-secret.sh \
  --context "$CTX" --namespace "$NS" --server "$HOSTREG" --repository orbital --plain-http 2>&1) || wrong_rc=$?
eq "$wrong_rc" 1 R2-wrong-token-exit
eq "$wrong_out" denied R2-wrong-token-denied
if kc -n "$NS" get secret ghcr-pull >/dev/null 2>&1; then echo "FAIL R2: a Secret was created for a denied token"; exit 1; fi
echo "ok: R2-denied-creates-no-secret"
# a valid login without Read on the package (here: a repository the user cannot read) is denied too
noread_rc=0
noread_out=$(printf %s "$PASS" | KUBECONFIG="$KC" ORBITAL_PULL_USER=$USERNAME bash scripts/customer/create-pull-secret.sh \
  --context "$CTX" --namespace "$NS" --server "$HOSTREG" --repository not-granted --plain-http 2>&1) || noread_rc=$?
eq "$noread_rc" 1 R2-no-package-read-exit
eq "$noread_out" denied R2-no-package-read-denied
good_out=$(printf %s "$PASS" | KUBECONFIG="$KC" ORBITAL_PULL_USER=$USERNAME bash scripts/customer/create-pull-secret.sh \
  --context "$CTX" --namespace "$NS" --server "$HOSTREG" --repository orbital --plain-http 2>&1)
eq "$(head -n1 <<<"$good_out")" ok R2-helper-ok
lacks "$good_out" "$PASS" R2-helper-output-has-no-token
eq "$(kc -n "$NS" get secret ghcr-pull -o jsonpath='{.type}')" kubernetes.io/dockerconfigjson R2-secret-type
# server-side apply: no last-applied annotation carrying the credential
eq "$(kc -n "$NS" get secret ghcr-pull -o jsonpath='{.metadata.annotations}')" "" R2-no-last-applied-annotation
# rotation: running the helper again updates the same Secret in place
good2=$(printf %s "$PASS" | KUBECONFIG="$KC" ORBITAL_PULL_USER=$USERNAME bash scripts/customer/create-pull-secret.sh \
  --context "$CTX" --namespace "$NS" --server "$HOSTREG" --repository orbital --plain-http 2>&1)
eq "$(head -n1 <<<"$good2")" ok R2-rotation-rerun-ok
h upgrade orbital charts/orbital -n "$NS" --reuse-values --set 'imagePullSecrets[0].name=ghcr-pull' >/dev/null
k wait --for=condition=Available deploy/orchestrator --timeout=240s >/dev/null
echo "ok: R2 (helper-made pull secret: orchestrator Available)"

# R3: the chart itself comes from the private registry: refused without login, installed after login
h uninstall orbital -n "$NS" --wait >/dev/null
h registry logout "$HOSTREG" >/dev/null 2>&1 || true
r3_rc=0
r3_out=$(h install orbital "oci://$HOSTREG/charts/orbital" --version "$CHART_VERSION" --plain-http -n "$NS" \
  "${BASE_SET[@]}" --set 'imagePullSecrets[0].name=ghcr-pull' 2>&1) || r3_rc=$?
if [ "$r3_rc" -eq 0 ]; then
  echo "FAIL R3: helm install succeeded without helm registry login"
  exit 1
fi
# refused for the right reason: the registry's auth challenge, not a typo or an unreachable registry
grep -Eqi '401|unauthorized|authorization|credential' <<<"$r3_out" || { echo "FAIL R3: install failed, but not with an authorization error"; redact <<<"$r3_out"; exit 1; }
echo "ok: R3-install-refused-without-login"
helm_login
h install orbital "oci://$HOSTREG/charts/orbital" --version "$CHART_VERSION" --plain-http -n "$NS" \
  "${BASE_SET[@]}" --set 'imagePullSecrets[0].name=ghcr-pull' >/dev/null
k wait --for=condition=Available deploy/orchestrator --timeout=240s >/dev/null
echo "ok: R3 (helm registry login, then oci install: orchestrator Available)"

# R4: the one-command bootstrap, Helm path, against a fresh namespace. The model key is a throwaway: the pod becomes
# Available without a working model (the status panel then reports the model error).
h uninstall orbital -n "$NS" --wait >/dev/null
h registry logout "$HOSTREG" >/dev/null 2>&1 || true
MODEL_KEY=sk-ant-$(openssl rand -hex 16)
BOOT=(--context "$CTX" --github-user "$USERNAME" --namespace orbital-boot --registry "$HOSTREG")
export ORBITAL_BOOTSTRAP_PLAIN_HTTP=1 ORBITAL_IMAGE_PATH=orbital ORBITAL_CHART_PATH=charts
mkdir -p "$TMP/boot-helm" "$TMP/boot-argo"
r4_out=$(printf '%s\n%s\n' "$PASS" "$MODEL_KEY" | KUBECONFIG="$KC" bash scripts/customer/orbital-bootstrap.sh "${BOOT[@]}" \
  --with-samples --out-dir "$TMP/boot-helm" 2>&1) || { echo "FAIL R4: bootstrap failed"; redact <<<"${r4_out//$MODEL_KEY/<redacted>}"; exit 1; }
eq "$(tail -n1 <<<"$r4_out")" ok R4-bootstrap-ok
lacks "$r4_out" "$PASS" R4-output-has-no-token
lacks "$r4_out" "$MODEL_KEY" R4-output-has-no-model-key
lacks "$(cat "$TMP/boot-helm/orbital-values.yaml")" "$MODEL_KEY" R4-values-have-no-model-key
lacks "$(h get values orbital -n orbital-boot -a -o yaml)" "$MODEL_KEY" R4-release-values-have-no-model-key
eq "$(kc -n orbital-boot get secret orbital-model-key -o jsonpath='{.data.api-key}' | base64 -d)" "$MODEL_KEY" R4-model-key-secret
eq "$(kc -n orbital-boot get secret orbital-read-auth -o jsonpath='{.data.username}' | base64 -d)" orbital R4-login-secret
eq "$(kc -n orbital-boot get secret orbital-read-auth -o jsonpath='{.data.password}' | base64 -d | wc -c | tr -d ' ')" 32 R4-login-password-length
eq "$(kc get namespace orbital-samples -o jsonpath='{.metadata.labels.orbital\.dev/sample}')" true R4-samples-applied
kc -n orbital-boot wait --for=condition=Available deploy/orchestrator --timeout=240s >/dev/null
echo "ok: R4 (bootstrap, Helm path: one command to an Available orchestrator, with read auth and the samples)"

# R5: the Argo CD path. No Argo CD runs here: the namespace stands in for it, and the Application's valuesObject is
# rendered offline (helm template cannot lookup, exactly like Argo CD's repo server) and applied.
h uninstall orbital -n orbital-boot --wait >/dev/null
kc create namespace argocd >/dev/null
r5_out=$(printf '%s\n%s\n' "$PASS" "$MODEL_KEY" | KUBECONFIG="$KC" bash scripts/customer/orbital-bootstrap.sh "${BOOT[@]}" \
  --argocd --out-dir "$TMP/boot-argo" 2>&1) || { echo "FAIL R5: bootstrap --argocd failed"; redact <<<"${r5_out//$MODEL_KEY/<redacted>}"; exit 1; }
lacks "$r5_out" "$PASS" R5-output-has-no-token
APP="$TMP/boot-argo/orbital-application.yaml"
lacks "$(cat "$APP")" "$PASS" R5-application-has-no-token
eq "$(kc -n argocd get secret orbital-ghcr-charts -o jsonpath='{.metadata.labels.argocd\.argoproj\.io/secret-type}')" repository R5-repo-secret-label
eq "$(kc -n argocd get secret orbital-ghcr-charts -o jsonpath='{.data.enableOCI}' | base64 -d)" true R5-repo-secret-oci
yq '.spec.source.helm.valuesObject' "$APP" > "$TMP/argo-values.yaml"
# the bootstrap logged Helm out after R4 and the --argocd path never logs in; Argo CD reads with its repository Secret
helm_login
h template orbital "oci://$HOSTREG/charts/orbital" --version "$(yq '.spec.source.targetRevision' "$APP")" --plain-http \
  -n orbital-boot -f "$TMP/argo-values.yaml" > "$TMP/argo-render.yaml"
kc -n orbital-boot apply -f "$TMP/argo-render.yaml" >/dev/null
kc -n orbital-boot wait --for=condition=Available deploy/orchestrator --timeout=240s >/dev/null
echo "ok: R5 (bootstrap, Argo CD path: offline render of the Application values is Available)"

echo "check-private-registry-kind: all scenarios passed"
