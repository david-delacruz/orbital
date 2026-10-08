import { BadRequestException, Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ClusterIdSchema, clusterOf } from '@orbital/core';
import { VerdictStoreService } from '../verdict-store.service.js';

@Controller('api/verdicts')
export class VerdictsController {
  constructor(private readonly store: VerdictStoreService) {}

  /** `?cluster=<id>` filters by the cluster a verdict is stamped with (absent = `local`). No filter lists all. */
  @Get()
  list(@Query('cluster') cluster?: string) {
    const all = this.store.list();
    if (cluster === undefined) return all;
    if (!ClusterIdSchema.safeParse(cluster).success) throw new BadRequestException({ error: 'invalid_cluster' });
    return all.filter((v) => clusterOf(v) === cluster);
  }

  @Get(':id')
  getOne(@Param('id') id: string) {
    const verdict = this.store.getById(id);
    if (!verdict) throw new NotFoundException(`verdict "${id}" not found`);
    return verdict;
  }
}
