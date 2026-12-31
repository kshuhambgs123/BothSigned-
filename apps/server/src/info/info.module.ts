import { Controller, Get, Module } from '@nestjs/common';
import { Public } from '../platform/access.js';

@Public()
@Controller({ path: 'info', version: '1' })
export class InfoController {
  @Get()
  info() {
    return { apiVersion: 'v1', stage: 'pre-release' };
  }
}

@Module({ controllers: [InfoController] })
export class InfoModule {}
