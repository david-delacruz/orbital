import { Controller, Get, Optional, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AUTH_LOCAL, readAuthConfigFromEnv } from '../auth/read-auth.js';
import { ClustersService } from '../cluster/clusters.service.js';
import { VerdictStoreService } from '../verdict-store.service.js';
import { ApiServerCheckService } from './api-server-check.service.js';

/** Liveness/readiness target for the Deployment's httpGet probes (P4.9 REM-FIX) — always 200
 *  once Nest's router is serving (`server` itself has no dependency-availability question:
 *  VerdictStoreService maintains an always-on in-memory cache, populated by an `onModuleInit`
 *  poll plus a recurring `setInterval` background poll against the evidence log -- this
 *  endpoint always reads that already-warm cache, never the file itself). `orchestrator`/
 *  `evidenceLog`
 *  are DATA fields for an operator/the UI's degraded banner, not a readiness gate -- a stale
 *  orchestrator must not flip the whole pod's readiness (it shares this pod with `server` per
 *  Durable Decision 3, and `server` itself is fine even when `orchestrator` is stuck; see the
 *  Phase 4 plan's Drawbacks re: same-pod coupling).
 *
 *  REM-FIX CRITICAL/MEDIUM (post-close holistic recheck, findings 2 + 7): previously returned
 *  an unconditional { status: 'ok' } with zero dependency on orchestrator health or evidence-
 *  log corruption -- the UI showed the same "all clear" whether the pipeline was healthy or
 *  had been dead for hours, and getSkippedEntryCount()/getLastSkipAt() (built specifically for
 *  this) were never wired to anything. */
@Controller('health')
export class HealthController {
  constructor(
    private readonly store: VerdictStoreService,
    private readonly apiServer: ApiServerCheckService,
    @Optional() private readonly clusters?: ClustersService,
  ) {}

  @Get()
  check(@Res({ passthrough: true }) res?: Response) {
    // Read auth on (ADR 0015): kubelet probes carry no credentials, so /health stays 200, but an unauthenticated caller
    // gets only the liveness answer. ReadAuthMiddleware stamps res.locals for authenticated requests.
    if (readAuthConfigFromEnv(process.env).enabled && !res?.locals?.[AUTH_LOCAL]) return { status: 'ok' as const };
    const orchestratorHealth = this.store.getOrchestratorHealth();
    // REM-FIX MEDIUM (recheck of 44fcdb5, finding 5): surface
    // VerdictStoreService.getChainIntegrity() (JsonlAuditStore.verifyChain(), previously never
    // called by anything) alongside the pre-existing skip-count signal -- null until the first
    // periodic chain check has run.
    const chainIntegrity = this.store.getChainIntegrity();
    return {
      status: 'ok' as const,
      orchestrator: {
        degraded: orchestratorHealth.degraded,
        lastEntryAt: orchestratorHealth.lastEntryAt,
        msSinceLastEntry: orchestratorHealth.msSinceLastEntry,
        investigations: orchestratorHealth.investigations,
      },
      setup: orchestratorHealth.setup ?? null,
      // In-pod reachability of the Kubernetes API (ADR 0012 D3). Never changes the HTTP status of /health.
      apiServer: this.apiServer.status(),
      // Only when remote clusters exist, so a single-cluster response is byte-for-byte what it was. A remote
      // outage is data here, never a reason to change the status or the HTTP code (ADR 0013 D17).
      ...(this.clusters?.hasRemote() ? { clusters: this.clusters.health() } : {}),
      // A clusters file that was rejected: no remote cluster is observed, which must not look like "none configured".
      ...(this.clusters?.configError?.() ? { clusterConfigError: this.clusters.configError() } : {}),
      evidenceLog: {
        skippedEntryCount: this.store.getSkippedEntryCount(),
        lastSkipAt: this.store.getLastSkipAt(),
        chainValid: chainIntegrity?.valid ?? null,
        chainCorruptionDetected: chainIntegrity?.corruptionDetected ?? null,
        chainCheckedAt: chainIntegrity?.checkedAt ?? null,
      },
    };
  }
}
