import { randomUUID } from 'node:crypto';
import { generateSigner, sha256Hex, TaskRecord, type CriterionResult } from '@bothsigned/evidence';

/** Builds sample records with throwaway keys that are never written to disk. */
export async function buildDemo(now: Date) {
  const requester = generateSigner();
  const provider = generateSigner();
  const verifier = generateSigner();
  const at = (minute: number) => new Date(now.getTime() + minute * 60_000).toISOString();
  const hash = (text: string) => sha256Hex(Buffer.from(text));

  const start = async () => {
    const record = await TaskRecord.propose(
      randomUUID(),
      {
        title: 'Clean the customer dataset',
        requester: { organization: 'Acme', agent: 'acme-buyer', keyId: requester.keyId },
        provider: { organization: 'DataCo', agent: 'dataco-cleaner', keyId: provider.keyId },
        inputs: [{ name: 'raw.csv', digest: { sha256: hash('raw data') } }],
        criteria: [
          {
            id: 'min-rows',
            description: 'The result has at least 1000 rows',
            method: 'deterministic',
            definition: hash('rows >= 1000'),
          },
        ],
        verifiers: [{ organization: 'CheckCo', agent: 'row-counter', keyId: verifier.keyId }],
        deadline: at(60),
      },
      requester,
      at(0),
    );
    await record.countersign(provider);
    await record.deliver(
      [{ name: 'clean.csv', digest: { sha256: hash('clean data') } }],
      provider,
      at(1),
    );
    return record;
  };
  const verdict = (result: CriterionResult['result']): CriterionResult[] => [
    { criterionId: 'min-rows', result, method: 'deterministic', tool: 'row-counter@1' },
  ];

  const passed = await start();
  await passed.verdict(verdict('pass'), verifier, at(2));
  await passed.outcome('accepted', requester, at(3));

  const failed = await start();
  await failed.verdict(verdict('fail'), verifier, at(2));
  await failed.outcome('rejected', requester, at(3), 'Too few rows');

  // Someone edits the failed verdict to say "pass" without the verifier's key.
  const tampered = failed.toBundle();
  const target = tampered.envelopes[2];
  if (!target) throw new Error('The demo record is incomplete');
  const text = Buffer.from(target.payload, 'base64').toString('utf8');
  target.payload = Buffer.from(text.replace('"result":"fail"', '"result":"pass"')).toString(
    'base64',
  );

  return {
    files: {
      'passed.json': passed.toBundle(),
      'failed.json': failed.toBundle(),
      'tampered.json': tampered,
      'trust.json': [
        { organization: 'Acme', keyId: requester.keyId },
        { organization: 'DataCo', keyId: provider.keyId },
        { organization: 'CheckCo', keyId: verifier.keyId },
      ],
    },
  };
}
