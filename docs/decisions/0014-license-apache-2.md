# 0014 — Licence: Apache-2.0

Status: superseded by [ADR 0018](0018-beta-evaluation-license.md), 2026-11-20 (accepted 2026-10-09).

## Context

Orbital had no `LICENSE`. ADR 0009 listed the licence of the ported code as the blocker for any public
image or repository. 32 files in `packages/core` carry a `Ported from shield@5186f76` (18 files) or
`ai-craft@991d840` (14 files) header. Both source repositories were written by the same author as
Orbital (all human commits are by the owner; the rest are dependabot and github-actions), and the owner
confirmed the code is theirs alone. `shield` declared `UNLICENSED` and `ai-craft` declared nothing, so
neither blocked relicensing by its owner. The two runtime dependencies `@ai-craft/agent-llm` and
`@ai-craft/agent-observer` are already published under MIT.

## Decision

Orbital is licensed under the Apache License 2.0.

- `LICENSE` (verbatim Apache-2.0 text) and `NOTICE` at the repository root.
- `"license": "Apache-2.0"` in the root and all eight `packages/*/package.json` (they stay `private`).
- `artifacthub.io/license: Apache-2.0` annotation in `charts/orbital/Chart.yaml`.
- `// SPDX-License-Identifier: Apache-2.0` as the first line of the 32 ported files; their
  `Ported from <repo>@<sha>:<path>` line stays as provenance.

## Alternatives rejected

- **MIT:** no explicit patent grant; Apache-2.0 is the norm for Kubernetes tooling.
- **BUSL / AGPL:** would stop a cloud vendor reselling Orbital, but deters adopters, against the
  plug-and-play goal.

## Consequences

- Unblocks option A or C of ADR 0009 (public repo, or public image and chart).
- Residual checks before going public: no third-party or employer-owned code in the ported files
  (owner states none), and a history secret scan (ADR 0009).
- The `shield` and `ai-craft` repositories keep their own licence state; only the copies in Orbital are
  Apache-2.0. Add a licence there too if they ever go public.
