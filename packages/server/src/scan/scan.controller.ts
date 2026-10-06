import { BadGatewayException, BadRequestException, Body, Controller, Get, HttpCode, HttpException, Inject, Post } from '@nestjs/common';

export const ORCHESTRATOR_CLIENT = Symbol('ORCHESTRATOR_CLIENT');

export interface OrchestratorReply {
  status: number;
  body: unknown;
}

/** The orchestrator container shares this pod, so its internal listener is reached over
 *  localhost. It is never exposed outside the pod. */
export interface OrchestratorClient {
  get(): Promise<OrchestratorReply>;
  post(body: { orbits?: string[] }): Promise<OrchestratorReply>;
}

export function createOrchestratorClient(
  port: number = Number(process.env.ORBITAL_ORCHESTRATOR_INTERNAL_PORT ?? 9091),
): OrchestratorClient {
  const url = `http://127.0.0.1:${port}/internal/scan`;
  const reply = async (res: Response): Promise<OrchestratorReply> => ({ status: res.status, body: await res.json() });
  return {
    get: async () => reply(await fetch(url)),
    post: async (body) =>
      reply(await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })),
  };
}

/** The orbits a scan may target. Anything else is refused here, before the orchestrator sees it. */
const ORBITS = new Set(['workloads', 'network', 'identity', 'posture']);

/** On-demand scans ("Scan all", "Scan this area"). Starting one spends model money, so it is a
 *  POST: it needs the X-Orbital-Auth header the edge adds after login (MutationAuthGuard), and the
 *  orchestrator enforces one-at-a-time, a cooldown and the daily spend cap. */
@Controller('api/scan')
export class ScanController {
  constructor(@Inject(ORCHESTRATOR_CLIENT) private readonly orchestrator: OrchestratorClient) {}

  @Get()
  async status() {
    try {
      const r = await this.orchestrator.get();
      if (r.status !== 200) throw new BadGatewayException({ error: 'orchestrator-unavailable' });
      return r.body;
    } catch (err) {
      throw this.asGatewayError(err);
    }
  }

  @Post()
  @HttpCode(202) // accepted: the scan runs in the background and takes minutes
  async start(@Body() body: { orbits?: unknown }) {
    let orbits: string[] | undefined;
    if (body?.orbits !== undefined) {
      const list = body.orbits;
      if (!Array.isArray(list) || list.length > 4 || !list.every((o) => typeof o === 'string' && ORBITS.has(o.toLowerCase()))) {
        throw new BadRequestException({ error: 'invalid_orbits', allowed: [...ORBITS] });
      }
      orbits = [...new Set(list.map((o: string) => o.toLowerCase()))];
    }
    try {
      const r = await this.orchestrator.post(orbits ? { orbits } : {});
      // 202 started; 400/409/429 are the orchestrator's own refusals, with a message meant for people.
      if (r.status === 202) return r.body;
      if ([400, 409, 429].includes(r.status)) throw new HttpException(r.body as Record<string, unknown>, r.status);
      throw new BadGatewayException({ error: 'orchestrator-unavailable' });
    } catch (err) {
      throw this.asGatewayError(err);
    }
  }

  private asGatewayError(err: unknown): HttpException {
    if (err instanceof HttpException) return err;
    // The message can carry an address; operators get it in the log only.
    console.error('[scan] orchestrator unreachable:', err instanceof Error ? err.message : err);
    return new BadGatewayException({ error: 'orchestrator-unreachable' });
  }
}
