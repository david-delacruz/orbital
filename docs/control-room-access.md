# Reaching the control room

Three ways in, from smallest to most integrated. Everything is off by default: a plain `helm install` creates no
Ingress and the NetworkPolicy still admits nothing from outside the pod. Design record:
[ADR 0015](decisions/0015-control-room-access.md).

## 1. Port-forward (unchanged)

```bash
kubectl -n orbital port-forward svc/orbital-server 8080:80
```

Then open `http://localhost:8080`. Nothing to configure. You can still switch read auth on (recipe 2 without the
Ingress) if other people can reach the Service.

## 2. Ingress with HTTP Basic read auth

Needs an ingress controller you already run (any: the chart renders a plain `networking.k8s.io/v1` Ingress) and a
hostname.

**Create the credential Secret out-of-band** (never from a file in git, and never as a command-line argument, which
ends up in shell history and `ps`). The password must be at least 16 characters; a shorter one makes the server reject
every request and log one `ERROR`.

```bash
kubectl -n orbital create secret generic orbital-read-auth \
  --from-literal=username=orbital \
  --from-file=password=<(openssl rand -hex 16)
# the generated password is never shown; read it back only when you need to share it:
kubectl -n orbital get secret orbital-read-auth -o jsonpath='{.data.password}' | base64 -d
```

(`--from-file=password=<(...)` keeps the value off the command line; with a shell that has no process substitution,
create the Secret from a manifest piped to `kubectl apply -f -`.)

**Install or upgrade** with the controller named, so the NetworkPolicy lets only its pods reach the server:

```bash
helm upgrade --install orbital oci://ghcr.io/david-delacruz/charts/orbital --version <X.Y.Z> -n orbital \
  --set server.readAuth.enabled=true \
  --set server.readAuth.basic.existingSecret=orbital-read-auth \
  --set ingress.enabled=true \
  --set ingress.className=<your-class> \
  --set ingress.host=orbital.example.com \
  --set 'ingress.tls[0].secretName=orbital-tls' --set 'ingress.tls[0].hosts[0]=orbital.example.com' \
  --set-json 'ingress.networkPolicy.namespaceSelector={"kubernetes.io/metadata.name":"<controller-namespace>"}' \
  --set-json 'ingress.networkPolicy.podSelector={"app.kubernetes.io/name":"<controller-pod-label>"}'
```

What the chart enforces (the render fails with a message naming the missing value otherwise, and there is no flag that
reopens it):

| Requirement | Why |
|---|---|
| `server.readAuth.enabled=true` | An Ingress must never expose the control room without read auth. |
| `ingress.host` | The hostname the rule serves. |
| `ingress.networkPolicy.namespaceSelector` and `.podSelector`, both non-empty | They open the pod's NetworkPolicy ingress to the controller pods only. An empty `namespaceSelector` would match every namespace. |
| `ingress.tls`, or `ingress.tlsTerminatedUpstream=true` | Basic credentials over plain HTTP leak. Set the flag only when TLS really ends at a load balancer in front of the controller. |

TLS: reference an existing certificate Secret in `ingress.tls`, or let cert-manager issue it by adding its annotation,
for example `--set-string 'ingress.annotations.cert-manager\.io/cluster-issuer=<issuer>'`.

**Brute-force protection is yours to set at the controller.** Orbital has one shared credential and no lockout. Put a
rate limit in front (Traefik `rateLimit` middleware, ingress-nginx `limit-rps` annotations, or your WAF).

What a user sees: the browser asks for the username and password once, then reuses them for the page, the API calls
and the live (SSE) updates. A valid login also lets the Apply and Scan buttons work, from the same origin only; a
request from another site gets `403 cross_origin`. `GET /health` stays open for probes and returns only
`{"status":"ok"}` without credentials.

Set `delivery.slack.uiBaseUrl` to `https://<host>` so Slack deep links point at the Ingress.

## 3. Behind an SSO proxy (oauth2-proxy or any identity-aware proxy)

Orbital does not bundle an OIDC client. Let a proxy you run authenticate the user and inject the header Orbital already
understands:

1. Create the shared token Secret (`server.auth.existingSecret`, key `token`) and set it on the install:
   `--set server.auth.existingSecret=orbital-api-auth --set server.readAuth.enabled=true`
   (no Basic Secret is needed when only the token is used).
2. Configure the proxy to authenticate users with your IdP and send `X-Orbital-Auth: <token>` to the upstream
   `orbital-server`. The proxy must strip any `X-Orbital-Auth` the client sent.
3. Expose the proxy, not Orbital. If the proxy runs in the cluster and you also want the chart's Ingress, point the
   Ingress at the proxy (your own Ingress) and keep `ingress.enabled=false` here; name the proxy pods in your own
   NetworkPolicy, or use the chart's `ingress.networkPolicy.*` selectors with the proxy's labels.

The proxy-injected token authorizes reads and mutations exactly as before. The browser never sees it.

## Checking it works

```bash
# with the Ingress up (replace host and credentials)
curl -si https://orbital.example.com/api/verdicts | head -3          # 401, WWW-Authenticate: Basic
curl -s  https://orbital.example.com/health                          # {"status":"ok"}
```

`bash scripts/check-access-kind.sh` runs the whole path (Calico, Traefik, the selector rule, SSE) on a throwaway kind
cluster.
