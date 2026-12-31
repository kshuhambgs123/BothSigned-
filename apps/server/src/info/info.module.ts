import { Controller, Get, Module } from '@nestjs/common';

@Controller({ path: 'info', version: '1' })
export class InfoController {
  @Get()
  info() {
    return { apiVersion: 'v1', stage: 'pre-release' };
  }
}

@Module({ controllers: [InfoController] })
export class InfoModule {}
