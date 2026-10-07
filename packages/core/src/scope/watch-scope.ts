/** Which namespaces Orbital watches (ADR 0011). Pure: no IO, no imports. The chart renders the env
 *  variables parsed here; the orchestrator and the server resolve the live namespace list through it. */
export type WatchMode = 'single' | 'list' | 'selector' | 'all';

export interface WatchScope {
  mode: WatchMode;
  /** single and list: the namespaces to watch. all and selector: empty (resolved at runtime). */
  namespaces: string[];
  /** selector mode only: a `k=v,k2=v2` equality label selector for namespaces. */
  selector?: string;
  /** all and selector: namespaces to skip. */
  exclude: string[];
}

export interface LiveNamespace {
  name: string;
  phase?: string;
}

export const K8S_NAMESPACE_RE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const SELECTOR_RE = /^[A-Za-z0-9._/-]+=[A-Za-z0-9._-]*(,[A-Za-z0-9._/-]+=[A-Za-z0-9._-]*)*$/;

function parseNamespaceList(raw: string | undefined, variable: string): string[] {
  const names = (raw ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter((n) => n !== '');
  for (const name of names) {
    // The name is not echoed: this text can end up in logs, and the env is operator-supplied data.
    if (!K8S_NAMESPACE_RE.test(name)) throw new Error(`invalid namespace name in ${variable}`);
  }
  return [...new Set(names)].sort();
}

export function parseWatchScopeEnv(env: Record<string, string | undefined>): WatchScope {
  const mode = env.ORBITAL_WATCH_MODE?.trim();
  if (!mode) {
    const legacy = env.ORBITAL_WATCH_NAMESPACE?.trim();
    if (!legacy) {
      throw new Error('no watch scope configured: set ORBITAL_WATCH_MODE or ORBITAL_WATCH_NAMESPACE');
    }
    return { mode: 'single', namespaces: parseNamespaceList(legacy, 'ORBITAL_WATCH_NAMESPACE'), exclude: [] };
  }
  switch (mode) {
    case 'all':
      return { mode, namespaces: [], exclude: parseNamespaceList(env.ORBITAL_WATCH_EXCLUDE, 'ORBITAL_WATCH_EXCLUDE') };
    case 'list': {
      const namespaces = parseNamespaceList(env.ORBITAL_WATCH_NAMESPACES, 'ORBITAL_WATCH_NAMESPACES');
      if (namespaces.length === 0) throw new Error('ORBITAL_WATCH_NAMESPACES is required when ORBITAL_WATCH_MODE=list');
      return { mode, namespaces, exclude: [] };
    }
    case 'selector': {
      const selector = env.ORBITAL_WATCH_SELECTOR?.trim() ?? '';
      if (!SELECTOR_RE.test(selector)) {
        throw new Error('ORBITAL_WATCH_SELECTOR must be comma-separated key=value pairs when ORBITAL_WATCH_MODE=selector');
      }
      return {
        mode,
        namespaces: [],
        selector,
        exclude: parseNamespaceList(env.ORBITAL_WATCH_EXCLUDE, 'ORBITAL_WATCH_EXCLUDE'),
      };
    }
    default:
      throw new Error('ORBITAL_WATCH_MODE must be all, list or selector');
  }
}

export function resolveNamespaces(scope: WatchScope, live: LiveNamespace[] = []): string[] {
  if (scope.mode === 'single' || scope.mode === 'list') return [...scope.namespaces];
  const excluded = new Set(scope.exclude);
  const kept = live
    .filter((ns) => ns.phase !== 'Terminating' && !excluded.has(ns.name) && K8S_NAMESPACE_RE.test(ns.name))
    .map((ns) => ns.name);
  return [...new Set(kept)].sort();
}

export function isMultiNamespace(scope: WatchScope): boolean {
  return scope.mode !== 'single';
}

export function formatScope(scope: WatchScope): string {
  switch (scope.mode) {
    case 'single':
    case 'list':
      return `mode=${scope.mode} namespaces=${scope.namespaces.join(',')}`;
    case 'selector':
      return `mode=selector selector=${scope.selector ?? ''}${scope.exclude.length ? ` exclude=${scope.exclude.join(',')}` : ''}`;
    case 'all':
      return `mode=all exclude=${scope.exclude.join(',')}`;
  }
}
