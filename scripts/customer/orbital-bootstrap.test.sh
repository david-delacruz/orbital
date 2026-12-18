#!/usr/bin/env bash
# Kind-free test of scripts/customer/orbital-bootstrap.sh. Nothing here touches a cluster, a registry or the network:
# `kubectl`, `helm` and `curl` are stubs on PATH that record their argv, environment and stdin. The two secrets are fakes.
# Properties under test: both secrets travel over stdin only (never on an argv, in stdout/stderr, in the environment the
# tools see, or in a written file); the Helm path installs the pinned chart with the generated values; the Argo CD path
# writes an Application that renders offline (API server addresses filled in); usage errors exit 2.
# When helm (and yq) are on PATH, the generated values and the Application's valuesObject are rendered with the real
# chart, as Argo CD would (no cluster access).
# shellcheck disable=SC2016,SC2015  # stub bodies are single-quoted on purpose; A && B || fail is intended
set -euo pipefail
cd "$(dirname "$0")/../.."
B=$PWD/scripts/customer/orbital-bootstrap.sh
T=$(mktemp -d)
trap '[ -n "${KEEP_T:-}" ] || rm -rf "$T"' EXIT

fail() { echo "FAIL: $1"; exit 1; }
ok() { echo "ok: $1"; }

FAKE_TOKEN="ghp_FAKE$(date +%s)tokenABCDEF0123456789"
FAKE_KEY="sk-ant-api03-FAKE$(date +%s)_key-0123456789"
CHART_VERSION=$(awk -F': *' '$1=="version"{print $2;exit}' charts/orbital/Chart.yaml)
REAL_HELM=$(command -v helm || true)
REAL_YQ=$(command -v yq || true)

mkdir -p "$T/bin"
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIR/curl.argv"
env >> "$STUB_DIR/curl.env"
cat >> "$STUB_DIR/curl.stdin"
echo "${CURL_CODE:-200}"
EOF
# kubectl stub: answers the API-server lookups, echoes a marker for client dry-runs, and saves every apply's stdin
cat > "$T/bin/kubectl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIR/kubectl.argv"
env >> "$STUB_DIR/kubectl.env"
# the two ends of a pipeline run at the same time, so each saved stdin gets its own unique file
f=$(mktemp "$STUB_DIR/kubectl.stdin.XXXXXX")
case " $* " in
  *" version "*) exit "${KUBECTL_VERSION_RC:-0}" ;;
  *" get svc kubernetes "*) printf '10.96.0.1' ;;
  *" get endpointslice "*) printf '172.18.0.2 172.18.0.2 fd00::1' ;;
  *" get namespace "*) exit "${KUBECTL_NS_RC:-0}" ;;
  *" get secret orbital-read-auth"*) exit "${KUBECTL_READAUTH_RC:-1}" ;;
  *" create "*) cat > "$f"; echo "kind: Secret # marker" ;;
  *" apply "*) cat > "$f"; echo applied ;;
esac
EOF
cat > "$T/bin/helm" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIR/helm.argv"
env >> "$STUB_DIR/helm.env"
case " $* " in *" login "*) cat > "$STUB_DIR/helm.stdin.login" ;; esac
exit 0
EOF
chmod +x "$T/bin/curl" "$T/bin/kubectl" "$T/bin/helm"

# run_b <stdin> [args...]: runs the bootstrap with the stubs in a fresh out dir; sets RC, OUT, ERR
run_b() {
  local input=$1
  shift
  rm -rf "$T/out.d" "$T"/*.argv "$T"/*.env "$T"/*.stdin*
  mkdir -p "$T/out.d"
  RC=0
  printf '%s' "$input" | STUB_DIR=$T PATH="$T/bin:$PATH" bash "$B" --out-dir "$T/out.d" "$@" > "$T/out" 2> "$T/err" || RC=$?
  OUT=$(cat "$T/out")
  ERR=$(cat "$T/err")
}
b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
no_secret_anywhere() {
  local f needle
  for f in "$T/out" "$T/err" "$T"/*.argv "$T"/*.env "$T"/out.d/*; do
    [ -f "$f" ] || continue
    for needle in "$FAKE_TOKEN" "$FAKE_KEY" "$(b64 "$FAKE_KEY")"; do
      ! grep -qF -- "$needle" "$f" || fail "$1: a secret appears in $(basename "$f")"
    done
  done
}
# stdin_with <needle>: the kubectl stdin file that holds the needle (exactly one expected)
stdin_with() { grep -lF -- "$1" "$T"/kubectl.stdin.* 2>/dev/null || true; }

[ -f "$B" ] || fail "$B does not exist"

# 0. the kit's default version is the chart's version (the release check pins it too)
grep -qF "ORBITAL_VERSION=\${ORBITAL_VERSION:-$CHART_VERSION}" "$B" || fail "default ORBITAL_VERSION is not $CHART_VERSION"
ok "default chart version is $CHART_VERSION"

# 1. Helm path, secrets on stdin
run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context ctx-a --github-user octo-tester
[ "$RC" = 0 ] || fail "helm path: exit $RC ($ERR)"
[ "$OUT" = ok ] || fail "helm path: stdout is '$OUT', want ok"
no_secret_anywhere "helm path"
ok "helm path exits 0 and no secret is on any argv, in stdout/stderr, the tools' environment or a written file"

# every kubectl call names the context explicitly
while IFS= read -r line; do
  case "$line" in "--context ctx-a "*) ;; *) fail "kubectl call without --context ctx-a: $line" ;; esac
done < "$T/kubectl.argv"
grep -qE -- '^--context ctx-a create namespace orbital --dry-run=client -o yaml$' "$T/kubectl.argv" || fail "namespace not created"
grep -qE -- '^--context ctx-a -n orbital create secret generic ghcr-pull ' "$T/kubectl.argv" || fail "pull secret not created via create-pull-secret.sh"
grep -qF -- 'user = "octo-tester:' "$T/curl.stdin" || fail "registry check did not use the GitHub user"
grep -qF -- "https://ghcr.io/v2/david-delacruz/orbital/tags/list" "$T/curl.stdin" || fail "registry check did not read the Orbital image package"
grep -qE -- '^--context ctx-a -n orbital create secret generic orbital-model-key --from-file=api-key=/dev/stdin --dry-run=client -o yaml$' "$T/kubectl.argv" \
  || fail "model key Secret not created from stdin"
[ "$(cat "$(stdin_with "$FAKE_KEY")")" = "$FAKE_KEY" ] || fail "model key on kubectl's stdin is not exactly the key"
ok "namespace, pull secret (registry-checked) and model key Secret are created with the secrets on stdin"

V="$T/out.d/orbital-values.yaml"
[ -f "$V" ] || fail "values file not written"
grep -qx '    provider: anthropic' "$V" && grep -qx '    existingSecret: orbital-model-key' "$V" && grep -qx '  - name: ghcr-pull' "$V" \
  || fail "values file lacks provider/existingSecret/imagePullSecrets: $(cat "$V")"
! grep -q 'apiServer' "$V" || fail "helm values pin the API server (helm install detects it)"
! grep -q 'repository:' "$V" || fail "helm values override the image for the default registry"
cp "$V" "$T/helm-values.yaml"
grep -qx '  readAuth:' "$V" && grep -qx '      existingSecret: orbital-read-auth' "$V" || fail "values file does not turn on read auth"
ok "values file: anthropic, existingSecret, pull secret, read auth, API server left to auto-detection"

# the login Secret: user orbital, a 32-character password made in-process, on kubectl's stdin only
grep -qE -- '^--context ctx-a -n orbital create secret generic orbital-read-auth --from-literal=username=orbital --from-file=password=/dev/stdin --dry-run=client -o yaml$' "$T/kubectl.argv" \
  || fail "read-auth Secret not created with the password from stdin"
pw=""
for f in "$T"/kubectl.stdin.*; do
  if grep -Eqx '[A-Za-z0-9]{32}' "$f" 2>/dev/null && [ "$(wc -c < "$f" | tr -d ' ')" = 32 ]; then pw=$(cat "$f"); fi
done
[ -n "$pw" ] || fail "no 32-character password reached kubectl's stdin"
for f in "$T/out" "$T/err" "$T"/*.argv "$T"/out.d/*; do ! grep -qF -- "$pw" "$f" || fail "the password appears in $(basename "$f")"; done
! grep -qF -- 'orbital-samples' "$T/kubectl.argv" || fail "samples applied without --with-samples"
ok "the login Secret gets a random 32-character password over stdin; it is printed nowhere"

grep -qE -- "^registry login ghcr.io -u octo-tester --password-stdin$" "$T/helm.argv" || fail "helm registry login not via --password-stdin"
[ "$(cat "$T/helm.stdin.login")" = "$FAKE_TOKEN" ] || fail "helm login stdin is not exactly the token"
grep -qE -- "^--kube-context ctx-a upgrade --install orbital oci://ghcr.io/david-delacruz/charts/orbital --version $CHART_VERSION -n orbital -f $T/out.d/orbital-values.yaml --wait --timeout 10m$" "$T/helm.argv" \
  || fail "helm upgrade --install call is not as expected: $(cat "$T/helm.argv")"
grep -qE -- '^registry logout ghcr.io$' "$T/helm.argv" || fail "helm registry logout not run"
ok "helm logs in over stdin, installs the pinned OCI chart with --wait, and logs out"

# 1b. rerun with an existing login Secret keeps it; --with-samples applies the samples before the install
KUBECTL_READAUTH_RC=0 run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context ctx-a --github-user u --with-samples
[ "$RC" = 0 ] || fail "rerun/samples: exit $RC ($ERR)"
! grep -qF -- 'create secret generic orbital-read-auth' "$T/kubectl.argv" || fail "an existing login Secret was replaced"
grep -qE -- "^--context ctx-a apply --server-side --field-manager=orbital-bootstrap -f $PWD/scripts/customer/orbital-samples.yaml$" "$T/kubectl.argv" \
  || fail "--with-samples did not apply orbital-samples.yaml"
ok "an existing login Secret is kept; --with-samples applies the sample incidents"

# 2. options: openai + model, namespace, mirror registry
run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context c --github-user u --namespace obs --provider openai --model gpt-5 --registry mirror.example:5000
[ "$RC" = 0 ] || fail "openai/mirror: exit $RC ($ERR)"
grep -qx '    provider: openai' "$T/out.d/orbital-values.yaml" && grep -qx '    model: gpt-5' "$T/out.d/orbital-values.yaml" || fail "openai values"
grep -qx '  repository: mirror.example:5000/david-delacruz/orbital' "$T/out.d/orbital-values.yaml" || fail "mirror image repository not set"
grep -qF -- "oci://mirror.example:5000/david-delacruz/charts/orbital" "$T/helm.argv" || fail "mirror chart not used"
grep -qF -- "https://mirror.example:5000/v2/david-delacruz/orbital/tags/list" "$T/curl.stdin" || fail "mirror not registry-checked"
grep -qE -- '^--context c -n obs create secret generic orbital-model-key ' "$T/kubectl.argv" || fail "--namespace ignored"
no_secret_anywhere "openai/mirror"
ok "--provider openai --model, --namespace and --registry are honoured"

# 3. Argo CD path
run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context ctx-a --github-user octo-tester --argocd
[ "$RC" = 0 ] || fail "argocd path: exit $RC ($ERR)"
[ ! -f "$T/helm.argv" ] || fail "argocd path ran helm"
A="$T/out.d/orbital-application.yaml"
[ -f "$A" ] || fail "Application not written"
no_secret_anywhere "argocd path"
repo=$(stdin_with "argocd.argoproj.io/secret-type: repository")
[ -n "$repo" ] || fail "no Argo CD repository Secret applied"
grep -qx "  password: $FAKE_TOKEN" "$repo" && grep -qx '  url: ghcr.io/david-delacruz/charts' "$repo" && grep -qx '  enableOCI: "true"' "$repo" \
  && grep -qx '  type: helm' "$repo" && grep -qx '  namespace: argocd' "$repo" || fail "repository Secret shape: $(sed 's/password: .*/password: <redacted>/' "$repo")"
grep -qE -- '^--context ctx-a apply --server-side --field-manager=orbital-bootstrap --force-conflicts -f -$' "$T/kubectl.argv" || fail "repository Secret not server-side applied"
grep -qx "    targetRevision: $CHART_VERSION" "$A" || fail "Application targetRevision is not $CHART_VERSION"
grep -qx '    repoURL: ghcr.io/david-delacruz/charts' "$A" && grep -qx '    chart: orbital' "$A" || fail "Application source"
grep -qF -- 'cidrs: ["10.96.0.1/32", "172.18.0.2/32", "fd00::1/128"]' "$A" || fail "API server CIDRs not detected/deduplicated: $(grep cidrs "$A")"
! grep -qE -- '^--context ctx-a apply -f ' "$T/kubectl.argv" || fail "Application applied without --apply"
cp "$A" "$T/application.yaml"
ok "argocd path: repository Secret (token on stdin), Application pinned to $CHART_VERSION with detected API server CIDRs, not applied"

run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context ctx-a --github-user u --argocd --apply --argocd-namespace gitops
[ "$RC" = 0 ] || fail "argocd --apply: exit $RC ($ERR)"
grep -qE -- "^--context ctx-a apply -f $T/out.d/orbital-application.yaml$" "$T/kubectl.argv" || fail "--apply did not apply the Application"
grep -qx '  namespace: gitops' "$T/out.d/orbital-application.yaml" || fail "--argocd-namespace ignored"
ok "--apply applies the Application; --argocd-namespace is honoured"

# --release: a second install in the same cluster gets its own release, Application and repository Secret names
grep -qx '  name: orbital' "$T/application.yaml" && grep -qx '      releaseName: orbital' "$T/application.yaml" || fail "default Application/release name is not orbital"
run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context c --github-user u --namespace orbital-customer --release orbital-customer
[ "$RC" = 0 ] || fail "--release helm: exit $RC ($ERR)"
grep -qE -- "^--kube-context c upgrade --install orbital-customer oci://ghcr.io/david-delacruz/charts/orbital --version $CHART_VERSION -n orbital-customer " "$T/helm.argv" \
  || fail "--release not used for the Helm release: $(grep upgrade "$T/helm.argv")"
run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context c --github-user u --namespace orbital-customer --release orbital-customer --argocd
[ "$RC" = 0 ] || fail "--release argocd: exit $RC ($ERR)"
A="$T/out.d/orbital-application.yaml"
grep -qx '  name: orbital-customer' "$A" && grep -qx '      releaseName: orbital-customer' "$A" && grep -qx '    namespace: orbital-customer' "$A" \
  || fail "--release not used in the Application: $(head -12 "$A")"
repo=$(stdin_with "argocd.argoproj.io/secret-type: repository")
grep -qx '  name: orbital-customer-ghcr-charts' "$repo" && grep -qx '  name: orbital-customer' "$repo" || fail "--release not used for the repository Secret"
no_secret_anywhere "--release"
ok "--release names the Helm release, the Application and the Argo CD repository Secret"

KUBECTL_NS_RC=1 run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context c --github-user u --argocd
[ "$RC" = 1 ] || fail "missing Argo CD namespace: exit $RC, want 1"
! grep -qE -- ' (create|apply) ' "$T/kubectl.argv" || fail "missing Argo CD namespace: objects were still created"
ok "a missing Argo CD namespace fails before anything is created"

# 4. failures and usage errors
CURL_CODE=403 run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context c --github-user u
[ "$RC" = 1 ] || fail "registry refusal: exit $RC, want 1"
[ ! -f "$T/helm.argv" ] || fail "registry refusal still ran helm"
no_secret_anywhere "registry refusal"
ok "a registry refusal stops before helm and leaks nothing"

KUBECTL_VERSION_RC=1 run_b "$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")" --context c --github-user u
[ "$RC" = 1 ] || fail "unreachable cluster: exit $RC, want 1"
ok "an unreachable cluster fails with exit 1"

usage_case() {
  local label=$1 input=$2
  shift 2
  run_b "$input" "$@"
  [ "$RC" = 2 ] || fail "$label: exit $RC, want 2"
  [ ! -f "$T/kubectl.argv" ] || fail "$label: kubectl was called"
  no_secret_anywhere "$label"
}
GOOD="$(printf '%s\n%s\n' "$FAKE_TOKEN" "$FAKE_KEY")"
usage_case "no --context" "$GOOD" --github-user u
usage_case "no --github-user" "$GOOD" --context c
usage_case "openai without model" "$GOOD" --context c --github-user u --provider openai
usage_case "unknown provider" "$GOOD" --context c --github-user u --provider gemini
usage_case "--apply without --argocd" "$GOOD" --context c --github-user u --apply
usage_case "--release with capitals" "$GOOD" --context c --github-user u --release Orbital
usage_case "--release too long" "$GOOD" --context c --github-user u --release "$(printf "a%.0s" $(seq 1 54))"
usage_case "hostile user" "$GOOD" --context c --github-user 'a"b'
usage_case "hostile registry" "$GOOD" --context c --github-user u --registry 'r/x'
usage_case "bad version" "$GOOD" --context c --github-user u --version 1.2
usage_case "no model key" "$(printf '%s\n' "$FAKE_TOKEN")" --context c --github-user u
usage_case "hostile key" "$(printf '%s\n%s\n' "$FAKE_TOKEN" 'abc"; x')" --context c --github-user u
ok "usage errors exit 2 before any kubectl call and echo no secret"

# 5. the generated values render with the real chart (offline, as Argo CD renders)
if [ -n "$REAL_HELM" ] && [ -n "$REAL_YQ" ]; then
  "$REAL_HELM" template orbital charts/orbital -n orbital -f "$T/helm-values.yaml" --set 'network.apiServer.cidrs={10.96.0.1/32}' > "$T/r1.yaml" \
    || fail "helm values do not render"
  "$REAL_YQ" '.spec.source.helm.valuesObject' "$T/application.yaml" > "$T/argo-values.yaml"
  "$REAL_HELM" template orbital charts/orbital -n orbital -f "$T/argo-values.yaml" > "$T/r2.yaml" || fail "Argo CD valuesObject does not render offline"
  "$REAL_YQ" -e 'select(.kind == "Deployment" and .metadata.name == "orchestrator") | .spec.template.spec.imagePullSecrets[0].name == "ghcr-pull"' "$T/r2.yaml" >/dev/null \
    || fail "rendered Deployment lacks the ghcr-pull imagePullSecret"
  grep -qF -- '10.96.0.1/32' "$T/r2.yaml" || fail "rendered NetworkPolicy lacks the API server CIDR"
  if command -v kubeconform >/dev/null 2>&1; then
    kubeconform -strict -skip CiliumNetworkPolicy -summary "$T/r2.yaml" >/dev/null || fail "rendered Argo CD manifests fail kubeconform"
  fi
  ok "the Helm values and the Argo CD valuesObject render with the real chart, offline"
else
  echo "skip: helm or yq not on PATH, render check not run"
fi

echo "orbital-bootstrap.test: all passed"
