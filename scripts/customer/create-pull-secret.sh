#!/usr/bin/env bash
# Create (or update) the image pull Secret a customer needs for the private Orbital packages (ADR 0016).
#
#   export ORBITAL_PULL_USER=<your GitHub user name>
#   printf %s "$TOKEN" | bash create-pull-secret.sh --context <kube-context> --namespace <ns> [--name ghcr-pull] [--server ghcr.io] [--repository david-delacruz/orbital] [--plain-http]
#
# The token (a classic PAT with only read:packages) is read from stdin and from nowhere else: there is no token flag
# and no environment variable for it. It lives in one unexported shell variable of this process, is never put on a
# command line, never echoed, and never written to a file. Both the registry check (curl --config -) and the Secret
# (kubectl --from-file=/dev/stdin) receive it over a pipe. set -x and allexport are forced off. A terminal on stdin is
# refused (a typed token would land in the terminal and possibly the history).
# The registry check proves more than a valid login: it asks for a pull token scoped to the Orbital image repository and
# requires an authenticated GET of that repository's tag list to answer 200, i.e. the user really has Read on the package.
# Exit codes: 0 Secret applied; 1 the registry denied the credentials or the package read; 2 usage error.
set -euo pipefail
set +x +a

usage() {
  cat >&2 <<'EOF'
usage: printf %s "$TOKEN" | ORBITAL_PULL_USER=<github-user> create-pull-secret.sh --context <ctx> --namespace <ns> [--name ghcr-pull] [--server ghcr.io] [--repository david-delacruz/orbital] [--plain-http]
  --context     kubectl context to write to (required, never defaulted)
  --namespace   namespace of the Secret (required, never defaulted)
  --name        Secret name (default ghcr-pull)
  --server      registry host (default ghcr.io)
  --repository  image repository whose Read access is checked (default david-delacruz/orbital)
  --plain-http  check the registry over http instead of https (local test registries only: the check then sends the
                credentials unencrypted; never use it for ghcr.io)
The token is read from stdin only (a pipe or a redirect, not a terminal).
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
REPO=david-delacruz/orbital
SCHEME=https
while [ "$#" -gt 0 ]; do
  case "$1" in
    --context | --namespace | --name | --server | --repository)
      [ "$#" -ge 2 ] && [ "${2#--}" = "$2" ] || die_usage "$1 needs a value"
      case "$1" in
        --context) CONTEXT=$2 ;;
        --namespace) NAMESPACE=$2 ;;
        --name) NAME=$2 ;;
        --server) SERVER=$2 ;;
        --repository) REPO=$2 ;;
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
case "$REPO" in "" | /* | */ | *[!A-Za-z0-9._/-]*) die_usage "--repository has characters outside A-Za-z0-9._/-" ;; esac

if [ -t 0 ]; then die_usage "pipe the token on stdin (printf %s \"\$TOKEN\" | create-pull-secret.sh ...)"; fi
IFS= read -r TOKEN || true
[ -n "$TOKEN" ] || die_usage "no token on stdin (pipe it: printf %s \"\$TOKEN\" | create-pull-secret.sh ...)"
valid "$TOKEN" || die_usage "the token on stdin has characters outside A-Za-z0-9._-"

# probe <url> [bearer]: sets CODE to the HTTP status of GET <url>, the body to $BODY and the headers to $HDRS. The
# credentials (basic user:token, or a bearer) reach curl as a config on stdin; printf is a shell builtin, so they never
# appear in any process's argv.
HDRS=$(mktemp)
BODY=$(mktemp)
trap 'rm -f "$HDRS" "$BODY"' EXIT
CODE=""
probe() {
  CODE=$(
    {
      printf 'url = "%s"\n' "$1"
      if [ -n "${2:-}" ]; then
        printf 'header = "Authorization: Bearer %s"\n' "$2"
      else
        printf 'user = "%s:%s"\n' "$USERNAME" "$TOKEN"
      fi
    } | curl -s -o "$BODY" -D "$HDRS" -w '%{http_code}' --max-time 30 --config - || true
  )
}

TAGS_URL="$SCHEME://$SERVER/v2/$REPO/tags/list"
probe "$SCHEME://$SERVER/v2/"
if [ "$CODE" = 401 ]; then
  # GHCR answers /v2/ with a Bearer challenge: ask its token endpoint (basic auth) for a pull token scoped to the
  # Orbital repository, then use that bearer for the authenticated read below.
  realm=$(sed -n 's/.*[Bb]earer realm="\([^"]*\)".*/\1/p' "$HDRS" | head -n1 | tr -d '\r')
  service=$(sed -n 's/.*service="\([^"]*\)".*/\1/p' "$HDRS" | head -n1 | tr -d '\r')
  case "$realm" in
    "$SCHEME://$SERVER/"*)
      case "$service" in "" | *[!A-Za-z0-9.:_-]*) service=$SERVER ;; esac
      probe "$realm?service=$service&scope=repository:$REPO:pull"
      if [ "$CODE" = 200 ]; then
        bearer=$(sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$BODY" | head -n1)
        case "$bearer" in "" | *[!A-Za-z0-9._~+/=-]*) CODE=401 ;; *) probe "$TAGS_URL" "$bearer" ;; esac
      fi
      ;;
    *) CODE=401 ;;
  esac
elif [ "$CODE" = 200 ]; then
  # A registry that takes basic auth directly (a local test registry): the same read check, with the credentials.
  probe "$TAGS_URL"
fi
if [ "$CODE" != 200 ]; then
  echo denied
  exit 1
fi
echo ok

# The Secret: the dockerconfigjson is built in-process and handed to kubectl on stdin (printf is a builtin). Server-side
# apply keeps the credential out of a last-applied-configuration annotation; --force-conflicts lets a rotation (or a
# Secret an older client-side helper created) be taken over by the same field manager.
AUTH=$(printf '%s:%s' "$USERNAME" "$TOKEN" | base64 | tr -d '\n')
printf '{"auths":{"%s":{"auth":"%s"}}}' "$SERVER" "$AUTH" |
  kubectl --context "$CONTEXT" -n "$NAMESPACE" create secret generic "$NAME" \
    --type=kubernetes.io/dockerconfigjson --from-file=.dockerconfigjson=/dev/stdin --dry-run=client -o yaml |
  kubectl --context "$CONTEXT" -n "$NAMESPACE" apply --server-side --field-manager=orbital-pull-secret --force-conflicts -f -
