import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FeedbackBlock } from './FeedbackBlock.js';
import * as apiClient from '../api-client.js';

describe('FeedbackBlock', () => {
  afterEach(() => vi.restoreAllMocks());

  test('shows the stored rating and note for this verdict', async () => {
    vi.spyOn(apiClient, 'fetchFeedbackFor').mockResolvedValue({ verdictId: 'VRD-1', rating: 'wrong', note: 'batch job', at: 't' });
    render(<FeedbackBlock verdictId="VRD-1" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Wrong' }).getAttribute('aria-pressed')).toBe('true'));
    expect((screen.getByLabelText('feedback note') as HTMLTextAreaElement).value).toBe('batch job');
  });

  test('sends the rating with the note and confirms it was saved in the cluster', async () => {
    vi.spyOn(apiClient, 'fetchFeedbackFor').mockResolvedValue(undefined);
    const send = vi.spyOn(apiClient, 'sendFeedback').mockResolvedValue({ ok: true });
    render(<FeedbackBlock verdictId="VRD-1" />);
    fireEvent.change(screen.getByLabelText('feedback note'), { target: { value: 'spot on' } });
    fireEvent.click(screen.getByRole('button', { name: 'Useful' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith('VRD-1', 'useful', 'spot on'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Saved in this cluster/));
    expect(screen.getByRole('button', { name: 'Useful' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('shows the failure message and keeps the previous rating', async () => {
    vi.spyOn(apiClient, 'fetchFeedbackFor').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'sendFeedback').mockResolvedValue({ ok: false, message: 'Feedback needs the control-room login.' });
    render(<FeedbackBlock verdictId="VRD-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Not useful' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/control-room login/));
    expect(screen.getByRole('button', { name: 'Not useful' }).getAttribute('aria-pressed')).toBe('false');
  });

  test('links to the export download', () => {
    vi.spyOn(apiClient, 'fetchFeedbackFor').mockResolvedValue(undefined);
    render(<FeedbackBlock verdictId="VRD-1" />);
    expect(screen.getByRole('link', { name: 'Download all feedback' }).getAttribute('href')).toBe('/api/feedback/export');
  });
});
