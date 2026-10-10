import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import type { Verdict } from '@orbital/core';
import { ResourcesView } from './ResourcesView.js';
import * as apiClient from '../api-client.js';

const inventory: apiClient.Inventory = {
  namespace: 'apps',
  fetchedAt: new Date().toISOString(),
  pods: [
    { name: 'web-5b88-aaaaa', phase: 'Running', ready: '1/1', restarts: 0, workload: 'web', startedAt: '2026-10-02T09:00:00.000Z' },
    { name: 'api-7c9d-bbbbb', phase: 'Running', ready: '0/1', restarts: 9, workload: 'api', problem: 'CrashLoopBackOff' },
  ],
  deployments: [
    { name: 'web', desired: 1, ready: 1, image: 'web:1' },
    { name: 'api', desired: 2, ready: 1, image: 'api:2', problem: '1 of 2 replicas ready' },
  ],
  services: [
    { name: 'web', type: 'NodePort', ports: ['30080→80/TCP'], exposed: true },
    { name: 'db', type: 'ClusterIP', ports: ['5432/TCP'], exposed: false },
  ],
};

function verdict(id: string, title: string, ref: string, severity: Verdict['severity'] = 'HIGH'): Verdict {
  return {
    id, severity, confidence: 0.8, confidenceRationale: '', status: 'Open', issuedAt: '2026-10-04T12:00:00.000Z', title,
    whatHappened: '', timeline: [{ time: 't', orbit: 'Workloads', summary: '', detail: '' }],
    evidence: [{ id: 'E1', source: 's', timestamp: 't', rawFields: {}, rawEventRef: ref }],
    checked: [],
    recommendation: { action: '', suggestedManifests: [], blastRadius: '', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 0, costEur: 0, steps: [] }, relatedVerdicts: [],
  };
}

describe('ResourcesView', () => {
  beforeEach(() => {
    vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(inventory);
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([
      verdict('VRD-API', 'Readiness probe failing on api', 'k8s://apps/pods/api-7c9d-bbbbb'),
      verdict('VRD-NP', 'NodePort exposure', 'k8s://apps/services/namespace-wide', 'MEDIUM'),
    ]);
  });
  afterEach(() => vi.restoreAllMocks());

  test('summarises the namespace and lists pods with the unhealthy one first', async () => {
    const { container } = render(<ResourcesView onSelectVerdict={() => {}} />);

    await screen.findByText('ns/apps');
    const tiles = container.querySelector('.rv-tiles')!.textContent!;
    expect(tiles).toContain('1 / 2');
    expect(tiles).toContain('pods healthy');
    expect(tiles).toContain('9');
    expect(tiles).toContain('services exposed outside the cluster');

    const rows = container.querySelectorAll('tbody tr');
    expect(rows[0].textContent).toContain('api-7c9d-bbbbb');
    expect(rows[0].textContent).toContain('CrashLoopBackOff');
    expect(rows[1].textContent).toContain('web-5b88-aaaaa');
  });

  test('a pod row links to the issue that cites it, and clicking opens that verdict', async () => {
    const onSelect = vi.fn();
    render(<ResourcesView onSelectVerdict={onSelect} />);

    const badge = await screen.findByRole('button', { name: /1 issue, worst HIGH/ });
    fireEvent.click(badge);
    expect(onSelect).toHaveBeenCalledWith('VRD-API');
  });

  test('services tab marks exposed services and shows namespace-wide findings above the table', async () => {
    const onSelect = vi.fn();
    render(<ResourcesView onSelectVerdict={onSelect} />);

    fireEvent.click(await screen.findByRole('tab', { name: /Services/ }));
    expect(screen.getByText('outside the cluster')).toBeDefined();
    expect(screen.getByText('internal only')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Network exposure, no NetworkPolicy' }));
    expect(onSelect).toHaveBeenCalledWith('VRD-NP');
  });

  test('filters by name and by "needs attention only"', async () => {
    const { container } = render(<ResourcesView onSelectVerdict={() => {}} />);
    await screen.findByText('ns/apps');

    fireEvent.click(screen.getByLabelText('Needs attention only'));
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Needs attention only'));

    fireEvent.change(screen.getByLabelText('Filter pods by name'), { target: { value: 'zzz' } });
    expect(screen.getByText('Nothing matches.')).toBeDefined();
  });

  test('says so plainly when the cluster cannot be read, and retries', async () => {
    const spy = vi.spyOn(apiClient, 'fetchInventory').mockResolvedValueOnce(undefined).mockResolvedValue(inventory);
    render(<ResourcesView onSelectVerdict={() => {}} />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Could not read the cluster.')).toBeDefined();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('ns/apps')).toBeDefined());
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test('navigation: Overview is a real button, Metrics is marked as not available', async () => {
    const onNavigate = vi.fn();
    render(<ResourcesView onSelectVerdict={() => {}} onNavigate={onNavigate} />);
    await screen.findByText('ns/apps');

    const nav = screen.getByRole('navigation', { name: 'Main' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Overview' }));
    expect(onNavigate).toHaveBeenCalledWith('overview');
    expect(within(nav).getByRole('button', { name: 'Resources' }).getAttribute('aria-current')).toBe('page');
    const metrics = within(nav).getByRole('button', { name: 'Metrics' });
    expect(metrics.getAttribute('aria-disabled')).toBe('true');
    expect(metrics.getAttribute('title')).toMatch(/coming soon/);
    fireEvent.click(metrics);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  describe('scheduled jobs', () => {
    const jobPod = (name: string, workload: string, phase: string, startedAt: string): apiClient.PodInfo => ({
      name, phase, ready: '0/1', restarts: 0, workload, ownerKind: 'Job', startedAt,
      problem: phase === 'Failed' ? 'Error' : undefined,
    });
    const withJobs: apiClient.Inventory = {
      ...inventory,
      pods: [
        ...inventory.pods,
        jobPod('backup-29854590-aaaaa', 'k8s-apps-backup', 'Succeeded', '2026-10-06T03:00:00.000Z'),
        jobPod('backup-29853150-bbbbb', 'k8s-apps-backup', 'Succeeded', '2026-10-05T03:00:00.000Z'),
        jobPod('wiki-29854000-ccccc', 'aicraft-wiki-auto-publish', 'Failed', '2026-10-06T01:00:00.000Z'),
      ],
    };

    test('completed job runs are hidden from the pod list by default and can be revealed', async () => {
      vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(withJobs);
      const { container } = render(<ResourcesView onSelectVerdict={() => {}} />);
      await screen.findByText('ns/apps');

      const names = () => [...container.querySelectorAll('tbody tr .rv-name')].map((e) => e.textContent);
      expect(names()).not.toContain('backup-29854590-aaaaa');
      expect(names()).toContain('wiki-29854000-ccccc'); // a failed run is never hidden

      fireEvent.click(screen.getByLabelText(/Show 2 completed job runs/));
      expect(names()).toContain('backup-29854590-aaaaa');
    });

    test('a finished run is not counted against pod health', async () => {
      vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(withJobs);
      const { container } = render(<ResourcesView onSelectVerdict={() => {}} />);
      await screen.findByText('ns/apps');
      // 2 long-running pods + 1 failed job pod count; the 2 succeeded runs do not.
      expect(container.querySelector('.rv-tiles')!.textContent).toContain('1 / 3');
    });

    test('the Scheduled jobs tab summarises each CronJob: runs seen, last run and its result', async () => {
      vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(withJobs);
      const { container } = render(<ResourcesView onSelectVerdict={() => {}} />);
      fireEvent.click(await screen.findByRole('tab', { name: /Scheduled jobs/ }));

      const rows = [...container.querySelectorAll('tbody tr')].map((r) => r.textContent!);
      const backup = rows.find((r) => r.includes('k8s-apps-backup'))!;
      expect(backup).toContain('2'); // runs seen
      expect(backup).toContain('Succeeded');
      const wiki = rows.find((r) => r.includes('aicraft-wiki-auto-publish'))!;
      expect(wiki).toContain('Failed');
      // The failing job sorts first.
      expect(rows[0]).toContain('aicraft-wiki-auto-publish');
    });

    test('says so when there are no scheduled jobs', async () => {
      vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(inventory);
      render(<ResourcesView onSelectVerdict={() => {}} />);
      fireEvent.click(await screen.findByRole('tab', { name: /Scheduled jobs/ }));
      expect(screen.getByText('Nothing matches.')).toBeDefined();
    });
  });

  describe('scan buttons', () => {
    test('the toolbar offers a scan of the orbit that covers the tab you are on', async () => {
      render(<ResourcesView onSelectVerdict={() => {}} />);
      await screen.findByText('ns/apps');
      expect(screen.getByRole('button', { name: 'Scan workloads' })).toBeDefined();

      fireEvent.click(screen.getByRole('tab', { name: /Services/ }));
      expect(screen.getByRole('button', { name: 'Scan network' })).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Scan workloads' })).toBeNull();
    });

    test('there is always a Scan all in the header', async () => {
      render(<ResourcesView onSelectVerdict={() => {}} />);
      await screen.findByText('ns/apps');
      expect(screen.getByRole('button', { name: 'Scan all' })).toBeDefined();
    });

    test('scheduled jobs have no scan, since they are history rather than something an orbit checks', async () => {
      render(<ResourcesView onSelectVerdict={() => {}} />);
      fireEvent.click(await screen.findByRole('tab', { name: /Scheduled jobs/ }));
      expect(screen.queryByRole('button', { name: /^Scan (workloads|network)/ })).toBeNull();
    });
  });
});

describe('ResourcesView namespace selector (ADR 0011)', () => {
  const inventoryOf = (namespace: string): apiClient.Inventory => ({ ...inventory, namespace });
  beforeEach(() => {
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
  });
  afterEach(() => vi.restoreAllMocks());

  test('a truncated scope says the select lists only part of the watched namespaces', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'all', namespaces: ['team-a', 'team-b'], truncated: true, total: 700 });
    vi.spyOn(apiClient, 'fetchInventory').mockImplementation(async (ns) => inventoryOf(ns ?? 'team-a'));
    render(<ResourcesView onSelectVerdict={() => {}} />);
    const note = await screen.findByRole('status');
    expect(note.textContent).toBe('Showing 2 of 700 watched namespaces. The rest are still watched; narrow the watch scope to list them.');
  });

  test('with several namespaces in scope a Namespace select switches the inventory and the header', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'all', namespaces: ['team-a', 'team-b'] });
    const fetchInventory = vi.spyOn(apiClient, 'fetchInventory').mockImplementation(async (ns) => inventoryOf(ns ?? 'team-a'));
    render(<ResourcesView onSelectVerdict={() => {}} />);

    await screen.findByText('ns/team-a');
    const select = await screen.findByLabelText('Namespace');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['team-a', 'team-b']);

    fireEvent.change(select, { target: { value: 'team-b' } });
    await screen.findByText('ns/team-b');
    expect(fetchInventory).toHaveBeenLastCalledWith('team-b');
  });

  test('with one namespace in scope there is no selector and the header is unchanged', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'single', namespaces: ['apps'] });
    vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(inventoryOf('apps'));
    render(<ResourcesView onSelectVerdict={() => {}} />);
    await screen.findByText('ns/apps');
    expect(screen.queryByLabelText('Namespace')).toBeNull();
  });

  test('an empty scope says so instead of reporting a cluster error (E1)', async () => {
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'selector', namespaces: [] });
    vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(undefined);
    render(<ResourcesView onSelectVerdict={() => {}} />);
    await screen.findByText('No namespaces match the watch scope.');
    expect(screen.queryByText('Could not read the cluster.')).toBeNull();
  });
});

describe('ResourcesView across clusters (ADR 0013)', () => {
  const base = { namespaces: [], lastCheckedAt: null, lastOkAt: null, consecutiveFailures: 0, nextAttemptAt: null, tokenExpiresAt: null };
  const localC: apiClient.ClusterSummary = { ...base, id: 'local', displayName: 'ovh-k3s', kind: 'in-cluster', state: 'local', message: null };
  const remoteC = (over: Partial<apiClient.ClusterSummary> = {}): apiClient.ClusterSummary => ({
    ...base, id: 'thaamiru', displayName: 'Thaamiru box', kind: 'remote', state: 'reachable', message: null, ...over,
  });
  const remoteInventory: apiClient.Inventory = { ...inventory, namespace: 'orbital-evals', pods: [{ name: 'debug-tools', phase: 'Running', ready: '1/1', restarts: 0 }] };

  afterEach(() => vi.restoreAllMocks());

  test('the default and "all clusters" read the local cluster with the exact pre-feature calls', async () => {
    const inv = vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(inventory);
    const scope = vi.spyOn(apiClient, 'fetchScope').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    render(<ResourcesView onSelectVerdict={() => {}} />);
    await screen.findByText('ns/apps');
    expect(inv).toHaveBeenCalledWith(undefined);
    expect(scope).toHaveBeenCalledWith();
    inv.mockClear();
    render(<ResourcesView onSelectVerdict={() => {}} clusters={[localC, remoteC()]} selection="*" />);
    await waitFor(() => expect(inv).toHaveBeenCalledWith(undefined));
    expect(inv.mock.calls.every((c) => c.length === 1)).toBe(true);
  });

  test('a selected remote cluster is read with its id, names it in the header, and only its verdicts mark resources', async () => {
    const inv = vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(remoteInventory);
    const scope = vi.spyOn(apiClient, 'fetchScope').mockResolvedValue({ mode: 'list', namespaces: ['orbital-evals'] });
    const local = { ...verdict('VRD-L', 'local issue', 'k8s://orbital-evals/pods/debug-tools') };
    const remote = { ...verdict('VRD-R', 'remote issue', 'k8s://orbital-evals/pods/debug-tools'), cluster: 'thaamiru' };
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([local, remote]);
    const onSelect = vi.fn();
    const { container } = render(<ResourcesView onSelectVerdict={onSelect} clusters={[localC, remoteC()]} selection="thaamiru" />);
    await screen.findByText('ns/orbital-evals');
    expect(inv).toHaveBeenCalledWith(undefined, 'thaamiru');
    expect(scope).toHaveBeenCalledWith('thaamiru');
    expect(container.querySelector('.rv-fetched')?.textContent).toContain('live from Thaamiru box');
    // exactly one issue badge, and it opens the REMOTE verdict (the same-named local pod's verdict does not count)
    const badge = screen.getByRole('button', { name: /1 issue, worst HIGH/ });
    fireEvent.click(badge);
    expect(onSelect).toHaveBeenCalledWith('VRD-R');
    expect(onSelect).not.toHaveBeenCalledWith('VRD-L');
  });

  test('an unreachable remote cluster shows the server\'s fixed message instead of the generic one', async () => {
    vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    const msg = 'No answer from the API server (network path, firewall, or Tailscale ACL).';
    render(<ResourcesView onSelectVerdict={() => {}} clusters={[localC, remoteC({ state: 'unreachable', message: msg })]} selection="thaamiru" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(msg);
    expect(alert.textContent).not.toContain('Could not read the cluster.');
  });

  test('a remote cluster that did not answer in time says so, even though its health state looks reachable', async () => {
    vi.spyOn(apiClient, 'fetchInventory').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'inventoryFailure').mockReturnValue('timeout');
    vi.spyOn(apiClient, 'fetchScope').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchVerdicts').mockResolvedValue([]);
    render(<ResourcesView onSelectVerdict={() => {}} clusters={[localC, remoteC()]} selection="thaamiru" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not read Thaamiru box.');
    expect(alert.textContent).toContain('The remote cluster did not answer in time.');
    expect(alert.textContent).toContain('Tailscale, firewall');
  });
});
