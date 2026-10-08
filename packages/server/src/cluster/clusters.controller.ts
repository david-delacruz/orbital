import { Controller, Get } from '@nestjs/common';
import { ClustersService, type ClusterSummary } from './clusters.service.js';

/** `GET /api/clusters`: every cluster the control room can show, with its health, investigation health and setup
 *  status (ADR 0013 D18). Read-only; never a 5xx because the orchestrator could not be asked. */
@Controller('api/clusters')
export class ClustersController {
  constructor(private readonly clusters: ClustersService) {}

  @Get()
  list(): Promise<ClusterSummary[]> {
    return this.clusters.summaries();
  }
}
