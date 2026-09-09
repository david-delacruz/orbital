import { Module } from '@nestjs/common';
import { VerdictsController } from './verdicts/verdicts.controller.js';
import { VerdictStoreService } from './verdict-store.service.js';

@Module({
  controllers: [VerdictsController],
  providers: [{ provide: VerdictStoreService, useFactory: () => new VerdictStoreService() }],
})
export class AppModule {}
