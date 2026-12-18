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

# 2b. per-agent models (ADR 0017): no override renders no agent env; an override renders only its own lines
mustnot 'ORBITAL_MODEL_AGENT_' "$out"
out=$(render --set models.agents.posture.model=claude-opus-5-5 --set models.agents.network.triageModel=gpt-mini)
must '- { name: ORBITAL_MODEL_AGENT_POSTURE_MODEL, value: "claude-opus-5-5" }' "$out"
must '- { name: ORBITAL_MODEL_AGENT_NETWORK_TRIAGE_MODEL, value: "gpt-mini" }' "$out"
mustnot 'ORBITAL_MODEL_AGENT_POSTURE_TRIAGE_MODEL' "$out"
mustnot 'ORBITAL_MODEL_AGENT_WORKLOADS_' "$out"
# --reuse-values from a release that predates models.agents still renders
out=$(render --set models.agents=null)
mustnot 'ORBITAL_MODEL_AGENT_' "$out"
if render --set models.agents.billing.model=x >/dev/null 2>&1; then echo "FAIL: expected schema error for unknown agent"; exit 1; fi
echo "ok: per-agent-models"

# 2c. named gateways (ADR 0017)
out=$(render)
mustnot 'ORBITAL_MODEL_GATEWAYS' "$out"
mustnot 'ORBITAL_MODEL_GW_' "$out"
GW=(--set models.gateways.open-router.baseUrl=https://openrouter.example/api/v1
    --set models.gateways.open-router.networkPolicy.external.mode=on
    --set models.gateways.ant.provider=anthropic --set models.gateways.ant.existingSecret=ant-key
    --set models.gateways.mesh.baseUrl=http://litellm.ai.svc:4000/v1
    --set models.gateways.mesh.networkPolicy.podSelector.app=litellm
    --set models.gateways.mesh.networkPolicy.namespaceSelector.team=ai
    --set models.gateways.mesh.networkPolicy.port=4000
    --set models.agents.network.gateway=open-router --set models.agents.network.model=gpt-5
    --set models.agents.posture.gateway=ant)
out=$(render "${GW[@]}")
must '- { name: ORBITAL_MODEL_GATEWAYS, value: "ant,mesh,open-router" }' "$out"
must '- { name: ORBITAL_MODEL_GW_OPEN_ROUTER_PROVIDER, value: "openai-compatible" }' "$out"
must '- { name: ORBITAL_MODEL_GW_OPEN_ROUTER_BASE_URL, value: "https://openrouter.example/api/v1" }' "$out"
must 'secretKeyRef: { name: "orbital-model-keys", key: "gw-open-router-api-key" }' "$out"
must 'secretKeyRef: { name: "ant-key", key: "api-key" }' "$out"
must "gw-open-router-api-key: \"$STUB_B64\"" "$out"
mustnot 'gw-ant-api-key:' "$out"
mustnot 'ORBITAL_MODEL_GW_ANT_BASE_URL' "$out"
must '- { name: ORBITAL_MODEL_AGENT_NETWORK_GATEWAY, value: "open-router" }' "$out"
must '- { name: ORBITAL_MODEL_AGENT_POSTURE_GATEWAY, value: "ant" }' "$out"
must '# Named model gateway mesh (ADR 0017), in-cluster endpoint.' "$out"
must '- { protocol: TCP, port: 4000 }' "$out"
must '# Named model gateway open-router (ADR 0017), external endpoint' "$out"
must '# Named model gateway ant (ADR 0017), external endpoint' "$out"
mustnot '# Named model gateway mesh (ADR 0017), external endpoint' "$out"
eqn "$(count 'except:' "$out")" 2 "both gateway external rules carry the except list (byo external is off here)"
echo "ok: named-gateways"
out=$(render --set-string models.gateways.gw1.apiKey=gw-secret-1 --set models.gateways.gw1.provider=openai --set models.agents.identity.gateway=gw1 --set models.agents.identity.model=gpt-5)
must "gw-gw1-api-key: \"$(printf %s gw-secret-1 | base64)\"" "$out"
mustnot 'gw-secret-1' "$out"
echo "ok: named-gateway-chart-key"
# both models.byo and models.local on existingSecret: the Secret still exists for a chart-managed gateway key
out=$(render --set models.byo.existingSecret=b --set models.local.existingSecret=l --set models.gateways.gw1.provider=openai)
must 'name: orbital-model-keys' "$out"
mustnot 'byo-api-key:' "$out"
echo "ok: named-gateway-secret-only"
fails() { local msg=$1; shift; local err; if err=$(render "$@" 2>&1); then echo "FAIL: expected render error: $msg"; exit 1; fi; grep -qF -- "$msg" <<<"$err" || { echo "FAIL: wrong error for $msg: $err"; exit 1; }; }
fails 'baseUrl is required for provider openai-compatible' --set models.gateways.gw1.networkPolicy.external.mode=on
fails 'takes no baseUrl' --set models.gateways.gw1.provider=anthropic --set models.gateways.gw1.baseUrl=http://x
fails 'needs an egress path' --set models.gateways.gw1.baseUrl=http://x
fails 'namespaceSelector is not' --set models.gateways.gw1.baseUrl=http://x --set models.gateways.gw1.networkPolicy.podSelector.app=x
fails 'is not defined in models.gateways' --set models.agents.network.gateway=missing
fails 'model is required when the agent uses gateway' --set models.gateways.gw1.provider=openai --set models.agents.network.gateway=gw1
fails 'set either apiKey or existingSecret' --set models.gateways.gw1.provider=openai --set models.gateways.gw1.apiKey=a --set models.gateways.gw1.existingSecret=b
if render --set models.gateways.byo.provider=openai >/dev/null 2>&1; then echo "FAIL: reserved gateway name accepted"; exit 1; fi
if render --set models.gateways.Bad.provider=openai >/dev/null 2>&1; then echo "FAIL: bad gateway name accepted"; exit 1; fi
out=$(render --set models.agents.network.gateway=byo)
mustnot 'ORBITAL_MODEL_GW_' "$out"
echo "ok: named-gateway-guards"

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

# 8. bare-install-needs-a-key (models.local is optional; with no provider and no baseUrl, byo is anthropic and the
# only thing missing is the key, so the error says how to set it rather than failing on a schema rule)
if err=$(helm template orbital "$CHART" --set 'network.apiServer.cidrs={10.96.0.1/32}' 2>&1); then echo "FAIL: expected missing-key error"; exit 1; fi
must 'No anthropic API key' "$err"; must 'models.byo.existingSecret=orbital-model-key' "$err"; mustnot 'models.local.baseUrl' "$err"
out=$(helm template orbital "$CHART" --set 'network.apiServer.cidrs={10.96.0.1/32}' --set models.byo.existingSecret=k)
must '{ name: ORBITAL_MODEL_BYO_PROVIDER, value: "anthropic" }' "$out"
out=$(helm template orbital "$CHART" --set 'network.apiServer.cidrs={10.96.0.1/32}' --set-string models.byo.apiKey=sk-x)
must '{ name: ORBITAL_MODEL_BYO_PROVIDER, value: "anthropic" }' "$out"
if err=$(helm template orbital "$CHART" --set 'network.apiServer.cidrs={10.96.0.1/32}' --set models.byo.provider=openai --set models.byo.model=gpt-5 2>&1); then echo "FAIL: expected missing-key error for openai"; exit 1; fi
must 'No openai API key' "$err"
# an explicit openai-compatible without baseUrl still names baseUrl
if err=$(helm template orbital "$CHART" --set 'network.apiServer.cidrs={10.96.0.1/32}' --set models.byo.provider=openai-compatible 2>&1); then echo "FAIL: expected baseUrl error"; exit 1; fi
must 'models.byo.baseUrl' "$err"
echo "ok: bare-install-needs-a-key"

# 9. schema-bad-cidr
if err=$(render --set network.apiServer.cidrs=null --set network.kubernetesServiceCIDR=not-a-cidr 2>&1); then echo "FAIL: expected CIDR schema error"; exit 1; fi
must 'kubernetesServiceCIDR' "$err"
echo "ok: schema-bad-cidr"

# 10. schema-ipv6-ok
render --set network.apiServer.cidrs=null --set network.kubernetesServiceCIDR=fd00::1/128 >/dev/null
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

SAAS() { helm template orbital "$CHART" -n orbital --set 'network.apiServer.cidrs={10.96.0.1/32}' "$@"; }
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

# 12b. evidence-hmac: off by default; with a Secret both containers that open the log get the same key
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key)
mustnot 'ORBITAL_AUDIT_HMAC_KEY' "$out"
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key --set evidenceLog.hmac.existingSecret=my-hmac)
[ "$(grep -cF 'name: ORBITAL_AUDIT_HMAC_KEY' <<<"$out")" = "2" ] || { echo "FAIL: ORBITAL_AUDIT_HMAC_KEY must be on orchestrator and server"; exit 1; }
must 'secretKeyRef: { name: "my-hmac", key: key }' "$out"
# --reuse-values from an older release carries no evidenceLog.hmac at all; it must still render
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key --set evidenceLog.hmac=null)
mustnot 'ORBITAL_AUDIT_HMAC_KEY' "$out"
echo "ok: evidence-hmac"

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
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set network.apiServer.cidrs=null --set network.kubernetesServiceCIDR=fd00::1/128)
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
[ "$(grep -c '^>' <<<"$d" || true)" = "6" ] || { echo "FAIL: OVH render must gain exactly 6 lines:"; echo "$d"; exit 1; }
[ -z "$(grep '^>' <<<"$d" | grep -vE 'ORBITAL_MODEL_BYO_(PROVIDER|TRIAGE_MODEL)|ORBITAL_REMEDIATION_ENABLED|ORBITAL_API_SERVER_CIDRS' || true)" ] || { echo "FAIL: OVH render gained unexpected lines:"; grep '^>' <<<"$d"; exit 1; }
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
# base-ref chart's render plus exactly the two ORBITAL_REMEDIATION_ENABLED lines (DD4, PP3) and the two
# ORBITAL_API_SERVER_CIDRS lines (ADR 0012).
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
  [ "$(grep -c '^>' <<<"$d" || true)" = "4" ] || { echo "FAIL: real OVH render must gain exactly 4 lines:"; echo "$d"; exit 1; }
  [ -z "$(grep '^>' <<<"$d" | grep -vE 'ORBITAL_REMEDIATION_ENABLED, value: "true"|ORBITAL_API_SERVER_CIDRS' || true)" ] || { echo "FAIL: real OVH render gained unexpected lines:"; grep '^>' <<<"$d"; exit 1; }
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
if notes=$(helm install orbital "$CHART" -n orbital --dry-run=client --set 'network.apiServer.cidrs={10.96.0.1/32}' --set models.byo.provider=anthropic --set models.byo.existingSecret=my-key 2>&1); then
  must 'Model: anthropic / claude-sonnet-5-5 (triage: claude-haiku-5-5, no local model)' "$notes"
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
# scope line (ADR 0011): legacy keeps its text; the other modes say what is watched and with which RBAC
notes=$(render_notes)
must '(watching: all namespaces except kube-node-lease,kube-public,kube-system,orbital)' "$notes"
must 'RBAC: read-only ClusterRole orbital-orbit-workloads-scope' "$notes"
must 'For least privilege use watch.namespaces' "$notes"
must 'Exclusion is applied by Orbital, not by RBAC' "$notes"
must 'never trigger it' "$notes"; must 'set-string namespace.watch=' "$notes"
notes=$(render_notes --set 'watch.namespaces={b,a}')
must '(watching: a,b)' "$notes"
mustnot 'ClusterRole orbital-orbit-workloads-scope' "$notes"
notes=$(render_notes --set watch.namespaceSelector.team=x)
must '(watching namespaces labelled team=x)' "$notes"
must 'RBAC: read-only ClusterRole orbital-orbit-workloads-scope' "$notes"
notes=$(render_notes --set namespace.watch=apps)
must 'installed in namespace orbital (watching apps).' "$notes"
mustnot 'RBAC: read-only ClusterRole' "$notes"
# remediation is never widened by scope: all/selector cannot delete namespaced RoleBindings
notes=$(render_notes --set remediation.enabled=true)
must 'cannot delete namespaced RoleBindings' "$notes"
notes=$(render_notes --set remediation.enabled=true --set namespace.watch=apps)
must 'can delete RoleBindings in apps' "$notes"
echo "ok: notes-status"

# --- watch scope (ADR 0011) ---
# Helpers: whole-line counts (so "orbital-remediation-network" never matches "orbital-remediation") and yq
# enumeration of the orbit-workloads rules (yq is already required by check-chart-rbac.sh and check 24c).
# NB: yq's == treats a "*" on the right as a glob (matches anything), so wildcards are matched with test().
xcount() { grep -cx -- "$1" <<<"$2" || true; }
orbit_rules() {
  yq ea -o=json -I=0 \
    '[select(.kind == "Role" or .kind == "ClusterRole") | select(.metadata.name | test("orbit-workloads")) | .rules[]]' <<<"$1"
}
# PP1 / DD12: every rendered rule of every orbit-workloads Role/ClusterRole is read-only and names no
# secrets, configmaps or wildcard.
assert_orbit_rbac_readonly() {
  local rules bad forbidden
  rules=$(orbit_rules "$1")
  [ "$rules" != "[]" ] || { echo "FAIL $2: no orbit-workloads rules rendered"; exit 1; }
  bad=$(yq -p=json -o=json -I=0 '[.[].verbs[] | select(. != "get") | select(. != "list") | select(. != "watch")] | length' <<<"$rules")
  eqn "$bad" 0 "$2-verbs"
  forbidden=$(yq -p=json -o=json -I=0 \
    '[.[] | (.resources[], .apiGroups[]) | select(. | test("^([*]|configmaps|secrets.*)$"))] | length' <<<"$rules")
  eqn "$forbidden" 0 "$2-resources"
}
role_namespaces() {
  yq ea -o=json -I=0 '[select(.kind == "Role" and .metadata.name == "'"$2"'") | .metadata.namespace] | sort' <<<"$1"
}
delete_clusterroles() {
  yq ea -o=json -I=0 '[select(.kind == "ClusterRole") | select(.rules[].verbs[] == "delete") | .metadata.name] | unique' <<<"$1"
}

# scope-default-all: nothing configured = every non-system namespace through a read-only ClusterRole
out=$(render)
must 'kind: ClusterRole' "$out"; must 'name: orbital-orbit-workloads-scope' "$out"
eqn "$(count '{ name: ORBITAL_WATCH_MODE, value: "all" }' "$out")" 2 scope-default-mode-env
must '{ name: ORBITAL_WATCH_EXCLUDE, value: "kube-node-lease,kube-public,kube-system,orbital" }' "$out"
eqn "$(count '{ name: ORBITAL_MAX_NAMESPACES_PER_RUN, value: "10" }' "$out")" 1 scope-default-max-namespaces
eqn "$(count '{ name: ORBITAL_DAILY_CAP_MIN_TICKS, value: "4" }' "$out")" 1 scope-default-daily-cap-min-ticks
mustnot 'ORBITAL_WATCH_NAMESPACE,' "$out"
mustnot 'ORBITAL_MAX_RUN_SECONDS' "$out"
must '{ name: ORBITAL_MAX_RUN_SECONDS, value: "300" }' "$(render --set orchestrator.maxRunSeconds=300)"
must '{ name: ORBITAL_MAX_RUN_SECONDS, value: "0" }' "$(render --set orchestrator.maxRunSeconds=0)"
mustnot 'ORBITAL_MAX_RUN_SECONDS' "$(render --set namespace.watch=apps --set orchestrator.maxRunSeconds=300)"
# SA only: no namespaced Role/RoleBinding for orbit-workloads and, with remediation off, no remediation objects
eqn "$(xcount '  name: orbit-workloads' "$out")" 1 scope-default-only-sa
eqn "$(xcount '  name: orbital-remediation' "$out")" 0 scope-default-no-remediation-objects
must 'resources: ["namespaces"]' "$out"
echo "ok: scope-default-all"

# scope-list: dedup (3 inputs -> 2 namespaces); per namespace Role + RoleBinding + roleRef = 3 lines, plus the SA
out=$(render --set watch.mode=list --set 'watch.namespaces={team-b,team-a,team-a}')
eqn "$(xcount '  name: orbit-workloads' "$out")" 7 scope-list-object-count
eqn "$(role_namespaces "$out" orbit-workloads)" '["team-a","team-b"]' scope-list-role-namespaces
mustnot 'orbital-orbit-workloads-scope' "$out"; mustnot 'resources: ["namespaces"]' "$out"
eqn "$(count '{ name: ORBITAL_WATCH_MODE, value: "list" }' "$out")" 2 scope-list-mode-env
eqn "$(count '{ name: ORBITAL_WATCH_NAMESPACES, value: "team-a,team-b" }' "$out")" 2 scope-list-namespaces-env
mustnot 'ORBITAL_WATCH_EXCLUDE' "$out"
# the same list without an explicit mode resolves to list
out=$(render --set 'watch.namespaces={team-a}')
must '{ name: ORBITAL_WATCH_MODE, value: "list" }' "$out"
echo "ok: scope-list"

# scope-selector
out=$(render --set watch.namespaceSelector.team=payments --set watch.namespaceSelector.tier=web)
eqn "$(count '{ name: ORBITAL_WATCH_MODE, value: "selector" }' "$out")" 2 scope-selector-mode-env
eqn "$(count '{ name: ORBITAL_WATCH_SELECTOR, value: "team=payments,tier=web" }' "$out")" 2 scope-selector-selector-env
must 'name: orbital-orbit-workloads-scope' "$out"
echo "ok: scope-selector"

# scope-legacy: namespace.watch alone, the exact pre-0011 shape
out=$(render --set namespace.watch=apps)
eqn "$(count '{ name: ORBITAL_WATCH_NAMESPACE, value: "apps" }' "$out")" 2 scope-legacy-env
mustnot 'ORBITAL_WATCH_MODE' "$out"; mustnot 'ORBITAL_MAX_NAMESPACES_PER_RUN' "$out"
mustnot 'orbital-orbit-workloads-scope' "$out"
eqn "$(xcount '  name: orbit-workloads' "$out")" 4 scope-legacy-object-count
eqn "$(role_namespaces "$out" orbit-workloads)" '["apps"]' scope-legacy-role-namespace
echo "ok: scope-legacy"

# scope-exclude-adjustments
out=$(render --set watch.includeSystemNamespaces=true)
must '{ name: ORBITAL_WATCH_EXCLUDE, value: "orbital" }' "$out"
out=$(render --set watch.includeReleaseNamespace=true --set 'watch.exclude={zeta,alpha,alpha}')
must '{ name: ORBITAL_WATCH_EXCLUDE, value: "alpha,kube-node-lease,kube-public,kube-system,zeta" }' "$out"
out=$(render --set watch.includeSystemNamespaces=true --set watch.includeReleaseNamespace=true)
must '{ name: ORBITAL_WATCH_EXCLUDE, value: "" }' "$out"
echo "ok: scope-exclude-adjustments"

# scope-conflict-fails: legacy namespace.watch cannot be combined with watch.*
for extra in "--set watch.namespaces={a}" "--set watch.namespaceSelector.t=x" "--set watch.mode=all" "--set watch.includeSystemNamespaces=true" "--set watch.exclude={a}"; do
  # shellcheck disable=SC2086
  if err=$(render --set namespace.watch=apps $extra 2>&1); then echo "FAIL: namespace.watch + $extra was accepted"; exit 1; fi
  must 'namespace.watch' "$err"
done
if err=$(render --set 'watch.namespaces={a}' --set watch.namespaceSelector.t=x 2>&1); then echo "FAIL: namespaces + selector accepted"; exit 1; fi
must 'watch.namespaces' "$err"; must 'watch.namespaceSelector' "$err"
echo "ok: scope-conflict-fails"

# scope-explicit-mode-mismatch-fails
if err=$(render --set watch.mode=list 2>&1); then echo "FAIL: mode=list without namespaces accepted"; exit 1; fi
must 'watch.namespaces' "$err"
if err=$(render --set watch.mode=selector 2>&1); then echo "FAIL: mode=selector without a selector accepted"; exit 1; fi
must 'watch.namespaceSelector' "$err"
if err=$(render --set watch.mode=all --set 'watch.namespaces={a}' 2>&1); then echo "FAIL: mode=all with namespaces accepted"; exit 1; fi
must 'watch.mode=all' "$err"
if err=$(render --set watch.mode=list --set watch.namespaceSelector.t=x --set 'watch.namespaces={a}' 2>&1); then echo "FAIL: mode=list with a selector accepted"; exit 1; fi
# exclusion only applies to all/selector: in list mode it would be silently ignored, so it fails instead
for extra in "watch.exclude={a}" "watch.includeSystemNamespaces=true" "watch.includeReleaseNamespace=true"; do
  if err=$(render --set 'watch.namespaces={team-a}' --set "$extra" 2>&1); then echo "FAIL: list mode accepted $extra"; exit 1; fi
  must 'only apply to all and selector' "$err"
  if err=$(render --set watch.mode=list --set 'watch.namespaces={team-a}' --set "$extra" 2>&1); then echo "FAIL: explicit list mode accepted $extra"; exit 1; fi
done
render --set watch.namespaceSelector.t=x --set 'watch.exclude={a}' --set watch.includeSystemNamespaces=true >/dev/null
render --set 'watch.exclude={a}' --set watch.includeReleaseNamespace=true >/dev/null
if err=$(render --set watch.mode=bogus 2>&1); then echo "FAIL: mode=bogus accepted"; exit 1; fi
must 'mode' "$err"
if err=$(render --set 'watch.namespaces={Bad_Name}' 2>&1); then echo "FAIL: invalid namespace name accepted"; exit 1; fi
if err=$(render --set namespace.watch=Not_A_Label 2>&1); then echo "FAIL: invalid namespace.watch accepted"; exit 1; fi
# selector pairs must satisfy the orchestrator's parser (ORBITAL_WATCH_SELECTOR), so a bad one fails at render time
if err=$(render --set-string 'watch.namespaceSelector.team=a b' 2>&1); then echo "FAIL: selector value with a space accepted"; exit 1; fi
if err=$(render --set-string 'watch.namespaceSelector.team=a"b' 2>&1); then echo "FAIL: selector value with a quote accepted"; exit 1; fi
if err=$(render --set-string 'watch.namespaceSelector.te st=a' 2>&1); then echo "FAIL: selector key with a space accepted"; exit 1; fi
render --set-string 'watch.namespaceSelector.example\.com/team=pay-ments_1.x' >/dev/null
echo "ok: scope-explicit-mode-mismatch-fails"

# scope-rbac-readonly (PP1): read-only, no secrets/configmaps/wildcard in every mode
i=0
for args in "" "--set watch.namespaces={a,b}" "--set watch.namespaceSelector.t=x" "--set namespace.watch=apps" \
            "--set watch.includeSystemNamespaces=true" "--set watch.mode=all"; do
  i=$((i + 1))
  # shellcheck disable=SC2086
  assert_orbit_rbac_readonly "$(render $args)" "scope-rbac-readonly-$i"
done
echo "ok: scope-rbac-readonly"

# scope-remediation-not-widened (DD4). Remediation is opt-in (ADR 0010): the default render has no remediation RBAC at all.
out=$(render)
eqn "$(role_namespaces "$out" orbital-remediation)" '[]' scope-remediation-default-no-role
eqn "$(delete_clusterroles "$out")" '[]' scope-remediation-default-no-delete
out=$(render --set remediation.enabled=true)
eqn "$(role_namespaces "$out" orbital-remediation)" '[]' scope-remediation-all-no-role
eqn "$(delete_clusterroles "$out")" '["orbital-orbital-remediation-cluster"]' scope-remediation-all-only-cluster-delete
eqn "$(xcount '  name: orbital-remediation' "$out")" 1 scope-remediation-all-sa-only
out=$(render --set watch.namespaceSelector.t=x --set remediation.enabled=true)
eqn "$(role_namespaces "$out" orbital-remediation)" '[]' scope-remediation-selector-no-role
out=$(render --set 'watch.namespaces={b,a}' --set remediation.enabled=true)
eqn "$(role_namespaces "$out" orbital-remediation)" '["a","b"]' scope-remediation-list-roles
eqn "$(xcount '  name: orbital-remediation' "$out")" 7 scope-remediation-list-object-count
eqn "$(delete_clusterroles "$out")" '["orbital-orbital-remediation-cluster"]' scope-remediation-list-cluster-unchanged
out=$(render --set namespace.watch=apps --set remediation.enabled=true)
eqn "$(role_namespaces "$out" orbital-remediation)" '["apps"]' scope-remediation-legacy-role
eqn "$(xcount '  name: orbital-remediation' "$out")" 4 scope-remediation-legacy-object-count
echo "ok: scope-remediation-not-widened"

# ovh-scope-unchanged (PP2, DD2): the OVH-shape fixture with namespace.watch=apps renders byte-identically to the
# baseline rendered from the unchanged chart (the first line of the baseline is its provenance comment).
helm template orbital "$CHART" -n orbital -f "$OVH_V" --set namespace.watch=apps > "$TMPDIR_/ovh-scope.yaml"
# ADR 0012: the only difference is the two ORBITAL_API_SERVER_CIDRS env lines (one per container).
d=$(diff <(tail -n +2 scripts/fixtures/ovh-scope-baseline.yaml) "$TMPDIR_/ovh-scope.yaml" || true)
[ -z "$(grep '^<' <<<"$d" || true)" ] || { echo "FAIL: ovh-scope-unchanged: render lost or changed lines vs scripts/fixtures/ovh-scope-baseline.yaml:"; echo "$d"; exit 1; }
eqn "$(grep -c '^>' <<<"$d" || true)" 2 ovh-scope-unchanged-added-lines
[ -z "$(grep '^>' <<<"$d" | grep -vF 'ORBITAL_API_SERVER_CIDRS, value: "203.0.113.10/32"' || true)" ] || { echo "FAIL: ovh-scope-unchanged: unexpected added lines:"; echo "$d"; exit 1; }
echo "ok: ovh-scope-unchanged"

# real-values-ovh-scope-diff (read-only reference): the real values-ovh.yaml rendered read-only WITH
# --set remediation.enabled=true (the real file may not carry the opt-in yet) must be byte-identical to the
# base ref's render with the same flags.
SCOPE_BASE_REF=${SCOPE_BASE_REF:-9b503b1}
if [ -f "$REAL_OVH" ] && git cat-file -e "$SCOPE_BASE_REF" 2>/dev/null; then
  rm -rf "$TMPDIR_/scope-base"; mkdir -p "$TMPDIR_/scope-base"
  git archive "$SCOPE_BASE_REF" charts/orbital | tar -x -C "$TMPDIR_/scope-base"
  helm template orbital "$TMPDIR_/scope-base/charts/orbital" -n orbital -f "$REAL_OVH" --set remediation.enabled=true > "$TMPDIR_/real-scope-base.yaml"
  helm template orbital "$CHART" -n orbital -f "$REAL_OVH" --set remediation.enabled=true > "$TMPDIR_/real-scope-new.yaml"
  d=$(diff "$TMPDIR_/real-scope-base.yaml" "$TMPDIR_/real-scope-new.yaml" || true)
  [ -z "$(grep '^<' <<<"$d" || true)" ] || { echo "FAIL: real-values-ovh-scope-diff: render lost or changed lines vs $SCOPE_BASE_REF:"; echo "$d"; exit 1; }
  eqn "$(grep -c '^>' <<<"$d" || true)" 2 real-values-ovh-scope-diff-added-lines
  real_cidr=$(yq '.network.kubernetesServiceCIDR' "$REAL_OVH")
  [ -z "$(grep '^>' <<<"$d" | grep -vF "ORBITAL_API_SERVER_CIDRS, value: \"$real_cidr\"" || true)" ] || { echo "FAIL: real-values-ovh-scope-diff: unexpected added lines:"; echo "$d"; exit 1; }
  echo "ok: real-values-ovh-scope-diff"
else
  echo "skip: real-values-ovh-scope-diff ($REAL_OVH or $SCOPE_BASE_REF not available)"
fi

# scope-upgrade-guard-offline-noop: lookup is empty offline, so the upgrade guard (DD3) must not fire
render --is-upgrade >/dev/null
echo "ok: scope-upgrade-guard-offline-noop"

# scope-upgrade-guard-detect: the guard must see a legacy install whose namespace.watch is NOT the release
# namespace (the OVH shape): the pure helper over `lookup Role "" ""` output, rendered from fixtures.
mkdir -p "$TMPDIR_/guard-chart"
cp -R "$CHART/." "$TMPDIR_/guard-chart/"
cp scripts/fixtures/guard-detect-test.yaml.tpl "$TMPDIR_/guard-chart/templates/guard-detect-test.yaml"
gd=$(helm template orbital "$TMPDIR_/guard-chart" -n orbital -f "$V" --show-only templates/guard-detect-test.yaml)
gfield() { yq ".data.\"$1\"" <<<"$gd"; }
eqn "$(gfield release-namespace)" '["orbital"]' guard-detect-release-namespace
eqn "$(gfield other-namespace)" '["apps"]' guard-detect-other-namespace
eqn "$(gfield other-release)" '[]' guard-detect-other-release
eqn "$(gfield no-labels)" '[]' guard-detect-no-labels
eqn "$(gfield several)" '["a","b"]' guard-detect-several
eqn "$(gfield empty)" '[]' guard-detect-empty
echo "ok: scope-upgrade-guard-detect"

# --- API-server egress (ADR 0012) ---
# api-explicit: an explicit list is rendered verbatim, in order, in both NetworkPolicies and in the env
out=$(render --set 'network.apiServer.cidrs={10.96.0.1/32,172.18.0.2/32}' --set remediation.enabled=true)
eqn "$(count '- ipBlock: { cidr: "10.96.0.1/32" }' "$out")" 2 api-explicit-clusterip
eqn "$(count '- ipBlock: { cidr: "172.18.0.2/32" }' "$out")" 2 api-explicit-endpoint
eqn "$(count '{ name: ORBITAL_API_SERVER_CIDRS, value: "10.96.0.1/32,172.18.0.2/32" }' "$out")" 2 api-explicit-env
eqn "$(count '- { protocol: TCP, port: 6443 }' "$out")" 2 api-explicit-ports
echo "ok: api-explicit"

# api-legacy-verbatim: the deprecated single value is rendered alone, exactly as before (OVH)
out=$(render --set network.apiServer.cidrs=null --set network.kubernetesServiceCIDR=203.0.113.10/32 --set remediation.enabled=true)
eqn "$(count '- ipBlock: { cidr: "203.0.113.10/32" }' "$out")" 2 api-legacy-verbatim-cidr
eqn "$(count '{ name: ORBITAL_API_SERVER_CIDRS, value: "203.0.113.10/32" }' "$out")" 2 api-legacy-verbatim-env
echo "ok: api-legacy-verbatim"

# api-offline-fails: no explicit CIDRs and no lookup data (helm template, lint, --dry-run=client, Argo CD)
if err=$(helm template orbital "$CHART" -n orbital -f "$V" --set network.apiServer.cidrs=null 2>&1); then echo "FAIL: offline render without CIDRs succeeded"; exit 1; fi
must 'network.apiServer.cidrs' "$err"
must 'kubectl get endpointslice kubernetes -n default' "$err"
must 'kubectl get svc kubernetes -n default' "$err"
# helm lint (3.16) turns a template `fail` into an INFO line and still exits 0, so lint users get the message but not an error
lint=$(helm lint "$CHART" -f "$V" --set network.apiServer.cidrs=null 2>&1 || true)
must 'network.apiServer.cidrs' "$lint"
# the message must not claim a forbidden read is reported as "cannot read it": Helm 3.16 lookup propagates non-NotFound
# errors as a raw "error calling lookup" instead
mustnot 'cannot read it' "$err"
must 'nothing was found for Service default/kubernetes' "$err"
# docs: lint only informs; install/upgrade/template fail; a namespaced Helm user needs the reads for the guard
for f in charts/orbital/README.md docs/decisions/0012-api-server-egress-detection.md; do
  must 'helm lint' "$(cat "$f")"
  must 'exits 0' "$(cat "$f")"
  must 'EndpointSlice' "$(cat "$f")"
  must 'read access' "$(cat "$f")"
done
if grep -n -E 'helm lint[^.]*(fail|error)|(fails|fail)[^.]*helm lint' docs/decisions/0012-api-server-egress-detection.md charts/orbital/values.yaml | grep -v -E 'exits 0|informs|INFO'; then echo "FAIL: a doc claims helm lint fails on the chart fail"; exit 1; fi
echo "ok: api-offline-fails"

# api-conflict-fails: both the deprecated value and the new list
if err=$(render --set network.kubernetesServiceCIDR=203.0.113.10/32 2>&1); then echo "FAIL: both CIDR inputs accepted"; exit 1; fi
must 'network.kubernetesServiceCIDR' "$err"; must 'network.apiServer.cidrs' "$err"
echo "ok: api-conflict-fails"

# api-except-multi: every IPv4 API CIDR is excluded from the public egress rule, IPv6 never is
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set 'network.apiServer.cidrs={10.96.0.1/32,172.18.0.2/32,fd00::1/128}')
must '- 10.96.0.1/32' "$out"; must '- 172.18.0.2/32' "$out"
[ "$(grep -c -- '- fd00::1/128' <<<"$out" || true)" = "0" ] || { echo "FAIL: IPv6 API CIDR appended to except"; exit 1; }
must '- ipBlock: { cidr: "fd00::1/128" }' "$out"
echo "ok: api-except-multi"

# api-ipv6 / api-schema-bad-cidr
render --set 'network.apiServer.cidrs={fd00::1/128}' >/dev/null
echo "ok: api-ipv6"
if err=$(render --set 'network.apiServer.cidrs={not-a-cidr}' 2>&1); then echo "FAIL: bad apiServer cidr accepted"; exit 1; fi
must 'cidrs' "$err"
echo "ok: api-schema-bad-cidr"

# api-cidr-guard: explicit and legacy CIDRs are validated (ADR 0012 D5): the schema rejects impossible prefix
# lengths per family, the template rejects broad ranges, loopback and link-local/metadata. Message names the value
# and the fix.
for bad in '0.0.0.0/0' '::/0' '10.0.0.0/8' '192.0.2.0/23' 'fd00::/48' '169.254.169.254/32' '169.254.0.0/24' '127.0.0.1/32' '::1/128' 'fe80::1/128'; do
  if err=$(render --set "network.apiServer.cidrs={$bad}" 2>&1); then echo "FAIL: api cidr $bad accepted"; exit 1; fi
  must 'network.apiServer.cidrs' "$err"; must 'kubectl get endpointslices -n default -l kubernetes.io/service-name=kubernetes' "$err"
  if err=$(render --set network.apiServer.cidrs=null --set "network.kubernetesServiceCIDR=$bad" 2>&1); then echo "FAIL: legacy cidr $bad accepted"; exit 1; fi
  must 'network.kubernetesServiceCIDR' "$err"; must 'kubectl get endpointslices -n default -l kubernetes.io/service-name=kubernetes' "$err"
done
for bad in '1.2.3.4/999' '1.2.3.4/33' '1.2.3.4/-1' '999.1.1.1/32' 'fd00::1/129' '10.0.0.1'; do
  if err=$(render --set "network.apiServer.cidrs={$bad}" 2>&1); then echo "FAIL: schema accepted $bad"; exit 1; fi
  must 'cidrs' "$err"
  if err=$(render --set network.apiServer.cidrs=null --set "network.kubernetesServiceCIDR=$bad" 2>&1); then echo "FAIL: schema accepted legacy $bad"; exit 1; fi
  must 'kubernetesServiceCIDR' "$err"
done
# one bad entry in a good list still fails; a mixed hostile list is rejected
if err=$(render --set 'network.apiServer.cidrs={0.0.0.0/0,169.254.169.254/32,10.0.0.0/8,1.2.3.4/999}' 2>&1); then echo "FAIL: hostile list accepted"; exit 1; fi
if err=$(render --set 'network.apiServer.cidrs={10.96.0.1/32,0.0.0.0/0}' 2>&1); then echo "FAIL: list with 0.0.0.0/0 accepted"; exit 1; fi
# reasonable values still render: /32, /24, IPv6 /128 and /64
for ok in '203.0.113.10/32' '198.51.100.0/24' '10.43.0.1/32' 'fd00::1/128' 'fd00:1:2:3::/64'; do
  out=$(render --set "network.apiServer.cidrs={$ok}")
  must "- ipBlock: { cidr: \"$ok\" }" "$out"
  out=$(render --set network.apiServer.cidrs=null --set "network.kubernetesServiceCIDR=$ok")
  must "- ipBlock: { cidr: \"$ok\" }" "$out"
done
# SaaS external mode: 0.0.0.0/0 for the API server is a chart message, not a Kubernetes validation error
if err=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set 'network.apiServer.cidrs={0.0.0.0/0}' 2>&1); then echo "FAIL: SaaS 0.0.0.0/0 accepted"; exit 1; fi
must 'network.apiServer.cidrs' "$err"; must 'control-plane' "$err"
# an except entry equal to its parent cidr is skipped (the API server would reject a self-contradicting policy)
out=$(SAAS --set models.byo.provider=anthropic --set models.byo.existingSecret=k --set 'models.byo.networkPolicy.external.except={0.0.0.0/0,100.64.0.0/10}')
mustnot '- 0.0.0.0/0' "$out"; must '- 100.64.0.0/10' "$out"
echo "ok: api-cidr-guard"

# api-detect-objects: the lookup result parsing, offline. `lookup` itself cannot be faked, so the pure helper
# orbital.apiServerFromObjects is rendered from fixture objects shaped like the API's answers (a throwaway chart
# copy with one extra template, as notes-status does). The live path is proven on kind by check-scope-kind.sh.
mkdir -p "$TMPDIR_/api-chart"
cp -R "$CHART/." "$TMPDIR_/api-chart/"
cp scripts/fixtures/api-detect-test.yaml.tpl "$TMPDIR_/api-chart/templates/api-detect-test.yaml"
det=$(helm template orbital "$TMPDIR_/api-chart" -n orbital -f "$V" --show-only templates/api-detect-test.yaml)
field() { yq ".data.\"$1\"" <<<"$det"; }
eqn "$(field basic)" '{"cidrs":["10.96.0.1/32","172.18.0.2/32"],"ports":[443,6443]}' api-detect-basic
eqn "$(field extra-port)" '{"cidrs":["10.43.0.1/32","198.51.100.148/32","198.51.100.149/32"],"ports":[443,6443,16443]}' api-detect-extra-port
eqn "$(field endpoints-fallback)" '{"cidrs":["10.96.0.1/32","192.168.49.2/32"],"ports":[443,6443,8443]}' api-detect-endpoints-fallback
eqn "$(field dual-stack)" '{"cidrs":["10.96.0.1/32","172.18.0.2/32","fd00::1/128","fd00:aa::2/128"],"ports":[443,6443]}' api-detect-dual-stack
eqn "$(field dedup-sorted)" '{"cidrs":["10.96.0.1/32","172.18.0.2/32","172.18.0.3/32"],"ports":[443,6443]}' api-detect-dedup-sorted
eqn "$(field nothing)" '{"cidrs":[],"ports":[443,6443]}' api-detect-nothing
eqn "$(field junk-ignored)" '{"cidrs":["172.18.0.2/32"],"ports":[443,6443]}' api-detect-junk-ignored
echo "ok: api-detect-objects"

# api-notes: NOTES says where the egress CIDRs came from
notes=$(render_notes --set 'network.apiServer.cidrs={10.96.0.1/32,172.18.0.2/32}')
must 'API server egress' "$notes"; must '10.96.0.1/32,172.18.0.2/32 (explicit)' "$notes"
mustnot 'is the kind default' "$notes"
notes=$(render_notes --set network.apiServer.cidrs=null --set network.kubernetesServiceCIDR=203.0.113.10/32)
must '203.0.113.10/32 (explicit, deprecated network.kubernetesServiceCIDR)' "$notes"
echo "ok: api-notes"

# chart-version-moved: 0.3.0 is published; the defaults changed after it (default Role to ClusterRole watch scope, empty
# default API-server CIDRs and a failing offline render, new schema keys and env, budget deferral), so a chart with
# 0.3.0 would silently differ from the published one (ADR 0012 D6). release-version keeps the docs pins in lockstep.
case "$(helm show chart "$CHART" | awk '/^version:/{print $2}')" in
  0.3.0) echo "FAIL: chart-version-moved: Chart.yaml is still the published 0.3.0 but its defaults changed; bump it"; exit 1 ;;
esac
echo "ok: chart-version-moved"

# --- distribution: image defaults, digest, pull secrets, non-root (distribution plan PP3) ---
APPV=$(helm show chart "$CHART" | awk '/^appVersion:/{gsub(/"/,"",$2);print $2}')

# 26. dist-default-image: published image at appVersion on exactly the 3 containers
out=$(render)
eqn "$(count "image: \"ghcr.io/david-delacruz/orbital:$APPV\"" "$out")" 2 dist-default-image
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
eqn "$(count "image: \"ghcr.io/david-delacruz/orbital@$D\"" "$out")" 2 dist-digest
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

# 33. remote clusters (ADR 0013): nothing rendered by default, one ConfigMap + Secret mount + /32 rule per cluster
RC() { render -f scripts/fixtures/remote-cluster-values.yaml "$@"; }
out=$(render)
mustnot 'orbital-clusters' "$out"
mustnot 'ORBITAL_CLUSTERS_PATH' "$out"
mustnot 'checksum/clusters' "$out"
echo "ok: R-ZERO"

out=$(RC)
must 'name: orbital-clusters' "$out"
must 'clusters.json: |' "$out"
must '"name":"remote-b"' "$out"
must '"credentialsDir":"/etc/orbital-clusters/creds/remote-b"' "$out"
must '"watch":{"namespaces":["orbital-evals"]}' "$out"
must 'secretName: "orbital-remote-b"' "$out"
must 'optional: true' "$out"
must 'defaultMode: 0440' "$out"
must 'mountPath: /etc/orbital-clusters/creds/remote-b' "$out"
eqn "$(count 'mountPath: /etc/orbital-clusters/creds/remote-b' "$out")" 2 R-mount-both-containers
eqn "$(count 'mountPath: /etc/orbital-clusters/config' "$out")" 2 R-config-mount-both-containers
eqn "$(count 'ORBITAL_CLUSTERS_PATH' "$out")" 2 R-env-both-containers
eqn "$(count 'optional: true' "$out")" 1 R-optional-secret
must 'checksum/clusters:' "$out"
# the server needs the global cap to re-validate the reserve; the zero-config server env stays unchanged
eqn "$(count 'ORBITAL_MAX_USD_PER_DAY' "$out")" 2 R-cap-env-both-containers
eqn "$(count 'ORBITAL_MAX_USD_PER_DAY' "$(render)")" 1 R-cap-env-zero-config
# clusters.json carries exactly the keys the core schema accepts, and no credential-shaped key
cj=$(sed -n '/clusters.json: |/,/^---/p' <<<"$out")
for k in token kubeconfig skipTLSVerify existingSecret networkPolicy cidr; do mustnot "\"$k\"" "$cj"; done
echo "ok: R-RENDER"

must 'cidr: "192.0.2.10/32"' "$out"
echo "ok: R-NP-1"

entry() { jq -cn --argjson o "$1" '{name:"remote-b",server:"https://192.0.2.10:6443",existingSecret:"orbital-remote-b",watch:{namespaces:["orbital-evals"]},maxUsdPerDay:1,networkPolicy:{cidr:"192.0.2.10/32"}} + $o'; }
RCJ() { render --set orchestrator.maxUsdPerDay=5 --set-json "clusters=[$1]"; }
fails() { local err; if err=$(RCJ "$1" 2>&1); then echo "FAIL $3: expected a render error"; exit 1; fi; must "$2" "$err"; echo "ok: $3"; }
RCJ "$(entry '{}')" >/dev/null   # the baseline entry itself renders, so every failure below is about its one change

fails "$(entry '{"networkPolicy":{"cidr":"192.0.2.0/24"}}')" 'single host' R-NP-wide
fails "$(entry '{"networkPolicy":{"cidr":"100.64.0.0/10"}}')" 'single host' R-NP-cgnat
fails "$(entry '{"networkPolicy":{"cidr":"0.0.0.0/0"}}')" 'single host' R-NP-any
fails "$(entry '{"server":"https://127.0.0.1:6443","networkPolicy":{"cidr":"127.0.0.1/32"}}')" 'loopback' R-NP-loopback
fails "$(entry '{"server":"https://169.254.169.254:6443","networkPolicy":{"cidr":"169.254.169.254/32"}}')" 'link-local' R-NP-metadata
fails "$(entry '{"server":"https://192.0.2.99:6443"}')" 'does not match' R-NP-server-mismatch
fails "$(entry '{"networkPolicy":{"cidr":"192.0.2.10/32","port":6553}}')" 'port' R-NP-port-mismatch
# a DNS name in `server` renders an egress rule for a /32 that the name need not resolve to: it would silently fail closed
fails "$(entry '{"server":"https://thaamiru.tail1234.ts.net:6443"}')" 'IP literal' R-server-dns-name
fails "$(entry '{"server":"https://k3s.example.com"}')" 'IP literal' R-server-dns-name-default-port
fails "$(entry '{"server":"https://localhost:6443"}')" 'IP literal' R-server-localhost-name
# ... while an IP literal (IPv4, a Tailscale 100.x address, or bracketed IPv6) with tlsServerName keeps working
RCJ "$(entry '{"server":"https://100.101.102.103:6443","tlsServerName":"thaamiru.tail1234.ts.net","networkPolicy":{"cidr":"100.101.102.103/32"}}')" >/dev/null
echo "ok: R-server-ip-literal-with-tlsServerName"
# a Tailscale address inside 100.64.0.0/10 is exactly what a remote cluster needs: one /32 is allowed
out=$(RCJ "$(entry '{"server":"https://100.64.0.7:6443","networkPolicy":{"cidr":"100.64.0.7/32"}}')")
must 'cidr: "100.64.0.7/32"' "$out"
echo "ok: R-NP-tailscale-host"

# D9: the SaaS rule keeps its except list (100.64.0.0/10 included) next to the remote /32 rule
out=$(SAAS -f scripts/fixtures/remote-cluster-values.yaml --set models.byo.provider=anthropic --set models.byo.existingSecret=k)
for c in $EXCEPT_LIST; do must "- $c" "$out"; done
must 'cidr: "192.0.2.10/32"' "$out"
echo "ok: R-NP-4"

fails "$(entry '{"name":"local"}')" 'local' R-name-reserved
fails "$(entry '{}'),$(entry '{}')" 'duplicate' R-name-duplicate
fails "$(entry '{"name":"Bad"}')" 'name' R-name-pattern

fails "$(entry '{"token":"x"}')" 'token' R-no-inline-token
fails "$(entry '{"skipTLSVerify":true}')" 'skipTLSVerify' R-no-skip-tls
fails "$(entry '{"kubeconfig":"x"}')" 'kubeconfig' R-no-kubeconfig
fails "$(entry '{"server":"http://192.0.2.10:6443"}')" 'server' R-https-only
fails "$(entry '{"watch":{"all":true}}')" 'all' R-no-watch-all
fails "$(entry '{"watch":{"namespaces":[]}}')" 'namespaces' R-namespaces-min
fails "$(entry '{"watch":{"namespaces":["a","b","c","d","e","f"]}}')" 'namespaces' R-namespaces-max

# Parity with packages/core clusters/cluster-config.ts (the zod schema the orchestrator and the server load
# clusters.json with). A render the chart accepts but core rejects installs fine and then silently drops EVERY
# remote cluster, so each rule core enforces has a failing render here, and each accepted edge case is fed to core.
fails "$(entry '{"watch":{"namespaces":["a","a"]}}')" 'duplicate' R-ns-duplicate
fails "$(entry '{"watch":{"namespaces":["a","b","a"]}}')" 'duplicate' R-ns-duplicate-nonadjacent
fails "$(entry '{"watch":{"namespaces":["Prod"]}}')" 'namespaces' R-ns-uppercase
fails "$(entry '{"watch":{"namespaces":["a_b"]}}')" 'namespaces' R-ns-underscore
fails "$(entry '{"watch":{"namespaces":["-a"]}}')" 'namespaces' R-ns-leading-dash
fails "$(entry "{\"watch\":{\"namespaces\":[\"$(printf 'a%.0s' $(seq 1 64))\"]}}")" 'namespaces' R-ns-64-chars
fails "$(entry "{\"name\":\"$(printf 'a%.0s' $(seq 1 33))\"}")" 'name' R-name-33-chars
fails "$(entry '{"displayName":"'"$(printf 'a%.0s' $(seq 1 65))"'"}')" 'displayName' R-displayName-65
fails "$(entry '{"tlsServerName":"'"$(printf 'a%.0s' $(seq 1 254))"'"}')" 'tlsServerName' R-tlsServerName-254
fails "$(entry '{"probeTimeoutMs":999}')" 'probeTimeoutMs' R-probe-timeout-low
fails "$(entry '{"probeTimeoutMs":60001}')" 'probeTimeoutMs' R-probe-timeout-high
fails "$(entry '{"backoffMaxMs":59999}')" 'backoffMaxMs' R-backoff-low
fails "$(entry '{"scheduleOffsetMs":-1}')" 'scheduleOffsetMs' R-offset-negative
fails "$(entry '{"maxUsdPerDay":0}')" 'maxUsdPerDay' R-cap-zero
fails "$(entry '{"maxUsdPerDay":-1}')" 'maxUsdPerDay' R-cap-negative
nine=""; for i in 1 2 3 4 5 6 7 8 9; do nine="$nine${nine:+,}$(entry "{\"name\":\"c$i\",\"maxUsdPerDay\":0.1}")"; done
fails "$nine" 'clusters' R-nine-clusters

CORE=packages/core/dist/index.js
core_accepts() { # <rendered chart output>: the clusters.json the chart wrote must parse with core's own schema
  local cj
  cj=$(sed -n '/clusters.json: |/{n;p;}' <<<"$1" | sed 's/^ *//')
  [ -n "$cj" ] || { echo "FAIL: no clusters.json in the render"; exit 1; }
  CJ="$cj" CORE="$PWD/$CORE" node --input-type=module -e "
    const { parseClustersFile } = await import('file://' + process.env.CORE);
    const list = parseClustersFile(JSON.parse(process.env.CJ), { globalMaxUsdPerDay: 5 });
    if (list.length < 1) { console.error('core parsed zero clusters'); process.exit(1); }
  " || { echo "FAIL: the chart rendered a clusters.json that packages/core rejects"; exit 1; }
}
if [ -f "$CORE" ]; then
  core_accepts "$(RC)"
  core_accepts "$(RCJ "$(entry '{"watch":{"namespaces":["a","b","c","d","e"]}}')")"
  core_accepts "$(RCJ "$(entry "{\"name\":\"$(printf 'a%.0s' $(seq 1 32))\"}")")"
  core_accepts "$(RCJ "$(entry "{\"watch\":{\"namespaces\":[\"$(printf 'a%.0s' $(seq 1 63))\"]}}")")"
  core_accepts "$(RCJ "$(entry '{"probeTimeoutMs":1000,"backoffMaxMs":60000,"scheduleOffsetMs":0}')")"
  core_accepts "$(RCJ "$(entry '{"probeTimeoutMs":60000}')")"
  core_accepts "$(RCJ "$(entry '{"displayName":"'"$(printf 'a%.0s' $(seq 1 64))"'"}')")"
  core_accepts "$(RCJ "$(entry '{"watch":{"namespaces":["kube-system"]}}')")"
  core_accepts "$(RCJ "$(entry '{"server":"https://[2001:db8::1]:6443","networkPolicy":{"cidr":"2001:db8::1/128"}}')")"
  eight=""; for i in 1 2 3 4 5 6 7 8; do eight="$eight${eight:+,}$(entry "{\"name\":\"c$i\",\"maxUsdPerDay\":0.1}")"; done
  core_accepts "$(RCJ "$eight")"
  echo "ok: R-core-parity (every accepted edge case parses with packages/core)"
else
  echo "skip: R-core-parity ($CORE not built; run pnpm -r run build)"; SKIPPED=1
fi

fails "$(entry '{"maxUsdPerDay":5}')" 'reserve' R-budget-reserve
render --set orchestrator.maxUsdPerDay=0 --set-json "clusters=[$(entry '{"maxUsdPerDay":5}')]" >/dev/null
echo "ok: R-budget-no-global-cap"

# no template reads a token value (PP2)
if grep -rn '\.token' charts/orbital/templates; then echo "FAIL: a template reads a token value"; exit 1; fi

# R-REMOVE: removing the last cluster. `clusters: []` in a values FILE (-f) renders no remote object at all; the
# documented trap is that `--reuse-values --set clusters=null` is a silent no-op under Helm 3.16 (Helm drops the
# null before the merge, so it cannot be fixed in the chart), and every place an operator reads says so.
printf 'clusters: []\n' > "$TMPDIR_/empty-clusters.yaml"
REMOTE_TRACES=(orbital-clusters ORBITAL_CLUSTERS_PATH checksum/clusters orbital-remote-b 192.0.2.10 /etc/orbital-clusters)
out=$(render -f scripts/fixtures/remote-cluster-values.yaml -f "$TMPDIR_/empty-clusters.yaml")
for k in "${REMOTE_TRACES[@]}"; do mustnot "$k" "$out"; done
out=$(render -f scripts/fixtures/remote-cluster-values.yaml --set-json 'clusters=[]')
for k in "${REMOTE_TRACES[@]}"; do mustnot "$k" "$out"; done
echo "ok: R-REMOVE-render"
for f in charts/orbital/values.yaml charts/orbital/README.md charts/orbital/templates/NOTES.txt docs/remote-clusters.md; do
  t=$(cat "$f")
  must 'clusters=null' "$t"
  must 'NO-OP' "$t"
  must 'clusters: []' "$t"
  must "--set-json 'clusters=[]'" "$t"
  must 'helm get values' "$t"
  must 'helm get manifest' "$t"
done
echo "ok: R-REMOVE-documented (values.yaml, README, NOTES.txt, docs/remote-clusters.md)"

# R-TOKEN-WORDING: 90 days is Orbital's own `--duration` choice, not a Kubernetes cap (the API server caps token
# lifetime only through --service-account-max-token-expiration). No document may say Kubernetes limits it to 90 days.
for f in docs/remote-clusters.md docs/decisions/0013-remote-clusters-pull-over-tailnet.md charts/orbital/templates/NOTES.txt; do
  t=$(cat "$f")
  mustnot 'at most 90 days' "$t"
  mustnot 'last at most' "$t"
done
for f in docs/remote-clusters.md docs/decisions/0013-remote-clusters-pull-over-tailnet.md; do
  t=$(cat "$f")
  must 'service-account-max-token-expiration' "$t"
  must "Orbital's own" "$t"
done
echo "ok: R-TOKEN-WORDING"

# R-NOTES: the install notes name each remote cluster, its namespaces and cap
if helm install --dry-run=client orbital "$CHART" -n orbital -f "$V" -f scripts/fixtures/remote-cluster-values.yaml >"$TMPDIR_/notes.txt" 2>&1; then
  must 'Remote clusters: remote-b (https://192.0.2.10:6443, namespaces orbital-evals, cap $1/day)' "$(cat "$TMPDIR_/notes.txt")"
  echo "ok: R-NOTES"
else
  echo "skip: R-NOTES (no cluster for helm install --dry-run=client)"; SKIPPED=1
fi

# --- control-room access (ADR 0015): opt-in read auth + opt-in Ingress ---
# DD-A: a default render has no Ingress, no read-auth env and the unchanged `ingress: []` NetworkPolicy.
out=$(render)
mustnot 'kind: Ingress' "$out"
mustnot 'ORBITAL_READ_AUTH' "$out"
np_ingress() { yq ea -o=json -I=0 'select(.kind == "NetworkPolicy" and .metadata.name == "orbital-orchestrator-egress") | .spec.ingress' <<<"$1"; }
eqn "$(np_ingress "$out")" '[]' "default NetworkPolicy ingress"
echo "ok: access-default-closed"

ACCESS_SECRET=(--set server.readAuth.enabled=true --set server.readAuth.basic.existingSecret=orbital-read-auth)
ACCESS_INGRESS=(--set ingress.enabled=true --set ingress.className=traefik --set ingress.host=orbital.example.com)
ACCESS_NP=(--set ingress.networkPolicy.namespaceSelector."kubernetes\.io/metadata\.name"=traefik --set ingress.networkPolicy.podSelector."app\.kubernetes\.io/name"=traefik)
ACCESS_TLS=(--set 'ingress.tls[0].secretName=orbital-tls' --set 'ingress.tls[0].hosts[0]=orbital.example.com')
fails() { # $1 label, $2 expected fragment, $3.. render args
  local label=$1 want=$2 err; shift 2
  if err=$(render "$@" 2>&1); then echo "FAIL: $label: expected render to fail"; exit 1; fi
  must "$want" "$err"
  echo "ok: $label"
}

# BC-6: an Ingress cannot render without read auth, a host, both selectors and TLS (or the explicit upstream statement).
fails access-ingress-needs-readauth 'server.readAuth.enabled' --set ingress.enabled=true
fails access-ingress-needs-host 'ingress.host' "${ACCESS_SECRET[@]}" --set ingress.enabled=true
fails access-ingress-needs-namespaceselector 'ingress.networkPolicy.namespaceSelector' "${ACCESS_SECRET[@]}" "${ACCESS_INGRESS[@]}"
fails access-ingress-needs-podselector 'ingress.networkPolicy.podSelector' "${ACCESS_SECRET[@]}" "${ACCESS_INGRESS[@]}" --set ingress.networkPolicy.namespaceSelector."kubernetes\.io/metadata\.name"=traefik
fails access-ingress-needs-tls 'ingress.tls' "${ACCESS_SECRET[@]}" "${ACCESS_INGRESS[@]}" "${ACCESS_NP[@]}"
# BC-7: read auth needs a credential Secret.
fails access-readauth-needs-secret 'server.readAuth.basic.existingSecret' --set server.readAuth.enabled=true

# Read auth alone (port-forward, customer-owned exposure): env wired, still no Ingress, NetworkPolicy ingress unchanged.
out=$(render "${ACCESS_SECRET[@]}")
must '{ name: ORBITAL_READ_AUTH, value: "on" }' "$out"
must 'secretKeyRef: { name: "orbital-read-auth", key: username }' "$out"
must 'secretKeyRef: { name: "orbital-read-auth", key: password }' "$out"
mustnot 'kind: Ingress' "$out"
eqn "$(np_ingress "$out")" '[]' "readAuth-only NetworkPolicy ingress"
echo "ok: access-readauth-only"

# server.auth.existingSecret alone also satisfies BC-7 (SSO proxy injecting X-Orbital-Auth): token env only, no Basic env.
out=$(render --set server.readAuth.enabled=true --set server.auth.existingSecret=orbital-api-auth)
must '{ name: ORBITAL_READ_AUTH, value: "on" }' "$out"
must 'name: ORBITAL_API_AUTH_TOKEN' "$out"
mustnot 'ORBITAL_READ_AUTH_USERNAME' "$out"
echo "ok: access-readauth-token-only"

# Full valid set: exactly one Ingress, controller-agnostic networking.k8s.io/v1, backend orbital-server:80.
out=$(render "${ACCESS_SECRET[@]}" "${ACCESS_INGRESS[@]}" "${ACCESS_NP[@]}" "${ACCESS_TLS[@]}")
eqn "$(grep -cx 'kind: Ingress' <<<"$out" || true)" 1 "one Ingress"
ing=$(yq ea -o=json -I=0 'select(.kind == "Ingress")' <<<"$out")
eqn "$(yq -p=json '.apiVersion' <<<"$ing")" 'networking.k8s.io/v1' "Ingress apiVersion"
eqn "$(yq -p=json '.spec.ingressClassName' <<<"$ing")" 'traefik' "ingressClassName"
eqn "$(yq -p=json '.spec.rules[0].host' <<<"$ing")" 'orbital.example.com' "Ingress host"
eqn "$(yq -p=json -o=json -I=0 '.spec.rules[0].http.paths[0].backend.service' <<<"$ing")" '{"name":"orbital-server","port":{"number":80}}' "Ingress backend"
eqn "$(yq -p=json -o=json -I=0 '.spec.tls' <<<"$ing")" '[{"hosts":["orbital.example.com"],"secretName":"orbital-tls"}]' "Ingress tls"
eqn "$(np_ingress "$out")" '[{"from":[{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"traefik"}},"podSelector":{"matchLabels":{"app.kubernetes.io/name":"traefik"}}}],"ports":[{"protocol":"TCP","port":3000}]}]' "NetworkPolicy ingress (controller pods only, server.port)"
echo "ok: access-ingress-full"

# The selector rule merges with the remediation audit-callback rule (both present, controller rule first).
out=$(render "${ACCESS_SECRET[@]}" "${ACCESS_INGRESS[@]}" "${ACCESS_NP[@]}" "${ACCESS_TLS[@]}" --set remediation.enabled=true)
eqn "$(np_ingress "$out" | yq -p=json '. | length')" 2 "merged NetworkPolicy ingress rules"
eqn "$(np_ingress "$out" | yq -p=json -o=json -I=0 '.[1].from[0].podSelector.matchLabels')" '{"app":"remediation-executor"}' "remediation rule kept"
echo "ok: access-ingress-with-remediation"

# OD-3(a): TLS may be absent only when TLS is terminated upstream, stated explicitly; annotations pass through.
out=$(render "${ACCESS_SECRET[@]}" "${ACCESS_INGRESS[@]}" "${ACCESS_NP[@]}" --set ingress.tlsTerminatedUpstream=true --set-string 'ingress.annotations.cert-manager\.io/cluster-issuer=le')
ing=$(yq ea -o=json -I=0 'select(.kind == "Ingress")' <<<"$out")
eqn "$(yq -p=json '.spec.tls' <<<"$ing")" 'null' "no tls block when terminated upstream"
eqn "$(yq -p=json '.metadata.annotations."cert-manager.io/cluster-issuer"' <<<"$ing")" 'le' "annotations passed through"
echo "ok: access-ingress-tls-terminated-upstream"

# Ingress is rejected when readAuth is configured off explicitly too (PP-4: no path yields an Ingress without read auth).
fails access-ingress-readauth-off 'server.readAuth.enabled' --set server.readAuth.enabled=false "${ACCESS_INGRESS[@]}" "${ACCESS_NP[@]}" "${ACCESS_TLS[@]}"

# NOTES.txt (rendered through the throwaway copy from 25b): prints the URL only when the Ingress is on.
notes=$(render_notes)
mustnot 'Ingress:' "$notes"; mustnot 'Read auth is ON' "$notes"
notes=$(render_notes "${ACCESS_SECRET[@]}")
must 'Read auth is ON' "$notes"; mustnot 'Ingress:' "$notes"
notes=$(render_notes "${ACCESS_SECRET[@]}" "${ACCESS_INGRESS[@]}" "${ACCESS_NP[@]}" "${ACCESS_TLS[@]}")
must 'Ingress: https://orbital.example.com' "$notes"
must 'delivery.slack.uiBaseUrl' "$notes"
echo "ok: access-notes"

# A values file from before this feature (no ingress / server.readAuth keys, e.g. helm upgrade --reuse-values) still renders.
printf 'server: { port: 3000 }\n' > "$TMPDIR_/old-server-values.yaml"
helm template orbital "$CHART" -n orbital -f "$V" -f "$TMPDIR_/old-server-values.yaml" --set ingress=null --set server.readAuth=null >/dev/null
echo "ok: access-old-values-render"

# --- scheduling values (plan P3, T3.1): nodeSelector / tolerations / affinity, orchestrator pod and remediation pod ---
# Defaults render nothing (byte-identical default render); set values land under the right pod spec only; values from a
# release older than this feature (keys absent, e.g. helm upgrade --reuse-values) still render.
SCHED_DEF=$(render --set remediation.enabled=true)
for key in nodeSelector tolerations affinity; do mustnot "$key:" "$SCHED_DEF"; done
echo "ok: sched-defaults-render-nothing"

pod() { yq ea -o=json -I=0 "select(.kind == \"Deployment\" and .metadata.name == \"$2\") | .spec.template.spec | $3" <<<"$1"; }
SCHED_SET=(--set-string 'nodeSelector.kubernetes\.io/hostname=w1'
  --set-json 'tolerations=[{"key":"dedicated","operator":"Equal","value":"orbital","effect":"NoSchedule"}]'
  --set-json 'affinity={"nodeAffinity":{"requiredDuringSchedulingIgnoredDuringExecution":{"nodeSelectorTerms":[{"matchExpressions":[{"key":"kubernetes.io/arch","operator":"In","values":["amd64"]}]}]}}}')
out=$(render "${SCHED_SET[@]}" --set remediation.enabled=true)
eqn "$(pod "$out" orchestrator '.nodeSelector')" '{"kubernetes.io/hostname":"w1"}' "orchestrator nodeSelector"
eqn "$(pod "$out" orchestrator '.tolerations')" '[{"effect":"NoSchedule","key":"dedicated","operator":"Equal","value":"orbital"}]' "orchestrator tolerations"
eqn "$(pod "$out" orchestrator '.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values[0]')" '"amd64"' "orchestrator affinity"
for key in nodeSelector tolerations affinity; do eqn "$(pod "$out" remediation-executor ".$key")" 'null' "top-level $key must not reach the remediation pod"; done
echo "ok: sched-orchestrator-only"

RSET=(--set-string 'remediation.nodeSelector.kubernetes\.io/hostname=w2'
  --set-json 'remediation.tolerations=[{"key":"dedicated","operator":"Exists"}]'
  --set-json 'remediation.affinity={"podAntiAffinity":{"preferredDuringSchedulingIgnoredDuringExecution":[{"weight":1,"podAffinityTerm":{"topologyKey":"kubernetes.io/hostname","labelSelector":{"matchLabels":{"app":"orchestrator"}}}}]}}')
out=$(render "${RSET[@]}" --set remediation.enabled=true)
eqn "$(pod "$out" remediation-executor '.nodeSelector')" '{"kubernetes.io/hostname":"w2"}' "remediation nodeSelector"
eqn "$(pod "$out" remediation-executor '.tolerations')" '[{"key":"dedicated","operator":"Exists"}]' "remediation tolerations"
eqn "$(pod "$out" remediation-executor '.affinity.podAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution[0].weight')" '1' "remediation affinity"
for key in nodeSelector tolerations affinity; do eqn "$(pod "$out" orchestrator ".$key")" 'null' "remediation.$key must not reach the orchestrator pod"; done
echo "ok: sched-remediation-only"

# keys absent (a release from before this feature, helm upgrade --reuse-values): renders, and renders nothing
out=$(render --set remediation.enabled=true --set nodeSelector=null --set tolerations=null --set affinity=null \
  --set remediation.nodeSelector=null --set remediation.tolerations=null --set remediation.affinity=null)
for key in nodeSelector tolerations affinity; do mustnot "$key:" "$out"; done
echo "ok: sched-old-values-render"

# the schema rejects wrong types instead of rendering a pod the API server would refuse
for bad in 'nodeSelector=[]' 'tolerations={}' 'affinity=[]' 'remediation.nodeSelector=[]' 'remediation.tolerations={}' 'remediation.affinity=[]'; do
  if render --set-json "$bad" >/dev/null 2>&1; then echo "FAIL: expected schema type error for $bad"; exit 1; fi
done
echo "ok: sched-schema-types"

# --- Cilium API-server egress (plan P3 T3.5, OD-5 option 1, ADR 0012): CiliumNetworkPolicy toEntities kube-apiserver ---
# Auto-enabled when .Capabilities.APIVersions has cilium.io/v2 (helm template: --api-versions); network.apiServer.ciliumEntities
# true/false overrides. Additive: the ipBlock rules of the NetworkPolicies stay. Default render (no CRD) is unchanged.
cnp() { yq ea -o=json -I=0 "select(.kind == \"CiliumNetworkPolicy\") | $2" <<<"$1"; }
out=$(render)
mustnot 'CiliumNetworkPolicy' "$out"
CIL=(--api-versions cilium.io/v2)
out=$(render "${CIL[@]}")
eqn "$(grep -c '^kind: CiliumNetworkPolicy' <<<"$out" || true)" 1 "cilium: one CiliumNetworkPolicy when the CRD is present"
eqn "$(cnp "$out" '.apiVersion')" '"cilium.io/v2"' "cilium: apiVersion"
eqn "$(cnp "$out" '.spec.endpointSelector.matchExpressions[0].values')" '["orchestrator"]' "cilium: scoped to the orchestrator pod only"
eqn "$(cnp "$out" '.spec.egress[0].toEntities')" '["kube-apiserver"]' "cilium: toEntities kube-apiserver"
eqn "$(cnp "$out" '[.spec.egress[0].toPorts[0].ports[] | .port + "/" + .protocol]')" '["443/TCP","6443/TCP"]' "cilium: ports 443 and 6443 TCP"
must 'ipBlock: { cidr: "10.96.0.1/32" }' "$out"
echo "ok: cilium-auto-enabled-by-capability"
out=$(render "${CIL[@]}" --set remediation.enabled=true)
eqn "$(cnp "$out" '.spec.endpointSelector.matchExpressions[0].values')" '["orchestrator","remediation-executor"]' "cilium: remediation executor covered when enabled"
echo "ok: cilium-remediation-pod"
out=$(render "${CIL[@]}" --set network.apiServer.ciliumEntities=false)
mustnot 'CiliumNetworkPolicy' "$out"
echo "ok: cilium-explicit-false"
out=$(render --set network.apiServer.ciliumEntities=true)
must 'kind: CiliumNetworkPolicy' "$out"
echo "ok: cilium-explicit-true-without-crd"
# --reuse-values from a release with no such key (null removes it) still renders, and means auto
out=$(render "${CIL[@]}" --set network.apiServer.ciliumEntities=null)
must 'kind: CiliumNetworkPolicy' "$out"
out=$(render --set network.apiServer.ciliumEntities=null)
mustnot 'CiliumNetworkPolicy' "$out"
out=$(render "${CIL[@]}" --set network.apiServer=null --set network.kubernetesServiceCIDR=10.96.0.1/32)
must 'kind: CiliumNetworkPolicy' "$out"
echo "ok: cilium-old-values-render"
if render --set-string network.apiServer.ciliumEntities=maybe >/dev/null 2>&1; then echo "FAIL: expected schema error for ciliumEntities=maybe"; exit 1; fi
echo "ok: cilium-schema"
# non-Cilium clusters: the NetworkPolicy ipBlock rules and their detection are untouched by the CRD being absent
out=$(render)
must 'ipBlock: { cidr: "10.96.0.1/32" }' "$out"
echo "ok: cilium-noncilium-unchanged"

if [ "$SKIPPED" = "1" ]; then
  echo "check-chart-render: all assertions passed (1 skipped: notes-saas)"
else
  echo "check-chart-render: all assertions passed"
fi
