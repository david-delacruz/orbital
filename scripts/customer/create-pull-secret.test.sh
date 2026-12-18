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
env >> "$STUB_DIR/curl.env"
cat >> "$STUB_DIR/curl.stdin"
printf '\n---\n' >> "$STUB_DIR/curl.stdin"
prev=""
for a in "$@"; do
  if [ "$prev" = "-D" ] && [ -f "$STUB_DIR/hdr" ]; then cp "$STUB_DIR/hdr" "$a"; fi
  if [ "$prev" = "-o" ] && [ -f "$STUB_DIR/body" ]; then cp "$STUB_DIR/body" "$a"; fi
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
env >> "$STUB_DIR/kubectl.env"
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
  rm -f "$T"/curl.argv "$T"/curl.stdin "$T"/curl.env "$T"/kubectl.argv "$T"/kubectl.env "$T"/kubectl.stdin.* "$T/hdr" "$T/body"
  RC=0
  printf '%s' "$token" | STUB_DIR=$T PATH="$T/bin:$PATH" ORBITAL_PULL_USER=${PULL_USER-$USERNAME} \
    bash ${BASH_FLAGS:+"$BASH_FLAGS"} "$H" "$@" > "$T/out" 2> "$T/err" || RC=$?
  OUT=$(cat "$T/out")
  ERR=$(cat "$T/err")
}
# the forms the token could leak in: itself, base64(user:token), base64 of the whole dockerconfigjson for a server
b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
AUTH_B64=$(b64 "$USERNAME:$FAKE")
# no_token_anywhere <label> [server]: not in stdout, stderr, any argv, or the environment either stub saw
no_token_anywhere() {
  local f needle json_b64
  json_b64=$(b64 "{\"auths\":{\"${2:-ghcr.io}\":{\"auth\":\"$AUTH_B64\"}}}")
  for f in "$T/out" "$T/err" "$T/curl.argv" "$T/kubectl.argv" "$T/curl.env" "$T/kubectl.env"; do
    [ -f "$f" ] || continue
    for needle in "$FAKE" "$AUTH_B64" "$json_b64"; do
      ! grep -qF -- "$needle" "$f" || fail "$1: the token (or its base64 form) appears in $(basename "$f")"
    done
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
grep -qF -- "https://ghcr.io/v2/david-delacruz/orbital/tags/list" "$T/curl.stdin" || fail "the package read (tags/list of david-delacruz/orbital) was not checked"
ok "registry check passes the credentials to curl on stdin only and reads the package's tag list"

# 3. the Secret: explicit context and namespace on every kubectl call, name ghcr-pull, type, stdin-sourced file
grep -qE -- '^--context ctx-a -n orbital-ns create secret generic ghcr-pull ' "$T/kubectl.argv" || fail "create call lacks --context/-n/default name"
grep -qF -- "--type=kubernetes.io/dockerconfigjson" "$T/kubectl.argv" || fail "wrong secret type"
grep -qF -- "--from-file=.dockerconfigjson=/dev/stdin" "$T/kubectl.argv" || fail "dockerconfigjson is not read from stdin"
grep -qF -- "--dry-run=client" "$T/kubectl.argv" || fail "create is not a client dry-run"
grep -qE -- '^--context ctx-a -n orbital-ns apply --server-side --field-manager=orbital-pull-secret --force-conflicts -f -$' "$T/kubectl.argv" \
  || fail "apply call is not a server-side apply with explicit --context/-n and the orbital-pull-secret field manager"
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
no_token_anywhere "custom name/server" registry.local:5000
grep -qF -- "https://registry.local:5000/v2/david-delacruz/orbital/tags/list" "$T/curl.stdin" || fail "tags/list not checked on the custom server"
ok "--name and --server are honoured"

# 5a. --repository changes the package whose Read access is proven
: > "$T/codes"
run_helper "$FAKE" --context c --namespace n --repository acme/other
[ "$RC" = 0 ] || fail "--repository: exit $RC"
grep -qF -- "https://ghcr.io/v2/acme/other/tags/list" "$T/curl.stdin" || fail "--repository ignored"
run_helper "$FAKE" --context c --namespace n --repository 'a b'
[ "$RC" = 2 ] || fail "hostile --repository: exit $RC, want 2"
ok "--repository is honoured and validated"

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

# 6. a Bearer-challenge registry (GHCR style): the realm is asked for a pull token scoped to the package (basic
# credentials on stdin), then the package's tag list is read with that bearer (also via the stdin config)
BEARER=bearerTOKEN123.abc_def-ghi
bearer_fixtures() {
  printf 'HTTP/2 401\r\nwww-authenticate: Bearer realm="https://ghcr.io/token",service="ghcr.io"\r\n\r\n' > "$T/hdr"
  printf '{"token":"%s","expires_in":300}' "$BEARER" > "$T/body"
}
run_bearer_fixtures() {
  printf '%s\n' "$@" > "$T/codes"
  RC=0
  rm -f "$T"/curl.argv "$T"/curl.stdin "$T"/curl.env "$T"/kubectl.argv "$T"/kubectl.env "$T"/kubectl.stdin.*
  bearer_fixtures
  printf '%s' "$FAKE" | STUB_DIR=$T PATH="$T/bin:$PATH" ORBITAL_PULL_USER=$USERNAME \
    bash "$H" --context c --namespace n > "$T/out" 2> "$T/err" || RC=$?
  OUT=$(cat "$T/out")
}
run_bearer_fixtures 401 200 200
[ "$RC" = 0 ] || fail "bearer flow: exit $RC"
grep -qF -- 'url = "https://ghcr.io/token?service=ghcr.io&scope=repository:david-delacruz/orbital:pull"' "$T/curl.stdin" || fail "bearer realm was not queried with the package scope"
grep -qF -- 'url = "https://ghcr.io/v2/david-delacruz/orbital/tags/list"' "$T/curl.stdin" || fail "tags/list was not requested after the token"
grep -qF -- "header = \"Authorization: Bearer $BEARER\"" "$T/curl.stdin" || fail "tags/list did not carry the bearer"
if grep -qF -- "$BEARER" "$T/curl.argv"; then fail "the bearer is on curl's argv"; fi
no_token_anywhere "bearer flow"
ok "a Bearer challenge is followed with the package scope and the tag list is read with the bearer, all via stdin"

# 6b. a valid login WITHOUT Read on the package (tags/list refused) is denied and creates nothing
for tags_code in 401 403 404; do
  run_bearer_fixtures 401 200 "$tags_code"
  [ "$RC" = 1 ] && [ "$OUT" = denied ] || fail "tags/list $tags_code: exit $RC, stdout '$OUT'; want 1/denied"
  [ ! -f "$T/kubectl.argv" ] || fail "tags/list $tags_code: kubectl was called"
done
run_bearer_fixtures 401 401
[ "$RC" = 1 ] && [ "$OUT" = denied ] || fail "token endpoint refusal is not denied"
ok "a valid login without Read on the package (tags/list 401/403/404) is denied and runs no kubectl"
# basic-auth registry: /v2/ answers 200 but the tag list is refused
printf '200\n403\n' > "$T/codes"
run_helper "$FAKE" --context c --namespace n
[ "$RC" = 1 ] && [ "$OUT" = denied ] && [ ! -f "$T/kubectl.argv" ] || fail "basic-auth registry with tags/list 403 is not denied"
ok "the same holds for a basic-auth registry"
rm -f "$T/hdr" "$T/body"

# 6c. a hostile bearer in the token response is refused rather than put into the curl config
printf 'HTTP/2 401\r\nwww-authenticate: Bearer realm="https://ghcr.io/token",service="ghcr.io"\r\n\r\n' > "$T/hdr"
printf '{"token":"abc\\"\\nurl=x"}' > "$T/body"
printf '401\n200\n200\n' > "$T/codes"
run_helper "$FAKE" --context c --namespace n
[ "$RC" = 1 ] || fail "hostile bearer: exit $RC, want 1"
rm -f "$T/hdr" "$T/body"
ok "a bearer with unexpected characters is refused"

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

# 10b. even a caller that runs the helper under `bash -x` leaks nothing: the helper turns tracing off
: > "$T/codes"
BASH_FLAGS=-x run_helper "$FAKE" --context ctx-a --namespace orbital-ns
[ "$RC" = 0 ] || fail "bash -x: exit $RC"
no_token_anywhere "bash -x"
ok "tracing (bash -x) does not put the token or its base64 forms on stderr"

# 11. the docs never show the token on argv
if grep -nE -- 'docker-password=' charts/orbital/README.md README.md docs/*.md; then
  fail "a doc still shows --docker-password= (token on argv)"
fi
ok "no doc uses --docker-password="

echo "create-pull-secret.test: all checks passed"
