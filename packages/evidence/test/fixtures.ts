import { createPrivateKey } from 'node:crypto';
import {
  generateSigner,
  sha256Hex,
  signerFromPrivateKey,
  TaskRecord,
  type CriterionResult,
  type Signer,
  type Terms,
  type TrustedKey,
} from '../src/index.js';

export const TASK_ID = '7d0f6a52-3c1e-4f0b-9d4a-2f6f0c7b1e11';
export const at = (minute: number) => `2026-01-01T10:${String(minute).padStart(2, '0')}:00Z`;
export const hash = (text: string) => sha256Hex(Buffer.from(text));

export interface Cast {
  requester: Signer;
  provider: Signer;
  verifier: Signer;
}

/** TEST KEYS ONLY. Derived from public labels so the published vectors can be reproduced. */
export function vectorCast(): Cast {
  const fromLabel = (label: string) =>
    signerFromPrivateKey(
      createPrivateKey({
        // PKCS#8 prefix for a raw Ed25519 seed.
        key: Buffer.concat([
          Buffer.from('302e020100300506032b657004220420', 'hex'),
          Buffer.from(hash(`public test key: ${label}`), 'hex'),
        ]),
        format: 'der',
        type: 'pkcs8',
      }),
    );
  return {
    requester: fromLabel('requester'),
    provider: fromLabel('provider'),
    verifier: fromLabel('verifier'),
  };
}

export const randomCast = (): Cast => ({
  requester: generateSigner(),
  provider: generateSigner('ES256'),
  verifier: generateSigner(),
});

export function termsFor(cast: Cast): Terms {
  return {
    title: 'Clean the customer dataset',
    requester: { organization: 'org-a', agent: 'agent-a', keyId: cast.requester.keyId },
    provider: { organization: 'org-b', agent: 'agent-b', keyId: cast.provider.keyId },
    inputs: [{ name: 'raw.csv', digest: { sha256: hash('raw') } }],
    criteria: [
      {
        id: 'schema',
        description: 'Output matches the agreed JSON Schema',
        method: 'deterministic',
        definition: hash('schema'),
      },
      {
        id: 'rows',
        description: 'At least 1000 rows',
        method: 'deterministic',
        definition: hash('rows>=1000'),
      },
    ],
    verifiers: [{ organization: 'org-v', agent: 'checker', keyId: cast.verifier.keyId }],
    deadline: at(59),
  };
}

export const results = (
  schema: CriterionResult['result'] = 'pass',
  rows: CriterionResult['result'] = 'pass',
): CriterionResult[] => [
  { criterionId: 'schema', result: schema, method: 'deterministic', tool: 'schema-check@1' },
  { criterionId: 'rows', result: rows, method: 'deterministic', tool: 'row-count@1' },
];

export const artifacts = (content = 'clean') => [
  { name: 'clean.csv', digest: { sha256: hash(content) } },
];

export async function agreed(cast: Cast): Promise<TaskRecord> {
  const record = await TaskRecord.propose(TASK_ID, termsFor(cast), cast.requester, at(0));
  await record.countersign(cast.provider);
  return record;
}

export async function completed(cast: Cast): Promise<TaskRecord> {
  const record = await agreed(cast);
  await record.deliver(artifacts(), cast.provider, at(1));
  await record.verdict(results(), cast.verifier, at(2));
  await record.outcome('accepted', cast.requester, at(3));
  return record;
}

export const trustFor = (cast: Cast): TrustedKey[] => [
  { organization: 'org-a', keyId: cast.requester.keyId },
  { organization: 'org-b', keyId: cast.provider.keyId },
  { organization: 'org-v', keyId: cast.verifier.keyId },
];
