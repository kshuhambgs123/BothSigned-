import { createPrivateKey } from 'node:crypto';
import {
  canonicalBytes,
  CHECK_MEDIA_TYPE,
  CHECKPOINT_TYPE,
  foldRange,
  generateSigner,
  inclusionRanges,
  keyIdOf,
  leafHash,
  nodeHash,
  prepareContent,
  rangeNodes,
  sha256Hex,
  signEnvelope,
  signerFromPrivateKey,
  TaskRecord,
  type Bundle,
  type CheckDefinition,
  type CriterionResult,
  type LogEntry,
  type NodeId,
  type PreparedContent,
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
  witness: Signer;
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
    witness: fromLabel('witness'),
  };
}

export const randomCast = (): Cast => ({
  requester: generateSigner(),
  provider: generateSigner('ES256'),
  verifier: generateSigner(),
  witness: generateSigner(),
});

/** The same salt for the same text, so that test vectors can be reproduced. Never do this. */
export const content = (text: string, mediaType = 'text/plain', name = 'test'): PreparedContent =>
  prepareContent(Buffer.from(text), { name, mediaType }, Buffer.from(hash(`salt: ${text}`), 'hex'));
export const check = (definition: CheckDefinition) =>
  content(JSON.stringify(definition), CHECK_MEDIA_TYPE, 'Check');

export const ABOUT = content('Clean the customer dataset');
export const RAW = content('raw');
export const SCHEMA = check({
  check: 'json-schema',
  artifact: 0,
  schema: { type: 'array', items: { type: 'object', required: ['id'] } },
});
export const ROWS = check({ check: 'count', artifact: 0, of: 'items', pointer: '', min: 2 });
export const CLEAN = content('[{"id":1},{"id":2}]', 'application/json', 'clean.json');

export function termsFor(cast: Cast, change: Partial<Terms> = {}): Terms {
  const verifier = cast.verifier.keyId;
  return {
    about: ABOUT.commitment,
    requester: { organization: 'org-a', member: 'agent-a', keyId: cast.requester.keyId },
    provider: { organization: 'org-b', member: 'agent-b', keyId: cast.provider.keyId },
    witness: { organization: 'org-w', member: 'witness', keyId: cast.witness.keyId },
    inputs: [RAW.commitment],
    criteria: [
      { id: 'schema', method: 'deterministic', definition: SCHEMA.commitment, verifier },
      { id: 'rows', method: 'deterministic', definition: ROWS.commitment, verifier },
    ],
    verifiers: [{ organization: 'org-v', member: 'checker', keyId: verifier }],
    deadline: at(59),
    ...change,
  };
}

export const results = (
  schema: CriterionResult['result'] = 'pass',
  rows: CriterionResult['result'] = 'pass',
): CriterionResult[] => [
  { criterionId: 'schema', result: schema, method: 'deterministic', tool: 'schema-check@1' },
  { criterionId: 'rows', result: rows, method: 'deterministic', tool: 'row-count@1' },
];

export async function agreed(cast: Cast, change: Partial<Terms> = {}): Promise<TaskRecord> {
  const record = await TaskRecord.propose(TASK_ID, termsFor(cast, change), cast.requester, at(0));
  await record.countersign(cast.provider);
  return record;
}
/** An agreement and a delivery. */
export async function delivered(cast: Cast, change: Partial<Terms> = {}): Promise<TaskRecord> {
  const record = await agreed(cast, change);
  await record.deliver([CLEAN.commitment], cast.provider, at(1));
  return record;
}

export async function completed(cast: Cast): Promise<TaskRecord> {
  const record = await agreed(cast);
  const event = {
    actor: 'provider',
    action: 'files.read',
    contents: [RAW.commitment],
  } as const;
  await record.event(event, cast.provider, at(1));
  await record.deliver([CLEAN.commitment], cast.provider, at(2));
  await record.verdict(results(), cast.verifier, at(3));
  await record.outcome('accepted', cast.requester, at(4));
  record.attach(...[ABOUT, RAW, SCHEMA, ROWS, CLEAN].map((c) => c.content));
  return record;
}

export const trustFor = (cast: Cast): TrustedKey[] => [
  { organization: 'org-a', keyId: cast.requester.keyId },
  { organization: 'org-b', keyId: cast.provider.keyId },
  { organization: 'org-v', keyId: cast.verifier.keyId },
];

/** The log of a pretend server: every signature of the record, between those of other records. */
export async function withLog(bundle: Bundle, witness: Signer, padding = 3): Promise<Bundle> {
  const other = (n: number): LogEntry => ({ statement: hash(`other ${n}`), keyId: hash('key') });
  const ours = bundle.envelopes.flatMap((e) =>
    e.signatures.map((s) => ({
      statement: sha256Hex(Buffer.from(e.payload, 'base64')),
      keyId: s.keyid,
    })),
  );
  const all = [...Array.from({ length: padding }, (_, n) => other(n)), ...ours, other(99)];
  const tree = treeOf(all.map(leafHash));
  return {
    ...bundle,
    keys: [...bundle.keys.filter((k) => keyIdOf(k) !== witness.keyId), witness.publicJwk],
    log: {
      checkpoint: await checkpoint(tree, witness),
      entries: ours.map((entry, n) => ({
        ...entry,
        index: padding + n,
        path: inclusionRanges(padding + n, all.length).map((r) => tree.hashOf(r)),
      })),
    },
  };
}
export function treeOf(leaves: Buffer[]) {
  const levels = [leaves];
  while ((levels.at(-1)?.length ?? 0) > 1) {
    const below = levels.at(-1)!;
    levels.push(
      Array.from({ length: Math.floor(below.length / 2) }, (_, i) =>
        nodeHash(below[2 * i]!, below[2 * i + 1]!),
      ),
    );
  }
  const hashOf = (range: NodeId[]) =>
    foldRange(range.map((n) => levels[n.level]![n.index]!)).toString('hex');
  return { size: leaves.length, root: hashOf(rangeNodes(0, leaves.length)), hashOf };
}
export const checkpoint = (
  { size, root }: { size: number; root: string },
  signer: Signer,
  origin = 'https://bothsigned.test',
) => signEnvelope(CHECKPOINT_TYPE, canonicalBytes({ origin, size, root, issuedAt: at(9) }), signer);
