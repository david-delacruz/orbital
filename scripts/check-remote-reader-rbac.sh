#!/usr/bin/env bash
# Static proof that the hand-applied remote reader RBAC (ADR 0013) cannot write or read Secrets.
set -euo pipefail
cd "$(dirname "$0")/.."
F=${ORBITAL_RBAC_FILE:-docs/remote-clusters/orbital-remote-reader.yaml}
[ -f "$F" ] || { echo "FAIL: $F missing"; exit 1; }
fail() { echo "FAIL: $1"; exit 1; }
# every verbs line is exactly one of the two allowed sets (this also excludes "*", bind, escalate,
# impersonate and every write verb, without substring false positives on "rolebindings")
bad=$(grep -E '^\s*verbs:' "$F" | grep -vE '^\s*verbs: \["get", "list", "watch"\]$' | grep -vE '^\s*verbs: \["get"\]$' || true)
[ -z "$bad" ] || fail "non-read verbs: $bad"
# forbidden resources and wildcards, checked on resources/apiGroups lines only
for word in '"secrets"' '"configmaps"' '"serviceaccounts/token"' '"pods/exec"' '"pods/attach"' '"pods/portforward"' '"nodes/proxy"' '"\*"'; do
  if grep -E '^\s*(resources|apiGroups):' "$F" | grep -qE -- "$word"; then fail "forbidden resource present: $word"; fi
done
# pods/log only with ["get"]
grep -A1 -E 'resources: \["pods/log"\]' "$F" | grep -qE 'verbs: \["get"\]$' || fail 'pods/log must be get-only'
eq() { [ "$1" = "$2" ] || fail "$3: got $1 want $2"; }
eq "$(grep -c '^kind: ClusterRole$' "$F")" 2 ClusterRole-count
eq "$(grep -c '^kind: ClusterRoleBinding$' "$F")" 1 ClusterRoleBinding-count
eq "$(grep -c '^kind: ServiceAccount$' "$F")" 1 ServiceAccount-count
eq "$(grep -c '^kind: RoleBinding$' "$F")" 0 RoleBinding-count-in-artifact
grep -q 'automountServiceAccountToken: false' "$F" || fail 'SA must not automount a token'
echo "ok: remote reader RBAC is read-only (2 ClusterRoles, 1 ClusterRoleBinding, 1 ServiceAccount)"
