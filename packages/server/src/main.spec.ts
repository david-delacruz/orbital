import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

describe('main.ts bootstrap', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    vi.doUnmock('@nestjs/core');
    vi.doUnmock('./app.module.js');
  });

  test('logs the failure and exits with code 1 when NestFactory.create() rejects', async () => {
    const startupFailure = new Error('listen EADDRINUSE: address already in use');
    vi.doMock('@nestjs/core', () => ({
      NestFactory: { create: vi.fn().mockRejectedValue(startupFailure) },
    }));
    // AppModule's own value is irrelevant here -- NestFactory.create() above is mocked to
    // reject before it would ever inspect AppModule's shape. Stub it out too so this test only
    // pays reflect-metadata's own import cost, not app.module.ts's full transitive graph
    // (VerdictsController/EventsController/HealthController/VerdictStoreService pulling in
    // @nestjs/common, @orbital/core, rxjs, ServeStaticModule, etc). That real DI-graph import
    // cost is what pushed this test past vitest's un-tuned 5000ms default under real
    // multi-package `pnpm test` contention (measured: 6.7s wall time for this single test under
    // full-workspace `pnpm test`, vs. this file's own default 5000ms budget) -- reproduced here,
    // not assumed. This fixes the actual cost instead of just widening the timeout around it.
    vi.doMock('./app.module.js', () => ({ AppModule: class FakeAppModule {} }));

    await import('./main.js');
    // Let the rejected bootstrap() promise's .catch() handler run.
    await new Promise((r) => setTimeout(r, 0));

    expect(errorSpy).toHaveBeenCalledWith('[server] fatal startup error:', startupFailure);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
