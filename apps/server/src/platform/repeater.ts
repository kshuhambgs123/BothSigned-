import type { Logger } from 'pino';

/** Repeats some work until it is stopped. Errors are logged, and the work is tried again. */
export class Repeater {
  private timer?: NodeJS.Timeout;
  private running: Promise<void> = Promise.resolve();
  private stopping = false;

  /** `work` returns true if there is more to do at once. */
  constructor(
    private readonly pauseMs: number,
    private readonly work: () => Promise<boolean>,
    private readonly logger: Logger,
    private readonly name: string,
  ) {}

  start(): void {
    this.schedule(0);
  }

  /** Waits for work that has already started. */
  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private schedule(delay: number): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.running = this.once().then((more) => {
        this.schedule(more ? 0 : this.pauseMs);
      });
    }, delay);
  }

  private async once(): Promise<boolean> {
    try {
      return await this.work();
    } catch (err) {
      this.logger.error({ err }, `${this.name} failed and will be retried`);
      return false;
    }
  }
}
