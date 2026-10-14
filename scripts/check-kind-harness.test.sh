#!/usr/bin/env bash
# Kind-free test of scripts/lib/kind-harness.sh (the shared kind safety harness). Nothing here touches a cluster,
# docker, the network or the real ~/.kube/config: `kind`, `kubectl`, `helm` and `curl` are stubs on PATH that only
# record their argv, and the "user kubeconfig" is a temp file named by KUBECONFIG.
# shellcheck disable=SC2016  # the bodies passed to `run` are meant to expand inside the child bash, not here
set -euo pipefail
cd "$(dirname "$0")/.."
LIB=$PWD/scripts/lib/kind-harness.sh
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

fail() { echo "FAIL: $1"; exit 1; }
ok() { echo "ok: $1"; }

# --- stubs -------------------------------------------------------------------------------------------------------
mkdir -p "$T/bin"
cat > "$T/bin/kind" <<'EOF'
#!/usr/bin/env bash
# records argv; `get clusters` prints $STUB_CLUSTERS; `delete cluster` empties it unless STUB_KIND_KEEP=1;
# `create cluster --config <f>` snapshots the config file (the lib deletes it later)
printf '%s\n' "$*" >> "$STUB_DIR/kind.log"
case "$1 $2" in
  "get clusters") cat "$STUB_DIR/clusters" 2>/dev/null || true ;;
  "delete cluster") [ "${STUB_KIND_KEEP:-0}" = 1 ] || : > "$STUB_DIR/clusters" ;;
  "create cluster")
    prev=""
    for a in "$@"; do
      [ "$prev" = "--config" ] && cp "$a" "$STUB_DIR/kind-config.yaml"
      prev=$a
    done
    ;;
esac
EOF
cat > "$T/bin/kubectl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIR/kubectl.log"
if [ "$1 $2" = "config current-context" ]; then echo "user-ctx"; fi
EOF
cat > "$T/bin/helm" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIR/helm.log"
EOF
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
# a download whose sha256 cannot match the pin: fetch_verified must reject it
# (the cilium chart URL is served a fixed body so a test can pin its digest)
body="not the calico manifest"
for a in "$@"; do case "$a" in *cilium-*.tgz) body="fake cilium chart" ;; esac; done
prev=""
for a in "$@"; do
  [ "$prev" = "-o" ] && echo "$body" > "$a"
  prev=$a
done
EOF
chmod +x "$T/bin/"*
export STUB_DIR=$T
export PATH=$T/bin:$PATH
export KUBECONFIG=$T/user-kubeconfig
echo "apiVersion: v1" > "$KUBECONFIG"

# reset: fresh logs and cluster list between cases
reset() { rm -f "$T"/*.log "$T/clusters" "$T/kind-config.yaml"; : > "$T/clusters"; }
# run <body>: run a body in a fresh bash with the lib sourced and the harness variables set
run() {
  bash -c "set -euo pipefail; set +x; . '$LIB'; NAME=kh-test; NS=orbital; CNI=\${CNI:-kindnet}; WORKERS=\${WORKERS:-0}; $1"
}

# 1. the lib exists and can be sourced
[ -f "$LIB" ] || fail "scripts/lib/kind-harness.sh is missing"
for fn in kh_init kh_create_cluster kh_install_calico kh_install_cilium kh_cleanup kc k h contains lacks eq until_ok; do
  run "type $fn >/dev/null" || fail "function $fn is not defined by the library"
done
ok "library defines every documented function"

# 2. kh_init refuses an existing cluster of that name and a CNI it does not know
reset
echo "kh-test" > "$T/clusters"
if run "kh_init" >"$T/out" 2>&1; then fail "kh_init accepted a pre-existing cluster"; fi
grep -qF "already exists" "$T/out" || fail "kh_init did not explain that the cluster already exists"
ok "kh_init refuses a pre-existing cluster"
reset
if CNI=weave run "kh_init" >"$T/out" 2>&1; then fail "kh_init accepted an unknown CNI"; fi
grep -qF "kindnet|calico|cilium" "$T/out" || fail "kh_init did not print the CNI usage"
ok "kh_init rejects an unknown CNI"

# 3. kh_cleanup: deletes with the temp kubeconfig, removes it, reports success when the user kubeconfig is untouched
reset
run 'kh_init; echo "$KC" > "$STUB_DIR/kc-path"; kh_cleanup' >"$T/out" 2>&1 || { cat "$T/out"; fail "kh_cleanup failed on an untouched user kubeconfig"; }
KCP=$(cat "$T/kc-path")
grep -qxF "delete cluster --name kh-test --kubeconfig $KCP" "$T/kind.log" || fail "kh_cleanup did not run 'kind delete cluster --name kh-test --kubeconfig <tmp>' (kind.log: $(cat "$T/kind.log"))"
[ ! -e "$KCP" ] || fail "kh_cleanup left the temp kubeconfig behind"
grep -qF "unchanged" "$T/out" || fail "kh_cleanup did not report the user kubeconfig as unchanged"
grep -qF "cluster kh-test deleted" "$T/out" || fail "kh_cleanup did not report the cluster as deleted"
ok "kh_cleanup deletes the cluster with --kubeconfig <tmp>, removes the temp kubeconfig, reports unchanged"

# 4. kh_cleanup returns non-zero when the user kubeconfig checksum changed
reset
rc=0
run 'kh_init; echo changed >> "$KUBECONFIG"; kh_cleanup' >"$T/out" 2>&1 || rc=$?
echo "apiVersion: v1" > "$KUBECONFIG"
[ "$rc" -ne 0 ] || fail "kh_cleanup returned 0 although the user kubeconfig changed"
grep -qF "FAIL: user kubeconfig changed" "$T/out" || fail "kh_cleanup did not say the user kubeconfig changed"
ok "kh_cleanup returns non-zero when the user kubeconfig checksum changed"

# 5. kh_cleanup returns non-zero when the cluster survives the delete
reset
rc=0
STUB_KIND_KEEP=1 run 'kh_init; echo kh-test > "$STUB_DIR/clusters"; kh_cleanup' >"$T/out" 2>&1 || rc=$?
[ "$rc" -ne 0 ] || fail "kh_cleanup returned 0 although the cluster still exists"
grep -qF "FAIL: cluster kh-test still exists after delete" "$T/out" || fail "kh_cleanup did not report the surviving cluster"
ok "kh_cleanup returns non-zero when the cluster still exists"

# 6. kc / k / h always pass explicit --kubeconfig and --context (and -n for k)
reset
run 'kh_init; kc get nodes; k get pods; h list; kh_cleanup' >/dev/null 2>&1 || fail "helper run failed"
grep -qE '^--kubeconfig [^ ]+ --context kind-kh-test get nodes$' "$T/kubectl.log" || fail "kc does not pass --kubeconfig/--context"
grep -qE '^--kubeconfig [^ ]+ --context kind-kh-test -n orbital get pods$' "$T/kubectl.log" || fail "k does not pass -n orbital"
grep -qE '^--kubeconfig [^ ]+ --kube-context kind-kh-test list$' "$T/helm.log" || fail "h does not pass --kubeconfig/--kube-context"
ok "kc, k and h pass explicit kubeconfig and context"

# 7. kh_create_cluster, single node kindnet: no config file, kubeconfig is the temp one
reset
run 'kh_init; kh_create_cluster; kh_cleanup' >/dev/null 2>&1 || fail "kindnet single-node create failed"
grep -qE '^create cluster --name kh-test --kubeconfig [^ ]+ --wait 60s$' "$T/kind.log" || fail "kindnet single-node create has the wrong argv: $(grep '^create' "$T/kind.log")"
ok "kh_create_cluster kindnet single node"

# 8. kh_create_cluster, WORKERS=2 adds exactly two worker nodes to the generated config
reset
WORKERS=2 run 'kh_init; kh_create_cluster; kh_cleanup' >/dev/null 2>&1 || fail "kindnet 2-worker create failed"
[ -f "$T/kind-config.yaml" ] || fail "no kind config was generated for WORKERS=2"
[ "$(grep -c 'role: worker' "$T/kind-config.yaml")" = 2 ] || fail "expected 2 worker nodes: $(cat "$T/kind-config.yaml")"
[ "$(grep -c 'role: control-plane' "$T/kind-config.yaml")" = 1 ] || fail "expected 1 control-plane node"
grep -qF "disableDefaultCNI" "$T/kind-config.yaml" && fail "kindnet must keep its default CNI"
ok "kh_create_cluster WORKERS=2 renders 1 control-plane + 2 workers"

# 9. calico: default CNI disabled, pod subnet set, the manifest is fetched verified (the stub curl serves a wrong file)
reset
rc=0
CNI=calico run 'kh_init; trap kh_cleanup EXIT; kh_create_cluster' >"$T/out" 2>&1 || rc=$?
grep -qF "disableDefaultCNI: true" "$T/kind-config.yaml" || fail "calico config does not disable the default CNI"
grep -qF "podSubnet: 192.168.0.0/16" "$T/kind-config.yaml" || fail "calico config has no podSubnet"
[ "$rc" -ne 0 ] || fail "a calico manifest with a wrong sha256 was accepted"
grep -qF "sha256" "$T/out" || fail "the sha256 mismatch was not reported"
ok "kh_install_calico is pinned: wrong digest aborts, config disables the default CNI"
grep -qE '^CALICO_VERSION=v3\.29\.3$' "$LIB" || fail "CALICO_VERSION pin is not v3.29.3"
grep -qE '^CALICO_COMMIT=b5d7d74c111d943251b61827ea88d9e5518f823b$' "$LIB" || fail "CALICO_COMMIT pin changed"
grep -qE '^CALICO_SHA256=9a575859428b822a224dedafc4238555b6b0f910f2abf12983f20f871860914e$' "$LIB" || fail "CALICO_SHA256 pin changed"
ok "calico pins match check-scope-kind.sh"

# 10. cilium: the chart .tgz is fetched verified (version + sha256 pinned) and installed from the local file against the
# temp kubeconfig; no cilium CLI and no Helm repo state needed. (The earlier `helm install cilium/cilium --repo URL`
# form failed with "chart not found" / "no cached repo found": found by the first real cilium run of check-env-kind.sh.)
reset
rc=0
CNI=cilium WORKERS=2 run 'kh_init; trap kh_cleanup EXIT; kh_create_cluster' >"$T/out" 2>&1 || rc=$?
[ "$rc" -ne 0 ] || fail "a cilium chart with a wrong sha256 was accepted"
grep -qF "sha256 mismatch" "$T/out" || fail "the cilium sha256 mismatch was not reported"
if grep -qF "upgrade --install cilium" "$T/helm.log" 2>/dev/null; then fail "helm installed a cilium chart that failed verification"; fi
grep -qE '^CILIUM_CHART_VERSION=[0-9]+\.[0-9]+\.[0-9]+$' "$LIB" || fail "CILIUM_CHART_VERSION is not a pinned x.y.z constant"
grep -qE '^CILIUM_CHART_SHA256=[0-9a-f]{64}$' "$LIB" || fail "CILIUM_CHART_SHA256 is not a pinned sha256"
grep -qF 'CILIUM_CHART_URL=https://helm.cilium.io/cilium-$CILIUM_CHART_VERSION.tgz' "$LIB" || fail "CILIUM_CHART_URL is not the versioned helm.cilium.io tarball"
FAKE_SHA=$(printf 'fake cilium chart\n' | shasum -a 256 | cut -d' ' -f1)
reset
CNI=cilium WORKERS=2 run "kh_init; CILIUM_CHART_SHA256=$FAKE_SHA; kh_create_cluster; kh_cleanup" >/dev/null 2>&1 || fail "cilium create failed"
VER=$(sed -n 's/^CILIUM_CHART_VERSION=//p' "$LIB")
grep -qE "^--kubeconfig [^ ]+ --kube-context kind-kh-test upgrade --install cilium [^ ]+ -n kube-system .*--wait" "$T/helm.log" || fail "cilium was not installed from the verified chart file: $(cat "$T/helm.log")"
if grep -qF -- "--repo" "$T/helm.log"; then fail "cilium install must not depend on Helm repo state (--repo)"; fi
grep -qF "disableDefaultCNI: true" "$T/kind-config.yaml" || fail "cilium config does not disable the default CNI"
[ "$(grep -c 'role: worker' "$T/kind-config.yaml")" = 2 ] || fail "cilium config lost the workers"
ok "kh_install_cilium is pinned $VER: a wrong digest aborts, the verified chart installs from a local file"

# 11. assertion helpers: pass silently-ish, fail loudly and non-zero
run 'contains "abc" b t1; lacks "abc" z t2; eq 1 1 t3' >"$T/out" 2>&1 || fail "assertion helpers failed on true assertions"
[ "$(grep -c '^ok: ' "$T/out")" = 3 ] || fail "assertion helpers did not print ok lines"
for bad in 'contains "abc" z t' 'lacks "abc" b t' 'eq 1 2 t'; do
  if run "$bad" >"$T/out" 2>&1; then fail "assertion helper accepted a false assertion: $bad"; fi
  grep -qF "FAIL t" "$T/out" || fail "assertion helper did not print FAIL for: $bad"
done
ok "contains, lacks and eq pass and fail correctly"

# 12. until_ok polls until success and times out otherwise
run 'n=0; f() { n=$((n+1)); [ "$n" -ge 2 ]; }; KH_POLL_SECS=1 until_ok 5 two-tries f' >/dev/null 2>&1 || fail "until_ok did not succeed on the second try"
rc=0
run 'KH_POLL_SECS=1 until_ok 2 never false' >"$T/out" 2>&1 || rc=$?
[ "$rc" -ne 0 ] || fail "until_ok returned 0 for a command that never succeeds"
grep -qF "timeout never" "$T/out" || fail "until_ok did not report the timeout"
ok "until_ok polls and times out"

echo "check-kind-harness: all checks passed"
