import { randomUUID } from 'node:crypto';
import {
  CHECK_MEDIA_TYPE,
  generateSigner,
  prepareContent,
  TaskRecord,
  type CheckDefinition,
  type CriterionResult,
} from '@bothsigned/evidence';

const text = (name: string, value: string, mediaType = 'text/plain') =>
  prepareContent(Buffer.from(value), { name, mediaType });

/** Builds sample records with throwaway keys that are never written to disk. */
export async function buildDemo(now: Date) {
  const requester = generateSigner();
  const provider = generateSigner();
  const verifier = generateSigner();
  const at = (minute: number) => new Date(now.getTime() + minute * 60_000).toISOString();

  const atLeastTwo: CheckDefinition = {
    check: 'count',
    artifact: 0,
    of: 'items',
    pointer: '',
    min: 2,
  };
  const start = async (rows: object[]) => {
    const about = text('Task', 'Clean the customer dataset');
    const raw = text('raw.json', '[{"id":1},{"id":1},{"id":2}]', 'application/json');
    const rule = text('At least 2 rows', JSON.stringify(atLeastTwo), CHECK_MEDIA_TYPE);
    const clean = text('clean.json', JSON.stringify(rows), 'application/json');
    const record = await TaskRecord.propose(
      randomUUID(),
      {
        about: about.commitment,
        requester: { organization: 'Acme', member: 'acme-buyer', keyId: requester.keyId },
        provider: { organization: 'DataCo', member: 'dataco-cleaner', keyId: provider.keyId },
        inputs: [raw.commitment],
        criteria: [
          {
            id: 'min-rows',
            method: 'deterministic',
            definition: rule.commitment,
            verifier: verifier.keyId,
          },
        ],
        verifiers: [{ organization: 'CheckCo', member: 'row-counter', keyId: verifier.keyId }],
        deadline: at(60),
      },
      requester,
      at(0),
    );
    await record.countersign(provider);
    await record.deliver([clean.commitment], provider, at(1));
    record.attach(about.content, raw.content, rule.content, clean.content);
    return record;
  };
  const verdict = (result: CriterionResult['result']): CriterionResult[] => [
    { criterionId: 'min-rows', result, method: 'deterministic', tool: 'row-counter@1' },
  ];

  const passed = await start([{ id: 1 }, { id: 2 }]);
  await passed.verdict(verdict('pass'), verifier, at(2));
  await passed.outcome('accepted', requester, at(3));

  const failed = await start([{ id: 1 }]);
  await failed.verdict(verdict('fail'), verifier, at(2));
  await failed.outcome('rejected', requester, at(3));

  // The verifier itself signs a wrong result.
  const wrong = await start([{ id: 1 }]);
  await wrong.verdict(verdict('pass'), verifier, at(2));

  // Someone edits the failed verdict to say "pass" without the verifier's key.
  const tampered = failed.toBundle();
  const target = tampered.envelopes[2];
  if (!target) throw new Error('The demo record is incomplete');
  const payload = Buffer.from(target.payload, 'base64').toString('utf8');
  target.payload = Buffer.from(payload.replace('"result":"fail"', '"result":"pass"')).toString(
    'base64',
  );

  return {
    files: {
      'passed.json': passed.toBundle(),
      'failed.json': failed.toBundle(),
      'wrong-verdict.json': wrong.toBundle(),
      'tampered.json': tampered,
      'trust.json': [
        { organization: 'Acme', keyId: requester.keyId },
        { organization: 'DataCo', keyId: provider.keyId },
        { organization: 'CheckCo', keyId: verifier.keyId },
      ],
    },
  };
}
