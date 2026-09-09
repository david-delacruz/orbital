import { Controller, Get } from '@nestjs/common';

/** Minimal liveness/readiness target for the Deployment's httpGet probes (P4.9 REM-FIX) —
 *  200 once Nest's router is serving, no dependency checks (VerdictStoreService reads a
 *  local file lazily per-request, so there's nothing further to probe at startup). */
@Controller('health')
export class HealthController {
  @Get()
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
