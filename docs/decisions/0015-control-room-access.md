# 0015 — Control-room access: opt-in read auth and opt-in Ingress

Status: accepted, 2026-10-14. Plan: `docs/plans/2026-10-14-orbital-mvp-sellable-plan.md`, phase P1. Operator guide:
[`docs/control-room-access.md`](../control-room-access.md).

## Context

Until now the control room was reachable by `kubectl port-forward` (install guide section 5) or through an
operator-owned edge proxy (production: a NodePort behind a host Caddy that does basic auth and injects
`X-Orbital-Auth`). Inside Orbital, reads were open to anyone who reached port 3000, and only mutations were guarded
(`MutationAuthGuard`, ADR 0010). That is fine for a port-forward and wrong for a customer who exposes the control room
on a hostname. Three facts shape the fix:

1. A Nest guard cannot protect the static UI: `ServeStaticModule` serves it through Express middleware, outside
   guards. Read auth must be middleware, registered in `AppModule.configure()` so the integration tests (which boot
   `AppModule`) see the same wiring production runs.
2. `EventSource` cannot set request headers, so a bearer token is impossible for the live SSE stream from a browser.
   Only browser-managed HTTP Basic credentials, or a header injected by a proxy in front, can authenticate it.
3. The orchestrator pod's NetworkPolicy has `ingress: []` (unless remediation is on), so an in-cluster ingress
   controller cannot reach port 3000 on an enforcing CNI. An Ingress object alone would time out.

## Decision

All behaviour is opt-in. With nothing set, the default chart render is byte-identical to the previous release and
the server behaves as before (BC-1).

**D1 Server-enforced read auth (`ORBITAL_READ_AUTH=on`, chart `server.readAuth.enabled`).** Every request except an
exact `GET|HEAD /health` must carry either `X-Orbital-Auth` equal to `ORBITAL_API_AUTH_TOKEN`, or
`Authorization: Basic base64(user:pass)` equal to `ORBITAL_READ_AUTH_USERNAME` / `ORBITAL_READ_AUTH_PASSWORD`
(either suffices). Otherwise `401 {"error":"unauthorized"}`, with `WWW-Authenticate: Basic realm="Orbital",
charset="UTF-8"` when a Basic pair is configured. It covers the static UI, `/api/*` and `/events` (BC-2).

**D2 Fail closed (BC-3).** Read auth on with neither a Basic pair nor a token, or with a Basic password shorter than
16 characters, rejects every protected request and logs one `ERROR` line naming the setting (never its value) at
startup. Secrets are trimmed of trailing newlines (as for the token, ADR 0013 D6).

**D3 Constant time (PP-2).** Username, password and token are compared as `timingSafeEqual` over fixed-length SHA-256
digests with no early return, the same `digest()` pattern as `MutationAuthGuard`. Basic is parsed per RFC 7617: the
scheme is case-insensitive and the decoded value splits on the first colon only. An empty username, a missing colon,
invalid base64 or a duplicated `Authorization` header never authenticates.

**D4 `/health` stays open but minimal (BC-4).** Kubelet probes carry no credentials and ADR 0012 D3 requires the
endpoint to stay HTTP 200, so only the exact path `/health` (any case, GET or HEAD) is exempt. Unauthenticated, it
returns exactly `{"status":"ok"}`; with valid credentials it returns today's full body. `/health/` (trailing slash)
is not exempt.

**D5 A valid Basic login also authorizes same-origin mutations (BC-5, answer to OD-1a).** The middleware stamps
`res.locals.orbitalAuth = 'basic' | 'token'`. `MutationAuthGuard` is unchanged for `X-Orbital-Auth`; additionally a
non-safe request that passed Basic is accepted only when `Sec-Fetch-Site` is `same-origin`, or `Origin` host:port
equals `Host`, or neither header is present (a non-browser client: browsers always send `Origin` on a cross-origin
POST). A foreign `Origin`, `Origin: null` or a cross-site `Sec-Fetch-Site` gets `403 {"error":"cross_origin"}`. This
closes the CSRF hole that browser-cached Basic credentials open. The Apply and Scan buttons therefore work with a
Basic-only install. Remediation itself stays separately opt-in (`remediation.enabled=false`, ADR 0010).

**D6 Opt-in Ingress with render-time couplings (BC-6, BC-7, answer to OD-3a).** The chart gains `ingress.*`
(controller-agnostic `networking.k8s.io/v1`, backend `orbital-server:80`). `helm template/install/upgrade` fails with a
message naming the missing value unless all hold, and no flag reopens a closed hole (the ADR 0012 D5 precedent):
`server.readAuth.enabled=true`; `ingress.host` is set; `ingress.networkPolicy.namespaceSelector` and `.podSelector`
are both non-empty (an empty `namespaceSelector` matches ALL namespaces); `ingress.tls` is non-empty, or
`ingress.tlsTerminatedUpstream=true` states explicitly that TLS ends at a load balancer in front of the controller
(Basic credentials over plain HTTP leak). `server.readAuth.enabled=true` itself needs `server.readAuth.basic.existingSecret`
(keys `username`, `password`) or `server.auth.existingSecret`.

**D7 Selector-scoped NetworkPolicy ingress.** When the Ingress is enabled the orchestrator pod's ingress rule admits
only pods matching the two selectors, on `server.port`, merged with the remediation audit-callback rule when
`remediation.enabled=true`. A pod in any other namespace times out (proved in the kind lane, scenario A3).

**D8 Credentials only through existing Secrets (DD-D).** No credential value in `values.yaml`, on argv or in logs.
Values read with `dig` so a values file from an older release (`helm upgrade --reuse-values`) still renders.

## Rejected alternatives

- **Bundle an oauth2-proxy sidecar (OIDC).** Adds a third-party image, an OIDC client and a cookie secret to the chart
  and makes an identity provider a prerequisite for every customer. Kept as a documented recipe: the proxy
  authenticates the user and injects `X-Orbital-Auth`, which D1 already accepts.
- **Controller-specific auth (Traefik middleware, nginx auth annotations).** Ties the product to one controller and
  leaves port-forward, NodePort and customer-owned exposure open.
- **A bearer token for the browser (including SSE).** Impossible for `EventSource`; it would also need UI changes.
- **Enforce only in `main.ts`.** Invisible to the integration tests that boot `AppModule`.
- **Guard-based read auth.** Does not cover the static UI.

## Consequences

- One shared credential, no per-user audit identity, no logout, brute-force protection left to the ingress layer
  (rate-limit at the controller; the doc says so). Acceptable for an MVP; SSO buyers use the proxy recipe.
- Everyone holding the read credential can use Apply and Scan (D5). Cross-site pages cannot.
- A Basic-only install (no `server.auth.existingSecret`) can mutate through the UI; a token-only install cannot be
  driven from a browser without the proxy.
- Scripts that read the full `/health` body through `kubectl exec` would see only `{"status":"ok"}` if they enabled
  read auth; none of the existing lanes does (the default is off).
- **Test-only third-party dependency of `scripts/check-access-kind.sh`:** the Traefik Helm chart `traefik` 41.7.1
  (`https://traefik.github.io/charts/traefik/traefik-41.7.1.tgz`, sha256
  `f9edd5ca699ff0f5eab14df6e4feefa15f7597a9b56f0b1c01f6089b1eecbaf1`, verified before install), which deploys
  `docker.io/traefik:v3.7.14`, resolved 2026-10-14. Calico is the pinned manifest of `scripts/lib/kind-harness.sh`.
  Nothing ships to customers; no runtime npm dependency was added (DD-B).
- **Proven here:** static paths are covered by the middleware (the integration test `GET /`, `/index.html`,
  `/assets/x.js` -> 401), the enumerated-routes property PP-1, the NetworkPolicy selector rule on enforcing Calico
  (A3) and SSE streaming through Traefik (A6). **Not proven by a script:** that a real browser reuses the cached Basic
  credentials for same-origin `fetch()` and `EventSource` after the login prompt (assumption I-2). The plan keeps a
  human browser check for that (T1.12).
