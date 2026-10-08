import { BadRequestException, Body, ConflictException, Controller, NotFoundException, Param, Post, Res, UseGuards } from '@nestjs/common';
import { clusterOf, LOCAL_CLUSTER_ID, type Verdict } from '@orbital/core';
import type { Response } from 'express';
import { RemediationEnabledGuard } from '../remediation/remediation-enabled.guard.js';
import { VerdictStoreService } from '../verdict-store.service.js';
import { formatFetchError } from '../http-error.js';

/** 5s cap on the proxy call into `remediation-executor` -- this call only needs to enqueue the
 *  fire-and-forget approval flow (handleApplyRequest() returns immediately after starting it),
 *  not await its resolution. Mirrors deliverToSlack()/deliverToWebhook()'s AbortSignal.timeout
 *  pattern (packages/orchestrator/src/delivery/{slack,webhook}.ts). */
const REMEDIATION_PROXY_TIMEOUT_MS = 5_000;

interface ApplyRespondBody {
  approvalId?: string;
  outcome?: string;
  by?: string;
  confirmationCode?: string;
}

/** Second of three layers (ADR 0013 D14; the first is that stamping a remote verdict removes its action, the
 *  third the executor's own refusal): remediation acts on the cluster Orbital runs in only, so a verdict stamped
 *  with another cluster is refused here whatever it carries, before any other check or any proxying. */
function assertLocalVerdict(verdict: Verdict): void {
  if (clusterOf(verdict) !== LOCAL_CLUSTER_ID) {
    throw new ConflictException({ error: 'remote_cluster_verdict', message: 'Remediation is only available for the cluster Orbital runs in.' });
  }
}

function remediationBaseUrl(): string {
  return process.env.ORBITAL_REMEDIATION_BASE_URL ?? '';
}

/**
 * Proxies the UI's "Apply" click and its token-free approve/reject click into
 * `remediation-executor` -- `server` never talks to the cluster itself, it only relays into the
 * separate write-capable Pod (Durable Decisions 3/5/7). Both routes relay `remediation-executor`'s
 * response status/body verbatim -- no status translation, since the caller (the UI) needs the
 * real upstream status (202/400/403/404/409) to react correctly.
 */
@Controller('api/verdicts')
@UseGuards(RemediationEnabledGuard)
export class ApplyController {
  constructor(private readonly store: VerdictStoreService) {}

  @Post(':id/apply')
  async apply(@Param('id') id: string, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    const verdict = this.store.getById(id);
    if (!verdict) throw new NotFoundException(`verdict "${id}" not found`);
    assertLocalVerdict(verdict);
    if (!verdict.remediationAction) throw new BadRequestException('verdict has no remediationAction');

    // REM-FIX HIGH (cycle 5): a rejected fetch() (DNS failure, ECONNREFUSED, timeout firing)
    // must not propagate uncaught to Nest's default exception filter, which would turn it into
    // a generic, undiagnosable 500 -- the browser needs to distinguish "remediation-executor is
    // unreachable" from "server has a bug".
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(`${remediationBaseUrl()}/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ verdict }),
        signal: AbortSignal.timeout(REMEDIATION_PROXY_TIMEOUT_MS),
      });
    } catch (err) {
      res.status(502);
      return { error: 'remediation_executor_unreachable', detail: formatFetchError(err) };
    }
    const body = await upstream.json();
    res.status(upstream.status);
    return body;
  }

  @Post(':id/apply/respond')
  async respond(
    @Param('id') id: string,
    @Body() body: ApplyRespondBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const verdict = this.store.getById(id);
    if (!verdict) throw new NotFoundException(`verdict "${id}" not found`);
    assertLocalVerdict(verdict);
    if (!verdict.remediationAction) throw new BadRequestException('verdict has no remediationAction');
    if (body.outcome !== 'approve' && body.outcome !== 'reject') {
      throw new BadRequestException('outcome must be "approve" or "reject"');
    }
    if (typeof body.confirmationCode !== 'string' || body.confirmationCode.length === 0) {
      throw new BadRequestException('confirmationCode is required');
    }

    // Deliberately NEVER a callbackToken here -- this endpoint exists precisely so the browser
    // never needs one (token custody lives entirely inside remediation-executor).
    // REM-FIX HIGH (cycle 5): see the same guard's rationale in apply() above.
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(
        `${remediationBaseUrl()}/apply/${encodeURIComponent(body.approvalId ?? '')}/resolve`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ outcome: body.outcome, by: body.by, confirmationCode: body.confirmationCode }),
          signal: AbortSignal.timeout(REMEDIATION_PROXY_TIMEOUT_MS),
        },
      );
    } catch (err) {
      res.status(502);
      return { error: 'remediation_executor_unreachable', detail: formatFetchError(err) };
    }
    const responseBody = await upstream.json();
    res.status(upstream.status);
    return responseBody;
  }
}
