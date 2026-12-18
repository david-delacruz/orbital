#!/usr/bin/env bash
# One-command Orbital install for a beta tester (install kit, next to create-pull-secret.sh).
#
#   bash orbital-bootstrap.sh --context <kube-context> --github-user <user>                  # helm install
#   bash orbital-bootstrap.sh --context <kube-context> --github-user <user> --argocd [--apply] # Argo CD Application
#
# It asks for two secrets without echoing them (or reads them from stdin, one per line, when stdin is a pipe):
#   1. the GitHub token (classic PAT, only read:packages) that reads the private Orbital packages
#   2. the model API key (Anthropic by default; --provider openai --model <id> for OpenAI)
# Then it:
#   - creates the namespace, the image pull Secret (through create-pull-secret.sh, which first proves the token can
#     read the Orbital image), the model key Secret `orbital-model-key` and the control-room login Secret
#     `orbital-read-auth` (user `orbital`, a random password, kept on rerun; read auth also enables "Scan all")
#   - --with-samples: applies orbital-samples.yaml (harmless sample incidents in namespace orbital-samples) before the
#     install, so the first scan has something to explain
#   - writes the values file (no secrets in it), and
#   - helm mode: logs Helm in to the registry, runs `helm upgrade --install --wait`, logs Helm out again
#   - --argocd: creates the Argo CD repository Secret for the OCI chart, detects the API server addresses (Argo CD
#     cannot read the cluster at render time, ADR 0012) and writes orbital-application.yaml; --apply applies it.
# Secrets travel over stdin only: never on a command line, never echoed, never written to a file. Rerunning it is safe
# (server-side apply, helm upgrade --install). Exit codes: 0 done; 1 a step failed; 2 usage error.
set -euo pipefail
set +x +a

ORBITAL_VERSION=${ORBITAL_VERSION:-0.7.0}
# A registry mirror keeps the GHCR paths (<registry>/david-delacruz/orbital and <registry>/david-delacruz/charts/orbital). The two path
# variables and ORBITAL_BOOTSTRAP_PLAIN_HTTP=1 (credentials sent unencrypted) exist for the local-registry test only.
REGISTRY=ghcr.io
IMAGE_PATH=${ORBITAL_IMAGE_PATH:-david-delacruz/orbital}
CHART_PATH=${ORBITAL_CHART_PATH:-david-delacruz/charts}
PLAIN_HTTP=${ORBITAL_BOOTSTRAP_PLAIN_HTTP:-0}
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  cat >&2 <<'EOF'
usage: orbital-bootstrap.sh --context <ctx> --github-user <user> [--namespace orbital] [--provider anthropic|openai]
                            [--model <id>] [--argocd [--argocd-namespace argocd] [--apply]] [--out-dir .]
                            [--version X.Y.Z] [--registry ghcr.io] [--with-samples]
  --context           kubectl context to install into (required, never defaulted)
  --github-user       the GitHub user the maintainer granted Read on the Orbital packages (required)
  --namespace         release namespace (default orbital)
  --release           Helm release and Argo CD Application name (default orbital); use another name for a second
                      install in the same cluster, whose cluster-wide RBAC is named after the release
  --provider          model provider for the verdicts and triage: anthropic (default) or openai
  --model             verdict model (required for openai; anthropic defaults to claude-sonnet-5-5)
  --argocd            do not run helm; create the Argo CD repository Secret and write orbital-application.yaml
  --argocd-namespace  namespace Argo CD runs in (default argocd)
  --apply             with --argocd: also kubectl apply the Application (otherwise commit the file to your GitOps repo)
  --out-dir           where to write orbital-values.yaml / orbital-application.yaml (default: current directory)
  --version           chart version (default the version this kit was released with)
  --registry          registry host for a mirror of the Orbital image and chart (default ghcr.io)
  --with-samples      also apply orbital-samples.yaml (sample incidents in namespace orbital-samples; remove them with
                      kubectl delete -f orbital-samples.yaml)
Secrets: prompted without echo on a terminal, or two lines on stdin (GitHub token, then model key).
EOF
  exit 2
}
die_usage() { echo "error: $1" >&2; usage; }
die() { echo "error: $1" >&2; exit 1; }
step() { printf '\n==> %s\n' "$1" >&2; }

CONTEXT="" GH_USER="" NAMESPACE=orbital RELEASE=orbital PROVIDER=anthropic MODEL="" ARGOCD=0 ARGO_NS=argocd APPLY=0 OUT_DIR=. SAMPLES=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --context | --github-user | --namespace | --release | --provider | --model | --argocd-namespace | --out-dir | --version | --registry)
      [ "$#" -ge 2 ] && [ "${2#--}" = "$2" ] || die_usage "$1 needs a value"
      case "$1" in
        --context) CONTEXT=$2 ;;
        --github-user) GH_USER=$2 ;;
        --namespace) NAMESPACE=$2 ;;
        --release) RELEASE=$2 ;;
        --provider) PROVIDER=$2 ;;
        --model) MODEL=$2 ;;
        --argocd-namespace) ARGO_NS=$2 ;;
        --out-dir) OUT_DIR=$2 ;;
        --version) ORBITAL_VERSION=$2 ;;
        --registry) REGISTRY=$2 ;;
      esac
      shift 2
      ;;
    --argocd) ARGOCD=1; shift ;;
    --apply) APPLY=1; shift ;;
    --with-samples) SAMPLES=1; shift ;;
    -h | --help) usage ;;
    *) die_usage "unknown argument '$1'" ;;
  esac
done

# Allowed characters only: these values end up in YAML and in kubectl/helm arguments.
valid() { case "$1" in "" | *[!A-Za-z0-9._-]*) return 1 ;; *) return 0 ;; esac; }
[ -n "$CONTEXT" ] || die_usage "--context is required"
case "$CONTEXT" in *[[:space:]]* | -*) die_usage "--context has unexpected characters" ;; esac
[ -n "$GH_USER" ] || die_usage "--github-user is required"
valid "$GH_USER" || die_usage "--github-user has characters outside A-Za-z0-9._-"
valid "$NAMESPACE" || die_usage "--namespace has characters outside A-Za-z0-9._-"
grep -Eq '^[a-z0-9]([a-z0-9-]{0,51}[a-z0-9])?$' <<<"$RELEASE" || die_usage "--release must be lowercase letters, digits and -, at most 53"
valid "$ARGO_NS" || die_usage "--argocd-namespace has characters outside A-Za-z0-9._-"
case "$REGISTRY" in "" | *[!A-Za-z0-9.:_-]*) die_usage "--registry has characters outside A-Za-z0-9.:_-" ;; esac
case "$IMAGE_PATH/$CHART_PATH" in /* | */ | *//* | *[!A-Za-z0-9._/-]*) die_usage "ORBITAL_IMAGE_PATH/ORBITAL_CHART_PATH has unexpected characters" ;; esac
grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$' <<<"$ORBITAL_VERSION" || die_usage "--version must be X.Y.Z"
case "$PROVIDER" in
  anthropic) ;;
  openai) [ -n "$MODEL" ] || die_usage "--provider openai needs --model" ;;
  *) die_usage "--provider must be anthropic or openai (for an in-cluster model see docs/model-providers.md)" ;;
esac
[ -z "$MODEL" ] || valid "$MODEL" || die_usage "--model has characters outside A-Za-z0-9._-"
[ "$APPLY" = 0 ] || [ "$ARGOCD" = 1 ] || die_usage "--apply only goes with --argocd"
[ -d "$OUT_DIR" ] || die_usage "--out-dir $OUT_DIR is not a directory"
[ -f "$HERE/create-pull-secret.sh" ] || die "create-pull-secret.sh must sit next to this script (install kit)"
[ "$SAMPLES" = 0 ] || [ -f "$HERE/orbital-samples.yaml" ] || die "--with-samples needs orbital-samples.yaml next to this script (install kit)"

for bin in kubectl curl; do command -v "$bin" >/dev/null 2>&1 || die "'$bin' not found on PATH"; done
if [ "$ARGOCD" = 0 ]; then command -v helm >/dev/null 2>&1 || die "'helm' (3.8+) not found on PATH (or use --argocd)"; fi

# --- secrets -------------------------------------------------------------------------------------------------------
TOKEN="" MODEL_KEY=""
if [ -t 0 ]; then
  IFS= read -rs -p "GitHub token (classic, read:packages only): " TOKEN || true; echo >&2
  IFS= read -rs -p "$PROVIDER API key: " MODEL_KEY || true; echo >&2
else
  IFS= read -r TOKEN || true
  IFS= read -r MODEL_KEY || true
fi
[ -n "$TOKEN" ] || die_usage "no GitHub token given"
[ -n "$MODEL_KEY" ] || die_usage "no model API key given"
valid "$TOKEN" || die_usage "the GitHub token has characters outside A-Za-z0-9._-"
valid "$MODEL_KEY" || die_usage "the model API key has characters outside A-Za-z0-9._-"

K=(kubectl --context "$CONTEXT")
"${K[@]}" version --request-timeout=15s >/dev/null 2>&1 || die "cannot reach the cluster of context '$CONTEXT'"
if [ "$ARGOCD" = 1 ]; then
  "${K[@]}" get namespace "$ARGO_NS" >/dev/null 2>&1 || die "namespace $ARGO_NS not found: is Argo CD installed (--argocd-namespace)?"
fi

# --- namespace + Secrets -------------------------------------------------------------------------------------------
step "Namespace $NAMESPACE"
"${K[@]}" create namespace "$NAMESPACE" --dry-run=client -o yaml |
  "${K[@]}" apply --server-side --field-manager=orbital-bootstrap -f - >&2

step "Image pull Secret ghcr-pull (checks that $GH_USER can read the Orbital image)"
PS_ARGS=(--context "$CONTEXT" --namespace "$NAMESPACE" --server "$REGISTRY" --repository "$IMAGE_PATH")
[ "$PLAIN_HTTP" != 1 ] || PS_ARGS+=(--plain-http)
printf '%s\n' "$TOKEN" | ORBITAL_PULL_USER=$GH_USER bash "$HERE/create-pull-secret.sh" "${PS_ARGS[@]}" >&2 \
  || die "the registry refused the token for $GH_USER: is the user granted on both packages, and does the token have read:packages?"

step "Model key Secret orbital-model-key"
printf '%s' "$MODEL_KEY" |
  "${K[@]}" -n "$NAMESPACE" create secret generic orbital-model-key --from-file=api-key=/dev/stdin --dry-run=client -o yaml |
  "${K[@]}" -n "$NAMESPACE" apply --server-side --field-manager=orbital-bootstrap --force-conflicts -f - >&2

# The control-room login. Kept when it already exists, so a rerun never changes a password someone uses.
if "${K[@]}" -n "$NAMESPACE" get secret orbital-read-auth >/dev/null 2>&1; then
  step "Control-room login Secret orbital-read-auth exists; kept"
else
  step "Control-room login Secret orbital-read-auth (user orbital, random password)"
  # 32 characters from the kernel's random source; the server needs at least 16.
  { LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 32 || true; } |
    "${K[@]}" -n "$NAMESPACE" create secret generic orbital-read-auth --from-literal=username=orbital \
      --from-file=password=/dev/stdin --dry-run=client -o yaml |
    "${K[@]}" -n "$NAMESPACE" apply --server-side --field-manager=orbital-bootstrap -f - >&2
fi

if [ "$SAMPLES" = 1 ]; then
  step "Sample incidents in namespace orbital-samples (remove: kubectl --context $CONTEXT delete -f orbital-samples.yaml)"
  "${K[@]}" apply --server-side --field-manager=orbital-bootstrap -f "$HERE/orbital-samples.yaml" >&2
fi

# --- values --------------------------------------------------------------------------------------------------------
# The API server addresses: helm install detects them itself; an Argo CD render cannot (ADR 0012), so they are written
# into the values. ClusterIP plus every endpoint address of default/kubernetes, /32 (IPv6 /128).
api_cidrs() {
  local ip out=""
  for ip in $("${K[@]}" get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}') \
    $("${K[@]}" get endpointslice -n default -l kubernetes.io/service-name=kubernetes -o jsonpath='{.items[*].endpoints[*].addresses[*]}'); do
    case "$ip" in *[!0-9A-Fa-f.:]* | "") continue ;; *:*) ip="$ip/128" ;; *) ip="$ip/32" ;; esac
    case "$out" in *"\"$ip\""*) ;; *) out="${out:+$out, }\"$ip\"" ;; esac
  done
  printf '%s' "$out"
}

# values_body <indent>: the values, shared by the Helm values file and the Argo CD valuesObject. No secrets.
values_body() {
  local p=$1
  printf '%smodels:\n%s  byo:\n%s    provider: %s\n' "$p" "$p" "$p" "$PROVIDER"
  [ -z "$MODEL" ] || printf '%s    model: %s\n' "$p" "$MODEL"
  printf '%s    existingSecret: orbital-model-key\n' "$p"
  printf '%simagePullSecrets:\n%s  - name: ghcr-pull\n' "$p" "$p"
  printf '%sserver:\n%s  readAuth:\n%s    enabled: true\n%s    basic:\n%s      existingSecret: orbital-read-auth\n' "$p" "$p" "$p" "$p" "$p"
  if [ "$REGISTRY/$IMAGE_PATH" != ghcr.io/david-delacruz/orbital ]; then
    printf '%simage:\n%s  repository: %s\n' "$p" "$p" "$REGISTRY/$IMAGE_PATH"
  fi
  if [ -n "${CIDRS:-}" ]; then
    printf '%snetwork:\n%s  apiServer:\n%s    cidrs: [%s]   # from default/kubernetes; rerun the bootstrap if they change\n' "$p" "$p" "$p" "$CIDRS"
  fi
}

CHART_REPO=$REGISTRY/$CHART_PATH
HELM_TLS=()
[ "$PLAIN_HTTP" != 1 ] || HELM_TLS=(--plain-http)
if [ "$ARGOCD" = 0 ]; then
  VALUES="$OUT_DIR/orbital-values.yaml"
  values_body "" > "$VALUES"
  step "Values written to $VALUES"

  step "helm upgrade --install $RELEASE $ORBITAL_VERSION (waits until the pods are ready)"
  LOGIN_TLS=()
  if [ "$PLAIN_HTTP" = 1 ]; then
    # test-only plain-http registry: --insecure alone keeps https on Helm 3.18+; --plain-http exists only on newer Helm
    LOGIN_TLS=(--insecure)
    if helm registry login --help 2>/dev/null | grep -q -- '--plain-http'; then LOGIN_TLS+=(--plain-http); fi
  fi
  printf '%s' "$TOKEN" | helm registry login "$REGISTRY" "${LOGIN_TLS[@]}" -u "$GH_USER" --password-stdin >&2 || die "helm registry login failed"
  trap 'helm registry logout "$REGISTRY" >/dev/null 2>&1 || true' EXIT
  helm --kube-context "$CONTEXT" upgrade --install "$RELEASE" "oci://$CHART_REPO/orbital" --version "$ORBITAL_VERSION" "${HELM_TLS[@]}" \
    -n "$NAMESPACE" -f "$VALUES" --wait --timeout 10m >&2 || die "helm install failed: kubectl --context $CONTEXT -n $NAMESPACE get pods"
  helm registry logout "$REGISTRY" >/dev/null 2>&1 || true
  trap - EXIT
else
  step "Argo CD repository Secret $RELEASE-ghcr-charts in $ARGO_NS (the same token, read:packages only)"
  printf 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: %s-ghcr-charts\n  namespace: %s\n  labels:\n    argocd.argoproj.io/secret-type: repository\nstringData:\n  type: helm\n  name: %s\n  url: %s\n  enableOCI: "true"\n  username: %s\n  password: %s\n' \
    "$RELEASE" "$ARGO_NS" "$RELEASE" "$CHART_REPO" "$GH_USER" "$TOKEN" |
    "${K[@]}" apply --server-side --field-manager=orbital-bootstrap --force-conflicts -f - >&2

  CIDRS=$(api_cidrs)
  [ -n "$CIDRS" ] || die "could not read the API server addresses from Service/EndpointSlice default/kubernetes"
  APP="$OUT_DIR/orbital-application.yaml"
  {
    printf 'apiVersion: argoproj.io/v1alpha1\nkind: Application\nmetadata:\n  name: %s\n  namespace: %s\n' "$RELEASE" "$ARGO_NS"
    printf 'spec:\n  project: default\n  source:\n    repoURL: %s\n    chart: orbital\n    targetRevision: %s\n' "$CHART_REPO" "$ORBITAL_VERSION"
    printf '    helm:\n      releaseName: %s\n      valuesObject:\n' "$RELEASE"
    values_body "        "
    printf '  destination:\n    server: https://kubernetes.default.svc\n    namespace: %s\n' "$NAMESPACE"
    printf '  syncPolicy:\n    automated: { prune: true, selfHeal: true }\n    syncOptions: [CreateNamespace=true]\n'
  } > "$APP"
  step "Application written to $APP (no secrets in it; safe to commit)"
  if [ "$APPLY" = 1 ]; then
    "${K[@]}" apply -f "$APP" >&2
    step "Applied. Argo CD syncs it within a few minutes: kubectl --context $CONTEXT -n $ARGO_NS get application $RELEASE"
  else
    echo "Next: commit $APP to your GitOps repository, or run: kubectl --context $CONTEXT apply -f $APP" >&2
  fi
fi
unset TOKEN MODEL_KEY

cat >&2 <<EOF

Open the control room:
  kubectl --context $CONTEXT -n $NAMESPACE port-forward svc/orbital-server 8080:80   # then http://localhost:8080
Log in as orbital. The password:
  kubectl --context $CONTEXT -n $NAMESPACE get secret orbital-read-auth -o jsonpath='{.data.password}' | base64 -d; echo
The first scan starts when the pod starts; the status panel says what Orbital is doing until the first verdict.
"Scan all" in the control room starts another one (the daily spend cap still applies).
EOF
echo ok
