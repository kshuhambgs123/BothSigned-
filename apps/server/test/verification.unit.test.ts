import { fork } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Repeater } from '../src/platform/repeater.js';
import { createLogger } from '../src/platform/logger.js';
import { runChecks, type CheckJob } from '../src/verification/check-runner.js';

const bytes = (value: string) => Buffer.from(value);
const definition = (value: object) => bytes(JSON.stringify(value));
const size = (min: number) => definition({ check: 'count', artifact: 0, of: 'bytes', min });
const pattern = definition({
  check: 'json-schema',
  artifact: 0,
  schema: { type: 'string', pattern: '^(a+)+$' },
});

describe('the process for built-in checks', () => {
  it('is stopped after the time limit, and keeps what was decided before', async () => {
    const started = Date.now();
    const answers = await runChecks(
      {
        criteria: [
          { id: 'size', definition: size(1) },
          { id: 'pattern', definition: pattern },
          { id: 'after', definition: size(1) },
        ],
        artifacts: [bytes(JSON.stringify(`${'a'.repeat(60)}!`))],
      },
      1_500,
    );
    expect(answers.map((a) => a.result)).toEqual(['pass', 'inconclusive', 'inconclusive']);
    expect(answers[1]!.detail).toContain('too long');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('cannot use up the memory of the server', async () => {
    const list = Buffer.from(`[${'{},'.repeat(8_000_000)}{}]`);
    const count = definition({ check: 'count', artifact: 0, of: 'items', min: 1 });
    const answers = await runChecks(
      { criteria: [{ id: 'count', definition: count }], artifacts: [list] },
      15_000,
    );
    expect(answers).toEqual([
      { id: 'count', result: 'inconclusive', detail: 'The check stopped with an error' },
    ]);
  }, 30_000);

  it('ends by itself if the server is gone', async () => {
    const child = fork(new URL('../src/verification/check.process.ts', import.meta.url), {
      execArgv: ['--permission', '--allow-fs-read=*', '--allow-worker'],
      serialization: 'advanced',
      silent: true,
    });
    const closed = new Promise((resolve) => child.on('close', (_code, signal) => resolve(signal)));
    const job: CheckJob = {
      criteria: [{ id: 'pattern', definition: pattern }],
      artifacts: [bytes(JSON.stringify(`${'a'.repeat(60)}!`))],
      stopAfterMs: 500,
    };
    child.send(job);
    expect(await closed).toBe('SIGKILL');
  });

  it('calls a definition that it cannot read inconclusive, not failed', async () => {
    const answers = await runChecks({
      criteria: [{ id: 'x', definition: bytes('{"check":"shell"}') }],
      artifacts: [bytes('1')],
    });
    expect(answers).toMatchObject([{ id: 'x', result: 'inconclusive' }]);
  });
});

describe('Repeater', () => {
  afterEach(() => vi.useRealTimers());
  const silent = createLogger('silent', 'test');

  it('continues after an error, at once if there is more to do, and stops', async () => {
    vi.useFakeTimers();
    const work = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error('broken'))
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const repeater = new Repeater(1_000, work, silent, 'Test');
    repeater.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(work).toHaveBeenCalledTimes(3);
    await repeater.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('waits for running work when it stops', async () => {
    let finish: (more: boolean) => void = () => undefined;
    const repeater = new Repeater(
      1,
      () => new Promise((resolve) => (finish = resolve)),
      silent,
      'Test',
    );
    repeater.start();
    await new Promise((r) => setTimeout(r, 10));
    let stopped = false;
    const stopping = repeater.stop().then(() => (stopped = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(stopped).toBe(false);
    finish(true);
    await stopping;
  });
});
