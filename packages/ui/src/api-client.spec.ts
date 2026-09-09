import { describe, test, expect, vi, afterEach } from 'vitest';
import { fetchVerdicts, fetchVerdictById } from './api-client.js';

describe('api-client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('fetchVerdicts() GETs /api/verdicts and returns the parsed array', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ id: 'VRD-1' }] });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchVerdicts();
    expect(fetchMock).toHaveBeenCalledWith('/api/verdicts');
    expect(result).toEqual([{ id: 'VRD-1' }]);
  });

  test('fetchVerdictById() returns undefined on a 404', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchVerdictById('missing');
    expect(result).toBeUndefined();
  });
});
