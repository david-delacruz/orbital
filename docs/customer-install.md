# Installing Orbital from the private registry (customer guide)

The Orbital image and Helm chart are private. You read them with your own GitHub user, which the maintainer has
granted **Read** on two packages (`orbital` and `charts/orbital`), and a personal access token that can do nothing
else. This page is delivered with `create-pull-secret.sh` as the install kit (ADR 0016).

## Fast path

`orbital-bootstrap.sh` (in the kit, next to `create-pull-secret.sh`) does steps 2 to 5 in one command for an Anthropic
key: it asks for the token (step 1) and the key without echoing them, creates the namespace, both Secrets and a
control-room login, installs the chart and waits for the pods (`--with-samples` also adds harmless sample incidents). With `--argocd` it registers the chart in Argo CD and writes an Application instead
([`install-argocd.md`](install-argocd.md)). The steps below are the same install by hand.

```bash
bash orbital-bootstrap.sh --context <your-kube-context> --github-user <your-github-user> --with-samples
```

## Prerequisites

- Helm 3.8 or newer (OCI registry support), `kubectl` with a context for the target cluster, and a Kubernetes
  cluster whose NetworkPolicy is enforced by its CNI (see the main README).
- A GitHub user the maintainer has granted access to. Send them the user name; they add it to both packages.
- An OpenAI-compatible model Service or an Anthropic key (see `docs/model-providers.md`).

Keep the token out of command lines: shell history and `ps` show arguments. Every step below sends it on stdin.

Two tools store the token on disk when you log in: `helm registry login` writes it (base64, not encrypted) to Helm's
registry config file, and `docker login` / `cosign login` write it to `~/.docker/config.json` (or your credential
helper). Each login step below is followed by a logout; run it as soon as you no longer need that login, and treat any
machine where you skipped it as holding a live token.

## 1. Create a token with only `read:packages`

GitHub, Settings, Developer settings, Personal access tokens, **Tokens (classic)**. Select the single scope
`read:packages`, set an expiry of 90 days or less, and copy the token once. Keep it in a password manager, not in a
file in the repository.

```bash
read -rs TOKEN          # paste the token, press Enter; it is not echoed and not in the history
export ORBITAL_PULL_USER=<your-github-user>
```

## 2. Log in to the registry for Helm

```bash
printf %s "$TOKEN" | helm registry login ghcr.io -u "$ORBITAL_PULL_USER" --password-stdin
```

## 3. Look at the chart

```bash
helm show values oci://ghcr.io/david-delacruz/charts/orbital --version X.Y.Z
```

An `unauthorized` or `denied` answer here means the user is not granted yet or the token lacks `read:packages`.

If you stop here, remove the stored token: `helm registry logout ghcr.io`. (Step 5 needs the login again; log in
again with step 2 right before it.)

## 4. Create the image pull secret

```bash
kubectl create namespace orbital
printf %s "$TOKEN" | bash create-pull-secret.sh --context <your-kube-context> --namespace orbital
```

The helper first proves, against the registry, that the token is valid **and** that your user can read the Orbital
image package (it asks for a pull token scoped to `david-delacruz/orbital` and lists that repository's tags; override the
repository with `--repository`). It prints only `ok` or `denied`. It needs `--context` and `--namespace` explicitly,
refuses to read the token from a terminal, creates the Secret `ghcr-pull` with a server-side apply, and never prints
the token. Use `--name` to change the Secret name and `--server` for a mirror registry.

## 5. Install

```bash
helm install orbital oci://ghcr.io/david-delacruz/charts/orbital --version X.Y.Z -n orbital -f orbital-values.yaml \
  --set 'imagePullSecrets[0].name=ghcr-pull'
```

`orbital-values.yaml` is the file from the README quickstart (model Service, or the SaaS provider values). The pull
secret applies to every Orbital pod, including the optional remediation executor.

Remove the Helm login now: `helm registry logout ghcr.io`.

## 6. Optional: verify the signature

Images and the chart are signed with cosign (keyless). The signatures live in the same private registry, so log in
first:

```bash
printf %s "$TOKEN" | cosign login ghcr.io -u "$ORBITAL_PULL_USER" --password-stdin
cosign verify ghcr.io/david-delacruz/orbital:X.Y.Z \
  --certificate-identity-regexp '^https://github.com/david-delacruz/orbital/\.github/workflows/release\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
docker logout ghcr.io      # removes what cosign login stored
unset TOKEN
```

## 7. Open the UI

For an ingress and login, follow [`control-room-access.md`](control-room-access.md); otherwise use a port-forward:

```bash
kubectl -n orbital port-forward svc/orbital-server 8080:80   # then open http://localhost:8080
```

## 8. Rotation and expiry

Create a new token before the old one expires and run step 4 again with the same `--name`; the Secret is updated in
place (a server-side apply by the `orbital-pull-secret` field manager). If a token expires, pods that are already running keep running. A pod that is rescheduled
onto a node that does not have the image cached fails with `ImagePullBackOff` until the Secret is refreshed.
Delete the old token in GitHub when you rotate. If you stop using Orbital, delete the token and tell the maintainer
so the grant is removed.

## 9. GitOps (Argo CD, Flux)

Argo CD: see [`install-argocd.md`](install-argocd.md) (`orbital-bootstrap.sh --argocd` does it in one command). Flux, or
Argo CD by hand: the controller reads the chart from `oci://ghcr.io/david-delacruz/charts/orbital`, so it needs its own repository
credential, the same user name and token (keep it out of Git, for example with Sealed Secrets). Offline renders cannot
detect the API server, so also set `network.apiServer.cidrs` (ADR 0012). The `imagePullSecrets` value still points at the
Secret from step 4, created in the release namespace by your own tooling.

## 10. Send us feedback

Every verdict in the control room ends with **Was this verdict right?** Pick Useful, Not useful or Wrong and add a
note if you like. Ratings stay in your cluster (`/data/feedback.jsonl` on the orchestrator volume) and nothing is sent
anywhere. To share them, use **Download all feedback** (or `curl -u orbital:<password>
http://localhost:8080/api/feedback/export -o orbital-feedback.json` through the port-forward), read the file and send
it to us. Saving a rating needs the control-room login, which the bootstrap turns on.
