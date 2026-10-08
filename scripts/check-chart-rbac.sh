#!/usr/bin/env bash
# Enumerates every rendered ClusterRole/Role rule and asserts the read-only claims
# (docs/decisions/0010-remediation-opt-in-and-first-run-status.md D1, D5, D9).
# Requires: helm, mikefarah yq v4.
set -euo pipefail
cd "$(dirname "$0")/.."

command -v yq >/dev/null || { echo "FAIL: yq (mikefarah v4) is required"; exit 1; }
command -v helm >/dev/null || { echo "FAIL: helm is required"; exit 1; }

BASE_VALUES=scripts/fixtures/chart-check-values.yaml
GOLDEN=scripts/fixtures/rbac-readonly-golden.json

fail() { echo "FAIL: $*"; exit 1; }

render() { helm template orbital charts/orbital -n orbital --set 'network.apiServer.cidrs={10.96.0.1/32}' "$@"; }

rbac() {
  render "$@" | yq ea -o=json -I=0 \
    '[select(.kind == "ClusterRole" or .kind == "Role") | {"kind": .kind, "name": .metadata.name, "rules": .rules}] | sort_by(.kind, .name)'
}

verbs() { yq -p=json -o=json -I=0 '[.[].rules[].verbs[]] | unique | sort' <<<"$1"; }

# Prints every verb that is not get/list/watch (empty when the set is read-only).
non_read_verbs() {
  yq -p=json -o=json -I=0 '[.[] | select(. != "get" and . != "list" and . != "watch")]' <<<"$(verbs "$1")"
}

# A1 default-readonly
out=$(rbac -f "$BASE_VALUES")
[ "$(verbs "$out")" = '["get","list","watch"]' ] || fail "A1 default verbs are $(verbs "$out")"
[ -f "$GOLDEN" ] || fail "A1 golden fixture $GOLDEN is missing"
[ "$out" = "$(yq -p=json -o=json -I=0 '.' "$GOLDEN")" ] || fail "A1 rendered RBAC set differs from $GOLDEN"
echo "ok: A1 default-readonly"

# A1b legacy-readonly: namespace.watch keeps the pre-0011 RBAC set (one namespaced Role plus the cluster RBAC-object reads)
GOLDEN_LEGACY=scripts/fixtures/rbac-readonly-golden-legacy.json
out=$(rbac -f "$BASE_VALUES" --set namespace.watch=orbital)
[ "$(verbs "$out")" = '["get","list","watch"]' ] || fail "A1b legacy verbs are $(verbs "$out")"
[ "$out" = "$(yq -p=json -o=json -I=0 '.' "$GOLDEN_LEGACY")" ] || fail "A1b rendered legacy RBAC set differs from $GOLDEN_LEGACY"
echo "ok: A1b legacy-readonly"

# A2 default-no-remediation-objects
full=$(render -f "$BASE_VALUES")
for needle in 'name: remediation-executor' 'name: orbital-remediation' 'orbital-remediation-cluster' \
  'orbital-remediation-internal' 'orbital-orchestrator-internal' 'ORBITAL_REMEDIATION_BASE_URL'; do
  if grep -q -- "$needle" <<<"$full"; then fail "A2 default render contains '$needle'"; fi
done
grep -q 'ingress: \[\]' <<<"$full" || fail "A2 default render lacks 'ingress: []'"
n=$(grep -c '{ name: ORBITAL_REMEDIATION_ENABLED, value: "false" }' <<<"$full" || true)
[ "$n" = "2" ] || fail "A2 expected 2 ORBITAL_REMEDIATION_ENABLED=false lines, got $n"
echo "ok: A2 default-no-remediation-objects"

# A3 every-fixture-readonly
out=$(rbac -f "$BASE_VALUES" -f scripts/fixtures/local-image-values.yaml)
[ "$(non_read_verbs "$out")" = '[]' ] || fail "A3 local-image-values has non-read verbs: $(non_read_verbs "$out")"
out=$(rbac --set models.byo.provider=anthropic --set models.byo.existingSecret=k)
[ "$(non_read_verbs "$out")" = '[]' ] || fail "A3 saas line has non-read verbs: $(non_read_verbs "$out")"
echo "ok: A3 every-fixture-readonly"

# A4 enabled-scoped (legacy scope: the namespaced remediation Role exists only for namespace.watch and watch.namespaces)
out=$(rbac -f "$BASE_VALUES" --set namespace.watch=orbital --set remediation.enabled=true)
names=$(yq -p=json -o=json -I=0 '[.[] | select(.rules[].verbs[] == "delete") | .name] | unique' <<<"$out")
[ "$names" = '["orbital-orbital-remediation-cluster","orbital-remediation"]' ] || fail "A4 delete rules live in $names"
bad=$(yq -p=json -o=json -I=0 \
  '[.[].rules[] | select(.verbs | contains(["delete"])) | select((.verbs | join(",")) != "get,delete" or ((.resources | join(",")) != "rolebindings" and (.resources | join(",")) != "clusterrolebindings"))] | length' <<<"$out")
[ "$bad" = "0" ] || fail "A4 $bad delete rule(s) are not get+delete on (cluster)rolebindings only"
nonread=$(non_read_verbs "$out")
[ "$nonread" = '["delete"]' ] || fail "A4 non-read verbs should be exactly delete, got $nonread"
echo "ok: A4 enabled-scoped"

# A5 enabled-no-cluster-scope
out=$(rbac -f "$BASE_VALUES" --set namespace.watch=orbital --set remediation.enabled=true --set remediation.rbac.clusterRoleBindings=false)
cr=$(yq -p=json -o=json -I=0 '[.[] | select(.kind == "ClusterRole") | select(.rules[].verbs[] == "delete")] | length' <<<"$out")
[ "$cr" = "0" ] || fail "A5 a ClusterRole still contains delete"
full=$(render -f "$BASE_VALUES" --set namespace.watch=orbital --set remediation.enabled=true --set remediation.rbac.clusterRoleBindings=false)
if grep -q 'name: orbital-orbital-remediation-cluster' <<<"$full"; then fail "A5 cluster-scope remediation objects still render"; fi
grep -q 'name: orbital-remediation' <<<"$full" || fail "A5 namespaced remediation Role vanished"
echo "ok: A5 enabled-no-cluster-scope"

# A6 enabled-resource-names
out=$(rbac -f "$BASE_VALUES" --set namespace.watch=orbital --set remediation.enabled=true --set-json 'remediation.rbac.resourceNames=["bad-binding","other"]')
total=$(yq -p=json -o=json -I=0 '[.[].rules[] | select(.verbs | contains(["delete"]))] | length' <<<"$out")
named=$(yq -p=json -o=json -I=0 '[.[].rules[] | select(.verbs | contains(["delete"])) | select((.resourceNames | join(",")) == "bad-binding,other")] | length' <<<"$out")
[ "$total" = "2" ] || fail "A6 expected 2 delete rules, got $total"
[ "$named" = "2" ] || fail "A6 expected both delete rules to carry resourceNames, got $named"
out=$(rbac -f "$BASE_VALUES" --set namespace.watch=orbital --set remediation.enabled=true)
none=$(yq -p=json -o=json -I=0 '[.[].rules[] | select(.resourceNames != null)] | length' <<<"$out")
[ "$none" = "0" ] || fail "A6/E16 empty resourceNames must render no resourceNames key"
echo "ok: A6 enabled-resource-names"

# A7 schema-bool
if err=$(render -f "$BASE_VALUES" --set-string remediation.enabled=true 2>&1); then
  fail "A7 --set-string remediation.enabled=true was accepted"
fi
grep -q 'remediation' <<<"$err" || fail "A7 error does not mention remediation: $err"
echo "ok: A7 schema-bool"

# A8 resourceNames: RBAC binding names are Kubernetes path segments, not DNS labels, so mixed case and
# underscores are valid (kubectl accepts My_Binding). Only "/", "%", whitespace, empty, ".", ".."
# and the bare "*" are rejected.
for good in MyBinding my_binding a.b system:node; do
  render -f "$BASE_VALUES" --set remediation.enabled=true --set-json "remediation.rbac.resourceNames=[\"$good\"]" >/dev/null 2>&1 \
    || fail "A8 resourceNames entry '$good' was rejected"
done
for bad in '*' '' 'a/b' 'a%b' 'a b' '.' '..'; do
  if render -f "$BASE_VALUES" --set remediation.enabled=true --set-json "remediation.rbac.resourceNames=[\"$bad\"]" >/dev/null 2>&1; then
    fail "A8 resourceNames entry '$bad' was accepted"
  fi
done
echo "ok: A8 resourceNames-pattern"

# A9 scope-never-widens-remediation (ADR 0011 D4): with remediation on, the all/selector scopes render no
# namespaced remediation Role at all (deleting a RoleBinding fails closed with 403); list renders one per
# listed namespace; the cluster-wide delete rule is the same in every scope.
for args in "" "--set watch.namespaceSelector.t=x"; do
  # shellcheck disable=SC2086
  out=$(rbac -f "$BASE_VALUES" --set remediation.enabled=true $args)
  names=$(yq -p=json -o=json -I=0 '[.[] | select(.rules[].verbs[] == "delete") | .name] | unique' <<<"$out")
  [ "$names" = '["orbital-orbital-remediation-cluster"]' ] || fail "A9 ($args) delete rules live in $names"
  roles=$(yq -p=json -o=json -I=0 '[.[] | select(.kind == "Role") | .name]' <<<"$out")
  [ "$roles" = '[]' ] || fail "A9 ($args) renders namespaced Roles: $roles"
done
out=$(rbac -f "$BASE_VALUES" --set remediation.enabled=true --set 'watch.namespaces={a,b}')
names=$(yq -p=json -o=json -I=0 '[.[] | select(.rules[].verbs[] == "delete") | .name] | unique' <<<"$out")
[ "$names" = '["orbital-orbital-remediation-cluster","orbital-remediation"]' ] || fail "A9 list delete rules live in $names"
echo "ok: A9 scope-never-widens-remediation"

echo "check-chart-rbac: all assertions passed"
