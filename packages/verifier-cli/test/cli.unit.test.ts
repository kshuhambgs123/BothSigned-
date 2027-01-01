import {
  canonicalBytes,
  CHECKPOINT_TYPE,
  generateSigner,
  leafHash,
  nodeHash,
  sha256Hex,
  signEnvelope,
} from '@bothsigned/evidence';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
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

it('repeats the built-in checks and exposes a wrong verdict', async () => {
  const trust = ['--trust', at('trust.json')];
  const good = await cli('check', at('passed.json'), ...trust, '--repeat');
  expect(good).toMatchObject({ code: 0, out: expect.stringContaining('pass (2 items)') as string });
  expect((await cli('check', at('failed.json'), ...trust, '--repeat')).code).toBe(0);

  expect((await cli('check', at('wrong-verdict.json'), ...trust)).code).toBe(0);
  const wrong = await cli('check', at('wrong-verdict.json'), ...trust, '--repeat');
  expect(wrong.code).toBe(1);
  expect(wrong.out).toContain('REPEATED WITH ANOTHER RESULT min-rows: fail (1 items)');
});

it('rejects a file whose log proof is wrong', async () => {
  const bundle = JSON.parse(await readFile(at('passed.json'), 'utf8')) as { envelopes: object[] };
  const log = { checkpoint: bundle.envelopes[0], entries: [] };
  await writeFile(at('bad-log.json'), JSON.stringify({ ...bundle, log }));
  const r = await cli('check', at('bad-log.json'), '--trust', at('trust.json'));
  expect(r.code).toBe(1);
  expect(r.out).toContain('NO, the proof is wrong');
});

it('compares two checkpoints', async () => {
  const witness = generateSigner();
  const leaves = ['a', 'b', 'c'].map((x) =>
    leafHash({ statement: sha256Hex(Buffer.from(x)), keyId: witness.keyId }),
  );
  const [a, b, c] = leaves as [Buffer, Buffer, Buffer];
  const ab = nodeHash(a, b);
  const point = (size: number, root: Buffer) =>
    signEnvelope(
      CHECKPOINT_TYPE,
      canonicalBytes({
        origin: 'https://bothsigned.test',
        size,
        root: root.toString('hex'),
        issuedAt: '2026-01-01T00:00:00Z',
      }),
      witness,
    );
  const files = {
    'two.json': await point(2, ab),
    'three.json': await point(3, nodeHash(ab, c)),
    'rewritten.json': await point(3, nodeHash(nodeHash(b, a), c)),
    'proof.json': { first: 2, second: 3, path: [c.toString('hex')] },
    'witness.json': { keyId: witness.keyId, publicKey: witness.publicJwk, earlierKeys: [] },
    'key.json': witness.publicJwk,
    'other.json': generateSigner().publicJwk,
  };
  for (const [name, value] of Object.entries(files)) {
    await writeFile(at(name), JSON.stringify(value));
  }
  const compare = (later: string, key = 'witness.json') =>
    cli('log', at('two.json'), at(later), '--proof', at('proof.json'), '--key', at(key));
  expect(await compare('three.json')).toMatchObject({
    code: 0,
    out: 'Nothing was changed or removed. 1 entries were added.',
  });
  expect((await compare('three.json', 'key.json')).code).toBe(0);
  expect((await compare('rewritten.json')).code).toBe(1);
  expect((await compare('three.json', 'other.json')).code).toBe(2);
  expect((await cli('log', at('two.json'), at('three.json'))).code).toBe(2);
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
