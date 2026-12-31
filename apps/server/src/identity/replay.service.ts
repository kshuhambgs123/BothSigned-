import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { withTimeout } from '../platform/timeout.js';
import { LOGGER, VALKEY } from '../platform/tokens.js';

/** Remembers one-time IDs until they expire, so that a copied message cannot be used again. */
@Injectable()
export class ReplayService {
  constructor(
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Returns false if the ID was used before. If that cannot be checked, access is refused. */
  async firstUse(scope: string, id: string, seconds: number): Promise<boolean> {
    const digest = createHash('sha256').update(`${scope}\n${id}`).digest('hex');
    try {
      const answer = await withTimeout(
        this.valkey.set(`once:${digest}`, '1', 'EX', seconds, 'NX'),
        1_000,
      );
      return answer === 'OK';
    } catch (err) {
      this.logger.error({ err }, 'Replay protection is unavailable, so sign-in is refused');
      throw new ServiceUnavailableException('Sign-in is temporarily unavailable');
    }
  }
}
