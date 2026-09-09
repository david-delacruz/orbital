import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { VerdictStoreService } from '../verdict-store.service.js';

@Controller('api/verdicts')
export class VerdictsController {
  constructor(private readonly store: VerdictStoreService) {}

  @Get()
  list() {
    return this.store.list();
  }

  @Get(':id')
  getOne(@Param('id') id: string) {
    const verdict = this.store.getById(id);
    if (!verdict) throw new NotFoundException(`verdict "${id}" not found`);
    return verdict;
  }
}
