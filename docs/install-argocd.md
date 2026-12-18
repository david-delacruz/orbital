# Installing Orbital with Argo CD

Orbital is a plain Helm chart in an OCI registry, so Argo CD installs it like any other chart. Three things differ from a
`helm install`, and the install kit's `orbital-bootstrap.sh --argocd` handles all three:

1. **Argo CD needs a credential for the private chart.** The chart lives at `ghcr.io/david-delacruz/charts/orbital`, which is
   private (ADR 0016). Argo CD reads it with a repository Secret holding your GitHub user and `read:packages` token.
2. **The Secrets must exist before the first sync.** The image pull Secret and the model key Secret are created
   outside Git (never commit a token or a key). The Application only names them.
3. **Argo CD cannot read the cluster while it renders.** Helm's `lookup` returns nothing in Argo CD, so the API
   server addresses that `helm install` detects must be written into the values (`network.apiServer.cidrs`,
   ADR 0012). Without them the render fails with a message that says so.

## Fast path

Prerequisites: Argo CD running in the cluster (namespace `argocd`, or pass `--argocd-namespace`), `kubectl` with a
context that can create Secrets there and in the release namespace, an Anthropic API key, and the GitHub user and token
from [`customer-install.md`](customer-install.md) step 1.

```bash
bash orbital-bootstrap.sh --context <kube-context> --github-user <github-user> --argocd
```

It asks for the token and the key without echoing them (or reads them from stdin, one per line), then:

- creates the namespace `orbital`, the image pull Secret `ghcr-pull` (after proving the token can read the image),
  the model key Secret `orbital-model-key` and the control-room login Secret `orbital-read-auth` (user `orbital`, a
  random password; kept when it exists);
- with `--with-samples`, applies `orbital-samples.yaml` (harmless sample incidents in `orbital-samples`);
- creates the Argo CD repository Secret `orbital-ghcr-charts` in `argocd`;
- reads the API server addresses from `default/kubernetes` and writes `orbital-application.yaml`.

`orbital-application.yaml` holds no secret. Commit it where your Argo CD picks up Applications (an app-of-apps folder,
for example), or apply it now with `--apply`. Rerunning the script is safe: every object is a server-side apply.

A second Orbital in the same cluster (a staging copy beside production, for example) needs its own namespace and
release name, because the chart's ClusterRoles are named after the release: `--namespace orbital-staging --release
orbital-staging`. The Application and the repository Secret (`orbital-staging-ghcr-charts`) take the same name.

## The Application

This is what the script writes (the API server addresses differ per cluster):

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: orbital
  namespace: argocd
spec:
  project: default
  source:
    repoURL: ghcr.io/david-delacruz/charts      # an OCI Helm repository: no oci:// prefix, the chart name goes in `chart`
    chart: orbital
    targetRevision: 0.7.0
    helm:
      releaseName: orbital
      valuesObject:
        models:
          byo:
            provider: anthropic
            existingSecret: orbital-model-key
        imagePullSecrets:
          - name: ghcr-pull
        server:
          readAuth:
            enabled: true
            basic:
              existingSecret: orbital-read-auth
        network:
          apiServer:
            cidrs: ["10.96.0.1/32", "172.18.0.2/32"]   # from default/kubernetes; rerun the bootstrap if they change
  destination:
    server: https://kubernetes.default.svc
    namespace: orbital
  syncPolicy:
    automated: { prune: true, selfHeal: true }
    syncOptions: [CreateNamespace=true]
```

To list the API server addresses yourself (ClusterIP plus every endpoint, each `/32`, IPv6 `/128`):

```bash
kubectl get svc kubernetes -n default -o jsonpath='{.spec.clusterIP}'
kubectl get endpointslice -n default -l kubernetes.io/service-name=kubernetes -o jsonpath='{.items[*].endpoints[*].addresses[*]}'
```

On EKS the control-plane addresses can move after maintenance; when the status panel reports the API server
unreachable, rerun the bootstrap (or update the list) and let Argo CD sync. Other values (watch scope, spend caps,
Slack, ingress) go into `valuesObject` like any chart value: see the chart's `values.yaml`.

## The repository Secret, by hand

If you manage Argo CD repositories yourself (Sealed Secrets, External Secrets), the Secret the script creates is:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: orbital-ghcr-charts
  namespace: argocd
  labels:
    argocd.argoproj.io/secret-type: repository
stringData:
  type: helm
  name: orbital
  url: ghcr.io/david-delacruz/charts
  enableOCI: "true"
  username: <github-user>
  password: <token with only read:packages>
```

## What behaves differently under Argo CD

- **Install NOTES are not shown.** Read the same information from the control room's status panel, or
  `curl -s http://localhost:8080/api/status` through the port-forward.
- **The watch-scope upgrade guard does not run** (it needs `lookup`). It only matters for a release that used the
  legacy `namespace.watch`; a new install is not affected.
- **Use `existingSecret` for model keys.** The chart-managed key Secret keeps its stored key through `lookup`, which
  Argo CD cannot do. The bootstrap always uses `existingSecret`.
- **Cilium is detected from the API versions Argo CD passes to Helm.** If your Argo CD does not pass them, set
  `network.apiServer.ciliumEntities: true` on a Cilium cluster.

## Token rotation

The token is stored twice: in `ghcr-pull` (image pulls) and in `orbital-ghcr-charts` (chart reads). Rerun the
bootstrap with the new token to update both, then delete the old token in GitHub.

## Upgrading

Change `targetRevision` to the new version and commit. The kit's script defaults to the version it was released with;
`--version X.Y.Z` writes another.
