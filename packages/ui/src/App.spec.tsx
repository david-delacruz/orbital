import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { App } from './App.js';
import * as apiClient from './api-client.js';

class StubEventSource {
  addEventListener(): void {}
  close(): void {}
}

const base = { namespaces: [], lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null };
const local: apiClient.ClusterSummary = { ...base, id: 'local', displayName: 'ovh-k3s', kind: 'in-cluster', state: 'local', message: null };
const remote: apiClient.ClusterSummary = { ...base, id: 'thaamiru', displayName: 'Thaamiru box', kind: 'remote', state: 'reachable', message: null };

describe('App cluster selection', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal('EventSource', StubEventSource);
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    vi.spyOn(apiClient, 'fetchMeta').mockResolvedValue({ clusterName: 'ovh-k3s' });
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchHealth').mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('a single-cluster install shows no switcher', async () => {
    const fetchClusters = vi.spyOn(apiClient, 'fetchClusters').mockResolvedValue([local]);
    render(<App />);
    await waitFor(() => expect(fetchClusters).toHaveBeenCalled());
    await screen.findByText('ORBITAL');
    expect(screen.queryByRole('button', { name: 'Cluster' })).toBeNull();
  });

  test('with several clusters the switcher appears, and the choice is remembered', async () => {
    vi.spyOn(apiClient, 'fetchClusters').mockResolvedValue([local, remote]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cluster' }));
    fireEvent.click(screen.getByRole('option', { name: /Thaamiru box/ }));
    expect(window.localStorage.getItem('orbital.cluster')).toBe('thaamiru');
    expect(screen.getByRole('button', { name: 'Cluster' })).toHaveTextContent('Thaamiru box');
  });

  test('a stored selection for a cluster that is gone falls back to all clusters', async () => {
    window.localStorage.setItem('orbital.cluster', 'retired');
    vi.spyOn(apiClient, 'fetchClusters').mockResolvedValue([local, remote]);
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Cluster' })).toHaveTextContent('All clusters');
  });
});
