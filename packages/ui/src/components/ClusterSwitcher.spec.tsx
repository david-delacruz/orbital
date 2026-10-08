import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ClusterSummary } from '../api-client.js';
import { ALL_CLUSTERS } from '../cluster-filter.js';
import { ClusterSwitcher, clusterDot } from './ClusterSwitcher.js';

const base = { namespaces: [], lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null };
const local: ClusterSummary = { ...base, id: 'local', displayName: 'ovh-k3s', kind: 'in-cluster', state: 'local', message: null };
const remote = (over: Partial<ClusterSummary> = {}): ClusterSummary => ({ ...base, id: 'thaamiru', displayName: 'Thaamiru', kind: 'remote', state: 'reachable', message: null, ...over });

describe('ClusterSwitcher', () => {
  test('renders nothing for zero or one cluster (a single-cluster install is unchanged)', () => {
    const none = render(<ClusterSwitcher clusters={[]} selection={ALL_CLUSTERS} onSelect={() => {}} />);
    expect(none.container).toBeEmptyDOMElement();
    const one = render(<ClusterSwitcher clusters={[local]} selection={ALL_CLUSTERS} onSelect={() => {}} />);
    expect(one.container).toBeEmptyDOMElement();
  });

  test('with several clusters: a labelled button that names the selection', () => {
    render(<ClusterSwitcher clusters={[local, remote()]} selection="thaamiru" onSelect={() => {}} />);
    const button = screen.getByRole('button', { name: /cluster/i });
    expect(button).toHaveAttribute('aria-haspopup', 'listbox');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveTextContent('Thaamiru');
  });

  test('opens a listbox with "All clusters" and one option per cluster, marking the selected one', () => {
    render(<ClusterSwitcher clusters={[local, remote()]} selection={ALL_CLUSTERS} onSelect={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /cluster/i }));
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['All clusters', 'ovh-k3s', 'Thaamiru']);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[2]).toHaveAttribute('aria-selected', 'false');
  });

  test('clicking an option selects it and closes the list', () => {
    const onSelect = vi.fn();
    render(<ClusterSwitcher clusters={[local, remote()]} selection={ALL_CLUSTERS} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: /cluster/i }));
    fireEvent.click(screen.getByRole('option', { name: /Thaamiru/ }));
    expect(onSelect).toHaveBeenCalledWith('thaamiru');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  test('keyboard: arrows move, Enter selects, Escape closes without selecting', () => {
    const onSelect = vi.fn();
    render(<ClusterSwitcher clusters={[local, remote()]} selection={ALL_CLUSTERS} onSelect={onSelect} />);
    const button = screen.getByRole('button', { name: /cluster/i });
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    const list = screen.getByRole('listbox');
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('thaamiru');
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  test('an unhealthy cluster shows its fixed message as the option description and an alert dot', () => {
    const msg = 'No answer from the API server (network path, firewall, or Tailscale ACL).';
    render(<ClusterSwitcher clusters={[local, remote({ state: 'unreachable', message: msg })]} selection={ALL_CLUSTERS} onSelect={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /cluster/i }));
    const option = screen.getByRole('option', { name: /Thaamiru/ });
    expect(option).toHaveTextContent(msg);
    expect(option.querySelector('[data-health="alert"]')).not.toBeNull();
  });

  test('clusterDot maps states: reachable/local ok, pending/unknown muted, everything else alert', () => {
    expect(clusterDot('local')).toBe('ok');
    expect(clusterDot('reachable')).toBe('ok');
    expect(clusterDot('pending')).toBe('muted');
    expect(clusterDot('unknown')).toBe('muted');
    for (const s of ['unreachable', 'unauthorized', 'forbidden', 'tls-error', 'credential-missing', 'credential-invalid'] as const) expect(clusterDot(s)).toBe('alert');
  });
});
