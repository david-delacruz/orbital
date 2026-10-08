#!/usr/bin/env bash
# Kind-free guard for the credential hygiene of scripts/check-remote-kind.sh (ADR 0013): the harness must not put a
# token on any command line (local or in-pod) and must not echo command output that could hold a freshly minted one.
# Fake tokens only; nothing here touches a cluster.
set -euo pipefail
cd "$(dirname "$0")/.."
S=scripts/check-remote-kind.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $1"; exit 1; }

# 1. no diagnostic prints a slice of command output (a would-be-passing `create token` prints a token)
if grep -nE 'head -c|\$\{[a-z_]*:0:[0-9]+\}' "$S"; then fail "$S prints a slice of command output; print the exit status only"; fi
echo "ok: no output slice in a diagnostic"

# 2. no in-pod `sh -c` expands a token into a child argv
if grep -nE 'sh -c.*\$\(cat' "$S"; then fail "$S expands a token inside an in-pod sh -c (it ends up on the child's argv)"; fi
echo "ok: no token expanded inside sh -c"

# 3. behaviour: post_code sends the auth token over stdin only; the argv given to kubectl exec never holds it
FAKE="FAKE-TOKEN-$(date +%s)-abcdef"
printf '%s' "$FAKE" > "$T/auth"
fn=$(awk '/^post_code\(\) \{/,/^\}/' "$S")
[ -n "$fn" ] || fail "post_code not found in $S"
cat > "$T/run.sh" <<EOF
set -euo pipefail
NS=orbital
AUTHF="$T/auth"
ka() { printf '%s\n' "\$@" > "$T/argv"; cat > "$T/stdin"; echo 409; }
$fn
post_code /api/verdicts/V1/apply > "$T/out"
EOF
bash "$T/run.sh"
if grep -qF -- "$FAKE" "$T/argv"; then fail "post_code put the token on the argv of the in-pod command"; fi
[ "$(cat "$T/stdin")" = "$FAKE" ] || fail "post_code did not pass the token on stdin"
grep -qF -- '/api/verdicts/V1/apply' "$T/argv" || fail "post_code did not pass the request path"
[ "$(cat "$T/out")" = 409 ] || fail "post_code did not return the status line"
echo "ok: post_code passes the token on stdin only"

echo "check-remote-kind.test: all assertions passed"
