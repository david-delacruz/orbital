#!/usr/bin/env bash
# Proves scripts/lib/verified-download.sh fails closed: a manifest is only usable when its sha256 matches, and the
# kind script pins an exact upstream commit and digest for the one manifest it downloads. No network needed.
set -euo pipefail
cd "$(dirname "$0")/.."

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# shellcheck source=lib/verified-download.sh
. scripts/lib/verified-download.sh

printf 'kind: ConfigMap\nmetadata: { name: good }\n' > "$tmp/src.yaml"
good=$(shasum -a 256 "$tmp/src.yaml" | cut -d' ' -f1)

# match: file kept, exit 0
fetch_verified "file://$tmp/src.yaml" "$good" "$tmp/out-ok.yaml"
cmp "$tmp/src.yaml" "$tmp/out-ok.yaml" || { echo "FAIL: verified download changed the content"; exit 1; }
echo "ok: matching digest accepted"

# mismatch: non-zero, output removed, message names both digests
rc=0
err=$(fetch_verified "file://$tmp/src.yaml" "$(printf '0%.0s' $(seq 64))" "$tmp/out-bad.yaml" 2>&1) || rc=$?
[ "$rc" != 0 ] || { echo "FAIL: mismatching digest accepted"; exit 1; }
[ ! -e "$tmp/out-bad.yaml" ] || { echo "FAIL: unverified manifest left on disk"; exit 1; }
grep -q 'sha256 mismatch' <<<"$err" || { echo "FAIL: no mismatch message: $err"; exit 1; }
grep -q "$good" <<<"$err" || { echo "FAIL: message does not show the actual digest"; exit 1; }
echo "ok: mismatching digest fails closed"

# malformed pin (not 64 hex): non-zero without downloading
rc=0
fetch_verified "file://$tmp/src.yaml" "abc" "$tmp/out-pin.yaml" >/dev/null 2>&1 || rc=$?
[ "$rc" != 0 ] && [ ! -e "$tmp/out-pin.yaml" ] || { echo "FAIL: malformed digest pin accepted"; exit 1; }
echo "ok: malformed pin refused"

# unreachable source: non-zero, nothing left behind
rc=0
fetch_verified "file://$tmp/missing.yaml" "$good" "$tmp/out-missing.yaml" >/dev/null 2>&1 || rc=$?
[ "$rc" != 0 ] && [ ! -e "$tmp/out-missing.yaml" ] || { echo "FAIL: unreachable source accepted"; exit 1; }
echo "ok: unreachable source fails closed"

# the kind script pins a full upstream commit SHA and a manifest digest, downloads through the verifier, and
# never applies a tag-addressed URL or a HEAD-checked one
f=scripts/check-scope-kind.sh
grep -Eq '^CALICO_COMMIT=[0-9a-f]{40}$' "$f" || { echo "FAIL: CALICO_COMMIT is not a pinned 40-hex commit"; exit 1; }
grep -Eq '^CALICO_SHA256=[0-9a-f]{64}$' "$f" || { echo "FAIL: CALICO_SHA256 is not a pinned 64-hex digest"; exit 1; }
grep -q 'fetch_verified' "$f" || { echo "FAIL: check-scope-kind.sh does not use fetch_verified"; exit 1; }
if grep -Eq 'curl -fsI|apply -f "\$CALICO_URL"|calico/\$CALICO_VERSION' "$f"; then echo "FAIL: check-scope-kind.sh still applies an unverified or tag-addressed manifest"; exit 1; fi
# any other manifest download under scripts/ must also go through the verifier
others=$(grep -lE 'kubectl[^|]*apply -f +"?https?://|kc apply -f +"?https?://|curl[^|]*https?://[^ ]*\.ya?ml' scripts/*.sh | grep -v 'check-verified-download.test.sh' || true)
[ -z "$others" ] || { echo "FAIL: unverified manifest download in: $others"; exit 1; }
echo "ok: kind script pins commit and digest"

echo "check-verified-download.test: all cases behaved"
