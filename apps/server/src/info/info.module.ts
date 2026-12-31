import { Controller, Get, Module } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../platform/access.js';
import { Documented } from '../platform/documented.js';

@Public()
@Controller({ path: 'info', version: '1' })
export class InfoController {
  @Get()
  @Documented('API version', z.strictObject({ apiVersion: z.string(), stage: z.string() }))
  info() {
    return { apiVersion: 'v1', stage: 'pre-release' };
  }
}

@Module({ controllers: [InfoController] })
export class InfoModule {}
