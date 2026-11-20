import { BadGatewayException, BadRequestException, Body, Controller, Get, Header, HttpException, Inject, NotFoundException, Post } from '@nestjs/common';
import { FeedbackInputSchema, latestFeedback, type FeedbackEntry, type Verdict } from '@orbital/core';
import { VerdictStoreService } from '../verdict-store.service.js';
import { resolveOrchestratorPort } from '../scan/scan.controller.js';

export const FEEDBACK_CLIENT = Symbol('FEEDBACK_CLIENT');

export interface FeedbackReply {
  status: number;
  body: unknown;
}

/** The orchestrator container owns the writable volume, so ratings are stored there (ADR 0019); this pod-local client
 *  reaches its internal listener over localhost, like the scan client. */
export interface FeedbackClient {
  list(): Promise<FeedbackReply>;
  add(entry: { verdictId: string; rating: string; note?: string }): Promise<FeedbackReply>;
}

export function createFeedbackClient(port: number = resolveOrchestratorPort()): FeedbackClient {
  const url = `http://127.0.0.1:${port}/internal/feedback`;
  const reply = async (res: Response): Promise<FeedbackReply> => ({ status: res.status, body: await res.json() });
  return {
    list: async () => reply(await fetch(url)),
    add: async (entry) =>
      reply(await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(entry) })),
  };
}

/** The part of a verdict an export carries: enough for the maintainer to understand what was rated, without the full
 *  evidence (which the tester can attach themselves). */
export function verdictSummary(v: Verdict) {
  return {
    id: v.id,
    title: v.title,
    severity: v.severity,
    status: v.status,
    confidence: v.confidence,
    issuedAt: v.issuedAt,
    whatHappened: v.whatHappened,
    affectedAsset: v.affectedAsset,
    recommendation: v.recommendation,
    ...(v.cluster ? { cluster: v.cluster } : {}),
  };
}

/** Beta feedback on verdicts (ADR 0019). Rating is a POST, so it needs the same authentication as a scan
 *  (MutationAuthGuard); reading and exporting are GETs behind read auth when it is on. Nothing here sends data out of
 *  the cluster: the export is a file the tester downloads and sends on their own. */
@Controller('api/feedback')
export class FeedbackController {
  constructor(
    @Inject(FEEDBACK_CLIENT) private readonly client: FeedbackClient,
    private readonly store: VerdictStoreService,
  ) {}

  @Get()
  async list(): Promise<FeedbackEntry[]> {
    return latestFeedback(await this.all());
  }

  @Post()
  async add(@Body() body: unknown): Promise<FeedbackEntry> {
    const parsed = FeedbackInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException({ error: 'invalid_feedback' });
    if (!this.store.getById(parsed.data.verdictId)) throw new NotFoundException({ error: 'unknown_verdict' });
    try {
      const r = await this.client.add(parsed.data);
      if (r.status === 200) return r.body as FeedbackEntry;
      if (r.status === 400) throw new BadRequestException({ error: 'invalid_feedback' });
      throw new BadGatewayException({ error: 'feedback_not_saved' });
    } catch (err) {
      throw this.asGatewayError(err);
    }
  }

  /** A JSON file for the tester to send to the maintainer: every rating (history included) and a summary of each rated
   *  verdict that is still in the log. */
  @Get('export')
  @Header('content-disposition', 'attachment; filename="orbital-feedback.json"')
  async export() {
    const entries = await this.all();
    const rated = [...new Set(entries.map((e) => e.verdictId))];
    const verdicts = rated.flatMap((id) => {
      const v = this.store.getById(id);
      return v ? [verdictSummary(v)] : [];
    });
    return { kind: 'orbital-feedback-export', version: 1, exportedAt: new Date().toISOString(), feedback: entries, verdicts };
  }

  private async all(): Promise<FeedbackEntry[]> {
    try {
      const r = await this.client.list();
      if (r.status !== 200) throw new BadGatewayException({ error: 'orchestrator-unavailable' });
      const body = r.body as { all?: unknown };
      return Array.isArray(body.all) ? (body.all as FeedbackEntry[]) : [];
    } catch (err) {
      throw this.asGatewayError(err);
    }
  }

  private asGatewayError(err: unknown): HttpException {
    if (err instanceof HttpException) return err;
    console.error('[feedback] orchestrator unreachable:', err instanceof Error ? err.message : err);
    return new BadGatewayException({ error: 'orchestrator-unreachable' });
  }
}
