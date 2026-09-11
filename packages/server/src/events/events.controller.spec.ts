import { describe, test, expect } from 'vitest';
import { firstValueFrom, take, toArray } from 'rxjs';
import type { MessageEvent } from '@nestjs/common';
import type { Orbit, Verdict } from '@orbital/core';
import { EventsController } from './events.controller.js';
import { VerdictStoreService, type VerdictStoreEvent, type OrbitStatus } from '../verdict-store.service.js';

function makeVerdictTouching(orbit: Orbit, id: string): Verdict {
  return {
    id, severity: 'HIGH', confidence: 0.8, confidenceRationale: 'test',
    status: 'Open', issuedAt: '2026-09-09T00:00:00.000Z', title: 'test', whatHappened: 'test',
    timeline: [{ time: '00:00', orbit, summary: 'test', detail: 'test' }],
    evidence: [], checked: [],
    recommendation: { action: 'none', suggestedManifests: [], blastRadius: 'none', reversibility: 'reversible' },
    affectedAsset: {}, investigationTrace: { durationSeconds: 1, costEur: 0.01, steps: [] },
    relatedVerdicts: [],
  };
}

describe('EventsController', () => {
  test('emits the current orbit status immediately, then forwards subscribed events', async () => {
    const initialStatus: OrbitStatus = { orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' };
    let capturedListener: ((e: VerdictStoreEvent) => void) | undefined;
    const fakeStore = {
      list: () => [makeVerdictTouching('Workloads', 'VRD-1')],
      currentOrbitStatus: () => initialStatus,
      subscribe: (fn: (e: VerdictStoreEvent) => void) => {
        capturedListener = fn;
        return () => { capturedListener = undefined; };
      },
    } as unknown as VerdictStoreService;

    const controller = new EventsController(fakeStore);
    const stream = controller.stream();
    const resultPromise = firstValueFrom(stream.pipe(take(2), toArray()));

    // Give the Observable's subscribe callback a tick to run (it fires synchronously on
    // subscribe(), but toArray() only starts collecting once firstValueFrom subscribes).
    await new Promise((r) => setTimeout(r, 0));
    capturedListener?.({ type: 'verdict', verdict: { id: 'VRD-1' } as never });

    const [first, second] = await resultPromise;
    expect(first).toEqual({ type: 'orbit-status', data: initialStatus });
    expect(second).toEqual({ type: 'verdict', data: { id: 'VRD-1' } });
  });

  test('on connect, emits an initial orbit-status event for every distinct orbit touched by current verdicts, not just Workloads', async () => {
    const workloadsStatus: OrbitStatus = { orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' };
    const orchestratorStatus: OrbitStatus = { orbitName: 'Orchestrator', status: 'has-finding', findingSummary: 'budget halt' };
    const fakeStore = {
      list: () => [
        makeVerdictTouching('Workloads', 'VRD-1'),
        makeVerdictTouching('Orchestrator', 'VRD-2'),
      ],
      currentOrbitStatus: (orbitName: string) =>
        orbitName === 'Orchestrator' ? orchestratorStatus : workloadsStatus,
      subscribe: () => () => {},
    } as unknown as VerdictStoreService;

    const controller = new EventsController(fakeStore);
    const stream = controller.stream();
    const results = await firstValueFrom(stream.pipe(take(2), toArray()));

    const emittedStatuses = results.map((r) => (r as MessageEvent).data as OrbitStatus);
    expect(emittedStatuses.sort((a, b) => a.orbitName.localeCompare(b.orbitName))).toEqual([
      orchestratorStatus,
      workloadsStatus,
    ]);
  });

  // ---------------------------------------------------------------------------
  // REM-FIX CRITICAL (post-close holistic recheck, finding 2): the SSE stream must relay
  // VerdictStoreService's 'orchestrator-health' events so a connected UI client learns the
  // orchestrator has gone stale without needing to poll /health separately.
  // ---------------------------------------------------------------------------

  test('forwards an orchestrator-health event emitted by the store', async () => {
    let capturedListener: ((e: VerdictStoreEvent) => void) | undefined;
    const fakeStore = {
      list: () => [] as Verdict[],
      currentOrbitStatus: () => ({ orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' }) as OrbitStatus,
      subscribe: (fn: (e: VerdictStoreEvent) => void) => {
        capturedListener = fn;
        return () => { capturedListener = undefined; };
      },
    } as unknown as VerdictStoreService;

    const controller = new EventsController(fakeStore);
    const stream = controller.stream();
    const resultPromise = firstValueFrom(stream.pipe(take(1), toArray()));

    await new Promise((r) => setTimeout(r, 0));
    const health = { degraded: true, lastEntryAt: '2026-09-10T00:00:00.000Z', msSinceLastEntry: 999_999, scheduleIntervalMs: 60_000 };
    capturedListener?.({ type: 'orchestrator-health', health });

    const [event] = await resultPromise;
    expect(event).toEqual({ type: 'orchestrator-health', data: health });
  });

  // ---------------------------------------------------------------------------
  // Phase 6: 'remediation-status' must reach subscriber.next() -- the direct regression proof
  // that the new branch is wired as another `else if`, strictly before the catch-all `else`
  // that errors the SSE observable for any unmatched event type.
  // ---------------------------------------------------------------------------

  test('forwards a remediation-status event emitted by the store, via next() not error()', async () => {
    let capturedListener: ((e: VerdictStoreEvent) => void) | undefined;
    const fakeStore = {
      list: () => [] as Verdict[],
      currentOrbitStatus: () => ({ orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' }) as OrbitStatus,
      subscribe: (fn: (e: VerdictStoreEvent) => void) => {
        capturedListener = fn;
        return () => { capturedListener = undefined; };
      },
    } as unknown as VerdictStoreService;

    const controller = new EventsController(fakeStore);
    const stream = controller.stream();
    const resultPromise = firstValueFrom(stream.pipe(take(1), toArray()));

    await new Promise((r) => setTimeout(r, 0));
    const approvalEvent = {
      type: 'requested', approvalId: 'apr-1', verdictId: 'VRD-1',
      action: { type: 'DeleteResource', resourceKind: 'ClusterRoleBinding', name: 'bad-binding' },
      timestamp: '2026-09-09T00:00:00.000Z',
    };
    capturedListener?.({ type: 'remediation-status', event: approvalEvent as never });

    const [event] = await resultPromise;
    expect(event).toEqual({ type: 'remediation-status', data: approvalEvent });
  });

  test('forwards a store error by erroring the SSE observable, not calling next()', async () => {
    let capturedListener: ((e: VerdictStoreEvent) => void) | undefined;
    const fakeStore = {
      list: () => [] as Verdict[],
      currentOrbitStatus: () => ({ orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' }) as OrbitStatus,
      subscribe: (fn: (e: VerdictStoreEvent) => void) => {
        capturedListener = fn;
        return () => { capturedListener = undefined; };
      },
    } as unknown as VerdictStoreService;

    const controller = new EventsController(fakeStore);
    const stream = controller.stream();

    const nextValues: MessageEvent[] = [];
    const errorPromise = new Promise<Error>((resolve) => {
      stream.subscribe({
        next: (v) => nextValues.push(v),
        error: (err: Error) => resolve(err),
      });
    });

    await new Promise((r) => setTimeout(r, 0));
    capturedListener?.({ type: 'error', message: 'EACCES: permission denied' });

    const err = await errorPromise;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('EACCES: permission denied');
    expect(nextValues).toEqual([]); // empty list() -> no initial orbit-status; error must not go through next()
  });
});
