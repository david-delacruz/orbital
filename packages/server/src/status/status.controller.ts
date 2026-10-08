import { Controller, Get } from '@nestjs/common';
import { VerdictStoreService } from '../verdict-store.service.js';
import type { SetupStatus } from './setup-status.js';

/** Machine-readable twin of the control room's setup panel: the same data as `/health`'s `setup`
 *  field. Read-only; every string in it is a fixed sentence (see setup-copy.ts). */
@Controller('api/status')
export class StatusController {
  constructor(private readonly store: VerdictStoreService) {}

  @Get()
  get(): SetupStatus {
    return this.store.getOrchestratorHealth().setup!;
  }
}
