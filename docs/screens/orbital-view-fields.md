# Orbital-view screen — field inventory

Extracted from the approved "Orbital — Screens" design canvas (Claude Design artifact `cf4b6c39-f781-4b3e-a070-001124199d25`, artboard `Main.dc.html`). This is the source of truth for Phase 4's `/api/verdicts`, `/api/verdicts/:id`, and `/events` (SSE) payload shape and the orbits-as-satellites layout — `plan_v1.md`'s Phase 4 UI accept criterion checks against this file.

**Scope note:** the design shows 4 orbits in orbit (`Identity`, `Workloads`, `Network`, `Posture`) as the aspirational end-state. Only `Workloads` exists as a built orbit through Phase 3. Phase 4 renders the same layout/shape with 1 live orbit and 3 not-yet-built (rendered dim/absent, not fabricated) — this is an open design question, not something to resolve in this spec.

## Top bar (shell chrome, shown on every screen — not verdict/orbit data)

- Cluster identity, e.g. `prod-eu-west · AKS · 24 nodes · 312 pods` — a cluster picker
- Shield-active status dot + orbit count, e.g. "Shield active · 4 orbits on watch"
- 24h aggregate counters: `events` (e.g. `1.2M`), `investigated` (e.g. `38`), `verdicts` (e.g. `3`)

## Orbital view (center panel)

- View-mode toggle: `Live | Last 24h | Week` (single-select)
- **Core** — the cluster/infrastructure being watched. Label text: cluster name (`prod-eu-west`) + namespace list (`namespaces: prod · payments · data`). A single highlighted cell within the core grid represents the subject under investigation (the pod/asset the active verdict concerns) — needs a stable id to correlate against the affected asset, not just visual position.
- **Orbit nodes** — one per orbit, positioned on a ring around the core, each:
  - `orbitName` — e.g. `Identity`, `Workloads`, `Network`, `Posture`
  - `icon` — orbit-type glyph (fixed per orbit name, not stored data)
  - `status` — derived from whether the orbit has an open finding: has-finding (amber/orange ring) vs. clear (green ring)
  - `findingSummary` — one-line, e.g. "1 finding · unusual exec", "no drift · CIS 94%" — shown directly on the node, not just on click
- **Correlation lines** — dashed lines drawn from the core's highlighted subject cell to every orbit node currently reporting a finding on that same subject. Derived from `Verdict.timeline[].orbit` for the verdict currently in focus — not separately stored.
- **Orchestrator node** — bottom-left badge: `correlating N findings · M investigation(s)` — a live status string, not historical data (compare to `Verdict.investigationTrace` which IS historical).
- **Router legend** (bottom-left, small text): `local triage <count> dismissed`, `escalated to LLM <count>`, `24h cost <amount>` — aggregate SLM/LLM routing stats, distinct per-verdict from `Verdict.investigationTrace.costEur`.

## Verdicts panel (right rail)

- Panel header: counts by severity, e.g. `1 high`, `2 medium` (derived: count of open verdicts grouped by `severity`)
- List of verdict cards, ordered newest first. Two render states for the same underlying `Verdict` fields:
  - **Expanded** (top/focused verdict only) shows: `severity` dot + `severity`/`confidence` (e.g. "HIGH · confidence 0.86"), `issuedAt` (relative, e.g. "6 min ago"), `title`, then a condensed `timeline` (time + orbit + one-line summary only — full `detail`/`evidenceRef` live on the verdict-detail screen), a condensed `checkedAndRuledOut` (rendered as a single paragraph here, itemized on verdict-detail), and `recommendation.action` + `recommendation.blastRadius` (condensed to 1-2 sentences here). Two actions: "View N evidence items" (links to verdict-detail) and "Mark reviewed" (writes `Verdict.status`).
  - **Collapsed** (all other verdicts in the list) shows only: `severity` dot, `title`, `orbit` (single primary orbit, not the full list), `severity` label, `issuedAt` (relative).
- **Weekly report** card (bottom of panel, one per week not per verdict): `verdictCount`, `criticalCount`, `postureDelta` (e.g. "+3%") — this is an aggregate report entity, not a `Verdict` field; out of scope for the `Verdict` schema, in scope for Phase 4 if a weekly-report endpoint is built (otherwise defer).

## Not part of any stored schema (page chrome / animation)

The spinning-ring decoration, side-nav icons, and top-bar action icons are visual chrome with no backing data.
