import { describe, test, expect } from 'vitest';
import { resolvePort, DEFAULT_STUB_PORT } from './resolve-port.js';

describe('resolvePort', () => {
  test('defaults to a non-privileged port (>1024) when PORT is unset, so the container can bind without root', () => {
    expect(resolvePort({})).toBe(8080);
    expect(DEFAULT_STUB_PORT).toBe(8080);
    expect(DEFAULT_STUB_PORT).toBeGreaterThan(1024);
  });

  test('returns the explicit PORT env var when set, overriding the default', () => {
    expect(resolvePort({ PORT: '9090' })).toBe(9090);
  });
});
