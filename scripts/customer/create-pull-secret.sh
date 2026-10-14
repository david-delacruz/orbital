#!/usr/bin/env bash
# Create (or update) the image pull Secret a customer needs for the private Orbital packages (ADR 0016).
#
#   export ORBITAL_PULL_USER=<your GitHub user name>
#   printf %s "$TOKEN" | bash create-pull-secret.sh --context <kube-context> --namespace <ns> [--name ghcr-pull] [--server ghcr.io] [--plain-http]
#
# The token (a classic PAT with only read:packages) is read from stdin and from nowhere else: there is no token flag
# and no token variable. It is never put on a command line, never echoed, and never written to a file. Both the registry
# check (curl --config -) and the Secret (kubectl --from-file=/dev/stdin) receive it over a pipe. set -x is forced off.
# Exit codes: 0 Secret applied; 1 the registry denied the credentials; 2 usage error.
set -euo pipefail
set +x

usage() {
  cat >&2 <<'EOF'
usage: printf %s "$TOKEN" | ORBITAL_PULL_USER=<github-user> create-pull-secret.sh --context <ctx> --namespace <ns> [--name ghcr-pull] [--server ghcr.io] [--plain-http]
  --context    kubectl context to write to (required, never defaulted)
  --namespace  namespace of the Secret (required, never defaulted)
  --name       Secret name (default ghcr-pull)
  --server     registry host (default ghcr.io)
  --plain-http check the registry over http instead of https (local test registries only: the check then sends the
               credentials unencrypted; never use it for ghcr.io)
The token is read from stdin only.
EOF
  exit 2
}
die_usage() {
  echo "error: $1" >&2
  usage
}

CONTEXT=""
NAMESPACE=""
NAME=ghcr-pull
SERVER=ghcr.io
SCHEME=https
while [ "$#" -gt 0 ]; do
  case "$1" in
    --context | --namespace | --name | --server)
      [ "$#" -ge 2 ] && [ "${2#--}" = "$2" ] || die_usage "$1 needs a value"
      case "$1" in
        --context) CONTEXT=$2 ;;
        --namespace) NAMESPACE=$2 ;;
        --name) NAME=$2 ;;
        --server) SERVER=$2 ;;
      esac
      shift 2
      ;;
    --plain-http)
      SCHEME=http
      shift
      ;;
    *) die_usage "unknown argument '$1'" ;;
  esac
done
[ -n "$CONTEXT" ] || die_usage "--context is required"
[ -n "$NAMESPACE" ] || die_usage "--namespace is required"
[ -n "${ORBITAL_PULL_USER:-}" ] || die_usage "set ORBITAL_PULL_USER to your GitHub user name"
USERNAME=$ORBITAL_PULL_USER

# Allowed characters only: the values are interpolated into a curl config and a JSON document, and an unexpected
# character (quote, newline, backslash) would be an injection. Nothing about a refused value is echoed.
valid() { case "$1" in "" | *[!A-Za-z0-9._-]*) return 1 ;; *) return 0 ;; esac; }
valid "$USERNAME" || die_usage "ORBITAL_PULL_USER has characters outside A-Za-z0-9._-"
valid "$NAME" || die_usage "--name has characters outside A-Za-z0-9._-"
case "$SERVER" in "" | *[!A-Za-z0-9.:_-]*) die_usage "--server has characters outside A-Za-z0-9.:_-" ;; esac

IFS= read -r TOKEN || true
[ -n "$TOKEN" ] || die_usage "no token on stdin (pipe it: printf %s \"\$TOKEN\" | create-pull-secret.sh ...)"
valid "$TOKEN" || die_usage "the token on stdin has characters outside A-Za-z0-9._-"

# probe <url>: HTTP status of GET <url> with basic auth; the credentials reach curl as a config on stdin (printf is a
# shell builtin, so they never appear in any process's argv). The response headers go to $HDRS.
HDRS=$(mktemp)
trap 'rm -f "$HDRS"' EXIT
probe() {
  printf 'user = "%s:%s"\nurl = "%s"\n' "$USERNAME" "$TOKEN" "$1" |
    curl -s -o /dev/null -D "$HDRS" -w '%{http_code}' --max-time 30 --config - || true
}

code=$(probe "$SCHEME://$SERVER/v2/")
if [ "$code" = 401 ]; then
  # GHCR answers /v2/ with a Bearer challenge: ask its token endpoint with the same credentials.
  realm=$(sed -n 's/.*[Bb]earer realm="\([^"]*\)".*/\1/p' "$HDRS" | head -n1 | tr -d '\r')
  service=$(sed -n 's/.*service="\([^"]*\)".*/\1/p' "$HDRS" | head -n1 | tr -d '\r')
  case "$realm" in
    "$SCHEME://$SERVER/"*)
      case "$service" in "" | *[!A-Za-z0-9.:_-]*) service=$SERVER ;; esac
      code=$(probe "$realm?service=$service")
      ;;
  esac
fi
if [ "$code" != 200 ]; then
  echo denied
  exit 1
fi
echo ok

# The Secret: the dockerconfigjson is built in-process and handed to kubectl on stdin (printf is a builtin).
AUTH=$(printf '%s:%s' "$USERNAME" "$TOKEN" | base64 | tr -d '\n')
printf '{"auths":{"%s":{"auth":"%s"}}}' "$SERVER" "$AUTH" |
  kubectl --context "$CONTEXT" -n "$NAMESPACE" create secret generic "$NAME" \
    --type=kubernetes.io/dockerconfigjson --from-file=.dockerconfigjson=/dev/stdin --dry-run=client -o yaml |
  kubectl --context "$CONTEXT" -n "$NAMESPACE" apply -f -
