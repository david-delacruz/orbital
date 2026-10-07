import { BadRequestException, BadGatewayException, Controller, Get, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { VerdictStoreService } from '../verdict-store.service.js';
import { NamespaceOutOfScopeError, type ClusterReader, type Inventory, type LiveObservation } from './cluster-reader.js';
import type { ResolvedScope } from './scope-resolver.js';

export const CLUSTER_READER = Symbol('CLUSTER_READER');

/** A verdict carries a handful of evidence items; a larger number is not a real verdict. */
const MAX_EVIDENCE_CHECKS = 10;

export interface LiveCheck extends LiveObservation {
  evidenceId: string;
  source: string;
}

export interface LiveCheckResponse {
  verdictId: string;
  checkedAt: string;
  results: LiveCheck[];
}

/** Read-only, deterministic endpoints backed by live cluster reads (docs/decisions/0007). No
 *  model is involved, so nothing in the cluster's text can steer what gets read. */
const MAX_SCOPE_NAMESPACES = 500;

@Controller('api')
export class ClusterController {
  constructor(
    private readonly store: VerdictStoreService,
    @Inject(CLUSTER_READER) private readonly reader: ClusterReader,
  ) {}

  @Get('resources')
  async resources(@Query('namespace') namespace?: string): Promise<Inventory> {
    try {
      return await this.reader.inventory(namespace || undefined);
    } catch (err) {
      if (err instanceof NamespaceOutOfScopeError) throw new BadRequestException({ error: 'namespace-out-of-scope' });
      console.error('[cluster] inventory failed:', err instanceof Error ? err.message : err);
      throw new BadGatewayException({ error: 'cluster-unavailable' });
    }
  }

  /** What Orbital watches: the mode and the namespaces resolved now (cached for 60 s). */
  @Get('scope')
  async scope(): Promise<ResolvedScope & { truncated?: true; total?: number }> {
    try {
      const resolved = await this.reader.scope();
      // The list can be as long as the cluster (every non-system namespace in "all" mode): the control room's
      // selector gets the first MAX_SCOPE_NAMESPACES and is told how many there are. Scope enforcement
      // (inScope) still uses the full list server-side.
      if (resolved.namespaces.length <= MAX_SCOPE_NAMESPACES) return resolved;
      return { ...resolved, namespaces: resolved.namespaces.slice(0, MAX_SCOPE_NAMESPACES), truncated: true, total: resolved.namespaces.length };
    } catch (err) {
      console.error('[cluster] scope failed:', err instanceof Error ? err.message : err);
      throw new BadGatewayException({ error: 'cluster-unavailable' });
    }
  }

  @Get('verdicts/:id/live')
  async live(@Param('id') id: string): Promise<LiveCheckResponse> {
    const verdict = this.store.getById(id);
    if (!verdict) throw new NotFoundException(`verdict "${id}" not found`);
    const results = await Promise.all(
      verdict.evidence.slice(0, MAX_EVIDENCE_CHECKS).map(async (e) => ({
        evidenceId: e.id,
        source: e.source,
        ...(await this.reader.observe(e.rawEventRef, e.rawFields)),
      })),
    );
    return { verdictId: verdict.id, checkedAt: new Date().toISOString(), results };
  }
}
