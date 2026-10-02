# TODO: open items (OVH k3s migration + Orbital follow-ups)

Status as of 2026-10-02: P0-P4 done and verified. Orbital runs on the OVH k3s node as image `fdc950e42f30-fix3`.
Plan: `docs/plans/2026-09-30-migration-plan-ovh-k3s-architect-plan.md` (untracked, not committed).

## Orbital code / chart

- [ ] Unknown model `claude-sonnet-5` in `@ai-craft/agent-llm` cost profiles falls back to Sonnet rates, so costs may be underestimated. Fix belongs in `../ai-craft` (this repo must not modify it): open a task there.
- [ ] `JsonlAuditStore` warns `hmacKey not set`. Set `SHIELD_AUDIT_HMAC_KEY` (from a Secret, never a file) so a file-write attacker cannot forge the chain.
- [ ] Re-check verdict quality after the demo-target failure events expire (~1h). Three of the first four fix3 verdicts described the demo-target as unhealthy from old events only. If it persists, tell the triage prompt to separate current state from historical events.
- [ ] Several spec titles still say "schema-valid non-triggering verdict" but now assert `null`. Reword them.
- [ ] `scripts/build-import.sh` builds only from a committed ref. Decide whether to add a working-tree mode (the manual tar-over-ssh method was used for fix2/fix3).
- [ ] Evidence log: the pre-PVC log (30 entries incl. the P4 incident verdict) is not on the new volume. A copy exists only in the session scratchpad. Decide whether to keep it.

## Migration plan (each step has its own gates; none starts without an explicit go)

- [ ] P5 ecommerce-shield (from clasp-prod): needs the literal `CONFIRM G-<ID>` gates (plan line 968).
- [ ] P6 staging-store (from clasp-prod), plan line 1121.
- [ ] P7 clasp-prod decommission checklist (the user deletes the server), line 1173.
- [ ] P8 shield and harnesslens (fresh deployments), line 1194.
- [ ] P9 finance-app (from clasp-worker), line 1235.
- [ ] P10 pulse (from clasp-worker), line 1325.
- [ ] P11 aicraft-wiki (Dockerfiles first), line 1420.
- [ ] P12 final acceptance, line 1627. 11 literal `CONFIRM G-<ID>` gates in total across the plan.
- [ ] Soak: 7 days before decommissioning anything on the old boxes.
- [ ] Orbital memory-budget decision (deferred).

## Measurements, baselines and docs outstanding from earlier phases

- [ ] Old-box measurements and baselines B1-B7.
- [ ] valheim-guard script and its baselines; worker M-W* measurements. Valheim and clasp-worker must not be touched.
- [ ] README, ADR 0007, SQL scripts, `baseline/worker-actions.log`.
- [ ] Items I3 (DNS control details), I5, I6, I8, I10, I11.
- [ ] Mark the P3 and B1 workflow artifacts complete (`.craftflow/state/workflows/`).

## DNS / access

- [ ] Decide: Cloudflare API token for DNS automation, or keep manual flips (unanswered). Only the user performs DNS switches.
- [ ] GoDaddy-hosted domains: handle by hand when each app is reached.
- [ ] Tailscale login on the Mac still fails; an SSH tunnel (`orbital_tunnel()` in `k8s-apps/scripts/env.sh`) is used instead.
- [ ] OVH-side tasks the user said they would handle themselves.

## Config defaults already decided (for reference)

- Orbital: `scheduleIntervalMs: 900000`, `maxUsdPerRun: 0.25`. Nightly wiki inbox job stays on API billing.
- harnesslens: `TURNSTILE_BYPASS=true`, `EMAIL_SENDER_MODE=noop`, Slack off.
- `.env` files are read over SSH into `k8s-apps/secrets/` (mode 600); never pasted in chat or committed.
- Orbital upgrades must go through `k8s-apps/orbital/upgrade.sh` (a plain `helm upgrade` blanks `orbital-model-keys`).
