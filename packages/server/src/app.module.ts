import { StatusController } from './status/status.controller.js';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'node:path';
import { VerdictsController } from './verdicts/verdicts.controller.js';
import { ApplyController } from './verdicts/apply.controller.js';
import { ApprovalsController } from './approvals/approvals.controller.js';
import { EventsController } from './events/events.controller.js';
import { HealthController } from './health/health.controller.js';
import { MetaController } from './meta/meta.controller.js';
import { MutationAuthGuard } from './auth/mutation-auth.guard.js';
import { VerdictStoreService } from './verdict-store.service.js';
import { ScanController, ORCHESTRATOR_CLIENT, createOrchestratorClient } from './scan/scan.controller.js';
import { ClusterController, CLUSTER_READER } from './cluster/cluster.controller.js';
import { KubeClusterReader, createClusterApis, type ClusterReader } from './cluster/cluster-reader.js';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: process.env.ORBITAL_UI_DIST_PATH ?? join(process.cwd(), 'ui-dist'),
      // '/api/{*splat}' already covers the new apply/approvals routes below (both live under
      // /api/*) -- confirmed by reading this list fresh, no change needed here.
      exclude: ['/api/{*splat}', '/events', '/health'],
    }),
  ],
  controllers: [VerdictsController, ApplyController, ApprovalsController, EventsController, HealthController, MetaController, ClusterController, ScanController, StatusController],
  providers: [
    { provide: VerdictStoreService, useFactory: () => new VerdictStoreService() },
    {
      provide: CLUSTER_READER,
      // Built lazily so the server still starts (and serves verdicts) where no cluster is reachable.
      useFactory: (): ClusterReader => {
        let reader: ClusterReader | undefined;
        const get = () => (reader ??= new KubeClusterReader(createClusterApis(), process.env.ORBITAL_WATCH_NAMESPACE?.trim() || 'apps'));
        return { inventory: () => get().inventory(), observe: (ref, snapshot) => get().observe(ref, snapshot) };
      },
    },
    { provide: ORCHESTRATOR_CLIENT, useFactory: () => createOrchestratorClient() },
    { provide: APP_GUARD, useClass: MutationAuthGuard },
  ],
})
export class AppModule {}
