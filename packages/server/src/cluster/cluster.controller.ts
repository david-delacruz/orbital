import { BadRequestException, BadGatewayException, Controller, GatewayTimeoutException, Get, Inject, NotFoundException, Optional, Param, Query } from '@nestjs/common';
import { clusterOf, LOCAL_CLUSTER_ID } from '@orbital/core';
import { VerdictStoreService } from '../verdict-store.service.js';
import { NamespaceOutOfScopeError, REMOTE_TIMEOUT_MESSAGE, RemoteReadTimeoutError, type ClusterReader, type Inventory, type LiveObservation } from './cluster-reader.js';
import type { ResolvedScope } from './scope-resolver.js';
import { CLUSTER_REGISTRY, UnknownClusterError, type ClusterReaderRegistry } from './cluster-reader-registry.js';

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
    /** Per-cluster readers (ADR 0013). Absent in a single-cluster setup: only `reader` exists then. */
    @Optional() @Inject(CLUSTER_REGISTRY) private readonly registry?: ClusterReaderRegistry,
  ) {}

  /** `local` or no id = the reader the server always had; a remote id = that cluster's reader, pinned to its
   *  configured namespaces. An id nobody configured is a 404 before any API call. */
  private readerFor(cluster: string | undefined): ClusterReader {
    if (cluster === undefined || cluster === LOCAL_CLUSTER_ID) return this.reader;
    try {
      if (!this.registry) throw new UnknownClusterError();
      return this.registry.reader(cluster);
    } catch (err) {
      if (err instanceof UnknownClusterError) throw new NotFoundException({ error: 'unknown-cluster' });
      throw err;
    }
  }

  @Get('resources')
  async resources(@Query('namespace') namespace?: string, @Query('cluster') cluster?: string): Promise<Inventory & { cluster?: string }> {
    const reader = this.readerFor(cluster || undefined);
    const remote = cluster !== undefined && cluster !== '' && cluster !== LOCAL_CLUSTER_ID;
    try {
      const inventory = await reader.inventory(namespace || undefined);
      return remote ? { ...inventory, cluster } : inventory;
    } catch (err) {
      if (err instanceof NamespaceOutOfScopeError) throw new BadRequestException({ error: 'namespace-out-of-scope' });
      if (err instanceof RemoteReadTimeoutError) {
        console.error(`[cluster] ${cluster} inventory timed out`);
        throw new GatewayTimeoutException({ error: 'cluster-timeout', message: REMOTE_TIMEOUT_MESSAGE });
      }
      // A remote error can carry the remote address: it is not logged, only the cluster id is.
      if (remote) console.error(`[cluster] ${cluster} inventory failed`);
      else console.error('[cluster] inventory failed:', err instanceof Error ? err.message : err);
      throw new BadGatewayException({ error: 'cluster-unavailable' });
    }
  }

  /** What Orbital watches: the mode and the namespaces resolved now (cached for 60 s). */
  @Get('scope')
  async scope(@Query('cluster') cluster?: string): Promise<ResolvedScope & { truncated?: true; total?: number }> {
    const reader = this.readerFor(cluster || undefined);
    try {
      const resolved = await reader.scope();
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
    // The verdict's own cluster decides which API is read, and the reader only follows refs inside that cluster's
    // watched namespaces. A cluster that is no longer configured is answered "unsupported" without any read.
    let reader: ClusterReader | undefined;
    try {
      reader = this.readerFor(clusterOf(verdict));
    } catch (err) {
      if (!(err instanceof NotFoundException)) throw err;
    }
    const results = await Promise.all(
      verdict.evidence.slice(0, MAX_EVIDENCE_CHECKS).map(async (e) => ({
        evidenceId: e.id,
        source: e.source,
        ...(reader
          ? await reader.observe(e.rawEventRef, e.rawFields)
          : { ref: e.rawEventRef, state: 'unsupported' as const, facts: [], drift: [] }),
      })),
    );
    return { verdictId: verdict.id, checkedAt: new Date().toISOString(), results };
  }
}
