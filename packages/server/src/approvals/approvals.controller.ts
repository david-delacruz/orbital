import { Body, Controller, Get, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { RemediationEnabledGuard } from '../remediation/remediation-enabled.guard.js';
import { formatFetchError } from '../http-error.js';

/** 5s cap on the proxy call into `remediation-executor` -- mirrors apply.controller.ts's own
 *  proxy timeout (deliverToSlack()/deliverToWebhook()'s AbortSignal.timeout pattern). */
const REMEDIATION_PROXY_TIMEOUT_MS = 5_000;

interface RespondBody {
  token?: string;
  outcome?: string;
}

function remediationBaseUrl(): string {
  return process.env.ORBITAL_REMEDIATION_BASE_URL ?? '';
}

/** Escapes HTML special characters before interpolating request-supplied values (the approval
 *  id path segment, the token query param) into the static confirmation page markup. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The human-facing Slack/webhook confirmation surface (Durable Decision 5/10). A Slack message
 * links here with a real, bearer-capability `callbackToken` in the query string; this page never
 * resolves anything itself on GET -- it renders two real `<form method="POST">` buttons so a
 * human click (not a bare GET, which some link-preview crawlers pre-fetch) is what actually
 * resolves the approval, matching Durable Decision 5's "human clicks a real button" property.
 */
@Controller('api/approvals')
@UseGuards(RemediationEnabledGuard)
export class ApprovalsController {
  @Get(':id/confirm')
  confirm(@Param('id') id: string, @Query('token') token: string | undefined, @Res() res: Response): void {
    const safeId = escapeHtml(id);
    const safeToken = escapeHtml(token ?? '');
    const action = `/api/approvals/${safeId}/respond`;
    const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Orbital — approval required</title></head>
<body>
  <h1>Cluster remediation approval required</h1>
  <p>Approval ID: ${safeId}</p>
  <p>A remediation action is pending your approval.</p>
  <form method="POST" action="${action}">
    <input type="hidden" name="token" value="${safeToken}" />
    <input type="hidden" name="outcome" value="approve" />
    <button type="submit">Approve</button>
  </form>
  <form method="POST" action="${action}">
    <input type="hidden" name="token" value="${safeToken}" />
    <input type="hidden" name="outcome" value="reject" />
    <button type="submit">Reject</button>
  </form>
</body>
</html>`;
    res.status(200).type('html').send(html);
  }

  @Post(':id/respond')
  async respond(
    @Param('id') id: string,
    @Body() body: RespondBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    // REM-FIX HIGH (cycle 5): a rejected fetch() (DNS failure, ECONNREFUSED, timeout firing)
    // must not propagate uncaught to Nest's default exception filter, which would turn it into
    // a generic, undiagnosable 500 -- the browser needs to distinguish "remediation-executor is
    // unreachable" from "server has a bug".
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(`${remediationBaseUrl()}/approvals/${encodeURIComponent(id)}/respond`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ callbackToken: body.token, outcome: body.outcome, by: 'external-approver' }),
        signal: AbortSignal.timeout(REMEDIATION_PROXY_TIMEOUT_MS),
      });
    } catch (err) {
      res.status(502);
      return { error: 'remediation_executor_unreachable', detail: formatFetchError(err) };
    }
    const responseBody = await upstream.json();
    res.status(upstream.status);
    return responseBody;
  }
}
