import { BadGatewayException, Controller, Get, Inject, NotFoundException, Param } from '@nestjs/common';
import { VerdictStoreService } from '../verdict-store.service.js';
import type { ClusterReader, Inventory, LiveObservation } from './cluster-reader.js';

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
@Controller('api')
export class ClusterController {
  constructor(
    private readonly store: VerdictStoreService,
    @Inject(CLUSTER_READER) private readonly reader: ClusterReader,
  ) {}

  @Get('resources')
  async resources(): Promise<Inventory> {
    try {
      return await this.reader.inventory();
    } catch (err) {
      console.error('[cluster] inventory failed:', err instanceof Error ? err.message : err);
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
