import { Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'node:path';
import { VerdictsController } from './verdicts/verdicts.controller.js';
import { EventsController } from './events/events.controller.js';
import { VerdictStoreService } from './verdict-store.service.js';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: process.env.ORBITAL_UI_DIST_PATH ?? join(process.cwd(), 'ui-dist'),
      exclude: ['/api/{*splat}', '/events'],
    }),
  ],
  controllers: [VerdictsController, EventsController],
  providers: [{ provide: VerdictStoreService, useFactory: () => new VerdictStoreService() }],
})
export class AppModule {}
