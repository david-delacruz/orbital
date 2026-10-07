import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ScanButton } from './ScanButton.js';
import * as apiClient from '../api-client.js';

describe('ScanButton', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const idle = { running: false, orbits: [], startedAt: null, finishedAt: null };

  test('starts a scan of exactly the orbits it was given, and says it is running', async () => {
    const start = vi.spyOn(apiClient, 'requestScan').mockResolvedValue({ ok: true, orbits: ['network'] });
    vi.spyOn(apiClient, 'fetchScanStatus').mockResolvedValue({ ...idle, running: true, orbits: ['network'] });
    render(<ScanButton orbits={['network']} label="Scan network" />);

    fireEvent.click(screen.getByRole('button', { name: /Scan network/ }));

    await waitFor(() => expect(screen.getByRole('button').textContent).toContain('Scanning'));
    expect(start).toHaveBeenCalledWith(['network']);
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  });

  test('with no orbits it scans everything', async () => {
    const start = vi.spyOn(apiClient, 'requestScan').mockResolvedValue({ ok: true, orbits: [] });
    vi.spyOn(apiClient, 'fetchScanStatus').mockResolvedValue({ ...idle, running: true });
    render(<ScanButton label="Scan all" />);
    fireEvent.click(screen.getByRole('button', { name: 'Scan all' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(undefined));
  });

  test('polls until the scan finishes, then reports it and calls onDone', async () => {
    vi.spyOn(apiClient, 'requestScan').mockResolvedValue({ ok: true, orbits: ['network'] });
    const status = vi.spyOn(apiClient, 'fetchScanStatus')
      .mockResolvedValueOnce({ ...idle, running: true })
      .mockResolvedValue({ ...idle, finishedAt: '2026-10-06T10:00:00.000Z' });
    const onDone = vi.fn();
    render(<ScanButton orbits={['network']} label="Scan network" onDone={onDone} />);

    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByRole('button').textContent).toContain('Scanning'));
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(status).toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/Scan complete/);
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  });

  test("does not say 'complete' when the investigations could not run", async () => {
    vi.spyOn(apiClient, 'requestScan').mockResolvedValue({ ok: true, orbits: ['network'] });
    vi.spyOn(apiClient, 'fetchScanStatus').mockResolvedValue(
      { ...idle, finishedAt: '2026-10-06T10:00:00.000Z', investigationsFailed: 2 },
    );
    render(<ScanButton orbits={['network']} label="Scan network" />);
    fireEvent.click(screen.getByRole('button'));
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/2 investigations could not run/);
    expect(alert.textContent).not.toMatch(/Scan complete/);
  });

  test('shows the refusal message when a scan is not allowed (cooldown, busy, daily cap)', async () => {
    vi.spyOn(apiClient, 'requestScan').mockResolvedValue({ ok: false, message: 'The daily spend cap has been reached. Scans resume at 00:00 UTC.' });
    render(<ScanButton label="Scan all" />);
    fireEvent.click(screen.getByRole('button'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('daily spend cap');
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  });

  test('warns that a scan uses the model, so it is never a surprise', () => {
    render(<ScanButton label="Scan all" />);
    expect(screen.getByRole('button').getAttribute('title')).toMatch(/uses the model/i);
  });

  test('stops polling when unmounted', async () => {
    vi.spyOn(apiClient, 'requestScan').mockResolvedValue({ ok: true, orbits: [] });
    const status = vi.spyOn(apiClient, 'fetchScanStatus').mockResolvedValue({ ...idle, running: true });
    const { unmount } = render(<ScanButton label="Scan all" />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByRole('button').textContent).toContain('Scanning'));
    unmount();
    const calls = status.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(status.mock.calls.length).toBe(calls);
  });

  test('a cluster prop is forwarded to the scan request; without it the call is unchanged', async () => {
    const start = vi.spyOn(apiClient, 'requestScan').mockResolvedValue({ ok: true, orbits: [] });
    vi.spyOn(apiClient, 'fetchScanStatus').mockResolvedValue(idle);
    const { unmount } = render(<ScanButton label="Scan thaamiru" cluster="thaamiru" />);
    fireEvent.click(screen.getByRole('button', { name: /scan thaamiru/i }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(undefined, 'thaamiru'));
    unmount();
    start.mockClear();
    render(<ScanButton label="Scan all" />);
    fireEvent.click(screen.getByRole('button', { name: /scan all/i }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(undefined));
  });
});
