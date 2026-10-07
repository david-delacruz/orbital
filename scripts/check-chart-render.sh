#!/usr/bin/env bash
# Render-level assertions for charts/orbital (model-key wiring, schema). No cluster needed.
set -euo pipefail
cd "$(dirname "$0")/.."

CHART=charts/orbital
V=scripts/fixtures/chart-check-values.yaml
OVH_V=scripts/fixtures/ovh-shape-values.yaml
OVH_BASELINE=scripts/fixtures/ovh-shape-baseline.yaml
TMPDIR_=$(mktemp -d)
trap 'rm -rf "$TMPDIR_"' EXIT
SKIPPED=0

render() { helm template orbital "$CHART" -n orbital -f "$V" "$@"; }
must() { grep -qF -- "$1" <<<"$2" || { echo "FAIL: expected: $1"; exit 1; }; }
mustnot() { if grep -qF -- "$1" <<<"$2"; then echo "FAIL: unexpected: $1"; exit 1; fi; }

count() { grep -cF -- "$1" <<<"$2" || true; }
eqn() { [ "$1" = "$2" ] || { echo "FAIL: $3: got $1 want $2"; exit 1; }; }

STUB_B64=$(printf %s stub | base64)

# 1. default-fallback
out=$(render)
must "local-api-key: \"$STUB_B64\"" "$out"
must "byo-api-key: \"$STUB_B64\"" "$out"
echo "ok: default-fallback"

# 2. default-refs-unchanged
must 'secretKeyRef: { name: "orbital-model-keys", key: "byo-api-key" }' "$out"
must 'secretKeyRef: { name: "orbital-model-keys", key: "local-api-key" }' "$out"
echo "ok: default-refs-unchanged"

# 3. explicit-wins
out=$(render --set-string models.byo.apiKey=real-byo-123)
must "byo-api-key: \"$(printf %s real-byo-123 | base64)\"" "$out"
echo "ok: explicit-wins"

# 4. byo-external
out=$(render --set models.byo.existingSecret=ext-byo)
must 'secretKeyRef: { name: "ext-byo", key: "api-key" }' "$out"
mustnot 'byo-api-key:' "$out"
must "local-api-key: \"$STUB_B64\"" "$out"
echo "ok: byo-external"

# 5. custom-key
out=$(render --set models.byo.existingSecret=litellm-env --set models.byo.existingSecretKey=LITELLM_MASTER_KEY)
must 'secretKeyRef: { name: "litellm-env", key: "LITELLM_MASTER_KEY" }' "$out"
echo "ok: custom-key"

# 6. both-external
out=$(render --set models.byo.existingSecret=a --set models.local.existingSecret=b)
mustnot 'name: orbital-model-keys' "$out"
echo "ok: both-external"

# 7. ovh-shape
out=$(render --set-string models.local.apiKey="" --set-string models.byo.apiKey=K1)
must "byo-api-key: \"$(printf %s K1 | base64)\"" "$out"
must "local-api-key: \"$STUB_B64\"" "$out"
echo "ok: ovh-shape"

# 6b. apiKey + existingSecret for the same tier is rejected with a clear message (both tiers)
for tier in byo local; do
  if err=$(render --set-string "models.$tier.apiKey=K1" --set "models.$tier.existingSecret=ext" 2>&1); then
    echo "FAIL: expected apiKey+existingSecret error for $tier"; exit 1
  fi
  must "models.$tier: set either apiKey or existingSecret, not both" "$err"
done
# ...but each alone, and different sources on different tiers, still render
render --set-string models.byo.apiKey=K1 --set models.local.existingSecret=ext >/dev/null
echo "ok: apikey-and-existingsecret-conflict"

# 8. schema-missing-byo-baseurl-only (models.local is optional; byo defaults to openai-compatible and needs a baseUrl)
if err=$(helm template orbital "$CHART" 2>&1); then echo "FAIL: expected schema/gate error"; exit 1; fi
must 'models.byo.baseUrl' "$err"; mustnot 'models.local.baseUrl' "$err"
echo "ok: schema-missing-byo-baseurl-only"

# 9. schema-bad-cidr
if err=$(render --set network.kubernetesServiceCIDR=not-a-cidr 2>&1); then echo "FAIL: expected CIDR schema error"; exit 1; fi
must 'kubernetesServiceCIDR' "$err"
echo "ok: schema-bad-cidr"

# 10. schema-ipv6-ok
render --set network.kubernetesServiceCIDR=fd00::1/128 >/dev/null
echo "ok: schema-ipv6-ok"

# 11. schema-bad-type
if render --set models.byo.networkPolicy.port=abc >/dev/null 2>&1; then echo "FAIL: expected type error for port=abc"; exit 1; fi
echo "ok: schema-bad-type"

# 11b. schema-watch-namespace: a non-DNS-label watch namespace would make every tick append fail
# (the tick schema only accepts DNS labels) and leave the UI on "Waiting for the first scan".
for bad in 'Apps' 'my_ns' '-apps' 'apps-' 'a.b' 'ns with space'; do
  if err=$(render --set-string "namespace.watch=$bad" 2>&1); then echo "FAIL: expected namespace.watch schema error for '$bad'"; exit 1; fi
  must 'watch' "$err"
done
if render --set-string "namespace.watch=$(printf 'a%.0s' $(seq 1 64))" >/dev/null 2>&1; then echo "FAIL: expected namespace.watch >63 chars to be rejected"; exit 1; fi
render --set-string namespace.watch=apps >/dev/null
render --set-string namespace.watch=firstrun-apps >/dev/null
render --set-string namespace.watch= >/dev/null
echo "ok: schema-watch-namespace"

SAAS() { helm template orbital "$CHART" -n orbital "$@"; }
EXCEPT_LIST="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 127.0.0.0/8"

# 12. saas-anthropic-minimal (the one-line UX: no fixture file, no networkpolicy values)
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key)
must '{ name: ORBITAL_MODEL_BYO_PROVIDER, value: "anthropic" }' "$out"
must 'secretKeyRef: { name: "my-key", key: "api-key" }' "$out"
mustnot 'ORBITAL_MODEL_LOCAL_BASE_URL' "$out"
mustnot 'ORBITAL_MODEL_LOCAL_API_KEY' "$out"
mustnot 'ANTHROPIC_BASE_URL' "$out"
mustnot 'ORBITAL_MODEL_BYO_BASE_URL' "$out"
must 'cidr: 0.0.0.0/0' "$out"
must '- { protocol: TCP, port: 443 }' "$out"
echo "ok: saas-anthropic-minimal"

# 13. saas-except-invariant (PP4): every excluded range plus the IPv4 API-server CIDR is listed
for c in $EXCEPT_LIST 10.96.0.1/32; do must "- $c" "$out"; done
echo "ok: saas-except-invariant"

# 14. saas-anthropic-apikey: the key only ever appears base64-encoded in the rendered Secret
out=$(SAAS --set models.byo.provider=anthropic --set-string models.byo.apiKey=sk-ant-x)
must "byo-api-key: \"$(printf %s sk-ant-x | base64)\"" "$out"
[ "$(grep -c 'sk-ant-x' <<<"$out" || true)" = "0" ] || { echo "FAIL: plaintext key in render"; exit 1; }
echo "ok: saas-anthropic-apikey"

# 15. saas-external-disabled-fails
if err=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set models.byo.networkPolicy.external.mode=off 2>&1); then
  echo "FAIL: expected egress-path error"; exit 1
fi
must 'models.byo needs an egress path' "$err"
echo "ok: saas-external-disabled-fails"

# 16. openai-requires-model
if err=$(SAAS --set models.byo.provider=openai --set models.byo.existingSecret=k 2>&1); then
  echo "FAIL: expected openai model error"; exit 1
fi
must 'models.byo.model is required for provider openai' "$err"
SAAS --set models.byo.provider=openai --set models.byo.existingSecret=k --set models.byo.model=gpt-x >/dev/null
echo "ok: openai-requires-model"

# 17. anthropic-baseurl-v1-fails
if err=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set models.byo.baseUrl=https://gw.example/v1 --set models.byo.networkPolicy.external.mode=on 2>&1); then
  echo "FAIL: expected /v1 suffix error"; exit 1
fi
must 'without the /v1 suffix' "$err"
echo "ok: anthropic-baseurl-v1-fails"

# 18. anthropic-gateway (in-cluster gateway: ANTHROPIC_BASE_URL set, external egress auto-off)
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set models.byo.baseUrl=http://gw.gw.svc:8080 \
  --set-json 'models.byo.networkPolicy.podSelector={"app":"gw"}' --set-json 'models.byo.networkPolicy.namespaceSelector={"kubernetes.io/metadata.name":"gw"}')
must '{ name: ANTHROPIC_BASE_URL, value: "http://gw.gw.svc:8080" }' "$out"
mustnot '0.0.0.0/0' "$out"
echo "ok: anthropic-gateway"

# 19. ipv6-service-cidr (an IPv6 except under an IPv4 cidr is rejected by the API server: never appended)
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set network.kubernetesServiceCIDR=fd00::1/128)
[ "$(grep -c -- '- fd00::1/128' <<<"$out" || true)" = "0" ] || { echo "FAIL: IPv6 CIDR appended to except"; exit 1; }
must 'cidr: 0.0.0.0/0' "$out"
echo "ok: ipv6-service-cidr"

# 20. additional-cidrs
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set-json 'models.byo.networkPolicy.external.additionalCIDRs=["10.20.30.40/32"]')
must 'cidr: 10.20.30.40/32' "$out"
echo "ok: additional-cidrs"

# 20b. empty-cidrs-fail (CRITICAL): an empty/null cidrs list used to render `- to:` with no peers,
# which allows ALL destinations on 443 (RFC1918, metadata). It must fail instead.
EXT_BASE=(--set models.byo.provider=anthropic --set models.byo.existingSecret=k)
GW_SEL=(--set-json 'models.byo.networkPolicy.podSelector={"app":"gw"}' --set-json 'models.byo.networkPolicy.namespaceSelector={"kubernetes.io/metadata.name":"gw"}')
for empty in '[]' 'null'; do
  if err=$(SAAS "${EXT_BASE[@]}" --set-json "models.byo.networkPolicy.external.cidrs=$empty" 2>&1); then
    echo "FAIL: cidrs=$empty rendered (open egress); expected a fail"; exit 1
  fi
  must 'models.byo.networkPolicy.external' "$err"
  must 'cidrs' "$err"
done
echo "ok: empty-cidrs-fail"

# 20c. custom cidrs and the default list (with except) render with no empty `to:`
out=$(SAAS "${EXT_BASE[@]}" --set-json 'models.byo.networkPolicy.external.cidrs=["198.51.100.0/24"]')
must 'cidr: 198.51.100.0/24' "$out"
mustnot 'cidr: 0.0.0.0/0' "$out"
out=$(SAAS "${EXT_BASE[@]}")
must 'cidr: 0.0.0.0/0' "$out"
must '- 169.254.0.0/16' "$out"
echo "ok: cidrs-custom-and-default"

# 20d. additional-cidrs-only: cidrs=[] is fine when additionalCIDRs supplies the peer
out=$(SAAS "${EXT_BASE[@]}" --set-json 'models.byo.networkPolicy.external.cidrs=[]' --set-json 'models.byo.networkPolicy.external.additionalCIDRs=["10.20.30.40/32"]')
must 'cidr: 10.20.30.40/32' "$out"
mustnot '0.0.0.0/0' "$out"
echo "ok: additional-cidrs-only"

# 20e. mode is a string enum (settable via --set, survives --reuse-values)
out=$(SAAS "${EXT_BASE[@]}" --set models.byo.networkPolicy.external.mode=auto)
must 'cidr: 0.0.0.0/0' "$out"
out=$(SAAS "${EXT_BASE[@]}" --set models.byo.baseUrl=http://gw.gw.svc:8080 "${GW_SEL[@]}" --set models.byo.networkPolicy.external.mode=on)
must 'cidr: 0.0.0.0/0' "$out"
out=$(SAAS "${EXT_BASE[@]}" "${GW_SEL[@]}" --set models.byo.networkPolicy.external.mode=off)
mustnot '0.0.0.0/0' "$out"
if err=$(SAAS "${EXT_BASE[@]}" --set models.byo.networkPolicy.external.mode=maybe 2>&1); then
  echo "FAIL: expected mode enum error"; exit 1
fi
must 'mode' "$err"
echo "ok: external-mode-enum"

# 20f. the old boolean `enabled` is removed: setting it fails loudly instead of silently diverging
if err=$(SAAS "${EXT_BASE[@]}" --set models.byo.networkPolicy.external.enabled=true 2>&1); then
  echo "FAIL: expected enabled-removed error"; exit 1
fi
must 'external.enabled was replaced by models.byo.networkPolicy.external.mode' "$err"
echo "ok: external-enabled-removed"

# 21. openai-compatible-external (e.g. OpenRouter): explicit opt-in, no podSelector needed
out=$(SAAS --set models.byo.baseUrl=https://openrouter.example/api/v1 --set models.byo.networkPolicy.external.mode=on --set models.byo.existingSecret=k)
must 'cidr: 0.0.0.0/0' "$out"
must 'ORBITAL_MODEL_BYO_PROVIDER, value: "openai-compatible"' "$out"
echo "ok: openai-compatible-external"

# 22. hybrid-local-plus-anthropic
out=$(render --set models.byo.provider=anthropic --set models.byo.baseUrl= --set models.byo.existingSecret=k)
must 'app: local-model' "$out"
must 'cidr: 0.0.0.0/0' "$out"
must 'ORBITAL_MODEL_LOCAL_BASE_URL' "$out"
echo "ok: hybrid-local-plus-anthropic"

# 23. schema-bad-provider
if err=$(SAAS --set models.byo.provider=claude --set models.byo.existingSecret=k 2>&1); then
  echo "FAIL: expected provider schema error"; exit 1
fi
must 'provider' "$err"
echo "ok: schema-bad-provider"

# 24. ovh-shape-unchanged (PP5/PP3): the in-cluster LiteLLM render gains exactly the four known env lines
# The fixture carries apiKey "" for both tiers like the real values-ovh.yaml (offline renders show
# the `stub` placeholder); the baseline was rendered from git HEAD's (pre-SaaS) chart for this fixture.
# Known differences outside the pod env are normalised away first: (a) an explanatory comment line,
# (b) offline renders of an empty apiKey show the `stub` placeholder in the Secret (`helm upgrade`
# keeps the live key via lookup), (c) key names inside secretKeyRef are now quoted (same YAML value),
# (d) the distribution hardening (container securityContext + pod seccompProfile) did not exist in
# the baseline and is asserted separately by dist-non-root.
norm() {
  grep -v -e '# Upgrade-safe: see orbital.modelKeyB64' -e '^          securityContext:$' \
    -e 'runAsNonRoot: true' -e 'runAsUser: 1000' -e 'runAsGroup: 1000' -e 'allowPrivilegeEscalation: false' \
    -e 'capabilities: { drop' -e 'seccompProfile: { type: RuntimeDefault }' "$1" \
    | sed -E -e 's/(local|byo)-api-key: "(c3R1Yg==)?"/\1-api-key: <KEY>/' -e 's/key: "?(local|byo)-api-key"? \}/key: \1-api-key }/'
}
helm template orbital "$CHART" -n orbital -f "$OVH_V" > "$TMPDIR_/ovh.yaml"
norm "$OVH_BASELINE" > "$TMPDIR_/ovh-base.n"; norm "$TMPDIR_/ovh.yaml" > "$TMPDIR_/ovh-new.n"
d=$(diff "$TMPDIR_/ovh-base.n" "$TMPDIR_/ovh-new.n" || true)
[ -z "$(grep '^<' <<<"$d" || true)" ] || { echo "FAIL: OVH render lost or changed lines:"; grep '^<' <<<"$d"; exit 1; }
[ "$(grep -c '^>' <<<"$d" || true)" = "4" ] || { echo "FAIL: OVH render must gain exactly 4 lines:"; echo "$d"; exit 1; }
[ -z "$(grep '^>' <<<"$d" | grep -vE 'ORBITAL_MODEL_BYO_(PROVIDER|TRIAGE_MODEL)|ORBITAL_REMEDIATION_ENABLED' || true)" ] || { echo "FAIL: OVH render gained unexpected lines:"; grep '^>' <<<"$d"; exit 1; }
must 'ORBITAL_MODEL_BYO_PROVIDER' "$(cat "$TMPDIR_/ovh.yaml")"
mustnot '0.0.0.0/0' "$(cat "$TMPDIR_/ovh.yaml")"
echo "ok: ovh-shape-unchanged"

# 24a. ovh-shape-without-optin (DD4): without the explicit opt-in the executor and its RBAC vanish
out=$(helm template orbital "$CHART" -n orbital -f "$OVH_V" --set remediation.enabled=false)
mustnot 'remediation-executor' "$out"
must 'ingress: []' "$out"
echo "ok: ovh-shape-without-optin"

# 24b. the real values-ovh.yaml (read-only reference, only when checked out next to this repo) renders
# with no 0.0.0.0/0 rule; the output is discarded apart from these assertions.
REAL_OVH=../k8s-apps/orbital/values-ovh.yaml
if [ -f "$REAL_OVH" ]; then
  real=$(helm template orbital "$CHART" -n orbital -f "$REAL_OVH")
  mustnot '0.0.0.0/0' "$real"
  must 'ORBITAL_MODEL_BYO_PROVIDER, value: "openai-compatible"' "$real"
  echo "ok: real-values-ovh-renders"
else
  echo "skip: real-values-ovh-renders ($REAL_OVH not found)"
fi

# 24c. real-values-ovh-parity (read-only reference): the new chart with the opt-in must equal the
# base-ref chart's render plus exactly the two ORBITAL_REMEDIATION_ENABLED lines (DD4, PP3).
# Set PARITY_BASE_REF to the commit before Phase P1 if other chart changes landed.
# The opt-in is applied with --set because the real file may not carry it yet; with it explicitly
# off, the executor and its RBAC must disappear (fail safe).
if [ -f "$REAL_OVH" ]; then
  mkdir -p "$TMPDIR_/base"
  git archive "${PARITY_BASE_REF:-4e360c7}" charts/orbital | tar -x -C "$TMPDIR_/base"
  helm template orbital "$TMPDIR_/base/charts/orbital" -n orbital -f "$REAL_OVH" > "$TMPDIR_/real-base.yaml"
  helm template orbital "$CHART" -n orbital -f "$REAL_OVH" --set remediation.enabled=true > "$TMPDIR_/real-new.yaml"
  norm "$TMPDIR_/real-base.yaml" > "$TMPDIR_/real-base.n"; norm "$TMPDIR_/real-new.yaml" > "$TMPDIR_/real-new.n"
  d=$(diff "$TMPDIR_/real-base.n" "$TMPDIR_/real-new.n" || true)
  [ -z "$(grep '^<' <<<"$d" || true)" ] || { echo "FAIL: real OVH render lost or changed lines:"; grep '^<' <<<"$d"; exit 1; }
  [ "$(grep -c '^>' <<<"$d" || true)" = "2" ] || { echo "FAIL: real OVH render must gain exactly 2 lines:"; echo "$d"; exit 1; }
  [ -z "$(grep '^>' <<<"$d" | grep -vF 'ORBITAL_REMEDIATION_ENABLED, value: "true"' || true)" ] || { echo "FAIL: real OVH render gained unexpected lines:"; grep '^>' <<<"$d"; exit 1; }
  if [ "$(yq '.remediation.enabled // false' "$REAL_OVH")" != "true" ]; then
    echo "WARN: real values-ovh.yaml has no remediation.enabled=true; upgrade.sh would REMOVE remediation-executor (ADR 0010 D4)"
  fi
  # fail safe: with the opt-in off no executor, no remediation RBAC, only read verbs
  helm template orbital "$CHART" -n orbital -f "$REAL_OVH" --set remediation.enabled=false > "$TMPDIR_/real-off.yaml"
  off=$(cat "$TMPDIR_/real-off.yaml")
  mustnot 'remediation-executor' "$off"
  mustnot 'orbital-remediation' "$off"
  mustnot 'orbital-orchestrator-internal' "$off"
  must 'ingress: []' "$off"
  verbs_off=$(yq ea -o=json -I=0 '[select(.kind == "ClusterRole" or .kind == "Role") | .rules[].verbs[]] | unique | sort' "$TMPDIR_/real-off.yaml")
  eqn "$verbs_off" '["get","list","watch"]' real-values-ovh-without-optin-readonly
  echo "ok: real-values-ovh-parity (and fail-safe without the opt-in)"
else
  echo "skip: real-values-ovh-parity ($REAL_OVH not found)"
fi

# 25. notes-saas (helm template does not render NOTES.txt; --dry-run=client does)
if notes=$(helm install orbital "$CHART" -n orbital --dry-run=client --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key 2>&1); then
  must 'Model: anthropic / claude-sonnet-5-5 (triage: claude-haiku-4-5-20251001, no local model)' "$notes"
  must 'Cluster data leaves the cluster' "$notes"
  must 'Daily spend cap: $5' "$notes"
  must 'External egress: TCP 443 to public IPv4' "$notes"
  must 'Status panel:' "$notes"
  must '/api/status' "$notes"
  must 'Remediation: off (read-only install)' "$notes"
  echo "ok: notes-saas"
elif grep -q 'Kubernetes cluster unreachable' <<<"$notes"; then
  echo "skip: notes-saas (dry-run=client needs a cluster here; covered by check-saas-kind.sh S-N)"
  SKIPPED=1
else
  echo "FAIL: helm install --dry-run=client failed:"; echo "$notes"; exit 1
fi

# 25b. notes-status (cluster-free). helm template never renders NOTES.txt and a client dry-run needs a
# cluster, so render a throwaway copy of the chart with NOTES.txt as an ordinary template. `lookup`
# returns empty in both modes, so the "executor removed" notice is covered live by the kind scripts.
mkdir -p "$TMPDIR_/notes-chart"
cp -R "$CHART/." "$TMPDIR_/notes-chart/"
{
  echo '{{- define "notes.body" }}'
  cat "$CHART/templates/NOTES.txt"
  echo '{{- end }}'
  echo 'apiVersion: v1'
  echo 'kind: ConfigMap'
  echo 'metadata: { name: notes-copy }'
  echo 'data:'
  echo '  notes: |'
  echo '{{ include "notes.body" . | indent 4 }}'
} > "$TMPDIR_/notes-chart/templates/notes-copy.yaml"
render_notes() { helm template orbital "$TMPDIR_/notes-chart" -n orbital -f "$V" --show-only templates/notes-copy.yaml "$@"; }
notes=$(render_notes)
must 'Status panel:' "$notes"
must '/api/status' "$notes"
must 'Remediation: off (read-only install)' "$notes"
mustnot 'Remediation: ON' "$notes"
notes=$(render_notes --set remediation.enabled=true)
must 'Status panel:' "$notes"
must 'Remediation: ON' "$notes"
echo "ok: notes-status"

# --- distribution: image defaults, digest, pull secrets, non-root (distribution plan PP3) ---
APPV=$(helm show chart "$CHART" | awk '/^appVersion:/{gsub(/"/,"",$2);print $2}')

# 26. dist-default-image: published image at appVersion on exactly the 3 containers
out=$(render)
eqn "$(count "image: \"ghcr.io/volkz/orbital:$APPV\"" "$out")" 2 dist-default-image
echo "ok: dist-default-image"

# 27. dist-image-override
out=$(render --set image.repository=registry.example.com/me/orbital --set-string image.tag=1.2.3)
eqn "$(count 'image: "registry.example.com/me/orbital:1.2.3"' "$out")" 2 dist-image-override
echo "ok: dist-image-override"

# 28. dist-production-shape (BC6/E10): explicit repo+tag render exactly as given
out=$(render -f scripts/fixtures/local-image-values.yaml)
eqn "$(count 'image: "orbital-orchestrator-server:572f3e090a6a"' "$out")" 2 dist-production-shape
mustnot 'ghcr.io/' "$out"
echo "ok: dist-production-shape"

# 29. dist-digest (E8): digest wins over tag
D=sha256:$(printf 'a%.0s' $(seq 64))
out=$(render --set image.digest=$D)
eqn "$(count "image: \"ghcr.io/volkz/orbital@$D\"" "$out")" 2 dist-digest
echo "ok: dist-digest"

# 30. dist-schema-bad-digest
if render --set image.digest=sha256:xyz >/dev/null 2>&1; then echo "FAIL: expected digest schema error"; exit 1; fi
echo "ok: dist-schema-bad-digest"

# 31. dist-pull-secrets (E9): not rendered when empty, on both Deployments when set
mustnot 'imagePullSecrets' "$(render)"
out=$(render --set 'imagePullSecrets[0].name=ghcr-pull')
eqn "$(count 'imagePullSecrets:' "$out")" 1 dist-pull-secrets-key
eqn "$(count '- name: ghcr-pull' "$out")" 1 dist-pull-secrets-name
echo "ok: dist-pull-secrets"

# 32. dist-non-root (BC5): every chart container runs non-root with no privilege escalation
out=$(render)
eqn "$(count 'runAsNonRoot: true' "$out")" 2 dist-runAsNonRoot
eqn "$(count 'allowPrivilegeEscalation: false' "$out")" 2 dist-noPrivEsc
eqn "$(count 'runAsUser: 1000' "$out")" 2 dist-runAsUser
eqn "$(count 'type: RuntimeDefault' "$out")" 1 dist-seccomp
echo "ok: dist-non-root"

# 32b. dist-non-root-remediation: with the executor on, the previous (3-container) numbers hold
out=$(render --set remediation.enabled=true)
eqn "$(count 'runAsNonRoot: true' "$out")" 3 dist-rem-runAsNonRoot
eqn "$(count 'allowPrivilegeEscalation: false' "$out")" 3 dist-rem-noPrivEsc
eqn "$(count 'runAsUser: 1000' "$out")" 3 dist-rem-runAsUser
eqn "$(count 'type: RuntimeDefault' "$out")" 2 dist-rem-seccomp
out=$(render --set remediation.enabled=true --set 'imagePullSecrets[0].name=ghcr-pull')
eqn "$(count 'imagePullSecrets:' "$out")" 2 dist-rem-pull-secrets
echo "ok: dist-non-root-remediation"

if [ "$SKIPPED" = "1" ]; then
  echo "check-chart-render: all assertions passed (1 skipped: notes-saas)"
else
  echo "check-chart-render: all assertions passed"
fi
