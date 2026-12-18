# 0009 — Distribution via GHCR, an OCI Helm chart and cosign keyless signing

Status: accepted, 2026-10-07 (numbered 0009; 0008 is the SaaS model provider ADR).

## Context

Orbital was "clone and `docker build`": the chart defaulted to a local image name, CI had never
been green (typecheck ran before `pnpm -r run build`), and nothing was published. Production (OVH
k3s) is fed by `../k8s-apps/scripts/build-import.sh`, which builds this repo's root `Dockerfile` on
the host and imports the tarball; it overrides `image.repository`/`image.tag` in
`../k8s-apps/orbital/values-ovh.yaml` and must keep working unchanged. The goal is
`helm install orbital oci://ghcr.io/david-delacruz/charts/orbital --version X` pulling a signed, multi-arch,
non-root image, produced by a tag-triggered workflow behind a green CI gate.

## Decision

- **DD1 Registry: GHCR.** Image `ghcr.io/david-delacruz/orbital`, chart `oci://ghcr.io/david-delacruz/charts/orbital`.
  Pushes use the workflow's ephemeral `GITHUB_TOKEN` (`packages: write`); no long-lived secret exists.
- **DD2 Chart channel: OCI in GHCR.**
- **DD3 Versioning.** SemVer tags `vX.Y.Z` (pre-release `vX.Y.Z-rc.N`). Lockstep: `Chart.yaml`
  `version` == `appVersion` == tag without `v` == image tag, enforced by
  `scripts/check-release-version.sh`. Image tags: `X.Y.Z` and `sha-<7 hex>`; no `latest` (a mutable
  tag defeats provenance). Published versions are immutable; the release refuses to overwrite one.
  First release is 0.2.0 (0.1.0 is the local tag the exit-gate scripts build).
- **DD4 Chart image defaults.** `image.repository: ghcr.io/david-delacruz/orbital`, `image.tag: ""` (renders
  `.Chart.AppVersion`), optional `image.digest`, `imagePullSecrets: []`. The release asserts the
  chart default owner equals the repository owner. Explicit `image.repository/tag` render as given
  (production path preserved, asserted by `scripts/check-chart-render.sh`).
- **DD5 Provenance.** cosign keyless (Sigstore, GitHub OIDC) signatures on the image and chart
  digests, plus BuildKit SBOM (SPDX) and SLSA provenance (`mode=max`) attached to the image.
- **DD6 Non-root, pinned image.** Both Dockerfile stages pin `node:22-alpine` by multi-arch index
  digest; runtime `USER 1000:1000`; chart containers get `runAsNonRoot`, `runAsUser/Group 1000`,
  `allowPrivilegeEscalation: false`, `capabilities.drop [ALL]`; pods get `seccompProfile: RuntimeDefault`.
- **DD7 Visibility (HITL, recommended Option C).** *Superseded in part by 0016 (DD7): the commercial channel keeps
  the packages private (Option D) with per-customer Read grants; the public path below applies only if they are ever
  made public.* The GitHub repo stays private; CI/release run in
  it; only the image and chart packages are made public, and only after the maintainer explicitly
  confirms distribution rights for the code ported from `shield`/`ai-craft`. Until then packages
  stay private and installs need `imagePullSecrets`.
- **DD8 Production path untouched.** Nothing under `../k8s-apps` is edited; plain `docker build -f
  Dockerfile .` still works.
- **DD9 Workflow hygiene.** Every `uses:` pinned to a 40-hex commit SHA; top-level `permissions`;
  write permissions only on the release `publish` job; the only secret referenced is
  `secrets.GITHUB_TOKEN`; runners pinned to `ubuntu-24.04`. `scripts/check-workflow-safety.sh`
  enforces this (and its negative fixtures are proven by `check-workflow-safety.test.sh`).

### Visibility options

| Option | What becomes public | Exposure | Provenance |
|---|---|---|---|
| A. Public repo + public packages | full source incl. ported files, history, plans, ops notes | Highest: needs a LICENSE decision and relicensing of the ported code, plus a history secret scan | attestations or cosign |
| B. Vendor/bundle the @ai-craft packages | n/a | Moot: they are already public on npmjs (MIT) | n/a |
| **C. Private repo and CI, public image + chart (recommended)** | compiled image layers and the chart | Medium: still distributes ported code in compiled form (needs rights confirmation); Rekor records repo name, workflow path and commit SHA | cosign keyless, verifiable without repo access |
| D. Everything private | nothing | None | consumers need a read token + `imagePullSecrets` |

## Consequences

- CI (`.github/workflows/ci.yml`) is the reusable gate; `release.yml` (tags only) re-runs it via
  `workflow_call`, then publishes. No CI-triggered path can publish.
- The source repo stays private, so provenance identifies a repository and commit that consumers
  cannot browse; docs say so.
- Keyless signing records identity metadata in the public Rekor log.
- QEMU arm64 builds are slow and consume private-repo Actions minutes.
- A partially failed release needs a new patch version (or manual deletion of the partial package
  version by the maintainer).
- `evals/Dockerfile` is a test-only stub image used by the kind exit gate and is never published.

## Alternatives rejected

- **Docker Hub:** needs a second account and a long-lived PAT secret, has anonymous pull limits and
  no GitHub permission linkage.
- **gh-pages Helm repo:** needs a Pages site, a branch-pushing chart releaser and `index.yaml`
  maintenance; cannot be signed with the same cosign identity as the image.
- **GitHub artifact attestations (`actions/attest-build-provenance`):** consumers verify with
  `gh attestation verify`, which needs read access to the (private) source repo's attestations.
- **Helm PGP (`helm package --sign`):** needs a long-lived GPG private key secret.
- **Native arm64 runners:** availability for private repos unverified; a later swap.
- **A `latest` tag:** mutable, defeats provenance.

## Tooling introduced (CI/dev only, no runtime dependency)

actionlint (pinned container image digest), kubeconform (checksum-verified release binary),
cosign (via `sigstore/cosign-installer`, pinned release), and the `docker/*`, `azure/setup-helm`,
`helm/kind-action` GitHub Actions, all pinned by commit SHA. No npm runtime or dev dependency is
added; runtime dependencies from our own registry remain exactly `@ai-craft/agent-llm` and
`@ai-craft/agent-observer`.
