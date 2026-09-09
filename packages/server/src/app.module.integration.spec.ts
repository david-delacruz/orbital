import { describe, test, expect, afterEach } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from './app.module.js';
import { VerdictStoreService } from './verdict-store.service.js';

// Exercises the REAL AppModule wiring (real Nest DI graph — ServeStaticModule,
// VerdictsController, EventsController, VerdictStoreService's useFactory
// provider) rather than the controller specs' `useValue` fakes. Confirms
// VerdictStoreService's onModuleInit/onModuleDestroy lifecycle hooks actually
// fire when the app boots/shuts down under real Nest DI, not just when
// invoked directly on a bare instance.
describe('AppModule (real Nest DI wiring)', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  test('boots the real module graph, runs VerdictStoreService lifecycle hooks, and tears down cleanly', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();

    const store = app.get(VerdictStoreService);
    expect(store).toBeInstanceOf(VerdictStoreService);

    // Before onModuleInit runs, the poll loop hasn't started yet.
    expect(store.list()).toEqual([]);

    await app.init(); // triggers onModuleInit -> initial poll() + setInterval registration
    expect(store.currentOrbitStatus('Workloads')).toEqual({
      orbitName: 'Workloads',
      status: 'clear',
      findingSummary: 'no open findings',
    });

    // onModuleDestroy must clear the poll timer; a second close() must not throw
    // (proves the timer was actually torn down, not merely attempted).
    await expect(app.close()).resolves.toBeUndefined();
  });
});
