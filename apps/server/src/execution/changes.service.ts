import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import pg from 'pg';
import type { Logger } from 'pino';
import { LOGGER } from '../platform/tokens.js';
import { LISTEN_URL } from './tokens.js';

const RECONNECT_MS = 1_000;
/** How long a change can go unnoticed if its notification is lost. */
export const RECHECK_MS = 5_000;
const MAX_PER_AGENT = 20;
const MAX_TOTAL = 2_000;

/** One request that waits for changes to a task or to an agent's inbox. */
export interface Watch {
  /** Returns at the next change since the last call, or after some time. Then look again. */
  changed(milliseconds?: number): Promise<void>;
  /** True when the caller has gone or the server is stopping. */
  readonly over: boolean;
  close(): void;
}

/**
 * Tells waiting requests that something changed. PostgreSQL announces each change when it is
 * committed. An announcement is only a hint to look: the truth is always read from the tables.
 */
@Injectable()
export class ChangesService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly watching = new Map<string, Set<() => void>>();
  private readonly perAgent = new Map<string, number>();
  private total = 0;
  private client?: pg.Client;
  private timer?: NodeJS.Timeout;
  private stopping = false;

  constructor(
    @Inject(LISTEN_URL) private readonly url: string,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.connect();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    this.wakeAll();
    await this.client?.end().catch(() => undefined);
  }

  /** `key` is the ID of a task or of an agent that receives tasks. */
  watch(key: string, agentId: string, signal: AbortSignal): Watch {
    const held = this.perAgent.get(agentId) ?? 0;
    if (held >= MAX_PER_AGENT || this.total >= MAX_TOTAL) {
      throw new HttpException('Too many open connections', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.perAgent.set(agentId, held + 1);
    this.total++;

    let noticed = false;
    let wake: (() => void) | undefined;
    const notice = () => {
      noticed = true;
      wake?.();
    };
    const keys = this.watching.get(key) ?? new Set();
    this.watching.set(key, keys.add(notice));
    signal.addEventListener('abort', notice);
    const isOver = () => this.stopping || signal.aborted;
    let open = true;
    return {
      get over() {
        return isOver();
      },
      changed: async (milliseconds = RECHECK_MS) => {
        if (!noticed && !isOver()) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, milliseconds);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
        wake = undefined;
        noticed = false;
      },
      close: () => {
        if (!open) return;
        open = false;
        signal.removeEventListener('abort', notice);
        keys.delete(notice);
        if (keys.size === 0) this.watching.delete(key);
        this.total--;
        const left = (this.perAgent.get(agentId) ?? 1) - 1;
        if (left === 0) this.perAgent.delete(agentId);
        else this.perAgent.set(agentId, left);
      },
    };
  }

  private async connect(): Promise<void> {
    if (this.stopping) return;
    const client = new pg.Client({
      connectionString: this.url,
      keepAlive: true,
      connectionTimeoutMillis: 5_000,
    });
    this.client = client;
    let lost = false;
    const reconnect = (err?: Error) => {
      if (lost || this.stopping) return;
      lost = true;
      this.logger.error({ err }, 'Lost the connection that announces task changes');
      void client.end().catch(() => undefined);
      this.timer = setTimeout(() => void this.connect(), RECONNECT_MS);
    };
    client.on('error', reconnect);
    client.on('end', () => {
      reconnect();
    });
    client.on('notification', ({ payload }) => {
      for (const key of (payload ?? '').split(' ')) this.wake(key);
    });
    try {
      await client.connect();
      await client.query('listen execution_task');
      // Something may have changed while nobody was listening.
      this.wakeAll();
    } catch (err) {
      reconnect(err instanceof Error ? err : undefined);
    }
  }

  private wake(key: string): void {
    for (const notice of [...(this.watching.get(key) ?? [])]) notice();
  }
  private wakeAll(): void {
    for (const key of [...this.watching.keys()]) this.wake(key);
  }
}
