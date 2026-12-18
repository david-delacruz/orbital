# 0016 — Private distribution to customers: per-customer Read grants on private GHCR packages

Status: accepted, 2026-10-14. Supersedes ADR 0009 DD7 in part (Visibility): the commercial channel is Option D
(everything private), not Option C (public image and chart).

## Context

Orbital is sold, so the image (`ghcr.io/david-delacruz/orbital`) and the chart (`oci://ghcr.io/david-delacruz/charts/orbital`) stay
private. A customer must be able to install from them with a credential that reads those two packages and nothing
else, and the maintainer must be able to cut that access per customer. Two things were open: whose GitHub identity
holds the pull credential (OD-2), and how the token reaches the cluster without leaving a trace (today
`charts/orbital/README.md` showed `--docker-password=<token>` on a command line, i.e. in shell history and `ps`).

## Decision

- **DD1 Option D for the commercial channel.** Both packages stay private. Nothing about the registry, the release
  workflow or the chart templates changes; only who may read the packages.
- **DD2 Identity: the customer's own GitHub user (OD-2 option a).** The maintainer adds that user with **Read** on the
  package `orbital` and on the package `charts/orbital` (package settings, Manage access). No account is created or
  managed by us. Revocation is removing the user from the two packages.
- **DD3 Credential: a classic personal access token with only `read:packages`.** GitHub documents classic PATs as the
  way to authenticate to the Container registry as a user (GitHub Docs, "Working with the Container registry");
  fine-grained tokens have no package scope there. The token can read what its owner may read: for a
  customer that is the two Orbital packages plus their own. It cannot write or delete packages. Expiry is at most 90
  days; rotation is the customer's.
- **DD4 "Inherit access from source repository" is disabled on both packages.** Otherwise anyone with read access to
  `david-delacruz/orbital` would read the packages, and the packages' access list would not be the single source of truth.
- **DD5 The token travels over stdin only.** `scripts/customer/create-pull-secret.sh` reads the user from
  `ORBITAL_PULL_USER` and the token from stdin; there is no token flag. It proves, with `curl --config -`
  (credentials on stdin), that the credential is valid and has Read on the image package (a pull-scoped token for
  `david-delacruz/orbital`, then an authenticated `tags/list`), refuses a terminal on stdin, builds the `dockerconfigjson` in-process and gives it to
  `kubectl create secret ... --from-file=.dockerconfigjson=/dev/stdin --dry-run=client -o yaml | kubectl apply --server-side --field-manager=orbital-pull-secret --force-conflicts -f -`
  (server-side, so no last-applied annotation holds the credential).
  It never prints the token or the JSON. `scripts/customer/create-pull-secret.test.sh` proves, with stub `kubectl` and
  `curl`, that the token appears on no argv, in no stdout and in no stderr.
- **DD6 The helper ships outside the chart.** `scripts/check-chart-package.sh` allows only chart files in the
  tarball. The helper and `docs/customer-install.md` are delivered to customers as an "install kit" (two files,
  out-of-band) and live in the repository under `scripts/customer/` and `docs/`.
- **DD7 Verification still works for customers.** Cosign signatures and attestations are stored in the same private
  registry (ADR 0009 DD5), so `cosign verify` works after `docker login ghcr.io` or `cosign login ghcr.io` with the
  same token. Nobody can verify anonymously; that is the cost of private packages.
- **DD8 Where the customer-to-GitHub-user mapping lives.** Outside this repository (see
  `docs/customer-access-runbook.md`); the repository never holds customer identities.

## Alternatives rejected

- **Public packages (ADR 0009 Option C).** Ruled out by the product constraint that the packages stay private.
- **An alternate registry with per-customer robot accounts.** New infrastructure to run and secure, and a long-lived
  push secret in CI, against ADR 0009 DD1 (only the ephemeral `GITHUB_TOKEN` pushes).
- **A machine user per customer.** GitHub's terms limit free machine accounts per person, and it adds an account
  inventory to manage for no security gain over (a).
- **Moving the packages to a GitHub organization first.** Would allow finer team-based access, but is a repository
  migration unrelated to this phase; revisit when the customer count makes per-user grants tedious.

## Consequences

- A leaked customer token is limited to `read:packages` of that customer; revoking the grant (or the customer deleting
  the token) ends it.
- When a customer's token expires, running pods keep running; a reschedule onto a node without the image cached fails
  with `ImagePullBackOff` until the secret is refreshed.
- GitOps (Argo CD, Flux) needs its own registry credential for the OCI chart plus `network.apiServer.cidrs`
  (ADR 0012); the install doc says so.
- The air-gapped route (offline bundle, plan phase P4) is deferred.
- Human checkpoint: the real-GHCR proof (anonymous pull denied, granted user pulls, pod Available) is a maintainer
  console action recorded in `progress.md`; the repository's kind lane proves the same flow against a local
  authenticated registry (`scripts/check-private-registry-kind.sh`).
