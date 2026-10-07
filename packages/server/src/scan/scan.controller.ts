import { BadGatewayException, BadRequestException, Body, Controller, Get, HttpCode, HttpException, Inject, Optional, Post } from '@nestjs/common';
import { LOCAL_CLUSTER_ID } from '@orbital/core';
import { ClustersService } from '../cluster/clusters.service.js';

export const ORCHESTRATOR_CLIENT = Symbol('ORCHESTRATOR_CLIENT');

export interface OrchestratorReply {
  status: number;
  body: unknown;
}

/** The orchestrator container shares this pod, so its internal listener is reached over
 *  localhost. It is never exposed outside the pod. */
export interface OrchestratorClient {
  get(): Promise<OrchestratorReply>;
  post(body: { orbits?: string[]; cluster?: string }): Promise<OrchestratorReply>;
}

const DEFAULT_ORCHESTRATOR_PORT = 9091;

/** The name is deliberate. Kubernetes injects `<SERVICE_NAME>_PORT=tcp://<ip>:<port>` for every
 *  Service in the namespace, and the chart has a Service called `orbital-orchestrator-internal`, so
 *  `ORBITAL_ORCHESTRATOR_INTERNAL_PORT` already exists and holds a URL. Reading it gave a NaN port
 *  in production. Nothing here reads a variable a Service name could collide with, and anything
 *  that is not a plain port number falls back to the default. */
export function resolveOrchestratorPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ORBITAL_SCAN_TARGET_PORT;
  if (raw === undefined || !/^\d+$/.test(raw)) return DEFAULT_ORCHESTRATOR_PORT;
  const port = Number(raw);
  return port >= 1 && port <= 65535 ? port : DEFAULT_ORCHESTRATOR_PORT;
}

export function createOrchestratorClient(port: number = resolveOrchestratorPort()): OrchestratorClient {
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
  constructor(
    @Inject(ORCHESTRATOR_CLIENT) private readonly orchestrator: OrchestratorClient,
    @Optional() private readonly clusters?: ClustersService,
  ) {}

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
  async start(@Body() body: { orbits?: unknown; cluster?: unknown }) {
    let orbits: string[] | undefined;
    if (body?.orbits !== undefined) {
      const list = body.orbits;
      if (!Array.isArray(list) || list.length > 4 || !list.every((o) => typeof o === 'string' && ORBITS.has(o.toLowerCase()))) {
        throw new BadRequestException({ error: 'invalid_orbits', allowed: [...ORBITS] });
      }
      orbits = [...new Set(list.map((o: string) => o.toLowerCase()))];
    }
    // A scan of a remote cluster spends model money on it: only an id the server itself configured is forwarded.
    let cluster: string | undefined;
    if (body?.cluster !== undefined) {
      const known = this.clusters?.knownIds() ?? [LOCAL_CLUSTER_ID];
      if (typeof body.cluster !== 'string' || !known.includes(body.cluster)) throw new BadRequestException({ error: 'invalid_cluster' });
      if (body.cluster !== LOCAL_CLUSTER_ID) cluster = body.cluster;
    }
    try {
      const r = await this.orchestrator.post({ ...(orbits ? { orbits } : {}), ...(cluster ? { cluster } : {}) });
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
