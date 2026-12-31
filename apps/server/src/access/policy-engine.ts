import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { Logger } from 'pino';
import { Worker } from 'node:worker_threads';
import { LOGGER } from '../platform/tokens.js';
import type { Input } from './terms.js';

export interface PolicyQuestion {
  policy: string;
  request: {
    agent: string;
    agentOrganization: string;
    /** Whether the agent belongs to the organization whose policy this is. */
    ownAgent: boolean;
    action: string;
    resource: string;
    input: Input;
    delegations: number;
    /** Seconds since 1970. */
    now: number;
  };
}
export type PolicyAnswer =
  | { result: 'allow' }
  | { result: 'forbid'; message: string }
  /** The policy could not be evaluated. This must be treated as a refusal. */
  | { result: 'error'; message: string };

const START_TIMEOUT_MS = 5_000;
const TIMEOUT_MS = 500;
// The tests run the source directly, where the file still has its TypeScript name.
const FILE = `./cedar.worker.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`;
const FAILED: PolicyAnswer = { result: 'error', message: 'the policy could not be evaluated' };

/** One thread that answers questions in order. After a crash or a timeout it answers no more. */
class Evaluator {
  private readonly worker = new Worker(new URL(FILE, import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 64 },
    // The thread needs no settings, so it gets none of the server's secrets.
    env: {},
  });
  private readonly waiting = new Map<number, (answer: PolicyAnswer) => void>();
  private next = 0;
  private used = false;
  dead = false;

  constructor() {
    this.worker.unref();
    this.worker.on('message', ({ id, answer }: { id: number; answer: PolicyAnswer }) => {
      this.used = true;
      this.waiting.get(id)?.(answer);
    });
    const end = () => {
      this.dead = true;
      for (const resolve of this.waiting.values()) resolve(FAILED);
    };
    this.worker.on('error', end);
    this.worker.on('exit', end);
  }

  ask(question: PolicyQuestion): Promise<PolicyAnswer> {
    const id = this.next++;
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => {
          this.dead = true;
          void this.stop();
        },
        this.used ? TIMEOUT_MS : START_TIMEOUT_MS,
      );
      this.waiting.set(id, (answer) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(answer);
      });
      if (this.dead) this.waiting.get(id)?.(FAILED);
      else this.worker.postMessage({ id, question });
    });
  }

  async stop(): Promise<void> {
    await this.worker.terminate();
  }
}

/** Evaluates organization policies, which can only take rights away. */
@Injectable()
export class PolicyEngine implements OnApplicationShutdown {
  private evaluator: Evaluator | undefined;
  private lastTrial: Promise<unknown> = Promise.resolve();

  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  async decide(question: PolicyQuestion): Promise<PolicyAnswer> {
    if (!this.evaluator || this.evaluator.dead) this.evaluator = new Evaluator();
    const evaluator = this.evaluator;
    const answer = await evaluator.ask(question);
    if (evaluator.dead) this.logger.error('The policy thread stopped and will be replaced');
    return answer;
  }

  /**
   * Tries a new policy on a thread of its own, so that a dangerous one harms nobody. Returns what
   * is wrong with it, or null. One at a time, because each thread takes much memory.
   */
  findProblem(policy: string): Promise<string | null> {
    const trial = this.lastTrial.then(() => tryPolicy(policy));
    this.lastTrial = trial.catch(() => undefined);
    return trial;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.evaluator?.stop();
  }
}

async function tryPolicy(policy: string): Promise<string | null> {
  const trial = new Evaluator();
  try {
    const answer = await trial.ask({
      policy,
      request: {
        agent: 'https://example.com/agent',
        agentOrganization: '00000000-0000-4000-8000-000000000000',
        ownAgent: true,
        action: 'example.read',
        resource: 'example:path/name',
        input: {},
        delegations: 0,
        now: Math.floor(Date.now() / 1000),
      },
    });
    return answer.result === 'error' ? answer.message : null;
  } finally {
    await trial.stop();
  }
}
