import { Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'node:path';
import { VerdictsController } from './verdicts/verdicts.controller.js';
import { ApplyController } from './verdicts/apply.controller.js';
import { ApprovalsController } from './approvals/approvals.controller.js';
import { EventsController } from './events/events.controller.js';
import { HealthController } from './health/health.controller.js';
import { VerdictStoreService } from './verdict-store.service.js';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: process.env.ORBITAL_UI_DIST_PATH ?? join(process.cwd(), 'ui-dist'),
      // '/api/{*splat}' already covers the new apply/approvals routes below (both live under
      // /api/*) -- confirmed by reading this list fresh, no change needed here.
      exclude: ['/api/{*splat}', '/events', '/health'],
    }),
  ],
  controllers: [VerdictsController, ApplyController, ApprovalsController, EventsController, HealthController],
  providers: [{ provide: VerdictStoreService, useFactory: () => new VerdictStoreService() }],
})
export class AppModule {}
