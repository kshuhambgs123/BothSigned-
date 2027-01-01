// Runs built-in checks in a process of its own, which can be killed at any time. Uses only syntax
// that Node.js can strip.
import { readCheck, runCheck } from '@bothsigned/evidence';
import { Worker } from 'node:worker_threads';
import type { CheckAnswer, CheckJob } from './check-runner.js';

process.once('message', ({ criteria, artifacts, stopAfterMs }: CheckJob) => {
  // If the server dies, nobody is left to kill this process. A check keeps the main thread busy, so
  // the clock runs on another one.
  new Worker(
    "setTimeout(() => process.kill(process.pid, 'SIGKILL'), require('worker_threads').workerData)",
    {
      eval: true,
      workerData: stopAfterMs,
    },
  ).unref();
  for (const { id, definition } of criteria) {
    let answer: CheckAnswer;
    try {
      answer = { id, ...runCheck(readCheck(definition), artifacts) };
    } catch {
      answer = { id, result: 'inconclusive', detail: 'The check could not be run' };
    }
    // One by one, so that the results before a crash or a timeout are not lost.
    process.send?.(answer);
  }
  process.disconnect();
});
