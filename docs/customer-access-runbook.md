# Customer access runbook (maintainer)

How a customer gets, keeps and loses the ability to pull the private Orbital image and chart (ADR 0016). The
mechanism is a per-user **Read** grant on two GHCR packages; the customer holds a classic `read:packages` token of
their own.

## One-time setup (both packages)

For each of `orbital` and `charts/orbital` (github.com, Packages, the package, Package settings):

1. Turn **off** "Inherit access from source repository" so the package's own access list is the only source of read
   access. Confirm the list shows only the people and teams you intend.
2. Visibility stays **Private**. Never "Change visibility" for the commercial channel.

## Where the customer-to-user mapping lives

Keep one record per customer (customer, GitHub user, date granted, token expiry the customer reported, contact) in
your own customer records (CRM or a private vault), not in this repository. The repository never commits customer
identities, user names or tokens.

## Grant

1. Send the customer `LICENSE` (the Orbital Beta Evaluation License, ADR 0018) and get their written acceptance (an
   email reply naming the organization is enough). Keep it with the grant record. Get the customer's GitHub user name.
2. For **both** packages: Package settings, Manage access, Add teams or people, enter the user, role **Read**.
3. Verify the grant (below).
4. Send the install kit: `docs/customer-install.md`, `docs/install-argocd.md`, `scripts/customer/orbital-bootstrap.sh`,
   `scripts/customer/create-pull-secret.sh` and `scripts/customer/orbital-samples.yaml` (all three in one folder), and
   `LICENSE`, out-of-band
   (a message or file share to the customer, not committed anywhere public). Never ask for the customer's token.

## Verify

- Both package settings pages list the user with role Read (not Write or Admin).
- The user appears on `orbital` **and** `charts/orbital`: a grant on one only gives `helm pull` but a failing image
  pull, or the reverse.
- With the customer's agreement, ask for the outcome of `helm show values oci://ghcr.io/david-delacruz/charts/orbital
  --version X.Y.Z` (success or `denied`), never the token.

## Revoke and offboard

1. For **both** packages: Manage access, remove the user.
2. Tell the customer to delete their token (it can then read nothing of ours, and the grant is gone either way).
3. Their running pods keep running; a reschedule on a node without the image fails with `ImagePullBackOff`. That is
   the intended end state. If the contract requires removal from the cluster, that is the customer's action.
4. Mark the record closed in your customer records.

## Incidents

- A customer reports a leaked token: remove the grant now (revoke above), have them delete the token in GitHub,
  re-grant after they create a new one.
- A user name changed or an account was deleted: remove the old entry, grant the new user, update the record.
- Unexpected users on the access list: remove them and review package settings for inherited access.

## Release-side checks (unchanged)

The release workflow publishes with the ephemeral `GITHUB_TOKEN` only (`docs/releasing.md`). No customer credential is
ever added to repository secrets.
