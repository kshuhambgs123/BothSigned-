import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { LOGGER, RATE_LIMIT, VALKEY } from './tokens.js';
import { withTimeout } from './timeout.js';

const DIVISOR = 'rate-limit-divisor';
/** Allows only a fraction of the normal rate, for expensive or sensitive routes. */
export const StricterRateLimit = (divisor: number) => SetMetadata(DIVISOR, divisor);

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(RATE_LIMIT) private readonly perMinute: number,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.path.startsWith('/health/')) return true;
    const divisor = this.reflector.get<number | undefined>(DIVISOR, context.getHandler());
    const limit = Math.max(1, Math.floor(this.perMinute / (divisor ?? 1)));
    const now = Date.now();
    const bucket = divisor ? context.getHandler().name : 'all';
    const key = `rate:${bucket}:${request.ip ?? 'unknown'}:${Math.floor(now / 60_000)}`;

    let used: number;
    try {
      const results = await withTimeout(this.valkey.multi().incr(key).expire(key, 120).exec(), 500);
      used = Number(results?.[0]?.[1] ?? 0);
    } catch (err) {
      // Sign-in still fails safely without Valkey, so losing this limit is acceptable for a while.
      this.logger.warn({ err }, 'Rate limiting is unavailable');
      return true;
    }
    if (used <= limit) return true;
    const response = context.switchToHttp().getResponse<Response>();
    response.setHeader('retry-after', Math.ceil((60_000 - (now % 60_000)) / 1000));
    throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
  }
}
