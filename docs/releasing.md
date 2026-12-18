# Releasing Orbital

Maintainer runbook for publishing a version of the image and chart to GHCR. Design and rejected
alternatives: [ADR 0009](decisions/0009-distribution-ghcr-oci-cosign.md).

A release is produced by `.github/workflows/release.yml`, which runs only when a `vX.Y.Z` (or
`vX.Y.Z-rc.N`) tag is pushed. It re-runs the whole CI gate, then builds and pushes the multi-arch
image (amd64 + arm64) with an SBOM and SLSA provenance, signs the image digest with cosign keyless,
packages and pushes the chart as OCI, signs the chart digest, and verifies both signatures. The only
credential is the ephemeral `GITHUB_TOKEN`; no secret is stored in the repository.

## Cutting a release

1. Bump `charts/orbital/Chart.yaml` `version` and `appVersion` together (they must be equal), and every pinned version
   the next step lists: the READMEs, `docs/install-argocd.md` (`targetRevision`) and the install kit's default
   (`ORBITAL_VERSION` in `scripts/customer/orbital-bootstrap.sh`).
2. `bash scripts/check-release-version.sh vX.Y.Z` must print `ok X.Y.Z`.
3. Commit and push (a maintainer action) and wait for a green CI run on the commit to be tagged,
   including the `kind` and `image-arm64` jobs (they do not run on pull requests; run the CI
   workflow from `main` or dispatch it on the branch).
4. Create and push an annotated tag (a maintainer action): `git tag -a vX.Y.Z -m "orbital X.Y.Z" &&
   git push origin vX.Y.Z`.
5. Watch the run: `gh run watch`. The summary lists the image and chart digests.
6. Verify (see Provenance below): `cosign verify` for both artifacts, and
   `docker buildx imagetools inspect` for platforms, SBOM and provenance.

Versions are immutable: the workflow stops if the image tag or chart version already exists in the
registry, and it fails closed when the registry's answer to that check is anything other than an
explicit "not found". If the first release stops at that step with an authorization-style message
for a package that does not exist yet, read the printed registry output and decide; do not
work around it by adding a personal access token to the repository.

## First release only

The first `GITHUB_TOKEN` push creates the two packages (`orbital` and `charts/orbital`) as private
and links them to the repository through the `org.opencontainers.image.source` label.

- If GHCR answers 403 on that first push, grant the repository "Actions access" (write) in each
  package's settings. Do not add a PAT unless that is a separate, explicit decision.
- Packages start private and **stay private** (ADR 0016). Each customer's own GitHub user is granted Read on both
  packages (`docs/customer-access-runbook.md`; turn off "Inherit access from source repository") and installs per
  `docs/customer-install.md`, using `imagePullSecrets`.
- If the packages are ever made public (not the plan): confirm first the right to distribute the code ported from
  `shield` and `ai-craft` (compiled, unminified ESM ships in the image; ADR 0009, Visibility, Option C), then prove
  the anonymous path: `helm pull`/`docker buildx imagetools inspect` without any login, and a kind install from
  `oci://ghcr.io/david-delacruz/charts/orbital`.

## Recovering a partial release

A release that failed after pushing the image but before the chart (or the reverse) leaves a
published version behind. Cut the next patch version (`vX.Y.(Z+1)`), or delete the partial version
in the GitHub package settings yourself and re-run. The workflow never overwrites a version.

## Provenance

Images and charts are built by `.github/workflows/release.yml` in `david-delacruz/orbital` from a `vX.Y.Z`
tag, only after the CI gate passes. The source repository is private, so the provenance identifies a
repository and commit you cannot browse. The base image `node:22-alpine` is pinned by digest, the
container runs as uid/gid 1000, and the image is multi-arch (amd64 + arm64). An SBOM (SPDX) and SLSA
provenance are attached as OCI attestations. The image and the chart are signed with cosign keyless
(Sigstore); the signing identity and commit SHA are recorded in the public Rekor log.

```bash
cosign verify ghcr.io/david-delacruz/orbital:X.Y.Z \
  --certificate-identity https://github.com/david-delacruz/orbital/.github/workflows/release.yml@refs/tags/vX.Y.Z \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
cosign verify ghcr.io/david-delacruz/charts/orbital:X.Y.Z \
  --certificate-identity https://github.com/david-delacruz/orbital/.github/workflows/release.yml@refs/tags/vX.Y.Z \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
docker buildx imagetools inspect ghcr.io/david-delacruz/orbital:X.Y.Z --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/david-delacruz/orbital:X.Y.Z --format '{{ json .Provenance }}'
```

There is no `latest` tag; pin a version or digest (`image.digest`).

## Production (k8s-apps) is unaffected

The OVH k3s deployment keeps importing a locally built image
(`../k8s-apps/scripts/build-import.sh`, plain `docker build -f Dockerfile`) and overrides
`image.repository`/`image.tag` in its own values file. `scripts/check-chart-render.sh` asserts that
explicit overrides render exactly as given. Switching production to GHCR is a separate decision.
