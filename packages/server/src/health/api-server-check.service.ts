import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { KubeConfig, VersionApi } from '@kubernetes/client-node';
import { apiServerHint, runApiServerCheck, type ApiServerErrorInfo, type ApiServerStatus } from '@orbital/core';

const DEFAULT_INTERVAL_MS = 300_000;
const TIMEOUT_MS = 5_000;

export interface ApiServerCheckOptions {
  /** The one Kubernetes call: GET /version (readable by every authenticated identity). */
  call?: () => Promise<unknown>;
  env?: Record<string, string | undefined>;
}

/** Name, code and HTTP status only (never the message), so an "error" state is diagnosable from the log. */
function describeError(i: ApiServerErrorInfo): string {
  const parts = [i.name && `name=${i.name}`, i.code && `code=${i.code}`, i.status !== undefined && `status=${i.status}`].filter(Boolean);
  return parts.length ? ` (${parts.join(' ')})` : '';
}

/** Whether this pod can reach the Kubernetes API server, checked at startup and every 5 minutes with the shared
 *  core check (ADR 0012 D3). `/health` reports it (always HTTP 200, since /health is the readiness target and a
 *  failing readiness probe would hide the UI that has to show the problem) and the setup status turns an
 *  unreachable API into the existing kube_api_unreachable state. Raw error messages are never kept or logged; the error name, code and HTTP status are logged once per state change. */
@Injectable()
export class ApiServerCheckService implements OnModuleInit, OnModuleDestroy {
  private current: ApiServerStatus = { state: 'pending', checkedAt: null, hint: null };
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastLogged: string | undefined;
  private readonly env: Record<string, string | undefined>;
  private readonly call: () => Promise<unknown>;

  constructor(opts: ApiServerCheckOptions = {}) {
    this.env = opts.env ?? process.env;
    this.call = opts.call ?? (() => {
      const kc = new KubeConfig();
      kc.loadFromDefault();
      return kc.makeApiClient(VersionApi).getCode();
    });
  }

  status(): ApiServerStatus {
    return this.current;
  }

  async onModuleInit(): Promise<void> {
    await this.check();
    const interval = Number(this.env.ORBITAL_API_CHECK_INTERVAL_MS) || DEFAULT_INTERVAL_MS;
    this.timer = setInterval(() => void this.check(), interval);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async check(): Promise<void> {
    let info: ApiServerErrorInfo = {};
    this.current = await runApiServerCheck({
      call: this.call,
      timeoutMs: TIMEOUT_MS,
      inCluster: !!this.env.KUBERNETES_SERVICE_HOST,
      // /health is unauthenticated, so the status carries the redacted hint; the full one goes to the log below.
      redact: true,
      onError: (i) => { info = i; },
    });
    if (this.current.state !== this.lastLogged) {
      this.lastLogged = this.current.state;
      if (this.current.state !== 'ok' && this.current.state !== 'not-in-cluster' && this.current.state !== 'pending') {
        const fullHint = apiServerHint(this.current.state, {
          allowedCidrs: this.env.ORBITAL_API_SERVER_CIDRS, serviceHost: this.env.KUBERNETES_SERVICE_HOST,
        });
        console.error(`[server] Kubernetes API server ${this.current.state}: ${fullHint ?? ''}${describeError(info)}`);
      }
    }
  }
}
