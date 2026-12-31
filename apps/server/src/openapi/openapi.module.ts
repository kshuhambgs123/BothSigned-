import { Controller, Get, Inject, Module, type DynamicModule, type Type } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { z } from 'zod';
import { Public } from '../platform/access.js';
import { Documented } from '../platform/documented.js';
import { buildOpenApi, readRoutes } from './openapi.js';

const SERVER = Symbol('openapi-server');

@Controller({ path: 'openapi.json', version: '1' })
export class OpenApiController {
  private document: Record<string, unknown> | undefined;

  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(SERVER) private readonly server: string,
  ) {}

  @Get()
  @Public()
  @Documented('This document', z.record(z.string(), z.unknown()))
  get() {
    const controllers = this.discovery.getControllers().map((c) => c.metatype as Type);
    return (this.document ??= buildOpenApi(readRoutes(controllers), this.server));
  }
}

@Module({})
export class OpenApiModule {
  static forRoot(server: string): DynamicModule {
    return {
      module: OpenApiModule,
      imports: [DiscoveryModule],
      controllers: [OpenApiController],
      providers: [{ provide: SERVER, useValue: server }],
    };
  }
}
