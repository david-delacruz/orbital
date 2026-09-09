# Verdict-detail screen — field inventory

Extracted from the approved "Orbital — Screens" design canvas (Claude Design artifact `cf4b6c39-f781-4b3e-a070-001124199d25`, artboard `Verdict.dc.html`). This is the source of truth for the Phase 1 `Verdict` schema's field set and field order — `plan_v1.md`'s Phase 1 accept criterion "the verdict-detail screen's fields are all present in the schema" checks against this file.

## Header

- `id` — e.g. `VRD-0142`
- `severity` — e.g. `HIGH` (enum, rendered as a badge)
- `confidence` — e.g. `0.86` (0–1), plus a `confidenceRationale` string (screen: "WHY CONFIDENCE 0.86" — "Three independent orbits agree and the sequence matches a known pattern. Held back from 0.9+ because the destination domain has no external reputation yet and the user has not been contacted.")
- `status` — e.g. `Open` (enum)
- `issuedAt` — timestamp (screen shows both absolute `14:06` and a relative "6 min ago" — relative is a render-time derivation, not a stored field)
- `orbitsInvolved` — count, e.g. `3` (derivable from distinct orbits in `timeline`, but shown directly on the header)
- `title` — one-line summary, e.g. "Possible compromise of pod `payments-api-7d9f` in `prod`"
- `whatHappened` — paragraph narrative

## Timeline

Ordered list of entries, each:
- `time` — e.g. `14:02`
- `orbit` — one of `Identity | Workloads | Network | Posture | Orchestrator`
- `summary` — one-line, e.g. "Interactive `exec` into the pod by `jsmith@…`"
- `detail` — supporting sentence, e.g. "First exec by this user in `prod` in 90 days. Previous 14 execs were all in `staging`."
- `evidenceRef` — id of the linked evidence item (e.g. `E1`), plus its source label (e.g. "Kubernetes audit log") — every timeline entry links to at least one evidence item; the final entry (orchestrator correlating) may have no evidence link

## Evidence

List of raw-event items, each:
- `id` — e.g. `E1`
- `source` — e.g. `Kubernetes audit log`, `Tetragon process_exec`, `Hubble flow + DNS`
- `timestamp` — e.g. `14:02:11`
- `rawFields` — source-specific key/value payload (shown as preformatted text; shape varies per source — schema should keep this as a structured record, not source-typed)
- a link/reference to the original raw event ("Open raw event")

## Checked and ruled out

List of items, each:
- `claim` — e.g. "Image signature verified."
- `reason` — e.g. "Cosign signature valid; digest matches this morning's deployment `payments-api-7d9f`."
- `reassuring` — boolean (screen renders a green check for reassuring, an amber warning icon for inconclusive — e.g. "Domain not on threat lists" is marked inconclusive because "the absence is not reassuring")

## Recommendation

- `action` — free text describing the recommended remediation, e.g. "Isolate the pod with an egress `NetworkPolicy`, capture its filesystem for forensics, then delete it and let the Deployment replace it. Rotate the `payments-api` service account token and ask `jsmith@…` to confirm the session."
- `suggestedManifests` — attached manifests (screen only says "Suggested manifests are attached to the report" — no manifest content shown on this screen, but the field must exist to attach them)
- `blastRadius` — free text, e.g. "This pod only. Service account can read `ConfigMaps` in `prod`, no Secrets. Two sibling replicas unaffected."
- note: Orbital never applies a recommendation itself ("Orbital does not act on its own") — not a data field, a product-behavior note

## Affected asset

Key/value record, keys observed: `pod`, `namespace`, `node`, `image`, `service acct` (→ `serviceAccount`), `owner`

## Investigation trace

- `durationSeconds` — e.g. `41`
- `costEur` — e.g. `0.31`
- `steps` — ordered list, each: `tier` (`SLM | LLM`), `actor` (e.g. "Identity", "Workloads", "Network", "Orchestrator" — absent on the first SLM triage step), `description`
- a link to the full trace/tool calls (out of scope for the schema — a UI affordance, not stored verdict data)

## Related

List of related-verdict summaries, each:
- `severityDot` — color/severity indicator
- `title`
- `id` — e.g. `VRD-0141`
- `orbit`
- `timeAgo` (derived, not stored — store the related verdict's own `issuedAt`)
- `relation` — free text reason for the relation, e.g. "same user"

## Not part of the Verdict schema (shell chrome, shown on every screen)

Cluster identity (`prod-eu-west`, node/pod counts), Shield-active status, 24h aggregate counters (`1.2M events`, `38 investigated`, `3 verdicts`), and the header action buttons (Mark reviewed / Export report / Share) are page chrome, not verdict fields.
