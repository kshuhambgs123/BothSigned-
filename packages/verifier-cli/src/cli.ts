import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  bundleSchema,
  compareCheckpoints,
  consistencySchema,
  envelopeSchema,
  keyIdOf,
  publicJwkSchema,
  repeatChecks,
  verifyBundle,
  type RepeatedCheck,
  type TrustedKey,
  type VerificationReport,
} from '@bothsigned/evidence';
import { buildDemo } from './demo.js';

export const EXIT = { ok: 0, invalid: 1, usage: 2, untrusted: 3 } as const;

const USAGE = `Usage:
  bothsigned-verify check <bundle.json> [--trust keys.json] [--head hash] [--repeat] [--json]
  bothsigned-verify log <earlier.json> <later.json> --proof proof.json --key witness.json
  bothsigned-verify demo <folder>

check    Checks a record. --repeat also runs its built-in checks again, if the contents are there.
log      Compares a checkpoint you kept with a later one, to see whether the log was rewritten.
         witness.json is the answer of GET /v1/witness, proof.json that of GET /v1/log/consistency.
demo     Creates sample records.

Exit codes: 0 record is intact and its keys are trusted (the work itself may still have failed),
            1 record is damaged or forged, or the log was rewritten, or a repeated check has
              another result, 2 wrong usage, 3 intact but keys are not trusted.`;

type Print = (line: string) => void;

export async function run(argv: string[], print: Print, printError: Print): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        trust: { type: 'string' },
        head: { type: 'string' },
        proof: { type: 'string' },
        key: { type: 'string' },
        repeat: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
    const [command, target, second, ...extra] = positionals;
    if (!target || extra.length > 0 || (second !== undefined && command !== 'log')) {
      throw new Error('Missing or unexpected argument');
    }
    if (command === 'demo') {
      await writeDemo(target, print);
      return EXIT.ok;
    }
    if (command === 'log') {
      if (!second || !values.proof || !values.key) {
        throw new Error('Two checkpoints, --proof and --key are needed');
      }
      const files = [target, second, values.proof, values.key] as const;
      return compareLogs(await Promise.all(files.map(readJson)), print);
    }
    if (command !== 'check') throw new Error(`Unknown command: ${command ?? ''}`);

    const bundle = await readJson(target);
    const report = verifyBundle(bundle, {
      trustedKeys: values.trust ? readTrust(await readJson(values.trust)) : [],
      ...(values.head === undefined ? {} : { expectedHead: values.head }),
    });
    const intact = report.integrity.ok && report.authenticity.ok && report.log.status !== 'invalid';
    const repeated = values.repeat && intact ? repeatChecks(bundleSchema.parse(bundle)) : undefined;
    print(
      values.json
        ? JSON.stringify({ ...report, ...(repeated ? { repeated } : {}) }, null, 2)
        : format(report, repeated),
    );
    if (!intact || repeated?.some(contradicts)) return EXIT.invalid;
    return report.keyTrust.status === 'untrusted' ? EXIT.untrusted : EXIT.ok;
  } catch (error) {
    printError(error instanceof Error ? error.message : 'Unexpected error');
    printError(USAGE);
    return EXIT.usage;
  }
}

/** Nothing was recorded, or nothing could be repeated: that is not a contradiction. */
const contradicts = (c: RepeatedCheck) =>
  c.repeated !== null &&
  (c.recorded === 'pass' || c.recorded === 'fail') &&
  c.recorded !== c.repeated;

function compareLogs([earlier, later, proof, key]: unknown[], print: Print): number {
  // Either a public key, or the answer of GET /v1/witness.
  const isAnswer = typeof key === 'object' && key !== null && 'publicKey' in key;
  const witness = publicJwkSchema.parse(isAnswer ? key.publicKey : key);
  const answer = compareCheckpoints(
    envelopeSchema.parse(earlier),
    envelopeSchema.parse(later),
    consistencySchema.parse(proof),
    witness,
    keyIdOf(witness),
  );
  if ('reason' in answer) {
    if (answer.result === 'unreadable') throw new Error(answer.reason);
    print(`REWRITTEN. ${answer.reason}`);
    return EXIT.invalid;
  }
  print(`Nothing was changed or removed. ${answer.added} entries were added.`);
  return EXIT.ok;
}

async function readJson(path: string): Promise<unknown> {
  const content = await readFile(path, 'utf8');
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
}

function readTrust(value: unknown): TrustedKey[] {
  const isKey = (k: unknown): k is TrustedKey =>
    typeof k === 'object' &&
    k !== null &&
    'organization' in k &&
    typeof k.organization === 'string' &&
    'keyId' in k &&
    typeof k.keyId === 'string';
  if (!Array.isArray(value) || !value.every(isKey)) {
    throw new Error('The trust file must be a list of { "organization", "keyId" }');
  }
  return value;
}

/** Removes control characters, since names in a bundle come from strangers. */
const safe = (text: string) => text.replace(/\p{C}/gu, '?');

function format(r: VerificationReport, repeated: RepeatedCheck[] | undefined): string {
  const c = r.correctness;
  const trust = {
    trusted: 'yes',
    vouched: 'by the witness, whose key you confirmed',
    untrusted: `NO, unconfirmed: ${r.keyTrust.untrustedParties.join(', ') || 'all'}`,
  }[r.keyTrust.status];
  const head = {
    'matches-expected-head': 'yes',
    mismatch: 'NO, not the expected last record',
    'not-checked': 'not checked (pass --head)',
  }[r.completeness];
  const log = {
    included: `every signature, before ${r.log.checkpointAt ?? ''}`,
    incomplete: `not every signature yet, checkpoint of ${r.log.checkpointAt ?? ''}`,
    none: 'no proof in this file',
    invalid: 'NO, the proof is wrong',
  }[r.log.status];
  const rows: [string, string][] = [
    ['Unchanged', r.integrity.ok ? 'yes' : 'NO'],
    ['Nothing cut off', head],
    ['Signatures valid', r.authenticity.ok ? 'yes' : 'NO'],
    ['Signers confirmed', trust],
    ['Logged by witness', log],
    ['Agreement', r.agreement],
    ['Permissions', 'cannot be checked from a file'],
    [
      'Contents included',
      `${r.contents.withData} of ${r.contents.referenced}, ${r.contents.described} described`,
    ],
    ['Deadline', r.deadline === 'missed' ? 'MISSED, says the witness' : 'not reported as missed'],
    ['Work passed checks', workOf(c)],
    ['Requester decision', r.outcome],
  ];
  const results = 'criteria' in c ? c.criteria : [];
  return [
    `Task ${r.taskId ?? 'unknown'}`,
    ...rows.map(([name, value]) => `  ${name.padEnd(20)}${value}`),
    ...results.map(
      (x) => `  - ${x.id}: ${x.result ?? 'no result'} (${x.method}, decided by ${x.verifier})`,
    ),
    ...(repeated ?? []).map(
      (x) =>
        `  ${contradicts(x) ? '! REPEATED WITH ANOTHER RESULT' : '- repeated'} ${x.criterionId}: ` +
        `${x.repeated ?? 'not possible'} (${x.detail})`,
    ),
    ...[...r.integrity.problems, ...r.authenticity.problems].map((p) => `  ! ${p}`),
  ]
    .map(safe)
    .join('\n');
}

function workOf(c: VerificationReport['correctness']): string {
  if (c.status === 'unavailable') return 'unknown, because the record failed its own checks';
  if (c.status === 'not-checked') return 'not checked by anyone';
  const by = [...new Set(c.criteria.filter((x) => x.result).map((x) => x.verifier))].join(', ');
  return (
    `${c.status.toUpperCase()}, checked by ${by}` +
    `${c.independent ? '' : ' (NOT independent)'}${c.usesModel ? ' (uses AI judgment)' : ''}`
  );
}

async function writeDemo(folder: string, print: Print): Promise<void> {
  const demo = await buildDemo(new Date());
  await mkdir(folder, { recursive: true });
  for (const [name, content] of Object.entries(demo.files)) {
    // `wx` refuses to replace a file that already exists.
    await writeFile(join(folder, name), `${JSON.stringify(content, null, 2)}\n`, { flag: 'wx' });
  }
  print(`Created ${Object.keys(demo.files).join(', ')} in ${folder}`);
}
