import type { CheckResult } from '@bothsigned/evidence';
import { fork } from 'node:child_process';

export interface CheckJob {
  criteria: { id: string; definition: Uint8Array }[];
  /** Null where the data is not available. */
  artifacts: (Uint8Array | null)[];
  /** When the process kills itself, should the server be gone. */
  stopAfterMs: number;
}
export type CheckAnswer = CheckResult & { id: string };

export const TIMEOUT_MS = 5_000;
const MEMORY_MB = 128;
// The tests run the source directly, where the file still has its TypeScript name.
const FILE = `./check.process.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`;

/**
 * Runs built-in checks on contents from strangers. A schema can be made to run forever or to use
 * up all memory, so each delivery gets a new process with limits. What is not decided when the
 * process ends, for whatever reason, is inconclusive.
 *
 * A thread would not be enough: Node.js cannot always interrupt one, and if it runs out of memory
 * at the wrong moment, it takes the whole server with it.
 */
export function runChecks(
  work: Omit<CheckJob, 'stopAfterMs'>,
  timeoutMs = TIMEOUT_MS,
): Promise<CheckAnswer[]> {
  return new Promise((resolve, reject) => {
    const answers = new Map<string, CheckAnswer>();
    const child = fork(new URL(FILE, import.meta.url), {
      // It may read its own code, but not write files or start programs.
      execArgv: [
        `--max-old-space-size=${MEMORY_MB}`,
        '--max-semi-space-size=8',
        '--permission',
        '--allow-fs-read=*',
        '--allow-worker',
      ],
      // The process needs no settings, so it gets none of the server's secrets.
      env: {},
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let reason = 'The check stopped with an error';
    const timer = setTimeout(() => {
      reason = 'The check took too long';
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('message', (answer) => {
      const received = answer as CheckAnswer;
      answers.set(received.id, received);
    });
    // The process could not be started, which says nothing about the work. It is tried again.
    child.on('error', (error) => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(error);
    });
    // After the process has ended and all its messages have arrived.
    child.on('close', () => {
      clearTimeout(timer);
      resolve(
        work.criteria.map(
          ({ id }) => answers.get(id) ?? { id, result: 'inconclusive', detail: reason },
        ),
      );
    });
    // If this fails, the process has ended already.
    const job: CheckJob = { ...work, stopAfterMs: 2 * timeoutMs };
    child.send(job, () => undefined);
  });
}
