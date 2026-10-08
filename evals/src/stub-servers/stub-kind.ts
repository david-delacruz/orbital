export type StubKind = 'local' | 'byo' | 'anthropic';

/** Validates STUB_KIND. Lives apart from serve.ts because serve.ts runs main() at import time. */
export function resolveStubKind(kind: string | undefined): StubKind {
  if (kind === 'local' || kind === 'byo' || kind === 'anthropic') return kind;
  throw new Error(`STUB_KIND must be "local", "byo" or "anthropic", got: ${kind}`);
}
