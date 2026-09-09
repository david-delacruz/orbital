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
  });

  test('logs the failure and exits with code 1 when NestFactory.create() rejects', async () => {
    const startupFailure = new Error('listen EADDRINUSE: address already in use');
    vi.doMock('@nestjs/core', () => ({
      NestFactory: { create: vi.fn().mockRejectedValue(startupFailure) },
    }));

    await import('./main.js');
    // Let the rejected bootstrap() promise's .catch() handler run.
    await new Promise((r) => setTimeout(r, 0));

    expect(errorSpy).toHaveBeenCalledWith('[server] fatal startup error:', startupFailure);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
