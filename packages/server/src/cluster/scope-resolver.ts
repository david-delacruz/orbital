import type { CoreV1Api } from '@kubernetes/client-node';
import {
  K8S_NAMESPACE_RE, parseWatchScopeEnv, resolveNamespaces, type LiveNamespace, type WatchMode, type WatchScope,
} from '@orbital/core';

/** The namespaces the control room may read, resolved from the same scope env the chart renders for the
 *  orchestrator (ADR 0011). Read-only: the only Kubernetes call is `listNamespace`. */
export interface ResolvedScope {
  mode: WatchMode;
  namespaces: string[];
}

export interface ScopeSource {
  scope(): Promise<ResolvedScope>;
  inScope(namespace: string): Promise<boolean>;
}

export const DEFAULT_SCOPE_TTL_MS = 60_000;

export class ScopeResolver implements ScopeSource {
  private cached: { at: number; namespaces: string[] } | undefined;
  private inflight: Promise<string[]> | undefined;

  constructor(
    private readonly core: Pick<CoreV1Api, 'listNamespace'>,
    private readonly watch: WatchScope,
    private readonly opts: { ttlMs?: number; now?: () => number } = {},
  ) {}

  async namespaces(): Promise<string[]> {
    if (this.watch.mode === 'single' || this.watch.mode === 'list') return [...this.watch.namespaces];
    const now = (this.opts.now ?? Date.now)();
    const ttl = this.opts.ttlMs ?? DEFAULT_SCOPE_TTL_MS;
    if (this.cached && now - this.cached.at < ttl) return [...this.cached.namespaces];
    this.inflight ??= this.refresh(now).finally(() => {
      this.inflight = undefined;
    });
    return [...(await this.inflight)];
  }

  private async refresh(at: number): Promise<string[]> {
    const labelSelector = this.watch.mode === 'selector' ? this.watch.selector : undefined;
    const list = await this.core.listNamespace(labelSelector ? { labelSelector } : {});
    const live: LiveNamespace[] = (list.items ?? []).flatMap((n) =>
      n.metadata?.name ? [{ name: n.metadata.name, phase: n.status?.phase }] : [],
    );
    const namespaces = resolveNamespaces(this.watch, live);
    this.cached = { at, namespaces };
    return namespaces;
  }

  async scope(): Promise<ResolvedScope> {
    return { mode: this.watch.mode, namespaces: await this.namespaces() };
  }

  async inScope(namespace: string): Promise<boolean> {
    if (!K8S_NAMESPACE_RE.test(namespace)) return false;
    return (await this.namespaces()).includes(namespace);
  }
}

/** The server's scope from env. With no usable scope env it starts anyway (it must still serve verdicts
 *  and show the problem) on the single namespace "default", with one warning. There is no hardcoded
 *  application namespace. */
export function watchScopeFromEnv(
  env: Record<string, string | undefined>,
  warn: (message: string) => void = (m) => console.warn(m),
): WatchScope {
  try {
    return parseWatchScopeEnv(env);
  } catch {
    warn('[server] no usable watch scope env; using single namespace "default" (local dev only)');
    return { mode: 'single', namespaces: ['default'], exclude: [] };
  }
}

/** The one fixed namespace the scope names (single mode, or a list of one), for status text. Null when
 *  the scope is resolved at runtime, lists several namespaces, or the env is missing or invalid. */
export function staticNamespaceFromEnv(env: Record<string, string | undefined>): string | null {
  try {
    const scope = parseWatchScopeEnv(env);
    return (scope.mode === 'single' || scope.mode === 'list') && scope.namespaces.length === 1 ? scope.namespaces[0]! : null;
  } catch {
    return null;
  }
}
