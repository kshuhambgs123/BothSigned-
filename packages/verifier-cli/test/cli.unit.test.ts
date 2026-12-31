import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { run } from '../src/cli.js';

let dir: string;
const at = (name: string) => join(dir, name);
async function cli(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join('\n'), err: err.join('\n') };
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'verifier-'));
  expect((await cli('demo', dir)).code).toBe(0);
});

it('confirms an intact record from known signers', async () => {
  const r = await cli('check', at('passed.json'), '--trust', at('trust.json'));
  expect(r.code).toBe(0);
  expect(r.out).toContain('PASSED, checked by CheckCo');
});

it('shows failed work as failed although the record is intact', async () => {
  const r = await cli('check', at('failed.json'), '--trust', at('trust.json'));
  expect(r.code).toBe(0);
  expect(r.out).toContain('FAILED, checked by CheckCo');
});

it('returns a different code when the signers are not confirmed', async () => {
  const r = await cli('check', at('passed.json'));
  expect(r.code).toBe(3);
  expect(r.out).toContain('NO, unconfirmed: Acme, DataCo, CheckCo');
});

it('rejects the edited verdict and does not show it as a result', async () => {
  const r = await cli('check', at('tampered.json'), '--trust', at('trust.json'));
  expect(r.code).toBe(1);
  expect(r.out).not.toContain('PASSED');
});

it('prints JSON for other programs', async () => {
  const r = await cli('check', at('passed.json'), '--json');
  expect(JSON.parse(r.out)).toMatchObject({ integrity: { ok: true }, authority: 'not-evaluated' });
});

it('explains wrong usage, bad files and bad trust lists', async () => {
  await writeFile(at('broken.json'), '{');
  await writeFile(at('bad-trust.json'), '{"organization":"x"}');
  expect((await cli()).code).toBe(2);
  expect((await cli('check', at('nope.json'))).code).toBe(2);
  expect((await cli('check', at('broken.json'))).err).toContain('not valid JSON');
  const bad = await cli('check', at('passed.json'), '--trust', at('bad-trust.json'));
  expect(bad.code).toBe(2);
});

it('does not overwrite existing files', async () => {
  expect((await cli('demo', dir)).code).toBe(2);
});
