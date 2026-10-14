#!/usr/bin/env bash
# Kind-free test of scripts/customer/create-pull-secret.sh (ADR 0016). Nothing here touches a cluster, a registry or
# the network: `kubectl` and `curl` are stubs on PATH that record their argv and stdin. The token is a fake. The
# property under test is that the token travels over stdin only: never on any argv, never in stdout or stderr.
# shellcheck disable=SC2016  # stub bodies are single-quoted on purpose
set -euo pipefail
cd "$(dirname "$0")/../.."
H=$PWD/scripts/customer/create-pull-secret.sh
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

fail() { echo "FAIL: $1"; exit 1; }
ok() { echo "ok: $1"; }

FAKE="ghp_FAKE$(date +%s)tokenABCDEF0123456789"
USERNAME=octo-customer

mkdir -p "$T/bin"
# curl stub: records argv (one per line) and stdin (the --config body); prints the next HTTP code from $T/codes
# (default 200) and, when $T/hdr exists, writes it to the file named after -D.
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIR/curl.argv"
cat >> "$STUB_DIR/curl.stdin"
printf '\n---\n' >> "$STUB_DIR/curl.stdin"
prev=""
for a in "$@"; do
  if [ "$prev" = "-D" ] && [ -f "$STUB_DIR/hdr" ]; then cp "$STUB_DIR/hdr" "$a"; fi
  prev=$a
done
if [ -s "$STUB_DIR/codes" ]; then
  head -n1 "$STUB_DIR/codes"
  sed -i.bak '1d' "$STUB_DIR/codes" && rm -f "$STUB_DIR/codes.bak"
else
  echo 200
fi
EOF
# kubectl stub: records argv per call; the "create" call echoes a marker manifest, every call saves its stdin.
cat > "$T/bin/kubectl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIR/kubectl.argv"
case " $* " in
  *" create "*) v=create ;;
  *) v=apply ;;
esac
cat > "$STUB_DIR/kubectl.stdin.$v"
case $v in
  create) echo "kind: Secret # marker-from-create" ;;
  apply) echo "secret/applied" ;;
esac
EOF
chmod +x "$T/bin/curl" "$T/bin/kubectl"

# run_helper <token> [args...]: runs the helper with the stubs; sets RC, OUT, ERR; the token goes over stdin.
run_helper() {
  local token=$1
  shift
  rm -f "$T"/curl.argv "$T"/curl.stdin "$T"/kubectl.argv "$T"/kubectl.stdin.* "$T/hdr"
  RC=0
  printf '%s' "$token" | STUB_DIR=$T PATH="$T/bin:$PATH" ORBITAL_PULL_USER=${PULL_USER-$USERNAME} \
    bash "$H" "$@" > "$T/out" 2> "$T/err" || RC=$?
  OUT=$(cat "$T/out")
  ERR=$(cat "$T/err")
}
no_token_anywhere() {
  local f
  for f in "$T/out" "$T/err" "$T/curl.argv" "$T/kubectl.argv"; do
    [ ! -f "$f" ] || ! grep -qF -- "$FAKE" "$f" || fail "$1: the token appears in $(basename "$f")"
  done
}

[ -f "$H" ] || fail "$H does not exist"

# 1. happy path
: > "$T/codes"
run_helper "$FAKE" --context ctx-a --namespace orbital-ns
[ "$RC" = 0 ] || fail "happy path: exit $RC ($ERR)"
no_token_anywhere "happy path"
[ "$OUT" != "${OUT#ok}" ] || fail "happy path: stdout does not start with ok"
ok "happy path exits 0 and the token is not on any argv, in stdout or in stderr"

# 2. the validation request carries the credentials on stdin (a curl --config), not on argv
grep -qF -- "--config -" "$T/curl.argv" || fail "curl was not given --config -"
if grep -qE -- '(^| )(-u|--user)( |$)' "$T/curl.argv"; then fail "curl was given -u/--user on argv"; fi
grep -qF -- "$USERNAME:$FAKE" "$T/curl.stdin" || fail "curl config on stdin does not hold user:token"
grep -qF -- "https://ghcr.io/v2/" "$T/curl.stdin" || fail "default registry server is not ghcr.io"
ok "registry check passes the credentials to curl on stdin only"

# 3. the Secret: explicit context and namespace on every kubectl call, name ghcr-pull, type, stdin-sourced file
grep -qE -- '^--context ctx-a -n orbital-ns create secret generic ghcr-pull ' "$T/kubectl.argv" || fail "create call lacks --context/-n/default name"
grep -qF -- "--type=kubernetes.io/dockerconfigjson" "$T/kubectl.argv" || fail "wrong secret type"
grep -qF -- "--from-file=.dockerconfigjson=/dev/stdin" "$T/kubectl.argv" || fail "dockerconfigjson is not read from stdin"
grep -qF -- "--dry-run=client" "$T/kubectl.argv" || fail "create is not a client dry-run"
grep -qE -- '^--context ctx-a -n orbital-ns apply -f -$' "$T/kubectl.argv" || fail "apply call lacks --context/-n/-f -"
[ "$(grep -c . "$T/kubectl.argv")" = 2 ] || fail "expected exactly two kubectl calls"
grep -qF "marker-from-create" "$T/kubectl.stdin.apply" || fail "apply did not receive the create output on stdin"
ok "the Secret is created client-side and applied with explicit context and namespace"

# 4. the dockerconfigjson piped to kubectl decodes to user:token for the server
json=$(cat "$T/kubectl.stdin.create")
auth=$(printf '%s' "$json" | sed -n 's/.*"ghcr.io":{[^}]*"auth":"\([^"]*\)".*/\1/p')
[ -n "$auth" ] || fail "no auth entry for ghcr.io in the dockerconfigjson"
[ "$(printf '%s' "$auth" | base64 -d)" = "$USERNAME:$FAKE" ] || fail "auth does not decode to user:token"
printf '%s' "$json" | grep -qE '^\{"auths":\{"ghcr.io":\{' || fail "dockerconfigjson shape is not {\"auths\":{...}}"
ok "dockerconfigjson on kubectl's stdin decodes to the fake user:token"

# 5. --name and --server are honoured
: > "$T/codes"
run_helper "$FAKE" --context ctx-b --namespace ns-b --name my-pull --server registry.local:5000
[ "$RC" = 0 ] || fail "custom name/server: exit $RC"
grep -qF -- "create secret generic my-pull " "$T/kubectl.argv" || fail "--name ignored"
grep -qF -- "https://registry.local:5000/v2/" "$T/curl.stdin" || fail "--server ignored by the registry check"
grep -qF -- '"registry.local:5000":{' "$T/kubectl.stdin.create" || fail "--server ignored in the dockerconfigjson"
no_token_anywhere "custom name/server"
ok "--name and --server are honoured"

# 5b. --plain-http (local/test registries only) switches the check to http://, and only that
: > "$T/codes"
run_helper "$FAKE" --context c --namespace n --server localhost:5000 --plain-http
[ "$RC" = 0 ] || fail "--plain-http: exit $RC"
grep -qF -- "http://localhost:5000/v2/" "$T/curl.stdin" || fail "--plain-http did not probe over http"
if grep -qF -- "https://" "$T/curl.stdin"; then fail "--plain-http still probed over https"; fi
no_token_anywhere "plain-http"
: > "$T/codes"
run_helper "$FAKE" --context c --namespace n
if grep -qF -- "http://" "$T/curl.stdin" && ! grep -qF -- "https://" "$T/curl.stdin"; then fail "default probe is not https"; fi
ok "--plain-http probes over http; the default stays https"

# 6. a Bearer-challenge registry (GHCR style): the realm is asked with the same credentials, still on stdin
printf '401\n200\n' > "$T/codes"
RC=0
rm -f "$T"/curl.argv "$T"/curl.stdin "$T"/kubectl.argv "$T"/kubectl.stdin.*
printf 'HTTP/2 401\r\nwww-authenticate: Bearer realm="https://ghcr.io/token",service="ghcr.io"\r\n\r\n' > "$T/hdr"
printf '%s' "$FAKE" | STUB_DIR=$T PATH="$T/bin:$PATH" ORBITAL_PULL_USER=$USERNAME \
  bash "$H" --context c --namespace n > "$T/out" 2> "$T/err" || RC=$?
[ "$RC" = 0 ] || fail "bearer flow: exit $RC"
grep -qF -- 'https://ghcr.io/token?service=ghcr.io' "$T/curl.stdin" || fail "bearer realm was not queried"
no_token_anywhere "bearer flow"
rm -f "$T/hdr"
ok "a Bearer challenge is followed to its realm with the credentials on stdin"

# 7. denied by the registry: exit 1, prints denied, never calls kubectl
printf '401\n' > "$T/codes"
run_helper "$FAKE" --context ctx-a --namespace orbital-ns
[ "$RC" = 1 ] || fail "denied: exit $RC, want 1"
[ "$OUT" = "denied" ] || fail "denied: stdout is '$OUT'"
[ ! -f "$T/kubectl.argv" ] || fail "denied: kubectl was called"
no_token_anywhere "denied"
ok "a denied registry answer exits 1 with 'denied' and no kubectl call"
printf '403\n' > "$T/codes"
run_helper "$FAKE" --context ctx-a --namespace orbital-ns
[ "$RC" = 1 ] && [ ! -f "$T/kubectl.argv" ] || fail "403 is not treated as denied"
ok "403 is treated as denied too"

# 8. usage errors exit 2 and never reach curl or kubectl
: > "$T/codes"
for args in "--namespace n" "--context c" "" "--context c --namespace n --bogus x" "--context --namespace n"; do
  # shellcheck disable=SC2086  # word splitting of the fixed test arguments is intended
  run_helper "$FAKE" $args
  [ "$RC" = 2 ] || fail "args '$args': exit $RC, want 2"
  grep -qi 'usage' <<<"$ERR" || fail "args '$args': stderr has no usage"
  [ ! -f "$T/kubectl.argv" ] && [ ! -f "$T/curl.argv" ] || fail "args '$args': a command ran"
  no_token_anywhere "args '$args'"
done
ok "missing/unknown/valueless flags exit 2 with usage and run nothing"

PULL_USER="" run_helper "$FAKE" --context c --namespace n
[ "$RC" = 2 ] || fail "no ORBITAL_PULL_USER: exit $RC, want 2"
grep -q 'ORBITAL_PULL_USER' <<<"$ERR" || fail "no ORBITAL_PULL_USER: stderr does not name the variable"
ok "a missing ORBITAL_PULL_USER exits 2"

run_helper "" --context c --namespace n
[ "$RC" = 2 ] || fail "empty stdin: exit $RC, want 2"
[ ! -f "$T/curl.argv" ] || fail "empty stdin: curl ran"
ok "an empty token on stdin exits 2"

# 9. a token or user that could inject into the curl config or JSON is refused without being echoed
BAD='abc"
url = "http://evil/'
run_helper "$BAD" --context c --namespace n
[ "$RC" = 2 ] || fail "hostile token: exit $RC, want 2"
[ ! -f "$T/curl.argv" ] || fail "hostile token: curl ran"
if grep -qF 'evil' "$T/out" "$T/err"; then fail "hostile token was echoed"; fi
PULL_USER='me"x' run_helper "$FAKE" --context c --namespace n
[ "$RC" = 2 ] || fail "hostile user: exit $RC, want 2"
run_helper "$FAKE" --context c --namespace n --server 'x"y'
[ "$RC" = 2 ] || fail "hostile server: exit $RC, want 2"
ok "characters outside the allowed sets are refused (exit 2) and never echoed"

# 10. a token handed over as an argument is not a thing: the helper has no flag for it
run_helper "$FAKE" --context c --namespace n --token "$FAKE"
[ "$RC" = 2 ] || fail "--token flag accepted (exit $RC)"
ok "there is no --token flag"

# 11. the docs never show the token on argv
if grep -nE -- 'docker-password=' charts/orbital/README.md README.md docs/*.md; then
  fail "a doc still shows --docker-password= (token on argv)"
fi
ok "no doc uses --docker-password="

echo "create-pull-secret.test: all checks passed"
