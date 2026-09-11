import { Controller, Sse } from '@nestjs/common';
import type { MessageEvent } from '@nestjs/common';
import { Observable } from 'rxjs';
import { VerdictStoreService } from '../verdict-store.service.js';

@Controller('events')
export class EventsController {
  constructor(private readonly store: VerdictStoreService) {}

  @Sse()
  stream(): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      // REM-FIX MEDIUM: derive the on-connect snapshot from every distinct orbit
      // touched by the store's current verdicts (mirroring poll()'s own
      // touchedOrbits derivation in VerdictStoreService), instead of hardcoding
      // 'Workloads' — a client connecting while only an Orchestrator-orbit
      // verdict exists previously received no status for it at all.
      const touchedOrbits = new Set<string>();
      for (const verdict of this.store.list()) {
        for (const timelineEntry of verdict.timeline) touchedOrbits.add(timelineEntry.orbit);
      }
      for (const orbitName of touchedOrbits) {
        subscriber.next({ type: 'orbit-status', data: this.store.currentOrbitStatus(orbitName) });
      }
      const unsubscribe = this.store.subscribe((event) => {
        if (event.type === 'verdict') subscriber.next({ type: 'verdict', data: event.verdict });
        else if (event.type === 'orbit-status') subscriber.next({ type: 'orbit-status', data: event.status });
        // REM-FIX CRITICAL (post-close holistic recheck, finding 2): relay orchestrator
        // staleness to any connected UI client, distinct from the SSE-connection-only
        // 'feed degraded' indicator OrbitalView already has (P4.6 REM-FIX) -- this is the
        // pipeline itself going stale, not the browser's connection to the server.
        else if (event.type === 'orchestrator-health') subscriber.next({ type: 'orchestrator-health', data: event.health });
        // Phase 6: relay approval-lifecycle events (requested/approved/rejected/...) to any
        // connected UI client. MUST stay before the catch-all `else` below -- landing after it
        // would make every remediation-status event kill the SSE connection instead.
        else if (event.type === 'remediation-status') subscriber.next({ type: 'remediation-status', data: event.event });
        else {
          // REM-FIX HIGH: a non-ENOENT VerdictStore read error must close the
          // SSE connection via the Observable's error() path (Nest's SSE
          // handling writes an SSE error then closes the HTTP response on
          // error()), not next() — only a closed connection makes the
          // browser's EventSource auto-reconnect.
          subscriber.error(new Error(event.message));
        }
      });
      return unsubscribe;
    });
  }
}
