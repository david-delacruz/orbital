#!/usr/bin/env bash
# Static proof that the hand-applied remote reader RBAC (ADR 0013) is exactly the intended read-only rule set.
# The YAML is PARSED (yq), so quoting style (["secrets"], [secrets], ['secrets']) cannot hide a rule, and the
# rule set is compared to the exact expected one rather than grepped for forbidden words. After checking the
# real artifact the script mutates copies of it and requires every mutation to be caught (self-test).
# The live proof (a token-only kubeconfig against a real API server) is scripts/check-remote-kind.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
F=${ORBITAL_RBAC_FILE:-docs/remote-clusters/orbital-remote-reader.yaml}
command -v yq >/dev/null || { echo "FAIL: yq is required"; exit 1; }
command -v jq >/dev/null || { echo "FAIL: jq is required"; exit 1; }

# The exact rules of each ClusterRole (mirrors orbital.workloadsRules and clusterrole.yaml), normalised.
EXPECTED_NAMESPACED='[
 {"apiGroups":[""],"resources":["events","pods"],"verbs":["get","list","watch"]},
 {"apiGroups":[""],"resources":["pods/log"],"verbs":["get"]},
 {"apiGroups":[""],"resources":["services"],"verbs":["get","list","watch"]},
 {"apiGroups":["apps"],"resources":["deployments"],"verbs":["get","list","watch"]},
 {"apiGroups":["networking.k8s.io"],"resources":["networkpolicies"],"verbs":["get","list","watch"]},
 {"apiGroups":["rbac.authorization.k8s.io"],"resources":["rolebindings"],"verbs":["get","list","watch"]},
 {"apiGroups":["rbac.authorization.k8s.io"],"resources":["roles"],"verbs":["get","list","watch"]}
]'
EXPECTED_CLUSTER='[
 {"apiGroups":["rbac.authorization.k8s.io"],"resources":["clusterrolebindings"],"verbs":["get","list","watch"]},
 {"apiGroups":["rbac.authorization.k8s.io"],"resources":["clusterroles"],"verbs":["get","list","watch"]}
]'

# Prints one problem per line; empty output = the file is the intended one.
problems() {
  local file=$1 docs
  docs=$(yq -o=json -I=0 '.' "$file" | jq -s '.') || { echo "unparseable YAML"; return; }
  jq -r --argjson ns "$EXPECTED_NAMESPACED" --argjson cl "$EXPECTED_CLUSTER" '
    def norm: map({apiGroups:((.apiGroups//[])|sort), resources:((.resources//[])|sort), verbs:((.verbs//[])|sort)}) | sort_by(tojson);
    def kinds(k): map(select(.kind==k));
    [
      ( [ .[] | select(.kind=="ClusterRole") | .rules[]? | select(has("nonResourceURLs") or has("resourceNames")) ] | if length>0 then "a rule uses nonResourceURLs or resourceNames" else empty end ),
      ( [ .[] | select(.kind=="ClusterRole") | .rules[]? | ((.apiGroups//[]) + (.resources//[]) + (.verbs//[]))[] | select(. == "*") ] | if length>0 then "wildcard in a rule" else empty end ),
      ( (kinds("ClusterRole") | map(select(.metadata.name=="orbital-remote-reader-namespaced")) | .[0].rules // []) as $r
        | if ($r|norm) != ($ns|norm) then "orbital-remote-reader-namespaced rules differ from the expected set" else empty end ),
      ( (kinds("ClusterRole") | map(select(.metadata.name=="orbital-remote-reader-cluster")) | .[0].rules // []) as $r
        | if ($r|norm) != ($cl|norm) then "orbital-remote-reader-cluster rules differ from the expected set" else empty end ),
      ( if (kinds("ClusterRole")|length) != 2 then "expected exactly 2 ClusterRoles" else empty end ),
      ( if (kinds("Role")|length) != 0 then "expected no Role" else empty end ),
      ( if (kinds("RoleBinding")|length) != 0 then "expected no RoleBinding in the artifact (bound per namespace by hand)" else empty end ),
      ( if (kinds("ClusterRoleBinding")|length) != 1 then "expected exactly 1 ClusterRoleBinding" else empty end ),
      ( (kinds("ClusterRoleBinding")[0] // {}) as $b
        | if ($b.roleRef.name != "orbital-remote-reader-cluster" or $b.roleRef.kind != "ClusterRole"
              or ($b.subjects|length) != 1 or $b.subjects[0].kind != "ServiceAccount"
              or $b.subjects[0].name != "orbital-reader" or $b.subjects[0].namespace != "orbital-remote")
          then "the ClusterRoleBinding must bind only the orbital-reader ServiceAccount to the cluster role" else empty end ),
      ( if (kinds("ServiceAccount")|length) != 1 then "expected exactly 1 ServiceAccount"
        elif (kinds("ServiceAccount")[0].automountServiceAccountToken) != false then "the ServiceAccount must not automount a token" else empty end )
    ] | .[]' <<<"$docs" || echo "rule evaluation failed (treated as a failure)"
}

out=$(problems "$F")
if [ -n "$out" ]; then
  echo "FAIL: $F:"; echo "$out" | sed 's/^/  - /'; exit 1
fi

# Self-test: each mutation of the real artifact must be reported. A mutation that passes means the check is blind.
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mutate() { # $1 name, $2 perl substitution
  perl -0pe "$2" "$F" > "$T/$1.yaml"
  if [ -z "$(problems "$T/$1.yaml")" ]; then echo "FAIL: self-test: mutation '$1' was not caught"; exit 1; fi
}
cmp -s "$F" "$F" # sanity: the source exists and is readable
mutate write-verb       's/verbs: \["get", "list", "watch"\]/verbs: ["get", "list", "watch", "create"]/'
mutate secrets-dq       's/resources: \["pods", "events"\]/resources: ["pods", "events", "secrets"]/'
mutate secrets-bare     's/resources: \["pods", "events"\]/resources: [pods, events, secrets]/'
mutate secrets-sq       "s/resources: \\[\"pods\", \"events\"\\]/resources: ['pods', 'secrets']/"
mutate configmaps       's/resources: \["services"\]/resources: ["services", "configmaps"]/'
mutate logs-list        's/resources: \["pods\/log"\]\n    verbs: \["get"\]/resources: ["pods\/log"]\n    verbs: ["get", "list"]/'
mutate wildcard-verb    's/verbs: \["get"\]/verbs: ["*"]/'
mutate nonresource-url  's/(rules:\n)/$1  - nonResourceURLs: ["*"]\n    verbs: ["get"]\n/'
mutate exec             's/resources: \["services"\]/resources: ["services", "pods\/exec"]/'
mutate automount        's/automountServiceAccountToken: false/automountServiceAccountToken: true/'
mutate extra-binding    's/(kind: ClusterRoleBinding\n)/$1/; s/name: orbital-reader\n    namespace: orbital-remote$/name: other\n    namespace: orbital-remote/'

echo "ok: remote reader RBAC is exactly the read-only rule set (2 ClusterRoles, 1 ClusterRoleBinding, 1 ServiceAccount); 11 mutations caught"
