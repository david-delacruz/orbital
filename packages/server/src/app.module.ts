import { StatusController } from './status/status.controller.js';
import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_GUARD, HttpAdapterHost } from '@nestjs/core';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { VerdictsController } from './verdicts/verdicts.controller.js';
import { ApplyController } from './verdicts/apply.controller.js';
import { ApprovalsController } from './approvals/approvals.controller.js';
import { EventsController } from './events/events.controller.js';
import { HealthController } from './health/health.controller.js';
import { ApiServerCheckService } from './health/api-server-check.service.js';
import { MetaController } from './meta/meta.controller.js';
import { MutationAuthGuard } from './auth/mutation-auth.guard.js';
import { ReadAuthMiddleware } from './auth/read-auth.middleware.js';
import { VerdictStoreService } from './verdict-store.service.js';
import { ScanController, ORCHESTRATOR_CLIENT, createOrchestratorClient } from './scan/scan.controller.js';
import { FeedbackController, FEEDBACK_CLIENT, createFeedbackClient } from './feedback/feedback.controller.js';
import { ClusterController, CLUSTER_READER } from './cluster/cluster.controller.js';
import { KubeClusterReader, createClusterApis, type ClusterReader } from './cluster/cluster-reader.js';
import { ScopeResolver, watchScopeFromEnv } from './cluster/scope-resolver.js';
import { ClustersController } from './cluster/clusters.controller.js';
import { ClustersService, CLUSTER_HEALTH_SOURCE } from './cluster/clusters.service.js';
import { createClusterHealthSource } from './cluster/cluster-health-source.js';
import { readServerClusters, SERVER_CLUSTERS, type ServerClusters } from './cluster/clusters-config.js';
import { ClusterReaderRegistry, CLUSTER_REGISTRY } from './cluster/cluster-reader-registry.js';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: process.env.ORBITAL_UI_DIST_PATH ?? join(process.cwd(), 'ui-dist'),
      // '/api/{*splat}' already covers the new apply/approvals routes below (both live under
      // /api/*) -- confirmed by reading this list fresh, no change needed here.
      exclude: ['/api/{*splat}', '/events', '/health'],
    }),
  ],
  controllers: [VerdictsController, ApplyController, ApprovalsController, EventsController, HealthController, MetaController, ClusterController, ClustersController, ScanController, StatusController, FeedbackController],
  providers: [
    { provide: ApiServerCheckService, useFactory: () => new ApiServerCheckService() },
    {
      provide: VerdictStoreService,
      // The setup status (SSE and /api/status) folds in the in-pod API-server check.
      useFactory: (check: ApiServerCheckService) => {
        const store = new VerdictStoreService();
        store.setApiServerSource(() => check.status());
        return store;
      },
      inject: [ApiServerCheckService],
    },
    {
      provide: CLUSTER_READER,
      // Built lazily so the server still starts (and serves verdicts) where no cluster is reachable.
      useFactory: (): ClusterReader => {
        // Same scope env the chart renders for the orchestrator (ADR 0011); no hardcoded namespace.
        const watch = watchScopeFromEnv(process.env);
        let reader: ClusterReader | undefined;
        const get = () => {
          if (!reader) {
            const apis = createClusterApis();
            reader = new KubeClusterReader(apis, new ScopeResolver(apis.core, watch));
          }
          return reader;
        };
        return {
          scope: () => get().scope(),
          inventory: (namespace) => get().inventory(namespace),
          observe: (ref, snapshot) => get().observe(ref, snapshot),
        };
      },
    },
    // The clusters the control room knows (ADR 0013): local plus the chart-rendered remote entries. A bad file
    // yields local only plus one error line; the server must still serve verdicts.
    { provide: SERVER_CLUSTERS, useFactory: (): ServerClusters => readServerClusters(process.env) },
    { provide: CLUSTER_HEALTH_SOURCE, useFactory: () => createClusterHealthSource() },
    {
      provide: ClustersService,
      useFactory: (clusters: ServerClusters, store: VerdictStoreService, source: ReturnType<typeof createClusterHealthSource>) =>
        new ClustersService(clusters, store, source),
      inject: [SERVER_CLUSTERS, VerdictStoreService, CLUSTER_HEALTH_SOURCE],
    },
    {
      provide: CLUSTER_REGISTRY,
      // Remote readers are built lazily on first use, so the server starts with no remote reachable.
      useFactory: (clusters: ServerClusters, local: ClusterReader) => new ClusterReaderRegistry(local, clusters.remote),
      inject: [SERVER_CLUSTERS, CLUSTER_READER],
    },
    { provide: ORCHESTRATOR_CLIENT, useFactory: () => createOrchestratorClient() },
    { provide: FEEDBACK_CLIENT, useFactory: () => createFeedbackClient() },
    { provide: APP_GUARD, useClass: MutationAuthGuard },
  ],
})
export class AppModule implements NestModule {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  // Opt-in read auth (ADR 0015) on EVERY request, including the static UI and the SSE stream. It is mounted PATHLESS on the
  // HTTP adapter, before the router and ServeStatic: a Nest forRoutes('{*splat}') mount never matches a request target
  // without a leading slash (`GET * HTTP/1.1`, `GET *api/x`), which ServeStatic's SPA fallback then answered with
  // index.html. It lives in AppModule (not main.ts) so the integration tests exercise the wiring production runs. A no-op
  // unless ORBITAL_READ_AUTH=on.
  configure(_consumer: MiddlewareConsumer): void {
    const readAuth = new ReadAuthMiddleware();
    this.adapterHost.httpAdapter.use((req: Request, res: Response, next: NextFunction) => readAuth.use(req, res, next));
  }
}
