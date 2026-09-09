import { describe, test, expect } from 'vitest';
import { firstValueFrom, take, toArray } from 'rxjs';
import { EventsController } from './events.controller.js';
import { VerdictStoreService, type VerdictStoreEvent, type OrbitStatus } from '../verdict-store.service.js';

describe('EventsController', () => {
  test('emits the current orbit status immediately, then forwards subscribed events', async () => {
    const initialStatus: OrbitStatus = { orbitName: 'Workloads', status: 'clear', findingSummary: 'no open findings' };
    let capturedListener: ((e: VerdictStoreEvent) => void) | undefined;
    const fakeStore = {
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
});
