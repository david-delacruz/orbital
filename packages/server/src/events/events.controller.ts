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
      subscriber.next({ type: 'orbit-status', data: this.store.currentOrbitStatus('Workloads') });
      const unsubscribe = this.store.subscribe((event) => {
        if (event.type === 'verdict') subscriber.next({ type: 'verdict', data: event.verdict });
        else subscriber.next({ type: 'orbit-status', data: event.status });
      });
      return unsubscribe;
    });
  }
}
