import { describe, test, expect, vi } from 'vitest';
import type { Verdict } from '@orbital/core';
import type { InvestigationContext } from './investigations/types.js';

const investigateCrashLoopNewImage = vi.fn(async () => ({ id: 'crash-loop' }) as unknown as Verdict);
const investigatePrivilegedPodAppeared = vi.fn(async () => ({ id: 'privileged' }) as unknown as Verdict);
const investigateUnusualEgressFromEvents = vi.fn(async () => ({ id: 'egress' }) as unknown as Verdict);
const investigateServiceAccountClusterAdmin = vi.fn(async () => ({ id: 'cluster-admin' }) as unknown as Verdict);

// vi.mock is hoisted above these imports by vitest, so run-investigation.ts's own
// DISPATCH table (built once, at module-load time, from these named imports) captures
// the mocked functions below rather than the real investigate* implementations — a plain
// vi.spyOn on the already-imported real module would NOT work here, since DISPATCH's
// object-literal property assignment snapshots the export value at import time, before any
// spy set up inside a test() body could take effect.
vi.mock('./investigations/crash-loop-new-image.js', () => ({ investigateCrashLoopNewImage }));
vi.mock('./investigations/privileged-pod-appeared.js', () => ({ investigatePrivilegedPodAppeared }));
vi.mock('./investigations/unusual-egress-from-events.js', () => ({ investigateUnusualEgressFromEvents }));
vi.mock('./investigations/service-account-cluster-admin.js', () => ({ investigateServiceAccountClusterAdmin }));

const { runInvestigation } = await import('./run-investigation.js');

const FAKE_CTX = {} as InvestigationContext;

describe('runInvestigation', () => {
  test('dispatches crash-loop-new-image to investigateCrashLoopNewImage', async () => {
    const result = await runInvestigation('crash-loop-new-image', FAKE_CTX);
    if (!result) throw new Error('expected a verdict, got null');
    expect(investigateCrashLoopNewImage).toHaveBeenCalledWith({ ...FAKE_CTX, investigationKind: 'crash-loop-new-image' });
    expect(result).toEqual({ id: 'crash-loop' });
  });

  test('dispatches privileged-pod-appeared to investigatePrivilegedPodAppeared', async () => {
    const result = await runInvestigation('privileged-pod-appeared', FAKE_CTX);
    if (!result) throw new Error('expected a verdict, got null');
    expect(investigatePrivilegedPodAppeared).toHaveBeenCalledWith({ ...FAKE_CTX, investigationKind: 'privileged-pod-appeared' });
    expect(result).toEqual({ id: 'privileged' });
  });

  test('dispatches unusual-egress-from-events to investigateUnusualEgressFromEvents', async () => {
    const result = await runInvestigation('unusual-egress-from-events', FAKE_CTX);
    if (!result) throw new Error('expected a verdict, got null');
    expect(investigateUnusualEgressFromEvents).toHaveBeenCalledWith({ ...FAKE_CTX, investigationKind: 'unusual-egress-from-events' });
    expect(result).toEqual({ id: 'egress' });
  });

  test('dispatches service-account-cluster-admin to investigateServiceAccountClusterAdmin', async () => {
    const result = await runInvestigation('service-account-cluster-admin', FAKE_CTX);
    if (!result) throw new Error('expected a verdict, got null');
    expect(investigateServiceAccountClusterAdmin).toHaveBeenCalledWith({ ...FAKE_CTX, investigationKind: 'service-account-cluster-admin' });
    expect(result).toEqual({ id: 'cluster-admin' });
  });
});
