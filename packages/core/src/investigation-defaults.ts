/**
 * Default wall-clock timeout for a single investigation run before it is treated as timed-out
 * and an Inconclusive verdict is recorded (packages/orchestrator/src/run.ts). Exported from
 * @orbital/core -- both @orbital/core's dependents that need this value already exist in the
 * repo as its own workspace dependency (packages/orchestrator, packages/server), so this is the
 * single source of truth instead of a second hardcoded copy that could silently drift out of
 * sync (see packages/server/src/verdict-store.service.ts's `computeOrchestratorHealth()`, which
 * reconciles its staleness threshold against this same value).
 */
export const DEFAULT_INVESTIGATION_TIMEOUT_MS = 120_000;
