# 0018 — Licence: Orbital Beta Evaluation License (supersedes 0014)

Status: proposed, 2026-11-20. The licence text is a draft: it needs legal review, and the governing law and venue in
section 11 must be filled in, before it is sent to a tester.

## Context

ADR 0014 licensed Orbital under Apache-2.0 when the plan was a public, plug-and-play project. The direction has since
changed: Orbital is to be sold, self-hosted first, through licence keys and a paid enterprise tier, and the first beta
testers are outside organizations. Apache-2.0 would let any tester copy, modify, redistribute and resell what they
receive, and that grant cannot be withdrawn for a version once it has been delivered. Distribution is already private
(ADR 0016), but a private registry restricts who receives the code, not what they may do with it.

The owner is the sole author of Orbital and of the ported `shield` and `ai-craft` code (ADR 0014, Context), so they can
license later versions on other terms. The two runtime dependencies `@ai-craft/agent-llm` and
`@ai-craft/agent-observer` stay MIT; third-party dependencies keep their own licences.

## Decision

Versions after 0.6.0 are licensed under the Orbital Beta Evaluation License (`LICENSE`, SPDX
`LicenseRef-Orbital-Beta-Evaluation`): internal evaluation on the tester's own clusters during the beta; no
redistribution, hosting for others, modification, competing use or published benchmarks; confidentiality; no data
sent to the licensor; feedback licence; no warranty; liability capped; either party may end it at any time.

- `LICENSE` at the root, also shipped in the chart (`charts/orbital/LICENSE`, checked identical by
  `scripts/check-chart-package.sh`) and in the image (`/repo/LICENSE`, `/repo/NOTICE`).
- `"license": "SEE LICENSE IN LICENSE"` in the root and all eight `packages/*/package.json`.
- `artifacthub.io/license` and the image label `org.opencontainers.image.licenses` carry the SPDX `LicenseRef`.
- The 32 ported files' first line becomes `// SPDX-License-Identifier: LicenseRef-Orbital-Beta-Evaluation`; their
  `Ported from <repo>@<sha>:<path>` provenance line stays.
- Testers accept the licence in writing before access is granted (`docs/customer-access-runbook.md`, step 1).

## Alternatives rejected

- **Keep Apache-2.0:** gives every tester redistribution and resale rights that cannot be taken back.
- **Business Source License 1.1:** source-available with a change date to an open licence. A good fit for a later
  open-core release, but it requires choosing the additional use grant and change date now, before the commercial
  shape is settled. Nothing here prevents moving to it later.
- **A separate beta agreement on top of Apache-2.0:** contract terms that contradict the licence on the artifacts
  invite disputes about which one governs.

## Consequences

- Copies of 0.6.0 and earlier that someone already received remain Apache-2.0. Before the first tester gets access,
  release a new version (0.7.0) so that what they install carries this licence.
- A public repository or public image (ADR 0009, options A and C) is off the table while this licence is in force.
- The licence can later be relaxed (BSL, open core, Apache for parts) by the owner; tightening an open licence would
  not have been possible.
